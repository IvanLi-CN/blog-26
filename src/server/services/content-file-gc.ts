/**
 * Content file garbage collection.
 *
 * Roots are pinned references, unexpired revision roots, files inside the
 * upload grace window, and retained upload-library files. A file is a candidate
 * only when none of those roots name its sha256.
 */
import { db, initializeDB } from "@/lib/db";
import { contentFileRefs } from "@/lib/schema";
import { type ContentFileRecord, deleteContentFile, listContentFileRecords } from "./content-files";

export const CONTENT_FILE_GC_GRACE_MS = 24 * 60 * 60 * 1000;

export interface ContentFileGcCandidate {
  sha256: string;
  bytes: number;
  createdAt: number;
  retentionClass: string;
}

export interface ContentFileGcReport {
  dryRun: boolean;
  roots: number;
  candidates: ContentFileGcCandidate[];
  deleted: ContentFileGcCandidate[];
  skippedReferenced: ContentFileGcCandidate[];
  missingRefs: string[];
  releasedBytes: number;
}

export interface ContentFileGcOptions {
  dryRun?: boolean;
  now?: number;
  graceMs?: number;
  /** Unexpired content-revision roots, supplied by the revision cleanup job. */
  revisionRoots?: Iterable<string>;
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
  options: Pick<ContentFileGcOptions, "now" | "graceMs" | "revisionRoots"> = {}
): Set<string> {
  if (!db) throw new Error("Database is not initialized");
  const now = options.now ?? Date.now();
  const graceMs = options.graceMs ?? CONTENT_FILE_GC_GRACE_MS;
  const roots = collectPinnedRoots();
  for (const sha of options.revisionRoots ?? []) if (sha) roots.add(sha);
  for (const file of listContentFileRecords()) {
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
  const roots = contentFileGcRoots({
    now,
    graceMs: options.graceMs,
    revisionRoots: options.revisionRoots,
  });
  const files = listContentFileRecords();
  const candidates: ContentFileGcCandidate[] = [];
  const deleted: ContentFileGcCandidate[] = [];
  const skippedReferenced: ContentFileGcCandidate[] = [];
  const missingRefs = new Set<string>();
  let releasedBytes = 0;

  for (const file of files) {
    if (roots.has(file.sha256)) continue;
    const candidate = toCandidate(file);
    candidates.push(candidate);
    if (dryRun) continue;
    try {
      await deleteContentFile(file.sha256);
      deleted.push(candidate);
      releasedBytes += file.bytes;
    } catch {
      skippedReferenced.push(candidate);
      missingRefs.add(file.sha256);
    }
  }

  return {
    dryRun,
    roots: roots.size,
    candidates,
    deleted,
    skippedReferenced,
    missingRefs: [...missingRefs],
    releasedBytes,
  };
}
