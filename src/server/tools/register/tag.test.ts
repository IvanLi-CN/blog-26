import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { posts, tags as tagsTable } from "@/lib/schema";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";
import { executeTool } from "@/server/tools/registry";
import type { ToolExecutionContext, ToolResult } from "@/server/tools/types";
import "@/server/tools/register";

const environment = { ...process.env };
let root: string;

const admin: ToolExecutionContext = {
  principal: { kind: "admin", userId: "admin-1", scopes: [...ALL_TOOL_CAPABILITIES] },
  surface: "command",
  requestId: "req-tag-admin",
};

const reader: ToolExecutionContext = {
  principal: { kind: "reader", userId: "reader-1", scopes: ["content.read_public"] },
  surface: "command",
  requestId: "req-tag-reader",
};

const privatePat: ToolExecutionContext = {
  principal: {
    kind: "pat",
    userId: "pat-private",
    scopes: ["content.read_public", "content.read_private"],
  },
  surface: "mcp",
  requestId: "req-tag-private",
};

function content(input: { id: string; type: "post" | "memo"; tags: string[]; archived?: boolean }) {
  return {
    id: input.id,
    slug: input.id,
    type: input.type,
    title: input.id,
    body: `body ${input.id}`,
    excerpt: "",
    publishDate: Date.now(),
    draft: input.id === "draft-post",
    public: input.id !== "draft-post",
    archivedAt: input.archived ? Date.now() : null,
    tags: JSON.stringify(input.tags),
    contentHash: `hash-${input.id}`,
  };
}

function data<T>(result: ToolResult<unknown>): T {
  if (result.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result.data as T;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "tag-tools-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
  if (!db) throw new Error("database not initialized");
  await db.delete(tagsTable);
  await db.delete(posts);
  await db
    .insert(posts)
    .values([
      content({ id: "arch-post", type: "post", tags: ["Arch", "Linux"] }),
      content({ id: "memo-tag", type: "memo", tags: ["MemoTag"] }),
      content({ id: "archived-memo", type: "memo", tags: ["ArchivedOnly"], archived: true }),
      content({ id: "draft-post", type: "post", tags: ["DraftOnly"] }),
    ]);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(process.env, environment);
});

describe("tag tools", () => {
  test("readers see public tag identities and archived memos do not contribute tags", async () => {
    const result = data<{ tags: Array<{ name: string }>; groups?: unknown }>(
      await executeTool({ name: "tag.list", input: {}, ctx: reader })
    );

    const names = result.tags.map((tag) => tag.name);
    expect(names).toContain("Arch");
    expect(names).toContain("Linux");
    expect(names).toContain("MemoTag");
    expect(names).not.toContain("ArchivedOnly");
    expect(names).not.toContain("DraftOnly");
    expect(result.groups).toBeUndefined();
  });

  test("content.read_private receives draft tags and configured groups", async () => {
    const result = data<{ tags: Array<{ name: string }>; groups?: unknown }>(
      await executeTool({ name: "tag.list", input: {}, ctx: privatePat })
    );
    expect(result.tags.map((tag) => tag.name)).toContain("DraftOnly");
    expect(result.groups).toBeDefined();
  });

  test("requires approval before moving a tag and then updates group membership", async () => {
    const challenge = await executeTool({
      name: "tag.set_group",
      input: { tag: "Arch", groupKey: "os", groupTitle: "OS" },
      ctx: admin,
    });
    expect(challenge.status).toBe("approval_required");
    if (challenge.status !== "approval_required") throw new Error("expected approval_required");
    expect(challenge.approval.preview).toEqual({ tag: "Arch", groupKey: "os", groupTitle: "OS" });

    const result = data<{ groups: Array<{ key: string; title: string; tags: string[] }> }>(
      await executeTool({
        name: "tag.set_group",
        input: { tag: "Arch", groupKey: "os", groupTitle: "OS" },
        ctx: { ...admin, approvalId: challenge.approval.id },
        approvalId: challenge.approval.id,
      })
    );
    expect(result.groups).toEqual([{ key: "os", title: "OS", tags: ["Arch"] }]);

    const moved = data<{ tags: Array<{ name: string }> }>(
      await executeTool({ name: "tag.list", input: {}, ctx: admin })
    );
    expect(moved.tags.map((tag) => tag.name)).toContain("Arch");
  });

  test("rejects unknown tags and new groups without a title", async () => {
    const unknownChallenge = await executeTool({
      name: "tag.set_group",
      input: { tag: "Missing", groupKey: "os", groupTitle: "OS" },
      ctx: admin,
    });
    if (unknownChallenge.status !== "approval_required")
      throw new Error("expected approval_required");
    const unknown = await executeTool({
      name: "tag.set_group",
      input: { tag: "Missing", groupKey: "os", groupTitle: "OS" },
      ctx: { ...admin, approvalId: unknownChallenge.approval.id },
      approvalId: unknownChallenge.approval.id,
    });
    expect(unknown).toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });

    const noTitle = await executeTool({
      name: "tag.set_group",
      input: { tag: "Linux", groupKey: "systems" },
      ctx: admin,
    });
    expect(noTitle.status).toBe("approval_required");

    if (noTitle.status !== "approval_required") throw new Error("expected approval_required");
    const rejected = await executeTool({
      name: "tag.set_group",
      input: { tag: "Linux", groupKey: "systems" },
      ctx: { ...admin, approvalId: noTitle.approval.id },
      approvalId: noTitle.approval.id,
    });
    expect(rejected).toMatchObject({ status: "error", error: { code: "VALIDATION" } });
  });
});
