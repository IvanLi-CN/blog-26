/**
 * Domain service behind the content lifecycle tools.
 *
 * The tool catalog owns transport and approval; this module owns the content
 * rules. It reuses the database content authority writer, slug claiming, and
 * clipping visibility lock so the tool layer never re-implements authoring
 * semantics (ADR 0046, ADR 0050).
 */
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNotNull, isNull, like, or, type SQL } from "drizzle-orm";
import { clearSearchCache } from "@/lib/ai/search-cache";
import { claimSlug, SlugConflictError } from "@/lib/content-slug";
import { db, initializeDB } from "@/lib/db";
import { deriveContentTitle } from "@/lib/markdown-utils";
import { type Post, posts } from "@/lib/schema";
import { buildContentSearchCondition } from "@/lib/search/content-search";
import { isClippingRowPublic, withClippingVisibilityLock } from "@/server/clipping/projection";
import { notifyClippingChange } from "@/server/clipping/runtime";
import { attachClippingReference, storedAuthoredBody } from "@/server/clipping/store";
import { buildPublicMediaCollection, rewritePublicMemoAttachments } from "@/server/public-media";
import { authoredExcerpt, saveAuthoredContent } from "./content-authority-writer";
import { applyContentFileRefs, prepareContentFileRefs } from "./content-file-index";
import {
  type ContentRevisionContext,
  ContentRevisionError,
  recordContentRevision,
  runContentWriteTransaction,
} from "./content-revision-service";

export type ContentToolKind = "post" | "project" | "memo";

export type ContentLifecycleStatus = "draft" | "published" | "unpublished" | "archived";

export type ContentToolErrorCode = "NOT_FOUND" | "CONFLICT" | "VALIDATION" | "INTERNAL";

export class ContentToolError extends Error {
  readonly code: ContentToolErrorCode;
  readonly details?: unknown;

  constructor(code: ContentToolErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ContentToolError";
    this.code = code;
    this.details = details;
  }
}

export type ContentToolView = {
  id: string;
  slug: string;
  type: ContentToolKind;
  title: string;
  excerpt: string | null;
  body: string;
  publishDate: string;
  updateDate: string | null;
  draft: boolean;
  public: boolean;
  archivedAt: string | null;
  status: ContentLifecycleStatus;
  category: string | null;
  tags: string[];
  author: string | null;
  image: string | null;
  metadata: unknown;
};

export type ContentListInput = {
  kind: ContentToolKind;
  page: number;
  limit: number;
  search?: string;
  category?: string;
  tag?: string;
  includeDrafts?: boolean;
  includeArchived?: boolean;
};

export type ContentReadAccess = {
  canReadPrivate: boolean;
};

export type ContentListResult = {
  items: ContentToolView[];
  page: number;
  limit: number;
  hasMore: boolean;
};

const ID_PREFIX: Record<ContentToolKind, string> = {
  post: "blog",
  project: "projects",
  memo: "Memos",
};

function iso(value: number): string {
  return new Date(value).toISOString();
}

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.map((tag) => String(tag).trim()).filter((tag) => tag.length > 0)
      : [];
  } catch {
    return raw
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean);
  }
}

