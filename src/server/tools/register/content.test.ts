import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { posts } from "@/lib/schema";
import { authorizeContent } from "@/server/services/content-search-index";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";
import { executeTool, getTool } from "@/server/tools/registry";
import type { ToolExecutionContext, ToolPrincipal, ToolResult } from "@/server/tools/types";
import "@/server/tools/register";

const environment = { ...process.env };
let root: string;

const admin: ToolPrincipal = {
  kind: "admin",
  userId: "admin-1",
  email: "admin@example.com",
  scopes: [...ALL_TOOL_CAPABILITIES],
};
const reader: ToolPrincipal = {
  kind: "reader",
  userId: "reader-1",
  scopes: ["content.read_public"],
};
const privatePat: ToolPrincipal = {
  kind: "pat",
  userId: "pat-private",
  scopes: ["content.read_public", "content.read_private"],
};
const legacyWriter: ToolPrincipal = {
  kind: "pat",
  userId: "pat-legacy-writer",
  scopes: ["content.read_public", "content.write"],
};

function context(principal: ToolPrincipal, surface: "mcp" | "command" = "mcp") {
  return {
    principal,
    surface,
    requestId: `req-${Math.random().toString(36).slice(2)}`,
  } satisfies ToolExecutionContext;
}

async function run(
  principal: ToolPrincipal,
  name: string,
  input: unknown,
  surface: "mcp" | "command" = "mcp"
) {
  // MCP callers must state why they change content; interactive surfaces may omit it.
  const payload =
    surface === "mcp" && input && typeof input === "object" ? { reason: "test", ...input } : input;
  return executeTool({
    name,
    input: payload,
    ctx: context(principal, surface),
    clientRequestId: undefined,
  });
}

