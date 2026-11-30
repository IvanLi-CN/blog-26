import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { and, desc, eq, like, sql } from "drizzle-orm";
import matter from "gray-matter";
import limax from "limax";
import { z } from "zod";
import { getActiveLocalBasePath, isLocalContentEnabled, LOCAL_PATHS } from "@/config/paths";
import { enhanced as enhancedSearch, semantic as semanticSearch } from "@/lib/ai/search";
import { clearSearchCache } from "@/lib/ai/search-cache";
import { isDatabaseContentAuthority } from "@/lib/content-authority";
import { claimSlug } from "@/lib/content-slug";
import { getContentSourceManager, LocalContentSource } from "@/lib/content-sources";
import { extractMemoTitle } from "@/lib/content-sources/utils";
import { db, initializeDB } from "@/lib/db";
import { formatMarkdownBody } from "@/lib/markdown-format";
import { buildMemoRelativePath } from "@/lib/memo-paths";
import { postEmbeddings as postEmbeddingsTable, posts as postsTable } from "@/lib/schema";
import { buildContentSearchCondition } from "@/lib/search/content-search";
import { isSearchQueryWithinBudget } from "@/lib/search/query";
import {
  clippingProjectionForRow,
  isClippingRowPublic,
  withClippingVisibilityLock,
} from "@/server/clipping/projection";
import { notifyClippingChange } from "@/server/clipping/runtime";
import { attachClippingReference, readAuthoredMemo } from "@/server/clipping/store";
import { buildPublicMediaCollection, rewritePublicMemoAttachments } from "@/server/public-media";
import {
  authoredExcerpt,
  deleteAuthoredContent,
  saveAuthoredContent,
} from "@/server/services/content-authority-writer";
import {
  contentSearchInputObjectSchema,
  executeContentModes,
} from "@/server/services/content-search";
import { getPostsByTag, getTagSummaries, groupPostsByTag } from "@/server/services/tag-service";
import { getMcpAuthContext, requireAdmin } from "./mcp-auth-context";
import { registerPlaybookTools } from "./mcp-playbook";
import { registerMcpToolCatalog } from "./tools/adapters/mcp";
import { principalFromMcpAuth } from "./tools/capabilities";

const MCP_CREATED_VIA = "mcp";
const MCP_UPDATED_VIA = "mcp";

function iso(ts: number | string | Date): string {
  return new Date(ts).toISOString();
}

function getLocalBasePathOrThrow(): string {
  const base = getActiveLocalBasePath();
  if (!base || base.length === 0) {
    throw new Error(
      "Local content source is disabled. Set LOCAL_CONTENT_BASE_PATH to enable local operations."
    );
  }
  return base;
}

function buildFrontmatter(input: {
  title?: string;
  public?: boolean;
  tags?: string[];
  category?: string;
  publishDate?: number | string | Date;
  updateDate?: number | string | Date;
  extra?: Record<string, unknown>;
}): string {
  const fm: Record<string, unknown> = {};
  if (input.title) fm.title = input.title;
  if (typeof input.public === "boolean") fm.public = input.public;
  if (input.tags) fm.tags = input.tags;
  if (input.category) fm.category = input.category;
  if (input.publishDate) fm.publishDate = iso(input.publishDate);
  if (input.updateDate) fm.updateDate = iso(input.updateDate);
  if (input.extra) Object.assign(fm, input.extra);
  const yaml = Object.entries(fm)
    .map(([k, v]) =>
      Array.isArray(v) && v.length === 0
        ? `${k}: []`
        : Array.isArray(v)
          ? `${k}:\n${v.map((x) => `  - ${JSON.stringify(x)}`).join("\n")}`
          : `${k}: ${JSON.stringify(v)}`
    )
    .join("\n");
  return `---\n${yaml}\n---\n\n`;
}

async function ensureContentSourcesRegistered() {
  const manager = getContentSourceManager({ maxConcurrentSyncs: 2, syncTimeout: 30000 });
  if (manager.getSources().length > 0) return manager;
  if (isLocalContentEnabled()) {
    const localCfg = LocalContentSource.createDefaultConfig("local", 50, {
      contentPath: getLocalBasePathOrThrow(),
    });
    await manager.registerSource(new LocalContentSource(localCfg));
  }
  return manager;
}

async function triggerIncrementalSync(options: { throwOnError?: boolean } = {}) {
  const manager = await ensureContentSourcesRegistered();
  try {
    await manager.syncAll(false);
  } catch (e) {
    console.warn("[MCP] incremental sync failed:", e);
    if (options.throwOnError) throw e;
  }
}

type StorageSource = "local";
type PostRow = typeof postsTable.$inferSelect;
type ContentKind = "post" | "memo";

type FrontmatterWriteResult = {
  ok: true;
  frontmatterAdded: boolean;
  warnings: string[];
  recommendedMetadata: Record<string, unknown>;
};

function hasYamlFrontmatter(raw: string): boolean {
  return /^---[ \t]*(?:\r?\n|$)/.test(raw);
}

