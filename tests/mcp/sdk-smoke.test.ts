import { afterAll, beforeAll, describe, expect, it, test } from "bun:test";
import { spawn } from "node:child_process";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { eq } from "drizzle-orm";
import { db, initializeDB } from "@/lib/db";
import { hashPersonalAccessToken } from "@/lib/personal-access-token";
import { personalAccessTokens, posts, users } from "@/lib/schema";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";

const ENABLE = process.env.RUN_MCP_TESTS === "1";
const INTEGRATED_PORT = Number(process.env.MCP_PORT || 25110);
const BASE_URL = `http://localhost:${INTEGRATED_PORT}`;
const MCP_URL = `${BASE_URL}/mcp`;
const HEALTH_URL = `${BASE_URL}/api/health`;
const TEST_DB = path.resolve(process.cwd(), process.env.DB_PATH || "./test-data/sqlite.db");
const LOCAL_CONTENT = path.resolve(
  process.cwd(),
  process.env.LOCAL_CONTENT_BASE_PATH || "./test-data/local"
);
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@example.com";
const PROTOCOL_VERSION = "2025-11-25";
const TEST_PAT = process.env.MCP_TEST_PAT_TOKEN || "blog-test-pat-mcp-admin-seed-token-smoke";
const TEST_READ_PAT =
  process.env.MCP_TEST_READ_PAT_TOKEN || "blog-test-pat-mcp-read-seed-token-smoke";
let mcpSessionId: string | undefined;

type ToolEnvelope<T> =
  | { status: "ok"; data: T }
  | { status: "error"; error: { code: string; message: string } }
  | { status: "approval_required" };

type ToolCallResult = {
  error?: { code?: number; message?: string };
  result?: {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
};

type ContentView = {
  slug: string;
  title: string;
  body: string;
  tags: string[];
  draft: boolean;
  public: boolean;
  archivedAt: string | null;
  status: string;
  createdVia: string | null;
};

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(url: string, timeoutMs = 30000) {
  const start = Date.now();
  let lastErr: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { method: "GET" });
      if (res.ok) return true;
    } catch (error) {
      lastErr = error;
    }
    await wait(300);
  }
  throw new Error(`Timeout waiting for ${url}: ${String(lastErr || "unknown error")}`);
}

async function rpc<T = unknown>(body: unknown, auth?: string): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "Mcp-Protocol-Version": PROTOCOL_VERSION,
  };
  if (mcpSessionId) headers["Mcp-Session-Id"] = mcpSessionId;
  if (auth) headers.Authorization = `Bearer ${auth}`;
  const res = await fetch(MCP_URL, { method: "POST", headers, body: JSON.stringify(body) });
  const responseSessionId =
    res.headers.get("mcp-session-id") || res.headers.get("Mcp-Session-Id") || undefined;
  if (responseSessionId) {
    mcpSessionId = responseSessionId;
  }
  const contentType = res.headers.get("content-type") || "";
  const raw = await res.text();

  if (contentType.includes("text/event-stream")) {
    const eventPayloads = raw
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.replace(/^data:\s*/, ""))
      .filter(Boolean);
    const latestPayload = eventPayloads.at(-1);
    if (!latestPayload) {
      throw new Error(`MCP SSE response missing data payload: ${raw}`);
    }
    return JSON.parse(latestPayload) as T;
  }

  if (!raw) {
    throw new Error(`MCP response body empty (status ${res.status})`);
  }

  return JSON.parse(raw) as T;
}

