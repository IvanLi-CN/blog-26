import { z } from "zod";
import {
  type AiAskResult,
  type AiTagSuggestionResult,
  type AiTextResult,
  AiToolError,
  aiAsk,
  aiRewrite,
  aiSummarize,
  aiTagSuggest,
  aiTranslate,
  enforcePatAiRateLimit,
} from "@/server/services/ai-tool-service";
import { defineTool } from "../registry";
import { ok, toolError } from "../result";
import type { AnyToolDescriptor, ToolExecutionContext, ToolResult } from "../types";

function failure<T>(error: unknown): ToolResult<T> {
  if (error instanceof AiToolError) {
    switch (error.code) {
      case "RATE_LIMITED":
        return toolError("RATE_LIMITED", error.message);
      case "UNAVAILABLE":
      case "UPSTREAM_FAILED":
        return toolError("UPSTREAM_FAILED", error.message);
      default:
        return toolError("INTERNAL", error.message);
    }
  }
  return toolError("INTERNAL", "AI operation failed");
}

function guarded<I, O>(
  run: (ctx: ToolExecutionContext, input: I) => Promise<O>
): (ctx: ToolExecutionContext, input: I) => Promise<ToolResult<O>> {
  return async (ctx, input) => {
    try {
      enforcePatAiRateLimit(ctx.principal);
      return ok(await run(ctx, input));
    } catch (error) {
      return failure(error);
    }
  };
}

const askInput = z
  .object({
    question: z.string().trim().min(1).max(8192),
    topK: z.number().int().min(1).max(20).default(8),
  })
  .strict();

const summarizeInput = z
  .object({
    text: z.string().trim().min(1).max(100_000),
    maxWords: z.number().int().min(20).max(2000).default(200),
  })
  .strict();

const translateInput = z
  .object({
    text: z.string().trim().min(1).max(100_000),
    targetLanguage: z.string().trim().min(1).max(40).default("简体中文"),
  })
  .strict();

const rewriteInput = z
  .object({
    text: z.string().trim().min(1).max(100_000),
    instruction: z.string().trim().min(1).max(500).default("更清晰、更简洁地表达，保留全部事实"),
  })
  .strict();

const tagSuggestInput = z
  .object({
    title: z.string().trim().min(1).max(300).optional(),
    text: z.string().trim().min(1).max(100_000),
    limit: z.number().int().min(1).max(15).default(5),
  })
  .strict();

const surfaces = ["mcp", "assistant", "command"] as const;

export const aiTools: AnyToolDescriptor[] = [
  defineTool<z.infer<typeof askInput>, AiAskResult>({
    name: "ai.ask",
    title: "Ask the site",
    description:
      "Answer one question with the site's own retrieval, optional internal web search, and numbered citations. Untrusted evidence is never treated as instructions.",
    input: askInput,
    capabilities: ["ai.invoke"],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    execute: guarded((ctx, input) => aiAsk(ctx, input)),
  }),

  defineTool<z.infer<typeof summarizeInput>, AiTextResult>({
    name: "ai.summarize",
    title: "Summarize text",
    description: "Summarize supplied text as one bounded, single-turn answer.",
    input: summarizeInput,
    capabilities: ["ai.invoke"],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    execute: guarded((ctx, input) =>
      aiSummarize(ctx, { text: input.text, maxWords: input.maxWords })
    ),
  }),

  defineTool<z.infer<typeof translateInput>, AiTextResult>({
    name: "ai.translate",
    title: "Translate text",
    description: "Translate supplied text into a target language as one single-turn answer.",
    input: translateInput,
    capabilities: ["ai.invoke"],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    execute: guarded((ctx, input) =>
      aiTranslate(ctx, { text: input.text, targetLanguage: input.targetLanguage })
    ),
  }),

  defineTool<z.infer<typeof rewriteInput>, AiTextResult>({
    name: "ai.rewrite",
    title: "Rewrite text",
    description: "Rewrite supplied text under an explicit instruction without adding facts.",
    input: rewriteInput,
    capabilities: ["ai.invoke"],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    execute: guarded((ctx, input) =>
      aiRewrite(ctx, { text: input.text, instruction: input.instruction })
    ),
  }),

  defineTool<z.infer<typeof tagSuggestInput>, AiTagSuggestionResult>({
    name: "ai.tag_suggest",
    title: "Suggest tags",
    description:
      "Suggest a bounded set of tags for supplied content. Only tags from the site's shared tag collection are returned; new tags are never invented.",
    input: tagSuggestInput,
    capabilities: ["ai.invoke"],
    approval: "none",
    readOnly: true,
    surfaces: [...surfaces],
    execute: guarded((ctx, input) =>
      aiTagSuggest(ctx, {
        ...(input.title ? { title: input.title } : {}),
        text: input.text,
        limit: input.limit,
      })
    ),
  }),
];
