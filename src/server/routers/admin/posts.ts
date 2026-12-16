import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { EmbeddingsRepository, type VectorizationStatus } from "@/lib/ai/embeddings-repo";
import { clearSearchCache } from "@/lib/ai/search-cache";
import { claimSlug, SlugConflictError } from "@/lib/content-slug";
import { extractPostDraftFields } from "@/lib/post-body-contract";
import { computePostContentHash } from "@/lib/post-body-contract-server";
import { buildContentSearchCondition } from "@/lib/search/content-search";
import { isSearchQueryWithinBudget } from "@/lib/search/query";
import { applyContentFileRefs, prepareContentFileRefs } from "@/server/services/content-file-index";
import {
  adminRevisionContext,
  type ContentRevisionChangeKind,
  recordContentRevision,
  runContentWriteTransaction,
} from "@/server/services/content-revision-service";
import { getResolvedLlmConfig } from "@/server/services/llm-settings";
import { db } from "../../../lib/db";
import { contentFileRefs, type Post as PostRow, posts } from "../../../lib/schema";
import { adminProcedure, createTRPCRouter } from "../../trpc";

/**
 * The change kind an edit actually performs. An update that only flips a lifecycle
 * flag is a publish, unpublish, archive or restore, not a body edit, so the history
 * filter agrees with the lifecycle buttons.
 */
function revisionKindForUpdate(
  current: PostRow,
  next: { draft: boolean; public: boolean; archivedAt: number | null }
): ContentRevisionChangeKind {
  if (next.archivedAt !== current.archivedAt)
    return next.archivedAt === null ? "restore" : "archive";
  if (next.draft !== current.draft || next.public !== current.public)
    return next.draft ? "unpublish" : "publish";
  return "update";
}

/** Keys the content writer derives itself; a restored copy must not overwrite them. */
const DERIVED_METADATA_KEYS = ["content", "media", "mediaVersion"] as const;

/**
 * Authored metadata restored from a revision. Only the keys the writer does not
 * derive are kept, so an attachment list survives while the media manifest and
 * the authored body stay owned by the write path.
 */
function restoredMetadata(raw: string | undefined): string | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new TRPCError({ code: "BAD_REQUEST", message: "metadata 不是合法的 JSON" });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new TRPCError({ code: "BAD_REQUEST", message: "metadata 必须是 JSON 对象" });
  const base = { ...(parsed as Record<string, unknown>) };
  for (const key of DERIVED_METADATA_KEYS) delete base[key];
  return Object.keys(base).length > 0 ? JSON.stringify(base) : null;
}

