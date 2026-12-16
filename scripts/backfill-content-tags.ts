#!/usr/bin/env bun
/**
 * 把内容标签重建进数据库。
 *
 * 标签的来源是「正文内联 ∪ 显式标签」，写入时解析落库（ADR 0060）。此脚本对存量行
 * 重跑同一规则，让解析器升级后能由数据层整体回收，而不是永久钉在库里：
 * - 补写：正文解析得到、但 `posts.tags` 里没有的值（此前只在读取时临时叠加）；
 * - 剔除：形状不是合法标签路径的值（夹带标点的解析残片）、纯数字、十六进制色值、
 *   只在 URL hash 片段或围栏代码块里出现的旧解析产物；
 * - 保留：正文完全没有提到的值，视为人工指派；文章存值不按正文判定，正文里的 `#` 不是证据；
 * - 同义合并（`Open-Source`→`OpenSource`、`tools/CLI`→`Tools/CLI`），正文里的 `#标签` 一并改写。
 *
 * 闪念的正文证据取作者原稿：剪藏行的 `posts.body` 是阅读投影，原稿在 `metadata.content`，
 * 合并与改写都落回 `metadata.content`，投影保持不动。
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
import { projectCatalog } from "../src/lib/project-catalog";
import { normalizeTagPath } from "../src/lib/tag-directory";
import {
  extractInlineTagDetails,
  INLINE_TAG_SOURCE,
  isPartOfUrlHash,
  maskCodeRegions,
} from "../src/lib/tag-parser";

export type ContentRow = {
  id: string;
  slug: string;
  type: string;
  title: string | null;
  excerpt: string | null;
  body: string | null;
  tags: string | null;
  metadata: string | null;
  public: number;
  draft: number;
  archived_at: number | null;
  content_hash: string;
  last_modified: number | null;
};

type DropReason = "shape" | "numeric" | "hex-color" | "url-fragment" | "code-fence" | "boundary";

type DroppedTag = { tag: string; reason: DropReason };

type OrphanGroup = { id: string; categoryKey: string | null; categoryTitle: string | null };

/** 同义合并：旧身份元数据搬到目标 id；`deleted` 为假表示仍有归档内容或项目引用它。 */
type TagMigration = { from: string; to: string; deleted: boolean };

