/**
 * Migration from the legacy path-keyed media identity to immutable file records.
 *
 * The backfill reads existing bytes, creates file records, and (when applied)
 * pins content manifests. It never invents bytes: missing files and digest
 * mismatches are reported and skipped.
 */
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { db, initializeDB } from "@/lib/db";
import { inferPublicMediaMimeType } from "@/lib/public-media";
import { contentFileRefs, contentMedia, dataMigrations, posts } from "@/lib/schema";
import {
  collectContentMediaEntries,
  readContentMediaManifest,
  syncContentFileRefsForContent,
} from "./content-file-index";
import {
  ensureContentFile,
  recordExistingContentFile,
  resolveLegacyContentPath,
  sha256Hex,
} from "./content-files";

export interface ContentFileMigrationIssue {
  path: string;
  reason: "missing" | "mismatch" | "unsupported";
  expected?: string;
  actual?: string;
}

export interface ContentFileMigrationReport {
  applied: boolean;
  mediaRows: number;
  fileRecords: number;
  playbookRefs: number;
  contentRows: number;
  manifests: number;
  issues: ContentFileMigrationIssue[];
  unresolvedRefs: string[];
}

export const CONTENT_FILE_DATA_MIGRATION_ID = "content-files-v1";

export interface ContentFileDataMigrationResult {
  status: "skipped" | "applied" | "partial";
  report?: ContentFileMigrationReport;
}

const PLAYBOOK_MEDIA_PATTERN = /^(?:topic|project|policy)\/[^/]+\/[0-9a-f]{64}$/u;

function isPlaybookMediaPath(path: string): boolean {
  return PLAYBOOK_MEDIA_PATTERN.test(path);
}

async function readLegacyMedia(path: string): Promise<Uint8Array | null> {
  try {
    if (isPlaybookMediaPath(path)) {
      const root = join(dirname(resolve(process.env.DB_PATH || "./sqlite.db")), "playbook-media");
      return await readFile(join(root, path));
    }
    return await readFile(resolveLegacyContentPath(path));
  } catch {
    return null;
  }
}

export async function backfillContentFiles(
  input: { apply?: boolean } = {}
): Promise<ContentFileMigrationReport> {
  if (!db) await initializeDB();
  const apply = input.apply ?? false;
  const report: ContentFileMigrationReport = {
    applied: apply,
    mediaRows: 0,
    fileRecords: 0,
    playbookRefs: 0,
    contentRows: 0,
    manifests: 0,
    issues: [],
    unresolvedRefs: [],
  };

  for (const row of db.select().from(contentMedia).all()) {
    report.mediaRows += 1;
    const bytes = await readLegacyMedia(row.path);
    if (!bytes) {
      report.issues.push({ path: row.path, reason: "missing" });
      continue;
    }
    const actual = sha256Hex(bytes);
    if (actual !== row.sha256) {
      report.issues.push({
        path: row.path,
        reason: "mismatch",
        expected: row.sha256,
        actual,
      });
      continue;
    }
    if (!apply) continue;
    const mime = row.mime ?? inferPublicMediaMimeType(row.path);
    if (isPlaybookMediaPath(row.path)) {
      await recordExistingContentFile({
        bytes,
        storageKey: row.path,
        storageClass: "playbook-legacy",
        mime,
      });
      const match = /^(topic|project|policy)\/([^/]+)\//u.exec(row.path);
      if (match) {
        db.insert(contentFileRefs)
          .values({
            contentKind: `playbook_${match[1]}`,
            contentId: `${match[1]}:${match[2]}`,
            role: "playbook_resource",
            path: row.path,
            sha256: row.sha256,
            originalName: null,
            mime: null,
            indexedAt: Date.now(),
          })
          .onConflictDoNothing()
          .run();
        report.playbookRefs += 1;
      }
    } else {
      await ensureContentFile({ bytes, mime, retentionClass: "content" });
    }
    report.fileRecords += 1;
  }

  const rows = db.select().from(posts).all();
  report.contentRows = rows.length;
  for (const row of rows) {
    const hasMedia =
      collectContentMediaEntries(row).length > 0 ||
      readContentMediaManifest(row.metadata).length > 0;
    if (!apply) {
      if (hasMedia) report.manifests += 1;
      continue;
    }
    const sync = await syncContentFileRefsForContent(row.id);
    report.unresolvedRefs.push(...sync.unresolved);
    if (hasMedia) report.manifests += 1;
  }

  return report;
}

/**
 * One-time backfill executed by `bun run migrate`. DDL remains in drizzle/;
 * this registry row makes the data step idempotent and retryable.
 */
export async function runContentFileDataMigration(): Promise<ContentFileDataMigrationResult> {
  if (!db) await initializeDB();
  const existing = db
    .select()
    .from(dataMigrations)
    .where(eq(dataMigrations.id, CONTENT_FILE_DATA_MIGRATION_ID))
    .get();
  if (existing?.status === "applied") return { status: "skipped" };

  const report = await backfillContentFiles({ apply: true });
  const status =
    report.issues.length === 0 && report.unresolvedRefs.length === 0 ? "applied" : "partial";
  const detail =
    status === "applied"
      ? null
      : JSON.stringify({
          issues: report.issues,
          unresolvedRefs: report.unresolvedRefs,
        }).slice(0, 4000);
  db.insert(dataMigrations)
    .values({
      id: CONTENT_FILE_DATA_MIGRATION_ID,
      status,
      appliedAt: Date.now(),
      detail,
    })
    .onConflictDoUpdate({
      target: dataMigrations.id,
      set: { status, appliedAt: Date.now(), detail },
    })
    .run();
  return { status, report };
}
