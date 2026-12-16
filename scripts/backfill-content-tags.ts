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
  last_modified: number | null;
};

type DropReason = "numeric" | "hex-color" | "url-fragment" | "code-fence" | "boundary";

type DroppedTag = { tag: string; reason: DropReason };

type OrphanGroup = { id: string; categoryKey: string | null; categoryTitle: string | null };

type RowPlan = {
  row: ContentRow;
  previousTags: string[];
  nextTags: string[];
  previousBody: string | null;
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

// 与 `src/lib/tag-parser.ts` 同一套起始/结束边界：`#` 紧邻标识符、路径或 URL 字符时不是标签，
// 更长标签的前缀（`#Tools/CLI` 里的 `Tools`）也不算该值的出现。
const TAG_START_BLOCKER = /[A-Za-z0-9_\-./+&%#]/;
// 与 `src/lib/tag-parser.ts` 相同的层级标签形状，用于按位置逐个改写同义标签。
const INLINE_TAG = /#([\w\u4e00-\u9fff-]+(?:\/[\w\u4e00-\u9fff-]+)*)/;
const TAG_NAME_CHAR = /[\w\u4e00-\u9fff-]/;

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

function isTagStartAt(body: string, index: number): boolean {
  if (index === 0) return true;
  return !TAG_START_BLOCKER.test(body[index - 1]);
}

function isCompleteOccurrence(body: string, index: number, tag: string): boolean {
  if (!isTagStartAt(body, index)) return false;
  const after = body.slice(index + 1 + tag.length);
  if (TAG_NAME_CHAR.test(after[0] ?? "")) return false;
  return !(after[0] === "/" && TAG_NAME_CHAR.test(after[1] ?? ""));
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
  const mentions = occurrences(body, `#${tag}`);
  if (mentions.length === 0) return null;
  // 只有 `#` 所在位置的边界本身非法（标识符、路径或 URL 字符紧邻）才算脏值。
  // 命中位置属于更长的标签（正文写的是 `#foobar`，存的是 `foo`）说明正文没独立提过该值，
  // 按人工指派保留，否则会把 `foo`、`Tools` 这类前缀标签误删。
  if (!mentions.some((index) => isTagStartAt(body, index))) return "boundary";
  const offsets = mentions.filter((index) => isCompleteOccurrence(body, index, tag));
  if (offsets.length === 0) return null;
  if (NUMERIC.test(tag)) return "numeric";
  if (HEX_COLOR.test(tag) && /\d/.test(tag)) return "hex-color";
  if (offsets.every((index) => isPartOfUrlHash(masked, index))) return "url-fragment";
  // 围栏代码里的值只在公开内容上清理：草稿/私密行可能把它当人工标签，发布后再跑一次回填。
  if (!isEligible(row)) return null;
  const insideFence = offsets.every((index) => masked[index] === " " && body[index] !== " ");
  return insideFence ? "code-fence" : null;
}

/**
 * 只改写解析器认定的内联标签位置：代码区域、URL 片段与文章正文里的 `#` 一律不动。
 */
function renameInlineTags(body: string): string {
  // 按原始位置逐次匹配，而不是用按名字去重的解析结果：同一正文里重复出现的旧值
  // 只改首处会让下一轮又从残留的 `#旧名` 把旧标签补回来（非幂等）。
  const masked = maskCodeRegions(body);
  const pattern = new RegExp(INLINE_TAG.source, "g");
  const edits: Array<{ start: number; end: number; target: string }> = [];
  for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
    const start = match.index;
    const target = SYNONYMS[normalizeTagPath(match[1])];
    if (!target) continue;
    if (!isTagStartAt(masked, start) || isPartOfUrlHash(masked, start)) continue;
    edits.push({ start, end: start + match[0].length, target });
  }
  let next = body;
  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index];
    next = `${next.slice(0, edit.start)}#${edit.target}${next.slice(edit.end)}`;
  }
  return next;
}

function isChanged(plan: RowPlan): boolean {
  return (
    (plan.previousBody ?? "") !== plan.nextBody ||
    plan.previousTags.join("\u0000") !== plan.nextTags.join("\u0000")
  );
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
  const nextTags = [
    ...new Set(
      [...new Set([...kept, ...accepted])].map((tag) => {
        const target = SYNONYMS[tag];
        if (!target) return tag;
        renamed.push({ from: tag, to: target });
        return target;
      })
    ),
  ];

  // 同义合并只作用于闪念正文；文章里的 `#` 按普通文本处理。
  const nextBody = row.type === "memo" ? renameInlineTags(body) : body;

  return {
    row,
    previousTags,
    nextTags,
    previousBody: row.body,
    nextBody,
    dropped,
    renamed,
    filled,
  };
}