function data<T>(result: ToolResult<unknown>): T {
  if (result.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result.data as T;
}

type ContentView = {
  id: string;
  slug: string;
  title: string;
  status: string;
  draft: boolean;
  public: boolean;
  archivedAt: string | null;
  author: string | null;
  slugTo?: string;
};

function memoRow(id: string, publishDate: number, metadata?: string) {
  return {
    id,
    slug: id.replace(/^Memos\//u, "").replace(/\.md$/u, ""),
    type: "memo" as const,
    title: id,
    body: "Memo body",
    publishDate,
    draft: false,
    public: true,
    metadata: metadata ?? null,
    contentHash: `hash-${id}`,
    lastModified: publishDate,
  };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "content-tools-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.CONTENT_AUTHORITY = "database";
  process.env.CLIPPING_CONTENT_BASE_PATH = join(root, "clippings");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(posts);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
});

describe("content lifecycle", () => {
  test("create is a draft and publish/unpublish/archive/restore keep distinct states", async () => {
    const created = data<ContentView>(
      await run(admin, "post.create", { title: "Lifecycle", body: "Lifecycle body" })
    );
    expect(created.status).toBe("draft");
    expect(created.draft).toBe(true);
    expect(created.public).toBe(false);
    expect(created.archivedAt).toBeNull();

    const published = data<ContentView>(await run(admin, "post.publish", { slug: created.slug }));
    expect(published.status).toBe("published");
    expect(published.draft).toBe(false);
    expect(published.public).toBe(true);

    const unpublished = data<ContentView>(
      await run(admin, "post.unpublish", { slug: created.slug })
    );
    expect(unpublished.status).toBe("draft");
    expect(unpublished.draft).toBe(true);
    expect(unpublished.public).toBe(false);

    await run(admin, "post.publish", { slug: created.slug });
    const archived = data<ContentView>(await run(admin, "post.archive", { slug: created.slug }));
    expect(archived.status).toBe("archived");
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.public).toBe(false);
    expect(archived.draft).toBe(false);

    const restored = data<ContentView>(await run(admin, "post.restore", { slug: created.slug }));
    expect(restored.status).toBe("unpublished");
    expect(restored.archivedAt).toBeNull();
    expect(restored.draft).toBe(false);
    expect(restored.public).toBe(false);
  });

  test("repeated transitions return conflicts instead of silently replaying", async () => {
    const created = data<ContentView>(
      await run(admin, "project.create", { title: "Project lifecycle", body: "Project body" })
    );
    await expect(run(admin, "project.archive", { slug: created.slug })).resolves.toMatchObject({
      status: "ok",
    });
    await expect(run(admin, "project.archive", { slug: created.slug })).resolves.toMatchObject({
      status: "error",
      error: { code: "CONFLICT" },
    });
    await expect(run(admin, "project.restore", { slug: created.slug })).resolves.toMatchObject({
      status: "ok",
    });
    await expect(run(admin, "project.restore", { slug: created.slug })).resolves.toMatchObject({
      status: "error",
      error: { code: "CONFLICT" },
    });
    await expect(run(admin, "project.publish", { slug: created.slug })).resolves.toMatchObject({
      status: "ok",
    });
  });

  test("archived content leaves default lists and public reading but admins may include it", async () => {
    const archived = data<ContentView>(
      await run(admin, "memo.create", { title: "Archived memo", body: "Archived memo body" })
    );
    await run(admin, "memo.publish", { slug: archived.slug });
    await run(admin, "memo.archive", { slug: archived.slug });
    const active = data<ContentView>(
      await run(admin, "memo.create", { title: "Active memo", body: "Active memo body" })
    );
    await run(admin, "memo.publish", { slug: active.slug });

    const readerList = data<{ items: ContentView[] }>(
      await run(reader, "memo.list", { page: 1, limit: 10, includeArchived: true })
    );
    expect(readerList.items.map((item) => item.slug)).toEqual([active.slug]);

    const adminDefault = data<{ items: ContentView[] }>(
      await run(admin, "memo.list", { page: 1, limit: 10 })
    );
    expect(adminDefault.items.map((item) => item.slug)).toEqual([active.slug]);

    const adminIncluded = data<{ items: ContentView[] }>(
      await run(admin, "memo.list", { page: 1, limit: 10, includeArchived: true })
    );
    expect(new Set(adminIncluded.items.map((item) => item.slug))).toEqual(
      new Set([active.slug, archived.slug])
    );

    await expect(
      run(reader, "memo.get", { slug: archived.slug, includeArchived: true })
    ).resolves.toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });
    const adminArchived = data<ContentView>(
      await run(admin, "memo.get", { slug: archived.slug, includeArchived: true })
    );
    expect(adminArchived.status).toBe("archived");
  });

  test("update preserves the lifecycle and refuses slug collisions", async () => {
    const created = data<ContentView>(
      await run(admin, "post.create", { title: "Editable", body: "Original body" })
    );
    await run(admin, "post.publish", { slug: created.slug });
    await run(admin, "post.archive", { slug: created.slug });

    const updated = data<ContentView>(
      await run(admin, "post.update", { slug: created.slug, title: "Edited", body: "Edited body" })
    );
    expect(updated.status).toBe("archived");
    expect(updated.public).toBe(false);
    expect(updated.title).toBe("Edited");

    const other = data<ContentView>(
      await run(admin, "post.create", { title: "Collision", body: "Collision body" })
    );
    await expect(
      run(admin, "post.update", { slug: other.slug, slugTo: created.slug })
    ).resolves.toMatchObject({ status: "error", error: { code: "CONFLICT" } });
  });

  test("lifecycle mutations require approval on interactive surfaces", async () => {
    const created = data<ContentView>(
      await run(admin, "post.create", { title: "Approved", body: "Approval body" })
    );
    expect(getTool("post.update")?.approval).toBe("required");
    expect(getTool("post.create")?.approval).toBe("none");
    await expect(
      run(admin, "post.publish", { slug: created.slug }, "command")
    ).resolves.toMatchObject({ status: "approval_required" });
  });
});

describe("archived search visibility", () => {
  test("authorizeContent rejects archived rows for every visibility mode", () => {
    const row = {
      id: "archived",
      type: "post",
      slug: "archived",
      draft: false,
      public: true,
      archivedAt: Date.now(),
      body: "",
      tags: null,
      metadata: null,
    } as unknown as typeof posts.$inferSelect;
    expect(authorizeContent(row, true)).resolves.toBe(false);
    expect(authorizeContent(row, false)).resolves.toBe(false);
  });

  test("archive clears public and leaves the body and slug intact", async () => {
    const created = data<ContentView>(
      await run(admin, "post.create", { title: "Preserve", body: "Preserved body" })
    );
    await run(admin, "post.publish", { slug: created.slug });
    await run(admin, "post.archive", { slug: created.slug });
    const row = await db.select().from(posts).where(eq(posts.slug, created.slug)).get();
    expect(row?.body).toBe("Preserved body");
    expect(row?.slug).toBe(created.slug);
    expect(row?.archivedAt).not.toBeNull();
    expect(row?.public).toBe(false);
  });
});

