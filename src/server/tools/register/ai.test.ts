import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { aiUsageRecords, frontendUsers, users } from "@/lib/schema";
import {
  type AiToolDependencies,
  aiAsk,
  aiTagSuggest,
  resetPatAiRateLimitForTests,
} from "@/server/services/ai-tool-service";
import type { ContentSearchEnvelope } from "@/server/services/content-search";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";
import { executeTool, listTools } from "@/server/tools/registry";
import type { ToolExecutionContext, ToolPrincipal, ToolResult } from "@/server/tools/types";
import "@/server/tools/register";

const environment = { ...process.env };
const originalFetch = globalThis.fetch;
let root: string;
let fetchCalls = 0;

const admin: ToolPrincipal = {
  kind: "admin",
  userId: "admin-1",
  scopes: [...ALL_TOOL_CAPABILITIES],
};
const reader: ToolPrincipal = {
  kind: "reader",
  userId: "reader-1",
  frontendUserId: "frontend-reader",
  scopes: ["ai.invoke"],
};

function context(
  principal: ToolPrincipal,
  surface: "mcp" | "assistant" | "command" = "mcp",
  requestId = "req-ai"
): ToolExecutionContext {
  return { principal, surface, requestId };
}

function stubCompletion(content = "改写后的文本") {
  fetchCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).endsWith("/chat/completions")) throw new Error("unexpected fetch");
    fetchCalls += 1;
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content } }],
      usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
    });
  }) as typeof fetch;
}

