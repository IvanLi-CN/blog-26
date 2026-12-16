#!/usr/bin/env bun
/**
 * 把内容标签重建进数据库。
 *
 * 标签的来源是「正文内联 ∪ 显式标签」，写入时解析落库（ADR 0060）。此脚本对存量行
 * 重跑同一规则，让解析器升级后能由数据层整体回收，而不是永久钉在库里：
 * - 补写：正文解析得到、但 `posts.tags` 里没有的值（此前只在读取时临时叠加）；
 * - 剔除：纯数字、十六进制色值、只在 URL hash 片段或围栏代码块里出现的旧解析产物；
 * - 保留：正文完全没有提到的值，视为人工指派；
 * - 同义合并（`Open-Source`→`OpenSource`、`tools/CLI`→`Tools/CLI`），正文里的 `#标签` 一并改写。
 *
 * 之后清空已无内容引用的分组引用，保留 `tags` 元数据行及其图标。
 * 内容行以数据库为权威（CONTENT_AUTHORITY=database）；Markdown 投影在下次重建时由数据库重新生成。
 * 脚本幂等：重复执行不产生新改动，解析器变更后重跑即可。
 *
 * 用法：默认 dry-run，只报告将要发生的改动。
 *   DB_PATH=/app/data/sqlite.db bun scripts/backfill-content-tags.ts
 *   DB_PATH=/app/data/sqlite.db bun scripts/backfill-content-tags.ts --apply
 */
import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { computePostContentHash } from "../src/lib/post-body-contract-server";
import { normalizeTagPath } from "../src/lib/tag-directory";
import { extractInlineTagDetails, isPartOfUrlHash, maskCodeRegions } from "../src/lib/tag-parser";

type ContentRow = {
  id: string;
  slug: string;
  type: string;
  title: string | null;
  excerpt: string | null;
  body: string | null;
  tags: string | null;
  public: number;
  draft: number;
  archived_at: number | null;
  content_hash: string;
};

type DropReason = "numeric" | "hex-color" | "url-fragment" | "code-fence";

type DroppedTag = { tag: string; reason: DropReason };

type RowPlan = {
  row: ContentRow;
  previousTags: string[];
  nextTags: string[];
  previousBody: string;
  nextBody: string;
  dropped: DroppedTag[];
  filled: string[];
  renamed: Array<{ from: string; to: string }>;
};

const SYNONYMS: Record<string, string> = {
  "Open-Source": "OpenSource",
  "tools/CLI": "Tools/CLI",
};

const NUMERIC = /^\d+$/;
const HEX_COLOR = /^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{4}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/;

const args = new Set(process.argv.slice(2));
const shouldApply = args.has("--apply");
const dbPath = path.resolve(process.cwd(), process.env.DB_PATH || "./sqlite.db");
const backupDir = path.resolve(process.cwd(), "dev-data");

function parseStoredTags(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => (typeof item === "string" ? normalizeTagPath(item) : ""))
        .filter(Boolean);
    }
  } catch {
    return value
      .split(",")
      .map((item) => normalizeTagPath(item))
      .filter(Boolean);
  }
  return [];
}

function occurrences(haystack: string, needle: string): number[] {
  const offsets: number[] = [];
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    offsets.push(index);
    index = haystack.indexOf(needle, index + needle.length);
  }
  return offsets;
}

function isEligible(row: ContentRow): boolean {
  return row.public === 1 && row.draft === 0 && row.archived_at === null;
}

/**
 * 存储值只在解析器会拒绝的位置出现时才算脏值；正文完全没提到的值属于人工指派，必须保留。
 */
