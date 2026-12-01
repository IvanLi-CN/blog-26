import { z } from "zod";
import { getAssistantQuotaPolicy, setAssistantQuotaPolicy } from "@/lib/ai-usage";
import { adminLlmSettingsUpdateSchema } from "@/lib/llm-settings";
import { searchPolicySchema } from "@/lib/search/settings";
import { siteFeatureUpdateSchema } from "@/lib/site-feature-settings";
import {
  getAdminLlmSettingsPayload,
  LlmSettingsConfigError,
  LlmSettingsInputError,
  updateAdminLlmSettings,
} from "@/server/services/llm-settings";
import { getAdminSearchSettings, saveSearchPolicy } from "@/server/services/search-policy";
import {
  getSiteFeatureSettings,
  SiteFeatureSettingsConflictError,
  updateSiteFeatureSettings,
} from "@/server/services/site-features";
import {
  readTagGroupsFromDB,
  validateTagGroupsConfig,
  writeTagGroupsToDB,
} from "@/server/services/tag-groups";
import { getTagSummaries } from "@/server/services/tag-service";
import { defineTool } from "../registry";
import { ok, toolError } from "../result";
import type { AnyToolDescriptor, ToolResult } from "../types";

const tagGroupSchema = z
  .object({
    key: z.string().trim().min(1).max(100),
    title: z.string().trim().min(1).max(200),
    tags: z.array(z.string().min(1).max(200)).max(1000),
  })
  .strict();
const tagGroupsInput = z.object({ groups: z.array(tagGroupSchema).max(200) }).strict();