function expectOk<T>(result: ToolResult<unknown>): T {
  if (result.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result.data as T;
}

function usageRaw(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ai-tools-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.OPENAI_API_KEY = "test-key";
  process.env.OPENAI_API_BASE_URL = "https://llm.test/v1";
  process.env.CHAT_COMPLETION_MODEL = "test-model";
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
  if (!db) throw new Error("database not initialized");
  await db.insert(users).values({
    id: "admin-1",
    email: "admin@example.com",
    name: "Admin",
    createdAt: Date.now(),
  });
  await db.insert(frontendUsers).values([
    {
      id: "frontend-owner",
      adminUserId: "admin-1",
      isAdmin: true,
      displayName: "Owner",
      email: "admin@example.com",
      avatarUrl: "/avatar.png",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    {
      id: "frontend-reader",
      adminUserId: null,
      isAdmin: false,
      displayName: "Reader",
      email: "reader@example.com",
      avatarUrl: "/avatar.png",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ]);
});

beforeEach(async () => {
  resetPatAiRateLimitForTests();
  delete process.env.MCP_AI_RATE_LIMIT_PER_MINUTE;
  delete process.env.MCP_AI_RATE_LIMIT_PER_HOUR;
  fetchCalls = 0;
  if (!db) return;
  await db.delete(aiUsageRecords);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(process.env, environment);
});

describe("AI tool catalog", () => {
  test("exposes the five single-turn capabilities to ai.invoke", async () => {
    const pat: ToolPrincipal = { kind: "pat", userId: "pat-ai", scopes: ["ai.invoke"] };
    const names = listTools(pat, "mcp");
    expect(names.map((tool) => tool.name)).toEqual([
      "ai.ask",
      "ai.rewrite",
      "ai.summarize",
      "ai.tag_suggest",
      "ai.translate",
    ]);
  });
});

describe("AI usage attribution", () => {
  test("MCP calls are attributed to the PAT owner without personal quota", async () => {
    stubCompletion("改写结果");
    const pat: ToolPrincipal = { kind: "pat", userId: "admin-1", scopes: ["ai.invoke"] };
    const result = await executeTool({
      name: "ai.rewrite",
      input: { text: "原始文本" },
      ctx: context(pat, "mcp", "req-pat-ai"),
    });
    expectOk(result);
    if (!db) throw new Error("database not initialized");
    const rows = await db.select().from(aiUsageRecords);
    expect(rows).toHaveLength(1);
    expect(rows[0].frontendUserId).toBe("frontend-owner");
    expect(rows[0].feature).toBe("ai-rewrite");
    const raw = usageRaw(rows[0].rawUsage);
    expect(raw).toMatchObject({
      quota: { personal: false, chargeQuestion: false },
      metadata: { patOwnerId: "admin-1", surface: "mcp" },
    });
  });

  test("interactive calls use the frontend identity and personal quota", async () => {
    stubCompletion("改写结果");
    const reader: ToolPrincipal = {
      kind: "reader",
      userId: "reader-1",
      frontendUserId: "frontend-reader",
      scopes: ["ai.invoke"],
    };
    const result = await executeTool({
      name: "ai.rewrite",
      input: { text: "原始文本" },
      ctx: context(reader, "command", "req-reader-ai"),
    });
    expectOk(result);
    if (!db) throw new Error("database not initialized");
    const rows = await db.select().from(aiUsageRecords);
    expect(rows).toHaveLength(1);
    expect(rows[0].frontendUserId).toBe("frontend-reader");
    expect(usageRaw(rows[0].rawUsage)).toMatchObject({ quota: { personal: true } });
  });

  test("unattributed MCP calls still avoid the personal quota", async () => {
    stubCompletion("改写结果");
    const pat: ToolPrincipal = { kind: "pat", userId: "unknown-owner", scopes: ["ai.invoke"] };
    expectOk(
      await executeTool({
        name: "ai.rewrite",
        input: { text: "原始文本" },
        ctx: context(pat, "mcp", "req-unattributed-ai"),
      })
    );
    if (!db) throw new Error("database not initialized");
    const rows = await db.select().from(aiUsageRecords);
    expect(rows[0].frontendUserId).toBeNull();
    expect(usageRaw(rows[0].rawUsage)).toMatchObject({
      quota: { personal: false },
      metadata: { patOwnerId: "unknown-owner" },
    });
  });
});

describe("AI tool limits", () => {
  test("applies a PAT-level rate limit before the provider call", async () => {
    process.env.MCP_AI_RATE_LIMIT_PER_MINUTE = "2";
    stubCompletion("改写结果");
    const pat: ToolPrincipal = { kind: "pat", userId: "pat-rate", scopes: ["ai.invoke"] };
    for (let index = 0; index < 2; index += 1) {
      expectOk(
        await executeTool({
          name: "ai.rewrite",
          input: { text: "原始文本" },
          ctx: context(pat, "mcp", `req-rate-${index}`),
        })
      );
    }
    await expect(
      executeTool({
        name: "ai.rewrite",
        input: { text: "原始文本" },
        ctx: context(pat, "mcp", "req-rate-3"),
      })
    ).resolves.toMatchObject({ status: "error", error: { code: "RATE_LIMITED" } });
    expect(fetchCalls).toBe(2);
  });
});

describe("grounded answers", () => {
  test("ai.ask preserves numbered citations from site retrieval", async () => {
    stubCompletion("站内资料显示 [1]。");
    const envelope: ContentSearchEnvelope = {
      results: [
        {
          slug: "post-one",
          title: "Post One",
          type: "post",
          snippet: "evidence text",
          excerpt: null,
          highlightTerms: [],
        },
      ],
      requestedMode: "rag",
      effectiveMode: "rag",
      visibility: "public",
    };
    const retrieve = async () => envelope;
    const result = await aiAsk(
      context(admin, "command", "req-ask-ai"),
      { question: "问题", topK: 5 },
      {
        retrieve,
      }
    );
    expect(result.answer).toContain("[1]");
    expect(result.grounded).toBe(true);
    expect(result.citations).toEqual([
      {
        number: 1,
        source: "blog",
        title: "Post One",
        url: "/posts/post-one",
        snippet: "evidence text",
      },
    ]);
    expect(result.search).toMatchObject({
      effectiveMode: "rag",
      degraded: false,
      webSearch: false,
    });
  });
});

describe("assistant web search isolation", () => {
  const envelope: ContentSearchEnvelope = {
    results: [],
    requestedMode: "rag",
    effectiveMode: "rag",
    visibility: "public",
  };
  const webConfig = () => ({
    baseUrl: "https://tavily.test",
    token: "test-token",
    maxSearches: 3,
    timeoutMs: 1_000,
  });

  test("assistant ai.ask never falls back to public web search", async () => {
    stubCompletion("没有可用的资料。");
    let webCalls = 0;
    const webSearch = (async () => {
      webCalls += 1;
      return [];
    }) as NonNullable<AiToolDependencies["webSearch"]>;
    const result = await aiAsk(
      context(admin, "assistant", "req-assistant-ask"),
      { question: "私有上下文里的问题", topK: 5 },
      { retrieve: async () => envelope, webConfig, webSearch }
    );
    expect(webCalls).toBe(0);
    expect(result.citations).toEqual([]);
    expect(result.search.webSearch).toBe(false);
  });

  test("command and MCP ai.ask can use web search without site citations", async () => {
    stubCompletion("网页资料显示 [1]。");
    let webCalls = 0;
    const webSearch = (async () => {
      webCalls += 1;
      return [{ title: "Web result", url: "https://example.com", content: "web snippet" }];
    }) as NonNullable<AiToolDependencies["webSearch"]>;
    for (const surface of ["command", "mcp"] as const) {
      webCalls = 0;
      const result = await aiAsk(
        context(admin, surface, `req-${surface}-ask`),
        { question: "问题", topK: 5 },
        { retrieve: async () => envelope, webConfig, webSearch }
      );
      expect(webCalls).toBe(1);
      expect(result.search.webSearch).toBe(true);
      expect(result.citations).toEqual([
        {
          number: 1,
          source: "web",
          title: "Web result",
          url: "https://example.com",
          snippet: "web snippet",
        },
      ]);
    }
  });
});

describe("tag suggestion scope", () => {
  test("ai.tag_suggest reads drafts and unpublished tags only for admins", async () => {
    stubCompletion('{"tags":["tag-a"]}');
    const calls: unknown[] = [];
    const knownTags = (async (options: unknown) => {
      calls.push(options);
      return [{ name: "tag-a" }];
    }) as unknown as NonNullable<AiToolDependencies["knownTags"]>;
    const principals: Array<[ToolPrincipal, boolean]> = [
      [admin, true],
      [reader, false],
      [{ kind: "pat", userId: "pat-tags", scopes: ["ai.invoke"] }, false],
    ];
    for (const [principal, includePrivate] of principals) {
      calls.length = 0;
      const result = await aiTagSuggest(
        context(
          principal,
          principal.kind === "pat" ? "mcp" : "command",
          `req-tags-${principal.kind}`
        ),
        { text: "正文", limit: 3 },
        { knownTags }
      );
      expect(result.tags).toEqual(["tag-a"]);
      expect(calls).toEqual([
        { includeDrafts: includePrivate, includeUnpublished: includePrivate },
      ]);
    }
  });

  test("ai.tag_suggest drops tags outside the shared set", async () => {
    stubCompletion('{"tags":["tag-a","invented-tag"]}');
    const knownTags = (async () => [{ name: "tag-a" }]) as unknown as NonNullable<
      AiToolDependencies["knownTags"]
    >;
    const result = await aiTagSuggest(
      context(admin, "command", "req-tags-filter"),
      { text: "正文", limit: 5 },
      { knownTags }
    );
    expect(result.tags).toEqual(["tag-a"]);
  });

  test("ai.tag_suggest only accepts tags included in the prompt window", async () => {
    stubCompletion('{"tags":["tag-399","tag-400"]}');
    const knownTags = (async () =>
      Array.from({ length: 401 }, (_, index) => ({
        name: `tag-${index}`,
      }))) as unknown as NonNullable<AiToolDependencies["knownTags"]>;
    const result = await aiTagSuggest(
      context(admin, "command", "req-tags-window"),
      { text: "正文", limit: 5 },
      { knownTags }
    );
    expect(result.tags).toEqual(["tag-399"]);
  });

  test("ai.tag_suggest accepts an empty tag list", async () => {
    stubCompletion('{"tags":[]}');
    const knownTags = (async () => [{ name: "tag-a" }]) as unknown as NonNullable<
      AiToolDependencies["knownTags"]
    >;
    const result = await aiTagSuggest(
      context(admin, "command", "req-tags-empty"),
      { text: "正文", limit: 5 },
      { knownTags }
    );
    expect(result.tags).toEqual([]);
  });
});
