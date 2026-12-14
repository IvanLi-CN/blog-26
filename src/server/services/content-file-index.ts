/**
 * Content media manifests and the derived `content_file_refs` index.
 *
 * The manifest lives on the content row (`metadata.media`) and pins each
 * path/role to a sha256 at save time. The index is a rebuildable projection;
 * it is never the source of truth for a reference.
 */
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { and, eq, ne } from "drizzle-orm";
import {
  buildCanonicalDocument,
  type ContentRecord,
  isMediaTargetPath,
} from "@/lib/content-repo/canonical";
import { db, initializeDB } from "@/lib/db";
import { getPostCoverCandidates } from "@/lib/post-cover";
import {
  inferPublicMediaMimeType,
  isExternalMediaUrl,
  isPublishedPublicAssetUrl,
  resolveContentMediaPath,
} from "@/lib/public-media";
import { contentFileRefs, posts } from "@/lib/schema";
import {
  ContentFileError,
  ensureContentFile,
  readContentFileRecord,
  resolveLegacyContentPath,
} from "./content-files";

export type ContentFileRole = "cover" | "content" | "attachment" | "playback" | "playbook_resource";

const CONTENT_FILE_ROLES: Record<ContentFileRole, true> = {
  cover: true,
  content: true,
  attachment: true,
  playback: true,
  playbook_resource: true,
};

export interface ContentMediaEntry {
  path: string;
  role: ContentFileRole;
  sha256: string | null;
  originalName?: string | null;
  mime?: string | null;
}

export interface ContentFileSyncReport {
  contentId: string;
  contentKind: string;
  entries: number;
  resolved: number;
  unresolved: string[];
}

class StaleContentFileSync extends Error {
  constructor() {
    super("Content changed while syncing file references; retry");
    this.name = "StaleContentFileSync";
  }
}

export interface PreparedContentFileRefs {
  entries: ContentMediaEntry[];
  metadata: string | null;
  unresolved: string[];
}

type ContentRefWriter = Pick<typeof db, "update" | "delete" | "insert">;

export interface ContentFileRebuildReport {
  dryRun: boolean;
  contents: number;
  entries: number;
  skipped: number;
  missingFiles: string[];
}

export interface PlaybookFileRefEntry {
  path: string;
  sha256: string;
  originalName?: string | null;
  mime?: string | null;
}

type ContentRow = typeof posts.$inferSelect;

