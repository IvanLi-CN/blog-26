import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveJobLogsBaseDir } from "@/lib/job-logger";
import { jobDefinitions } from "./definitions";

type Entry = { level: "info" | "error"; message: string; data?: Record<string, unknown> };

function collectLogs() {
  const entries: Entry[] = [];
  return {
    entries,
    log: {
      info: (message: string, data?: Record<string, unknown>) =>
        entries.push({ level: "info" as const, message, data }),
      error: (message: string, data?: Record<string, unknown>) =>
        entries.push({ level: "error" as const, message, data }),
    },
  };
}

const definition = jobDefinitions.find((job) => job.key === "tags-backfill");

function run() {
  if (!definition) throw new Error("tags-backfill job is not registered");
  return definition.run.bind(definition);
}

let directory = "";
let dbPath = "";
let backupDir = "";
let previouslyPresent: string[] = [];
let previousDbPath: string | undefined;

function seed() {
  const sqlite = new Database(dbPath);
  sqlite.exec(`CREATE TABLE posts (
    id TEXT PRIMARY KEY, slug TEXT NOT NULL, type TEXT NOT NULL, title TEXT, excerpt TEXT,
    body TEXT, tags TEXT, metadata TEXT, public INTEGER NOT NULL, draft INTEGER NOT NULL,
    archived_at INTEGER, content_hash TEXT NOT NULL, last_modified INTEGER
  )`);
  sqlite.exec(`CREATE TABLE tags (
    id TEXT PRIMARY KEY, category_key TEXT, category_title TEXT, icon TEXT, description TEXT,
    post_count INTEGER, memo_count INTEGER, created_at INTEGER, updated_at INTEGER
  )`);
  sqlite.run(
    `INSERT INTO posts (id, slug, type, title, excerpt, body, tags, metadata, public, draft,
                        archived_at, content_hash, last_modified)
     VALUES ('Memos/a.md', 'memo-a', 'memo', '标题', null, ?, '["笔记","0"]', ?, 1, 0, null, '', 1)`,
    ["想法 #笔记 与 #0 输出流", JSON.stringify({ content: "想法 #笔记 与 #0 输出流" })]
  );
  sqlite.close();
}

function readRow() {
  const sqlite = new Database(dbPath);
  try {
    return sqlite
      .query("SELECT body, tags, metadata, content_hash FROM posts WHERE id = 'Memos/a.md'")
      .get() as { body: string; tags: string; metadata: string; content_hash: string };
  } finally {
    sqlite.close();
  }
}

function backupFiles() {
  return existsSync(backupDir) ? readdirSync(backupDir) : [];
}

/**
 * 备份目录与生产共用（job 就写在那里），既有文件既不属于断言，也不归测试删除。
 */
function createdBackups() {
  return backupFiles().filter((file) => !previouslyPresent.includes(file));
}

beforeEach(() => {
  previousDbPath = process.env.DB_PATH;
  directory = mkdtempSync(path.join(tmpdir(), "tag-backfill-job-"));
  dbPath = path.join(directory, "sqlite.db");
  process.env.DB_PATH = dbPath;
  backupDir = path.join(resolveJobLogsBaseDir(), "tag-backfill");
  previouslyPresent = backupFiles();
  seed();
});

afterEach(() => {
  if (previousDbPath === undefined) delete process.env.DB_PATH;
  else process.env.DB_PATH = previousDbPath;
  for (const file of createdBackups()) rmSync(path.join(backupDir, file), { force: true });
  rmSync(directory, { recursive: true, force: true });
});

describe("tags-backfill job", () => {
  it("only reports drift when the scheduler triggers it", async () => {
    const before = readRow();
    const { log, entries } = collectLogs();

    await run()(log, { triggeredBy: "scheduler" });

    expect(readRow()).toEqual(before);
    expect(createdBackups()).toEqual([]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: "error",
      message: "tag_backfill_drift",
      data: { changedRows: 1, dropped: 1 },
    });
  });

  it("writes the rows and a backup when triggered manually", async () => {
    const { log, entries } = collectLogs();

    await run()(log, { triggeredBy: "manual" });

    const row = readRow();
    expect(JSON.parse(row.tags)).toEqual(["笔记"]);
    expect(row.content_hash).not.toBe("");
    expect(entries[0]).toMatchObject({
      level: "info",
      message: "tag_backfill_applied",
      data: { appliedRows: 1 },
    });
    const files = createdBackups();
    expect(files).toHaveLength(1);
    const backup = JSON.parse(await Bun.file(path.join(backupDir, files[0])).text()) as {
      rows: Array<{ id: string; previousTags: string[] }>;
    };
    expect(backup.rows[0]).toMatchObject({ id: "Memos/a.md", previousTags: ["笔记", "0"] });
  });

  it("stays idempotent and quiet on the second run", async () => {
    await run()(collectLogs().log, { triggeredBy: "manual" });
    const applied = readRow();

    const { log, entries } = collectLogs();
    await run()(log, { triggeredBy: "manual" });
    expect(readRow()).toEqual(applied);
    expect(entries[0]).toMatchObject({
      message: "tag_backfill_applied",
      data: { appliedRows: 0, backup: null },
    });
    expect(createdBackups()).toHaveLength(1);

    const scheduled = collectLogs();
    await run()(scheduled.log, { triggeredBy: "scheduler" });
    expect(scheduled.entries[0]).toMatchObject({
      level: "info",
      message: "tag_backfill_clean",
      data: { changedRows: 0 },
    });
  });
});
