import { z } from "zod";
import {
  type ContentRevisionContext,
  type ContentRevisionError,
  normalizeContentRevisionReason,
} from "@/server/services/content-revision-service";
import type { ToolErrorCode, ToolExecutionContext } from "./types";

/**
 * Revision attribution for one tool call. MCP callers must supply a reason;
 * every other surface stores null when it is omitted.
 */
export function revisionActor(
  ctx: ToolExecutionContext,
  tool: string,
  reason: string | undefined
): ContentRevisionContext {
  return {
    actorKind:
      ctx.surface === "mcp" ? "mcp" : ctx.surface === "assistant" ? "assistant" : "command",
    actorId: ctx.principal.userId ?? ctx.principal.email ?? null,
    surface: ctx.surface,
    tool,
    requestId: ctx.requestId,
    approvalId: ctx.approvalId ?? null,
    reason: normalizeContentRevisionReason(ctx.surface, reason),
  };
}

export const reasonField = z
  .string()
  .max(500)
  .optional()
  .describe("Why this change is made. Required for MCP callers; optional elsewhere.");

/** Revision errors use the tool catalog codes; integrity failures are internal. */
export function contentRevisionToolCode(code: ContentRevisionError["code"]): ToolErrorCode {
  return code === "INTEGRITY" ? "INTERNAL" : code;
}