describe("memo metadata updates", () => {
  test("a metadata-only memo update keeps the authored body and its inline tags", async () => {
    await db
      .insert(posts)
      .values(
        memoRow(
          "Memos/clipping.md",
          5_000,
          JSON.stringify({ clipping: true, content: "真实正文 #内联标签" })
        )
      );
    // 剪藏行的阅读投影：备注 + 摘要，不含正文原样。
    await db.update(posts).set({ body: "投影摘要" }).where(eq(posts.slug, "clipping"));

    await run(admin, "memo.update", { slug: "clipping", tags: ["手工标签"] });

    const row = await db.select().from(posts).where(eq(posts.slug, "clipping")).get();
    expect(JSON.parse(row?.metadata ?? "{}").content).toBe("真实正文 #内联标签");
    expect(JSON.parse(row?.tags ?? "[]").sort()).toEqual(["手工标签", "内联标签"].sort());
  });
});

describe("public memo views", () => {
  test("reader pagination counts visible memos across a hidden clipping window", async () => {
    await db
      .insert(posts)
      .values([
        memoRow("Memos/a.md", 5_000),
        memoRow("Memos/hidden-a.md", 4_000, JSON.stringify({ clipping: true, draft: true })),
        memoRow("Memos/b.md", 3_000),
        memoRow(
          "Memos/hidden-b.md",
          2_000,
          JSON.stringify({ authoredClipping: true, public: false })
        ),
        memoRow("Memos/c.md", 1_000),
      ]);

    const first = data<{ items: ContentView[]; hasMore: boolean }>(
      await run(reader, "memo.list", { page: 1, limit: 2 })
    );
    expect(first.items.map((item) => item.slug)).toEqual(["a", "b"]);
    expect(first.hasMore).toBe(true);

    const second = data<{ items: ContentView[]; hasMore: boolean }>(
      await run(reader, "memo.list", { page: 2, limit: 2 })
    );
    expect(second.items.map((item) => item.slug)).toEqual(["c"]);
    expect(second.hasMore).toBe(false);
  });

  test("reader views keep the public post author and hide memo/project attribution", async () => {
    const post = data<ContentView>(
      await run(admin, "post.create", {
        title: "Authored post",
        body: "Authored post body",
        author: "Public Author",
      })
    );
    await run(admin, "post.publish", { slug: post.slug });
    const readerPost = data<ContentView>(await run(reader, "post.get", { slug: post.slug }));
    expect(readerPost.author).toBe("Public Author");

    const project = data<ContentView>(
      await run(admin, "project.create", {
        title: "Authored project",
        body: "Authored project body",
        author: "Project Author",
      })
    );
    await run(admin, "project.publish", { slug: project.slug });
    const readerProject = data<ContentView>(
      await run(reader, "project.get", { slug: project.slug })
    );
    expect(readerProject.author).toBeNull();

    const created = data<ContentView>(
      await run(admin, "memo.create", {
        title: "Authored memo",
        body: "Authored memo body",
        author: "Internal Author",
      })
    );
    await run(admin, "memo.publish", { slug: created.slug });

    const readerView = data<ContentView>(await run(reader, "memo.get", { slug: created.slug }));
    expect(readerView.author).toBeNull();
    const readerList = data<{ items: ContentView[] }>(
      await run(reader, "memo.list", { page: 1, limit: 10 })
    );
    expect(readerList.items.find((item) => item.slug === created.slug)?.author).toBeNull();

    const adminView = data<ContentView>(await run(admin, "memo.get", { slug: created.slug }));
    expect(adminView.author).toBe("Internal Author");
  });
});

