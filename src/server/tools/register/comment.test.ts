import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { comments, frontendUsers, posts, readers } from "@/lib/schema";
import { clearCommentRateLimits } from "@/server/routers/comments";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";
import { executeTool, getTool } from "@/server/tools/registry";
import type { AnyToolDescriptor, ToolExecutionContext, ToolResult } from "@/server/tools/types";
import { commentTools } from "./comment";
import "@/server/tools/register";

const environment = { ...process.env };
let root: string;

const admin: ToolExecutionContext = {
  principal: {
    kind: "admin",
    userId: "admin-1",
    email: "admin@example.com",
    scopes: [...ALL_TOOL_CAPABILITIES],
  },
  surface: "command",
  requestId: "req-comment-admin",
};

const readerOne: ToolExecutionContext = {
  principal: {
    kind: "reader",
    userId: "reader-1",
    scopes: ["content.read_public", "comment.create"],
  },
  surface: "command",
  requestId: "req-comment-reader-1",
};

const readerTwo: ToolExecutionContext = {
  principal: {
    kind: "reader",
    userId: "reader-2",
    scopes: ["content.read_public", "comment.create"],
  },
  surface: "command",
  requestId: "req-comment-reader-2",
};

const frontendReader: ToolExecutionContext = {
  principal: {
    kind: "reader",
    userId: "reader-2",
    frontendUserId: "frontend-reader-2",
    scopes: ["content.read_public", "comment.create"],
  },
  surface: "command",
  requestId: "req-comment-frontend-reader",
};

const privatePat: ToolExecutionContext = {
  principal: {
    kind: "pat",
    userId: "reader-1",
    scopes: ["content.read_public", "content.read_private", "comment.create"],
  },
  surface: "mcp",
  requestId: "req-comment-private-pat",
};

function tool(name: string): AnyToolDescriptor {
  const found = commentTools.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`Missing tool ${name}`);
  return found;
}

function data<T>(result: ToolResult<unknown>): T {
  if (result.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result.data as T;
}

type CommentView = {
  id: string;
  content: string;
  status: string;
  deleted: boolean;
  authorRole: string;
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "comment-tools-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
  const now = Date.now();
  await db.insert(frontendUsers).values({
    id: "frontend-reader-2",
    isAdmin: false,
    displayName: "Reader Two",
    avatarUrl: "/site-assets/default-avatar.svg",
    createdAt: now,
    updatedAt: now,
  });
});

