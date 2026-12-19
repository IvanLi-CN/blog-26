import { z } from "zod";
import { SlugConflictError } from "@/lib/content-slug";
import { ContentRevisionError } from "@/server/services/content-revision-service";
import {
  ContentToolError,
  type ContentToolKind,
  type ContentToolView,
  createContent,
  getContent,
  listContent,
  transitionContent,
  updateContent,
} from "@/server/services/content-tool-service";
import { principalCanReadPrivate } from "../capabilities";
import { defineTool } from "../registry";
import { ok, toolError } from "../result";
import { contentRevisionToolCode, reasonField, revisionActor } from "../revision";
import type { AnyToolDescriptor, ToolResult } from "../types";

function failure<T>(error: unknown): ToolResult<T> {
  if (error instanceof ContentToolError) return toolError(error.code, error.message, error.details);
  if (error instanceof ContentRevisionError)
    return toolError(contentRevisionToolCode(error.code), error.message);
  if (error instanceof SlugConflictError) return toolError("CONFLICT", error.message);
  return toolError("INTERNAL", "Content operation failed");
}

const listInputShape = {
  page: z.number().int().min(1).default(1),
  limit: z.number().int().min(1).max(50).default(10),
  search: z.string().min(1).max(500).optional(),
  category: z.string().min(1).max(100).optional(),
  tag: z.string().min(1).max(100).optional(),
  // Honoured only with content.read_private; other callers stay on the public set.
  includeDrafts: z.boolean().default(false),
  includeArchived: z.boolean().default(false),
};

const getInputShape = {
  slug: z.string().min(1).max(200),
  includeDrafts: z.boolean().default(false),
  includeArchived: z.boolean().default(false),
};

const createInputShape = {
  title: z.string().min(1).max(300).optional(),
  body: z.string().min(1).max(1_000_000),
  slug: z.string().min(1).max(200).optional(),
  tags: z.array(z.string().min(1).max(100)).max(50).optional(),
  category: z.string().max(100).nullable().optional(),
  author: z.string().max(200).nullable().optional(),
  image: z.string().max(2000).nullable().optional(),
  publishDate: z.union([z.string().min(1), z.number().int()]).optional(),
  reason: reasonField,
};

const updateInputShape = {
  slug: z.string().min(1).max(200),
  slugTo: z.string().min(1).max(200).optional(),
  title: z.string().min(1).max(300).optional(),
  body: z.string().min(1).max(1_000_000).optional(),
  tags: z.array(z.string().min(1).max(100)).max(50).optional(),
  category: z.string().max(100).nullable().optional(),
  author: z.string().max(200).nullable().optional(),
  image: z.string().max(2000).nullable().optional(),
  publishDate: z.union([z.string().min(1), z.number().int()]).optional(),
  reason: reasonField,
};

const lifecycleInputSchema = z.object({
  slug: z.string().min(1).max(200),
  reason: reasonField,
});

const listSchema = z.object(listInputShape);
const getSchema = z.object(getInputShape);
const createSchema = z.object(createInputShape);
const updateSchema = z.object(updateInputShape);

const KINDS: Array<{ kind: ContentToolKind; label: string; plural: string }> = [
  { kind: "post", label: "post", plural: "Posts" },
  { kind: "project", label: "project", plural: "Projects" },
  { kind: "memo", label: "memo", plural: "Memos" },
];

function lifecycleAction(
  kind: ContentToolKind,
  action: "publish" | "unpublish" | "archive" | "restore"
): string {
  switch (action) {
    case "publish":
      return `Publish a ${kind}; it enters public reading, search, and RAG`;
    case "unpublish":
      return `Return a ${kind} to draft and remove it from every public surface`;
    case "archive":
      return `Archive a ${kind}; it keeps its body, slug, comments, and history but leaves every default list, public reading, search, and RAG`;
    case "restore":
      return `Clear the archived state of a ${kind} without republishing it`;
  }
}