describe("non-public content visibility", () => {
  test("includeDrafts and includeArchived independently gate drafts and archived content", async () => {
    const draft = data<ContentView>(
      await run(admin, "post.create", { title: "Draft post", body: "Draft body" })
    );
    const archivedDraft = data<ContentView>(
      await run(admin, "post.create", { title: "Archived draft", body: "Archived draft body" })
    );
    await db
      .update(posts)
      .set({ archivedAt: Date.now() })
      .where(eq(posts.slug, archivedDraft.slug));
    const published = data<ContentView>(
      await run(admin, "post.create", { title: "Public post", body: "Public body" })
    );
    await run(admin, "post.publish", { slug: published.slug });
    const archived = data<ContentView>(
      await run(admin, "post.create", { title: "Archived post", body: "Archived body" })
    );
    await run(admin, "post.publish", { slug: archived.slug });
    await run(admin, "post.archive", { slug: archived.slug });

    const adminDefault = data<{ items: ContentView[] }>(
      await run(admin, "post.list", { page: 1, limit: 10 })
    );
    expect(adminDefault.items.map((item) => item.slug)).toEqual([published.slug]);

    const adminDrafts = data<{ items: ContentView[] }>(
      await run(admin, "post.list", { page: 1, limit: 10, includeDrafts: true })
    );
    expect(new Set(adminDrafts.items.map((item) => item.slug))).toEqual(
      new Set([draft.slug, published.slug])
    );

    const adminArchived = data<{ items: ContentView[] }>(
      await run(admin, "post.list", { page: 1, limit: 10, includeArchived: true })
    );
    expect(new Set(adminArchived.items.map((item) => item.slug))).toEqual(
      new Set([published.slug, archived.slug])
    );

    const adminAll = data<{ items: ContentView[] }>(
      await run(admin, "post.list", {
        page: 1,
        limit: 10,
        includeDrafts: true,
        includeArchived: true,
      })
    );
    expect(new Set(adminAll.items.map((item) => item.slug))).toEqual(
      new Set([draft.slug, archivedDraft.slug, published.slug, archived.slug])
    );

    for (const principal of [reader, legacyWriter]) {
      const clamped = data<{ items: ContentView[] }>(
        await run(principal, "post.list", {
          page: 1,
          limit: 10,
          includeDrafts: true,
          includeArchived: true,
        })
      );
      expect(clamped.items.map((item) => item.slug)).toEqual([published.slug]);
    }

    await expect(
      run(reader, "post.get", { slug: draft.slug, includeDrafts: true })
    ).resolves.toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });

    await expect(run(privatePat, "post.list", { page: 1, limit: 10 })).resolves.toMatchObject({
      status: "ok",
      data: { items: [{ slug: published.slug }] },
    });
    const privateDrafts = data<{ items: ContentView[] }>(
      await run(privatePat, "post.list", { page: 1, limit: 10, includeDrafts: true })
    );
    expect(new Set(privateDrafts.items.map((item) => item.slug))).toEqual(
      new Set([draft.slug, published.slug])
    );
    const privateAll = data<{ items: ContentView[] }>(
      await run(privatePat, "post.list", {
        page: 1,
        limit: 10,
        includeDrafts: true,
        includeArchived: true,
      })
    );
    expect(new Set(privateAll.items.map((item) => item.slug))).toEqual(
      new Set([draft.slug, archivedDraft.slug, published.slug, archived.slug])
    );

    await expect(run(privatePat, "post.get", { slug: draft.slug })).resolves.toMatchObject({
      status: "error",
      error: { code: "NOT_FOUND" },
    });
    await expect(
      run(privatePat, "post.get", { slug: draft.slug, includeDrafts: true })
    ).resolves.toMatchObject({ status: "ok" });
    await expect(run(privatePat, "post.get", { slug: archived.slug })).resolves.toMatchObject({
      status: "error",
      error: { code: "NOT_FOUND" },
    });
    await expect(
      run(privatePat, "post.get", { slug: archived.slug, includeArchived: true })
    ).resolves.toMatchObject({ status: "ok" });
    await expect(
      run(privatePat, "post.get", { slug: archivedDraft.slug, includeArchived: true })
    ).resolves.toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });
    await expect(
      run(privatePat, "post.get", {
        slug: archivedDraft.slug,
        includeDrafts: true,
        includeArchived: true,
      })
    ).resolves.toMatchObject({ status: "ok" });

    await expect(
      run(legacyWriter, "post.create", { title: "Blocked", body: "Blocked body" })
    ).resolves.toMatchObject({ status: "error", error: { code: "FORBIDDEN" } });
  });
});