function parseStoredTags(tags: string | null | undefined): string[] {
  if (!tags) return [];
  try {
    const parsed = JSON.parse(tags);
    return Array.isArray(parsed) ? parsed.filter((tag) => typeof tag === "string") : [];
  } catch {
    return [];
  }
}

function isMissingFrontmatterValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function getMissingRecommendedMetadata(fm: Record<string, unknown>, kind: ContentKind): string[] {
  const fields = kind === "post" ? ["publishDate", "category"] : ["publishDate"];
  return fields.filter((field) => isMissingFrontmatterValue(fm[field]));
}

function stripPrivateMcpMetadata(
  metadata: string | null,
  publicAttachments?: Array<Record<string, unknown>>
): string | null {
  if (!metadata && (!publicAttachments || publicAttachments.length === 0)) return metadata;
  try {
    const parsed = metadata ? JSON.parse(metadata) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "{}";
    const publicKeys = new Set([
      "title",
      "tags",
      "public",
      "draft",
      "publishDate",
      "updateDate",
      "category",
    ]);
    const sanitized = Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([key]) => publicKeys.has(key))
    );
    if (publicAttachments && publicAttachments.length > 0) {
      sanitized.attachments = publicAttachments;
    }
    return JSON.stringify(sanitized);
  } catch {
    return "{}";
  }
}

function buildRecommendedMetadata(row: PostRow, missing: string[]): Record<string, unknown> {
  const recommended: Record<string, unknown> = {};
  for (const field of missing) {
    if (field === "publishDate") recommended.publishDate = iso(row.publishDate || Date.now());
    if (field === "category" && row.category) recommended.category = row.category;
  }
  return recommended;
}

function ensureMcpUpdateFrontmatter(fm: Record<string, unknown>, row: PostRow, nowIso: string) {
  if (isMissingFrontmatterValue(fm.title)) fm.title = row.title;
  if (typeof fm.public !== "boolean") fm.public = row.public;
  if (!Array.isArray(fm.tags)) fm.tags = parseStoredTags(row.tags);
  if (isMissingFrontmatterValue(fm.updateDate)) {
    fm.updateDate = row.updateDate ? iso(row.updateDate) : nowIso;
  }
  fm.updatedVia = MCP_UPDATED_VIA;
}

function buildToolResult(result: FrontmatterWriteResult) {
  return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
}

async function getFrontmatterDiagnostics(row: PostRow, kind: ContentKind) {
  if (isDatabaseContentAuthority()) {
    try {
      const authored = await readAuthoredMemo(row.id);
      return {
        hasFrontmatter: Object.keys(authored.frontmatter).length > 0,
        missingRecommendedMetadata: getMissingRecommendedMetadata(authored.frontmatter, kind),
      };
    } catch {
      return {
        hasFrontmatter: false,
        missingRecommendedMetadata: [],
      };
    }
  }
  if (!row.filePath) {
    return {
      hasFrontmatter: false,
      missingRecommendedMetadata: [],
    };
  }
  try {
    const raw = await readStorageFile(resolveStorageSource(row), row.filePath);
    const hasFrontmatter = hasYamlFrontmatter(raw);
    const parsed = matter(raw);
    return {
      hasFrontmatter,
      missingRecommendedMetadata: getMissingRecommendedMetadata(parsed.data, kind),
    };
  } catch {
    return {
      hasFrontmatter: false,
      missingRecommendedMetadata: [],
    };
  }
}

async function annotateContentRows<T extends PostRow>(
  rows: T[],
  kind: ContentKind,
  options: { assumeVisibilityLock?: boolean } = {}
) {
  const operation = async () => {
    const results = await Promise.all(
      rows.map(async (row) => {
        const auth = getMcpAuthContext();
        if (!auth.isAdmin && !(await isClippingRowPublic(row))) return null;
        const clipping = kind === "memo" ? await clippingProjectionForRow(row) : null;
        const publicAttachmentRow = clipping
          ? {
              ...row,
              body: clipping.authored.body,
              metadata: JSON.stringify({
                attachments: clipping.authored.frontmatter.attachments ?? [],
              }),
            }
          : row;
        const publicAttachments =
          !auth.isAdmin && kind === "memo"
            ? rewritePublicMemoAttachments(
                publicAttachmentRow,
                buildPublicMediaCollection("memo", publicAttachmentRow)
              )
            : undefined;
        return {
          ...row,
          ...(clipping
            ? {
                title: clipping.title,
                body: clipping.content,
                clipping: clipping.reading,
                ...(publicAttachments && publicAttachments.length > 0
                  ? { metadata: JSON.stringify({ attachments: publicAttachments }) }
                  : {}),
                ...(getMcpAuthContext().isAdmin
                  ? {
                      authoredContent: clipping.authored.body.trim(),
                      authoredTitle: clipping.authored.frontmatter.title ?? "",
                    }
                  : {}),
              }
            : {}),
          ...(kind === "memo" && !auth.isAdmin
            ? { metadata: stripPrivateMcpMetadata(row.metadata, publicAttachments) }
            : {}),
          ...(await getFrontmatterDiagnostics(row, kind)),
        };
      })
    );
    return results.filter((row) => row !== null);
  };
  return options.assumeVisibilityLock ? operation() : withClippingVisibilityLock(operation);
}

