import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { getPersonalAccessTokenPrefix, hashPersonalAccessToken } from "@/lib/personal-access-token";
import { personalAccessTokens, users } from "@/lib/schema";
import {
  createMcpJsonRpcErrorResponse,
  getMcpSessionAuthForTests,
  getMcpSessionCountForTests,
  handleMcpHttpRequest,
  isMcpInitializeRequest,
  type McpAuthResolution,
  resetMcpSessionsForTests,
} from "./mcp-http";
import { PAT_LAST_USED_AT_WRITE_INTERVAL_MS } from "./services/personal-access-tokens";

const MIGRATIONS_PATH = path.join(process.cwd(), "drizzle");
const ORIGINAL_ENV = { ...process.env };
const PROTOCOL_VERSION = "2025-11-25";

type TestContext = {
  dbPath: string;
  adminEmail: string;
  userId: string;
  tokenAId: string;
  tokenBId: string;
  rawA: string;
  rawB: string;
  invalidToken: string;
  wrongPrefixToken: string;
};

let context: TestContext;
let dbPath: string | undefined;

function requireDb() {
  if (!db) throw new Error("Database has not been initialised");
  return db;
}

function restoreEnv() {
  const keys = [
    "DB_PATH",
    "ADMIN_EMAIL",
    "BLOG_PAT_ENV",
    "BLOG_PAT_PREFIX",
    "MCP_SESSION_MAX_AGE_MS",
    "MCP_SESSION_IDLE_TTL_MS",
    "MCP_SESSION_MAX_COUNT",
    "SITE_URL",
    "PUBLIC_SITE_URL",
    "PUBLIC_CORS_ALLOWED_ORIGINS",
  ];
  for (const key of keys) {
    const value = ORIGINAL_ENV[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function setupTestDb(): Promise<TestContext> {
  const testId = randomUUID();
  const testDbPath = path.join("test-data", `mcp-http-${testId}.sqlite.db`);
  const adminEmail = `mcp-http-${testId}@example.com`;
  const userId = `mcp-http-user-${testId}`;
  const tokenAId = `mcp-http-token-a-${testId}`;
  const tokenBId = `mcp-http-token-b-${testId}`;
  const now = Date.now();

  process.env.DB_PATH = testDbPath;
  process.env.ADMIN_EMAIL = adminEmail;
  process.env.BLOG_PAT_ENV = "test";

  const prefix = getPersonalAccessTokenPrefix();
  const rawA = `${prefix}a-${testId}`;
  const rawB = `${prefix}b-${testId}`;
  const invalidToken = `${prefix}invalid-${testId}`;
  const wrongPrefixToken = `wrong-${prefix}${testId}`;
  fs.rmSync(testDbPath, { force: true });
  fs.mkdirSync(path.dirname(testDbPath), { recursive: true });

  const sqlite = new Database(testDbPath);
  const client = drizzle(sqlite);
  migrate(client, { migrationsFolder: MIGRATIONS_PATH });
  sqlite.close();
  await initializeDB(true);

  await requireDb().insert(users).values({
    id: userId,
    email: adminEmail,
    name: "MCP HTTP Admin",
    createdAt: now,
  });
  await requireDb()
    .insert(personalAccessTokens)
    .values([
      {
        id: tokenAId,
        userId,
        label: "MCP HTTP token A",
        tokenHash: hashPersonalAccessToken(rawA),
        scopes: JSON.stringify(["content.read_public", "content.read_private", "content.write"]),
        createdAt: now,
        updatedAt: now,
        revokedAt: null,
        lastUsedAt: null,
      },
      {
        id: tokenBId,
        userId,
        label: "MCP HTTP token B",
        tokenHash: hashPersonalAccessToken(rawB),
        scopes: JSON.stringify(["content.read_public"]),
        createdAt: now,
        updatedAt: now,
        revokedAt: null,
        lastUsedAt: null,
      },
      {
        id: `mcp-http-token-wrong-${testId}`,
        userId,
        label: "MCP HTTP wrong-prefix token",
        tokenHash: hashPersonalAccessToken(wrongPrefixToken),
        scopes: JSON.stringify(["content.read_public"]),
        createdAt: now,
        updatedAt: now,
        revokedAt: null,
        lastUsedAt: null,
      },
    ]);

  return {
    dbPath: testDbPath,
    adminEmail,
    userId,
    tokenAId,
    tokenBId,
    rawA,
    rawB,
    invalidToken,
    wrongPrefixToken,
  };
}

function makeRequest(options: {
  method?: string;
  token?: string;
  authorization?: string;
  sessionId?: string;
  body?: unknown;
  origin?: string;
  protocolVersion?: string | null;
}): Request {
  const headers: Record<string, string> = {
    accept: "application/json, text/event-stream",
  };
  if (options.protocolVersion !== null) {
    headers["mcp-protocol-version"] = options.protocolVersion ?? PROTOCOL_VERSION;
  }
  if (options.authorization) headers.authorization = options.authorization;
  else if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.sessionId) headers["mcp-session-id"] = options.sessionId;
  if (options.origin !== undefined) headers.origin = options.origin;

  const init: RequestInit = { method: options.method ?? "POST", headers };
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  return new Request("http://localhost/mcp", init);
}

function initializeBody(id = "init", protocolVersion = PROTOCOL_VERSION) {
  return {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "bun-test", version: "1.0.0" },
    },
  };
}

