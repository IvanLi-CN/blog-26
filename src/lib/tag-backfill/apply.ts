import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { computePostContentHash } from "@/lib/post-body-contract-server";
import { projectCatalog } from "@/lib/project-catalog";
import { normalizeTagPath } from "@/lib/tag-directory";
import { extractInlineTagDetails } from "@/lib/tag-parser";
import {
  type ContentRow,
  collectAncestors,
  isChanged,
  isEligible,
  type OrphanGroup,
  parseStoredTags,
  planRow,
  type RowPlan,
  type TagMigration,
} from "./plan";

export type TagBackfillMode = "dry-run" | "apply";

export type TagBackfillInput = {
  dbPath: string;
  /** `apply` 时写备份的目录；`dry-run` 不使用。 */
  backupDir: string;
  mode: TagBackfillMode;
};

export type TagBackfillResult = {
  mode: TagBackfillMode;
  dbPath: string;
  /** 候选规模：读侧还会剔除素材不可用的内容，所以不是目录的真实计数。 */
  candidateTags: number;
  changedRows: number;
  filled: number;
  dropped: number;
  renamed: number;
  bodyRewrites: number;
  orphanGroups: number;
  appliedRows: number;
  backupPath: string | null;
  drops: Array<{ tag: string; reason: string; type: string; slug: string }>;
  fills: Array<{ tag: string; type: string; slug: string }>;
  rewrites: Array<{ type: string; slug: string }>;
  renames: Array<{ from: string; to: string }>;
  ungroups: string[];
  migrations: TagMigration[];
};

type TagRowSnapshot = Record<string, string | number | null>;

/**
 * 迁移既改目标行又删来源行，两条都要留快照，否则备份还原不回被删掉的元数据。
 */
export function buildBackupPayload(
  sqlite: Database,
  plans: RowPlan[],
  orphanGroups: OrphanGroup[],
  migrations: TagMigration[]
) {
  const readTagRow = sqlite.query("SELECT * FROM tags WHERE id = ?");
  return {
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
    tagMigrations: migrations.map((pair) => ({
      ...pair,
      fromRow: (readTagRow.get(pair.from) as TagRowSnapshot | null) ?? null,
      toRow: (readTagRow.get(pair.to) as TagRowSnapshot | null) ?? null,
    })),
  };
}

type TagBackfillBackup = ReturnType<typeof buildBackupPayload>;

/**
 * 快照 MUST 在写入前读（迁移会删掉来源行），文件却留到写入成功后再落：备份存在
 * 就等于这次变更真的进了库，回滚不会留下一条描述未发生变更的记录。
 */
function writeBackupFile(backupDir: string, payload: TagBackfillBackup): string {
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(backupDir, `tag-backfill-${stamp}-${randomUUID().slice(0, 8)}.json`);
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
  return file;
}

/**
 * 写入计划结果。调用方 MUST 已经持有写事务：规划与写入必须同处一个事务，否则两者
 * 之间落地的保存会被计划里的旧值覆盖。
 */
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
  return changed;
}

type Planned = {
  plans: RowPlan[];
  changed: RowPlan[];
  migrations: TagMigration[];
  orphanGroups: OrphanGroup[];
  candidateTags: number;
  drops: TagBackfillResult["drops"];
  fills: TagBackfillResult["fills"];
  rewrites: TagBackfillResult["rewrites"];
  renames: TagBackfillResult["renames"];
};