const MARKDOWN_TARGET_PATTERN = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/gu;
const HTML_MEDIA_TAG_PATTERN = /<(?:img|video|source|a)\b[^>]*>/giu;
const HTML_MEDIA_ATTRIBUTE_PATTERN =
  /\s(?:src|poster|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu;
const VIDEO_EXTENSION_PATTERN = /\.(?:mp4|mov|m4v|webm|ogv)$/iu;

function parseMetadataObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function normalizeContentMediaPath(value: string): string | null {
  const clean = value
    .replace(/\\/gu, "/")
    .replace(/^\.?\//u, "")
    .replace(/^\/+/u, "");
  const segments = clean.split("/").filter(Boolean);
  if (!segments.length || segments.some((segment) => segment === ".." || segment === "."))
    return null;
  return segments.join("/");
}

function canonicalRecord(row: ContentRow): ContentRecord {
  return {
    id: row.id,
    type: row.type,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    body: row.body,
    draft: row.draft,
    public: row.public,
    category: row.category,
    tags: row.tags,
    author: row.author,
    image: row.image,
    publishDate: row.publishDate,
    updateDate: row.updateDate,
    filePath: row.filePath,
    metadata: row.metadata,
  };
}

function mediaRoleForPath(path: string, fallback: ContentFileRole): ContentFileRole {
  if (fallback === "cover" || fallback === "attachment" || fallback === "playback") return fallback;
  return VIDEO_EXTENSION_PATTERN.test(path) ? "playback" : fallback;
}

function addResolvedEntry(
  entries: ContentMediaEntry[],
  rawPath: string | null | undefined,
  role: ContentFileRole,
  originalName?: string | null
) {
  if (!rawPath || !isMediaTargetPath(rawPath)) return;
  if (
    isPublishedPublicAssetUrl(rawPath) ||
    isPublishedPublicAssetUrl(rawPath.startsWith("/") ? rawPath : `/${rawPath}`)
  )
    return;
  const path = normalizeContentMediaPath(rawPath);
  if (!path) return;
  if (entries.some((entry) => entry.path === path)) return;
  entries.push({
    path,
    role: mediaRoleForPath(path, role),
    sha256: null,
    originalName: originalName ?? basename(path),
    mime: inferPublicMediaMimeType(path),
  });
}

function addEntry(
  entries: ContentMediaEntry[],
  rawPath: string | null | undefined,
  role: ContentFileRole,
  markdownFilePath: string,
  originalName?: string | null
) {
  if (!rawPath) return;
  const resolved = resolveContentMediaPath(rawPath, markdownFilePath);
  if (!resolved) return;
  addResolvedEntry(entries, resolved, role, originalName);
}

function collectAttachments(metadata: string | null | undefined) {
  const raw = parseMetadataObject(metadata).attachments;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const candidate = item as Record<string, unknown>;
      if (typeof candidate.path !== "string" || !candidate.path.trim()) return null;
      return {
        path: candidate.path,
        filename: typeof candidate.filename === "string" ? candidate.filename : null,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

/**
 * Collect the path/role pairs a content row references. Post/memo use the
 * canonical document builder so path normalization matches repository sync;
 * projects fall back to a Markdown scan because they are outside that layout.
 */
export function collectContentMediaEntries(row: ContentRow): ContentMediaEntry[] {
  const markdownFilePath = row.filePath?.trim() || row.id;
  const entries: ContentMediaEntry[] = [];

  if (row.type === "post" || row.type === "memo") {
    const document = buildCanonicalDocument(canonicalRecord(row), { clipping: null });
    for (const path of document.media) addResolvedEntry(entries, path, "content");
  } else {
    for (const match of row.body.matchAll(MARKDOWN_TARGET_PATTERN)) {
      addEntry(entries, match[1] ?? null, "content", markdownFilePath);
    }
  }

  for (const tag of row.body.matchAll(HTML_MEDIA_TAG_PATTERN)) {
    for (const attribute of tag[0].matchAll(HTML_MEDIA_ATTRIBUTE_PATTERN)) {
      addEntry(
        entries,
        attribute[1] ?? attribute[2] ?? attribute[3] ?? null,
        "content",
        markdownFilePath
      );
    }
  }

  for (const attachment of collectAttachments(row.metadata)) {
    const role: ContentFileRole = VIDEO_EXTENSION_PATTERN.test(attachment.path)
      ? "playback"
      : "attachment";
    addEntry(entries, attachment.path, role, markdownFilePath, attachment.filename);
  }

  // Cover candidates come last: addEntry keeps the first role for a path, so a
  // body image that the facade also advertises as a cover stays content, and
  // only covers absent from the body are pinned as cover.
  if (row.type === "post") {
    for (const candidate of getPostCoverCandidates({
      image: row.image,
      metadata: parseMetadataObject(row.metadata),
      body: row.body,
    })) {
      if (isExternalMediaUrl(candidate)) continue;
      addEntry(entries, candidate, "cover", markdownFilePath);
    }
  } else if (row.image) {
    addEntry(entries, row.image, "cover", markdownFilePath);
  }

  return entries;
}

export function readContentMediaManifest(metadata: string | null | undefined): ContentMediaEntry[] {
  const raw = parseMetadataObject(metadata).media;
  if (!Array.isArray(raw)) return [];
  const entries: ContentMediaEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.path !== "string" || !candidate.path.trim()) continue;
    if (typeof candidate.role !== "string" || !candidate.role.trim()) continue;
    if (!Object.hasOwn(CONTENT_FILE_ROLES, candidate.role)) continue;
    const path = normalizeContentMediaPath(candidate.path);
    if (!path) continue;
    entries.push({
      path,
      role: candidate.role as ContentFileRole,
      sha256: typeof candidate.sha256 === "string" && candidate.sha256 ? candidate.sha256 : null,
      originalName:
        typeof candidate.originalName === "string" ? candidate.originalName : basename(path),
      mime: typeof candidate.mime === "string" ? candidate.mime : inferPublicMediaMimeType(path),
    });
  }
  return entries;
}

export function writeContentMediaManifest(
  metadata: string | null | undefined,
  entries: ContentMediaEntry[]
): string {
  const base = parseMetadataObject(metadata);
  return JSON.stringify({
    ...base,
    mediaVersion: 1,
    media: entries.map((entry) => ({
      path: entry.path,
      role: entry.role,
      sha256: entry.sha256,
      originalName: entry.originalName ?? basename(entry.path),
      mime: entry.mime ?? inferPublicMediaMimeType(entry.path),
    })),
  });
}

async function resolveEntrySha(path: string): Promise<string | null> {
  let absolute: string;
  try {
    absolute = resolveLegacyContentPath(path);
  } catch (error) {
    if (error instanceof ContentFileError && error.code === "IO") return null;
    throw error;
  }
  let bytes: Uint8Array;
  try {
    bytes = await readFile(absolute);
  } catch {
    return null;
  }
  const record = await ensureContentFile({
    bytes,
    mime: inferPublicMediaMimeType(path),
    retentionClass: "content",
  });
  return record.sha256;
}

/**
 * Pin the content's current media references and replace its derived index
 * rows. Unchanged paths keep their previous sha; only new paths read the file.
 */
export async function prepareContentFileRefs(
  row: ContentRow,
  options: {
    /** Metadata before the current write; lets unchanged paths keep their pin. */
    previousMetadata?: string | null;
    /** Paths whose bytes were replaced and must be re-resolved. */
    repinPaths?: ReadonlySet<string>;
    /** Paths that must stay unpinned, for example legacy digest mismatches. */
    unresolvedPaths?: ReadonlySet<string>;
  } = {}
): Promise<PreparedContentFileRefs> {
  const previous = readContentMediaManifest(options.previousMetadata ?? row.metadata);
  const previousByPath = new Map(previous.map((entry) => [entry.path, entry]));
  const collected = collectContentMediaEntries(row);
  const entries: ContentMediaEntry[] = [];
  const unresolved: string[] = [];
  const repinPaths = new Set(
    [...(options.repinPaths ?? [])]
      .map((path) => normalizeContentMediaPath(path))
      .filter((path): path is string => path !== null)
  );
  const unresolvedPaths = new Set(
    [...(options.unresolvedPaths ?? [])]
      .map((path) => normalizeContentMediaPath(path))
      .filter((path): path is string => path !== null)
  );

  for (const entry of collected) {
    const forcedUnresolved = unresolvedPaths.has(entry.path);
    const previousSha =
      forcedUnresolved || repinPaths.has(entry.path)
        ? null
        : (previousByPath.get(entry.path)?.sha256 ?? null);
    let sha256 = previousSha;
    if (!forcedUnresolved && sha256 && !readContentFileRecord(sha256)) sha256 = null;
    if (!forcedUnresolved && !sha256) sha256 = await resolveEntrySha(entry.path);
    if (!sha256) unresolved.push(entry.path);
    entries.push({
      ...entry,
      sha256,
      originalName:
        entry.originalName ?? previousByPath.get(entry.path)?.originalName ?? basename(entry.path),
      mime:
        entry.mime ?? previousByPath.get(entry.path)?.mime ?? inferPublicMediaMimeType(entry.path),
    });
  }

  const metadata =
    entries.length > 0 || previous.length > 0
      ? writeContentMediaManifest(row.metadata, entries)
      : row.metadata;
  return { entries, metadata, unresolved };
}

export function applyContentFileRefs(
  tx: ContentRefWriter,
  row: ContentRow,
  prepared: PreparedContentFileRefs
): void {
  const indexedAt = Date.now();
  if (prepared.metadata !== row.metadata)
    tx.update(posts).set({ metadata: prepared.metadata }).where(eq(posts.id, row.id)).run();
  tx.delete(contentFileRefs)
    .where(and(eq(contentFileRefs.contentKind, row.type), eq(contentFileRefs.contentId, row.id)))
    .run();
  if (prepared.entries.length === 0) return;
  tx.insert(contentFileRefs)
    .values(
      prepared.entries.map((entry) => ({
        contentKind: row.type,
        contentId: row.id,
        role: entry.role,
        path: entry.path,
        sha256: entry.sha256,
        originalName: entry.originalName ?? basename(entry.path),
        mime: entry.mime ?? inferPublicMediaMimeType(entry.path),
        indexedAt,
      }))
    )
    .run();
}

/**
 * Pin the content's current media references and replace its derived index
 * rows. Unchanged paths keep their previous sha; only new paths read the file.
 */
export async function syncContentFileRefsForContent(
  contentId: string,
  options: { repinPaths?: ReadonlySet<string>; unresolvedPaths?: ReadonlySet<string> } = {}
): Promise<ContentFileSyncReport> {
  if (!db) await initializeDB();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = db.select().from(posts).where(eq(posts.id, contentId)).get();
    if (!row) throw new Error(`Content not found: ${contentId}`);
    const prepared = await prepareContentFileRefs(row, {
      repinPaths: options.repinPaths,
      unresolvedPaths: options.unresolvedPaths,
    });
    try {
      db.transaction((tx) => {
        const current = tx.select().from(posts).where(eq(posts.id, contentId)).get();
        if (
          !current ||
          current.body !== row.body ||
          current.metadata !== row.metadata ||
          current.image !== row.image ||
          current.title !== row.title ||
          current.filePath !== row.filePath
        )
          throw new StaleContentFileSync();
        applyContentFileRefs(tx, row, prepared);
      });
      return {
        contentId,
        contentKind: row.type,
        entries: prepared.entries.length,
        resolved: prepared.entries.filter((entry) => entry.sha256 !== null).length,
        unresolved: prepared.unresolved,
      };
    } catch (error) {
      if (!(error instanceof StaleContentFileSync) || attempt === 2) throw error;
    }
  }
  throw new StaleContentFileSync();
}

/**
 * Rebuild the index from content manifests only. No path is resolved and no
 * file record is created; entries whose sha is absent from `content_files` are
 * reported and skipped. Playbook rows are preserved: their payload owns that
 * projection, and dropping them here would remove live GC roots.
 */
export function rebuildContentFileRefs(
  options: { dryRun?: boolean } = {}
): ContentFileRebuildReport {
  if (!db) throw new Error("Database is not initialized");
  let contents = 0;
  let entries = 0;
  let skipped = 0;
  const missingFiles = new Set<string>();
  const plan: Array<{ row: typeof posts.$inferSelect; entries: ContentMediaEntry[] }> = [];

  const rows = db.select().from(posts).all();
  for (const row of rows) {
    const manifest = readContentMediaManifest(row.metadata);
    if (manifest.length === 0) {
      if (collectContentMediaEntries(row).length > 0) skipped += 1;
      continue;
    }
    const insertable = manifest.filter((entry) => {
      if (!entry.sha256) return true;
      if (readContentFileRecord(entry.sha256)) return true;
      missingFiles.add(entry.sha256);
      return false;
    });
    if (insertable.length === 0) continue;
    contents += 1;
    entries += insertable.length;
    plan.push({ row, entries: insertable });
  }

  if (!options.dryRun) {
    db.transaction((tx) => {
      // Playbook payloads own their `playbook_resource` rows. Every other row
      // is a content manifest projection, including stale rows whose content
      // row was deleted.
      tx.delete(contentFileRefs).where(ne(contentFileRefs.role, "playbook_resource")).run();
      for (const item of plan) {
        tx.insert(contentFileRefs)
          .values(
            item.entries.map((entry) => ({
              contentKind: item.row.type,
              contentId: item.row.id,
              role: entry.role,
              path: entry.path,
              sha256: entry.sha256,
              originalName: entry.originalName ?? basename(entry.path),
              mime: entry.mime ?? inferPublicMediaMimeType(entry.path),
              indexedAt: Date.now(),
            }))
          )
          .run();
      }
    });
  }

  return {
    dryRun: Boolean(options.dryRun),
    contents,
    entries,
    skipped,
    missingFiles: [...missingFiles],
  };
}

/** One query per content row for the public facade's media reference list. */
export function readContentFileRefMap(
  contentKind: string,
  contentId: string
): Map<string, string | null> {
  const result = new Map<string, string | null>();
  if (!db) return result;
  const rows = db
    .select({ path: contentFileRefs.path, sha256: contentFileRefs.sha256 })
    .from(contentFileRefs)
    .where(
      and(eq(contentFileRefs.contentKind, contentKind), eq(contentFileRefs.contentId, contentId))
    )
    .all();
  for (const row of rows) {
    if (!result.has(row.path)) result.set(row.path, row.sha256 ?? null);
  }
  return result;
}

/** Drop a content's derived refs when a sync scan deletes its row. */
export function deleteContentFileRefs(contentKind: string, contentId: string): void {
  if (!db) return;
  db.delete(contentFileRefs)
    .where(
      and(eq(contentFileRefs.contentKind, contentKind), eq(contentFileRefs.contentId, contentId))
    )
    .run();
}

/** Replace the `playbook_resource` refs for one Playbook object. */
export function replacePlaybookFileRefs(input: {
  contentKind: string;
  contentId: string;
  entries: PlaybookFileRefEntry[];
}): void {
  if (!db) return;
  const indexedAt = Date.now();
  db.transaction((tx) => {
    tx.delete(contentFileRefs)
      .where(
        and(
          eq(contentFileRefs.contentKind, input.contentKind),
          eq(contentFileRefs.contentId, input.contentId),
          eq(contentFileRefs.role, "playbook_resource")
        )
      )
      .run();
    if (input.entries.length === 0) return;
    tx.insert(contentFileRefs)
      .values(
        input.entries.map((entry) => ({
          contentKind: input.contentKind,
          contentId: input.contentId,
          role: "playbook_resource",
          path: entry.path,
          sha256: entry.sha256,
          originalName: entry.originalName ?? basename(entry.path),
          mime: entry.mime ?? null,
          indexedAt,
        }))
      )
      .run();
  });
}
