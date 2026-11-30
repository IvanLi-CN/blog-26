import { and, asc, desc, eq, like, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, initializeDB } from "@/lib/db";
import { posts } from "@/lib/schema";
import { buildContentSearchCondition } from "@/lib/search/content-search";
import { defineTool } from "../registry";
import { ok, toolError } from "../result";
import type { AnyToolDescriptor, ToolExecutionContext } from "../types";

type PostRow = typeof posts.$inferSelect;

const listPostsInput = z.object({
  page: z.number().int().min(1).default(1),
  limit: z.number().int().min(1).max(50).default(10),
  search: z.string().min(1).max(500).optional(),
  category: z.string().min(1).max(100).optional(),
  tag: z.string().min(1).max(100).optional(),
});

const getPostInput = z.object({
  slug: z.string().min(1).max(200),
});

export type ToolPostSummary = {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  publishDate: string;
  updateDate: string | null;
  category: string | null;
  tags: string[];
  author: string | null;
  image: string | null;
  draft: boolean;
  public: boolean;
};

export type ToolPostDetail = ToolPostSummary & {
  body: string;
  metadata: unknown;
};

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((tag) => String(tag).trim()).filter(Boolean) : [];
  } catch {
    return raw
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean);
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

function toSummary(row: PostRow): ToolPostSummary {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    publishDate: new Date(row.publishDate).toISOString(),
    updateDate: row.updateDate === null ? null : new Date(row.updateDate).toISOString(),
    category: row.category,
    tags: parseTags(row.tags),
    author: row.author,
    image: row.image,
    draft: row.draft,
    public: row.public,
  };
}

function visibilityConditions(ctx: ToolExecutionContext): SQL[] {
  // Readers and PAT-backed agents see the public reading set; the frontend
  // administrator may list and read the whole content set.
  return ctx.principal.kind === "admin" ? [] : [eq(posts.draft, false), eq(posts.public, true)];
}

export const contentTools: AnyToolDescriptor[] = [
  defineTool<
    z.infer<typeof listPostsInput>,
    { items: ToolPostSummary[]; page: number; limit: number; hasMore: boolean }
  >({
    name: "post.list",
    title: "List posts",
    description: "List published posts with stable pagination. Admins may include drafts.",
    input: listPostsInput,
    capabilities: ["content.read"],
    approval: "none",
    readOnly: true,
    surfaces: ["mcp", "assistant", "command"],
    async execute(ctx, input) {
      if (!db) await initializeDB();
      const conditions = [...visibilityConditions(ctx), eq(posts.type, "post")];
      if (input.category) conditions.push(eq(posts.category, input.category));
      if (input.tag) conditions.push(like(posts.tags, `%${input.tag}%`));
      if (input.search) {
        const searchCondition = buildContentSearchCondition(input.search);
        if (searchCondition) conditions.push(searchCondition);
      }

      const offset = (input.page - 1) * input.limit;
      const rows = await db
        .select()
        .from(posts)
        .where(and(...conditions))
        .orderBy(desc(posts.publishDate), asc(posts.id))
        .limit(input.limit + 1)
        .offset(offset);
      const hasMore = rows.length > input.limit;
      return ok({
        items: rows.slice(0, input.limit).map(toSummary),
        page: input.page,
        limit: input.limit,
        hasMore,
      });
    },
  }),

  defineTool<z.infer<typeof getPostInput>, ToolPostDetail>({
    name: "post.get",
    title: "Get post",
    description: "Read one post by slug. Readers only see the public reading set.",
    input: getPostInput,
    capabilities: ["content.read"],
    approval: "none",
    readOnly: true,
    surfaces: ["mcp", "assistant", "command"],
    async execute(ctx, input) {
      if (!db) await initializeDB();
      const row = await db
        .select()
        .from(posts)
        .where(
          and(...visibilityConditions(ctx), eq(posts.type, "post"), eq(posts.slug, input.slug))
        )
        .limit(1)
        .then((rows) => rows[0]);

      if (!row) return toolError("NOT_FOUND", "Post not found");
      return ok({
        ...toSummary(row),
        body: row.body,
        metadata: parseMetadata(row.metadata),
      });
    },
  }),
];
