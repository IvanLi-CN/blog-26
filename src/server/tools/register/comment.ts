import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { db, initializeDB } from "@/lib/db";
import { projectCatalog } from "@/lib/project-catalog";
import { comments, posts, readers } from "@/lib/schema";
import { isClippingRowPublic } from "@/server/clipping/projection";
import { consumeCommentRateLimit } from "@/server/routers/comments";
import { defineTool } from "../registry";
import { ok, toolError } from "../result";
import type { AnyToolDescriptor, ToolExecutionContext, ToolResult } from "../types";

type CommentRow = typeof comments.$inferSelect;
type CommentTargetType = "article" | "memo" | "project";
type Target = { type: CommentTargetType; key: string };
type PrincipalKind = "admin" | "reader" | "pat";

class CommentToolError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "CONFLICT" | "VALIDATION" | "FORBIDDEN" | "RATE_LIMITED",
    message: string
  ) {
    super(message);
    this.name = "CommentToolError";
  }
}

function failure<T>(error: unknown): ToolResult<T> {
  if (error instanceof CommentToolError) return toolError(error.code, error.message);
  return toolError("INTERNAL", "Comment operation failed");
}

const listInput = z.object({
  slug: z.string().min(1).max(200),
  targetType: z.enum(["article", "memo", "project"]).default("article"),
  page: z.number().int().min(1).default(1),
  limit: z.number().int().min(1).max(50).default(20),
  // Administrators see every status by default; pass false to force approved-only.
  includePending: z.boolean().optional(),
  includeDeleted: z.boolean().default(false),
});

const createInput = z.object({
  slug: z.string().min(1).max(200),
  targetType: z.enum(["article", "memo", "project"]).default("article"),
  content: z.string().trim().min(1).max(1000),
  parentId: z.string().min(1).max(100).optional(),
  submissionKey: z.string().min(1).max(200).optional(),
});

const updateInput = z.object({
  commentId: z.string().min(1).max(100),
  content: z.string().trim().min(1).max(1000),
  expectedRevision: z.number().int().positive().optional(),
});

const moderateInput = z.object({
  commentId: z.string().min(1).max(100),
  status: z.enum(["pending", "approved", "rejected"]),
  expectedRevision: z.number().int().positive().optional(),
});

const archiveInput = z.object({
  commentId: z.string().min(1).max(100),
  expectedRevision: z.number().int().positive().optional(),
});

export type CommentToolView = {
  id: string;
  content: string;
  targetType: CommentTargetType;
  targetKey: string;
  status: "pending" | "approved" | "rejected";
  deleted: boolean;
  authorName: string;
  authorRole: "reader" | "admin";
  parentId: string | null;
  rootId: string | null;
  revision: number;
  createdAt: string;
};

function toView(row: CommentRow): CommentToolView {
  return {
    id: row.id,
    content: row.content,
    targetType: row.targetType,
    targetKey: row.targetKey,
    status: row.status,
    deleted: row.deletedAt !== null,
    authorName: row.authorName,
    authorRole: row.authorRole,
    parentId: row.parentId,
    rootId: row.rootId,
    revision: row.revision,
    createdAt: new Date(row.createdAt * 1000).toISOString(),
  };
}

async function ensureDatabase(): Promise<void> {
  if (!db) await initializeDB();
}

async function resolveTarget(
  target: Target,
  principalKind: PrincipalKind,
  allowUnpublished = principalKind === "admin"
): Promise<void> {
  if (target.type === "project") {
    if (!projectCatalog.some((project) => project.slug === target.key))
      throw new CommentToolError("NOT_FOUND", "Comment target not found");
    return;
  }
  const expectedType = target.type === "article" ? "post" : "memo";
  const row = await db
    .select()
    .from(posts)
    .where(and(eq(posts.slug, target.key), eq(posts.type, expectedType)))
    .limit(1)
    .then((rows) => rows[0]);
  if (!row) throw new CommentToolError("NOT_FOUND", "Comment target not found");
  if (!allowUnpublished) {
    if (row.draft || !row.public || row.archivedAt !== null)
      throw new CommentToolError("NOT_FOUND", "Comment target not found");
    if (target.type === "memo" && !(await isClippingRowPublic(row)))
      throw new CommentToolError("NOT_FOUND", "Comment target not found");
  }
}

function targetCondition(target: Target) {
  return and(eq(comments.targetType, target.type), eq(comments.targetKey, target.key));
}

/** Comments the caller may see: approved public ones plus their own. */
function visibleCondition(ctx: ToolExecutionContext) {
  if (ctx.principal.kind === "admin") return undefined;
  const userId = ctx.principal.userId;
  if (!userId) return eq(comments.status, "approved");
  return or(
    eq(comments.status, "approved"),
    eq(comments.readerId, userId),
    eq(comments.frontendUserId, userId)
  );
}