function parseMetadataObject(raw: string | null): Record<string, unknown> {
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

function parseMetadata(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function lifecycleStatus(
  row: Pick<Post, "archivedAt" | "draft" | "public">
): ContentLifecycleStatus {
  if (row.archivedAt !== null) return "archived";
  if (!row.draft && row.public) return "published";
  if (row.draft) return "draft";
  return "unpublished";
}

export function toContentToolView(row: Post, includeBody = true): ContentToolView {
  return {
    id: row.id,
    slug: row.slug,
    type: row.type as ContentToolKind,
    title: row.title,
    excerpt: row.excerpt,
    body: includeBody ? row.body : "",
    publishDate: iso(row.publishDate),
    updateDate: row.updateDate === null ? null : iso(row.updateDate),
    draft: row.draft,
    public: row.public,
    archivedAt: row.archivedAt === null ? null : iso(row.archivedAt),
    status: lifecycleStatus(row),
    category: row.category,
    tags: parseTags(row.tags),
    author: row.author,
    image: row.image,
    metadata: parseMetadata(row.metadata),
  };
}

const PUBLIC_METADATA_KEYS = new Set([
  "title",
  "tags",
  "public",
  "draft",
  "publishDate",
  "updateDate",
  "category",
]);

/**
 * Public memo metadata must fail closed: only frontmatter keys that are already
 * public survive, and attachments are rewritten through the public media facade.
 */
function publicContentView(row: Post, includeBody: boolean): ContentToolView {
  const view = toContentToolView(row, includeBody);
  // Public posts already publish their author. Memo and project attribution stay
  // internal, matching their public reading projections.
  const publicView: ContentToolView = {
    ...view,
    author: row.type === "post" ? view.author : null,
  };
  if (row.type !== "memo") return publicView;
  const metadata = parseMetadataObject(row.metadata);
  const publicRow: Post = {
    ...row,
    metadata: JSON.stringify({ attachments: metadata.attachments ?? [] }),
  };
  const attachments = rewritePublicMemoAttachments(
    publicRow,
    buildPublicMediaCollection("memo", publicRow)
  );
  const sanitized = Object.fromEntries(
    Object.entries(metadata).filter(([key]) => PUBLIC_METADATA_KEYS.has(key))
  );
  if (attachments.length > 0) sanitized.attachments = attachments;
  return { ...publicView, metadata: sanitized };
}

async function ensureDatabase(): Promise<void> {
  if (!db) await initializeDB();
}

/** Callers without content.read_private stay on the public set regardless of flags. */
function visibilityConditions(
  access: ContentReadAccess,
  includeDrafts: boolean,
  includeArchived: boolean
): SQL[] {
  const publicSet = [eq(posts.draft, false), eq(posts.public, true), isNull(posts.archivedAt)];
  if (!access.canReadPrivate) return publicSet;
  if (includeDrafts && includeArchived) return [];
  if (includeDrafts) return [isNull(posts.archivedAt)];
  if (includeArchived) {
    const publishedOrArchived = or(eq(posts.public, true), isNotNull(posts.archivedAt));
    const condition = publishedOrArchived
      ? and(eq(posts.draft, false), publishedOrArchived)
      : undefined;
    return condition ? [condition] : [];
  }
  return publicSet;
}

export async function listContent(
  access: ContentReadAccess,
  input: ContentListInput
): Promise<ContentListResult> {
  await ensureDatabase();
  const conditions = [
    ...visibilityConditions(access, input.includeDrafts === true, input.includeArchived === true),
  ];
  conditions.push(eq(posts.type, input.kind));
  if (input.category) conditions.push(eq(posts.category, input.category));
  if (input.tag) conditions.push(like(posts.tags, `%${input.tag}%`));
  if (input.search) {
    const searchCondition = buildContentSearchCondition(input.search);
    if (searchCondition) conditions.push(searchCondition);
  }

  const offset = (input.page - 1) * input.limit;
  // Only memo rows can be hidden by the clipping projection. Page numbers count
  // visible rows, so hidden clippings never shrink a page or drop hasMore.
  const visibleRows =
    access.canReadPrivate || input.kind !== "memo"
      ? await db
          .select()
          .from(posts)
          .where(and(...conditions))
          .orderBy(desc(posts.publishDate), asc(posts.id))
          .limit(input.limit + 1)
          .offset(offset)
      : await withClippingVisibilityLock(async () => {
          const visible: Post[] = [];
          let seen = 0;
          let rawOffset = 0;
          // Fetch the whole window needed for this page in one query, then grow
          // geometrically only when hidden clippings leave the window short.
          let batchSize = offset + input.limit + 1;
          while (visible.length <= input.limit) {
            const rows = await db
              .select()
              .from(posts)
              .where(and(...conditions))
              .orderBy(desc(posts.publishDate), asc(posts.id))
              .limit(batchSize)
              .offset(rawOffset);
            if (rows.length === 0) break;
            rawOffset += rows.length;
            for (const row of rows) {
              if (!(await isClippingRowPublic(row))) continue;
              seen += 1;
              if (seen <= offset) continue;
              visible.push(row);
              if (visible.length > input.limit) break;
            }
            if (rows.length < batchSize) break;
            batchSize *= 2;
          }
          return visible;
        });
  const hasMore = visibleRows.length > input.limit;
  return {
    items: visibleRows
      .slice(0, input.limit)
      .map((row) =>
        access.canReadPrivate ? toContentToolView(row, false) : publicContentView(row, false)
      ),
    page: input.page,
    limit: input.limit,
    hasMore,
  };
}

export async function getContent(
  access: ContentReadAccess,
  input: {
    kind: ContentToolKind;
    slug: string;
    includeDrafts?: boolean;
    includeArchived?: boolean;
  }
): Promise<ContentToolView> {
  await ensureDatabase();
  const row = await db
    .select()
    .from(posts)
    .where(
      and(
        ...visibilityConditions(
          access,
          input.includeDrafts === true,
          input.includeArchived === true
        ),
        eq(posts.type, input.kind),
        eq(posts.slug, input.slug)
      )
    )
    .limit(1)
    .then((rows) => rows[0]);
  if (!row) throw new ContentToolError("NOT_FOUND", `${input.kind} not found`);
  if (!access.canReadPrivate && !(await isClippingRowPublic(row))) {
    throw new ContentToolError("NOT_FOUND", `${input.kind} not found`);
  }
  return access.canReadPrivate ? toContentToolView(row) : publicContentView(row, true);
}

export type CreateContentInput = {
  kind: ContentToolKind;
  title?: string;
  body: string;
  slug?: string;
  tags?: string[];
  category?: string | null;
  author?: string | null;
  image?: string | null;
  publishDate?: string | number;
  createdVia?: string;
};

function resolvePublishDate(value: string | number | undefined): number {
  if (value === undefined) return Date.now();
  const parsed = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(parsed))
    throw new ContentToolError("VALIDATION", "publishDate must be an ISO date or epoch millis");
  return parsed;
}

/** New content is always an unpublished draft; `publish` is a separate transition. */
export async function createContent(
  principalId: string | null,
  input: CreateContentInput,
  options: { actor?: ContentRevisionContext } = {}
): Promise<ContentToolView> {
  await ensureDatabase();
  const body = input.body.trim();
  if (!body) throw new ContentToolError("VALIDATION", "Content body is required");
  const title = input.title?.trim() || deriveContentTitle(body) || input.kind;
  const publishDate = resolvePublishDate(input.publishDate);
  const provisionalId = `${randomUUID()}.md`;
  let slug: string;
  try {
    slug = claimSlug(db, {
      type: input.kind,
      base: input.slug?.trim() || title,
      // The final id is derived from the claimed slug for posts/projects.
      contentId: provisionalId,
      suffix: input.kind === "memo" ? "hash" : "ordinal",
    });
  } catch (error) {
    if (error instanceof SlugConflictError)
      throw new ContentToolError("CONFLICT", error.message, { slug: error.slug });
    throw error;
  }
  const id =
    input.kind === "memo"
      ? `Memos/${publishDate}_${slug}.md`
      : `${ID_PREFIX[input.kind]}/${slug}.md`;
  const tags = input.tags ?? [];
  const authoredMetadata: Record<string, unknown> = { title, tags };
  const createdVia = input.createdVia ?? "tool";
  if (input.kind === "project") {
    // Repository sync only canonicalizes posts and memos; a project row is written
    // directly with the same metadata/content projections.
    const metadata = { ...authoredMetadata, content: body, publishDate: iso(publishDate) };
    const values = {
      id,
      slug,
      type: input.kind,
      title,
      excerpt: authoredExcerpt(body),
      body,
      publishDate,
      updateDate: Date.now(),
      draft: true,
      public: false,
      category: input.category ?? null,
      tags: JSON.stringify(tags),
      author: input.author ?? null,
      image: input.image ?? null,
      metadata: JSON.stringify(metadata),
      dataSource: "database",
      createdVia,
      contentHash: createHash("sha256").update(body).digest("hex"),
      lastModified: Date.now(),
      source: "database",
      filePath: id,
    };
    const prepared = await prepareContentFileRefs(values as Post);
    await runContentWriteTransaction((tx) => {
      tx.insert(posts)
        .values({ ...values, metadata: prepared.metadata })
        .run();
      if (options.actor)
        recordContentRevision(tx, {
          row: { ...values, metadata: prepared.metadata } as Post,
          changeKind: "create",
          actor: options.actor,
        });
      applyContentFileRefs(tx, { ...values, metadata: prepared.metadata } as Post, prepared);
    });
    clearSearchCache();
    return toContentToolView(await requireRow(input.kind, slug));
  }
  const persist = () =>
    saveAuthoredContent({
      kind: input.kind,
      id,
      slug,
      filePath: id,
      frontmatter: {
        ...authoredMetadata,
        draft: true,
        public: false,
        tags,
        publishDate: iso(publishDate),
        createdVia,
      },
      body,
      title,
      publishDate,
      draft: true,
      public: false,
      tags,
      category: input.category ?? null,
      author: input.author ?? null,
      image: input.image ?? null,
      createdVia,
      dataSource: "database",
      source: "database",
      revision: options.actor ? { changeKind: "create", actor: options.actor } : undefined,
    });

  try {
    if (input.kind === "memo") {
      await attachClippingReference(body, authoredMetadata, principalId, id);
      await withClippingVisibilityLock(persist);
      notifyClippingChange(id);
    } else {
      await persist();
    }
  } catch (error) {
    if (error instanceof ContentToolError) throw error;
    if (error instanceof ContentRevisionError)
      // A rejected reason is a caller error, not an internal failure.
      throw new ContentToolError(
        error.code === "VALIDATION" ? "VALIDATION" : "INTERNAL",
        error.message
      );
    if (error instanceof SlugConflictError)
      throw new ContentToolError("CONFLICT", error.message, { slug: error.slug });
    throw new ContentToolError(
      "INTERNAL",
      error instanceof Error ? error.message : "Content creation failed"
    );
  }
  const row = await requireRow(input.kind, slug);
  return toContentToolView(row);
}

export type UpdateContentInput = {
  kind: ContentToolKind;
  slug: string;
  slugTo?: string;
  title?: string;
  body?: string;
  tags?: string[];
  category?: string | null;
  author?: string | null;
  image?: string | null;
  publishDate?: string | number;
};

/**
 * Update keeps the current lifecycle: an archive/unpublish is never undone by
 * editing the body, and the draft/public flags are copied from the stored row.
 */
export async function updateContent(
  input: UpdateContentInput,
  options: { actor?: ContentRevisionContext } = {}
): Promise<ContentToolView> {
  await ensureDatabase();
  const row = await requireRow(input.kind, input.slug);
  if (input.body !== undefined && !input.body.trim())
    throw new ContentToolError("VALIDATION", "Content body cannot be empty");

  let slug = row.slug;
  if (input.slugTo !== undefined) {
    try {
      slug = claimSlug(db, {
        type: input.kind,
        base: input.slugTo,
        contentId: row.id,
        onConflict: "reject",
      });
    } catch (error) {
      if (error instanceof SlugConflictError)
        throw new ContentToolError("CONFLICT", error.message, { slug: error.slug });
      throw error;
    }
  }

  const frontmatter = parseMetadataObject(row.metadata);
  delete frontmatter.content;
  if (input.title !== undefined) frontmatter.title = input.title;
  if (input.tags !== undefined) frontmatter.tags = input.tags;
  if (input.category !== undefined) frontmatter.category = input.category;
  if (input.author !== undefined) frontmatter.author = input.author;
  if (input.image !== undefined) frontmatter.image = input.image;
  if (input.publishDate !== undefined)
    frontmatter.publishDate = iso(resolvePublishDate(input.publishDate));
  frontmatter.updateDate = iso(Date.now());
  // Lifecycle is owned by the transitions below, never by a body edit.
  frontmatter.draft = row.draft;
  frontmatter.public = row.public;

  // 剪藏 memo 的 `posts.body` 是阅读投影（备注 + 摘要）。只改元数据时必须回写
  // authored body，否则投影会被当成作者正文写回，正文标签也随之重算丢失。
  const body = input.body ?? (input.kind === "memo" ? storedAuthoredBody(row) : row.body);
  if (input.kind === "project") {
    const metadata = { ...frontmatter, content: body };
    const patch = {
      slug,
      title: input.title ?? row.title,
      excerpt: authoredExcerpt(body),
      body,
      category: input.category !== undefined ? input.category : row.category,
      tags: JSON.stringify(input.tags ?? parseTags(row.tags)),
      author: input.author !== undefined ? input.author : row.author,
      image: input.image !== undefined ? input.image : row.image,
      publishDate:
        input.publishDate !== undefined ? resolvePublishDate(input.publishDate) : row.publishDate,
      updateDate: Date.now(),
      metadata: JSON.stringify(metadata),
      contentHash: createHash("sha256").update(body).digest("hex"),
      lastModified: Date.now(),
    };
    const nextRow = { ...row, ...patch } as Post;
    const prepared = await prepareContentFileRefs(nextRow, {
      previousMetadata: row.metadata,
    });
    await runContentWriteTransaction((tx) => {
      // Read the row inside the transaction: if another writer deleted it after
      // the lookup above, recording the stale copy would claim a change that the
      // update no longer makes.
      const current = tx.select().from(posts).where(eq(posts.id, row.id)).get();
      if (!current) throw new ContentToolError("NOT_FOUND", `${input.kind} not found`);
      if (options.actor)
        recordContentRevision(tx, { row: current, changeKind: "update", actor: options.actor });
      tx.update(posts).set(patch).where(eq(posts.id, row.id)).run();
      applyContentFileRefs(tx, nextRow, prepared);
    });
    clearSearchCache();
    return toContentToolView(await requireRow(input.kind, slug));
  }
  const persist = () =>
    saveAuthoredContent({
      kind: input.kind,
      id: row.id,
      slug,
      filePath: row.filePath || row.id,
      frontmatter,
      body,
      row,
      title: input.title ?? row.title,
      draft: row.draft,
      public: row.public,
      tags: input.tags ?? parseTags(row.tags),
      category: input.category !== undefined ? input.category : row.category,
      author: input.author !== undefined ? input.author : row.author,
      image: input.image !== undefined ? input.image : row.image,
      publishDate:
        input.publishDate !== undefined ? resolvePublishDate(input.publishDate) : row.publishDate,
      updateDate: Date.now(),
      revision: options.actor ? { changeKind: "update", actor: options.actor } : undefined,
    });

  if (input.kind === "memo") {
    await withClippingVisibilityLock(persist);
    notifyClippingChange(row.id);
  } else {
    await persist();
  }
  const updated = await requireRow(input.kind, slug);
  return toContentToolView(updated);
}

type Transition = "publish" | "unpublish" | "archive" | "restore";

function transitionPatch(
  row: Post,
  transition: Transition
): Partial<Pick<Post, "draft" | "public" | "archivedAt" | "updateDate">> {
  const now = Date.now();
  switch (transition) {
    case "publish":
      if (row.archivedAt !== null)
        throw new ContentToolError("CONFLICT", "Restore archived content before publishing");
      return { draft: false, public: true, updateDate: now };
    case "unpublish":
      if (row.archivedAt !== null)
        throw new ContentToolError("CONFLICT", "Restore archived content before unpublishing");
      return { draft: true, public: false, updateDate: now };
    case "archive":
      if (row.archivedAt !== null)
        throw new ContentToolError("CONFLICT", "Content is already archived");
      // Archive is not unpublish: the draft flag is preserved so restore does
      // not silently change publishing intent (ADR 0050).
      return { archivedAt: now, public: false, updateDate: now };
    case "restore":
      if (row.archivedAt === null)
        throw new ContentToolError("CONFLICT", "Content is not archived");
      return { archivedAt: null, updateDate: now };
  }
}

export async function transitionContent(
  input: { kind: ContentToolKind; slug: string },
  transition: Transition,
  options: { actor?: ContentRevisionContext } = {}
): Promise<ContentToolView> {
  await ensureDatabase();
  const row = await requireRow(input.kind, input.slug);
  const apply = () =>
    runContentWriteTransaction((tx) => {
      // Read inside the transaction: the lifecycle guard and the recorded pre-state
      // must describe the row this write actually replaces.
      const current = tx.select().from(posts).where(eq(posts.id, row.id)).get();
      if (!current) throw new ContentToolError("NOT_FOUND", "Content not found");
      const patch = transitionPatch(current, transition);
      if (options.actor)
        recordContentRevision(tx, { row: current, changeKind: transition, actor: options.actor });
      tx.update(posts).set(patch).where(eq(posts.id, current.id)).run();
    });
  if (input.kind === "memo") {
    await withClippingVisibilityLock(apply);
    notifyClippingChange(row.id);
  } else {
    apply();
  }
  clearSearchCache();
  const updated = await requireRow(input.kind, row.slug);
  return toContentToolView(updated);
}

async function requireRow(kind: ContentToolKind, slug: string): Promise<Post> {
  const row = await db
    .select()
    .from(posts)
    .where(and(eq(posts.type, kind), eq(posts.slug, slug)))
    .limit(1)
    .then((rows) => rows[0]);
  if (!row) throw new ContentToolError("NOT_FOUND", `${kind} not found`);
  return row;
}
