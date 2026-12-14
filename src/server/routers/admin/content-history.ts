import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  type ContentRevisionChangeKind,
  type ContentRevisionDomain,
  ContentRevisionError,
  getContentRevision,
  listContentRevisions,
} from "@/server/services/content-revision-service";
import { adminProcedure, createTRPCRouter } from "../../trpc";

const iso = (value: number | null) => (value === null ? null : new Date(value).toISOString());

const listInput = z.object({
  domain: z
    .enum(["post", "memo", "project", "playbook_topic", "playbook_project", "playbook_policy"])
    .optional(),
  changeKind: z
    .enum([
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
    ])
    .optional(),
  slug: z.string().min(1).max(200).optional(),
  actorKind: z.enum(["admin", "mcp", "assistant", "command", "system"]).optional(),
  from: z.number().int().optional(),
  to: z.number().int().optional(),
  limit: z.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(200).optional(),
});

/**
 * Read-only content revision history. There is deliberately no delete, restore,
 * or rollback procedure: history expires through the retention job only.
 */
export const adminContentHistoryRouter = createTRPCRouter({
  list: adminProcedure.input(listInput).query(async ({ input }) => {
    const result = await listContentRevisions({
      domain: input.domain as ContentRevisionDomain | undefined,
      changeKind: input.changeKind as ContentRevisionChangeKind | undefined,
      slug: input.slug,
      actorKind: input.actorKind,
      from: input.from,
      to: input.to,
      limit: input.limit,
      cursor: input.cursor,
    });
    return {
      items: result.items.map((item) => ({ ...item, createdAt: iso(item.createdAt) })),
      nextCursor: result.nextCursor,
    };
  }),

  get: adminProcedure.input(z.object({ id: z.string().min(1) })).query(async ({ input }) => {
    try {
      const detail = await getContentRevision(input.id);
      return {
        ...detail,
        createdAt: iso(detail.createdAt),
        media: detail.media.map((entry) => ({ ...entry })),
      };
    } catch (error) {
      if (error instanceof ContentRevisionError && error.code === "NOT_FOUND")
        throw new TRPCError({ code: "NOT_FOUND", message: "Revision not found" });
      throw error;
    }
  }),
});