async function requireComment(commentId: string): Promise<CommentRow> {
  const row = await db.select().from(comments).where(eq(comments.id, commentId)).limit(1);
  const found = row[0];
  if (!found) throw new CommentToolError("NOT_FOUND", "Comment not found");
  return found;
}

function revisionGuard(row: CommentRow, expectedRevision: number | undefined) {
  if (expectedRevision !== undefined && row.revision !== expectedRevision)
    throw new CommentToolError("CONFLICT", "The comment was updated by another request");
}

async function updateComment(
  commentId: string,
  expectedRevision: number | undefined,
  patch: { content?: string; status?: CommentRow["status"]; deletedAt?: number }
): Promise<CommentRow> {
  return db.transaction((tx) => {
    const row = tx.select().from(comments).where(eq(comments.id, commentId)).get();
    if (!row) throw new CommentToolError("NOT_FOUND", "Comment not found");
    revisionGuard(row, expectedRevision);
    const updated = tx
      .update(comments)
      .set({ ...patch, revision: row.revision + 1 })
      .where(and(eq(comments.id, commentId), eq(comments.revision, row.revision)))
      .returning()
      .get();
    if (!updated)
      throw new CommentToolError("CONFLICT", "The comment was updated by another request");
    return updated;
  });
}

async function authorIdentity(ctx: ToolExecutionContext): Promise<{
  authorName: string;
  readerId: string | null;
  authorEmail: string | null;
}> {
  if (ctx.principal.kind === "admin")
    return {
      authorName: ctx.principal.email ?? "Administrator",
      readerId: null,
      authorEmail: ctx.principal.email ?? null,
    };
  if (ctx.principal.userId) {
    const reader = await db
      .select({ displayName: readers.displayName, githubLogin: readers.githubLogin })
      .from(readers)
      .where(eq(readers.id, ctx.principal.userId))
      .limit(1)
      .then((rows) => rows[0]);
    if (reader?.displayName || reader?.githubLogin)
      return {
        authorName: reader.displayName ?? reader.githubLogin ?? "Reader",
        readerId: ctx.principal.userId,
        authorEmail: null,
      };
  }
  return {
    authorName: ctx.principal.email ?? "Reader",
    readerId: ctx.principal.userId ?? null,
    authorEmail: null,
  };
}

async function createCommentTool(ctx: ToolExecutionContext, input: z.infer<typeof createInput>) {
  await ensureDatabase();
  const target: Target = { type: input.targetType ?? "article", key: input.slug };
  // Creating a comment keeps the existing rule: the target must be publicly readable.
  await resolveTarget(target, ctx.principal.kind, false);
  const submissionKey = input.submissionKey ?? randomUUID();
  const frontendUserId = ctx.principal.frontendUserId ?? null;
  const owner = ctx.principal.userId
    ? frontendUserId
      ? or(eq(comments.readerId, ctx.principal.userId), eq(comments.frontendUserId, frontendUserId))
      : eq(comments.readerId, ctx.principal.userId)
    : frontendUserId
      ? eq(comments.frontendUserId, frontendUserId)
      : undefined;

  if (owner) {
    const existing = await db
      .select()
      .from(comments)
      .where(and(owner, eq(comments.submissionKey, submissionKey)))
      .limit(1)
      .then((rows) => rows[0]);
    if (existing) {
      if (
        existing.content !== input.content ||
        existing.targetType !== target.type ||
        existing.targetKey !== target.key ||
        existing.parentId !== (input.parentId ?? null)
      )
        throw new CommentToolError("CONFLICT", "submissionKey belongs to another comment");
      return { comment: toView(existing) };
    }
  }

  const rateLimitKey = frontendUserId ?? ctx.principal.userId ?? ctx.principal.email ?? "anonymous";
  if (!consumeCommentRateLimit(rateLimitKey))
    throw new CommentToolError("RATE_LIMITED", "评论提交过于频繁，请稍后再试");

  let rootId: string | null = null;
  if (input.parentId) {
    const parent = await requireComment(input.parentId);
    if (
      parent.targetType !== target.type ||
      parent.targetKey !== target.key ||
      parent.status !== "approved" ||
      parent.deletedAt !== null
    )
      throw new CommentToolError("VALIDATION", "Can only reply to an approved comment");
    rootId = parent.rootId ?? parent.id;
  }

  const identity = await authorIdentity(ctx);
  const authorRole = ctx.principal.kind === "admin" ? ("admin" as const) : ("reader" as const);
  const status = authorRole === "admin" ? ("approved" as const) : ("pending" as const);
  const id = randomUUID();
  const created = await db
    .insert(comments)
    .values({
      id,
      content: input.content,
      postSlug: target.key,
      targetType: target.type,
      targetKey: target.key,
      authorName: identity.authorName,
      authorEmail: identity.authorEmail,
      readerId: identity.readerId,
      frontendUserId,
      parentId: input.parentId ?? null,
      rootId,
      authorRole,
      status,
      revision: 1,
      submissionKey,
      createdAt: Math.floor(Date.now() / 1000),
    })
    .returning()
    .get();
  return { comment: toView(created) };
}

