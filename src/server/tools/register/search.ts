import { z } from "zod";
import { ContentSearchError } from "@/lib/search/native-query";
import { searchModeSchema } from "@/lib/search/settings";
import { executeSearchQuery, searchQueryMetering } from "@/server/services/search-query";
import { defineTool } from "../registry";
import { ok, toolError } from "../result";
import type { AnyToolDescriptor, ToolResult } from "../types";

const queryInput = z
  .object({
    q: z.string().max(8192),
    mode: searchModeSchema.default("keyword"),
    topK: z.number().int().min(1).max(50).default(20),
    source: z.enum(["all", "blog", "playbook"]).default("all"),
    type: z
      .enum(["all", "post", "memo", "clipping", "topic", "experience", "policy"])
      .default("all"),
    // The tool forces the public projection unless the principal is a frontend administrator.
    visibility: z.enum(["all", "public"]).optional(),
  })
  .strict();

function failure<T>(error: unknown): ToolResult<T> {
  if (error instanceof ContentSearchError) {
    return toolError(
      error.code === "BAD_REQUEST"
        ? "VALIDATION"
        : error.code === "CONFLICT"
          ? "CONFLICT"
          : "UPSTREAM_FAILED",
      error.message
    );
  }
  return toolError("INTERNAL", "Search failed");
}

export const searchTools: AnyToolDescriptor[] = [
  defineTool<z.infer<typeof queryInput>, unknown>({
    name: "search.query",
    title: "Search content",
    description:
      "Search authorized posts, memos, and Playbook content in keyword, rag, or rewrite mode. Reuses the public search pipeline and reports degradation honestly. Readers and tokens without administrator scope only see public content.",
    input: queryInput,
    capabilities: ["content.read"],
    approval: "none",
    readOnly: true,
    surfaces: ["mcp", "assistant", "command"],
    async execute(ctx, input) {
      const isAdmin = ctx.principal.kind === "admin";
      try {
        return ok(
          await executeSearchQuery(input, {
            isAdmin,
            signal: ctx.signal,
            metering: ctx.metering ?? searchQueryMetering(isAdmin),
          })
        );
      } catch (error) {
        return failure(error);
      }
    },
  }),
];