async function runStep(command: string, args: string[], env: Record<string, string>) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: "inherit",
    });
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${command} ${args.join(" ")} exited with code ${code}`));
    });
  });
}

async function seedAdminPats() {
  process.env.DB_PATH = TEST_DB;
  process.env.BLOG_PAT_ENV = "test";
  await initializeDB(true);

  if (!db) {
    throw new Error("Database has not been initialised");
  }

  const now = Date.now();
  const userId = "mcp-admin-user";

  await db.delete(personalAccessTokens);
  await db.delete(users).where(eq(users.email, ADMIN_EMAIL));
  await db.insert(users).values({
    id: userId,
    email: ADMIN_EMAIL,
    name: "MCP Admin",
    createdAt: now,
  });
  await db.insert(personalAccessTokens).values([
    {
      id: "mcp-admin-token",
      userId,
      label: "MCP smoke PAT",
      tokenHash: hashPersonalAccessToken(TEST_PAT),
      scopes: JSON.stringify([...ALL_TOOL_CAPABILITIES]),
      createdAt: now,
      updatedAt: now,
      revokedAt: null,
      lastUsedAt: null,
    },
    {
      id: "mcp-read-token",
      userId,
      label: "MCP read-only PAT",
      tokenHash: hashPersonalAccessToken(TEST_READ_PAT),
      scopes: JSON.stringify(["content.read_public"]),
      createdAt: now,
      updatedAt: now,
      revokedAt: null,
      lastUsedAt: null,
    },
  ]);
}

let serverProc: Bun.Subprocess | ReturnType<typeof spawn> | undefined;

async function createOfficialMcpClient(auth?: string) {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: auth
      ? {
          headers: {
            Authorization: `Bearer ${auth}`,
          },
        }
      : undefined,
  });
  const client = new Client({
    name: "blog-official-sdk-smoke",
    version: "1.0.0",
  });

  await client.connect(transport);
  expect(transport.sessionId).toBeTruthy();

  return { client, transport };
}

async function closeOfficialMcpClient(client: Client, transport: StreamableHTTPClientTransport) {
  try {
    await transport.terminateSession();
  } catch (error) {
    console.debug("MCP official SDK session termination skipped", error);
  }

  try {
    await client.close();
  } catch (error) {
    console.debug("MCP official SDK client close skipped", error);
  }
}

function sdkEnvelope<T>(result: unknown): ToolEnvelope<T> {
  if (!result || typeof result !== "object" || !("content" in result)) {
    throw new Error("MCP tool result carries no content");
  }
  const content = result.content;
  if (!Array.isArray(content)) throw new Error("MCP tool result content is not an array");
  for (const item of content) {
    if (!item || typeof item !== "object" || !("type" in item) || item.type !== "text") continue;
    if (!("text" in item) || typeof item.text !== "string") continue;
    return JSON.parse(item.text) as ToolEnvelope<T>;
  }
  throw new Error("MCP tool result carries no text envelope");
}

function parseEnvelope<T>(call: ToolCallResult): ToolEnvelope<T> {
  expect(call.error).toBeUndefined();
  const text = call.result?.content?.find((item) => item.type === "text")?.text;
  if (!text) throw new Error("MCP tool returned no text envelope");
  return JSON.parse(text) as ToolEnvelope<T>;
}

function expectOk<T>(call: ToolCallResult): T {
  const envelope = parseEnvelope<T>(call);
  if (envelope.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(envelope)}`);
  return envelope.data;
}

function expectError(call: ToolCallResult, code: string) {
  const envelope = parseEnvelope(call);
  expect(envelope).toMatchObject({ status: "error", error: { code } });
}

async function callTool(name: string, args: Record<string, unknown>, id = name) {
  return rpc<ToolCallResult>(
    {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    },
    TEST_PAT
  );
}

async function findContent(kind: "memo" | "post", title: string) {
  const list = await callTool(
    `${kind}.list`,
    { page: 1, limit: 20, search: title },
    `find-${kind}`
  );
  const data = expectOk<{ items: ContentView[] }>(list);
  return data.items.find((item) => item.title === title);
}