export const commentTools: AnyToolDescriptor[] = [
  defineTool<
    z.infer<typeof listInput>,
    { items: CommentToolView[]; page: number; limit: number; hasMore: boolean }
  >({
    name: "comment.list",
    title: "List comments",
    description:
      "List comments for a content target. Readers see approved comments and their own pending comments; administrators may include pending or deleted comments.",
    input: listInput,
    capabilities: ["content.read"],
    approval: "none",
    readOnly: true,
    surfaces: ["mcp", "assistant", "command"],
    async execute(ctx, input) {
      try {
        await ensureDatabase();
        const target: Target = { type: input.targetType ?? "article", key: input.slug };
        await resolveTarget(target, ctx.principal.kind);
        const conditions = [targetCondition(target)];
        if (ctx.principal.kind !== "admin" || !input.includeDeleted)
          conditions.push(isNull(comments.deletedAt));
        const visible = visibleCondition(ctx);
        if (visible) conditions.push(visible);
        if (ctx.principal.kind === "admin" && input.includePending === false)
          conditions.push(eq(comments.status, "approved"));

        const offset = (input.page - 1) * input.limit;
        const rows = await db
          .select()
          .from(comments)
          .where(and(...conditions))
          .orderBy(desc(comments.createdAt), desc(comments.id))
          .limit(input.limit + 1)
          .offset(offset);
        return ok({
          items: rows.slice(0, input.limit).map(toView),
          page: input.page,
          limit: input.limit,
          hasMore: rows.length > input.limit,
        });
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<z.infer<typeof createInput>, { comment: CommentToolView }>({
    name: "comment.create",
    title: "Create comment",
    description:
      "Create a comment as the caller. Reader comments stay pending; administrator comments follow the existing approval rules.",
    input: createInput,
    capabilities: ["comment.create"],
    approval: "none",
    readOnly: false,
    surfaces: ["mcp", "assistant", "command"],
    async execute(ctx, input) {
      try {
        return ok(await createCommentTool(ctx, input));
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<z.infer<typeof updateInput>, { comment: CommentToolView }>({
    name: "comment.update",
    title: "Update comment",
    description: "Edit any comment's text. Administrator only.",
    input: updateInput,
    capabilities: ["comment.moderate"],
    approval: "required",
    readOnly: false,
    surfaces: ["mcp", "assistant", "command"],
    async execute(_ctx, input) {
      try {
        await ensureDatabase();
        const row = await requireComment(input.commentId);
        if (row.deletedAt !== null)
          throw new CommentToolError("CONFLICT", "Deleted comments cannot be edited");
        const updated = await updateComment(input.commentId, input.expectedRevision, {
          content: input.content,
        });
        return ok({ comment: toView(updated) });
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<z.infer<typeof moderateInput>, { comment: CommentToolView }>({
    name: "comment.moderate",
    title: "Moderate comment",
    description:
      "Set a comment's moderation status. Administrator-authored comments can only stay approved.",
    input: moderateInput,
    capabilities: ["comment.moderate"],
    approval: "required",
    readOnly: false,
    surfaces: ["mcp", "assistant", "command"],
    async execute(_ctx, input) {
      try {
        await ensureDatabase();
        const row = await requireComment(input.commentId);
        if (row.deletedAt !== null)
          throw new CommentToolError("CONFLICT", "Deleted comments cannot be moderated");
        if (row.authorRole === "admin" && input.status !== "approved")
          throw new CommentToolError("VALIDATION", "Administrator comments stay approved");
        const updated = await updateComment(input.commentId, input.expectedRevision, {
          status: input.status,
        });
        return ok({ comment: toView(updated) });
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<z.infer<typeof archiveInput>, { comment: CommentToolView }>({
    name: "comment.archive",
    title: "Archive comment",
    description:
      "Soft-delete a comment with the existing deletedAt semantics. Replies and the record are preserved; restore stays in the Console.",
    input: archiveInput,
    capabilities: ["comment.moderate"],
    approval: "required",
    readOnly: false,
    surfaces: ["mcp", "assistant", "command"],
    async execute(_ctx, input) {
      try {
        await ensureDatabase();
        const row = await requireComment(input.commentId);
        if (row.deletedAt !== null) {
          revisionGuard(row, input.expectedRevision);
          return ok({ comment: toView(row) });
        }
        const updated = await updateComment(input.commentId, input.expectedRevision, {
          deletedAt: Date.now(),
        });
        return ok({ comment: toView(updated) });
      } catch (error) {
        return failure(error);
      }
    },
  }),
];