function classifyTag(
  row: ContentRow,
  body: string,
  masked: string,
  tag: string
): DropReason | null {
  if (NUMERIC.test(tag)) return "numeric";
  if (HEX_COLOR.test(tag) && /\d/.test(tag)) return "hex-color";
  const offsets = occurrences(body, `#${tag}`);
  if (offsets.length === 0) return null;
  if (offsets.every((index) => isPartOfUrlHash(masked, index))) return "url-fragment";
  if (!isEligible(row)) return null;
  const insideFence = offsets.every((index) => masked[index] === " " && body[index] !== " ");
  return insideFence ? "code-fence" : null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renameInlineTag(body: string, from: string, to: string): string {
  const pattern = new RegExp(
    `#${escapeRegExp(from)}(?![\\w\\u4e00-\\u9fff-]|/[\\w\\u4e00-\\u9fff-])`,
    "g"
  );
  return body.replace(pattern, `#${to}`);
}

function collectAncestors(tags: Iterable<string>, into: Set<string>): void {
  for (const tag of tags) {
    const segments = tag.split("/");
    for (let length = 1; length <= segments.length; length += 1) {
      into.add(segments.slice(0, length).join("/"));
    }
  }
}

function planRow(row: ContentRow): RowPlan {
  const body = row.body ?? "";
  const masked = maskCodeRegions(body);
  // 正文内联标签只属于闪念；文章标签来自 frontmatter。
  const accepted =
    row.type === "memo"
      ? new Set(extractInlineTagDetails(body).map((tag) => normalizeTagPath(tag.name)))
      : new Set<string>();
  const previousTags = parseStoredTags(row.tags);
  const dropped: DroppedTag[] = [];
  const renamed: Array<{ from: string; to: string }> = [];
  const kept: string[] = [];

  for (const tag of previousTags) {
    if (accepted.has(tag)) {
      kept.push(tag);
      continue;
    }
    const reason = classifyTag(row, body, masked, tag);
    if (reason) {
      dropped.push({ tag, reason });
      continue;
    }
    kept.push(tag);
  }

  // 正文解析结果随写入落库：库里缺的值在这里补上（此前只在读取时临时叠加）。
  const filled = [...accepted].filter((tag) => !previousTags.includes(tag));
  const nextTags = [...new Set([...kept, ...accepted])].map((tag) => {
    const target = SYNONYMS[tag];
    if (!target) return tag;
    renamed.push({ from: tag, to: target });
    return target;
  });

  let nextBody = body;
  for (const [from, to] of Object.entries(SYNONYMS)) {
    nextBody = renameInlineTag(nextBody, from, to);
  }

  return { row, previousTags, nextTags, previousBody: body, nextBody, dropped, renamed, filled };
}

function printSummary(plans: RowPlan[], orphanGroupRows: string[], directorySize: number): void {
  const changed = plans.filter(
    (plan) =>
      plan.previousBody !== plan.nextBody ||
      plan.previousTags.join("\u0000") !== plan.nextTags.join("\u0000")
  );
  const dropped = plans.flatMap((plan) => plan.dropped);
  const filled = plans.flatMap((plan) => plan.filled);
  const renamed = plans.flatMap((plan) => plan.renamed);

  console.log(`DB_PATH=${dbPath}`);
  console.log(`mode=${shouldApply ? "apply" : "dry-run"}`);
  console.log(`content_directory=${directorySize}`);
  console.log(`changed_rows=${changed.length}`);
  console.log(`filled_values=${filled.length}`);
  console.log(`dropped_values=${dropped.length}`);
  console.log(`renamed_values=${renamed.length}`);
  console.log(`orphan_group_rows=${orphanGroupRows.length}`);
  for (const tag of filled) {
    console.log(`  fill ${JSON.stringify(tag)}`);
  }
  for (const item of dropped) {
    console.log(`  drop ${JSON.stringify(item.tag)} (${item.reason})`);
  }
  for (const item of renamed) {
    console.log(`  rename ${JSON.stringify(item.from)} -> ${JSON.stringify(item.to)}`);
  }
  for (const id of orphanGroupRows) {
    console.log(`  ungroup ${JSON.stringify(id)}`);
  }
}

function applyPlan(sqlite: Database, plans: RowPlan[], orphanGroupRows: string[]): number {
  const updatePost = sqlite.query(
    `UPDATE posts
     SET body = ?, tags = ?, content_hash = ?, last_modified = ?
     WHERE id = ?`
  );
  const clearGroup = sqlite.query(
    `UPDATE tags SET category_key = NULL, category_title = NULL, updated_at = ?
     WHERE id = ?`
  );
  const now = Date.now();
  let changed = 0;

  sqlite.run("BEGIN");
  try {
    for (const plan of plans) {
      if (
        plan.previousBody === plan.nextBody &&
        plan.previousTags.join("\u0000") === plan.nextTags.join("\u0000")
      ) {
        continue;
      }
      updatePost.run(
        plan.nextBody,
        JSON.stringify(plan.nextTags),
        computePostContentHash({
          title: plan.row.title,
          excerpt: plan.row.excerpt,
          body: plan.nextBody,
        }),
        now,
        plan.row.id
      );
      changed += 1;
    }
    for (const id of orphanGroupRows) clearGroup.run(now, id);
    sqlite.run("COMMIT");
  } catch (error) {
    sqlite.run("ROLLBACK");
    throw error;
  }
  return changed;
}

function writeBackup(plans: RowPlan[], orphanGroupRows: string[]): string {
  mkdirSync(backupDir, { recursive: true });
  const file = path.join(
    backupDir,
    `tag-backfill-${new Date().toISOString().replace(/[:.]/g, "-")}.json`
  );
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        rows: plans
          .filter(
            (plan) =>
              plan.previousBody !== plan.nextBody ||
              plan.previousTags.join("\u0000") !== plan.nextTags.join("\u0000")
          )
          .map((plan) => ({
            slug: plan.row.slug,
            previousTags: plan.previousTags,
            nextTags: plan.nextTags,
            previousBody: plan.previousBody,
          })),
        orphanGroupRows,
      },
      null,
      2
    )}\n`
  );
  return file;
}

function main() {
  const sqlite = new Database(dbPath);
  try {
    const rows = sqlite
      .query(
        `SELECT id, slug, type, title, excerpt, body, tags, public, draft, archived_at, content_hash
         FROM posts
         WHERE type IN ('post', 'memo') AND archived_at IS NULL`
      )
      .all() as ContentRow[];

    const plans = rows.map(planRow);

    const publicDirectory = new Set<string>();
    const referencedTags = new Set<string>();
    for (const plan of plans) {
      const tags = new Set(plan.nextTags);
      if (plan.row.type === "memo") {
        for (const tag of extractInlineTagDetails(plan.nextBody)) {
          tags.add(normalizeTagPath(tag.name));
        }
      }
      collectAncestors(tags, referencedTags);
      if (isEligible(plan.row)) collectAncestors(tags, publicDirectory);
    }

    // 只清理公共索引里确实无人引用的分组；草稿仍在用的标签保留分组。
    const groupedRows = sqlite
      .query("SELECT id FROM tags WHERE category_key IS NOT NULL ORDER BY id")
      .all() as Array<{ id: string }>;
    const orphanGroupRows = groupedRows
      .map((row) => row.id)
      .filter((id) => !referencedTags.has(normalizeTagPath(id)));

    printSummary(plans, orphanGroupRows, publicDirectory.size);

    if (!shouldApply) {
      console.log("result=no-write");
      return;
    }

    const backup = writeBackup(plans, orphanGroupRows);
    const changed = applyPlan(sqlite, plans, orphanGroupRows);
    console.log(`backup=${backup}`);
    console.log(`applied_rows=${changed}`);
    console.log("result=applied");
  } finally {
    sqlite.close();
  }
}

main();