export type RowPlan = {
  row: ContentRow;
  previousTags: string[];
  nextTags: string[];
  previousBody: string | null;
  nextBody: string;
  /** 作者原稿：普通闪念就是 `body`，剪藏行取自 `metadata.content`。 */
  previousAuthored: string;
  nextAuthored: string;
  /** 原稿写在 `metadata.content` 时，改写不能落到 `body`（那里是阅读投影）。 */
  authoredInMetadata: boolean;
  nextMetadata: string | null;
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
// 合法标签路径的形状：只排除标点残片（`)。` 这类夹带物），保留 `Café/Roast`、
// `Node.js`、`USB-C PD + PPS`、`I²C` 这些人工指派里真实存在的写法。
const TAG_SHAPE = /^[\p{L}\p{N}\p{Zs}._+-]+(?:\/[\p{L}\p{N}\p{Zs}._+-]+)*$/u;

// 与 `src/lib/tag-parser.ts` 同一套起始/结束边界：`#` 紧邻标识符、路径或 URL 字符时不是标签，
// 更长标签的前缀（`#Tools/CLI` 里的 `Tools`）也不算该值的出现。
const TAG_START_BLOCKER = /[A-Za-z0-9_\-./+&%#]/;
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
  const pattern = new RegExp(INLINE_TAG_SOURCE, "g");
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
    plan.row.metadata !== plan.nextMetadata ||
    plan.previousAuthored !== plan.nextAuthored ||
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

/**
 * 作者原稿：剪藏行的 `posts.body` 是阅读投影（备注 + 摘要），原稿在 `metadata.content`。
 * 拿投影当正文会把摘要里的 `#xxx` 当成标签证据，改写也会被下一次投影重建覆盖。
 */
function authoredOf(row: ContentRow): { authored: string; inMetadata: boolean } {
  const body = row.body ?? "";
  if (!row.metadata) return { authored: body, inMetadata: false };
  try {
    const content = (JSON.parse(row.metadata) as { content?: unknown }).content;
    if (typeof content === "string") return { authored: content, inMetadata: true };
  } catch {
    /* metadata 损坏时按正文处理。 */
  }
  return { authored: body, inMetadata: false };
}

export function planRow(row: ContentRow): RowPlan {
  const body = row.body ?? "";
  const { authored, inMetadata: authoredInMetadata } = authoredOf(row);
  const masked = maskCodeRegions(authored);
  // 正文内联标签只属于闪念；文章标签来自 frontmatter。
  const accepted =
    row.type === "memo"
      ? new Set(extractInlineTagDetails(authored).map((tag) => normalizeTagPath(tag.name)))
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
    // 形状不合法的值既不是解析产物也不是人工标签，任何内容类型都可以回收。
    if (!TAG_SHAPE.test(tag)) {
      dropped.push({ tag, reason: "shape" });
      continue;
    }
    // 文章标签只来自 frontmatter，正文里的 `#` 不是证据（ADR 0060）：不按正文判定文章存值。
    const reason = row.type === "memo" ? classifyTag(row, authored, masked, tag) : null;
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
  const nextAuthored = row.type === "memo" ? renameInlineTags(authored) : authored;
  // `body` 只在它就是作者原稿时才跟随改写（普通闪念、旧行）。剪藏行的 `body` 是阅读投影，
  // 原稿写在 `metadata.content`，改写落回那里，投影保持不动。两者相等时一起写，
  // 否则下一次运行会把旧投影当成作者原稿，脚本就不再幂等。
  const nextBody = row.body === authored ? nextAuthored : body;
  const nextMetadata = row.metadata
    ? (() => {
        try {
          const metadata = JSON.parse(row.metadata) as Record<string, unknown>;
          if (typeof metadata.content !== "string") return row.metadata;
          return JSON.stringify({ ...metadata, content: nextAuthored });
        } catch {
          return row.metadata;
        }
      })()
    : row.metadata;

  return {
    row,
    previousTags,
    nextTags,
    previousBody: row.body,
    nextBody,
    previousAuthored: authored,
    nextAuthored,
    authoredInMetadata,
    nextMetadata,
    dropped,
    renamed,
    filled,
  };
}

function printSummary(
  plans: RowPlan[],
  orphanGroups: OrphanGroup[],
  candidateTags: number,
  migrations: TagMigration[]
): void {
  const changed = plans.filter(isChanged);
  const dropped = plans.flatMap((plan) => plan.dropped.map((item) => ({ ...item, plan })));
  const filled = plans.flatMap((plan) => plan.filled.map((tag) => ({ tag, plan })));
  const renamed = plans.flatMap((plan) => plan.renamed);

  // 以作者原稿为准：剪藏行改的是 `metadata.content`，`body` 只是阅读投影。
  const rewrites = plans.filter((plan) => plan.previousAuthored !== plan.nextAuthored);

  console.log(`DB_PATH=${dbPath}`);
  console.log(`mode=${shouldApply ? "apply" : "dry-run"}`);
  // 读侧还会剔除素材不可用的内容，所以这里是候选规模，不是部署后的真实计数。
  console.log(`content_tags_candidate=${candidateTags}`);
  console.log(`changed_rows=${changed.length}`);
  console.log(`filled_values=${filled.length}`);
  console.log(`dropped_values=${dropped.length}`);
  console.log(`renamed_values=${renamed.length}`);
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
  for (const pair of migrations) {
    console.log(
      `  migrate ${JSON.stringify(pair.from)} -> ${JSON.stringify(pair.to)}${pair.deleted ? "" : " (keep row)"}`
    );
  }
}

function applyPlan(
  sqlite: Database,
  plans: RowPlan[],
  orphanGroups: OrphanGroup[],
  migrations: TagMigration[]
): number {
  // 一次写入正文与元数据：传 null 表示该列不变，避免把既有的 NULL 正文写成空串。
  const updateRow = sqlite.query(
    `UPDATE posts
     SET body = COALESCE(?, body), metadata = COALESCE(?, metadata), tags = ?, content_hash = ?,
         last_modified = ?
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
  // 同义合并后旧身份不再存在：把分组、图标、描述搬到目标 id 再删旧行，否则目标标签
  // 没有分组与图标，旧行只剩一条无人引用的空壳。
  const migrateTagRow = sqlite.query(
    `INSERT INTO tags (id, category_key, category_title, icon, description, post_count, memo_count, created_at, updated_at)
     SELECT ?, category_key, category_title, icon, description, 0, 0, created_at, ?
     FROM tags WHERE id = ?
     ON CONFLICT(id) DO UPDATE SET
       category_key = COALESCE(tags.category_key, excluded.category_key),
       category_title = COALESCE(tags.category_title, excluded.category_title),
       icon = COALESCE(tags.icon, excluded.icon),
       description = CASE WHEN tags.description = '' THEN excluded.description ELSE tags.description END,
       updated_at = excluded.updated_at`
  );
  const deleteTagRow = sqlite.query("DELETE FROM tags WHERE id = ?");
  const hasTagRow = sqlite.query("SELECT 1 AS present FROM tags WHERE id = ?");
  const now = Date.now();
  let changed = 0;

  sqlite.run("BEGIN");
  try {
    for (const pair of migrations) {
      if (!hasTagRow.get(pair.from)) continue;
      migrateTagRow.run(pair.to, now, pair.from);
      if (pair.deleted) deleteTagRow.run(pair.from);
    }
    for (const plan of plans) {
      if (!isChanged(plan)) continue;
      const tags = JSON.stringify(plan.nextTags);
      const contentHash = computePostContentHash({
        title: plan.row.title,
        excerpt: plan.row.excerpt,
        body: plan.nextBody,
      });
      // 行正文为 NULL 时不要把 NULL 写成空串：只在正文确实变化时更新该列。
      // 剪藏行的正文改动落回 `metadata.content`，`body` 留给投影重建。
      const bodyChanged = (plan.previousBody ?? "") !== plan.nextBody;
      const metadataChanged = plan.row.metadata !== plan.nextMetadata;
      if (bodyChanged || metadataChanged) {
        updateRow.run(
          bodyChanged ? plan.nextBody : null,
          metadataChanged ? plan.nextMetadata : null,
          tags,
          contentHash,
          now,
          plan.row.id
        );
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
function writeBackup(
  plans: RowPlan[],
  orphanGroups: OrphanGroup[],
  migrations: TagMigration[]
): string {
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
          previousMetadata: plan.row.metadata,
          previousContentHash: plan.row.content_hash,
          previousLastModified: plan.row.last_modified,
        })),
        orphanGroups,
        tagMigrations: migrations,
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
        `SELECT id, slug, type, title, excerpt, body, tags, metadata, public, draft, archived_at,
                content_hash, last_modified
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
        // 引用证据同样取作者原稿：剪藏行的 `nextBody` 是投影。
        for (const tag of extractInlineTagDetails(plan.nextAuthored)) {
          tags.add(normalizeTagPath(tag.name));
        }
      }
      collectAncestors(tags, referencedTags);
      if (isEligible(plan.row)) collectAncestors(tags, publicDirectory);
    }
    // 归档内容与项目分类同样引用着标签：它们的标签仍在项目页与标签详情页出现，
    // 只按「当前公开行」判孤儿会把仍在用的分组清空。
    for (const row of sqlite
      .query("SELECT tags FROM posts WHERE type IN ('post', 'memo') AND archived_at IS NOT NULL")
      .all() as Array<{ tags: string | null }>) {
      collectAncestors(parseStoredTags(row.tags), referencedTags);
    }
    for (const project of projectCatalog) {
      collectAncestors(project.techTags ?? [], referencedTags);
    }

    // 同义合并后旧身份要被搬运：删掉不能只看当前公开行，归档内容或项目分类仍在引用
    // 旧 id 时保留该行（只把分组、图标、描述搬到目标），否则归档页的标签会失去元数据。
    const migrations = [
      ...new Map(plans.flatMap((plan) => plan.renamed).map((pair) => [pair.from, pair])).values(),
    ].map((pair) => ({ ...pair, deleted: !referencedTags.has(normalizeTagPath(pair.from)) }));
    const migratedIds = new Set(migrations.map((pair) => normalizeTagPath(pair.from)));

    // 只清理确实无人引用的分组；草稿、归档内容与项目分类仍在用的标签保留分组。
    const groupedRows = sqlite
      .query(
        "SELECT id, category_key, category_title FROM tags WHERE category_key IS NOT NULL ORDER BY id"
      )
      .all() as Array<{ id: string; category_key: string | null; category_title: string | null }>;
    const orphanGroups = groupedRows
      .filter(
        (row) =>
          !migratedIds.has(normalizeTagPath(row.id)) &&
          !referencedTags.has(normalizeTagPath(row.id))
      )
      .map((row) => ({
        id: row.id,
        categoryKey: row.category_key,
        categoryTitle: row.category_title,
      }));

    printSummary(plans, orphanGroups, publicDirectory.size, migrations);

    if (!shouldApply) {
      console.log("result=no-write");
      return;
    }

    const backup = writeBackup(plans, orphanGroups, migrations);
    const changed = applyPlan(sqlite, plans, orphanGroups, migrations);
    console.log(`backup=${backup}`);
    console.log(`applied_rows=${changed}`);
    console.log("result=applied");
  } finally {
    sqlite.close();
  }
}

// 直接执行时才连接数据库；测试导入本模块只使用纯规划函数。
if (import.meta.main) main();
