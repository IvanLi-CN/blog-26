/**
 * Content file garbage collection.
 *
 * Roots are pinned references, unexpired revision roots, files inside the
 * upload grace window, and retained upload-library files. A file is a candidate
 * only when none of those roots name its sha256. The blob root is swept as well:
 * bytes no record names are unreachable, including the tombstones an interrupted
 * delete leaves behind.
 */
import { readdir, rm, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { eq, gte } from "drizzle-orm";
import { db, initializeDB } from "@/lib/db";
import {
  contentFileRefs,
  contentFiles,
  contentRevisionFiles,
  contentRevisions,
} from "@/lib/schema";
import {
  ContentFileError,
  type ContentFileRecord,
  contentBlobRoot,
  contentStoragePath,
  deleteContentFile,
  listContentFileRecords,
} from "./content-files";
import { CONTENT_REVISION_RETENTION_MS } from "./content-revision-service";

export const CONTENT_FILE_GC_GRACE_MS = 24 * 60 * 60 * 1000;
const TOMBSTONE_MARKER = ".deleting-";

export interface ContentFileGcCandidate {
  sha256: string;
  bytes: number;
  createdAt: number;
  retentionClass: string;
}

/**
 * Bytes under the blob root that no `content_files` row names. `tombstone` means
 * the delete removed the record but stopped before unlinking the staged file.
 */
export interface ContentFileGcOrphanBlob {
  storageKey: string;
  bytes: number;
  reason: "unrecorded" | "tombstone";
}

export interface ContentFileGcReport {
  dryRun: boolean;
  graceMs: number;
  roots: number;
  candidates: ContentFileGcCandidate[];
  deleted: ContentFileGcCandidate[];
  skippedReferenced: ContentFileGcCandidate[];
  orphanBlobs: ContentFileGcOrphanBlob[];
  /** `sha256` is the record sha256, or the blob storage key for a sweep failure. */
  failed: Array<{ sha256: string; message: string }>;
  missingRefs: string[];
  releasedBytes: number;
}

export interface ContentFileGcOptions {
  dryRun?: boolean;
  now?: number;
  graceMs?: number;
  /** Unexpired content-revision roots, supplied by the revision cleanup job. */
  revisionRoots?: Iterable<string>;
  /** Files observed before roots are computed, so a concurrent upload is not treated as old. */
  files?: Iterable<ContentFileRecord>;
  /** Sweep the blob root for unreferenced bytes. Defaults to true. */
  sweepBlobs?: boolean;
}

/** Revision roots pin bytes only while the revision is inside its retention window. */
function collectPinnedRoots(cutoff: number): Set<string> {
  const roots = new Set<string>();
  for (const row of db.select({ sha256: contentFileRefs.sha256 }).from(contentFileRefs).all()) {
    if (!row.sha256) continue;
    roots.add(row.sha256);
  }
  for (const row of db
    .select({ sha256: contentRevisionFiles.sha256 })
    .from(contentRevisionFiles)
    .innerJoin(contentRevisions, eq(contentRevisionFiles.revisionId, contentRevisions.id))
    .where(gte(contentRevisions.createdAt, cutoff))
    .all()) {
    if (!row.sha256) continue;
    roots.add(row.sha256);
  }
  return roots;
}

export function contentFileGcRoots(
  options: Pick<ContentFileGcOptions, "now" | "graceMs" | "revisionRoots" | "files"> = {}
): Set<string> {
  if (!db) throw new Error("Database is not initialized");
  const now = options.now ?? Date.now();
  const graceMs = options.graceMs ?? CONTENT_FILE_GC_GRACE_MS;
  // Revision roots pin bytes only while the revision is inside its retention window.
  const roots = collectPinnedRoots(now - CONTENT_REVISION_RETENTION_MS);
  for (const sha of options.revisionRoots ?? []) if (sha) roots.add(sha);
  for (const file of options.files ?? listContentFileRecords()) {
    if (file.retentionClass === "upload-library") roots.add(file.sha256);
    else if (file.createdAt >= now - graceMs) roots.add(file.sha256);
  }
  return roots;
}

function toCandidate(file: ContentFileRecord): ContentFileGcCandidate {
  return {
    sha256: file.sha256,
    bytes: file.bytes,
    createdAt: file.createdAt,
    retentionClass: file.retentionClass,
  };
}

async function listBlobRootEntries(): Promise<string[]> {
  try {
    return await readdir(contentBlobRoot(), { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * Every reader resolves a sha256 through `content_files` before touching the
 * blob root, so bytes no record names are unreachable. A tombstone is only
 * debris once its record is gone: until then it holds the last copy.
 */
async function collectOrphanBlobs(
  files: ContentFileRecord[],
  now: number,
  graceMs: number
): Promise<Array<{ orphan: ContentFileGcOrphanBlob; absolute: string }>> {
  const root = contentBlobRoot();
  const live = new Set<string>();
  const recordedShas = new Set<string>();
  for (const file of files) {
    recordedShas.add(file.sha256);
    if (file.storageClass === "blob") live.add(file.storageKey);
  }
  const cutoff = now - graceMs;
  const orphans: Array<{ orphan: ContentFileGcOrphanBlob; absolute: string }> = [];
  for (const relativePath of await listBlobRootEntries()) {
    const storageKey = relativePath.split(sep).join("/");
    const markerAt = storageKey.lastIndexOf(TOMBSTONE_MARKER);
    let reason: ContentFileGcOrphanBlob["reason"] | null;
    if (markerAt > 0) {
      const key = storageKey.slice(0, markerAt);
      reason = recordedShas.has(key.slice(key.lastIndexOf("/") + 1)) ? null : "tombstone";
    } else {
      reason = live.has(storageKey) ? null : "unrecorded";
    }
    if (!reason) continue;
    const absolute = join(root, relativePath);
    const info = await stat(absolute).catch(() => null);
    if (!info?.isFile() || info.mtimeMs > cutoff) continue;
    orphans.push({ orphan: { storageKey, bytes: info.size, reason }, absolute });
  }
  return orphans;
}

export async function runContentFileGc(
  options: ContentFileGcOptions = {}
): Promise<ContentFileGcReport> {
  if (!db) await initializeDB();
  const dryRun = options.dryRun ?? true;
  const now = options.now ?? Date.now();
  // Snapshot files first: anything created after this point must not be
  // eligible for deletion based on an older root snapshot.
  const files = listContentFileRecords();
  const roots = contentFileGcRoots({
    now,
    graceMs: options.graceMs,
    revisionRoots: options.revisionRoots,
    files,
  });
  const candidates: ContentFileGcCandidate[] = [];
  const deleted: ContentFileGcCandidate[] = [];
  const skippedReferenced: ContentFileGcCandidate[] = [];
  const orphanBlobs: ContentFileGcOrphanBlob[] = [];
  const failed: Array<{ sha256: string; message: string }> = [];
  const missingRefs = new Set<string>();
  let releasedBytes = 0;

  for (const file of files) {
    if (roots.has(file.sha256)) continue;
    const candidate = toCandidate(file);
    candidates.push(candidate);
    if (dryRun) continue;
    try {
      const absolute = contentStoragePath(file.storageKey, file.storageClass);
      const onDisk = await stat(absolute).catch(() => null);
      await deleteContentFile(file.sha256, {
        createdBefore: now - (options.graceMs ?? CONTENT_FILE_GC_GRACE_MS),
      });
      deleted.push(candidate);
      if (onDisk?.isFile()) releasedBytes += onDisk.size;
      else failed.push({ sha256: file.sha256, message: "Content file is missing" });
    } catch (error) {
      if (error instanceof ContentFileError && error.code === "VALIDATION") {
        skippedReferenced.push(candidate);
      } else {
        failed.push({
          sha256: file.sha256,
          message: error instanceof Error ? error.message : "Content file deletion failed",
        });
      }
    }
  }

  if (options.sweepBlobs !== false) {
    const graceMs = options.graceMs ?? CONTENT_FILE_GC_GRACE_MS;
    for (const { orphan, absolute } of await collectOrphanBlobs(files, now, graceMs)) {
      orphanBlobs.push(orphan);
      if (dryRun) continue;
      try {
        await rm(absolute, { force: true });
        releasedBytes += orphan.bytes;
      } catch (error) {
        failed.push({
          sha256: orphan.storageKey,
          message: error instanceof Error ? error.message : "Content blob deletion failed",
        });
      }
    }
  }

  const fileShas = new Set(
    db
      .select({ sha256: contentFiles.sha256 })
      .from(contentFiles)
      .all()
      .map((row) => row.sha256)
  );
  for (const row of db.select({ sha256: contentFileRefs.sha256 }).from(contentFileRefs).all()) {
    if (row.sha256 && !fileShas.has(row.sha256)) missingRefs.add(row.sha256);
  }

  return {
    dryRun,
    graceMs: options.graceMs ?? CONTENT_FILE_GC_GRACE_MS,
    roots: roots.size,
    candidates,
    deleted,
    skippedReferenced,
    orphanBlobs,
    failed,
    missingRefs: [...missingRefs],
    releasedBytes,
  };
}
