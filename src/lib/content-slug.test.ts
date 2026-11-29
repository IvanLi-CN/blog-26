import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { canonicalizeSlug, claimSlug, SlugConflictError, slugSuffix } from "@/lib/content-slug";
import { db, initializeDB } from "@/lib/db";
import { posts } from "@/lib/schema";

const prior = { DB_PATH: process.env.DB_PATH };

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "content-slug-"));
  process.env.DB_PATH = join(root, "app.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: join(process.cwd(), "drizzle") });
  sqlite.close();
  await initializeDB(true);
});

afterAll(() => {
  if (prior.DB_PATH === undefined) delete process.env.DB_PATH;
  else process.env.DB_PATH = prior.DB_PATH;
});

async function seed(id: string, slug: string, type = "memo") {
  await db.insert(posts).values({
    id,
    slug,
    type,
    title: id,
    body: "body",
    publishDate: Date.now(),
    contentHash: `hash-${id}`,
    filePath: id,
  });
}

describe("canonicalizeSlug", () => {
  test("memo 的不透明标识只做小写，逐字节保留尾随 - 与 _", () => {
    expect(canonicalizeSlug("ABCD123_", "memo")).toBe("abcd123_");
    expect(canonicalizeSlug("uEjDtK1-", "memo")).toBe("uejdtk1-");
  });

  test("标题形态走 limax 规范化", () => {
    expect(canonicalizeSlug("Install With Brew", "memo")).toBe("install-with-brew");
    expect(canonicalizeSlug("20240114_install", "memo")).toBe("20240114_install");
  });

  test("空值返回空串，由调用方兜底", () => {
    expect(canonicalizeSlug("   ")).toBe("");
  });
});

describe("claimSlug", () => {
  test("空位时直接使用提议值", async () => {
    await db.delete(posts);
    await seed("Memos/a.md", "install");
    expect(claimSlug(db, { type: "memo", base: "react-notes", contentId: "Memos/b.md" })).toBe(
      "react-notes"
    );
  });

  test("被占用时追加由内容 id 决定的哈希后缀，且同一 id 幂等", async () => {
    await db.delete(posts);
    await seed("Memos/a.md", "install");
    const first = claimSlug(db, { type: "memo", base: "install", contentId: "Memos/b.md" });
    const second = claimSlug(db, { type: "memo", base: "install", contentId: "Memos/b.md" });
    expect(first).toBe(`install-${slugSuffix("Memos/b.md")}`);
    expect(second).toBe(first);
  });

  test("同一内容再次认领自己的 slug 返回原值", async () => {
    await db.delete(posts);
    await seed("Memos/a.md", "install");
    expect(claimSlug(db, { type: "memo", base: "install", contentId: "Memos/a.md" })).toBe(
      "install"
    );
  });

  test("不同类型可以共用同一 slug", async () => {
    await db.delete(posts);
    await seed("Memos/a.md", "install", "memo");
    expect(claimSlug(db, { type: "post", base: "install", contentId: "post-1" })).toBe("install");
  });

  test("onConflict=reject 时直接失败而不改名", async () => {
    await db.delete(posts);
    await seed("Memos/a.md", "install");
    expect(() =>
      claimSlug(db, {
        type: "memo",
        base: "install",
        contentId: "Memos/b.md",
        onConflict: "reject",
      })
    ).toThrow(SlugConflictError);
  });

  test("ordinal 策略按递增后缀消解冲突", async () => {
    await db.delete(posts);
    await seed("blog/a.md", "hello", "post");
    await seed("blog/b.md", "hello-2", "post");
    expect(
      claimSlug(db, { type: "post", base: "hello", contentId: "post-9", suffix: "ordinal" })
    ).toBe("hello-3");
  });
});

describe("(type, slug) 唯一约束", () => {
  test("同类型重复 slug 的插入被拒绝", async () => {
    await db.delete(posts);
    await seed("Memos/a.md", "dup");
    await expect(seed("Memos/b.md", "dup")).rejects.toThrow();
    const rows = await db.select().from(posts).where(eq(posts.slug, "dup"));
    expect(rows).toHaveLength(1);
  });
});
