import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { posts } from "@/lib/schema";
import { buildContentSearchCondition, executeContentSearch, searchContent } from "./content-search";
import { planNativeQuery } from "./native-query";

const TEST_DB_PATH = path.join(process.cwd(), "tmp/content-search-test.sqlite");
const MIGRATIONS_PATH = path.join(process.cwd(), "drizzle");

async function seedPost(
  overrides: Partial<{
    id: string;
    slug: string;
    type: "post" | "memo" | "project";
    title: string;
    excerpt: string | null;
    body: string;
    publishDate: number;
    draft: boolean;
    public: boolean;
    tags: string | null;
  }> = {}
) {
  if (!db) throw new Error("Database has not been initialised");
  const now = Date.now();
  await db.insert(posts).values({
    id: overrides.id ?? randomUUID(),
    slug: overrides.slug ?? `post-${randomUUID()}`,
    type: overrides.type ?? "post",
    title: overrides.title ?? "Sample",
    excerpt: overrides.excerpt ?? null,
    body: overrides.body ?? "Sample body",
    publishDate: overrides.publishDate ?? now,
    updateDate: now,
    draft: overrides.draft ?? false,
    public: overrides.public ?? true,
    tags: overrides.tags ?? null,
    author: "search-test",
    image: null,
    metadata: null,
    dataSource: "local",
    contentHash: randomUUID(),
  });
}

function countIndexedRows(postId: string) {
  const sqlite = new Database(TEST_DB_PATH, { readonly: true });
  try {
    return Number(
      (
        sqlite
          .query("SELECT COUNT(*) AS count FROM posts_search_fts WHERE post_id = ?")
          .get(postId) as { count: number }
      )?.count ?? 0
    );
  } finally {
    sqlite.close();
  }
}