function toPublicMcpMemo(item: Record<string, unknown>) {
  const {
    id,
    slug,
    title,
    excerpt,
    body,
    publishDate,
    updateDate,
    category,
    tags,
    public: isPublic,
    draft,
    image,
    clipping,
    metadata,
    hasFrontmatter,
    missingRecommendedMetadata,
  } = item;
  return {
    id,
    slug,
    title,
    excerpt,
    body,
    publishDate,
    updateDate,
    category,
    tags,
    public: isPublic,
    draft,
    image,
    clipping,
    metadata,
    hasFrontmatter,
    missingRecommendedMetadata,
  };
}

function resolveStorageSource(_row: Pick<PostRow, "source" | "dataSource">): StorageSource {
  return "local";
}

async function readStorageFile(_source: StorageSource, filePath: string): Promise<string> {
  const fs = await import("node:fs/promises");
  const p = await import("node:path");
  return fs.readFile(p.join(getLocalBasePathOrThrow(), filePath), "utf-8");
}

async function writeStorageFile(
  _source: StorageSource,
  filePath: string,
  content: string,
  options: { flag?: "w" | "wx" } = {}
): Promise<void> {
  const fs = await import("node:fs/promises");
  const p = await import("node:path");
  const full = p.join(getLocalBasePathOrThrow(), filePath);
  await fs.mkdir(p.dirname(full), { recursive: true });
  await fs.writeFile(full, content, { encoding: "utf-8", ...options });
}

async function deleteStorageFile(_source: StorageSource, filePath: string): Promise<void> {
  const fs = await import("node:fs/promises");
  const p = await import("node:path");
  await fs.rm(p.join(getLocalBasePathOrThrow(), filePath), { force: true });
}

async function deleteIndexedContentRow(id: string): Promise<void> {
  await db.delete(postsTable).where(eq(postsTable.id, id));
  clearSearchCache();
}

async function restoreIndexedContentRow(row: PostRow): Promise<void> {
  await db.transaction(async (tx) => {
    // Deleting the post cascades its vectors away, so carry them across the rewrite.
    const vectors = await tx
      .select()
      .from(postEmbeddingsTable)
      .where(eq(postEmbeddingsTable.postId, row.id));
    await tx.delete(postsTable).where(eq(postsTable.id, row.id));
    await tx.insert(postsTable).values(row);
    if (vectors.length) await tx.insert(postEmbeddingsTable).values(vectors);
  });
  clearSearchCache();
}

async function updateFrontmatterInStorage(
  row: PostRow,
  mut: (fm: Record<string, unknown>) => void | Promise<void>,
  newBody?: string,
  kind: ContentKind = row.type === "memo" ? "memo" : "post"
): Promise<FrontmatterWriteResult> {
  if (isDatabaseContentAuthority()) {
    const authored = await readAuthoredMemo(row.id);
    const data: Record<string, unknown> = { ...authored.frontmatter };
    const frontmatterAdded = Object.keys(data).length === 0;
    const nowIso = new Date().toISOString();
    await mut(data);
    ensureMcpUpdateFrontmatter(data, row, nowIso);
    const missingRecommendedMetadata = getMissingRecommendedMetadata(data, kind);
    const warnings = [
      ...(frontmatterAdded
        ? ["Original Markdown had no YAML frontmatter; minimal MCP update metadata was added."]
        : []),
      ...(missingRecommendedMetadata.length > 0
        ? [
            `Recommended frontmatter fields are still missing: ${missingRecommendedMetadata.join(
              ", "
            )}.`,
          ]
        : []),
    ];
    await saveAuthoredContent({
      kind,
      id: row.id,
      slug: row.slug,
      filePath: row.filePath || row.id,
      frontmatter: data,
      body: newBody === undefined ? authored.body : formatMarkdownBody(newBody),
      row,
    });
    return {
      ok: true,
      frontmatterAdded,
      warnings,
      recommendedMetadata: buildRecommendedMetadata(row, missingRecommendedMetadata),
    };
  }
  if (!row.filePath) throw new Error("Content not found or missing filePath");
  const source = resolveStorageSource(row);
  const raw = await readStorageFile(source, row.filePath);
  const frontmatterAdded = !hasYamlFrontmatter(raw);
  const { data, content } = matter(raw);
  const nowIso = new Date().toISOString();
  await mut(data);
  ensureMcpUpdateFrontmatter(data, row, nowIso);
  const fmPart = buildFrontmatter({
    title: data.title as string | undefined,
    public: typeof data.public === "boolean" ? data.public : undefined,
    tags: Array.isArray(data.tags) ? (data.tags as string[]) : undefined,
    category: typeof data.category === "string" ? (data.category as string) : undefined,
    publishDate: data.publishDate || data.date,
    updateDate: data.updateDate,
    extra: Object.fromEntries(
      Object.entries(data).filter(
        ([k]) =>
          !["title", "public", "tags", "category", "publishDate", "date", "updateDate"].includes(k)
      )
    ) as Record<string, unknown>,
  });
  const missingRecommendedMetadata = getMissingRecommendedMetadata(data, kind);
  const warnings = [
    ...(frontmatterAdded
      ? ["Original Markdown had no YAML frontmatter; minimal MCP update metadata was added."]
      : []),
    ...(missingRecommendedMetadata.length > 0
      ? [
          `Recommended frontmatter fields are still missing: ${missingRecommendedMetadata.join(
            ", "
          )}.`,
        ]
      : []),
  ];
  await writeStorageFile(
    source,
    row.filePath,
    `${fmPart}${newBody === undefined ? content : formatMarkdownBody(newBody)}`
  );
  return {
    ok: true,
    frontmatterAdded,
    warnings,
    recommendedMetadata: buildRecommendedMetadata(row, missingRecommendedMetadata),
  };
}

