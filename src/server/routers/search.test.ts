import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { clearSearchCache } from "@/lib/ai/search-cache";
import { db, initializeDB } from "@/lib/db";
import { postEmbeddings, posts } from "@/lib/schema";
import { appRouter } from "@/server/router";

const TEST_DB_PATH = path.join(process.cwd(), "tmp/search-router-test.sqlite");
const TEST_CONTENT_ROOT = path.join(process.cwd(), "tmp/search-router-content");
const MIGRATIONS_PATH = path.join(process.cwd(), "drizzle");

function createCaller(isAdmin = false) {
  return appRouter.createCaller({
    req: new Request("http://localhost/api/trpc"),
    resHeaders: new Headers(),
    isAdmin,
  } as any);
}

describe("search router visibility", () => {
  beforeAll(async () => {
    process.env.DB_PATH = TEST_DB_PATH;
    process.env.LOCAL_CONTENT_BASE_PATH = TEST_CONTENT_ROOT;
    fs.mkdirSync(path.dirname(TEST_DB_PATH), { recursive: true });
    if (fs.existsSync(TEST_DB_PATH)) fs.rmSync(TEST_DB_PATH);
    fs.rmSync(TEST_CONTENT_ROOT, { recursive: true, force: true });
    fs.mkdirSync(TEST_CONTENT_ROOT, { recursive: true });

    const sqlite = new Database(TEST_DB_PATH);
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS_PATH });
    sqlite.close();
    await initializeDB(true);
  });

  beforeEach(async () => {
    if (!db) throw new Error("Database has not been initialised");
    await db.delete(postEmbeddings);
    await db.delete(posts);
    clearSearchCache();
    fs.rmSync(TEST_CONTENT_ROOT, { recursive: true, force: true });
    fs.mkdirSync(TEST_CONTENT_ROOT, { recursive: true });
  });

  afterAll(() => {
    if (fs.existsSync(TEST_DB_PATH)) fs.rmSync(TEST_DB_PATH);
    if (fs.existsSync(TEST_CONTENT_ROOT)) fs.rmSync(TEST_CONTENT_ROOT, { recursive: true });
  });

  it("forces public semantic search to exclude unpublished rows", async () => {
    if (!db) throw new Error("Database has not been initialised");
    const marker = `public-search-${Date.now()}`;
    const now = Date.now();

    await db.insert(posts).values([
      {
        id: `${marker}-public`,
        slug: `${marker}-public`,
        type: "post",
        title: `${marker} public`,
        excerpt: null,
        body: marker,
        publishDate: now,
        updateDate: now,
        draft: false,
        public: true,
        tags: "[]",
        author: "search-test",
        image: null,
        metadata: null,
        dataSource: "local",
        contentHash: randomUUID(),
      },
      {
        id: `${marker}-private`,
        slug: `${marker}-private`,
        type: "post",
        title: `${marker} private`,
        excerpt: null,
        body: marker,
        publishDate: now + 1,
        updateDate: now + 1,
        draft: true,
        public: false,
        tags: "[]",
        author: "search-test",
        image: null,
        metadata: null,
        dataSource: "local",
        contentHash: randomUUID(),
      },
    ]);

    const result = await createCaller().search.ai.semantic({
      q: marker,
      topK: 10,
      publishedOnly: false,
    } as never);

    expect(result.map((entry) => entry.slug)).toEqual([`${marker}-public`]);

    const list = await createCaller().posts.list({
      search: marker,
      published: false,
    });
    expect(list.posts.map((entry) => entry.slug)).toEqual([`${marker}-public`]);
  });

  it("filters canonical private clippings before public search consumers receive results", async () => {
    if (!db) throw new Error("Database has not been initialised");
    const relativePath = "Memos/private-search.md";
    fs.mkdirSync(path.join(TEST_CONTENT_ROOT, "Memos"), { recursive: true });
    fs.writeFileSync(
      path.join(TEST_CONTENT_ROOT, relativePath),
      "---\ntitle: Private clipping\npublic: false\ntags:\n  - 剪藏\n---\n\nhttps://example.com/private\n\nprivate-router-search-marker",
      "utf8"
    );
    await db.insert(posts).values({
      id: relativePath,
      slug: "private-router-search",
      type: "memo",
      title: "Stale public clipping",
      excerpt: "private-router-search-marker",
      body: "https://example.com/private\n\nprivate-router-search-marker",
      publishDate: Date.now(),
      updateDate: Date.now(),
      draft: false,
      public: true,
      tags: JSON.stringify(["剪藏"]),
      author: "search-test",
      metadata: null,
      dataSource: "local",
      contentHash: randomUUID(),
    });

    const result = await createCaller().search.ai.semantic({
      q: "private-router-search-marker",
      topK: 10,
    });
    expect(result.some((entry) => entry.slug === "private-router-search")).toBe(false);
  });

  it("resolves visibility from the administrator scope", async () => {
    const adminDefault = await createCaller(true).search.content({ q: "" });
    expect(adminDefault.visibility).toBe("all");

    const adminPublic = await createCaller(true).search.content({ q: "", visibility: "public" });
    expect(adminPublic.visibility).toBe("public");

    const guestAll = await createCaller(false).search.content({ q: "", visibility: "all" });
    expect(guestAll.visibility).toBe("public");

    const guestDefault = await createCaller(false).search.content({ q: "" });
    expect(guestDefault.visibility).toBe("public");
  });
});
