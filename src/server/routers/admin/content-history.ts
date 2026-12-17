import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  type ContentRevisionActorKind,
  type ContentRevisionChangeKind,
  type ContentRevisionDomain,
  ContentRevisionError,
  contentRevisionDayCounts,
  getContentRevision,
  listContentRevisions,
} from "@/server/services/content-revision-service";
import { adminProcedure, createTRPCRouter } from "../../trpc";

const iso = (value: number | null) => (value === null ? null : new Date(value).toISOString());

/** Filter vocabularies track the service unions; a new member fails to compile here. */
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

/** An inverted window is a caller error, not an empty page. */
const orderedWindow = <T extends { from?: number; to?: number }>(value: T) =>
  value.from === undefined || value.to === undefined || value.from <= value.to;

const listInput = z
  .object({
    domain: z.enum(DOMAINS).optional(),
    changeKind: z.enum(CHANGE_KINDS).optional(),
    slug: z.string().min(1).max(200).optional(),
    actorKind: z.enum(ACTOR_KINDS).optional(),
    actorId: z.string().min(1).max(200).optional(),
    contentKey: z.string().min(1).max(200).optional(),
    from: z.number().int().optional(),
    to: z.number().int().optional(),
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).max(200).optional(),
  })
  .refine(orderedWindow, { message: "from must not be after to", path: ["from"] });

const daysInput = z
  .object({
    from: z.number().int(),
    to: z.number().int(),
    domain: z.enum(DOMAINS).optional(),
    actorKind: z.enum(ACTOR_KINDS).optional(),
    // Day buckets follow the reader's zone; the server cannot know it.
    offsetMinutes: z
      .number()
      .int()
      .min(-14 * 60)
      .max(14 * 60)
      .optional(),
  })
  .refine(orderedWindow, { message: "from must not be after to", path: ["from"] });

/**
 * Read-only content revision history. There is deliberately no delete, restore,
 * or rollback procedure: history expires through the retention job only.
 */
export const adminContentHistoryRouter = createTRPCRouter({
  list: adminProcedure.input(listInput).query(async ({ input }) => {
    const result = await listContentRevisions({
      domain: input.domain,
      changeKind: input.changeKind,
      slug: input.slug,
      actorKind: input.actorKind,
      actorId: input.actorId,
      contentKey: input.contentKey,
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

  /** Days with activity in a window, so the range picker can mark them. */
  days: adminProcedure.input(daysInput).query(async ({ input }) => ({
    days: await contentRevisionDayCounts(input),
  })),

  get: adminProcedure
    .input(z.object({ id: z.string().min(1).max(200) }))
    .query(async ({ input }) => {
      try {
        const detail = await getContentRevision(input.id);
        return { ...detail, createdAt: iso(detail.createdAt) };
      } catch (error) {
        if (error instanceof ContentRevisionError && error.code === "NOT_FOUND")
          throw new TRPCError({ code: "NOT_FOUND", message: "Revision not found" });
        throw error;
      }
    }),
});
