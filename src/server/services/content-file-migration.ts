/**
 * Migration from the legacy path-keyed media identity to immutable file records.
 *
 * The backfill reads existing bytes, creates file records, and (when applied)
 * pins content manifests. It never invents bytes: missing files and digest
 * mismatches are reported and skipped.
 */
import { readFile, stat } from "node:fs/promises";
import { and, eq } from "drizzle-orm";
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
  const processedPlaybookObjects = new Set<string>();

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
        const kind = match[1] as "topic" | "project" | "policy";
        const slug = match[2];
        const key = `${kind}:${slug}`;
        if (!processedPlaybookObjects.has(key)) {
          processedPlaybookObjects.add(key);
          const object = db
            .select()
            .from(playbookContentObjects)
            .where(
              and(eq(playbookContentObjects.kind, kind), eq(playbookContentObjects.slug, slug))
            )
            .get();
          if (object) {
            const payload = JSON.parse(object.payload) as {
              files?: Array<{ media?: unknown; sha256?: unknown }>;
              artifacts?: Array<{ media?: unknown; sha256?: unknown }>;
            };
            const entries = [...(payload.files ?? []), ...(payload.artifacts ?? [])].flatMap(
              (file) =>
                typeof file.media === "string" &&
                typeof file.sha256 === "string" &&
                readContentFileRecord(file.sha256)
                  ? [{ path: file.media, sha256: file.sha256 }]
                  : []
            );
            replacePlaybookFileRefs({
              contentKind: `playbook_${kind}`,
              contentId: key,
              entries,
            });
            report.playbookRefs += entries.length;
          }
        }
      }
    } else {
      await ensureContentFile({ bytes, mime, retentionClass: "content" });
    }
    report.fileRecords += 1;
  }

  const rows = db.select().from(posts).all();
  report.contentRows = rows.length;
  const mismatchedPaths = new Set(
    report.issues.filter((issue) => issue.reason === "mismatch").map((issue) => issue.path)
  );
  for (const row of rows) {
    const entries = collectContentMediaEntries(row);
    const hasMedia = entries.length > 0 || readContentMediaManifest(row.metadata).length > 0;
    const hasMismatch = entries.some((entry) => mismatchedPaths.has(entry.path));
    if (!apply || hasMismatch) {
      if (!apply) {
        for (const entry of entries) {
          try {
            await stat(resolveLegacyContentPath(entry.path));
          } catch {
            report.unresolvedRefs.push(entry.path);
          }
        }
      }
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
