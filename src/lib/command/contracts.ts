/**
 * Client-side view of the internal tool contract. These types mirror
 * docs/specs/internal-tool-layer/SPEC.md and intentionally do not import the
 * server catalog so the browser bundle never pulls server-only modules.
 */

export const TOOL_SURFACES = ["mcp", "assistant", "command"] as const;
export type ToolSurface = (typeof TOOL_SURFACES)[number];

export type ToolDescriptor = {
  name: string;
  description?: string;
  /** Surfaces that may invoke the tool. Missing means the catalog default. */
  surfaces?: readonly string[];
  readOnly?: boolean;
  requiresApproval?: boolean;
};

export type ToolApproval = {
  id: string;
  expiresAt: string | number;
  summary: string;
  preview?: unknown;
};

export type ToolError = {
  code: string;
  message: string;
  details?: unknown;
};

export type ToolResult<T = unknown> =
  | { status: "ok"; data: T }
  | { status: "approval_required"; approval: ToolApproval }
  | { status: "error"; error: ToolError };

export type ExecuteToolInput = {
  name: string;
  input: unknown;
  approvalId?: string;
  clientRequestId?: string;
};

export type ExecuteToolOptions = {
  approvalId?: string;
  clientRequestId?: string;
  signal?: AbortSignal;
};

export class CommandClientError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(message: string, options: { code?: string; status?: number } = {}) {
    super(message);
    this.name = "CommandClientError";
    this.code = options.code;
    this.status = options.status;
  }
}
