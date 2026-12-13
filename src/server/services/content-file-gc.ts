/**
 * Content file garbage collection.
 *
 * Roots are pinned references, unexpired revision roots, files inside the
 * upload grace window, and retained upload-library files. A file is a candidate
 * only when none of those roots name its sha256.
 */
import { db, initializeDB } from "@/lib/db";
import { contentFileRefs, contentFiles } from "@/lib/schema";
import {
  ContentFileError,
  type ContentFileRecord,
  deleteContentFile,
  listContentFileRecords,
} from "./content-files";

export const CONTENT_FILE_GC_GRACE_MS = 24 * 60 * 60 * 1000;

export interface ContentFileGcCandidate {
  sha256: string;
  bytes: number;
  createdAt: number;
  retentionClass: string;
}

export interface ContentFileGcReport {
  dryRun: boolean;
  graceMs: number;
  roots: number;
  candidates: ContentFileGcCandidate[];
  deleted: ContentFileGcCandidate[];
  skippedReferenced: ContentFileGcCandidate[];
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
}

function collectPinnedRoots(): Set<string> {
  const roots = new Set<string>();
  for (const row of db.select({ sha256: contentFileRefs.sha256 }).from(contentFileRefs).all()) {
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
  const roots = collectPinnedRoots();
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
  const failed: Array<{ sha256: string; message: string }> = [];
  const missingRefs = new Set<string>();
  let releasedBytes = 0;

  for (const file of files) {
    if (roots.has(file.sha256)) continue;
    const candidate = toCandidate(file);
    candidates.push(candidate);
    if (dryRun) continue;
    try {
      await deleteContentFile(file.sha256, {
        createdBefore: now - (options.graceMs ?? CONTENT_FILE_GC_GRACE_MS),
      });
      deleted.push(candidate);
      releasedBytes += file.bytes;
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
    failed,
    missingRefs: [...missingRefs],
    releasedBytes,
  };
}