describe("content search", () => {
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
    await db.delete(posts);
  });

  afterAll(() => {
    if (fs.existsSync(TEST_DB_PATH)) fs.rmSync(TEST_DB_PATH);
  });

  test("content limits apply after duplicate routes, retaining types and tie order", async () => {
    // Same-type duplicate slugs cannot exist: `posts` holds a unique (type, slug) index
    // (ADR 0046). The route collision that remains possible is one slug claimed by a post and
    // by a memo, so the fixture pairs them and checks that the limit is applied after dedupe.
    // Fixture setup uses one transaction instead of 250 durable commits.
    const now = Date.now();
    db.transaction((tx) => {
      for (let n = 0; n < 250; n++)
        for (const type of ["post", "memo"] as const)
          tx.insert(posts)
            .values({
              id: `${type}-${n}`,
              slug: `same-${n}`,
              type,
              title: "release 搜索",
              body: "release 搜索",
              publishDate: n,
              updateDate: now,
              draft: false,
              public: true,
              author: "search-test",
              dataSource: "local",
              contentHash: randomUUID(),
            })
            .run();
    });
    await seedPost({
      id: "other",
      slug: "other",
      title: "release 搜索",
      body: "release 搜索",
      publishDate: -1,
    });
    await seedPost({ slug: "hidden", title: "release 搜索", public: false });
    for (const q of ["release", "搜索"]) {
      const limited = await searchContent({ q, topK: 3 });
      expect(limited).toHaveLength(3);
      const widened = await searchContent({ q, topK: 100 });
      // Ranking collapses one route per (type, slug); the limit applies to that deduped list.
      const routes = widened.map((item) => `${item.type}:${item.slug}`);
      expect(new Set(routes).size).toBe(routes.length);
      // The fixture gives each slug to both a post and a memo. A dedupe key that ignored
      // `type` would keep one member of every pair and still satisfy the check above, so
      // assert that some slug survived under both types.
      const postSlugs = new Set(
        widened.filter((item) => item.type === "post").map((item) => item.slug)
      );
      expect(widened.some((item) => item.type === "memo" && postSlugs.has(item.slug))).toBe(true);
      expect(widened).toHaveLength(100);
      expect(limited.map((item) => `${item.type}:${item.slug}`)).toEqual(routes.slice(0, 3));
      expect(routes).not.toContain("post:hidden");
    }
  });

  test("keeps the FTS index synchronized across insert, update, type change, and delete", async () => {
    await seedPost({ id: "triggered-post", title: "Initial title" });
    expect(countIndexedRows("triggered-post")).toBe(1);

    await db.update(posts).set({ title: "Updated title" }).where(eq(posts.id, "triggered-post"));
    expect(countIndexedRows("triggered-post")).toBe(1);

    await db.update(posts).set({ type: "project" }).where(eq(posts.id, "triggered-post"));
    expect(countIndexedRows("triggered-post")).toBe(0);

    await db.update(posts).set({ type: "memo" }).where(eq(posts.id, "triggered-post"));
    expect(countIndexedRows("triggered-post")).toBe(1);

    await db.delete(posts).where(eq(posts.id, "triggered-post"));
    expect(countIndexedRows("triggered-post")).toBe(0);
  });

  test("searches long terms with FTS and short Chinese terms with the controlled LIKE path", async () => {
    await seedPost({
      id: "sqlite-guide",
      slug: "sqlite-guide",
      title: "SQLite Guide",
      excerpt: "A guide to FTS5",
      body: "SQLite FTS5 supports trigram search.",
      tags: JSON.stringify(["database/sqlite"]),
      publishDate: 3,
    });
    await seedPost({
      id: "chinese-search",
      slug: "chinese-search",
      title: "中文搜索",
      body: "搜索界面支持博客内容。",
      publishDate: 2,
    });
    await seedPost({
      id: "short-prefix-search",
      slug: "short-prefix-search",
      title: "About short prefixes",
      body: "Short prefix matching uses the controlled LIKE path.",
      publishDate: 4,
    });
    await seedPost({
      id: "short-prefix-substring",
      slug: "short-prefix-substring",
      title: "Grab a substring candidate",
      body: "cab is not a prefix match.",
      publishDate: 7,
    });
    await seedPost({
      id: "short-title-newer",
      slug: "short-title-newer",
      title: "搜索标题",
      body: "A body without the short query",
      publishDate: 6,
    });
    await seedPost({
      id: "short-title-body-heavy",
      slug: "short-title-body-heavy",
      title: "搜索",
      body: "搜索 搜索 搜索",
      publishDate: 5,
    });
    await seedPost({
      id: "private-search",
      slug: "private-search",
      title: "Private SQLite note",
      draft: true,
      public: false,
      publishDate: 1,
    });

    const longSearch = await executeContentSearch({ q: "SQLite guide", topK: 10 });
    expect(longSearch.source).toBe("fts");
    expect(longSearch.results.map((result) => result.slug)).toContain("sqlite-guide");
    expect(longSearch.results.map((result) => result.slug)).not.toContain("private-search");

    const titleSearch = await searchContent({ q: "title:SQLite", topK: 10 });
    expect(titleSearch.map((result) => result.slug)).toEqual(["sqlite-guide"]);

    const groupedTitleSearch = await searchContent({ q: "title:(SQLite OR Guide)", topK: 10 });
    expect(groupedTitleSearch.map((result) => result.slug)).toEqual(["sqlite-guide"]);

    const nearSearch = await searchContent({ q: "NEAR(SQLite guide, 5)", topK: 10 });
    expect(nearSearch.map((result) => result.slug)).toEqual(["sqlite-guide"]);

    const shortSearch = await searchContent({ q: "搜索", topK: 10 });
    expect(shortSearch.map((result) => result.slug)).toContain("chinese-search");

    const scopedShortSearch = await searchContent({ q: "title:搜索", topK: 10 });
    expect(scopedShortSearch.map((result) => result.slug)).toEqual([
      "short-title-newer",
      "short-title-body-heavy",
      "chinese-search",
    ]);

    const shortPrefixSearch = await searchContent({ q: "ab*", topK: 10 });
    expect(shortPrefixSearch.map((result) => result.slug)).toContain("short-prefix-search");
    expect(shortPrefixSearch.map((result) => result.slug)).not.toContain("short-prefix-substring");

    const blankSearchCondition = buildContentSearchCondition("   ");
    const blankSearchRows = await db
      .select({ id: posts.id })
      .from(posts)
      .where(blankSearchCondition);
    expect(blankSearchRows).toEqual([]);

    const fractionalLimitSearch = await searchContent({ q: "SQLite", topK: 1.5 });
    expect(fractionalLimitSearch).toHaveLength(1);

    const privateResults = await searchContent({
      q: "SQLite",
      topK: 10,
      publishedOnly: false,
    });
    expect(privateResults.map((result) => result.slug)).toContain("private-search");
  });

  test("matches substring terms and native aliases through the full-text fallback plan", async () => {
    await seedPost({
      id: "ssh-pubkey",
      slug: "ssh-pubkey",
      type: "memo",
      title: "Ivan's SSH Pubkey",
      body: "追加公钥到 `authorized_keys`：https://example.test/Credentials/Public/id_ed25519.pub",
      publishDate: 2,
    });
    await seedPost({
      id: "node-runtime",
      slug: "node-runtime",
      title: "Node.js JavaScript",
      body: "Runtime notes",
      publishDate: 1,
    });

    const publicKey = await searchContent({ q: "public key", topK: 10 });
    expect(publicKey.map((result) => result.slug)).toContain("ssh-pubkey");

    const withoutAlias = await searchContent({ q: "NodeJS", topK: 10 });
    expect(withoutAlias.map((result) => result.slug)).not.toContain("node-runtime");
    const withAlias = await searchContent(
      { q: "NodeJS", topK: 10 },
      { plan: planNativeQuery("NodeJS") }
    );
    expect(withAlias.map((result) => result.slug)).toContain("node-runtime");
  });
});