if (!ENABLE) {
  test("mcp sdk smoke skipped", () => {
    expect(true).toBe(true);
  });
} else {
  describe("MCP SDK smoke (gateway /mcp)", () => {
    beforeAll(async () => {
      mcpSessionId = undefined;
      const sharedEnv = {
        DB_PATH: TEST_DB,
        LOCAL_CONTENT_BASE_PATH: LOCAL_CONTENT,
        CONTENT_SOURCES: "local",
        PUBLIC_SITE_URL: BASE_URL,
        BLOG_PAT_ENV: "test",
        MCP_TEST_PAT_TOKEN: TEST_PAT,
      };

      await runStep("bun", ["run", "test-env:reset-fs-only"], sharedEnv);
      await seedAdminPats();
      await runStep("bun", ["run", "build"], sharedEnv);

      serverProc = spawn("bun", ["run", "gateway:start"], {
        env: {
          ...process.env,
          ...sharedEnv,
          NODE_ENV: "production",
          ADMIN_EMAIL,
          PORT: String(INTEGRATED_PORT),
          SITE_PORT: String(INTEGRATED_PORT + 3),
          ADMIN_PORT: String(INTEGRATED_PORT + 4),
        },
        stdio: "ignore",
      });

      await waitFor(HEALTH_URL, 60000);
      // Tools are registered per session from the PAT scopes at initialize time.
      const init = await rpc(
        {
          jsonrpc: "2.0",
          id: "init",
          method: "initialize",
          params: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "bun-test", version: "1.0.0" },
          },
        },
        TEST_PAT
      );
      expect(init).toBeDefined();
    }, 300000);

    afterAll(async () => {
      try {
        serverProc?.kill("SIGTERM");
      } catch (error) {
        console.debug("serverProc cleanup skipped", error);
      }
    });

    it("should filter tools by PAT scopes and reject write tools for read-only tokens", async () => {
      const { client, transport } = await createOfficialMcpClient(TEST_READ_PAT);
      try {
        const tools = await client.listTools();
        const toolNames = tools.tools.map((tool) => tool.name);
        expect(toolNames).toContain("memo.list");
        expect(toolNames).toContain("post.get");
        expect(toolNames).toContain("search.query");
        expect(toolNames).not.toContain("memo.create");
        expect(toolNames).not.toContain("post.update");
        expect(toolNames.some((name) => name.includes("_"))).toBe(false);

        // A successful read through the same session proves the denial below is a
        // protocol decision, not a broken transport.
        const allowed = await client.callTool({
          name: "memo.list",
          arguments: { page: 1, limit: 1 },
        });
        expect(allowed.isError).toBeFalsy();

        const denied = await client.callTool({
          name: "memo.create",
          arguments: { body: "deny-without-write-scope" },
        });
        // memo.create is never registered for a read-only PAT; SDK 1.30 returns
        // the server's unknown-tool rejection as a resolved error result.
        expect(denied.isError).toBe(true);
        const deniedText = (denied.content ?? [])
          .filter((item) => item.type === "text")
          .map((item) => ("text" in item && typeof item.text === "string" ? item.text : ""))
          .join("\n");
        expect(deniedText).toContain("memo.create");
        expect(deniedText).toContain("not found");
      } finally {
        await closeOfficialMcpClient(client, transport);
      }
    });

    it("should create a memo draft, publish it, and list it through /mcp", async () => {
      const title = `sdk-smoke-${Date.now()}`;
      const created = await callTool("memo.create", {
        body: "hello from sdk smoke",
        title,
        tags: ["sdk-smoke"],
        reason: "SDK smoke: create a memo draft",
      });
      const draft = expectOk<ContentView>(created);
      expect(draft).toMatchObject({ title, draft: true, public: false });

      const hidden = await callTool("memo.list", { page: 1, limit: 10, search: title });
      const hiddenItems = expectOk<{ items: ContentView[] }>(hidden).items;
      expect(hiddenItems.some((item) => item.slug === draft.slug)).toBe(false);

      const published = expectOk<ContentView>(
        await callTool("memo.publish", { slug: draft.slug, reason: "SDK smoke: publish the memo" })
      );
      expect(published).toMatchObject({ draft: false, public: true, status: "published" });

      const visible = await findContent("memo", title);
      expect(visible?.slug).toBe(draft.slug);
    });

    it("should exclude draft memos from the public memo list", async () => {
      const marker = `mcp-public-memo-filter-${Date.now()}`;
      const now = Date.now();
      await db.insert(posts).values([
        {
          id: `${marker}-published`,
          slug: `${marker}-published`,
          type: "memo",
          title: `${marker} published`,
          excerpt: null,
          body: marker,
          publishDate: now + 1,
          updateDate: now,
          draft: false,
          public: true,
          category: null,
          tags: "[]",
          author: ADMIN_EMAIL,
          image: null,
          metadata: null,
          dataSource: "local",
          createdVia: null,
          contentHash: `${marker}-published-hash`,
          lastModified: now,
          source: "local",
          filePath: `${marker}-published.md`,
        },
        {
          id: `${marker}-draft`,
          slug: `${marker}-draft`,
          type: "memo",
          title: `${marker} draft`,
          excerpt: null,
          body: marker,
          publishDate: now,
          updateDate: now,
          draft: true,
          public: true,
          category: null,
          tags: "[]",
          author: ADMIN_EMAIL,
          image: null,
          metadata: null,
          dataSource: "local",
          createdVia: null,
          contentHash: `${marker}-draft-hash`,
          lastModified: now,
          source: "local",
          filePath: `${marker}-draft.md`,
        },
      ]);

      const listed = await callTool("memo.list", { page: 1, limit: 10, search: marker });
      const items = expectOk<{ items: ContentView[] }>(listed).items;
      expect(items.some((item) => item.slug === `${marker}-published`)).toBe(true);
      expect(items.some((item) => item.slug === `${marker}-draft`)).toBe(false);
    });

    it("should create, publish, and update a post through canonical tools", async () => {
      const title = `sdk-post-${Date.now()}`;
      const draft = expectOk<ContentView>(
        await callTool("post.create", {
          body: "hello from sdk post smoke",
          title,
          tags: ["mcp-smoke"],
          reason: "SDK smoke: create a post draft",
        })
      );
      expect(draft).toMatchObject({ draft: true, public: false });

      const published = expectOk<ContentView>(
        await callTool("post.publish", { slug: draft.slug, reason: "SDK smoke: publish the post" })
      );
      expect(published.public).toBe(true);

      const updated = expectOk<ContentView>(
        await callTool("post.update", {
          slug: draft.slug,
          body: "## Updated\n\n| A | B |\n| - | - |\n| 1 | 2 |",
          tags: ["mcp-smoke", "updated"],
          reason: "SDK smoke: update the published post",
        })
      );
      expect(updated.body).toContain("## Updated");
      expect(updated.tags).toEqual(["mcp-smoke", "updated"]);
      expect(updated).toMatchObject({ draft: false, public: true });

      const visible = await findContent("post", title);
      expect(visible?.slug).toBe(draft.slug);
    });

    it("should archive, restore, and republish without silently making content public", async () => {
      const title = `sdk-lifecycle-${Date.now()}`;
      const draft = expectOk<ContentView>(
        await callTool("post.create", {
          body: "lifecycle smoke",
          title,
          reason: "SDK smoke: create a lifecycle post",
        })
      );
      expectOk(
        await callTool("post.publish", {
          slug: draft.slug,
          reason: "SDK smoke: publish the lifecycle post",
        })
      );

      const archived = expectOk<ContentView>(
        await callTool("post.archive", {
          slug: draft.slug,
          reason: "SDK smoke: archive the lifecycle post",
        })
      );
      expect(archived).toMatchObject({ status: "archived", public: false });
      expect(archived.archivedAt).toBeTruthy();

      expectError(await callTool("post.get", { slug: draft.slug }), "NOT_FOUND");

      const restored = expectOk<ContentView>(
        await callTool("post.restore", {
          slug: draft.slug,
          reason: "SDK smoke: restore the lifecycle post",
        })
      );
      expect(restored).toMatchObject({ archivedAt: null, public: false });
      expectError(await callTool("post.get", { slug: draft.slug }), "NOT_FOUND");

      const republished = expectOk<ContentView>(
        await callTool("post.publish", {
          slug: draft.slug,
          reason: "SDK smoke: republish the restored post",
        })
      );
      expect(republished.public).toBe(true);
      expect((await findContent("post", title))?.slug).toBe(draft.slug);
    });

    it("should expose canonical tools only and no hard-delete capability", async () => {
      const { client, transport } = await createOfficialMcpClient(TEST_PAT);
      try {
        const tools = await client.listTools();
        const toolNames = tools.tools.map((tool) => tool.name);
        expect(toolNames).toEqual(
          expect.arrayContaining([
            "memo.create",
            "memo.list",
            "memo.update",
            "post.create",
            "post.list",
            "post.update",
            "search.query",
          ])
        );
        for (const legacy of [
          "posts_list",
          "posts_create",
          "memos_create",
          "memos_list",
          "tags.list",
          "search_content",
        ]) {
          expect(toolNames).not.toContain(legacy);
        }
        for (const deletion of ["post.delete", "memo.delete", "project.delete", "media.delete"]) {
          expect(toolNames).not.toContain(deletion);
        }
      } finally {
        await closeOfficialMcpClient(client, transport);
      }
    });

    it("should work through the official MCP SDK Streamable HTTP client", async () => {
      const { client, transport } = await createOfficialMcpClient(TEST_PAT);
      try {
        const title = `official-sdk-${Date.now()}`;
        const created = await client.callTool({
          name: "memo.create",
          arguments: {
            body: "hello from official MCP SDK client",
            title,
            tags: ["official-sdk"],
          },
        });
        expect(created.isError).toBeFalsy();
        const envelope = sdkEnvelope<ContentView>(created);
        if (envelope.status !== "ok") throw new Error("memo.create did not return ok");
        expect(envelope.data.title).toBe(title);

        await client.callTool({
          name: "memo.publish",
          arguments: { slug: envelope.data.slug },
        });

        const listed = await client.callTool({
          name: "memo.list",
          arguments: { page: 1, limit: 10, search: title },
        });
        const payload = sdkEnvelope<{ items: ContentView[] }>(listed);
        if (payload.status !== "ok") throw new Error("memo.list did not return ok");
        expect(payload.data.items.some((item) => item.title === title)).toBe(true);
      } finally {
        await closeOfficialMcpClient(client, transport);
      }
    });
  });
}
