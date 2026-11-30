import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { posts } from "@/lib/schema";
import { searchContent } from "@/lib/search/content-search";
import { ragCatalog } from "./rag-index";

const environment = { ...process.env };
let root: string;

function fixture(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    slug: id,
    type: "post",
    title: id,
    body: `archivedword ${id}`,
    publishDate: 1,
    public: true,
    draft: false,
    contentHash: id,
    dataSource: "local",
    ...overrides,
  };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "archived-visibility-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.OPENAI_API_KEY = "synthetic";
  process.env.OPENAI_API_BASE_URL = "https://synthetic.example.test";
  process.env.EMBEDDING_MODEL_NAME = "synthetic";
  process.env.EMBED_CHUNK_SIZE = "100";
  process.env.EMBED_CHUNK_OVERLAP = "10";
  delete process.env.EMBEDDING_DIMENSION;
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(posts);
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

test("keyword search excludes archived content for both public and admin visibility", async () => {
  await db
    .insert(posts)
    .values([
      fixture("active-post"),
      fixture("archived-post", { archivedAt: Date.now() }),
      fixture("draft-post", { draft: true, public: false }),
    ]);

  const publicResults = await searchContent({ q: "archivedword", publishedOnly: true });
  expect(publicResults.map((result) => result.slug)).toEqual(["active-post"]);

  const adminResults = await searchContent({ q: "archivedword", publishedOnly: false });
  expect(new Set(adminResults.map((result) => result.slug))).toEqual(
    new Set(["active-post", "draft-post"])
  );
});

test("RAG catalog excludes archived rows from corpus and coverage", async () => {
  await db
    .insert(posts)
    .values([fixture("active-rag"), fixture("archived-rag", { archivedAt: Date.now() })]);

  const catalog = await ragCatalog({ source: "blog", type: "post" });
  expect(catalog.targets.every((target) => target.parentId === "active-rag")).toBe(true);
  expect(catalog.targets.length).toBeGreaterThan(0);
});
