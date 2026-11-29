import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

/**
 * 回归 `drizzle/0040_content_slug_uniqueness.sql` 的数据修复语义（ADR 0046）。
 *
 * fixture 复刻生产的三组重复，rowid 顺序与生产一致，因此「保留最低 rowid」的规则得到
 * 与真实库相同的结果。迁移文件本身是契约：改 SQL 必须同时改这里的期望。
 */
const MIGRATION = join(process.cwd(), "drizzle/0040_content_slug_uniqueness.sql");

const OLD_MCU_ID = "Memos/20250328_MCU_IO_口保护方法.md";
const NEW_MCU_ID = "Memos/mcuio-kou3-bao3-hu4-fang1-fa3.md";
const HUO_SERVED_ID = "Memos/20231105_获取当前目录下的所有子目录.md";
const HUO_SHADOWED_ID = "Memos/20231016_获取当前目录下的所有子目录.md";
const INSTALL_SERVED_ID = "Memos/20231106_install.md";
const INSTALL_SHADOWED_ID = "Memos/20240114_install.md";

const HUO_SLUG = "huo4-qu3-dang1-qian2-mu4-lu4-xia4-de-suo3-you3-zi3-mu4-lu4";
const MCU_SLUG = "mcuio-kou3-bao3-hu4-fang1-fa3";

let root: string;
let sqlite: Database;

function insertPost(row: {
  id: string;
  slug: string;
  type?: string;
  publishDate: number;
  body?: string;
}) {
  sqlite
    .prepare(
      `INSERT INTO posts (id, slug, type, title, body, publish_date, draft, public, content_hash, source, file_path)
       VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, 'database', ?)`
    )
    .run(
      row.id,
      row.slug,
      row.type ?? "memo",
      row.id,
      row.body ?? "body",
      row.publishDate,
      `hash-${row.id}`,
      row.id
    );
}

function insertEmbedding(postId: string, slug: string) {
  sqlite
    .prepare(
      `INSERT INTO post_embeddings (id, post_id, slug, type, model_name, dim, content_hash, chunk_index, created_at, updated_at)
       VALUES (?, ?, ?, 'memo', 'test-model', 8, 'h', 0, 1, 1)`
    )
    .run(`emb-${postId}`, postId, slug);
}

function slugOf(id: string) {
  const row = sqlite.prepare("SELECT slug FROM posts WHERE id = ?").get(id) as {
    slug: string;
  } | null;
  return row?.slug ?? null;
}

function runMigration() {
  const file = readFileSync(MIGRATION, "utf8");
  for (const statement of file.split("--> statement-breakpoint")) {
    const sql = statement
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n")
      .trim();
    if (sql) sqlite.exec(sql);
  }
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "slug-migration-"));
  const path = join(root, "db.sqlite");
  const bootstrap = new Database(path);
  migrate(drizzle(bootstrap), { migrationsFolder: join(process.cwd(), "drizzle") });
  bootstrap.close();

  sqlite = new Database(path);
  // The schema already carries the index; the rehearsal must start from pre-0040 shape.
  sqlite.exec("DROP INDEX IF EXISTS posts_type_slug_unique");

  // Row order mirrors production: the served row is inserted first in each group.
  insertPost({ id: HUO_SERVED_ID, slug: HUO_SLUG, publishDate: Date.UTC(2023, 10, 5) });
  insertPost({ id: HUO_SHADOWED_ID, slug: HUO_SLUG, publishDate: Date.UTC(2023, 9, 16) });
  insertPost({ id: OLD_MCU_ID, slug: MCU_SLUG, publishDate: Date.UTC(2025, 2, 28) });
  insertPost({
    id: NEW_MCU_ID,
    slug: MCU_SLUG,
    publishDate: Date.UTC(2025, 8, 22),
    body: "* item\\\n  ![](./assets/inline-1758509260101.png)",
  });
  insertPost({ id: INSTALL_SERVED_ID, slug: "install", publishDate: Date.UTC(2023, 10, 6) });
  insertPost({ id: INSTALL_SHADOWED_ID, slug: "install", publishDate: Date.UTC(2024, 0, 14) });
  // A post may share the memo slug: the index is per type (ADR 0046).
  insertPost({
    id: "blog/install.md",
    slug: "install",
    type: "post",
    publishDate: Date.UTC(2024, 0, 1),
  });
  // Case variants must normalise, not collide.
  insertPost({ id: "Memos/Upper-Case.md", slug: "Upper-Case", publishDate: Date.UTC(2024, 1, 1) });

  insertEmbedding(INSTALL_SHADOWED_ID, "install");
  insertEmbedding(HUO_SHADOWED_ID, HUO_SLUG);
  insertEmbedding(OLD_MCU_ID, MCU_SLUG);
  insertEmbedding(NEW_MCU_ID, MCU_SLUG);

  runMigration();
});

afterAll(() => {
  sqlite.close();
  rmSync(root, { recursive: true, force: true });
});

describe("0040 content slug uniqueness migration", () => {
  test("keeps the served row's slug and renames the shadowed row", () => {
    expect(slugOf(INSTALL_SERVED_ID)).toBe("install");
    expect(slugOf(INSTALL_SHADOWED_ID)).toBe("20240114-install");
    expect(slugOf(HUO_SERVED_ID)).toBe(HUO_SLUG);
    expect(slugOf(HUO_SHADOWED_ID)).toBe(`20231016-${HUO_SLUG}`);
  });

  test("retires the superseded duplicate and lets the newer memo own the slug", () => {
    expect(slugOf(OLD_MCU_ID)).toBeNull();
    expect(slugOf(NEW_MCU_ID)).toBe(MCU_SLUG);
  });

  test("leaves no duplicate (type, slug) and no orphan or stale vector slug", () => {
    const duplicates = sqlite
      .prepare("SELECT type, slug, count(*) c FROM posts GROUP BY 1, 2 HAVING c > 1")
      .all();
    expect(duplicates).toHaveLength(0);

    const orphans = sqlite
      .prepare("SELECT count(*) c FROM post_embeddings WHERE post_id NOT IN (SELECT id FROM posts)")
      .get() as { c: number };
    expect(orphans.c).toBe(0);

    const stale = sqlite
      .prepare(
        `SELECT count(*) c FROM post_embeddings e
         JOIN posts p ON p.id = e.post_id WHERE e.slug <> p.slug`
      )
      .get() as { c: number };
    expect(stale.c).toBe(0);
  });

  test("normalises case and allows one slug per type only", () => {
    expect(slugOf("Memos/Upper-Case.md")).toBe("upper-case");
    expect(slugOf("blog/install.md")).toBe("install");

    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO posts (id, slug, type, title, body, publish_date, draft, public, content_hash, source, file_path)
           VALUES ('Memos/dup.md', 'install', 'memo', 'dup', 'b', 1, 0, 1, 'h', 'database', 'Memos/dup.md')`
        )
        .run()
    ).toThrow();
  });
});