function contentToolsFor(
  kind: ContentToolKind,
  label: string,
  plural: string
): AnyToolDescriptor[] {
  return [
    defineTool<
      z.infer<typeof listSchema>,
      { items: Omit<ContentToolView, "body">[]; page: number; limit: number; hasMore: boolean }
    >({
      name: `${label}.list`,
      title: `List ${plural.toLowerCase()}`,
      description: `List ${plural.toLowerCase()} with stable pagination. Callers without content.read_private only see the public set; includeDrafts and includeArchived default to false and are honoured only with content.read_private.`,
      input: listSchema,
      capabilities: ["content.read_public"],
      approval: "none",
      readOnly: true,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          const result = await listContent(
            { canReadPrivate: principalCanReadPrivate(ctx.principal) },
            { kind, ...input }
          );
          return ok({
            items: result.items.map(({ body: _body, ...item }) => item),
            page: result.page,
            limit: result.limit,
            hasMore: result.hasMore,
          });
        } catch (error) {
          return failure(error);
        }
      },
    }),

    defineTool<z.infer<typeof getSchema>, ContentToolView>({
      name: `${label}.get`,
      title: `Get ${label}`,
      description: `Read one ${label} by slug. Callers without content.read_private only see the public set; drafts and archived content require includeDrafts/includeArchived and content.read_private.`,
      input: getSchema,
      capabilities: ["content.read_public"],
      approval: "none",
      readOnly: true,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          return ok(
            await getContent(
              { canReadPrivate: principalCanReadPrivate(ctx.principal) },
              { kind, ...input }
            )
          );
        } catch (error) {
          return failure(error);
        }
      },
    }),

    defineTool<z.infer<typeof createSchema>, ContentToolView>({
      name: `${label}.create`,
      title: `Create ${label} draft`,
      description: `Create a ${label} draft. New content is unpublished until an explicit publish.`,
      input: createSchema,
      capabilities: ["content.write"],
      approval: "none",
      readOnly: false,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          const { reason, ...rest } = input;
          return ok(
            await createContent(
              ctx.principal.userId ?? ctx.principal.email ?? null,
              {
                kind,
                ...rest,
              },
              { actor: revisionActor(ctx, `${label}.create`, reason) }
            )
          );
        } catch (error) {
          return failure(error);
        }
      },
    }),

    defineTool<z.infer<typeof updateSchema>, ContentToolView>({
      name: `${label}.update`,
      title: `Update ${label}`,
      description: `Update a ${label}'s body or metadata. The stored lifecycle is preserved.`,
      input: updateSchema,
      capabilities: ["content.write"],
      approval: "required",
      readOnly: false,
      surfaces: ["mcp", "assistant", "command"],
      async execute(_ctx, input) {
        try {
          const { reason, ...rest } = input;
          return ok(
            await updateContent(
              { kind, ...rest },
              {
                actor: revisionActor(_ctx, `${label}.update`, reason),
              }
            )
          );
        } catch (error) {
          return failure(error);
        }
      },
    }),

    ...(["publish", "unpublish", "archive", "restore"] as const).map(
      (action: "publish" | "unpublish" | "archive" | "restore") =>
        defineTool<z.infer<typeof lifecycleInputSchema>, ContentToolView>({
          name: `${label}.${action}`,
          title: `${action[0]?.toUpperCase() ?? ""}${action.slice(1)} ${label}`,
          description: lifecycleAction(kind, action),
          input: lifecycleInputSchema,
          capabilities: ["content.publish"],
          approval: "required",
          readOnly: false,
          surfaces: ["mcp", "assistant", "command"],
          async execute(_ctx, input) {
            try {
              return ok(
                await transitionContent({ kind, slug: input.slug }, action, {
                  actor: revisionActor(_ctx, `${label}.${action}`, input.reason),
                })
              );
            } catch (error) {
              return failure(error);
            }
          },
        })
    ),
  ];
}

export const contentTools: AnyToolDescriptor[] = KINDS.flatMap(({ kind, label, plural }) =>
  contentToolsFor(kind, label, plural)
);
