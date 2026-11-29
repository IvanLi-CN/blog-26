import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { posts } from "@/lib/schema";
import { LocalContentSource } from "./local";
import { ContentSourceManager } from "./manager";

/**
 * Two memos with the same title on different days propose the same slug, because
 * `generateSlugFromPath` strips the date prefix. `posts` is unique on (type, slug), so an
 * unclaimed insert failed the whole scan and the caller deleted the file it had just written.
 */
const environment = { ...process.env };
let root: string;
let contentRoot: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "scanner-slug-"));
  contentRoot = join(root, "contents");
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.LOCAL_CONTENT_BASE_PATH = contentRoot;
  process.env.CONTENT_AUTHORITY = "local";
  mkdirSync(join(contentRoot, "Memos"), { recursive: true });

  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: join(process.cwd(), "drizzle") });
  sqlite.close();
  await initializeDB(true);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(process.env, environment);
});

function write(path: string, body: string) {
  writeFileSync(join(contentRoot, path), body, "utf-8");
}

function slugsFor(type: string) {
  return db
    .select({ id: posts.id, slug: posts.slug })
    .from(posts)
    .where(eq(posts.type, type))
    .all();
}

describe("local scan slug claiming", () => {
  test("a second memo with the same title is saved under its own slug", async () => {
    write("Memos/20250101_same-title.md", "# Same title\n\nfirst body\n");
    const first = new ContentSourceManager();
    await first.registerSource(
      new LocalContentSource(
        LocalContentSource.createDefaultConfig("local", 50, { contentPath: contentRoot })
      )
    );
    const firstRun = await first.syncAll();
    expect(firstRun.success).toBe(true);
    expect(firstRun.errors).toEqual([]);
    const firstSlug = slugsFor("memo").find(
      (row) => row.id === "Memos/20250101_same-title.md"
    )?.slug;
    expect(firstSlug).toBe("same-title");

    write("Memos/20250202_same-title.md", "# Same title\n\nsecond body\n");
    const second = new ContentSourceManager();
    await second.registerSource(
      new LocalContentSource(
        LocalContentSource.createDefaultConfig("local", 50, { contentPath: contentRoot })
      )
    );
    const secondRun = await second.syncAll();

    // The scan must succeed and keep both memos, each with its own slug.
    expect(secondRun.success).toBe(true);
    expect(secondRun.errors).toEqual([]);
    const rows = slugsFor("memo").filter((row) => row.slug.startsWith("same-title"));
    expect(rows.map((row) => row.id).sort()).toEqual([
      "Memos/20250101_same-title.md",
      "Memos/20250202_same-title.md",
    ]);
    expect(new Set(rows.map((row) => row.slug)).size).toBe(2);
  });

  test("an existing memo keeps its slug when the scan runs again", async () => {
    const manager = new ContentSourceManager();
    await manager.registerSource(
      new LocalContentSource(
        LocalContentSource.createDefaultConfig("local", 50, { contentPath: contentRoot })
      )
    );
    const before = slugsFor("memo");
    await manager.syncAll();
    expect(slugsFor("memo")).toEqual(before);
  });
});
