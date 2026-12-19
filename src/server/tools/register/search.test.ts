import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { initializeDB } from "@/lib/db";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";
import { executeTool, listTools } from "@/server/tools/registry";
import type { ToolExecutionContext, ToolPrincipal } from "@/server/tools/types";
import "@/server/tools/register";

const environment = { ...process.env };
let root: string;

const admin: ToolPrincipal = {
  kind: "admin",
  userId: "admin-1",
  scopes: [...ALL_TOOL_CAPABILITIES],
};
const reader: ToolPrincipal = {
  kind: "reader",
  userId: "reader-1",
  scopes: ["content.read_public"],
};
const contentPat: ToolPrincipal = { kind: "pat", userId: "pat-1", scopes: ["content.read_public"] };
const privatePat: ToolPrincipal = {
  kind: "pat",
  userId: "pat-private",
  scopes: ["content.read_public", "content.read_private"],
};
const emptyPat: ToolPrincipal = { kind: "pat", userId: "pat-2", scopes: [] };

function context(
  principal: ToolPrincipal,
  surface: "mcp" | "command" = "mcp"
): ToolExecutionContext {
  return { principal, surface, requestId: "req-search" };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "search-tools-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(process.env, environment);
});

describe("search.query catalog entry", () => {
  test("is available to readers, content tokens, and administrators", () => {
    for (const principal of [admin, reader, contentPat]) {
      expect(listTools(principal, "mcp").map((tool) => tool.name)).toContain("search.query");
    }
    expect(listTools(emptyPat, "mcp")).toEqual([]);
    expect(listTools(emptyPat, "command")).toEqual([]);
  });

  test("denies execution without content.read_public", async () => {
    await expect(
      executeTool({
        name: "search.query",
        input: { q: "" },
        ctx: context(emptyPat),
      })
    ).resolves.toMatchObject({ status: "error", error: { code: "FORBIDDEN" } });
  });

  test("passes keyword and RAG modes to the shared pipeline", async () => {
    for (const mode of ["keyword", "rag"] as const) {
      const result = await executeTool({
        name: "search.query",
        input: { q: "", mode },
        ctx: context(reader),
      });
      expect(result).toMatchObject({
        status: "ok",
        data: {
          requestedMode: mode,
          effectiveMode: "keyword",
          reason: "empty-query",
        },
      });
    }
  });
});

describe("search.query visibility", () => {
  test("readers and tokens are forced onto the public projection", async () => {
    for (const principal of [reader, contentPat]) {
      const result = await executeTool({
        name: "search.query",
        input: { q: "", visibility: "all" },
        ctx: context(principal),
      });
      expect(result).toMatchObject({ status: "ok", data: { visibility: "public" } });
    }
  });

  test("administrators may request the full edition", async () => {
    const result = await executeTool({
      name: "search.query",
      input: { q: "", visibility: "all" },
      ctx: context(admin, "command"),
    });
    expect(result).toMatchObject({ status: "ok", data: { visibility: "all" } });
  });

  test("content.read_private allows visibility all only when explicitly requested", async () => {
    const explicit = await executeTool({
      name: "search.query",
      input: { q: "", visibility: "all" },
      ctx: context(privatePat),
    });
    expect(explicit).toMatchObject({ status: "ok", data: { visibility: "all" } });

    const omitted = await executeTool({
      name: "search.query",
      input: { q: "" },
      ctx: context(privatePat),
    });
    expect(omitted).toMatchObject({ status: "ok", data: { visibility: "public" } });
  });

  test("rejects inputs outside the catalog schema", async () => {
    await expect(
      executeTool({
        name: "search.query",
        input: { q: "x", topK: 51 },
        ctx: context(admin),
      })
    ).resolves.toMatchObject({ status: "error", error: { code: "VALIDATION" } });
  });
});
