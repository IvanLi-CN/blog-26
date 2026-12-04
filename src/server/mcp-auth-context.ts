import { AsyncLocalStorage } from "node:async_hooks";

import type { ToolCapability } from "./tools/types";

export interface McpAuthContext {
  isAdmin: boolean;
  userEmail?: string;
  userId?: string;
  /** PAT row id that authenticated this request; binds the session to its token. */
  tokenId?: string;
  /** Capabilities granted by the personal access token for this MCP session. */
  scopes?: ToolCapability[];
}

const storage = new AsyncLocalStorage<McpAuthContext>();

export function runWithMcpAuth<T>(ctx: McpAuthContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function getMcpAuthContext(): McpAuthContext {
  return storage.getStore() ?? { isAdmin: false };
}

export function requireAdmin(): void {
  const ctx = getMcpAuthContext();
  if (!ctx.isAdmin) {
    const err = new Error("Admin privileges required");
    // attach a recognizable code for upstream handlers
    (err as any).code = "MCP_ADMIN_REQUIRED";
    throw err;
  }
}
