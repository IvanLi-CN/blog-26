import { z } from "zod";
import {
  type ContentRevisionActorKind,
  type ContentRevisionChangeKind,
  type ContentRevisionDetail,
  type ContentRevisionDomain,
  ContentRevisionError,
  type ContentRevisionListItem,
  getContentRevision,
  listContentRevisions,
} from "@/server/services/content-revision-service";
import { defineTool } from "../registry";
import { ok, toolError } from "../result";
import { contentRevisionToolCode } from "../revision";
import type { AnyToolDescriptor, ToolResult } from "../types";

const DOMAINS = [
  "post",
  "memo",
  "project",
  "playbook_topic",
  "playbook_project",
  "playbook_policy",
] as const satisfies readonly ContentRevisionDomain[];

const CHANGE_KINDS = [
  "create",
  "update",
  "publish",
  "unpublish",
  "archive",
  "restore",
  "delete",
  "repo_pull",
  "repo_remote_delete",
  "create_draft",
  "update_draft",
  "withdraw",
  "publish_batch",
  "pull",
  "rollback",
] as const satisfies readonly ContentRevisionChangeKind[];

const ACTOR_KINDS = [
  "admin",
  "mcp",
  "assistant",
  "command",
  "system",
] as const satisfies readonly ContentRevisionActorKind[];

const listSchema = z.object({
  domain: z.enum(DOMAINS).optional(),
  changeKind: z.enum(CHANGE_KINDS).optional(),
  slug: z.string().min(1).max(200).optional(),
  actorKind: z.enum(ACTOR_KINDS).optional(),
  actorId: z.string().min(1).max(200).optional(),
  contentKey: z.string().min(1).max(200).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(200).optional(),
});

const getSchema = z.object({ id: z.string().uuid() });

function failure<T>(error: unknown): ToolResult<T> {
  if (error instanceof ContentRevisionError)
    return toolError(contentRevisionToolCode(error.code), error.message);
  return toolError("INTERNAL", "Revision read failed");
}

function serializeItem(item: ContentRevisionListItem) {
  return {
    id: item.id,
    domain: item.domain,
    contentKey: item.contentKey,
    revision: item.revision,
    slug: item.slug,
    changeKind: item.changeKind,
    batchId: item.batchId,
    createdAt: new Date(item.createdAt).toISOString(),
    actorKind: item.actorKind,
    actorId: item.actorId,
    surface: item.surface,
    tool: item.tool,
    requestId: item.requestId,
    approvalId: item.approvalId,
    reason: item.reason,
    contentHash: item.contentHash,
    payloadVersion: item.payloadVersion,
  };
}

function serializeDetail(detail: ContentRevisionDetail) {
  return {
    ...serializeItem(detail),
    before: detail.before,
    after: detail.after,
    documents: detail.documents,
    media: detail.media,
    payloadUnavailable: detail.payloadUnavailable,
    afterUnavailable: detail.afterUnavailable,
  };
}

export const historyTools: AnyToolDescriptor[] = [
  defineTool<z.infer<typeof listSchema>, unknown>({
    name: "revision.list",
    title: "List content revisions",
    description:
      "List immutable content revisions recorded in the database, newest first. Read-only; body and payload are not returned by the list.",
    input: listSchema,
    capabilities: ["content.history"],
    approval: "none",
    readOnly: true,
    surfaces: ["mcp"],
    async execute(_ctx, input) {
      try {
        const result = await listContentRevisions({
          domain: input.domain,
          changeKind: input.changeKind,
          slug: input.slug,
          actorKind: input.actorKind,
          actorId: input.actorId,
          contentKey: input.contentKey,
          from: input.from ? Date.parse(input.from) : undefined,
          to: input.to ? Date.parse(input.to) : undefined,
          limit: input.limit,
          cursor: input.cursor,
        });
        return ok({
          items: result.items.map(serializeItem),
          nextCursor: result.nextCursor,
        });
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<z.infer<typeof getSchema>, unknown>({
    name: "revision.get",
    title: "Get a content revision",
    description:
      "Read one content revision with its before and after state and its media manifest. Read-only; unavailable media or an unreadable payload is flagged instead of substituted or failing the read.",
    input: getSchema,
    capabilities: ["content.history"],
    approval: "none",
    readOnly: true,
    surfaces: ["mcp"],
    async execute(_ctx, input) {
      try {
        return ok(serializeDetail(await getContentRevision(input.id)));
      } catch (error) {
        return failure(error);
      }
    },
  }),
];