const quotaUpdateInput = z
  .object({
    tokenHourlyLimit: z.number().int().min(0).optional(),
    tokenWeeklyLimit: z.number().int().min(0).optional(),
    questionHourlyLimit: z.number().int().min(0).optional(),
    questionWeeklyLimit: z.number().int().min(0).optional(),
    maxConversations: z.number().int().min(0).optional(),
    retentionMs: z.number().int().min(0).optional(),
    timezone: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

function validationIssues(error: z.ZodError) {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

function failure<T>(error: unknown): ToolResult<T> {
  if (error instanceof SiteFeatureSettingsConflictError) {
    return toolError("CONFLICT", error.message);
  }
  if (error instanceof z.ZodError) {
    return toolError("VALIDATION", "Invalid configuration", validationIssues(error));
  }
  if (error instanceof LlmSettingsInputError) {
    return toolError("VALIDATION", error.message);
  }
  if (error instanceof LlmSettingsConfigError) {
    return toolError("UPSTREAM_FAILED", error.message);
  }
  return toolError("INTERNAL", "Configuration operation failed");
}

const readCapabilities = ["config.read"] as const;
const writeCapabilities = ["config.write"] as const;
const surfaces = ["mcp", "assistant", "command"] as const;

/**
 * Secrets are Console-only. Tool surfaces reject raw API keys so an approval
 * record, audit row, or error detail can never hold one.
 */
const toolLlmSettingsInput = adminLlmSettingsUpdateSchema
  .extend({
    chat: adminLlmSettingsUpdateSchema.shape.chat
      .omit({ apiKeyInput: true, clearApiKey: true })
      .strict(),
    embedding: adminLlmSettingsUpdateSchema.shape.embedding
      .omit({ apiKeyInput: true, clearApiKey: true })
      .strict(),
    rerank: adminLlmSettingsUpdateSchema.shape.rerank
      .omit({ apiKeyInput: true, clearApiKey: true })
      .strict(),
  })
  .strict();

function redactApiKey(input: unknown): unknown {
  const parsed = adminLlmSettingsUpdateSchema.parse(input);
  const redactTier = <T extends { apiKeyInput?: string }>(tier: T) => ({
    ...tier,
    ...(tier.apiKeyInput ? { apiKeyInput: "<redacted>" } : {}),
  });
  return {
    ...parsed,
    chat: redactTier(parsed.chat),
    embedding: redactTier(parsed.embedding),
    rerank: redactTier(parsed.rerank),
  };
}

export const configTools: AnyToolDescriptor[] = [
  defineTool<Record<string, never>, unknown>({
    name: "config.site_features.get",
    title: "Read site feature settings",
    description: "Read administrator site feature defaults and resolved assistant switches.",
    input: z.object({}).strict(),
    capabilities: [...readCapabilities],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    async execute() {
      try {
        return ok(await getSiteFeatureSettings());
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<z.infer<typeof siteFeatureUpdateSchema>, unknown>({
    name: "config.site_features.update",
    title: "Update site feature settings",
    description:
      "Update assistant service and launcher switches against the current revision. Requires approval on interactive surfaces.",
    input: siteFeatureUpdateSchema,
    capabilities: [...writeCapabilities],
    approval: "required",
    readOnly: false,
    surfaces: [...surfaces],
    async execute(_ctx, input) {
      try {
        return ok(await updateSiteFeatureSettings(input));
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<Record<string, never>, unknown>({
    name: "config.search.get",
    title: "Read search settings",
    description: "Read search policy, validation quality, and provider availability.",
    input: z.object({}).strict(),
    capabilities: [...readCapabilities],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    async execute() {
      try {
        return ok(await getAdminSearchSettings());
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<z.infer<typeof searchPolicySchema>, unknown>({
    name: "config.search.update",
    title: "Update search settings",
    description:
      "Replace the rag and rewrite search policy. Changing a mode invalidates its recorded quality result.",
    input: searchPolicySchema,
    capabilities: [...writeCapabilities],
    approval: "required",
    readOnly: false,
    surfaces: [...surfaces],
    async execute(_ctx, input) {
      try {
        return ok(await saveSearchPolicy(input));
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<Record<string, never>, unknown>({
    name: "config.assistant_quota.get",
    title: "Read assistant quota",
    description: "Read the global assistant quota policy. There are no per-user limits.",
    input: z.object({}).strict(),
    capabilities: [...readCapabilities],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    async execute() {
      try {
        return ok(await getAssistantQuotaPolicy());
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<z.infer<typeof quotaUpdateInput>, unknown>({
    name: "config.assistant_quota.update",
    title: "Update assistant quota",
    description:
      "Update the single global assistant quota policy. Per-user limits are not supported.",
    input: quotaUpdateInput,
    capabilities: [...writeCapabilities],
    approval: "required",
    readOnly: false,
    surfaces: [...surfaces],
    async execute(_ctx, input) {
      try {
        if (Object.keys(input).length === 0) {
          return toolError("VALIDATION", "At least one quota field is required");
        }
        if (input.timezone) {
          try {
            new Intl.DateTimeFormat("en-US", { timeZone: input.timezone }).format();
          } catch {
            return toolError("VALIDATION", "timezone must be a valid IANA timezone");
          }
        }
        const current = await getAssistantQuotaPolicy();
        return ok(
          await setAssistantQuotaPolicy({
            tokenHourlyLimit: input.tokenHourlyLimit ?? current.tokenHourlyLimit,
            tokenWeeklyLimit: input.tokenWeeklyLimit ?? current.tokenWeeklyLimit,
            questionHourlyLimit: input.questionHourlyLimit ?? current.questionHourlyLimit,
            questionWeeklyLimit: input.questionWeeklyLimit ?? current.questionWeeklyLimit,
            maxConversations: input.maxConversations ?? current.maxConversations,
            retentionMs: input.retentionMs ?? current.retentionMs,
            timezone: input.timezone ?? current.timezone,
          })
        );
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<Record<string, never>, unknown>({
    name: "config.llm.get",
    title: "Read LLM settings",
    description:
      "Read LLM tier settings, resolved sources, and masked secret state. Secret values are never returned.",
    input: z.object({}).strict(),
    capabilities: [...readCapabilities],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    async execute() {
      try {
        return ok(await getAdminLlmSettingsPayload());
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<z.infer<typeof toolLlmSettingsInput>, unknown>({
    name: "config.llm.update",
    title: "Update LLM settings",
    description:
      "Update chat, embedding, and rerank settings. API keys, including key deletion, are managed in the Console; this tool rejects secret inputs.",
    input: toolLlmSettingsInput,
    capabilities: [...writeCapabilities],
    approval: "required",
    readOnly: false,
    surfaces: [...surfaces],
    preview: redactApiKey,
    async execute(_ctx, input) {
      try {
        return ok(await updateAdminLlmSettings(input));
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<Record<string, never>, unknown>({
    name: "config.tag_groups.get",
    title: "Read tag groups",
    description: "Read the configured tag groups and their tag identities.",
    input: z.object({}).strict(),
    capabilities: [...readCapabilities],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    async execute() {
      try {
        return ok(await readTagGroupsFromDB());
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<z.infer<typeof tagGroupsInput>, unknown>({
    name: "config.tag_groups.update",
    title: "Update tag groups",
    description:
      "Replace tag groups after validating keys, titles, duplicates, and known tag identities.",
    input: tagGroupsInput,
    capabilities: [...writeCapabilities],
    approval: "required",
    readOnly: false,
    surfaces: [...surfaces],
    async execute(_ctx, input) {
      try {
        const summaries = await getTagSummaries({
          includeDrafts: true,
          includeUnpublished: true,
        });
        const knownTags = summaries.map((item) => item.name);
        const validation = validateTagGroupsConfig(input, { knownTags });
        if (!validation.valid) {
          return toolError("VALIDATION", "Invalid tag groups", validation.errors);
        }
        await writeTagGroupsToDB(input.groups, knownTags);
        return ok(await readTagGroupsFromDB());
      } catch (error) {
        return failure(error);
      }
    },
  }),
];
