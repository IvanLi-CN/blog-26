import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { posts } from "@/lib/schema";
import { appRouter } from "@/server/router";
import { makePublicBundle } from "../../../tests/lib/playbook-fixture";

const TEST_DB_PATH = path.join(process.cwd(), "tmp/tags-router-test.sqlite");
const MIGRATIONS_PATH = path.join(process.cwd(), "drizzle");

async function seedPost(
  overrides: Partial<{
    id: string;
    slug: string;
    type: "post" | "memo";
    title: string;
    excerpt: string | null;
    body: string;
    publishDate: number;
    draft: boolean;
    public: boolean;
    tags: string | null;
  }> = {}
): Promise<void> {
  if (!db) {
    throw new Error("Database has not been initialised");
  }

  const now = Date.now();
  await db.insert(posts).values({
    id: overrides.id ?? randomUUID(),
    slug: overrides.slug ?? `slug-${randomUUID()}`,
    type: overrides.type ?? "post",
    title: overrides.title ?? "Sample",
    excerpt: overrides.excerpt ?? null,
    body: overrides.body ?? "Body",
    publishDate: overrides.publishDate ?? now,
    draft: overrides.draft ?? false,
    public: overrides.public ?? true,
    category: null,
    tags: overrides.tags ?? null,
    author: "tester",
    image: null,
    metadata: null,
    dataSource: "local",
    contentHash: randomUUID(),
    updateDate: now,
  });
}

function createCaller(isAdmin: boolean) {
  return appRouter.createCaller({
    req: new Request("http://localhost/api/trpc"),
    resHeaders: new Headers(),
    isAdmin,
  } as any);
}

