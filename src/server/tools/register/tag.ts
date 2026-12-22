import { z } from "zod";
import {
  readTagGroupsFromDB,
  validateTagGroupsConfig,
  writeTagGroupsToDB,
} from "@/server/services/tag-groups";
import {
  renameTagIdentity,
  TagRenameError,
  type TagRenameSummary,
} from "@/server/services/tag-rename-service";
import { getTagSummaries } from "@/server/services/tag-service";
import type { TagGroup } from "@/types/tag-groups";
import type { TagSummary } from "@/types/tags";
import { principalCanReadPrivate } from "../capabilities";
import { defineTool } from "../registry";
import { ok, toolError } from "../result";
import type { AnyToolDescriptor } from "../types";

const surfaces = ["mcp", "assistant", "command"] as const;
const readCapabilities = ["content.read_public"] as const;
const writeCapabilities = ["config.write"] as const;

const setGroupInput = z
  .object({
    tag: z.string().min(1).max(200),
    groupKey: z.string().min(1).max(80),
    groupTitle: z.string().min(1).max(120).optional(),
  })
  .strict();

const renameInput = z
  .object({
    from: z.string().min(1).max(200),
    to: z.string().min(1).max(200),
  })
  .strict();

export const tagTools: AnyToolDescriptor[] = [
  defineTool<Record<string, never>, { tags: TagSummary[]; groups?: TagGroup[] }>({
    name: "tag.list",
    title: "List tags",
    description:
      "List tag identities with post, memo, and project counts using the public aggregation. Frontend administrators and tokens with content.read_private also receive the configured groups and tags used by drafts.",
    input: z.object({}).strict(),
    capabilities: [...readCapabilities],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    async execute(ctx) {
      try {
        const allVisibility = principalCanReadPrivate(ctx.principal);
        const tags = await getTagSummaries({
          includeDrafts: allVisibility,
          includeUnpublished: allVisibility,
        });
        return ok(
          allVisibility ? { tags, groups: (await readTagGroupsFromDB()).groups } : { tags }
        );
      } catch (error) {
        return toolError("INTERNAL", error instanceof Error ? error.message : "Tag list failed");
      }
    },
  }),

  defineTool<z.infer<typeof setGroupInput>, { groups: TagGroup[] }>({
    name: "tag.set_group",
    title: "Set tag group",
    description:
      "Move one existing tag into a group without changing the tag identity or its content references. Unknown tags are rejected; a new group requires a title. Requires administrator confirmation.",
    input: setGroupInput,
    capabilities: [...writeCapabilities],
    approval: "required",
    readOnly: false,
    surfaces: [...surfaces],
    async execute(_ctx, input) {
      try {
        const knownTags = (
          await getTagSummaries({ includeDrafts: true, includeUnpublished: true })
        ).map((item) => item.name);
        if (!knownTags.includes(input.tag)) {
          return toolError("NOT_FOUND", "Unknown tag");
        }

        const config = await readTagGroupsFromDB();
        const existingGroup = config.groups.find((group) => group.key === input.groupKey);
        if (!existingGroup && !input.groupTitle) {
          return toolError("VALIDATION", "A new group requires a title");
        }

        const nextGroups: TagGroup[] = config.groups.map((group) => ({
          ...group,
          tags: group.tags.filter((tag) => tag !== input.tag),
        }));
        const targetGroup = nextGroups.find((group) => group.key === input.groupKey);
        if (targetGroup) {
          targetGroup.tags = [...targetGroup.tags, input.tag];
        } else {
          nextGroups.push({
            key: input.groupKey,
            title: input.groupTitle as string,
            tags: [input.tag],
          });
        }

        const validation = validateTagGroupsConfig({ groups: nextGroups }, { knownTags });
        if (!validation.valid) {
          return toolError("VALIDATION", "Invalid tag group", validation.errors);
        }
        await writeTagGroupsToDB(nextGroups, knownTags);
        return ok(await readTagGroupsFromDB());
      } catch (error) {
        return toolError("INTERNAL", error instanceof Error ? error.message : "Tag group failed");
      }
    },
  }),

  defineTool<z.infer<typeof renameInput>, TagRenameSummary>({
    name: "tag.rename",
    title: "Rename tag",
    description:
      "Rename a tag and all of its descendants across posts, projects, and memos, moving its icon, description, group, and counts to the new identity. Returns affected Playbook objects and generated drafts without publishing them. Rejects an existing target, tags owned by the build-time project catalog (which must be updated in code), and targets the inline grammar cannot re-parse while a memo body writes the old name. Requires administrator confirmation.",
    input: renameInput,
    capabilities: [...writeCapabilities],
    approval: "required",
    readOnly: false,
    surfaces: [...surfaces],
    async execute(_ctx, input) {
      try {
        return ok(await renameTagIdentity(input));
      } catch (error) {
        if (error instanceof TagRenameError) {
          return toolError(error.code, error.message, error.details);
        }
        return toolError("INTERNAL", error instanceof Error ? error.message : "Tag rename failed");
      }
    },
  }),
];
