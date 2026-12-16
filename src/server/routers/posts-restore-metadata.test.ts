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

const TEST_DB_PATH = path.join(process.cwd(), "tmp/posts-restore-metadata-test.sqlite");
const MIGRATIONS_PATH = path.join(process.cwd(), "drizzle");

function createCaller() {
  return appRouter.createCaller({
    req: new Request("http://localhost/api/trpc"),
    resHeaders: new Headers(),
    isAdmin: true,
    user: { id: "admin-restore-test", nickname: "Admin", email: "admin@example.com" },
  } as never);
}

function readPost(slug: string) {
  if (!db) throw new Error("Database has not been initialised");
  const row = db.select().from(posts).where(eq(posts.slug, slug)).get();
  if (!row) throw new Error(`expected post ${slug}`);
  return row;
}

describe("creating a post from a restored revision", () => {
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

  test("keeps the authored attachment list and drops the derived keys", async () => {
    await createCaller().admin.posts.create({
      title: "恢复附件",
      slug: "restored-attachments",
      body: "参考资料见附件。",
      metadata: JSON.stringify({
        attachments: [{ filename: "ref.pdf", path: "./assets/ref.pdf" }],
        content: "stale body the writer owns",
        mediaVersion: 9,
        media: [{ path: "/stale.png", role: "content", sha256: null }],
      }),
    });

    const row = readPost("restored-attachments");
    const metadata = JSON.parse(row.metadata ?? "{}") as {
      attachments?: Array<{ path: string; filename?: string }>;
      media?: Array<{ path: string; role: string }>;
      mediaVersion?: number;
      content?: string;
    };
    expect(metadata.attachments).toEqual([{ filename: "ref.pdf", path: "./assets/ref.pdf" }]);
    expect(metadata.content).toBeUndefined();
    expect(metadata.mediaVersion).toBe(1);
    expect(metadata.media?.some((entry) => entry.role === "attachment")).toBe(true);
    expect(metadata.media?.some((entry) => entry.path === "/stale.png")).toBe(false);
  });

  test("rejects metadata that is not a JSON object", async () => {
    await expect(
      createCaller().admin.posts.create({
        title: "坏元数据",
        slug: "broken-metadata",
        body: "body",
        metadata: "not json",
      })
    ).rejects.toThrow("metadata");
  });
});
