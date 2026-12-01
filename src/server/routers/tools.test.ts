import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { z } from "zod";
import type { FrontendPrincipal } from "@/lib/assistant-contracts";
import { db, initializeDB } from "@/lib/db";
import { posts } from "@/lib/schema";
import type { Context } from "@/server/context";
import { appRouter } from "@/server/router";

const environment = { ...process.env };
let root: string;

function frontend(isAdmin: boolean): FrontendPrincipal {
  return {
    id: isAdmin ? "frontend-admin" : "frontend-reader",
    kind: isAdmin ? "admin" : "reader",
    isAdmin,
    displayName: isAdmin ? "Admin" : "Reader",
    email: isAdmin ? "admin@example.com" : "reader@example.com",
    avatarUrl: "/avatar.png",
    profileUrl: null,
    adminUserId: isAdmin ? "admin-user" : null,
    readerId: isAdmin ? null : "reader-user",
    github: null,
  };
}

function caller(frontendPrincipal?: FrontendPrincipal, isAdmin = false) {
  const context = {
    req: new Request("http://localhost/api/trpc"),
    resHeaders: new Headers(),
    isAdmin,
    frontendPrincipal,
  } satisfies Context;
  return appRouter.createCaller(context);
}

const listDataSchema = z.object({
  items: z.array(z.object({ slug: z.string() })),
  hasMore: z.boolean(),
});

const detailDataSchema = z.object({ slug: z.string(), draft: z.boolean(), body: z.string() });

function post(input: { id: string; slug: string; public: boolean; draft?: boolean }) {
  return {
    id: input.id,
    slug: input.slug,
    type: "post",
    title: `Title ${input.slug}`,
    excerpt: `Excerpt ${input.slug}`,
    body: `Body ${input.slug}`,
    publishDate: Date.now(),
    draft: input.draft ?? false,
    public: input.public,
    contentHash: `hash-${input.id}`,
  };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "tool-router-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(posts);
  await db
    .insert(posts)
    .values([
      post({ id: "post-public", slug: "public-post", public: true }),
      post({ id: "post-private", slug: "private-post", public: false }),
      post({ id: "post-draft", slug: "draft-post", public: false, draft: true }),
    ]);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(process.env, environment);
});

describe("tools router", () => {
  test("lists command tools with JSON Schema for a frontend reader", async () => {
    const list = await caller(frontend(false)).tools.list();

    expect(list.map((tool) => tool.name)).toEqual([
      "ai.ask",
      "ai.rewrite",
      "ai.summarize",
      "ai.tag_suggest",
      "ai.translate",
      "comment.create",
      "comment.list",
      "media.list",
      "memo.get",
      "memo.list",
      "playbook.get",
      "playbook.list",
      "post.get",
      "post.list",
      "project.get",
      "project.list",
      "search.query",
      "tag.list",
    ]);
    const postGet = list.find((tool) => tool.name === "post.get");
    expect(postGet).toMatchObject({
      title: "Get post",
      approval: "none",
      readOnly: true,
      capabilities: ["content.read"],
    });
    expect(postGet?.inputJsonSchema).toMatchObject({ type: "object" });
  });

  test("requires a frontend principal even when the backend admin flag is set", async () => {
    await expect(caller(undefined, true).tools.list()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  test("readers execute read-only tools against the public set", async () => {
    const result = await caller(frontend(false)).tools.execute({
      name: "post.list",
      input: { page: 1, limit: 10 },
    });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("expected ok");
    const data = listDataSchema.parse(result.data);
    expect(data.items.map((item) => item.slug)).toEqual(["public-post"]);
    expect(data.hasMore).toBe(false);
  });

  test("frontend admins read drafts while readers cannot", async () => {
    const readerMiss = await caller(frontend(false)).tools.execute({
      name: "post.get",
      input: { slug: "draft-post" },
    });
    expect(readerMiss).toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });

    const adminResult = await caller(frontend(true)).tools.execute({
      name: "post.get",
      input: { slug: "draft-post" },
    });
    expect(adminResult.status).toBe("ok");
    if (adminResult.status !== "ok") throw new Error("expected ok");
    expect(detailDataSchema.parse(adminResult.data)).toMatchObject({
      slug: "draft-post",
      draft: true,
      body: "Body draft-post",
    });
  });

  test("unknown tools return the NOT_FOUND envelope", async () => {
    await expect(
      caller(frontend(false)).tools.execute({ name: "post.remove", input: {} })
    ).resolves.toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });
  });
});
