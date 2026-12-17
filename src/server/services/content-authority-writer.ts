/**
 * Database-authority content writer.
 *
 * When `CONTENT_AUTHORITY=database` the content library is authoritative: no
 * Markdown content files exist and no local source scan runs. Authored content
 * lives in `posts.metadata` (`content` is the authored body, every other key is
 * the authored frontmatter). `posts.body` stays the reading projection and
 * `memo_clippings` stays the clipping projection, so repository sync and the
 * clipping runtime keep observing the same shapes as the local file flow.
 */
import { and, eq } from "drizzle-orm";
import { clearSearchCache } from "@/lib/ai/search-cache";
import {
  buildCanonicalDocument,
  type ContentClippingFrontmatter,
  type ContentRecord,
  sha256Hex,
} from "@/lib/content-repo/canonical";
import { db } from "@/lib/db";
import {
  buildMemoExcerpt,
  extractTextSummary,
  MEMO_EXCERPT_MAX_LENGTH,
} from "@/lib/markdown-utils";
import { type ClippingRecognition, recognizeMemoClipping } from "@/lib/memo-clipping";
import { contentFileRefs, contentRepoBaselines, memoClippings, posts } from "@/lib/schema";
import { mergeAuthoredTags } from "@/lib/tag-parser";
import {
  clippingCreator,
  clippingIdForMemo,
  projectClippingMemoFromContent,
  storedAuthoredBody,
} from "@/server/clipping/store";
import { applyContentFileRefs, prepareContentFileRefs } from "./content-file-index";
import {
  type ContentRevisionChangeKind,
  type ContentRevisionContext,
  type ContentWriteTransaction,
  recordContentRevision,
  runContentWriteTransaction,
} from "./content-revision-service";

export type AuthoredKind = "post" | "project" | "memo";
export type ContentRow = typeof posts.$inferSelect;

export interface SaveAuthoredContentInput {
  kind: AuthoredKind;
  id: string;
  slug: string;
  body: string;
  frontmatter?: Record<string, unknown>;
  row?: ContentRow | null;
  filePath?: string | null;
  title?: string | null;
  excerpt?: string | null;
  publishDate?: number | null;
  updateDate?: number | null;
  draft?: boolean;
  public?: boolean;
  category?: string | null;
  tags?: string[];
  author?: string | null;
  image?: string | null;
  createdVia?: string | null;
  dataSource?: string;
  source?: string;
  lastModified?: number;
  /** When set, record a content revision in the same transaction as the write. */
  revision?: { changeKind: ContentRevisionChangeKind; actor: ContentRevisionContext };
}

export interface SavedAuthoredContent {
  row: ContentRow;
  contentHash: string;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function asTimestamp(value: unknown): number | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function frontmatterTags(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((tag): tag is string => typeof tag === "string");
}

function storedTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

export function authoredExcerpt(body: string, maxLength = MEMO_EXCERPT_MAX_LENGTH): string {
  return extractTextSummary(body, maxLength);
}

export function toContentRecord(row: ContentRow): ContentRecord {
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

/** Canonical repository projection of a memo's clipping reference. */
export function memoClippingFrontmatter(contentId: string): ContentClippingFrontmatter | null {
  const clipping = db.select().from(memoClippings).where(eq(memoClippings.memoId, contentId)).get();
  return clipping?.targetUrl ? { targetUrl: clipping.targetUrl } : null;
}

function patchManifest(raw: string | null | undefined, patch: Record<string, unknown>): string {
  let base: Record<string, unknown> = {};
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        base = parsed as Record<string, unknown>;
    } catch {
      /* Rebuildable index; fall back to a minimal manifest. */
    }
  }
  return JSON.stringify({
    schemaVersion: 1,
    previousConversations: [],
    versions: [],
    ...base,
    ...patch,
  });
}

/**
 * The clipping projection row depends on the authored body and on an async
 * creator lookup, so everything that is not a database write is resolved before
 * the content transaction; the row itself is written inside it.
 */
type MemoClippingPlan =
  | { enabled: false }
  | { enabled: true; fallbackId: string; creatorId: string | null; targetUrl: string };

async function prepareMemoClippingPlan(
  memoId: string,
  recognition: ClippingRecognition,
  frontmatter: Record<string, unknown>
): Promise<MemoClippingPlan> {
  if (!recognition.enabled) return { enabled: false };
  return {
    enabled: true,
    fallbackId: clippingIdForMemo(memoId, frontmatter),
    creatorId: await clippingCreator(frontmatter, memoId),
    targetUrl: recognition.targetUrl,
  };
}