function toolsListBody(id = "tools") {
  return { jsonrpc: "2.0", id, method: "tools/list" };
}

async function initializeSession(token: string) {
  const response = await handleMcpHttpRequest(makeRequest({ token, body: initializeBody() }));
  const sessionId = response.headers.get("mcp-session-id") || undefined;
  if (sessionId) {
    await handleMcpHttpRequest(
      makeRequest({
        token,
        sessionId,
        body: { jsonrpc: "2.0", method: "notifications/initialized" },
      })
    );
  }
  return { response, sessionId };
}

async function readRpc<T>(response: Response): Promise<T> {
  const raw = await response.text();
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("text/event-stream")) {
    const payload = raw
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.replace(/^data:\s*/, ""))
      .filter(Boolean)
      .at(-1);
    if (!payload) throw new Error(`MCP SSE response missing data payload: ${raw}`);
    return JSON.parse(payload) as T;
  }
  if (!raw) throw new Error(`MCP response body empty (status ${response.status})`);
  return JSON.parse(raw) as T;
}

describe("MCP HTTP request helpers", () => {
  it("detects initialize requests", () => {
    expect(isMcpInitializeRequest({ jsonrpc: "2.0", id: 1, method: "initialize" })).toBe(true);
    expect(isMcpInitializeRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" })).toBe(false);
    expect(isMcpInitializeRequest(undefined)).toBe(false);
  });

  it("returns protocol-safe JSON-RPC errors", async () => {
    const response = createMcpJsonRpcErrorResponse(
      { jsonrpc: "2.0", id: "call-1", method: "tools/list" },
      "Missing MCP session"
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: "call-1",
      error: {
        code: -32000,
        message: "Missing MCP session",
      },
    });
  });
});