function printSummary(plans: RowPlan[], orphanGroups: OrphanGroup[], candidateTags: number): void {
  const changed = plans.filter(isChanged);
  const dropped = plans.flatMap((plan) => plan.dropped.map((item) => ({ ...item, plan })));
  const filled = plans.flatMap((plan) => plan.filled.map((tag) => ({ tag, plan })));
  const renamed = plans.flatMap((plan) => plan.renamed);

  console.log(`DB_PATH=${dbPath}`);
  console.log(`mode=${shouldApply ? "apply" : "dry-run"}`);
  // 读侧还会剔除素材不可用的内容，所以这里是候选规模，不是部署后的真实计数。
  console.log(`content_tags_candidate=${candidateTags}`);
  console.log(`changed_rows=${changed.length}`);
  console.log(`filled_values=${filled.length}`);
  console.log(`dropped_values=${dropped.length}`);
  console.log(`renamed_values=${renamed.length}`);
  const rewrites = plans.filter((plan) => (plan.previousBody ?? "") !== plan.nextBody);
  console.log(`body_rewrites=${rewrites.length}`);
  console.log(`orphan_group_rows=${orphanGroups.length}`);
  for (const item of dropped) {
    console.log(
      `  drop ${JSON.stringify(item.tag)} (${item.reason}) ${item.plan.row.type}:${item.plan.row.slug}`
    );
  }
  for (const item of filled) {
    console.log(`  fill ${JSON.stringify(item.tag)} ${item.plan.row.type}:${item.plan.row.slug}`);
  }
  for (const plan of rewrites) {
    console.log(`  body ${plan.row.type}:${plan.row.slug}`);
  }
  for (const item of renamed) {
    console.log(`  rename ${JSON.stringify(item.from)} -> ${JSON.stringify(item.to)}`);
  }
  for (const group of orphanGroups) {
    console.log(`  ungroup ${JSON.stringify(group.id)}`);
  }
}

function applyPlan(sqlite: Database, plans: RowPlan[], orphanGroups: OrphanGroup[]): number {
  const updateWithBody = sqlite.query(
    `UPDATE posts
     SET body = ?, tags = ?, content_hash = ?, last_modified = ?
     WHERE id = ?`
  );
  const updateTagsOnly = sqlite.query(
    `UPDATE posts
     SET tags = ?, content_hash = ?, last_modified = ?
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
      if (!isChanged(plan)) continue;
      const tags = JSON.stringify(plan.nextTags);
      const contentHash = computePostContentHash({
        title: plan.row.title,
        excerpt: plan.row.excerpt,
        body: plan.nextBody,
      });
      // 行正文为 NULL 时不要把 NULL 写成空串：只在正文确实变化时更新该列。
      if ((plan.previousBody ?? "") !== plan.nextBody) {
        updateWithBody.run(plan.nextBody, tags, contentHash, now, plan.row.id);
      } else {
        updateTagsOnly.run(tags, contentHash, now, plan.row.id);
      }
      changed += 1;
    }
    for (const group of orphanGroups) clearGroup.run(now, group.id);
    sqlite.run("COMMIT");
  } catch (error) {
    sqlite.run("ROLLBACK");
    throw error;
  }
  return changed;
}

function writeBackup(plans: RowPlan[], orphanGroups: OrphanGroup[]): string {
  mkdirSync(backupDir, { recursive: true });
  const file = path.join(
    backupDir,
    `tag-backfill-${new Date().toISOString().replace(/[:.]/g, "-")}.json`
  );
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        rows: plans.filter(isChanged).map((plan) => ({
          id: plan.row.id,
          type: plan.row.type,
          slug: plan.row.slug,
          previousTags: plan.previousTags,
          nextTags: plan.nextTags,
          previousBody: plan.previousBody,
          previousContentHash: plan.row.content_hash,
          previousLastModified: plan.row.last_modified,
        })),
        orphanGroups,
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
        `SELECT id, slug, type, title, excerpt, body, tags, public, draft, archived_at, content_hash,
                last_modified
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
      .query(
        "SELECT id, category_key, category_title FROM tags WHERE category_key IS NOT NULL ORDER BY id"
      )
      .all() as Array<{ id: string; category_key: string | null; category_title: string | null }>;
    const orphanGroups = groupedRows
      .filter((row) => !referencedTags.has(normalizeTagPath(row.id)))
      .map((row) => ({
        id: row.id,
        categoryKey: row.category_key,
        categoryTitle: row.category_title,
      }));

    printSummary(plans, orphanGroups, publicDirectory.size);

    if (!shouldApply) {
      console.log("result=no-write");
      return;
    }

    const backup = writeBackup(plans, orphanGroups);
    const changed = applyPlan(sqlite, plans, orphanGroups);
    console.log(`backup=${backup}`);
    console.log(`applied_rows=${changed}`);
    console.log("result=applied");
  } finally {
    sqlite.close();
  }
}

main();