function collectPlan(sqlite: Database): Planned {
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
  const migrations: TagMigration[] = [
    ...new Map(plans.flatMap((plan) => plan.renamed).map((pair) => [pair.from, pair])).values(),
  ].map((pair) => ({ ...pair, deleted: !referencedTags.has(normalizeTagPath(pair.from)) }));
  const migratedIds = new Set(migrations.map((pair) => normalizeTagPath(pair.from)));

  // 只清理确实无人引用的分组；草稿、归档内容与项目分类仍在用的标签保留分组。
  const groupedRows = sqlite
    .query(
      "SELECT id, category_key, category_title FROM tags WHERE category_key IS NOT NULL ORDER BY id"
    )
    .all() as Array<{ id: string; category_key: string | null; category_title: string | null }>;
  const orphanGroups: OrphanGroup[] = groupedRows
    .filter(
      (row) =>
        !migratedIds.has(normalizeTagPath(row.id)) && !referencedTags.has(normalizeTagPath(row.id))
    )
    .map((row) => ({
      id: row.id,
      categoryKey: row.category_key,
      categoryTitle: row.category_title,
    }));

  return {
    plans,
    changed: plans.filter(isChanged),
    migrations,
    orphanGroups,
    candidateTags: publicDirectory.size,
    drops: plans.flatMap((plan) =>
      plan.dropped.map((item) => ({
        tag: item.tag,
        reason: item.reason,
        type: plan.row.type,
        slug: plan.row.slug,
      }))
    ),
    fills: plans.flatMap((plan) =>
      plan.filled.map((tag) => ({ tag, type: plan.row.type, slug: plan.row.slug }))
    ),
    renames: plans.flatMap((plan) => plan.renamed),
    rewrites: plans
      .filter((plan) => plan.previousAuthored !== plan.nextAuthored)
      .map((plan) => ({ type: plan.row.type, slug: plan.row.slug })),
  };
}

/**
 * 按写入规则重建存量标签（ADR 0060）。
 *
 * `dry-run` 只规划并返回将要发生的改动；`apply` 在一个写事务里规划、备份、改写。
 * 幂等：重复执行不产生新改动，解析器变更后重跑即可。
 */
export function runTagBackfill(input: TagBackfillInput): TagBackfillResult {
  // dry-run 只读：DB_PATH 指错时不会顺手建出空库，只读副本也能直接巡检。
  // 只给只读路径传选项对象：bun 1.4.2 的 `readonly: false` 会以 SQLITE_MISUSE 打开失败。
  const sqlite =
    input.mode === "dry-run"
      ? new Database(input.dbPath, { readonly: true })
      : new Database(input.dbPath);
  // 应用连接写锁优先排队而不是报错：短事务里等一会儿比失败好。
  sqlite.exec("PRAGMA busy_timeout = 5000");
  try {
    // 与运行中的应用共用一个库文件：写锁必须先于读取，否则读计划与写回之间落地的
    // 保存会被计划里的旧值覆盖，备份记录的也是被覆盖前的状态。
    if (input.mode === "apply") sqlite.run("BEGIN IMMEDIATE");
    try {
      const planned = collectPlan(sqlite);
      const result: TagBackfillResult = {
        mode: input.mode,
        dbPath: input.dbPath,
        candidateTags: planned.candidateTags,
        changedRows: planned.changed.length,
        filled: planned.fills.length,
        dropped: planned.drops.length,
        renamed: planned.renames.length,
        bodyRewrites: planned.rewrites.length,
        orphanGroups: planned.orphanGroups.length,
        appliedRows: 0,
        backupPath: null,
        drops: planned.drops,
        fills: planned.fills,
        rewrites: planned.rewrites,
        renames: planned.renames,
        ungroups: planned.orphanGroups.map((group) => group.id),
        migrations: planned.migrations,
      };

      if (input.mode === "apply") {
        if (planned.changed.length > 0 || planned.orphanGroups.length > 0) {
          const payload = buildBackupPayload(
            sqlite,
            planned.plans,
            planned.orphanGroups,
            planned.migrations
          );
          result.appliedRows = applyPlan(
            sqlite,
            planned.plans,
            planned.orphanGroups,
            planned.migrations
          );
          result.backupPath = writeBackupFile(input.backupDir, payload);
        }
        sqlite.run("COMMIT");
      }
      return result;
    } catch (error) {
      // SQLite 在部分语句失败时已自行回滚，此时再 ROLLBACK 会盖掉真正的错误。
      if (sqlite.inTransaction) sqlite.run("ROLLBACK");
      throw error;
    }
  } finally {
    sqlite.close();
  }
}
