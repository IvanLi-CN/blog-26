import { z } from "zod";
import type { PlaybookObjectKind } from "@/lib/playbook/authoring";
import { ContentRevisionError } from "@/server/services/content-revision-service";
import {
  getPlaybookActionService,
  type PlaybookActionError,
  type PlaybookActionService,
  toPlaybookActionError,
} from "@/server/services/playbook-actions";
import { getPlaybookSnapshotStore } from "@/server/services/playbook-snapshot-store";
import { principalCanReadPrivate } from "../capabilities";
import { defineTool } from "../registry";
import { ok, toolError } from "../result";
import { contentRevisionToolCode, reasonField, revisionActor } from "../revision";
import type { AnyToolDescriptor, ToolErrorCode, ToolExecutionContext, ToolResult } from "../types";

const kindSchema = z.enum(["topic", "project", "policy"]);
const baseRefShape = {
  baseHash: z.string().nullable().optional(),
  baseCommit: z.string().nullable().optional(),
};
const objectShape = { kind: kindSchema, slug: z.string().min(1).max(200) };

const listInput = z.object({ kind: kindSchema.optional() });
const getInput = z.object(objectShape);
const createInput = z.object({
  ...objectShape,
  reason: reasonField,
  frontmatter: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "Topic frontmatter. Topic tags belong in catalog_categories; project tags belong in record.insights.tags, not frontmatter or body."
    ),
  body: z
    .string()
    .max(1_000_000)
    .default("")
    .describe(
      "Markdown body. Use `## Taxonomy` only for tag rationale; never write a `- Tags:` line."
    ),
  record: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Project record metadata. Project tags belong in insights.tags as a string array."),
  resources: z
    .array(
      z.object({
        path: z.string().min(1),
        text: z.string().optional(),
        base64: z.string().optional(),
      })
    )
    .max(50)
    .optional(),
});
const updateInput = z.object({
  ...objectShape,
  ...baseRefShape,
  reason: reasonField,
  frontmatter: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "Topic frontmatter. Topic tags belong in catalog_categories; project tags belong in record.insights.tags, not frontmatter or body."
    ),
  body: z
    .string()
    .max(1_000_000)
    .optional()
    .describe("Markdown body. Never declare a `- Tags:` line under `## Taxonomy`."),
  record: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Project record metadata. Project tags belong in insights.tags as a string array."),
});
const publishInput = z.object({
  reason: reasonField,
  objects: z
    .array(
      z.object({
        kind: kindSchema,
        slug: z.string().min(1).max(200),
        resolutions: z
          .array(
            z.object({
              conflictId: z.string().min(1),
              choice: z.enum(["local", "remote"]),
            })
          )
          .optional(),
      })
    )
    .min(1)
    .max(50),
});
const withdrawInput = z.object({ ...objectShape, ...baseRefShape, reason: reasonField });
const pullInput = z.object({
  reason: reasonField,
  objects: z
    .array(
      z.object({
        kind: kindSchema,
        slug: z.string().min(1).max(200),
        resolutions: z
          .array(
            z.object({
              conflictId: z.string().min(1),
              choice: z.enum(["local", "remote"]),
            })
          )
          .optional(),
      })
    )
    .max(50)
    .optional(),
});
const rollbackInput = z.object({ reason: reasonField });
const diffInput = z.object({}).strict();
const mirrorRetryInput = z
  .object({
    batchId: z.string().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(20).optional(),
    reason: reasonField,
  })
  .strict();

const ERROR_CODES: Record<PlaybookActionError["code"], ToolErrorCode> = {
  validation: "VALIDATION",
  "not-found": "NOT_FOUND",
  "base-conflict": "CONFLICT",
  upstream: "UPSTREAM_FAILED",
  unconfigured: "UPSTREAM_FAILED",
  unavailable: "UPSTREAM_FAILED",
};

function playbookFailure<T>(error: unknown): ToolResult<T> {
  if (error instanceof ContentRevisionError)
    return toolError(contentRevisionToolCode(error.code), error.message);
  const failure = toPlaybookActionError(error);
  return toolError(ERROR_CODES[failure.code], failure.message, {
    ...(failure.path ? { path: failure.path } : {}),
    ...(failure.blockers ? { blockers: failure.blockers } : {}),
    ...(failure.conflicts ? { conflicts: failure.conflicts } : {}),
  });
}