// 输入验证 schemas
const getPostsSchema = z.object({
  page: z.number().min(1).default(1),
  limit: z.number().min(1).max(100).default(20),
  search: z.string().refine(isSearchQueryWithinBudget).optional(),
  status: z.enum(["all", "published", "draft", "archived"]).default("all"),
  includeArchived: z.boolean().default(false),
  sortBy: z.enum(["publishDate", "updateDate", "title"]).default("publishDate"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

const createPostSchema = z.object({
  title: z.string().min(1, "标题不能为空"),
  body: z.string().min(1, "内容不能为空"),
  slug: z.string().min(1, "Slug 不能为空"),
  excerpt: z.string().optional(),
  type: z.string().default("post"),
  draft: z.boolean().default(true),
  public: z.boolean().default(true),
  category: z.string().optional().nullable(),
  tags: z.array(z.string()).optional(),
  author: z.string().optional().nullable(),
  image: z.string().optional().nullable(),
  publishDate: z.number().optional(),
  updateDate: z.number().optional(),
  /** Authored metadata restored from a revision; derived keys are dropped. */
  metadata: z
    .string()
    .max(256 * 1024)
    .optional(),
});

const updatePostSchema = z.object({
  id: z.string(),
  title: z.string().min(1, "标题不能为空").optional(),
  body: z.string().min(1, "内容不能为空").optional(),
  slug: z.string().min(1, "Slug 不能为空").optional(),
  excerpt: z.string().optional(),
  type: z.string().optional(),
  draft: z.boolean().optional(),
  public: z.boolean().optional(),
  category: z.string().optional().nullable(),
  tags: z.array(z.string()).optional(),
  author: z.string().optional().nullable(),
  image: z.string().optional().nullable(),
  publishDate: z.number().optional(),
  updateDate: z.number().optional(),
});

const deletePostSchema = z.object({
  id: z.string(),
});

const uploadImageSchema = z.object({
  filename: z.string().min(1, "文件名不能为空"),
  content: z.string().min(1, "文件内容不能为空"), // Base64 encoded
  contentType: z.string().optional(),
});

export const adminPostsRouter = createTRPCRouter({
  // 获取文章列表
  list: adminProcedure.input(getPostsSchema).query(async ({ input }) => {
    const { page, limit, search, status, includeArchived, sortBy, sortOrder } = input;
    const offset = (page - 1) * limit;

    try {
      // 构建查询条件
      const conditions = [];

      // 只显示文章类型的内容，排除闪念(memo)和其他类型
      conditions.push(eq(posts.type, "post"));

      // 搜索条件
      if (search) {
        const searchCondition = buildContentSearchCondition(search);
        if (searchCondition) conditions.push(searchCondition);
      }

      // 状态过滤
      if (status === "archived") {
        conditions.push(isNotNull(posts.archivedAt));
      } else {
        // Archived content leaves every default list unless explicitly requested.
        if (!includeArchived) conditions.push(isNull(posts.archivedAt));
        if (status === "published") {
          conditions.push(and(eq(posts.draft, false), eq(posts.public, true)));
        } else if (status === "draft") {
          conditions.push(eq(posts.draft, true));
        }
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      // 排序字段映射
      const sortField = {
        publishDate: posts.publishDate,
        updateDate: posts.updateDate,
        title: posts.title,
      }[sortBy];

      // 获取文章列表
      const postsList = await db
        .select()
        .from(posts)
        .where(whereClause)
        .orderBy(sortOrder === "desc" ? desc(sortField) : sortField)
        .limit(limit)
        .offset(offset);

      // 获取总数
      const totalResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(posts)
        .where(whereClause);

      const total = totalResult[0]?.count || 0;

      // 计算向量化状态
      const resolved = await getResolvedLlmConfig();
      const model = resolved.embedding.model || "BAAI/bge-m3";
      type PostWithVector = PostRow & { vectorizationStatus?: VectorizationStatus };
      const postsWithVector: PostWithVector[] = await Promise.all(
        postsList.map(async (p) => {
          const status = await EmbeddingsRepository.getVectorizationStatus(
            p.id,
            model,
            p.contentHash
          );
          const enriched: PostWithVector = { ...p, vectorizationStatus: status };
          return enriched;
        })
      );

      return {
        posts: postsWithVector,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      };
    } catch (error) {
      console.error("获取文章列表失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "获取文章列表失败",
      });
    }
  }),

  // 获取单个文章
  get: adminProcedure.input(z.object({ id: z.string() })).query(async ({ input }) => {
    try {
      const post = await db.select().from(posts).where(eq(posts.id, input.id)).get();

      if (!post) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "文章不存在",
        });
      }

      return post;
    } catch (error) {
      if (error instanceof TRPCError) {
        throw error;
      }
      console.error("获取文章失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "获取文章失败",
      });
    }
  }),

  // 通过 slug 获取文章
  getBySlug: adminProcedure.input(z.object({ slug: z.string() })).query(async ({ input }) => {
    try {
      const post = await db.select().from(posts).where(eq(posts.slug, input.slug)).get();

      if (!post) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "文章不存在",
        });
      }

      return post;
    } catch (error) {
      if (error instanceof TRPCError) {
        throw error;
      }
      console.error("通过 slug 获取文章失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "获取文章失败",
      });
    }
  }),

  // 创建文章
  create: adminProcedure.input(createPostSchema).mutation(async ({ input }) => {
    try {
      const now = Date.now();
      const extracted = extractPostDraftFields(input.body, input);
      const contentHash = computePostContentHash(extracted);
      const claimedSlug = claimSlug(db, {
        type: input.type,
        base: extracted.slug,
        contentId: `post-${now}`,
        suffix: "ordinal",
      });
      const postId = `post-${now}`;
      const newPost = {
        id: postId,
        // 新建内容的 slug 必须经认领取得（ADR 0046）。
        slug: claimedSlug,
        type: input.type,
        title: extracted.title,
        excerpt: extracted.excerpt,
        body: extracted.body,
        draft: extracted.draft,
        public: extracted.public,
        category: extracted.category,
        tags: JSON.stringify(extracted.tags),
        author: extracted.author,
        image: extracted.image,
        publishDate: extracted.publishDate ?? input.publishDate ?? now,
        updateDate: extracted.updateDate ?? input.updateDate ?? now,
        contentHash,
        // A revision-restored draft keeps its authored metadata; derived keys are
        // rebuilt by `prepareContentFileRefs` below.
        metadata: restoredMetadata(input.metadata),
        dataSource: "local",
        lastModified: now,
        source: "local",
        filePath: `blog/${extracted.slug}.md`,
      };

      const prepared = await prepareContentFileRefs(newPost as PostRow);
      await runContentWriteTransaction((tx) => {
        tx.insert(posts)
          .values({ ...newPost, metadata: prepared.metadata })
          .run();
        recordContentRevision(tx, {
          row: { ...newPost, metadata: prepared.metadata } as PostRow,
          changeKind: "create",
          actor: adminRevisionContext("post.create"),
        });
        applyContentFileRefs(tx, newPost as PostRow, prepared);
      });
      clearSearchCache();

      return {
        success: true,
        message: "文章创建成功",
        post: { ...newPost, metadata: prepared.metadata },
      };
    } catch (error) {
      if (error instanceof SlugConflictError) {
        throw new TRPCError({ code: "CONFLICT", message: error.message });
      }
      // A rejected input must stay a caller error, not become an internal failure.
      if (error instanceof TRPCError) throw error;
      console.error("创建文章失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "创建文章失败",
      });
    }
  }),

  // 更新文章
  update: adminProcedure.input(updatePostSchema).mutation(async ({ input }) => {
    const { id, ...updateData } = input;

    try {
      // 检查文章是否存在
      const existingPost = await db.select().from(posts).where(eq(posts.id, id)).get();

      if (!existingPost) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "文章不存在",
        });
      }

      // 更新文章
      const nextContent = updateData.body ?? existingPost.body;
      const extracted = extractPostDraftFields(nextContent, {
        title: existingPost.title,
        slug: existingPost.slug,
        excerpt: existingPost.excerpt,
        draft: existingPost.draft,
        public: existingPost.public,
        category: existingPost.category,
        author: existingPost.author,
        image: existingPost.image,
        publishDate: existingPost.publishDate,
        updateDate: existingPost.updateDate,
        tags: existingPost.tags,
      });

      // 显式改名才重新认领；否则保留本内容已有的 slug，不从正文或路径重算。
      const nextSlug = updateData.slug
        ? claimSlug(db, {
            type: existingPost.type,
            base: updateData.slug,
            contentId: id,
            onConflict: "reject",
          })
        : existingPost.slug;

      const updatedData = {
        title: updateData.title ?? extracted.title,
        // 已存在内容默认保留自己的 slug（ADR 0046）。显式改名必须通过认领，
        // 撞到别人的 slug 时失败，而不是静默改写。
        slug: nextSlug,
        excerpt: updateData.excerpt ?? extracted.excerpt,
        body: extracted.body,
        draft: updateData.draft ?? extracted.draft,
        public: updateData.public ?? extracted.public,
        category: updateData.category ?? extracted.category,
        tags: JSON.stringify(updateData.tags ?? extracted.tags),
        author: updateData.author ?? extracted.author,
        image: updateData.image ?? extracted.image,
        publishDate: updateData.publishDate ?? extracted.publishDate ?? existingPost.publishDate,
        updateDate: updateData.updateDate ?? Date.now(),
        lastModified: Date.now(),
        filePath: existingPost.filePath || `blog/${nextSlug}.md`,
      };
      const contentHash = computePostContentHash(updatedData);
      const nextRow = { ...existingPost, ...updatedData, contentHash } as PostRow;
      const prepared = await prepareContentFileRefs(nextRow, {
        previousMetadata: existingPost.metadata,
      });

      await runContentWriteTransaction((tx) => {
        const currentPost = tx.select().from(posts).where(eq(posts.id, id)).get();
        if (!currentPost) throw new TRPCError({ code: "NOT_FOUND", message: "文章不存在" });
        recordContentRevision(tx, {
          row: currentPost,
          changeKind: revisionKindForUpdate(currentPost, {
            draft: updatedData.draft,
            public: updatedData.public,
            archivedAt:
              (updatedData as { archivedAt?: number | null }).archivedAt ?? currentPost.archivedAt,
          }),
          actor: adminRevisionContext("post.update"),
        });
        const updated = tx
          .update(posts)
          .set({ ...updatedData, contentHash })
          .where(eq(posts.id, id))
          .returning({ id: posts.id })
          .get();
        if (!updated) throw new TRPCError({ code: "NOT_FOUND", message: "文章不存在" });
        applyContentFileRefs(tx, nextRow, prepared);
      });
      clearSearchCache();

      return {
        success: true,
        message: "文章更新成功",
      };
    } catch (error) {
      if (error instanceof SlugConflictError) {
        throw new TRPCError({ code: "CONFLICT", message: error.message });
      }
      if (error instanceof TRPCError) {
        throw error;
      }
      console.error("更新文章失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "更新文章失败",
      });
    }
  }),

  // 删除文章
  delete: adminProcedure.input(deletePostSchema).mutation(async ({ input }) => {
    try {
      // 检查文章是否存在
      const existingPost = await db.select().from(posts).where(eq(posts.id, input.id)).get();

      if (!existingPost) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "文章不存在",
        });
      }

      // 删除文章
      await runContentWriteTransaction((tx) => {
        const currentPost = tx.select().from(posts).where(eq(posts.id, input.id)).get();
        if (!currentPost) return;
        recordContentRevision(tx, {
          row: currentPost,
          changeKind: "delete",
          actor: adminRevisionContext("post.delete"),
        });
        tx.delete(contentFileRefs)
          .where(
            and(
              eq(contentFileRefs.contentKind, currentPost.type),
              eq(contentFileRefs.contentId, input.id)
            )
          )
          .run();
        tx.delete(posts).where(eq(posts.id, input.id)).run();
      });
      clearSearchCache();

      return {
        success: true,
        message: "文章删除成功",
      };
    } catch (error) {
      if (error instanceof TRPCError) {
        throw error;
      }
      console.error("删除文章失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "删除文章失败",
      });
    }
  }),

  // 批量操作
  batchUpdate: adminProcedure
    .input(
      z.object({
        ids: z.array(z.string()).min(1),
        action: z.enum(["publish", "unpublish", "delete"]),
      })
    )
    .mutation(async ({ input }) => {
      const { ids, action } = input;
      // One batch is one history unit: every row it really changes shares an id.
      const batchId = crypto.randomUUID();

      try {
        let _result: unknown;

        switch (action) {
          case "publish":
            _result = await runContentWriteTransaction((tx) => {
              // Only rows that actually change get a revision; publishing an already
              // published row would claim a transition that did not happen.
              const rows = tx
                .select()
                .from(posts)
                .where(
                  and(inArray(posts.id, ids), or(eq(posts.draft, true), eq(posts.public, false)))
                )
                .all();
              for (const row of rows)
                recordContentRevision(tx, {
                  row,
                  changeKind: "publish",
                  actor: adminRevisionContext("post.batchPublish"),
                  batchId,
                });
              // The update follows the same rows as the revisions: publishing an
              // already published row must not move updateDate without a record.
              if (rows.length === 0) return null;
              return tx
                .update(posts)
                .set({ draft: false, public: true, updateDate: Date.now() })
                .where(
                  inArray(
                    posts.id,
                    rows.map((row) => row.id)
                  )
                )
                .run();
            });
            break;

          case "unpublish":
            _result = await runContentWriteTransaction((tx) => {
              const rows = tx
                .select()
                .from(posts)
                .where(
                  and(inArray(posts.id, ids), or(eq(posts.public, true), eq(posts.draft, false)))
                )
                .all();
              for (const row of rows)
                recordContentRevision(tx, {
                  row,
                  changeKind: "unpublish",
                  actor: adminRevisionContext("post.batchUnpublish"),
                  batchId,
                });
              if (rows.length === 0) return null;
              return tx
                .update(posts)
                .set({ draft: true, updateDate: Date.now() })
                .where(
                  inArray(
                    posts.id,
                    rows.map((row) => row.id)
                  )
                )
                .run();
            });
            break;

          case "delete":
            _result = await runContentWriteTransaction((tx) => {
              const rows = tx.select().from(posts).where(inArray(posts.id, ids)).all();
              for (const row of rows) {
                recordContentRevision(tx, {
                  row,
                  changeKind: "delete",
                  actor: adminRevisionContext("post.batchDelete"),
                  batchId,
                });
                tx.delete(contentFileRefs)
                  .where(
                    and(
                      eq(contentFileRefs.contentKind, row.type),
                      eq(contentFileRefs.contentId, row.id)
                    )
                  )
                  .run();
              }
              return tx.delete(posts).where(inArray(posts.id, ids)).run();
            });
            break;

          default:
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "无效的操作类型",
            });
        }
        clearSearchCache();

        return {
          success: true,
          message: `批量${action === "publish" ? "发布" : action === "unpublish" ? "取消发布" : "删除"}成功`,
          affectedCount: ids.length,
        };
      } catch (error) {
        if (error instanceof TRPCError) {
          throw error;
        }
        console.error("批量操作失败:", error);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "批量操作失败",
        });
      }
    }),

  // 上传图片
  uploadImage: adminProcedure.input(uploadImageSchema).mutation(async ({ input }) => {
    const { filename, content, contentType } = input;

    try {
      // 验证文件类型
      const allowedTypes = ["image/jpeg", "image/jpg", "image/png", "image/gif", "image/webp"];
      if (contentType && !allowedTypes.includes(contentType)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "不支持的文件类型。支持的类型：JPEG, PNG, GIF, WebP",
        });
      }

      // 解码 Base64 内容
      const buffer = Buffer.from(content, "base64");

      // 验证文件大小 (5MB)
      const maxSize = 5 * 1024 * 1024;
      if (buffer.length > maxSize) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "文件太大。最大支持 5MB",
        });
      }

      // 生成安全的文件名
      const timestamp = Date.now();
      const randomString = Math.random().toString(36).substring(2, 15);
      const extension = filename.split(".").pop() || "jpg";
      const safeFilename = `${timestamp}-${randomString}.${extension}`;

      // 确保上传目录存在
      const { writeFile, mkdir } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const { existsSync } = await import("node:fs");

      const uploadDir = join(process.cwd(), "public", "uploads", "images");
      if (!existsSync(uploadDir)) {
        await mkdir(uploadDir, { recursive: true });
      }

      // 保存文件
      const filePath = join(uploadDir, safeFilename);
      await writeFile(filePath, buffer);

      // 返回文件 URL
      const fileUrl = `/uploads/images/${safeFilename}`;

      return {
        success: true,
        url: fileUrl,
        filename: safeFilename,
        size: buffer.length,
        type: contentType || "image/jpeg",
      };
    } catch (error) {
      if (error instanceof TRPCError) {
        throw error;
      }
      console.error("图片上传失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "图片上传失败",
      });
    }
  }),
});
