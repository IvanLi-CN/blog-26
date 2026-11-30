import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  getPlaybookActionService,
  type PlaybookActionError,
  type PlaybookActionResult,
  type PlaybookActionService,
  type PlaybookActor,
  toPlaybookActionError,
} from "@/server/services/playbook-actions";
import { getMcpAuthContext, requireAdmin } from "./mcp-auth-context";

const kindSchema = z.enum(["topic", "project", "policy"]);
const baseRefShape = {
  baseHash: z.string().nullable().optional(),
  baseCommit: z.string().nullable().optional(),
};
const resourceInputShape = {
  kind: kindSchema,
  slug: z.string().min(1),
};

export interface PlaybookToolOptions {
  service?: PlaybookActionService;
}

function actorFromAuthContext(): PlaybookActor {
  const context = getMcpAuthContext();
  return { id: context.userId ?? context.userEmail ?? "mcp", source: "mcp" };
}

function textResult(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

function errorResult(error: PlaybookActionError) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error }, null, 2) }],
  };
}

function resultResponse<T>(result: PlaybookActionResult<T>) {
  return result.ok ? textResult(result.value) : errorResult(result.error);
}

function thrownResponse(error: unknown) {
  return errorResult(toPlaybookActionError(error));
}

/**
 * Registers the administrator Playbook authoring tools.
 *
 * Every tool is admin-only and delegates semantic validation to the same
 * action service used by the administrator HTTP API.
 */
export function registerPlaybookTools(server: McpServer, options: PlaybookToolOptions = {}): void {
  const service = options.service ?? getPlaybookActionService();

  server.tool(
    "playbook_list",
    "List Style Playbook topics, projects, and policies with draft state",
    {
      kind: kindSchema.optional(),
    },
    async (args) => {
      requireAdmin();
      try {
        return textResult({ objects: await service.list({ kind: args.kind }) });
      } catch (error) {
        return thrownResponse(error);
      }
    }
  );

  server.tool(
    "playbook_get",
    "Read one Playbook object, its source files, draft files, and resources",
    resourceInputShape,
    async (args) => {
      requireAdmin();
      return resultResponse(await service.get({ kind: args.kind, slug: args.slug }));
    }
  );

  server.tool(
    "playbook_create",
    "Create a Playbook object draft",
    {
      kind: kindSchema,
      slug: z.string().min(1),
      frontmatter: z.record(z.string(), z.unknown()).optional(),
      body: z.string(),
      record: z.record(z.string(), z.unknown()).optional(),
      resources: z
        .array(
          z.object({
            path: z.string().min(1),
            text: z.string().optional(),
            base64: z.string().optional(),
          })
        )
        .optional(),
    },
    async (args) => {
      requireAdmin();
      return resultResponse(
        await service.create({
          actor: actorFromAuthContext(),
          kind: args.kind,
          slug: args.slug,
          frontmatter: args.frontmatter,
          body: args.body,
          record: args.record,
          resources: args.resources,
        })
      );
    }
  );

  server.tool(
    "playbook_update",
    "Update a Playbook object draft, optionally asserting the base hash or commit",
    {
      ...resourceInputShape,
      ...baseRefShape,
      frontmatter: z.record(z.string(), z.unknown()).optional(),
      body: z.string().optional(),
      record: z.record(z.string(), z.unknown()).optional(),
    },
    async (args) => {
      requireAdmin();
      return resultResponse(
        await service.update({
          actor: actorFromAuthContext(),
          kind: args.kind,
          slug: args.slug,
          baseHash: args.baseHash,
          baseCommit: args.baseCommit,
          frontmatter: args.frontmatter,
          body: args.body,
          record: args.record,
        })
      );
    }
  );

  server.tool(
    "playbook_delete",
    "Mark a Playbook object for deletion",
    { ...resourceInputShape, ...baseRefShape },
    async (args) => {
      requireAdmin();
      return resultResponse(
        await service.delete({
          actor: actorFromAuthContext(),
          kind: args.kind,
          slug: args.slug,
          baseHash: args.baseHash,
          baseCommit: args.baseCommit,
        })
      );
    }
  );

  server.tool(
    "playbook_move",
    "Move a Playbook object to a new slug",
    { ...resourceInputShape, ...baseRefShape, toSlug: z.string().min(1) },
    async (args) => {
      requireAdmin();
      return resultResponse(
        await service.move({
          actor: actorFromAuthContext(),
          kind: args.kind,
          slug: args.slug,
          toSlug: args.toSlug,
          baseHash: args.baseHash,
          baseCommit: args.baseCommit,
        })
      );
    }
  );

  server.tool(
    "playbook_list_resources",
    "List the public resource files of a Playbook object",
    resourceInputShape,
    async (args) => {
      requireAdmin();
      return resultResponse(
        await service.listResources({
          actor: actorFromAuthContext(),
          kind: args.kind,
          slug: args.slug,
        })
      );
    }
  );

  server.tool(
    "playbook_read_resource",
    "Read one Playbook resource file",
    { ...resourceInputShape, path: z.string().min(1) },
    async (args) => {
      requireAdmin();
      return resultResponse(
        await service.readResource({
          actor: actorFromAuthContext(),
          kind: args.kind,
          slug: args.slug,
          path: args.path,
        })
      );
    }
  );

  server.tool(
    "playbook_write_resource",
    "Write a Playbook resource file into the object draft",
    {
      ...resourceInputShape,
      ...baseRefShape,
      path: z.string().min(1),
      text: z.string().optional(),
      base64: z.string().optional(),
    },
    async (args) => {
      requireAdmin();
      return resultResponse(
        await service.writeResource({
          actor: actorFromAuthContext(),
          kind: args.kind,
          slug: args.slug,
          baseHash: args.baseHash,
          baseCommit: args.baseCommit,
          path: args.path,
          text: args.text,
          base64: args.base64,
        })
      );
    }
  );

  server.tool(
    "playbook_delete_resource",
    "Delete a Playbook resource file from the object draft",
    { ...resourceInputShape, ...baseRefShape, path: z.string().min(1) },
    async (args) => {
      requireAdmin();
      return resultResponse(
        await service.deleteResource({
          actor: actorFromAuthContext(),
          kind: args.kind,
          slug: args.slug,
          baseHash: args.baseHash,
          baseCommit: args.baseCommit,
          path: args.path,
        })
      );
    }
  );

  server.tool(
    "playbook_publish",
    "Publish one batch of Playbook object drafts; a single object is a one-element batch",
    {
      objects: z
        .array(
          z.object({
            kind: kindSchema,
            slug: z.string().min(1),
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
    },
    async (args) => {
      requireAdmin();
      try {
        return textResult(
          await service.publish({ actor: actorFromAuthContext(), objects: args.objects })
        );
      } catch (error) {
        return thrownResponse(error);
      }
    }
  );

  server.tool(
    "playbook_status",
    "Read Playbook drafts, publish batches, and audit history",
    {
      batchId: z.string().optional(),
      kind: kindSchema.optional(),
      slug: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    async (args) => {
      requireAdmin();
      try {
        return textResult(await service.status(args));
      } catch (error) {
        return thrownResponse(error);
      }
    }
  );
}