function actionFailure<T>(error: PlaybookActionError): ToolResult<T> {
  return toolError(ERROR_CODES[error.code], error.message, {
    ...(error.path ? { path: error.path } : {}),
    ...(error.blockers ? { blockers: error.blockers } : {}),
    ...(error.conflicts ? { conflicts: error.conflicts } : {}),
  });
}

function actorFor(ctx: ToolExecutionContext) {
  return {
    id: ctx.principal.userId ?? ctx.principal.email ?? "tool",
    source: (ctx.surface === "mcp" ? "mcp" : "admin") as "mcp" | "admin",
  };
}

function publicCatalog() {
  return getPlaybookSnapshotStore().getCurrent()?.catalog ?? null;
}

function publicObjectList(kind?: PlaybookObjectKind) {
  const catalog = publicCatalog();
  if (!catalog) return [];
  const objects: Array<Record<string, unknown>> = [];
  if (!kind || kind === "project")
    for (const item of catalog.snapshot.projects)
      objects.push({
        key: `project:${item.slug}`,
        kind: "project",
        slug: item.slug,
        name: item.name,
        visibility: "public",
      });
  if (!kind || kind === "topic")
    for (const item of catalog.snapshot.topics)
      objects.push({
        key: `topic:${item.slug}`,
        kind: "topic",
        slug: item.slug,
        name: item.token,
        visibility: "public",
      });
  return objects;
}

function publicObjectDetail(kind: PlaybookObjectKind, slug: string) {
  const catalog = publicCatalog();
  if (!catalog) return null;
  if (kind === "project")
    return catalog.project_details.find((detail) => detail.item.slug === slug) ?? null;
  if (kind === "topic")
    return catalog.topic_details.find((detail) => detail.item.slug === slug) ?? null;
  // Policies stay private in the public projection.
  return null;
}

