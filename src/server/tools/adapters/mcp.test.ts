import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { z } from "zod";
import { db, initializeDB } from "@/lib/db";
import { posts } from "@/lib/schema";
import "@/server/tools/register";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolPrincipal } from "../types";
import { listMcpTools, registerMcpToolCatalog } from "./mcp";

const environment = { ...process.env };
let root: string;

const readPat: ToolPrincipal = { kind: "pat", userId: "pat-read", scopes: ["content.read_public"] };
const writePat: ToolPrincipal = {
  kind: "pat",
  userId: "pat-write",
  scopes: ["content.read_public", "content.read_private", "content.write"],
};
const legacyWritePat: ToolPrincipal = {
  kind: "pat",
  userId: "pat-legacy-write",
  scopes: ["content.read_public", "content.write"],
};
const emptyPat: ToolPrincipal = { kind: "pat", userId: "pat-empty", scopes: [] };

const envelopeSchema = z.object({
  status: z.enum(["ok", "approval_required", "error"]),
  data: z
    .object({
      items: z.array(
        z.object({ id: z.string(), metadata: z.record(z.string(), z.unknown()).nullable() })
      ),
    })
    .optional(),
  error: z.object({ code: z.string() }).optional(),
});

type RegisteredCall = {
  name: string;
  handler: (args: unknown) => Promise<unknown>;
};

function fakeMcpServer() {
  const calls: RegisteredCall[] = [];
  const server = {
    registerTool(name: string, _config: unknown, handler: RegisteredCall["handler"]) {
      calls.push({ name, handler });
      return {};
    },
  } as unknown as McpServer;
  return { calls, server };
}

function responseText(response: unknown) {
  const parsed = z
    .object({ content: z.array(z.object({ type: z.string(), text: z.string() })) })
    .parse(response);
  return JSON.parse(parsed.content[0].text) as unknown;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "mcp-catalog-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.CONTENT_AUTHORITY = "database";
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
  if (!db) throw new Error("database not initialized");
  await db.delete(posts);
  await db.insert(posts).values({
    id: "Memos/private-metadata.md",
    slug: "private-metadata",
    type: "memo",
    title: "Private metadata memo",
    body: "public body",
    filePath: "Memos/private-metadata.md",
    public: true,
    draft: false,
    publishDate: Date.now(),
    tags: "[]",
    author: "private@example.com",
    metadata: JSON.stringify({
      authorEmail: "private@example.com",
      content: "private body",
      systemShare: { leaseToken: "secret-lease-token" },
    }),
    contentHash: "memo-hash",
  });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(process.env, environment);
});

describe("MCP catalog", () => {
  test("filters the tool list by PAT scopes", () => {
    const readNames = listMcpTools(readPat).map((tool) => tool.name);
    expect(readNames).toContain("memo.list");
    expect(readNames).not.toContain("memo.update");
    expect(listMcpTools(emptyPat)).toEqual([]);

    const writeNames = listMcpTools(writePat).map((tool) => tool.name);
    expect(writeNames).toContain("memo.update");
    expect(writeNames).toContain("memo.list");
    expect(writeNames).toContain("post.list");

    const legacyNames = listMcpTools(legacyWritePat).map((tool) => tool.name);
    expect(legacyNames).not.toContain("memo.update");
    expect(legacyNames).toContain("memo.list");
  });

  test("denies tools outside the token scopes with the result envelope", async () => {
    const { calls, server } = fakeMcpServer();
    registerMcpToolCatalog(server, readPat);
    const update = calls.find((call) => call.name === "memo.update");
    expect(update).toBeUndefined();
  });

  test("pre-authorizes writes by scope and never returns an approval challenge", async () => {
    const { calls, server } = fakeMcpServer();
    registerMcpToolCatalog(server, writePat);
    const update = calls.find((call) => call.name === "memo.update");
    if (!update) throw new Error("memo.update was not registered");
    const payload = envelopeSchema.parse(
      responseText(await update.handler({ slug: "missing-memo", body: "body", reason: "test" }))
    );
    expect(payload).toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });
  });

  test("public memo metadata fails closed through the canonical tool", async () => {
    const { calls, server } = fakeMcpServer();
    registerMcpToolCatalog(server, readPat);
    const list = calls.find((call) => call.name === "memo.list");
    if (!list) throw new Error("memo.list was not registered");
    const payload = envelopeSchema.parse(responseText(await list.handler({ page: 1, limit: 10 })));
    expect(payload.status).toBe("ok");
    const memo = payload.data?.items.find((item) => item.id === "Memos/private-metadata.md");
    expect(memo).toBeDefined();
    const metadata = JSON.stringify(memo?.metadata ?? {});
    expect(metadata).not.toContain("private@example.com");
    expect(metadata).not.toContain("secret-lease-token");
    expect(metadata).not.toContain("private body");
  });
});