/**
 * Keep the clipping index aligned with the authored memo. The runtime still owns
 * versions and conversations; this only refreshes the projection fields that the
 * repository sync and public surfaces read. It writes through the caller's
 * transaction so a failed content write cannot leave the projection ahead of the
 * memo it describes.
 */
function applyMemoClippingRow(
  tx: ContentWriteTransaction,
  memoId: string,
  plan: MemoClippingPlan
): void {
  const existing = tx.select().from(memoClippings).where(eq(memoClippings.memoId, memoId)).get();
  if (!plan.enabled) {
    if (!existing) return;
    const updatedAt = Date.now();
    tx.update(memoClippings)
      .set({
        enabled: false,
        deleted: false,
        targetUrl: null,
        updatedAt,
        manifest: patchManifest(existing.manifest, {
          enabled: false,
          deleted: false,
          targetUrl: null,
        }),
      })
      .where(eq(memoClippings.memoId, memoId))
      .run();
    return;
  }
  const id = existing?.id ?? plan.fallbackId;
  const creatorId = existing?.creatorId ?? plan.creatorId;
  const revision = existing?.revision ?? 0;
  const updatedAt = Date.now();
  const targetUrl = plan.targetUrl;
  const record = {
    id,
    memoId,
    creatorId,
    revision,
    enabled: true,
    deleted: false,
    targetUrl,
    currentVersionId: existing?.currentVersionId ?? null,
    conversationId: existing?.conversationId ?? null,
    manifest: patchManifest(existing?.manifest, {
      id,
      memoId,
      creatorId,
      revision,
      enabled: true,
      deleted: false,
      targetUrl,
    }),
    updatedAt,
  };
  tx.insert(memoClippings)
    .values(record)
    .onConflictDoUpdate({ target: memoClippings.memoId, set: record })
    .run();
}

/**
 * Persist authored Markdown into the content library and refresh every
 * derivative projection. Returns the committed row and its canonical hash.
 */
