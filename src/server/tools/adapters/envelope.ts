import type { ToolResult } from "../types";

/** One JSON text block carrying the exact envelope; errors also mark `isError`. */
export function toolResultContent(result: ToolResult<unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(result) }],
    ...(result.status === "error" ? { isError: true } : {}),
  };
}
