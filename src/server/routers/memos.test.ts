import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { posts } from "@/lib/schema";
import type { TRPCContext } from "@/server/context";
import {
  buildSafeMemoResponse,
  extractTitleFromContent,
  type MemoRow,
  memosRouter,
  normalizeEscapedMilkdownMarkdown,
} from "./memos";

const baseMemo: MemoRow = {
  id: "/memos/memo-1.md",
  slug: "memo-1",
  type: "memo",
  title: "base title",
  excerpt: "base excerpt",
  body: "base body",
  createdVia: null,
  publishDate: Date.now(),
  updateDate: null,
  draft: false,
  public: true,
  archivedAt: null,
  category: null,
  tags: JSON.stringify(["t1"]),
  author: "admin@example.com",
  image: null,
  metadata: JSON.stringify({
    attachments: [{ filename: "old.png", path: "/old.png", isImage: true }],
  }),
  dataSource: "local",
  contentHash: "hash",
  lastModified: Date.now(),
  source: "local",
  filePath: "/memos/memo-1.md",
};

describe("buildSafeMemoResponse", () => {
  it("falls back to input attachments and tags when metadata parsing fails", () => {
    const memo: MemoRow = {
      ...baseMemo,
      metadata: "{not-json",
      tags: "{bad json",
    };
    const now = new Date("2025-01-02T03:04:05.000Z");
    const attachments = [{ filename: "new.png", path: "/api/files/local/new.png", isImage: true }];

    const res = buildSafeMemoResponse(memo, {
      inputAttachments: attachments,
      inputTags: ["fallback-tag"],
      fallbackContent: "fallback content",
      fallbackTitle: "fallback title",
      now,
    });

    expect(res.attachments).toEqual(attachments);
    expect(res.tags).toEqual(["fallback-tag"]);
    expect(res.publishedAt).toBeTruthy();
    expect(res.updatedAt).toBeTruthy();
  });

  it("returns degraded timestamps when forced and keeps memo content", () => {
    const memo: MemoRow = {
      ...baseMemo,
      publishDate: null as unknown as number,
      updateDate: null,
      lastModified: null as unknown as number,
    };
    const now = new Date("2025-05-06T07:08:09.000Z");

    const res = buildSafeMemoResponse(memo, {
      inputAttachments: [],
      inputTags: [],
      fallbackContent: "degrade content",
      fallbackTitle: "degrade title",
      faultDegrade: true,
      now,
    });

    expect(res.publishedAt).toBe(now.toISOString());
    expect(res.updatedAt).toBe(now.toISOString());
    expect(res.timeDisplaySource).toBe("unknown");
    expect(res.content).toBe(baseMemo.body);
  });
});

describe("normalizeEscapedMilkdownMarkdown", () => {
  it("unescapes leading heading and list markers emitted by the quick memo editor", () => {
    const input = [
      "\\# Escaped heading",
      "",
      "\\* item one",
      "  \\- item two",
      "\\1. item three",
      "\\> quoted",
    ].join("\n");

    expect(normalizeEscapedMilkdownMarkdown(input)).toBe(
      ["# Escaped heading", "", "* item one", "  - item two", "1. item three", "> quoted"].join(
        "\n"
      )
    );
  });
});

describe("memos router archive visibility", () => {
  const environment = {
    DB_PATH: process.env.DB_PATH,
    LOCAL_CONTENT_BASE_PATH: process.env.LOCAL_CONTENT_BASE_PATH,
  };
  let root: string;

  function caller(isAdmin: boolean) {
    const context: TRPCContext = {
      req: new Request("http://localhost/api/trpc"),
      resHeaders: new Headers(),
      isAdmin,
    };
    return memosRouter.createCaller(context);
  }

  function memo(input: { id: string; slug: string; archivedAt?: number | null }) {
    const now = Date.now();
    return {
      id: input.id,
      slug: input.slug,
      type: "memo",
      title: `Title ${input.slug}`,
      excerpt: `Excerpt ${input.slug}`,
      body: `Body ${input.slug}`,
      publishDate: now,
      updateDate: now,
      draft: false,
      public: true,
      archivedAt: input.archivedAt ?? null,
      category: null,
      tags: "[]",
      author: "admin@example.com",
      image: null,
      metadata: null,
      dataSource: "local",
      contentHash: `hash-${input.id}`,
      lastModified: now,
      source: "local",
      filePath: `Memos/${input.slug}.md`,
    };
  }

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "memos-router-"));
    process.env.DB_PATH = join(root, "db.sqlite");
    process.env.LOCAL_CONTENT_BASE_PATH = join(root, "local");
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
        memo({ id: "memo-active", slug: "active-memo" }),
        memo({ id: "memo-archived", slug: "archived-memo", archivedAt: Date.now() }),
      ]);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("keeps archived memos out of the public list even when includeArchived is requested", async () => {
    const defaultList = await caller(false).list({ limit: 10 });
    expect(defaultList.memos.map((item) => item.slug)).toEqual(["active-memo"]);

    const requested = await caller(false).list({ limit: 10, includeArchived: true });
    expect(requested.memos.map((item) => item.slug)).toEqual(["active-memo"]);
  });

  it("lets an admin include archived memos while hiding them by default", async () => {
    const defaultList = await caller(true).list({ limit: 10 });
    expect(defaultList.memos.map((item) => item.slug)).toEqual(["active-memo"]);

    const included = await caller(true).list({ limit: 10, includeArchived: true });
    expect(included.memos.map((item) => item.slug).sort()).toEqual([
      "active-memo",
      "archived-memo",
    ]);
  });

  it("rejects public reads of archived memos but allows the admin view", async () => {
    await expect(caller(false).bySlug({ slug: "archived-memo" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    const adminView = await caller(true).bySlug({ slug: "archived-memo" });
    expect(adminView.slug).toBe("archived-memo");
    expect(adminView.isPublic).toBe(true);
  });

  it("writes merged tags into the memo file so a rescan cannot restore a deleted tag", async () => {
    await db.insert(posts).values({
      ...memo({ id: "memo-tags", slug: "tags-memo" }),
      body: "正文 #正文标签",
      tags: JSON.stringify(["正文标签", "手工标签"]),
      metadata: null,
    });

    const adminCaller = memosRouter.createCaller({
      req: new Request("http://localhost/api/trpc"),
      resHeaders: new Headers(),
      isAdmin: true,
      user: { id: "admin-memo", nickname: "Admin", email: "admin@example.com" },
    });
    await adminCaller.update({
      id: "memo-tags",
      content: "正文",
      tags: ["正文标签", "手工标签"],
      isPublic: true,
      attachments: [],
    });

    const row = db.select().from(posts).where(eq(posts.id, "memo-tags")).get();
    expect(JSON.parse(row?.tags ?? "[]")).toEqual(["手工标签"]);

    const written = await readFile(join(root, "local", "Memos/tags-memo.md"), "utf-8");
    expect(written).toContain("手工标签");
    expect(written).not.toContain("正文标签");
  });
});

describe("extractTitleFromContent", () => {
  it("derives a plain title from a Markdown link line", () => {
    expect(
      extractTitleFromContent("[https://example.com/](https://example.com/keys)\n\nBody")
    ).toBe("https://example.com/");
  });

  it("keeps a plain title", () => {
    expect(extractTitleFromContent("周末复盘\n\nBody")).toBe("周末复盘");
  });
});