describe("tagsRouter.timeline", () => {
  beforeAll(async () => {
    process.env.DB_PATH = TEST_DB_PATH;
    const testDir = path.dirname(TEST_DB_PATH);
    if (!fs.existsSync(testDir)) {
      fs.mkdirSync(testDir, { recursive: true });
    }
    if (fs.existsSync(TEST_DB_PATH)) {
      fs.rmSync(TEST_DB_PATH);
    }

    const sqlite = new Database(TEST_DB_PATH);
    const client = drizzle(sqlite);
    migrate(client, { migrationsFolder: MIGRATIONS_PATH });
    sqlite.close();

    await initializeDB(true);
  });

  afterAll(() => {
    if (fs.existsSync(TEST_DB_PATH)) {
      fs.rmSync(TEST_DB_PATH);
    }
  });

  beforeEach(async () => {
    if (!db) {
      throw new Error("Database has not been initialised");
    }
    await db.delete(posts);
  });

  it("includes exact tag and subtags, without matching lookalike prefixes", async () => {
    const baseTime = new Date("2025-01-01T00:00:00.000Z").getTime();

    await seedPost({
      id: "post-exact",
      slug: "post-exact",
      type: "post",
      publishDate: baseTime + 3000,
      tags: JSON.stringify(["Geek/SMS"]),
    });

    await seedPost({
      id: "memo-child",
      slug: "memo-child",
      type: "memo",
      title: "Child memo",
      publishDate: baseTime + 2000,
      tags: JSON.stringify(["Geek/SMS/Child"]),
    });

    await seedPost({
      id: "post-lookalike",
      slug: "post-lookalike",
      type: "post",
      publishDate: baseTime + 1000,
      tags: JSON.stringify(["Geek/SMSPlus"]),
    });

    const caller = createCaller(false);
    const res = await caller.tags.timeline({ tagPath: "Geek/SMS", limit: 50 });
    const slugs = res.items.map((it) => it.slug);

    expect(slugs).toContain("post-exact");
    expect(slugs).toContain("memo-child");
    expect(slugs).not.toContain("post-lookalike");
  });

  it("paginates stably with publishDate+id cursor (no duplicates across pages)", async () => {
    const baseTime = new Date("2025-02-02T00:00:00.000Z").getTime();

    await seedPost({
      id: "d",
      slug: "d",
      type: "post",
      publishDate: baseTime,
      tags: JSON.stringify(["Geek/SMS"]),
    });

    await seedPost({
      id: "b",
      slug: "b",
      type: "memo",
      title: "b memo",
      publishDate: baseTime + 1000,
      tags: JSON.stringify(["Geek/SMS/Child"]),
    });

    await seedPost({
      id: "c",
      slug: "c",
      type: "post",
      publishDate: baseTime + 1000,
      tags: JSON.stringify(["Geek/SMS"]),
    });

    await seedPost({
      id: "a",
      slug: "a",
      type: "post",
      publishDate: baseTime + 2000,
      tags: JSON.stringify(["Geek/SMS"]),
    });

    const caller = createCaller(false);
    const page1 = await caller.tags.timeline({ tagPath: "Geek/SMS", limit: 2 });

    expect(page1.items.map((it) => it.id)).toEqual(["a", "c"]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await caller.tags.timeline({
      tagPath: "Geek/SMS",
      limit: 2,
      cursor: page1.nextCursor,
    });

    expect(page2.items.map((it) => it.id)).toEqual(["b", "d"]);

    const allIds = [...page1.items.map((it) => it.id), ...page2.items.map((it) => it.id)];
    const uniqueIds = new Set(allIds);
    expect(uniqueIds.size).toBe(allIds.length);
  });

  it("reads stored memo tags, excludes private/draft rows, and retains projects across pages", async () => {
    const date = Date.parse("2026-01-01T00:00:00Z");
    await seedPost({
      id: "z_underscored",
      slug: "public-post",
      tags: '["React"]',
      publishDate: date,
    });
    await seedPost({
      id: "a_underscored",
      slug: "inline-memo",
      type: "memo",
      body: "A thought #React",
      tags: '["React"]',
      publishDate: date,
    });
    await seedPost({
      slug: "unstored-inline",
      type: "memo",
      body: "A thought #React",
      publishDate: date - 10,
    });
    await seedPost({ slug: "private", public: false, tags: '["React"]', publishDate: date + 10 });
    await seedPost({
      slug: "draft-memo",
      type: "memo",
      draft: true,
      body: "#React",
      tags: '["React"]',
      publishDate: date + 20,
    });
    const caller = createCaller(false);
    const first = await caller.tags.timeline({ tagPath: "React", limit: 1 });
    const second = await caller.tags.timeline({
      tagPath: "React",
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(first.items.map((item) => item.slug)).toEqual(["public-post"]);
    expect(second.items.map((item) => item.slug)).toEqual(["inline-memo"]);
    expect(second.hasMore).toBe(false);
    expect(first.projects).toHaveLength(11);
    expect(second.projects).toEqual(first.projects);
    expect(first.projects[0]).toMatchObject({
      slug: "token-ne",
      path: "/projects/token-ne",
    });
    expect(
      (await createCaller(true).tags.timeline({ tagPath: "React", limit: 50 })).items
    ).toHaveLength(4);
  });

  it("matches canonical case and punctuation without SQL wildcard semantics", async () => {
    await seedPost({ slug: "canonical", tags: '["Rust no_std"]' });
    await seedPost({ slug: "wildcard-lookalike", tags: '["Rust noXstd"]' });
    await seedPost({ slug: "case-lookalike", tags: '["rust no_std"]' });
    expect(
      (await createCaller(false).tags.timeline({ tagPath: "Rust no_std" })).items.map(
        (item) => item.slug
      )
    ).toEqual(["canonical"]);
    const projectOnly = await createCaller(false).tags.timeline({ tagPath: "I%C2%B2C" });
    expect(projectOnly.items).toEqual([]);
    expect(projectOnly.projects.map((project) => project.title)).toEqual(["IsolaRail"]);
    expect(projectOnly.hasMore).toBe(false);
  });

  it("returns Playbook tag sections from a static bundle when no snapshot is adopted", async () => {
    const bundleDir = fs.mkdtempSync(path.join(process.cwd(), "tmp/tags-playbook-bundle-"));
    const bundle = makePublicBundle();
    fs.writeFileSync(
      path.join(bundleDir, "playbook-public-manifest.json"),
      JSON.stringify(bundle.manifest)
    );
    fs.writeFileSync(path.join(bundleDir, bundle.manifest.bundle.name), bundle.archive);
    const previous = process.env.PLAYBOOK_BUNDLE_DIR;
    process.env.PLAYBOOK_BUNDLE_DIR = bundleDir;
    try {
      const caller = createCaller(false);
      const topics = await caller.tags.timeline({ tagPath: "工程", limit: 50 });
      expect(topics.topics).toEqual([
        {
          slug: "delivery",
          title: "可靠交付",
          description: expect.any(String),
        },
      ]);
      expect(topics.playbookProjects).toEqual([]);

      const projects = await caller.tags.timeline({ tagPath: "交付", limit: 50 });
      expect(projects.topics).toEqual([]);
      expect(projects.playbookProjects).toEqual([
        {
          slug: "sample-project",
          name: "Sample Project",
          description: expect.any(String),
        },
      ]);
    } finally {
      if (previous === undefined) delete process.env.PLAYBOOK_BUNDLE_DIR;
      else process.env.PLAYBOOK_BUNDLE_DIR = previous;
      fs.rmSync(bundleDir, { recursive: true, force: true });
    }
  });
});