export async function saveAuthoredContent(
  input: SaveAuthoredContentInput
): Promise<SavedAuthoredContent> {
  const id = input.id;
  const existing = input.row ?? db.select().from(posts).where(eq(posts.id, id)).get() ?? null;
  const frontmatter = { ...(input.frontmatter ?? {}) };
  delete frontmatter.content;
  const authoredBody = input.body;
  const recognition =
    input.kind === "memo" ? recognizeMemoClipping(authoredBody, frontmatter) : null;

  const metadata: Record<string, unknown> = { ...frontmatter, content: authoredBody };
  if (input.kind === "memo") {
    if (recognition?.enabled) metadata.authoredClipping = true;
    else delete metadata.authoredClipping;
  }

  const title = asString(frontmatter.title)?.trim() || input.title || existing?.title || input.slug;
  const isPublic = asBoolean(frontmatter.public) ?? input.public ?? existing?.public ?? true;
  const draft = asBoolean(frontmatter.draft) ?? input.draft ?? existing?.draft ?? false;
  // 写入是标签的唯一解析点：正文内联标签随保存落库，读取不再二次叠加（ADR 0060）。
  const explicitTags =
    frontmatterTags(frontmatter.tags) ?? input.tags ?? storedTags(existing?.tags) ?? [];
  // 上一次正文用 authored body：剪藏行的 `body` 是阅读投影，会把摘要里出现的
  // `#xxx` 误当成正文标签而丢掉人工指派。
  const previousAuthoredBody = existing ? storedAuthoredBody(existing) : null;
  // 正文内联标签只属于闪念；文章标签以 frontmatter 为准。
  const tags =
    input.kind === "memo"
      ? mergeAuthoredTags(explicitTags, authoredBody, previousAuthoredBody)
      : explicitTags;
  const category =
    asString(frontmatter.category) ??
    (input.category !== undefined ? input.category : (existing?.category ?? null));
  const publishDate =
    asTimestamp(frontmatter.publishDate) ??
    asTimestamp(frontmatter.date) ??
    input.publishDate ??
    existing?.publishDate ??
    Date.now();
  const updateDate =
    asTimestamp(frontmatter.updateDate) ?? input.updateDate ?? existing?.updateDate ?? null;
  const author = asString(frontmatter.author) ?? input.author ?? existing?.author ?? null;
  const image = asString(frontmatter.image) ?? input.image ?? existing?.image ?? null;
  const excerpt =
    input.excerpt ??
    (input.kind === "memo" ? buildMemoExcerpt(authoredBody, title) : authoredExcerpt(authoredBody));
  const createdVia =
    existing?.createdVia ?? input.createdVia ?? asString(frontmatter.createdVia) ?? null;
  const dataSource = existing?.dataSource ?? input.dataSource ?? "database";
  const source = existing?.source ?? input.source ?? "database";
  const filePath = input.filePath ?? existing?.filePath ?? id;
  const lastModified = input.lastModified ?? Date.now();

  const values = {
    id,
    slug: input.slug,
    type: input.kind,
    title,
    excerpt,
    body: authoredBody,
    publishDate,
    updateDate,
    draft,
    public: isPublic,
    category,
    tags: JSON.stringify(tags),
    author,
    image,
    metadata: JSON.stringify(metadata),
    dataSource,
    createdVia,
    contentHash: sha256Hex(new TextEncoder().encode(authoredBody)),
    lastModified,
    source,
    filePath,
  };
  // The clipping row and the reading projection are derived from the authored body,
  // so both are prepared before the write: one mutation, one transaction, one
  // revision, and no second content write that could fail on its own.
  const clippingPlan =
    input.kind === "memo" && recognition
      ? await prepareMemoClippingPlan(id, recognition, frontmatter)
      : null;
  const projection =
    input.kind === "memo" && recognition?.enabled
      ? await projectClippingMemoFromContent(id, { body: authoredBody, frontmatter })
      : null;
  const prospectiveRow = {
    ...(existing ?? {}),
    ...values,
    body: projection?.content ?? authoredBody,
    title: projection ? (projection.title ?? "") : title,
    excerpt: projection ? buildMemoExcerpt(projection.content, projection.title ?? title) : excerpt,
  } as ContentRow;
  const prepared = await prepareContentFileRefs(prospectiveRow, {
    previousMetadata: existing?.metadata ?? null,
  });
  const persistedMetadata = prepared.metadata ?? values.metadata;
  const document = buildCanonicalDocument(
    toContentRecord({ ...prospectiveRow, metadata: persistedMetadata }),
    { clipping: input.kind === "memo" ? memoClippingFrontmatter(id) : null }
  );
  const persistedValuesWithHash = {
    ...values,
    body: prospectiveRow.body,
    title: prospectiveRow.title,
    excerpt: prospectiveRow.excerpt,
    metadata: persistedMetadata,
    contentHash: document.contentHash,
    lastModified: Date.now(),
  };
  const { id: _persistedId, ...persistedUpdateValues } = persistedValuesWithHash;
  runContentWriteTransaction((tx) => {
    const current = tx.select().from(posts).where(eq(posts.id, id)).get();
    if (clippingPlan) applyMemoClippingRow(tx, id, clippingPlan);
    tx.insert(posts)
      .values(persistedValuesWithHash)
      .onConflictDoUpdate({ target: posts.id, set: persistedUpdateValues })
      .run();
    if (input.revision) {
      // The replaced row is read inside the transaction; a snapshot taken before it
      // could describe a state another writer already replaced.
      const snapshotRow =
        current ?? ({ ...prospectiveRow, metadata: persistedMetadata } as ContentRow);
      recordContentRevision(tx, {
        row: snapshotRow,
        changeKind: current ? input.revision.changeKind : "create",
        actor: input.revision.actor,
      });
    }
    applyContentFileRefs(tx, { ...prospectiveRow, metadata: persistedMetadata }, prepared);
  });

  clearSearchCache();
  const synced = db.select().from(posts).where(eq(posts.id, id)).get();
  if (!synced) throw new Error("Content was not persisted.");
  return { row: synced, contentHash: document.contentHash };
}

/** Remove the authored row and every database projection that points at it. */
export async function deleteAuthoredContent(
  id: string,
  options: { actor?: ContentRevisionContext } = {}
): Promise<void> {
  runContentWriteTransaction((tx) => {
    const existing = tx.select().from(posts).where(eq(posts.id, id)).get();
    if (existing) {
      if (options.actor)
        recordContentRevision(tx, { row: existing, changeKind: "delete", actor: options.actor });
      tx.delete(contentFileRefs)
        .where(
          and(eq(contentFileRefs.contentKind, existing.type), eq(contentFileRefs.contentId, id))
        )
        .run();
    }
    // Keep the clipping row as a tombstone. The clipping runtime resolves the
    // manifest id from this row after the authored document is gone, which is
    // how the file flow retired a deleted Memo's manifest; deleting the row
    // would leave the manifest permanently enabled on disk.
    tx.update(memoClippings)
      .set({ deleted: true, updatedAt: Date.now() })
      .where(eq(memoClippings.memoId, id))
      .run();
    tx.delete(contentRepoBaselines).where(eq(contentRepoBaselines.contentId, id)).run();
    tx.delete(posts).where(eq(posts.id, id)).run();
  });
  clearSearchCache();
}
