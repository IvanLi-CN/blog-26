/**
 * Client-side view of the internal tool contract. These types mirror
 * docs/specs/internal-tool-layer/SPEC.md and the `tools` tRPC router without
 * importing server-only modules, so the browser bundle never pulls the catalog.
 */

/** One authorized `tools.list` descriptor for the `command` surface. */
export type CommandToolDescriptor = {
  name: string;
  title: string;
  description: string;
  inputJsonSchema: unknown;
  capabilities: readonly string[];
  approval: "none" | "required";
  readOnly: boolean;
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