describe("MCP HTTP authentication and sessions", () => {
  beforeEach(async () => {
    restoreEnv();
    await resetMcpSessionsForTests();
    context = await setupTestDb();
    dbPath = context.dbPath;
  });

  afterEach(async () => {
    await resetMcpSessionsForTests();
    if (dbPath) fs.rmSync(dbPath, { force: true });
    dbPath = undefined;
    restoreEnv();
  });

  it("rejects an initialize request without a token", async () => {
    const response = await handleMcpHttpRequest(makeRequest({ body: initializeBody() }));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe('Bearer realm="mcp"');
    expect(await response.json()).toMatchObject({
      jsonrpc: "2.0",
      id: "init",
      error: { message: "Unauthorized" },
    });
    expect(getMcpSessionCountForTests()).toBe(0);
  });

  it("rejects an invalid token with invalid_token", async () => {
    const response = await handleMcpHttpRequest(
      makeRequest({ token: context.invalidToken, body: initializeBody() })
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(getMcpSessionCountForTests()).toBe(0);
  });

  it("rejects a wrong-prefix token as invalid", async () => {
    const response = await handleMcpHttpRequest(
      makeRequest({ token: context.wrongPrefixToken, body: initializeBody() })
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(getMcpSessionCountForTests()).toBe(0);
  });

  it("rejects a malformed authorization header as invalid", async () => {
    const response = await handleMcpHttpRequest(
      makeRequest({ authorization: "Basic abc", body: initializeBody() })
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(getMcpSessionCountForTests()).toBe(0);
  });

  it("returns 500 when authentication resolution fails", async () => {
    const response = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, body: initializeBody() }),
      { resolveAuth: async (): Promise<McpAuthResolution> => ({ status: "error" }) }
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(getMcpSessionCountForTests()).toBe(0);
  });

  it("creates a session bound to the authenticating token", async () => {
    const { response, sessionId } = await initializeSession(context.rawA);
    expect(response.status).toBe(200);
    expect(sessionId).toBeTruthy();
    expect(getMcpSessionCountForTests()).toBe(1);
    expect(getMcpSessionAuthForTests(sessionId || "")).toMatchObject({
      isAdmin: true,
      userId: context.userId,
      tokenId: context.tokenAId,
      scopes: ["content.read_public", "content.read_private", "content.write"],
    });
  });

  it("requires a token on later requests even when the session is known", async () => {
    const { sessionId } = await initializeSession(context.rawA);
    const response = await handleMcpHttpRequest(makeRequest({ sessionId, body: toolsListBody() }));
    expect(response.status).toBe(401);
    expect(getMcpSessionCountForTests()).toBe(1);
  });

  it("rejects a different valid token on an existing session", async () => {
    const { sessionId } = await initializeSession(context.rawA);
    const crossToken = await handleMcpHttpRequest(
      makeRequest({ token: context.rawB, sessionId, body: toolsListBody() })
    );
    expect(crossToken.status).toBe(404);
    expect(getMcpSessionCountForTests()).toBe(1);

    const own = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, sessionId, body: toolsListBody() })
    );
    expect(own.status).toBe(200);
    const payload = await readRpc<{ result?: { tools?: unknown[] } }>(own);
    expect(payload.result?.tools?.length).toBeGreaterThan(0);
  });

  it("terminates the session when its bound token is revoked", async () => {
    const { sessionId } = await initializeSession(context.rawA);
    await requireDb()
      .update(personalAccessTokens)
      .set({ revokedAt: Date.now() })
      .where(eq(personalAccessTokens.id, context.tokenAId))
      .run();

    const response = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, sessionId, body: toolsListBody() })
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(getMcpSessionCountForTests()).toBe(0);
  });

  it("keeps a session alive when a different invalid token is presented", async () => {
    const { sessionId } = await initializeSession(context.rawA);
    const invalid = await handleMcpHttpRequest(
      makeRequest({ token: context.invalidToken, sessionId, body: toolsListBody() })
    );
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(getMcpSessionCountForTests()).toBe(1);

    const own = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, sessionId, body: toolsListBody() })
    );
    expect(own.status).toBe(200);
    await readRpc(own);
  });

  it("returns 404 for an unknown session and 204 for an unknown DELETE", async () => {
    const unknown = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, sessionId: "unknown-session", body: toolsListBody() })
    );
    expect(unknown.status).toBe(404);

    const unknownDelete = await handleMcpHttpRequest(
      makeRequest({ method: "DELETE", token: context.rawA, sessionId: "unknown-session" })
    );
    expect(unknownDelete.status).toBe(204);
  });

  it("does not terminate a session on a cross-token DELETE", async () => {
    const { sessionId } = await initializeSession(context.rawA);
    const crossDelete = await handleMcpHttpRequest(
      makeRequest({ method: "DELETE", token: context.rawB, sessionId })
    );
    expect(crossDelete.status).toBe(204);
    expect(getMcpSessionCountForTests()).toBe(1);

    const ownDelete = await handleMcpHttpRequest(
      makeRequest({ method: "DELETE", token: context.rawA, sessionId })
    );
    expect([200, 204]).toContain(ownDelete.status);
    expect(getMcpSessionCountForTests()).toBe(0);
  });

  it("rejects initialize with any session id", async () => {
    const { sessionId } = await initializeSession(context.rawA);
    const response = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, sessionId, body: initializeBody("init-2") })
    );
    expect(response.status).toBe(404);
  });

  it("returns 400 for a non-initialize request without a session", async () => {
    const response = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, body: toolsListBody() })
    );
    expect(response.status).toBe(400);
  });

  it("returns 400 or 404 for GET without a usable session", async () => {
    const { sessionId } = await initializeSession(context.rawA);
    const noSession = await handleMcpHttpRequest(
      makeRequest({ method: "GET", token: context.rawA })
    );
    expect(noSession.status).toBe(400);

    const unknown = await handleMcpHttpRequest(
      makeRequest({ method: "GET", token: context.rawA, sessionId: "unknown-session" })
    );
    expect(unknown.status).toBe(404);

    const noToken = await handleMcpHttpRequest(makeRequest({ method: "GET", sessionId }));
    expect(noToken.status).toBe(401);
  });

  it("rejects an untrusted Origin before authentication", async () => {
    process.env.SITE_URL = "https://site.example";
    const trusted = await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        origin: "https://site.example",
        body: initializeBody("trusted"),
      })
    );
    expect(trusted.status).toBe(200);
    await resetMcpSessionsForTests();

    const untrusted = await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        origin: "https://evil.example",
        body: initializeBody("untrusted"),
      })
    );
    expect(untrusted.status).toBe(403);
    expect((await untrusted.json()).id).toBeNull();

    const noToken = await handleMcpHttpRequest(
      makeRequest({ origin: "https://evil.example", body: initializeBody("untrusted-no-token") })
    );
    expect(noToken.status).toBe(403);

    const nullOrigin = await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        origin: "null",
        body: initializeBody("null-origin"),
      })
    );
    expect(nullOrigin.status).toBe(403);
  });

  it("expires an idle session", async () => {
    process.env.MCP_SESSION_IDLE_TTL_MS = "500";
    const { sessionId } = await initializeSession(context.rawA);
    const alive = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, sessionId, body: toolsListBody() })
    );
    expect(alive.status).toBe(200);
    await readRpc(alive);

    // The sweep reads the platform clock; a deterministic clock would not exercise the real expiry path.
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 700);
    await promise;

    const response = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, sessionId, body: toolsListBody() })
    );
    expect(response.status).toBe(404);
    expect(getMcpSessionCountForTests()).toBe(0);
  });

  it("expires a session at its absolute lifetime", async () => {
    process.env.MCP_SESSION_MAX_AGE_MS = "500";
    const { sessionId } = await initializeSession(context.rawA);
    const alive = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, sessionId, body: toolsListBody() })
    );
    expect(alive.status).toBe(200);
    await readRpc(alive);

    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 700);
    await promise;

    const response = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, sessionId, body: toolsListBody() })
    );
    expect(response.status).toBe(404);
    expect(getMcpSessionCountForTests()).toBe(0);
  });

  it("rejects a new initialize at the session cap", async () => {
    process.env.MCP_SESSION_MAX_COUNT = "1";
    const first = await initializeSession(context.rawA);
    expect(first.sessionId).toBeTruthy();

    const second = await handleMcpHttpRequest(
      makeRequest({ token: context.rawB, body: initializeBody("init-2") })
    );
    expect(second.status).toBe(503);
    expect(getMcpSessionCountForTests()).toBe(1);
  });

  it("throttles lastUsedAt writes to once per interval", async () => {
    const stale = Date.now() - PAT_LAST_USED_AT_WRITE_INTERVAL_MS - 1000;
    await requireDb()
      .update(personalAccessTokens)
      .set({ lastUsedAt: stale })
      .where(eq(personalAccessTokens.id, context.tokenAId))
      .run();

    const { sessionId } = await initializeSession(context.rawA);
    const afterInit = (
      await requireDb()
        .select()
        .from(personalAccessTokens)
        .where(eq(personalAccessTokens.id, context.tokenAId))
        .get()
    )?.lastUsedAt;
    expect(afterInit).toBeGreaterThan(stale);

    const sentinel = Date.now() + PAT_LAST_USED_AT_WRITE_INTERVAL_MS;
    await requireDb()
      .update(personalAccessTokens)
      .set({ lastUsedAt: sentinel })
      .where(eq(personalAccessTokens.id, context.tokenAId))
      .run();

    const response = await handleMcpHttpRequest(
      makeRequest({ token: context.rawA, sessionId, body: toolsListBody() })
    );
    expect(response.status).toBe(200);
    const afterList = (
      await requireDb()
        .select()
        .from(personalAccessTokens)
        .where(eq(personalAccessTokens.id, context.tokenAId))
        .get()
    )?.lastUsedAt;
    expect(afterList).toBe(sentinel);
  });

  it("negotiates supported protocol versions and rejects unsupported ones", async () => {
    const older = await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        protocolVersion: "2025-06-18",
        body: initializeBody("older", "2025-06-18"),
      })
    );
    expect(older.status).toBe(200);
    const olderPayload = await readRpc<{ result?: { protocolVersion?: string } }>(older);
    expect(olderPayload.result?.protocolVersion).toBe("2025-06-18");
    const olderSessionId = older.headers.get("mcp-session-id") || undefined;
    await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        sessionId: olderSessionId,
        protocolVersion: "2025-06-18",
        body: { jsonrpc: "2.0", method: "notifications/initialized" },
      })
    );
    const olderTools = await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        sessionId: olderSessionId,
        protocolVersion: "2025-06-18",
        body: toolsListBody("older-tools"),
      })
    );
    expect(olderTools.status).toBe(200);
    await readRpc(olderTools);
    await resetMcpSessionsForTests();

    const legacy = await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        protocolVersion: "2025-03-26",
        body: initializeBody("legacy", "2025-03-26"),
      })
    );
    expect(legacy.status).toBe(200);
    const legacyPayload = await readRpc<{ result?: { protocolVersion?: string } }>(legacy);
    expect(legacyPayload.result?.protocolVersion).toBe("2025-03-26");
    const legacySessionId = legacy.headers.get("mcp-session-id") || undefined;
    await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        sessionId: legacySessionId,
        protocolVersion: "2025-03-26",
        body: { jsonrpc: "2.0", method: "notifications/initialized" },
      })
    );
    const legacyTools = await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        sessionId: legacySessionId,
        protocolVersion: "2025-03-26",
        body: toolsListBody("legacy-tools"),
      })
    );
    expect(legacyTools.status).toBe(200);
    await readRpc(legacyTools);
    await resetMcpSessionsForTests();

    const missingSession = await initializeSession(context.rawA);
    const missing = await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        sessionId: missingSession.sessionId,
        protocolVersion: null,
        body: toolsListBody("missing"),
      })
    );
    expect(missing.status).toBe(200);
    await resetMcpSessionsForTests();

    const unsupportedSession = await initializeSession(context.rawA);
    const unsupported = await handleMcpHttpRequest(
      makeRequest({
        token: context.rawA,
        sessionId: unsupportedSession.sessionId,
        protocolVersion: "1999-01-01",
        body: toolsListBody("unsupported"),
      })
    );
    expect(unsupported.status).toBe(400);
  });
});