beforeEach(async () => {
  clearCommentRateLimits();
  await db.delete(comments);
  await db.delete(posts);
  await db.delete(readers);
  const now = Date.now();
  await db.insert(readers).values([
    {
      id: "reader-1",
      githubId: "gh-1",
      githubLogin: "reader-one",
      displayName: "Reader One",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "reader-2",
      githubId: "gh-2",
      githubLogin: "reader-two",
      displayName: "Reader Two",
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await db.insert(posts).values({
    id: "post-1",
    slug: "commented-post",
    type: "post",
    title: "Commented",
    body: "Body",
    publishDate: now,
    draft: false,
    public: true,
    contentHash: "hash-post-1",
  });
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

describe("comment tools", () => {
  test("readers create only their own pending comments", async () => {
    const created = await tool("comment.create").execute(readerOne, {
      slug: "commented-post",
      targetType: "article",
      content: "Reader one comment",
      submissionKey: "submission-1",
    });
    expect(created.status).toBe("ok");
    const view = data<{ comment: CommentView }>(created).comment;
    expect(view.status).toBe("pending");
    expect(view.authorRole).toBe("reader");

    const stored = await db.select().from(comments).get();
    expect(stored?.readerId).toBe("reader-1");
    expect(stored?.frontendUserId).toBeNull();

    const duplicate = await tool("comment.create").execute(readerOne, {
      slug: "commented-post",
      targetType: "article",
      content: "Reader one comment",
      submissionKey: "submission-1",
    });
    expect(data<{ comment: CommentView }>(duplicate).comment.id).toBe(view.id);
  });

  test("readers cannot read another reader's pending comment", async () => {
    await tool("comment.create").execute(readerOne, {
      slug: "commented-post",
      targetType: "article",
      content: "Hidden pending comment",
    });

    const own = await tool("comment.list").execute(readerOne, { slug: "commented-post" });
    expect(data<{ items: CommentView[] }>(own).items.map((item) => item.content)).toEqual([
      "Hidden pending comment",
    ]);

    const other = await tool("comment.list").execute(readerTwo, { slug: "commented-post" });
    expect(data<{ items: CommentView[] }>(other).items).toEqual([]);

    const adminList = await tool("comment.list").execute(admin, { slug: "commented-post" });
    expect(data<{ items: CommentView[] }>(adminList).items).toHaveLength(1);
  });

  test("limits comment creation per frontend user and attributes the frontend identity", async () => {
    const first = await tool("comment.create").execute(frontendReader, {
      slug: "commented-post",
      targetType: "article",
      content: "Rate limited comment 1",
      submissionKey: "rate-submission-1",
    });
    expect(first.status).toBe("ok");
    const stored = await db.select().from(comments).get();
    expect(stored?.frontendUserId).toBe("frontend-reader-2");
    expect(stored?.readerId).toBe("reader-2");

    for (let index = 2; index <= 5; index += 1) {
      const accepted = await tool("comment.create").execute(frontendReader, {
        slug: "commented-post",
        targetType: "article",
        content: `Rate limited comment ${index}`,
        submissionKey: `rate-submission-${index}`,
      });
      expect(accepted.status).toBe("ok");
    }

    const overflow = await tool("comment.create").execute(frontendReader, {
      slug: "commented-post",
      targetType: "article",
      content: "Rate limited comment 6",
      submissionKey: "rate-submission-6",
    });
    expect(overflow).toMatchObject({ status: "error", error: { code: "RATE_LIMITED" } });

    const replay = await tool("comment.create").execute(frontendReader, {
      slug: "commented-post",
      targetType: "article",
      content: "Rate limited comment 1",
      submissionKey: "rate-submission-1",
    });
    expect(replay.status).toBe("ok");
    expect(data<{ comment: CommentView }>(replay).comment.id).toBe(
      data<{ comment: CommentView }>(first).comment.id
    );
  });

  test("moderation publishes the comment and archive soft-deletes it", async () => {
    const created = data<{ comment: CommentView }>(
      await tool("comment.create").execute(readerOne, {
        slug: "commented-post",
        targetType: "article",
        content: "Moderate me",
      })
    );

    const moderated = await tool("comment.moderate").execute(admin, {
      commentId: created.comment.id,
      status: "approved",
    });
    expect(data<{ comment: CommentView }>(moderated).comment.status).toBe("approved");

    const visible = await tool("comment.list").execute(readerTwo, { slug: "commented-post" });
    expect(data<{ items: CommentView[] }>(visible).items.map((item) => item.id)).toEqual([
      created.comment.id,
    ]);

    const archived = await tool("comment.archive").execute(admin, {
      commentId: created.comment.id,
    });
    expect(data<{ comment: CommentView }>(archived).comment.deleted).toBe(true);

    const hidden = await tool("comment.list").execute(readerTwo, { slug: "commented-post" });
    expect(data<{ items: CommentView[] }>(hidden).items).toEqual([]);

    const restoredByTool = getTool("comment.restore");
    expect(restoredByTool).toBeUndefined();
  });

  test("comment moderation capabilities are denied to readers", async () => {
    const created = data<{ comment: CommentView }>(
      await tool("comment.create").execute(readerOne, {
        slug: "commented-post",
        targetType: "article",
        content: "Cannot edit",
      })
    );
    await expect(
      executeTool({
        name: "comment.update",
        input: { commentId: created.comment.id, content: "Nope" },
        ctx: { ...readerOne, surface: "mcp" },
      })
    ).resolves.toMatchObject({ status: "error", error: { code: "FORBIDDEN" } });
  });

  test("archived content is not a valid comment target", async () => {
    await db.update(posts).set({ archivedAt: Date.now() }).where(eq(posts.id, "post-1"));
    const rejected = await tool("comment.create").execute(readerOne, {
      slug: "commented-post",
      targetType: "article",
      content: "Too late",
    });
    expect(rejected).toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });
  });

  test("draft targets follow content.read_private visibility", async () => {
    const now = Date.now();
    await db.insert(posts).values({
      id: "draft-post",
      slug: "draft-comment-target",
      type: "post",
      title: "Draft",
      body: "Draft body",
      publishDate: now,
      draft: true,
      public: false,
      contentHash: "hash-draft-post",
    });
    await expect(
      tool("comment.list").execute(readerOne, {
        slug: "draft-comment-target",
        targetType: "article",
      })
    ).resolves.toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });

    const visible = await tool("comment.list").execute(privatePat, {
      slug: "draft-comment-target",
      targetType: "article",
    });
    expect(visible.status).toBe("ok");
    const created = await tool("comment.create").execute(privatePat, {
      slug: "draft-comment-target",
      targetType: "article",
      content: "Private target comment",
    });
    expect(created.status).toBe("ok");
  });
});
