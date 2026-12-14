/**
 * Migration from the legacy path-keyed media identity to immutable file records.
 *
 * The backfill reads existing bytes, creates file records, and (when applied)
 * pins content manifests. It never invents bytes: missing files and digest
 * mismatches are reported and skipped.
 */
import { readFile, stat } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { db, initializeDB } from "@/lib/db";
import { inferPublicMediaMimeType } from "@/lib/public-media";
import { contentMedia, dataMigrations, playbookContentObjects, posts } from "@/lib/schema";
import {
  collectContentMediaEntries,
  readContentMediaManifest,
  replacePlaybookFileRefs,
  syncContentFileRefsForContent,
} from "./content-file-index";
import {
  contentStoragePath,
  ensureContentFile,
  readContentFileRecord,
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
      return await readFile(contentStoragePath(path, "playbook-legacy"));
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
  const mismatchedPaths = new Set<string>();
  const verifiedShas = new Set<string>();
  const recordedShas = new Set<string>();

  for (const row of db.select().from(contentMedia).all()) {
    report.mediaRows += 1;
    const bytes = await readLegacyMedia(row.path);
    if (!bytes) {
      report.issues.push({ path: row.path, reason: "missing" });
      continue;
    }
    const actual = sha256Hex(bytes);
    if (actual !== row.sha256) {
      mismatchedPaths.add(row.path);
      report.issues.push({
        path: row.path,
        reason: "mismatch",
        expected: row.sha256,
        actual,
      });
      continue;
    }
    verifiedShas.add(actual);
    if (!apply) continue;
    const mime = row.mime ?? inferPublicMediaMimeType(row.path);
    if (isPlaybookMediaPath(row.path)) {
      await recordExistingContentFile({
        bytes,
        storageKey: row.path,
        storageClass: "playbook-legacy",
        mime,
      });
    } else {
      await ensureContentFile({ bytes, mime, retentionClass: "content" });
    }
    recordedShas.add(actual);
  }
  // One record per sha: paths that share bytes collapse into one file record.
  report.fileRecords = (apply ? recordedShas : verifiedShas).size;

  // Rebuild Playbook refs only after every `content_media` row has registered
  // its file record. Otherwise a multi-resource object keeps refs for the
  // first row only, and GC can delete the remaining live binaries.
  for (const object of db.select().from(playbookContentObjects).all()) {
    let payload: {
      files?: Array<{ media?: unknown; sha256?: unknown }>;
      artifacts?: Array<{ media?: unknown; sha256?: unknown }>;
    };
    try {
      payload = JSON.parse(object.payload) as typeof payload;
    } catch {
      // An unreadable payload is reported, not fatal: the rest of the
      // database still has to migrate.
      report.issues.push({ path: `${object.kind}/${object.key}`, reason: "unsupported" });
      continue;
    }
    const entriesByPath = new Map<string, { path: string; sha256: string }>();
    for (const file of [...(payload.files ?? []), ...(payload.artifacts ?? [])]) {
      if (typeof file.media !== "string") continue;
      if (typeof file.sha256 !== "string") {
        report.issues.push({ path: file.media, reason: "unsupported" });
        continue;
      }
      if (!apply) {
        if (!verifiedShas.has(file.sha256) && !readContentFileRecord(file.sha256)) {
          report.unresolvedRefs.push(file.media);
          continue;
        }
        entriesByPath.set(file.media, { path: file.media, sha256: file.sha256 });
        continue;
      }
      if (!readContentFileRecord(file.sha256)) {
        report.unresolvedRefs.push(file.media);
        continue;
      }
      entriesByPath.set(file.media, { path: file.media, sha256: file.sha256 });
    }
    const entries = [...entriesByPath.values()];
    if (apply) {
      replacePlaybookFileRefs({
        contentKind: `playbook_${object.kind}`,
        contentId: object.key,
        entries,
      });
    }
    report.playbookRefs += entries.length;
  }

  const rows = db.select().from(posts).all();
  report.contentRows = rows.length;
  for (const row of rows) {
    const entries = collectContentMediaEntries(row);
    const hasMedia = entries.length > 0 || readContentMediaManifest(row.metadata).length > 0;
    if (!apply) {
      for (const entry of entries) {
        try {
          await stat(resolveLegacyContentPath(entry.path));
        } catch {
          report.unresolvedRefs.push(entry.path);
        }
      }
      if (hasMedia) report.manifests += 1;
      continue;
    }
    const sync = await syncContentFileRefsForContent(row.id, {
      unresolvedPaths: mismatchedPaths,
    });
    report.unresolvedRefs.push(...sync.unresolved);
    if (hasMedia) report.manifests += 1;
  }

  return report;
}

/**
 * One-time backfill executed by `bun run migrate`. DDL remains in drizzle/;
 * this registry row makes the data step idempotent and retryable.
 */
const MIGRATION_DETAIL_LIMIT = 8_000;

/**
 * Bounded, always-valid JSON. Truncating the serialized string would leave a
 * `detail` column nobody can parse, so the entry lists are capped instead.
 */
function serializeMigrationDetail(report: ContentFileMigrationReport): string {
  const bounded = {
    issueCount: report.issues.length,
    issues: report.issues.slice(0, 20),
    unresolvedRefCount: report.unresolvedRefs.length,
    unresolvedRefs: report.unresolvedRefs.slice(0, 20),
  };
  const detail = JSON.stringify(bounded);
  if (detail.length <= MIGRATION_DETAIL_LIMIT) return detail;
  return JSON.stringify({
    issueCount: bounded.issueCount,
    unresolvedRefCount: bounded.unresolvedRefCount,
    truncated: true,
  });
}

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
  const detail = status === "applied" ? null : serializeMigrationDetail(report);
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
