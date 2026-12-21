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

const detailDataSchema = z.object({
  slug: z.string(),
  draft: z.boolean(),
  body: z.string(),
  public: z.boolean(),
  archivedAt: z.string().nullable(),
  status: z.string(),
});

function post(input: {
  id: string;
  slug: string;
  public: boolean;
  draft?: boolean;
  archivedAt?: number | null;
}) {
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
    archivedAt: input.archivedAt ?? null,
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
  await db.insert(posts).values([
    post({ id: "post-public", slug: "public-post", public: true }),
    post({ id: "post-private", slug: "private-post", public: false }),
    post({ id: "post-draft", slug: "draft-post", public: false, draft: true }),
    post({
      id: "post-archived",
      slug: "archived-post",
      public: false,
      archivedAt: Date.now() + 1,
    }),
    post({
      id: "post-archived-public",
      slug: "archived-public-post",
      public: true,
      archivedAt: Date.now() + 1,
    }),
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
      capabilities: ["content.read_public"],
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

    const adminDefault = await caller(frontend(true)).tools.execute({
      name: "post.get",
      input: { slug: "draft-post" },
    });
    expect(adminDefault).toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });

    const adminResult = await caller(frontend(true)).tools.execute({
      name: "post.get",
      input: { slug: "draft-post", includeDrafts: true },
    });
    expect(adminResult.status).toBe("ok");
    if (adminResult.status !== "ok") throw new Error("expected ok");
    expect(detailDataSchema.parse(adminResult.data)).toMatchObject({
      slug: "draft-post",
      draft: true,
      body: "Body draft-post",
    });
  });

  test("readers never see archived content even when they request it", async () => {
    const reader = caller(frontend(false));

    const list = await reader.tools.execute({
      name: "post.list",
      input: { page: 1, limit: 10, includeArchived: true },
    });
    expect(list.status).toBe("ok");
    if (list.status !== "ok") throw new Error("expected ok");
    expect(listDataSchema.parse(list.data).items.map((item) => item.slug)).toEqual(["public-post"]);

    const detail = await reader.tools.execute({
      name: "post.get",
      input: { slug: "archived-public-post", includeArchived: true },
    });
    expect(detail).toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });
  });

  test("admins hide drafts and archived content by default and expose them when included", async () => {
    const admin = caller(frontend(true));

    const defaultList = await admin.tools.execute({
      name: "post.list",
      input: { page: 1, limit: 10 },
    });
    expect(defaultList.status).toBe("ok");
    if (defaultList.status !== "ok") throw new Error("expected ok");
    const defaultSlugs = listDataSchema.parse(defaultList.data).items.map((item) => item.slug);
    expect(defaultSlugs).not.toContain("archived-post");
    expect(defaultSlugs.sort()).toEqual(["public-post"]);

    const draftList = await admin.tools.execute({
      name: "post.list",
      input: { page: 1, limit: 10, includeDrafts: true },
    });
    expect(draftList.status).toBe("ok");
    if (draftList.status !== "ok") throw new Error("expected ok");
    expect(
      listDataSchema
        .parse(draftList.data)
        .items.map((item) => item.slug)
        .sort()
    ).toEqual(["draft-post", "private-post", "public-post"]);

    const includedList = await admin.tools.execute({
      name: "post.list",
      input: { page: 1, limit: 10, includeArchived: true },
    });
    expect(includedList.status).toBe("ok");
    if (includedList.status !== "ok") throw new Error("expected ok");
    const includedSlugs = listDataSchema
      .parse(includedList.data)
      .items.map((item) => item.slug)
      .sort();
    expect(includedSlugs).toEqual(["archived-post", "archived-public-post", "public-post"]);

    const detail = await admin.tools.execute({
      name: "post.get",
      input: { slug: "archived-post", includeArchived: true },
    });
    expect(detail.status).toBe("ok");
    if (detail.status !== "ok") throw new Error("expected ok");
    expect(detailDataSchema.parse(detail.data)).toMatchObject({
      slug: "archived-post",
      public: false,
      status: "archived",
      body: "Body archived-post",
    });
    expect(detailDataSchema.parse(detail.data).archivedAt).not.toBeNull();
  });

  test("unknown tools return the NOT_FOUND envelope", async () => {
    await expect(
      caller(frontend(false)).tools.execute({ name: "post.remove", input: {} })
    ).resolves.toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });
  });
});
