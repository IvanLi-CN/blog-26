import { getAdminEmail } from "@/lib/admin-config";
import { hashPersonalAccessToken } from "@/lib/personal-access-token";
import { hasTrustedPublicOrigin } from "@/lib/public-cors";
import { createMcpWebTransport, type McpWebTransport } from "@/server/mcp";
import { type McpAuthContext, runWithMcpAuth } from "@/server/mcp-auth-context";
import { resolveUserByPersonalAccessToken } from "@/server/services/personal-access-tokens";
import { parseStoredPatScopes } from "@/server/tools/capabilities";

type McpSessionEntry = McpWebTransport & {
  auth: McpAuthContext;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
};

export type McpAuthResolution =
  | { status: "ok"; auth: McpAuthContext; tokenHash: string }
  | { status: "missing" }
  | { status: "invalid"; tokenHash?: string }
  | { status: "error" };

export interface McpHttpOptions {
  resolveAuth?: (request: Request) => Promise<McpAuthResolution>;
}

const mcpWebTransportSessions = new Map<string, McpSessionEntry>();

const JSON_RPC_VERSION = "2.0";
const DEFAULT_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_SESSION_MAX_COUNT = 1000;

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function readSessionSettings() {
  return {
    maxAgeMs: readPositiveIntEnv("MCP_SESSION_MAX_AGE_MS", DEFAULT_SESSION_MAX_AGE_MS),
    idleTtlMs: readPositiveIntEnv("MCP_SESSION_IDLE_TTL_MS", DEFAULT_SESSION_IDLE_TTL_MS),
    maxCount: readPositiveIntEnv("MCP_SESSION_MAX_COUNT", DEFAULT_SESSION_MAX_COUNT),
  };
}

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function isTrustedMcpOrigin(request: Request): boolean {
  if (!request.headers.get("origin")) return true;
  if (hasTrustedPublicOrigin(request)) return true;
  const origin = normalizeOrigin(request.headers.get("origin"));
  const siteUrl = normalizeOrigin(process.env.SITE_URL);
  return !!origin && !!siteUrl && origin === siteUrl;
}

async function normalizeMcpRequest(request: Request): Promise<{
  parsedBody?: unknown;
  transportRequest: Request;
}> {
  const rebuildRequest = (body?: string) => {
    const init: RequestInit = {
      method: request.method,
      headers: new Headers(request.headers),
    };
    if (body !== undefined && request.method !== "GET" && request.method !== "HEAD") {
      init.body = body;
    }
    return new Request(request.url, init);
  };

  const contentType = request.headers.get("content-type") || "";
  if (request.method !== "POST" || !contentType.includes("application/json") || request.bodyUsed) {
    return {
      parsedBody: undefined,
      transportRequest: request,
    };
  }

  const rawBody = await request.text();
  if (!rawBody) {
    return {
      parsedBody: undefined,
      transportRequest: rebuildRequest(),
    };
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return {
      parsedBody: undefined,
      transportRequest: rebuildRequest(rawBody),
    };
  }

  return {
    parsedBody,
    transportRequest: rebuildRequest(rawBody),
  };
}

function readMcpSessionId(request: Request, response?: Response) {
  return (
    request.headers.get("mcp-session-id") ||
    request.headers.get("Mcp-Session-Id") ||
    response?.headers.get("mcp-session-id") ||
    response?.headers.get("Mcp-Session-Id") ||
    undefined
  );
}

function getJsonRpcId(parsedBody: unknown): string | number | null {
  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) return null;
  if (!("id" in parsedBody)) return null;
  const id = parsedBody.id;
  if (typeof id === "string" || typeof id === "number" || id === null) return id;
  return null;
}

export function isMcpInitializeRequest(parsedBody: unknown): boolean {
  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) return false;
  return "method" in parsedBody && parsedBody.method === "initialize";
}

export function createMcpJsonRpcErrorResponse(
  parsedBody: unknown,
  message: string,
  status = 400,
  code = -32000,
  options: { forceNullId?: boolean; headers?: HeadersInit } = {}
): Response {
  const headers = new Headers(options.headers);
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
  return Response.json(
    {
      jsonrpc: JSON_RPC_VERSION,
      id: options.forceNullId ? null : getJsonRpcId(parsedBody),
      error: { code, message },
    },
    { status, headers }
  );
}

function readBearerToken(request: Request): string | undefined {
  const header = request.headers.get("authorization");
  if (!header) return undefined;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || undefined;
}

async function resolveRequestAuth(request: Request): Promise<McpAuthResolution> {
  const hasAuthHeader = request.headers.has("authorization");
  const rawToken = readBearerToken(request);
  if (!rawToken) {
    return hasAuthHeader ? { status: "invalid" } : { status: "missing" };
  }

  const tokenHash = hashPersonalAccessToken(rawToken);
  try {
    const resolved = await resolveUserByPersonalAccessToken(rawToken);
    if (!resolved) return { status: "invalid", tokenHash };

    const auth: McpAuthContext = {
      isAdmin: false,
      userEmail: resolved.user.email,
      userId: resolved.user.id,
      tokenId: resolved.token.id,
      scopes: parseStoredPatScopes(resolved.token.scopes),
    };
    const adminEmail = getAdminEmail();
    auth.isAdmin = !!adminEmail && auth.userEmail === adminEmail;
    return { status: "ok", auth, tokenHash };
  } catch (error) {
    console.warn("[MCP] PAT resolve failed:", error);
    return { status: "error" };
  }
}

