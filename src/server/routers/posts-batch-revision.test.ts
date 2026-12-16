import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { contentRevisionFiles, contentRevisions, posts } from "@/lib/schema";
import { appRouter } from "@/server/router";

const TEST_DB_PATH = path.join(process.cwd(), "tmp/posts-batch-revision-test.sqlite");
const MIGRATIONS_PATH = path.join(process.cwd(), "drizzle");
/** A publish date no code path can produce, so any write shows up as a change. */
const UNTOUCHED_UPDATE_DATE = 1;

function createCaller() {
  return appRouter.createCaller({
    req: new Request("http://localhost/api/trpc"),
    resHeaders: new Headers(),
    isAdmin: true,
    user: { id: "admin-batch-test", nickname: "Admin", email: "admin@example.com" },
  } as never);
}

async function seedPost(slug: string, state: { draft: boolean; public: boolean }) {
  if (!db) throw new Error("Database has not been initialised");
  await db.insert(posts).values({
    id: `post-${slug}`,
    slug,
    type: "post",
    title: slug,
    excerpt: null,
    body: "Public body",
    publishDate: 1,
    updateDate: UNTOUCHED_UPDATE_DATE,
    draft: state.draft,
    public: state.public,
    category: null,
    tags: null,
    author: "test",
    image: null,
    metadata: null,
    dataSource: "local",
    contentHash: `hash-${slug}`,
  });
}

function readPost(slug: string) {
  if (!db) throw new Error("Database has not been initialised");
  const row = db.select().from(posts).where(eq(posts.slug, slug)).get();
  if (!row) throw new Error(`expected post ${slug}`);
  return row;
}

describe("admin posts batch lifecycle", () => {
  beforeAll(async () => {
    process.env.DB_PATH = TEST_DB_PATH;
    fs.mkdirSync(path.dirname(TEST_DB_PATH), { recursive: true });
    if (fs.existsSync(TEST_DB_PATH)) fs.rmSync(TEST_DB_PATH);
    const sqlite = new Database(TEST_DB_PATH);
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS_PATH });
    sqlite.close();
    await initializeDB(true);
  });

  beforeEach(async () => {
    if (!db) throw new Error("Database has not been initialised");
    await db.delete(contentRevisionFiles);
    await db.delete(contentRevisions);
    await db.delete(posts);
  });

  afterAll(() => {
    if (fs.existsSync(TEST_DB_PATH)) fs.rmSync(TEST_DB_PATH);
  });

  test("publishes only the rows the batch actually changes", async () => {
    await seedPost("batch-live", { draft: false, public: true });
    await seedPost("batch-draft", { draft: true, public: false });

    await createCaller().admin.posts.batchUpdate({
      ids: ["post-batch-live", "post-batch-draft"],
      action: "publish",
    });

    const revisions = db.select().from(contentRevisions).all();
    expect(revisions.map((row) => [row.contentKey, row.changeKind])).toEqual([
      ["post-batch-draft", "publish"],
    ]);
    const published = readPost("batch-draft");
    expect(published.public).toBe(true);
    expect(published.draft).toBe(false);
    // The already published row was in the request but not in the change, so its
    // update date must not move.
    expect(readPost("batch-live").updateDate).toBe(UNTOUCHED_UPDATE_DATE);
  });

  test("unpublishes only the rows the batch actually changes", async () => {
    await seedPost("batch-public", { draft: false, public: true });
    await seedPost("batch-already-draft", { draft: true, public: false });

    await createCaller().admin.posts.batchUpdate({
      ids: ["post-batch-public", "post-batch-already-draft"],
      action: "unpublish",
    });

    const revisions = db.select().from(contentRevisions).all();
    expect(revisions.map((row) => [row.contentKey, row.changeKind])).toEqual([
      ["post-batch-public", "unpublish"],
    ]);
    expect(readPost("batch-public").draft).toBe(true);
    expect(readPost("batch-already-draft").updateDate).toBe(UNTOUCHED_UPDATE_DATE);
  });
});