function buildDatedMarkdownPath(basePath: string, title: string): string {
  const base = basePath.replace(/\/$/, "");
  const d = new Date();
  const datePrefix = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  return `${base}/${datePrefix}_${limax(title)}.md`;
}

function toTimestamp(value: string | number | undefined): number | null {
  if (value === undefined) return null;
  const parsed = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function createDatabasePost(input: z.infer<typeof createPostInput>) {
  const body = formatMarkdownBody(input.content);
  const slug = await claimSlug(db, {
    type: "post",
    base: limax(input.title) || "untitled",
    // The content id is derived from the claimed slug, so it cannot be known before the
    // claim. A per-call id keeps `ordinal` self-exclusion from matching an earlier post.
    contentId: `mcp-post-${randomUUID()}`,
    suffix: "ordinal",
  });
  const id = `blog/${slug}.md`;
  const publishDate = toTimestamp(input.publishDate) ?? Date.now();
  const tags = input.tags ?? [];
  await saveAuthoredContent({
    kind: "post",
    id,
    slug,
    filePath: id,
    frontmatter: {
      title: input.title,
      public: input.isPublic,
      tags,
      ...(input.category ? { category: input.category } : {}),
      publishDate: iso(publishDate),
      createdVia: MCP_CREATED_VIA,
    },
    body,
    title: input.title,
    excerpt: authoredExcerpt(body),
    publishDate,
    public: input.isPublic,
    tags,
    category: input.category ?? null,
    createdVia: MCP_CREATED_VIA,
    dataSource: "database",
    source: "database",
  });
}

async function createDatabaseMemo(input: z.infer<typeof createMemoInput>) {
  const body = formatMarkdownBody(input.content);
  const stamp = Date.now();
  const fileName = `${stamp}_${limax(input.title || "memo") || "memo"}.md`;
  const id = `Memos/${fileName}`;
  const slug = claimSlug(db, {
    type: "memo",
    base: limax(fileName.replace(/\.md$/u, "")) || String(stamp),
    contentId: id,
  });
  const authoredMetadata: Record<string, unknown> = { title: input.title, tags: input.tags };
  await attachClippingReference(body, authoredMetadata, getMcpAuthContext().userId ?? null, id);
  const title = input.title?.trim() || extractMemoTitle({}, body) || slug;
  await withClippingVisibilityLock(() =>
    saveAuthoredContent({
      kind: "memo",
      id,
      slug,
      filePath: id,
      frontmatter: {
        ...authoredMetadata,
        public: input.isPublic,
        tags: input.tags,
        publishDate: iso(stamp),
        createdVia: MCP_CREATED_VIA,
      },
      body,
      title,
      publishDate: stamp,
      public: input.isPublic,
      tags: input.tags,
      dataSource: "database",
      source: "database",
    })
  );
  return id;
}

const listPostsInput = z.object({
  page: z.number().int().min(1).default(1),
  limit: z.number().int().min(1).max(50).default(10),
  search: z.string().refine(isSearchQueryWithinBudget).optional(),
  category: z.string().optional(),
  tag: z.string().optional(),
  published: z.boolean().default(true),
});
const createPostInput = z.object({
  title: z.string().min(1),
  content: z.string().min(1),
  tags: z.array(z.string()).optional(),
  category: z.string().optional(),
  isPublic: z.boolean().default(true),
  publishDate: z.union([z.string(), z.number()]).optional(),
});
const updatePostContentInput = z.object({
  slug: z.string(),
  content: z.string().min(1),
  title: z.string().optional(),
  tags: z.array(z.string()).optional(),
  category: z.string().optional(),
  isPublic: z.boolean().optional(),
});
const updatePostTimeInput = z.object({
  slug: z.string(),
  publishDate: z.union([z.string(), z.number()]).optional(),
  updateDate: z.union([z.string(), z.number()]).optional(),
});
const updatePostVisibilityInput = z.object({ slug: z.string(), isPublic: z.boolean() });
const deletePostInput = z.object({ slug: z.string() });

const listMemosInput = z.object({
  limit: z.number().int().min(1).max(50).default(10),
  cursor: z.string().optional(),
  publicOnly: z.boolean().default(true),
  search: z.string().refine(isSearchQueryWithinBudget).optional(),
  tag: z.string().optional(),
});
const createMemoInput = z.object({
  content: z.string().min(1),
  title: z.string().optional(),
  isPublic: z.boolean().default(true),
  tags: z.array(z.string()).default([]),
});
const updateMemoInput = z.object({
  slug: z.string(),
  content: z.string().min(1),
  title: z.string().optional(),
  isPublic: z.boolean().default(true),
  tags: z.array(z.string()).optional(),
});
const deleteMemoInput = z.object({ slug: z.string() });

const semanticInput = z.object({
  q: z.string().min(1).refine(isSearchQueryWithinBudget),
  topK: z.number().int().min(1).max(50).default(20),
  type: z.enum(["all", "post", "memo"]).default("all"),
  publishedOnly: z.boolean().default(true),
});
const enhancedInput = semanticInput.extend({
  q: z.string().min(1).max(8192),
  rerankTopK: z.number().int().min(1).max(50).default(20),
  rerank: z.boolean().default(true),
});

const listTagsInput = z.object({
  includeDrafts: z.boolean().default(false),
  includeUnpublished: z.boolean().default(false),
});

const listTagPostsInput = listTagsInput.extend({
  tag: z.string().min(1),
});

const listAllTagPostsInput = listTagsInput.extend({
  limitPerTag: z.number().int().min(1).optional(),
});

function ands(conds: any[]) {
  return conds.length ? and(...conds) : undefined;
}

function requireAdminForUnpublished(publishedOnly: boolean) {
  if (!publishedOnly && !getMcpAuthContext().isAdmin) {
    requireAdmin();
  }
}

async function buildConnectedServer<TTransport>(nextTransport: TTransport) {
  await initializeDB(false);
  const server = new McpServer(
    { name: "blog-mcp-http", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );

  server.tool(
    "posts_list",
    "List blog posts (public by default)",
    listPostsInput.shape,
    async (args) => {
      const {
        page = 1,
        limit = 10,
        search,
        category,
        tag,
        published = true,
      } = args as z.infer<typeof listPostsInput>;
      requireAdminForUnpublished(published);
      const offset = (page - 1) * limit;
      const conds: any[] = [eq(postsTable.type, "post")];
      if (published) conds.push(eq(postsTable.draft, false), eq(postsTable.public, true));
      if (search) {
        const searchCondition = buildContentSearchCondition(search);
        if (searchCondition) conds.push(searchCondition);
      }
      if (category) conds.push(eq(postsTable.category, category));
      if (tag) conds.push(like(postsTable.tags, `%${tag}%`));
      const { items, total } = await withClippingVisibilityLock(async () => {
        const rows = await db
          .select({
            id: postsTable.id,
            slug: postsTable.slug,
            title: postsTable.title,
            excerpt: postsTable.excerpt,
            publishDate: postsTable.publishDate,
            updateDate: postsTable.updateDate,
            category: postsTable.category,
            tags: postsTable.tags,
            public: postsTable.public,
            createdVia: postsTable.createdVia,
            source: postsTable.source,
            dataSource: postsTable.dataSource,
            filePath: postsTable.filePath,
          })
          .from(postsTable)
          .where(ands(conds))
          .orderBy(desc(postsTable.publishDate))
          .limit(limit)
          .offset(offset);
        const items = (
          await annotateContentRows(rows as PostRow[], "post", {
            assumeVisibilityLock: true,
          })
        ).map(({ filePath: _filePath, source: _source, dataSource: _dataSource, ...item }) => item);
        const total =
          (await db.select({ count: sql<number>`count(*)` }).from(postsTable).where(ands(conds)))[0]
            ?.count ?? 0;
        return { items, total };
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                items,
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    "posts_create",
    "Create & publish a post (writes Markdown)",
    createPostInput.shape,
    async (args) => {
      // 管理员专属
      requireAdmin();
      const input = args as z.infer<typeof createPostInput>;
      if (isDatabaseContentAuthority()) {
        await createDatabasePost(input);
        return { content: [{ type: "text", text: "ok" }] };
      }
      const fm = buildFrontmatter({
        title: input.title,
        public: input.isPublic,
        tags: input.tags,
        category: input.category,
        publishDate: input.publishDate ?? Date.now(),
        extra: { createdVia: MCP_CREATED_VIA },
      });
      const md = `${fm}${formatMarkdownBody(input.content)}`;
      await writeStorageFile(
        "local",
        buildDatedMarkdownPath(LOCAL_PATHS.posts[0] || "/blog", input.title),
        md
      );
      await triggerIncrementalSync();
      return { content: [{ type: "text", text: "ok" }] };
    }
  );

  server.tool(
    "posts_update_content",
    "Update a post's content/metadata by slug. Prefer preserving or supplying complete frontmatter metadata such as title, tags, category, public, and publishDate when available.",
    updatePostContentInput.shape,
    async (args) => {
      // 管理员专属
      requireAdmin();
      const input = args as z.infer<typeof updatePostContentInput>;
      const row = await db
        .select()
        .from(postsTable)
        .where(and(eq(postsTable.slug, input.slug), eq(postsTable.type, "post")))
        .limit(1)
        .then((r) => r[0]);
      if (!row) throw new Error("Post not found");
      const result = await updateFrontmatterInStorage(
        row,
        (fm) => {
          if (input.title) fm.title = input.title;
          if (Array.isArray(input.tags)) fm.tags = input.tags;
          if (typeof input.isPublic === "boolean") fm.public = input.isPublic;
          if (input.category) fm.category = input.category;
          fm.updateDate = new Date().toISOString();
        },
        input.content,
        "post"
      );
      if (!isDatabaseContentAuthority()) await triggerIncrementalSync();
      return buildToolResult(result);
    }
  );

  server.tool(
    "posts_update_time",
    "Update publish/update time by slug",
    updatePostTimeInput.shape,
    async (args) => {
      // 管理员专属
      requireAdmin();
      const input = args as z.infer<typeof updatePostTimeInput>;
      const row = await db
        .select()
        .from(postsTable)
        .where(and(eq(postsTable.slug, input.slug), eq(postsTable.type, "post")))
        .limit(1)
        .then((r) => r[0]);
      if (!row) throw new Error("Post not found");
      const result = await updateFrontmatterInStorage(
        row,
        (fm) => {
          if (input.publishDate) fm.publishDate = iso(input.publishDate);
          if (input.updateDate) fm.updateDate = iso(input.updateDate);
        },
        undefined,
        "post"
      );
      if (!isDatabaseContentAuthority()) await triggerIncrementalSync();
      return buildToolResult(result);
    }
  );

  server.tool(
    "posts_update_visibility",
    "Toggle visibility by slug",
    updatePostVisibilityInput.shape,
    async (args) => {
      // 管理员专属
      requireAdmin();
      const input = args as z.infer<typeof updatePostVisibilityInput>;
      const row = await db
        .select()
        .from(postsTable)
        .where(and(eq(postsTable.slug, input.slug), eq(postsTable.type, "post")))
        .limit(1)
        .then((r) => r[0]);
      if (!row) throw new Error("Post not found");
      const result = await updateFrontmatterInStorage(
        row,
        (fm) => {
          fm.public = input.isPublic;
          fm.updateDate = new Date().toISOString();
        },
        undefined,
        "post"
      );
      if (!isDatabaseContentAuthority()) await triggerIncrementalSync();
      return buildToolResult(result);
    }
  );

  server.tool(
    "posts_delete",
    "Delete a post by slug (removes file)",
    deletePostInput.shape,
    async (args) => {
      // 管理员专属
      requireAdmin();
      const input = args as z.infer<typeof deletePostInput>;
      const row = await db
        .select()
        .from(postsTable)
        .where(and(eq(postsTable.slug, input.slug), eq(postsTable.type, "post")))
        .limit(1)
        .then((r) => r[0]);
      if (!row) throw new Error("Post not found");
      if (isDatabaseContentAuthority()) {
        await deleteAuthoredContent(row.id);
        return { content: [{ type: "text", text: "ok" }] };
      }
      if (!row.filePath) throw new Error("Post not found or missing filePath");
      await deleteStorageFile(resolveStorageSource(row), row.filePath);
      await deleteIndexedContentRow(row.id);
      await triggerIncrementalSync();
      return { content: [{ type: "text", text: "ok" }] };
    }
  );

  function requireAdminIfRequested(options: {
    includeDrafts?: boolean;
    includeUnpublished?: boolean;
  }) {
    if (options.includeDrafts || options.includeUnpublished) {
      requireAdmin();
    }
  }

  server.tool(
    "tags.list",
    "List aggregated tags (public by default)",
    listTagsInput.shape,
    async (args) => {
      const { includeDrafts = false, includeUnpublished = false } = args as z.infer<
        typeof listTagsInput
      >;
      requireAdminIfRequested({ includeDrafts, includeUnpublished });
      const summaries = await getTagSummaries({ includeDrafts, includeUnpublished });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              items: summaries,
              total: summaries.length,
            }),
          },
        ],
      };
    }
  );

  server.tool(
    "tags.listPosts",
    "List posts that contain the given tag",
    listTagPostsInput.shape,
    async (args) => {
      const {
        tag,
        includeDrafts = false,
        includeUnpublished = false,
      } = args as z.infer<typeof listTagPostsInput>;
      requireAdminIfRequested({ includeDrafts, includeUnpublished });
      const posts = await getPostsByTag(tag, { includeDrafts, includeUnpublished });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              tag,
              items: posts,
              total: posts.length,
            }),
          },
        ],
      };
    }
  );

  server.tool(
    "tags.listAllPosts",
    "List all tags along with their associated posts",
    listAllTagPostsInput.shape,
    async (args) => {
      const {
        includeDrafts = false,
        includeUnpublished = false,
        limitPerTag,
      } = args as z.infer<typeof listAllTagPostsInput>;
      requireAdminIfRequested({ includeDrafts, includeUnpublished });
      const options = { includeDrafts, includeUnpublished };
      const bundles = await groupPostsByTag(
        options,
        typeof limitPerTag === "number" ? limitPerTag : undefined
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              items: bundles,
              total: bundles.length,
              limitPerTag: typeof limitPerTag === "number" ? limitPerTag : undefined,
            }),
          },
        ],
      };
    }
  );

  server.tool(
    "memos_list",
    "List memos (supports cursor via date)",
    listMemosInput.shape,
    async (args) => {
      const input = args as z.infer<typeof listMemosInput>;
      requireAdminForUnpublished(input.publicOnly);
      const conds: any[] = [eq(postsTable.type, "memo")];
      if (input.publicOnly) {
        conds.push(eq(postsTable.draft, false), eq(postsTable.public, true));
      }
      if (input.search) {
        const searchCondition = buildContentSearchCondition(input.search);
        if (searchCondition) conds.push(searchCondition);
      }
      if (input.tag) conds.push(like(postsTable.tags, `%${input.tag}%`));
      if (input.cursor) {
        const [cursorDate] = decodeURIComponent(input.cursor).split("_");
        const ts = new Date(cursorDate).getTime();
        if (!Number.isNaN(ts)) conds.push(sql`${postsTable.publishDate} < ${ts}`);
      }
      const { items, nextCursor, hasMore } = await withClippingVisibilityLock(async () => {
        const rows = await db
          .select()
          .from(postsTable)
          .where(ands(conds))
          .orderBy(desc(postsTable.publishDate), desc(postsTable.id))
          .limit(input.limit + 1);
        const hasMore = rows.length > input.limit;
        const annotatedItems = await annotateContentRows(
          hasMore ? rows.slice(0, input.limit) : rows,
          "memo",
          { assumeVisibilityLock: true }
        );
        const items = input.publicOnly
          ? annotatedItems.map((item) => toPublicMcpMemo(item as Record<string, unknown>))
          : annotatedItems;
        let nextCursor: string | undefined;
        if (hasMore && items.length)
          nextCursor = `${iso(items[items.length - 1].publishDate || Date.now())}_${items[items.length - 1].id}`;
        return { items, nextCursor, hasMore };
      });
      return {
        content: [{ type: "text", text: JSON.stringify({ items, nextCursor, hasMore }, null, 2) }],
      };
    }
  );

  server.tool("memos_create", "Create a memo", createMemoInput.shape, async (args) => {
    // 管理员专属
    requireAdmin();
    const input = args as z.infer<typeof createMemoInput>;
    if (isDatabaseContentAuthority()) {
      const memoId = await createDatabaseMemo(input);
      notifyClippingChange(memoId);
      return { content: [{ type: "text", text: "ok" }] };
    }
    const authoredMetadata: Record<string, unknown> = { title: input.title, tags: input.tags };
    const rel = buildMemoRelativePath(
      `${Date.now()}_${limax(input.title || "memo")}.md`,
      LOCAL_PATHS.memos[0]
    );
    await attachClippingReference(
      input.content,
      authoredMetadata,
      getMcpAuthContext().userId ?? null,
      rel
    );
    const fm = buildFrontmatter({
      title: input.title,
      public: input.isPublic,
      tags: input.tags,
      publishDate: Date.now(),
      extra: {
        createdVia: MCP_CREATED_VIA,
        ...(authoredMetadata.clipping ? { clipping: authoredMetadata.clipping } : {}),
      },
    });
    const md = `${fm}${formatMarkdownBody(input.content)}`;
    await withClippingVisibilityLock(() => writeStorageFile("local", rel, md, { flag: "wx" }));
    try {
      await triggerIncrementalSync({ throwOnError: true });
    } catch (error) {
      try {
        await withClippingVisibilityLock(async () => {
          await deleteStorageFile("local", rel);
          await deleteIndexedContentRow(rel);
          await triggerIncrementalSync({ throwOnError: true });
        });
      } catch (rollbackError) {
        console.error("[MCP] memo create rollback failed:", rollbackError);
      }
      throw error;
    }
    notifyClippingChange(rel);
    return { content: [{ type: "text", text: "ok" }] };
  });

  server.tool(
    "memos_update",
    "Update memo content/metadata by slug. Prefer preserving or supplying complete frontmatter metadata such as title, tags, public, and publishDate when available.",
    updateMemoInput.shape,
    async (args) => {
      // 管理员专属
      requireAdmin();
      const input = args as z.infer<typeof updateMemoInput>;
      const { result, rowId } = await withClippingVisibilityLock(async () => {
        const row = await db
          .select()
          .from(postsTable)
          .where(and(eq(postsTable.slug, input.slug), eq(postsTable.type, "memo")))
          .limit(1)
          .then((r) => r[0]);
        if (!row) throw new Error("Memo not found");
        if (!isDatabaseContentAuthority() && !row.filePath)
          throw new Error("Memo not found or missing filePath");
        const mutateFrontmatter = async (fm: Record<string, unknown>) => {
          if (input.title !== undefined) fm.title = input.title;
          fm.public = input.isPublic;
          if (input.tags !== undefined) fm.tags = input.tags;
          fm.updateDate = new Date().toISOString();
          await attachClippingReference(
            input.content,
            fm,
            getMcpAuthContext().userId ?? null,
            row.id
          );
        };
        const previousRaw = isDatabaseContentAuthority()
          ? null
          : await readStorageFile(resolveStorageSource(row), row.filePath);
        const result = await updateFrontmatterInStorage(
          row,
          mutateFrontmatter,
          input.content,
          "memo"
        );
        if (isDatabaseContentAuthority()) return { rowId: row.id, result };
        try {
          await triggerIncrementalSync({ throwOnError: true });
        } catch (error) {
          try {
            if (previousRaw !== null)
              await writeStorageFile(resolveStorageSource(row), row.filePath, previousRaw);
            await restoreIndexedContentRow(row);
            await triggerIncrementalSync({ throwOnError: true });
          } catch (rollbackError) {
            console.error("[MCP] memo update rollback failed:", rollbackError);
          }
          throw error;
        }
        return {
          rowId: row.id,
          result,
        };
      });
      notifyClippingChange(rowId);
      return buildToolResult(result);
    }
  );

  server.tool("memos_delete", "Delete memo by slug", deleteMemoInput.shape, async (args) => {
    // 管理员专属
    requireAdmin();
    const input = args as z.infer<typeof deleteMemoInput>;
    const rowId = await withClippingVisibilityLock(async () => {
      const row = await db
        .select()
        .from(postsTable)
        .where(and(eq(postsTable.slug, input.slug), eq(postsTable.type, "memo")))
        .limit(1)
        .then((r) => r[0]);
      if (!row) throw new Error("Memo not found");
      if (isDatabaseContentAuthority()) {
        await deleteAuthoredContent(row.id);
        return row.id;
      }
      if (!row.filePath) throw new Error("Memo not found or missing filePath");
      const previousRaw = await readStorageFile(resolveStorageSource(row), row.filePath);
      let deletedIndexed = false;
      try {
        await deleteStorageFile(resolveStorageSource(row), row.filePath);
        await deleteIndexedContentRow(row.id);
        deletedIndexed = true;
        await triggerIncrementalSync({ throwOnError: true });
      } catch (error) {
        try {
          await writeStorageFile(resolveStorageSource(row), row.filePath, previousRaw);
          if (deletedIndexed) await restoreIndexedContentRow(row);
          await triggerIncrementalSync({ throwOnError: true });
        } catch (rollbackError) {
          console.error("[MCP] memo delete rollback failed:", rollbackError);
        }
        throw error;
      }
      return row.id;
    });
    notifyClippingChange(rowId);
    return { content: [{ type: "text", text: "ok" }] };
  });

  server.tool(
    "search_semantic",
    "Semantic search over posts and memos",
    semanticInput.shape,
    async (args) => {
      const input = args as z.infer<typeof semanticInput>;
      requireAdminForUnpublished(input.publishedOnly);
      const items = await semanticSearch({
        q: input.q,
        topK: input.topK,
        type: input.type,
        publishedOnly: input.publishedOnly,
      });
      return { content: [{ type: "text", text: JSON.stringify(items, null, 2) }] };
    }
  );
  server.registerTool(
    "search_content",
    {
      description: "Search site content with rag, rewrite, or keyword mode",
      inputSchema: contentSearchInputObjectSchema
        .extend({
          topK: z.number().int().min(1).max(50).default(20),
          publishedOnly: z.boolean().optional(),
        })
        .strict(),
    },
    async (args) => {
      const { publishedOnly, ...input } = args;
      const isAdmin = getMcpAuthContext().isAdmin;
      if (publishedOnly === false) requireAdminForUnpublished(false);
      const visibility =
        publishedOnly === true ? "public" : publishedOnly === false ? "all" : input.visibility;
      const result = await executeContentModes(
        { ...input, ...(visibility ? { visibility } : {}) },
        { isAdmin }
      );
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  );
  server.tool(
    "search_enhanced",
    "RAG search with protected keyword fallback",
    enhancedInput.shape,
    async (args) => {
      const input = args as z.infer<typeof enhancedInput>;
      requireAdminForUnpublished(input.publishedOnly);
      const items = await enhancedSearch({
        q: input.q,
        topK: input.topK,
        type: input.type,
        publishedOnly: input.publishedOnly,
        rerankTopK: input.rerankTopK,
        rerank: input.rerank,
      });
      return { content: [{ type: "text", text: JSON.stringify(items, null, 2) }] };
    }
  );

  registerPlaybookTools(server);
  registerMcpToolCatalog(server, principalFromMcpAuth(getMcpAuthContext()));

  await server.connect(nextTransport as any);
  return { server, transport: nextTransport };
}

export async function createMcpWebTransport(): Promise<{
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
}> {
  return buildConnectedServer(
    new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() })
  );
}