function createUnauthorizedResponse(parsedBody: unknown, kind: "missing" | "invalid"): Response {
  const challenge =
    kind === "invalid" ? 'Bearer realm="mcp", error="invalid_token"' : 'Bearer realm="mcp"';
  return createMcpJsonRpcErrorResponse(parsedBody, "Unauthorized", 401, -32000, {
    headers: { "www-authenticate": challenge },
  });
}

function sweepExpiredSessions(now = Date.now()): void {
  const { maxAgeMs, idleTtlMs } = readSessionSettings();
  for (const [sessionId, entry] of mcpWebTransportSessions) {
    if (now - entry.createdAt > maxAgeMs || now - entry.lastSeenAt > idleTtlMs) {
      mcpWebTransportSessions.delete(sessionId);
      void entry.transport.close().catch(() => undefined);
    }
  }
}

export function getMcpSessionCountForTests(): number {
  return mcpWebTransportSessions.size;
}

export function getMcpSessionAuthForTests(sessionId: string): McpAuthContext | undefined {
  return mcpWebTransportSessions.get(sessionId)?.auth;
}

export async function resetMcpSessionsForTests(): Promise<void> {
  const entries = [...mcpWebTransportSessions.values()];
  mcpWebTransportSessions.clear();
  await Promise.all(entries.map((entry) => entry.transport.close().catch(() => undefined)));
}

export async function handleMcpHttpRequest(request: Request, options: McpHttpOptions = {}) {
  if (!isTrustedMcpOrigin(request)) {
    return createMcpJsonRpcErrorResponse(undefined, "Untrusted Origin", 403, -32000, {
      forceNullId: true,
    });
  }

  const { parsedBody, transportRequest } = await normalizeMcpRequest(request);
  const authResolution = await (options.resolveAuth ?? resolveRequestAuth)(request);
  const requestedSessionId = readMcpSessionId(request);

  if (authResolution.status === "error") {
    return createMcpJsonRpcErrorResponse(parsedBody, "Authentication service unavailable", 500);
  }

  if (authResolution.status !== "ok") {
    if (authResolution.status === "invalid" && authResolution.tokenHash && requestedSessionId) {
      const session = mcpWebTransportSessions.get(requestedSessionId);
      if (session?.tokenHash === authResolution.tokenHash) {
        mcpWebTransportSessions.delete(requestedSessionId);
        await session.transport.close().catch(() => undefined);
      }
    }
    return createUnauthorizedResponse(parsedBody, authResolution.status);
  }

  const auth = authResolution.auth;
  const now = Date.now();
  sweepExpiredSessions(now);

  return runWithMcpAuth(auth, async () => {
    const existingSession = requestedSessionId
      ? mcpWebTransportSessions.get(requestedSessionId)
      : undefined;
    const initialize = isMcpInitializeRequest(parsedBody);

    if (initialize) {
      if (requestedSessionId) {
        return createMcpJsonRpcErrorResponse(
          parsedBody,
          "Unknown or terminated MCP session. Reinitialize without a session id.",
          404
        );
      }

      const settings = readSessionSettings();
      if (mcpWebTransportSessions.size >= settings.maxCount) {
        return createMcpJsonRpcErrorResponse(parsedBody, "MCP session capacity reached.", 503);
      }

      const transportState = await createMcpWebTransport();
      const response = await transportState.transport.handleRequest(
        transportRequest,
        parsedBody !== undefined ? { parsedBody } : undefined
      );
      const sessionId =
        readMcpSessionId(new Request(request.url), response) || transportState.transport.sessionId;
      if (sessionId) {
        if (mcpWebTransportSessions.size >= settings.maxCount) {
          await transportState.transport.close().catch(() => undefined);
          return createMcpJsonRpcErrorResponse(parsedBody, "MCP session capacity reached.", 503);
        }
        const entry: McpSessionEntry = {
          ...transportState,
          auth,
          tokenHash: authResolution.tokenHash,
          createdAt: now,
          lastSeenAt: now,
        };
        transportState.transport.onclose = () => {
          mcpWebTransportSessions.delete(sessionId);
        };
        mcpWebTransportSessions.set(sessionId, entry);
      }
      return response;
    }

    if (!requestedSessionId) {
      return createMcpJsonRpcErrorResponse(
        parsedBody,
        "Missing MCP session. Send an initialize request first.",
        400
      );
    }

    if (!existingSession) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      return createMcpJsonRpcErrorResponse(
        parsedBody,
        "Unknown or terminated MCP session. Reinitialize before sending further requests.",
        404
      );
    }

    if (!existingSession.auth.tokenId || existingSession.auth.tokenId !== auth.tokenId) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      return createMcpJsonRpcErrorResponse(
        parsedBody,
        "Unknown or terminated MCP session. Reinitialize before sending further requests.",
        404
      );
    }

    existingSession.auth = auth;
    existingSession.lastSeenAt = now;

    const response = await existingSession.transport.handleRequest(
      transportRequest,
      parsedBody !== undefined ? { parsedBody } : undefined
    );

    if (request.method === "DELETE") {
      mcpWebTransportSessions.delete(requestedSessionId);
      await existingSession.transport.close().catch(() => undefined);
    }

    return response;
  });
}
