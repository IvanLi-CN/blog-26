import type { FrontendPrincipal } from "@/lib/assistant-contracts";
import type { Context } from "@/server/context";
import type { McpAuthContext } from "@/server/mcp-auth-context";
import type { ToolCapability, ToolPrincipal } from "./types";

export const ALL_TOOL_CAPABILITIES = [
  "content.read",
  "content.write",
  "content.publish",
  "content.history",
  "comment.create",
  "comment.moderate",
  "config.read",
  "config.write",
  "media.upload",
  "ai.invoke",
] as const satisfies readonly ToolCapability[];

/** Frontend readers may read public content, create their own comments, and use AI. */
export const READER_TOOL_CAPABILITIES = [
  "content.read",
  "comment.create",
  "ai.invoke",
] as const satisfies readonly ToolCapability[];

/** Personal access tokens start read-only unless scopes were chosen explicitly. */
export const PAT_DEFAULT_SCOPES = ["content.read"] as const satisfies readonly ToolCapability[];

const CAPABILITY_SET: ReadonlySet<string> = new Set(ALL_TOOL_CAPABILITIES);

export function isToolCapability(value: unknown): value is ToolCapability {
  return typeof value === "string" && CAPABILITY_SET.has(value);
}

/** Validate an explicit scope list. Unknown values are configuration errors, not permission denials. */
export function normalizeToolScopes(value: readonly unknown[]): ToolCapability[] {
  const result: ToolCapability[] = [];
  for (const item of value) {
    if (!isToolCapability(item)) {
      throw new Error(`Unknown tool capability: ${String(item)}`);
    }
    if (!result.includes(item)) result.push(item);
  }
  return result;
}

/** Scope list for a new PAT. Omitted scopes mean the read-only default; `[]` means no capability. */
export function parsePatScopes(input: unknown): ToolCapability[] {
  if (input === undefined || input === null) return [...PAT_DEFAULT_SCOPES];
  if (!Array.isArray(input)) throw new Error("Personal access token scopes must be an array");
  return normalizeToolScopes(input);
}

/**
 * Read scopes persisted on a PAT row. Legacy rows without a stored value fall
 * back to the read-only default; an explicit empty array stays empty.
 */
export function parseStoredPatScopes(raw: string | null | undefined): ToolCapability[] {
  if (!raw) return [...PAT_DEFAULT_SCOPES];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [...PAT_DEFAULT_SCOPES];
  }
  if (!Array.isArray(parsed)) return [...PAT_DEFAULT_SCOPES];
  return parsed.filter(isToolCapability);
}

/** Map a frontend identity to a tool principal. Without a frontend identity there is no principal. */
export function principalFromFrontend(
  frontend: FrontendPrincipal | null | undefined
): ToolPrincipal | null {
  if (!frontend) return null;
  return principalFromFrontendUser(frontend);
}

/** Map the stable frontend user fields to a tool principal. */
export function principalFromFrontendUser(
  frontend: Pick<FrontendPrincipal, "id" | "isAdmin" | "adminUserId" | "readerId" | "email">
): ToolPrincipal {
  if (frontend.isAdmin) {
    return {
      kind: "admin",
      userId: frontend.adminUserId ?? frontend.readerId ?? frontend.id,
      email: frontend.email ?? undefined,
      scopes: [...ALL_TOOL_CAPABILITIES],
      frontendUserId: frontend.id,
    };
  }
  return {
    kind: "reader",
    userId: frontend.adminUserId ?? frontend.readerId ?? frontend.id,
    email: frontend.email ?? undefined,
    scopes: [...READER_TOOL_CAPABILITIES],
    frontendUserId: frontend.id,
  };
}

/**
 * Principal for the command surface. The backend administrator flag alone is
 * not a frontend identity, so a missing frontend principal yields `null`.
 */
export function principalFromTrpcContext(ctx: Context): ToolPrincipal | null {
  return principalFromFrontend(ctx.frontendPrincipal);
}

/** MCP callers are PAT principals; the token's stored scopes are the whole grant. */
export function principalFromMcpAuth(auth: McpAuthContext): ToolPrincipal {
  return {
    kind: "pat",
    userId: auth.userId,
    email: auth.userEmail,
    scopes: auth.scopes ? [...auth.scopes] : [],
  };
}

export function principalHasCapabilities(
  principal: ToolPrincipal,
  required: readonly ToolCapability[]
): boolean {
  if (required.length === 0) return true;
  if (principal.kind === "admin") return true;
  return required.every((capability) => principal.scopes.includes(capability));
}

/** Stable identity used for approval binding and idempotency keys. */
export function principalKey(principal: ToolPrincipal): string {
  return `${principal.kind}:${principal.userId ?? principal.email ?? ""}`;
}
