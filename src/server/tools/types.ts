import type { z } from "zod";
import type { AiUsageContext } from "@/lib/ai-usage";

/** Where a tool call originates. Surface shapes approval binding and audit records. */
export type ToolSurface = "mcp" | "assistant" | "command";

/** Capability granted to a principal or required by a tool. */
export type ToolCapability =
  | "content.read_public"
  | "content.read_private"
  | "content.write"
  | "content.publish"
  | "content.history"
  | "comment.create"
  | "comment.moderate"
  | "config.read"
  | "config.write"
  | "media.upload"
  | "ai.invoke";

/** Stable error codes shared by every surface. */
export type ToolErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION"
  | "CONFLICT"
  | "APPROVAL_REQUIRED"
  | "APPROVAL_EXPIRED"
  | "APPROVAL_USED"
  | "RATE_LIMITED"
  | "UPSTREAM_FAILED"
  | "PARTIAL"
  | "INTERNAL";

/**
 * Identity behind one tool call. `admin` and `reader` describe the frontend
 * identity; `pat` is a personal access token used by MCP clients.
 */
export type ToolPrincipal = {
  kind: "admin" | "reader" | "pat";
  userId?: string;
  email?: string;
  scopes: ToolCapability[];
  /** Frontend identity used for personal AI quota attribution, not for authorization. */
  frontendUserId?: string;
};

export type ToolExecutionContext = {
  principal: ToolPrincipal;
  surface: ToolSurface;
  requestId: string;
  approvalId?: string;
  signal?: AbortSignal;
  /** Surface-owned metering attribution for tools that call models or retrieval. */
  metering?: AiUsageContext;
};

export type ToolApprovalChallenge = {
  id: string;
  expiresAt: string;
  summary: string;
  preview: unknown;
};

export type ToolResult<T> =
  | { status: "ok"; data: T }
  | { status: "approval_required"; approval: ToolApprovalChallenge }
  | { status: "error"; error: { code: ToolErrorCode; message: string; details?: unknown } };

/**
 * The single definition of one site capability. Adapters convert the zod input
 * shape and result envelope instead of reimplementing domain behaviour.
 */
export type ToolDescriptor<I = unknown, O = unknown> = {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject<z.ZodRawShape>;
  capabilities: ToolCapability[];
  approval: "none" | "required";
  readOnly: boolean;
  surfaces: ToolSurface[];
  /** Safe approval preview; defaults to the validated input when omitted. */
  preview?: (input: unknown) => unknown;
  execute(ctx: ToolExecutionContext, input: I): Promise<ToolResult<O>>;
};

/** Registry-internal alias: descriptors are erased to a common runtime shape. */
export type AnyToolDescriptor = ToolDescriptor<unknown, unknown>;