export function createPlaybookTools(
  service: PlaybookActionService = getPlaybookActionService()
): AnyToolDescriptor[] {
  return [
    defineTool<z.infer<typeof listInput>, { objects: unknown[] }>({
      name: "playbook.list",
      title: "List Playbook objects",
      description:
        "List Playbook topics, projects, and policies with draft state. Callers without content.read_private only see the published public catalog.",
      input: listInput,
      capabilities: ["content.read_public"],
      approval: "none",
      readOnly: true,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          if (!principalCanReadPrivate(ctx.principal))
            return ok({ objects: publicObjectList(input.kind) });
          return ok({ objects: await service.list(input.kind ? { kind: input.kind } : {}) });
        } catch (error) {
          return playbookFailure(error);
        }
      },
    }),

    defineTool<z.infer<typeof getInput>, unknown>({
      name: "playbook.get",
      title: "Get Playbook object",
      description:
        "Read one Playbook object, its source files, draft files, and resources. Callers without content.read_private only receive the published public projection.",
      input: getInput,
      capabilities: ["content.read_public"],
      approval: "none",
      readOnly: true,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        if (!principalCanReadPrivate(ctx.principal)) {
          const detail = publicObjectDetail(input.kind, input.slug);
          return detail ? ok(detail) : toolError("NOT_FOUND", "Playbook object not found");
        }
        const result = await service.get({ kind: input.kind, slug: input.slug });
        return result.ok ? ok(result.value) : actionFailure(result.error);
      },
    }),

    defineTool<z.infer<typeof createInput>, unknown>({
      name: "playbook.create_draft",
      title: "Create Playbook draft",
      description:
        "Create a Playbook object draft. Nothing is published until a later batch publish.",
      input: createInput,
      capabilities: ["content.write"],
      approval: "none",
      readOnly: false,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          const { reason, ...rest } = input;
          const result = await service.create(
            { actor: actorFor(ctx), ...rest },
            undefined,
            revisionActor(ctx, "playbook.create_draft", reason)
          );
          return result.ok ? ok(result.value) : actionFailure(result.error);
        } catch (error) {
          return playbookFailure(error);
        }
      },
    }),

    defineTool<z.infer<typeof updateInput>, unknown>({
      name: "playbook.update_draft",
      title: "Update Playbook draft",
      description:
        "Update a Playbook object draft, optionally asserting the base hash or commit. A stale assertion returns a recoverable conflict.",
      input: updateInput,
      capabilities: ["content.write"],
      approval: "required",
      readOnly: false,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          const { reason, ...rest } = input;
          const result = await service.update(
            { actor: actorFor(ctx), ...rest },
            undefined,
            revisionActor(ctx, "playbook.update_draft", reason)
          );
          return result.ok ? ok(result.value) : actionFailure(result.error);
        } catch (error) {
          return playbookFailure(error);
        }
      },
    }),

    defineTool<z.infer<typeof publishInput>, unknown>({
      name: "playbook.publish_batch",
      title: "Publish Playbook batch",
      description:
        "Publish one batch of Playbook drafts with the existing snapshot, conflict, and audit semantics.",
      input: publishInput,
      capabilities: ["content.publish"],
      approval: "required",
      readOnly: false,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          return ok(
            await service.publish(
              { actor: actorFor(ctx), objects: input.objects },
              undefined,
              revisionActor(ctx, "playbook.publish_batch", input.reason)
            )
          );
        } catch (error) {
          return playbookFailure(error);
        }
      },
    }),

    defineTool<z.infer<typeof withdrawInput>, unknown>({
      name: "playbook.withdraw",
      title: "Withdraw Playbook draft",
      description:
        "Discard an unpublished Playbook draft while keeping the published object and audit history.",
      input: withdrawInput,
      capabilities: ["content.publish"],
      approval: "required",
      readOnly: false,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          const { reason, ...rest } = input;
          const result = await service.withdraw(
            { actor: actorFor(ctx), ...rest },
            revisionActor(ctx, "playbook.withdraw", reason)
          );
          return result.ok ? ok(result.value) : actionFailure(result.error);
        } catch (error) {
          return playbookFailure(error);
        }
      },
    }),

    defineTool<z.infer<typeof pullInput>, unknown>({
      name: "playbook.pull",
      title: "Pull Playbook content",
      description:
        "Merge the configured source library into the content library with baseline-backed object merges.",
      input: pullInput,
      capabilities: ["content.publish"],
      approval: "required",
      readOnly: false,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          return ok(
            await service.pull(
              { actor: actorFor(ctx), objects: input.objects },
              { signal: ctx.signal },
              revisionActor(ctx, "playbook.pull", input.reason)
            )
          );
        } catch (error) {
          return playbookFailure(error);
        }
      },
    }),

    defineTool<z.infer<typeof diffInput>, unknown>({
      name: "playbook.diff",
      title: "Diff Playbook content",
      description:
        "Compare the content library with the configured source library and baseline without writing.",
      input: diffInput,
      capabilities: ["content.read_private"],
      approval: "none",
      readOnly: true,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx) {
        try {
          return ok(await service.diff({ signal: ctx.signal }));
        } catch (error) {
          return playbookFailure(error);
        }
      },
    }),

    defineTool<z.infer<typeof mirrorRetryInput>, unknown>({
      name: "playbook.mirror_retry",
      title: "Retry Playbook mirror",
      description:
        "Retry pending or failed Playbook repository mirror batches without changing published revisions.",
      input: mirrorRetryInput,
      capabilities: ["content.publish"],
      approval: "required",
      readOnly: false,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          const revision = revisionActor(ctx, "playbook.mirror_retry", input.reason);
          return ok(
            await service.retryMirrors({
              batchId: input.batchId,
              limit: input.limit,
              actor: actorFor(ctx),
              reason: revision.reason,
            })
          );
        } catch (error) {
          return playbookFailure(error);
        }
      },
    }),

    defineTool<z.infer<typeof rollbackInput>, unknown>({
      name: "playbook.rollback",
      title: "Roll back Playbook generation",
      description: "Republish the previous projection generation as a new revision.",
      input: rollbackInput,
      capabilities: ["content.publish"],
      approval: "required",
      readOnly: false,
      surfaces: ["mcp", "assistant", "command"],
      async execute(ctx, input) {
        try {
          return ok(
            await service.rollback(
              { actor: actorFor(ctx) },
              undefined,
              revisionActor(ctx, "playbook.rollback", input.reason)
            )
          );
        } catch (error) {
          return playbookFailure(error);
        }
      },
    }),
  ];
}

export const playbookTools: AnyToolDescriptor[] = createPlaybookTools();
