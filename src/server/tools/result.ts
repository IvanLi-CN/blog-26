import type { ToolApprovalChallenge, ToolErrorCode, ToolResult } from "./types";

export function ok<T>(data: T): ToolResult<T> {
  return { status: "ok", data };
}

export function approvalRequired(approval: ToolApprovalChallenge): ToolResult<never> {
  return { status: "approval_required", approval };
}

export function toolError<T = never>(
  code: ToolErrorCode,
  message: string,
  details?: unknown
): ToolResult<T> {
  return {
    status: "error",
    error: { code, message, ...(details === undefined ? {} : { details }) },
  };
}
