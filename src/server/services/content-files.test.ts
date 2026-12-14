import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import {
  contentFileRefs,
  contentFiles,
  contentMedia,
  dataMigrations,
  playbookContentObjects,
  posts,
} from "@/lib/schema";
import { runContentFileGc } from "./content-file-gc";
import {
  prepareContentFileRefs,
  rebuildContentFileRefs,
  replacePlaybookFileRefs,
  syncContentFileRefsForContent,
  writeContentMediaManifest,
} from "./content-file-index";
import {
  backfillContentFiles,
  CONTENT_FILE_DATA_MIGRATION_ID,
  runContentFileDataMigration,
} from "./content-file-migration";
import {
  ContentFileError,
  contentStoragePath,
  deleteContentFile,
  ensureContentFile,
  readContentFileBytes,
  readContentFileRecord,
  recordExistingContentFileSync,
  resolveLegacyContentPath,
  sha256Hex,
} from "./content-files";
import { loadContentRepoEntries } from "./content-repo-sync";
import { uploadMedia } from "./media-tool-service";

const environment = { ...process.env };
let root: string;

function postFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-a",
    slug: "post-a",
    type: "post",
    title: "Post A",
    body: "![pic](./assets/pic.png)",
    publishDate: 1,
    draft: false,
    public: true,
    contentHash: "hash-a",
    dataSource: "database",
    source: "database",
    filePath: "blog/post-a.md",
    ...overrides,
  };
}

function writeContentFile(relative: string, bytes: string) {
  const absolute = join(root, "local", relative);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, bytes);
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "content-files-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.LOCAL_CONTENT_BASE_PATH = join(root, "local");
  process.env.LOCAL_BLOG_PATH = "/blog";
  process.env.LOCAL_PROJECTS_PATH = "/projects";
  process.env.LOCAL_MEMOS_PATH = "/Memos";
  process.env.CONTENT_SOURCES = "local";
  process.env.CONTENT_BLOB_ROOT = join(root, "blobs");
  process.env.MEDIA_UPLOAD_DIR = join(root, "uploads");
  mkdirSync(process.env.LOCAL_CONTENT_BASE_PATH, { recursive: true });
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(contentFileRefs);
  await db.delete(contentFiles);
  await db.delete(contentMedia);
  await db.delete(dataMigrations);
  await db.delete(posts);
  await db.delete(playbookContentObjects);
  rmSync(join(root, "local"), { recursive: true, force: true });
  rmSync(join(root, "blobs"), { recursive: true, force: true });
  rmSync(join(root, "playbook-media"), { recursive: true, force: true });
  rmSync(join(root, "uploads"), { recursive: true, force: true });
  mkdirSync(join(root, "local"), { recursive: true });
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

describe("immutable content files", () => {
  test("deduplicates bytes and repairs a missing blob", async () => {
    const bytes = new TextEncoder().encode("same-bytes");
    const first = await ensureContentFile({ bytes, mime: "image/png" });
    const second = await ensureContentFile({ bytes, mime: "image/png" });

    expect(second.sha256).toBe(first.sha256);
    expect(db.select().from(contentFiles).all()).toHaveLength(1);
    expect(await readContentFileBytes(first.sha256)).toEqual(bytes);

    rmSync(join(root, "blobs", first.storageKey), { force: true });
    const repaired = await ensureContentFile({ bytes, mime: "image/png" });
    expect(repaired.sha256).toBe(first.sha256);
    expect(await readContentFileBytes(first.sha256)).toEqual(bytes);
  });

  test("refuses to delete a file that a content reference still pins", async () => {
    const bytes = new TextEncoder().encode("referenced");
    const record = await ensureContentFile({ bytes, mime: "image/png" });
    await db.insert(posts).values(postFixture({ body: "![pic](./assets/pic.png)" }));
    writeContentFile("blog/assets/pic.png", "referenced");
    await syncContentFileRefsForContent("post-a");
    const blob = join(root, "blobs", record.storageKey);
    expect(existsSync(blob)).toBe(true);

    await expect(deleteContentFile(record.sha256)).rejects.toBeInstanceOf(ContentFileError);
    expect(existsSync(blob)).toBe(true);

    await db.delete(contentFileRefs);
    await deleteContentFile(record.sha256);
    expect(db.select().from(contentFiles).all()).toHaveLength(0);
    expect(existsSync(blob)).toBe(false);
  });

  test("rejects unsafe storage and legacy paths", () => {
    expect(() => contentStoragePath("../escape", "blob")).toThrow(ContentFileError);
    expect(() => resolveLegacyContentPath("blog/../../etc/passwd")).toThrow(ContentFileError);
  });

  test("rejects a tampered blob on read", async () => {
    const bytes = new TextEncoder().encode("integrity");
    const record = await ensureContentFile({ bytes, mime: "image/png" });
    writeFileSync(join(root, "blobs", record.storageKey), "tampered");
    await expect(readContentFileBytes(record.sha256)).rejects.toMatchObject({
      code: "INTEGRITY",
    });
  });

  test("upgrades an existing content record when an upload reuses its bytes", async () => {
    const bytes = new TextEncoder().encode("shared-upload");
    await ensureContentFile({ bytes, mime: "image/png" });
    const upload = await ensureContentFile({
      bytes,
      mime: "image/png",
      retentionClass: "upload-library",
    });
    expect(upload.retentionClass).toBe("upload-library");
    expect(db.select().from(contentFiles).all()).toHaveLength(1);
  });

  test("keeps upload-library when a content write inserts the same bytes concurrently", async () => {
    const bytes = new TextEncoder().encode("concurrent-retention");
    await Promise.all([
      ensureContentFile({ bytes, retentionClass: "upload-library" }),
      ensureContentFile({ bytes, retentionClass: "content" }),
    ]);
    const record = db.select().from(contentFiles).all()[0];
    expect(record?.retentionClass).toBe("upload-library");

    // A later content write never downgrades the stored class.
    const content = await ensureContentFile({ bytes, retentionClass: "content" });
    expect(content.retentionClass).toBe("upload-library");
  });

  test("refuses to delete an upload-library record", async () => {
    const bytes = new TextEncoder().encode("retained-upload");
    const record = await ensureContentFile({
      bytes,
      mime: "image/png",
      retentionClass: "upload-library",
    });
    await expect(deleteContentFile(record.sha256)).rejects.toBeInstanceOf(ContentFileError);
    expect(readContentFileRecord(record.sha256)).not.toBeNull();
    expect(existsSync(join(root, "blobs", record.storageKey))).toBe(true);
  });

  test("refuses to delete a file newer than the cutoff", async () => {
    const record = await ensureContentFile({ bytes: new TextEncoder().encode("fresh-cutoff") });
    const blob = join(root, "blobs", record.storageKey);
    await expect(
      deleteContentFile(record.sha256, { createdBefore: Date.now() - 60_000 })
    ).rejects.toBeInstanceOf(ContentFileError);
    expect(readContentFileRecord(record.sha256)).not.toBeNull();
    expect(existsSync(blob)).toBe(true);
  });

  test("promotes a Playbook-backed record to the canonical blob store", async () => {
    const bytes = new TextEncoder().encode("playbook-shared");
    const sha256 = sha256Hex(bytes);
    const media = `topic/a/${sha256}`;
    const absolute = join(root, "playbook-media", media);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, bytes);
    recordExistingContentFileSync({ bytes, storageKey: media, storageClass: "playbook-legacy" });

    const promoted = await ensureContentFile({ bytes });
    expect(promoted.storageClass).toBe("blob");
    rmSync(absolute, { force: true });
    expect(await readContentFileBytes(sha256)).toEqual(bytes);
  });
});

describe("content media manifests and refs", () => {
  test("ignores published public asset URLs in memo attachments", async () => {
    await db.insert(posts).values(
      postFixture({
        id: "memo-a",
        type: "memo",
        filePath: "Memos/memo-a.md",
        body: "",
        metadata: JSON.stringify({
          attachments: [
            {
              path: "../api/public/assets/memo/62570257-c8d8-4d55-b034-3de3c73a311c/9b8d6f41/wm-b-v2/content.webp",
              filename: "content.webp",
            },
          ],
        }),
      })
    );

    const report = await syncContentFileRefsForContent("memo-a");
    expect(report.entries).toBe(0);
    expect(db.select().from(contentFileRefs).all()).toHaveLength(0);
  });

  test("pins a path to its sha and keeps the old sha when the path is overwritten", async () => {
    await db.insert(posts).values(postFixture());
    writeContentFile("blog/assets/pic.png", "first-bytes");
    const firstReport = await syncContentFileRefsForContent("post-a");
    const firstSha = sha256Hex(new TextEncoder().encode("first-bytes"));

    expect(firstReport.unresolved).toEqual([]);
    expect(firstReport.resolved).toBe(1);
    const ref = db.select().from(contentFileRefs).all()[0];
    expect(ref).toMatchObject({
      contentKind: "post",
      contentId: "post-a",
      role: "content",
      path: "blog/assets/pic.png",
      sha256: firstSha,
    });
    const row = db.select().from(posts).where(eq(posts.id, "post-a")).get();
    expect(JSON.parse(row?.metadata ?? "{}").media).toHaveLength(1);

    writeContentFile("blog/assets/pic.png", "second-bytes");
    await syncContentFileRefsForContent("post-a");
    const unchanged = db.select().from(contentFileRefs).all()[0];
    expect(unchanged?.sha256).toBe(firstSha);

    await db
      .update(posts)
      .set({ body: "![pic](./assets/other.png)" })
      .where(eq(posts.id, "post-a"));
    writeContentFile("blog/assets/other.png", "third-bytes");
    await syncContentFileRefsForContent("post-a");
    const replaced = db.select().from(contentFileRefs).all();
    expect(replaced.map((entry) => entry.path)).toEqual(["blog/assets/other.png"]);
    expect(replaced[0]?.sha256).toBe(sha256Hex(new TextEncoder().encode("third-bytes")));
  });

  test("records an unresolved reference without inventing a file", async () => {
    await db.insert(posts).values(postFixture({ body: "![missing](./assets/missing.png)" }));
    const report = await syncContentFileRefsForContent("post-a");

    expect(report.unresolved).toEqual(["blog/assets/missing.png"]);
    const ref = db.select().from(contentFileRefs).all()[0];
    expect(ref?.sha256).toBeNull();
    expect(db.select().from(contentFiles).all()).toHaveLength(0);
  });

  test("collects HTML media targets alongside Markdown links", async () => {
    await db.insert(posts).values(
      postFixture({
        body: '<figure><img src="./assets/html.png" alt="html"><video src="./assets/clip.mp4" poster="./assets/poster.png"></video></figure>',
      })
    );
    writeContentFile("blog/assets/html.png", "html-bytes");
    writeContentFile("blog/assets/clip.mp4", "video-bytes");
    writeContentFile("blog/assets/poster.png", "poster-bytes");

    const report = await syncContentFileRefsForContent("post-a");
    expect(report.unresolved).toEqual([]);
    expect(
      db
        .select()
        .from(contentFileRefs)
        .all()
        .map((ref) => ref.path)
        .sort()
    ).toEqual(["blog/assets/clip.mp4", "blog/assets/html.png", "blog/assets/poster.png"]);
  });

  test("normalizes repin paths before comparing them", async () => {
    await db.insert(posts).values(postFixture());
    writeContentFile("blog/assets/pic.png", "before");
    await syncContentFileRefsForContent("post-a");
    writeContentFile("blog/assets/pic.png", "after");

    await syncContentFileRefsForContent("post-a", {
      repinPaths: new Set(["./blog/assets/pic.png"]),
    });
    expect(db.select().from(contentFileRefs).all()[0]?.sha256).toBe(
      sha256Hex(new TextEncoder().encode("after"))
    );
  });

  test("pins memo attachments and shares one file record across paths", async () => {
    const bytes = "attachment-bytes";
    writeContentFile("Memos/assets/a.pdf", bytes);
    writeContentFile("Memos/assets/b.pdf", bytes);
    await db.insert(posts).values([
      postFixture({
        id: "memo-a",
        slug: "memo-a",
        type: "memo",
        title: "Memo A",
        body: "",
        filePath: "Memos/memo-a.md",
        metadata: JSON.stringify({ attachments: [{ path: "./assets/a.pdf", filename: "a.pdf" }] }),
      }),
      postFixture({
        id: "memo-b",
        slug: "memo-b",
        type: "memo",
        title: "Memo B",
        body: "",
        filePath: "Memos/memo-b.md",
        metadata: JSON.stringify({ attachments: [{ path: "./assets/b.pdf", filename: "b.pdf" }] }),
      }),
    ]);

    await syncContentFileRefsForContent("memo-a");
    await syncContentFileRefsForContent("memo-b");

    const refs = db.select().from(contentFileRefs).all();
    expect(refs).toHaveLength(2);
    expect(new Set(refs.map((ref) => ref.sha256)).size).toBe(1);
    expect(db.select().from(contentFiles).all()).toHaveLength(1);
  });

  test("rebuilds refs from manifests without reading path bytes", async () => {
    await db.insert(posts).values(postFixture());
    writeContentFile("blog/assets/pic.png", "manifest-bytes");
    await syncContentFileRefsForContent("post-a");
    const before = db.select().from(contentFileRefs).all();

    rmSync(join(root, "local", "blog", "assets", "pic.png"), { force: true });
    await db.delete(contentFileRefs);
    const report = rebuildContentFileRefs();

    expect(report.missingFiles).toEqual([]);
    expect(report.entries).toBe(1);
    const strip = (rows: Array<{ indexedAt: number }>) =>
      rows.map(({ indexedAt: _indexedAt, ...rest }) => rest);
    expect(strip(db.select().from(contentFileRefs).all())).toEqual(strip(before));
  });

  test("rebuild dry run reports the plan without touching the index", async () => {
    await db.insert(posts).values(postFixture());
    writeContentFile("blog/assets/pic.png", "dry-run-bytes");
    await syncContentFileRefsForContent("post-a");
    await db.delete(contentFileRefs);

    const preview = rebuildContentFileRefs({ dryRun: true });
    expect(preview.dryRun).toBe(true);
    expect(preview.contents).toBe(1);
    expect(preview.entries).toBe(1);
    expect(db.select().from(contentFileRefs).all()).toHaveLength(0);

    const applied = rebuildContentFileRefs();
    expect(applied.dryRun).toBe(false);
    expect(db.select().from(contentFileRefs).all()).toHaveLength(1);
  });

  test("rebuild removes stale content refs and accepts custom content kinds", async () => {
    await db.insert(posts).values(postFixture({ id: "page-a", type: "page" }));
    writeContentFile("blog/assets/pic.png", "page-bytes");
    await syncContentFileRefsForContent("page-a");
    expect(db.select().from(contentFileRefs).all()).toHaveLength(1);

    await db.delete(posts).where(eq(posts.id, "page-a"));
    const report = rebuildContentFileRefs();
    expect(report.entries).toBe(0);
    expect(db.select().from(contentFileRefs).all()).toHaveLength(0);
  });

  test("repins a replaced path only when explicitly requested", async () => {
    await db.insert(posts).values(postFixture());
    writeContentFile("blog/assets/pic.png", "before");
    await syncContentFileRefsForContent("post-a");
    const first = db.select().from(contentFileRefs).all()[0]?.sha256;

    writeContentFile("blog/assets/pic.png", "after");
    await syncContentFileRefsForContent("post-a", {
      repinPaths: new Set(["blog/assets/pic.png"]),
    });
    const next = db.select().from(contentFileRefs).all()[0]?.sha256;
    expect(next).not.toBe(first);
    expect(next).toBe(sha256Hex(new TextEncoder().encode("after")));
  });

  test("keeps a previous pin when the incoming row omits its media manifest", async () => {
    await db.insert(posts).values(postFixture());
    writeContentFile("blog/assets/pic.png", "pinned");
    const first = await syncContentFileRefsForContent("post-a");
    expect(first.resolved).toBe(1);
    const row = db.select().from(posts).where(eq(posts.id, "post-a")).get();
    if (!row) throw new Error("post fixture missing");
    const prepared = await prepareContentFileRefs(
      { ...row, metadata: JSON.stringify({ content: "no media" }) },
      { previousMetadata: row?.metadata }
    );
    expect(prepared.entries[0]?.sha256).toBe(sha256Hex(new TextEncoder().encode("pinned")));
  });
});

describe("content file garbage collection", () => {
  test("keeps pinned, retained and revision roots and deletes only orphans", async () => {
    const referenced = await ensureContentFile({ bytes: new TextEncoder().encode("referenced") });
    const orphan = await ensureContentFile({ bytes: new TextEncoder().encode("orphan") });
    const retained = await ensureContentFile({
      bytes: new TextEncoder().encode("retained"),
      retentionClass: "upload-library",
    });
    const revisionRoot = await ensureContentFile({ bytes: new TextEncoder().encode("revision") });
    await db.insert(posts).values(postFixture({ body: "![pic](./assets/pic.png)" }));
    writeContentFile("blog/assets/pic.png", "referenced");
    await syncContentFileRefsForContent("post-a");

    const now = Date.now() + 2 * 24 * 60 * 60 * 1000;
    const dry = await runContentFileGc({
      now,
      graceMs: 1,
      revisionRoots: [revisionRoot.sha256],
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.candidates.map((candidate) => candidate.sha256)).toEqual([orphan.sha256]);
    expect(readContentFileRecord(orphan.sha256)).not.toBeNull();

    const applied = await runContentFileGc({
      dryRun: false,
      now,
      graceMs: 1,
      revisionRoots: [revisionRoot.sha256],
    });
    expect(applied.deleted.map((candidate) => candidate.sha256)).toEqual([orphan.sha256]);
    expect(readContentFileRecord(orphan.sha256)).toBeNull();
    expect(readContentFileRecord(referenced.sha256)).not.toBeNull();
    expect(readContentFileRecord(retained.sha256)).not.toBeNull();
    expect(readContentFileRecord(revisionRoot.sha256)).not.toBeNull();
  });

  test("keeps files inside the upload grace window", async () => {
    const fresh = await ensureContentFile({ bytes: new TextEncoder().encode("fresh") });
    const report = await runContentFileGc({ now: Date.now(), graceMs: 24 * 60 * 60 * 1000 });
    expect(report.candidates).toEqual([]);
    expect(readContentFileRecord(fresh.sha256)).not.toBeNull();
  });

  test("sweeps blobs no record names and tombstones whose record is gone", async () => {
    const live = await ensureContentFile({ bytes: new TextEncoder().encode("live-blob") });
    const livePath = join(root, "blobs", live.storageKey);
    const strayKey = "zz/stray-bytes";
    const strayPath = join(root, "blobs", strayKey);
    mkdirSync(dirname(strayPath), { recursive: true });
    writeFileSync(strayPath, "stray");
    const orphanTombstone = `${strayPath}.deleting-1-2`;
    writeFileSync(orphanTombstone, "tomb");
    const kept = await ensureContentFile({ bytes: new TextEncoder().encode("kept-blob") });
    const keptTombstone = `${join(root, "blobs", kept.storageKey)}.deleting-3-4`;
    writeFileSync(keptTombstone, "recoverable");
    const past = new Date(Date.now() - 48 * 60 * 60 * 1000);
    for (const path of [strayPath, orphanTombstone, keptTombstone]) utimesSync(path, past, past);
    const freshStray = join(root, "blobs", "zz/fresh-bytes");
    writeFileSync(freshStray, "fresh");

    const now = Date.now();
    const graceMs = 60 * 60 * 1000;
    const dry = await runContentFileGc({ now, graceMs });
    expect(dry.orphanBlobs.map((blob) => blob.storageKey).sort()).toEqual([
      strayKey,
      `${strayKey}.deleting-1-2`,
    ]);
    expect(existsSync(strayPath)).toBe(true);

    await runContentFileGc({ dryRun: false, now, graceMs });
    expect(existsSync(strayPath)).toBe(false);
    expect(existsSync(orphanTombstone)).toBe(false);
    // The record still exists, so the tombstone holds the last copy.
    expect(existsSync(keptTombstone)).toBe(true);
    expect(existsSync(livePath)).toBe(true);
    expect(existsSync(freshStray)).toBe(true);
  });
});

describe("playbook file refs", () => {
  test("survives a content ref rebuild", () => {
    const bytes = new TextEncoder().encode("playbook-bin");
    const sha256 = sha256Hex(bytes);
    const media = `topic/a/${sha256}`;
    const absolute = join(root, "playbook-media", media);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, bytes);

    recordExistingContentFileSync({
      bytes,
      storageKey: media,
      storageClass: "playbook-legacy",
    });
    replacePlaybookFileRefs({
      contentKind: "playbook_topic",
      contentId: "topic:a",
      entries: [{ path: media, sha256 }],
    });

    rebuildContentFileRefs();
    const refs = db
      .select()
      .from(contentFileRefs)
      .where(eq(contentFileRefs.contentKind, "playbook_topic"))
      .all();
    expect(refs).toHaveLength(1);
    expect(refs[0]?.sha256).toBe(sha256);
  });
});

describe("upload file records", () => {
  test("stores an upload-library record and writes the configured directory", async () => {
    const result = await uploadMedia({
      filename: "cover.png",
      content: Buffer.from("upload-bytes").toString("base64"),
      contentType: "image/png",
    });
    const record = readContentFileRecord(result.sha256);
    expect(record?.retentionClass).toBe("upload-library");
    expect(record?.mime).toBe("image/png");
    expect(existsSync(join(root, "uploads", result.filename))).toBe(true);
  });
});

describe("legacy media backfill", () => {
  test("creates file records and content refs from content_media", async () => {
    const bytes = new TextEncoder().encode("legacy-bytes");
    await db.insert(contentMedia).values({
      path: "blog/assets/legacy.png",
      sha256: sha256Hex(bytes),
      bytes: bytes.byteLength,
      mime: "image/png",
      updatedAt: Date.now(),
    });
    writeContentFile("blog/assets/legacy.png", "legacy-bytes");
    await db.insert(posts).values(postFixture({ body: "![legacy](./assets/legacy.png)" }));

    const report = await backfillContentFiles({ apply: true });
    expect(report.issues).toEqual([]);
    expect(report.fileRecords).toBe(1);
    expect(report.manifests).toBe(1);
    expect(db.select().from(contentFileRefs).all()).toHaveLength(1);
  });

  test("registers playbook media and its resource ref", async () => {
    const bytes = new TextEncoder().encode("legacy-playbook");
    const sha256 = sha256Hex(bytes);
    const media = `topic/a/${sha256}`;
    const absolute = join(root, "playbook-media", media);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, bytes);
    await db.insert(contentMedia).values({
      path: media,
      sha256,
      bytes: bytes.byteLength,
      mime: null,
      updatedAt: Date.now(),
    });
    await db.insert(playbookContentObjects).values({
      key: "topic:a",
      kind: "topic",
      slug: "a",
      path: "topics/a.md",
      contentHash: "hash",
      revision: 1,
      payload: JSON.stringify({
        version: 3,
        files: [{ media, sha256 }],
        artifacts: [],
        objects: [],
      }),
      updatedAt: Date.now(),
    });

    const report = await backfillContentFiles({ apply: true });
    expect(report.playbookRefs).toBe(1);
    const refs = db
      .select()
      .from(contentFileRefs)
      .where(eq(contentFileRefs.contentKind, "playbook_topic"))
      .all();
    expect(refs[0]?.contentId).toBe("topic:a");
  });

  test("keeps a mismatched path unpinned without dropping sibling refs", async () => {
    await db.insert(contentMedia).values({
      path: "blog/assets/mismatch.png",
      sha256: "0".repeat(64),
      bytes: 1,
      mime: "image/png",
      updatedAt: Date.now(),
    });
    writeContentFile("blog/assets/mismatch.png", "actual-bytes");
    await db.insert(posts).values(postFixture({ body: "![mismatch](./assets/mismatch.png)" }));

    const report = await backfillContentFiles({ apply: true });
    expect(report.issues[0]?.reason).toBe("mismatch");
    expect(db.select().from(contentFiles).all()).toHaveLength(0);
    const refs = db.select().from(contentFileRefs).all();
    expect(refs).toHaveLength(1);
    expect(refs[0]?.sha256).toBeNull();
  });

  test("rebuilds every resource ref for a multi-file playbook object", async () => {
    const files = ["legacy-playbook-a", "legacy-playbook-b"].map((value) => {
      const bytes = new TextEncoder().encode(value);
      return { bytes, sha256: sha256Hex(bytes), media: `topic/a/${sha256Hex(bytes)}` };
    });
    for (const file of files) {
      const absolute = join(root, "playbook-media", file.media);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, file.bytes);
      await db.insert(contentMedia).values({
        path: file.media,
        sha256: file.sha256,
        bytes: file.bytes.byteLength,
        mime: null,
        updatedAt: Date.now(),
      });
    }
    await db.insert(playbookContentObjects).values({
      key: "topic:a",
      kind: "topic",
      slug: "a",
      path: "topics/a.md",
      contentHash: "hash",
      revision: 1,
      payload: JSON.stringify({
        version: 3,
        files: files.map((file) => ({ media: file.media, sha256: file.sha256 })),
        artifacts: [],
        objects: [],
      }),
      updatedAt: Date.now(),
    });

    const report = await backfillContentFiles({ apply: true });
    expect(report.playbookRefs).toBe(2);
    expect(
      db
        .select()
        .from(contentFileRefs)
        .where(eq(contentFileRefs.contentKind, "playbook_topic"))
        .all()
    ).toHaveLength(2);
  });

  test("deduplicates byte-identical playbook payload entries", async () => {
    const bytes = new TextEncoder().encode("duplicate-playbook");
    const sha256 = sha256Hex(bytes);
    const media = `topic/a/${sha256}`;
    const absolute = join(root, "playbook-media", media);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, bytes);
    await db.insert(contentMedia).values({
      path: media,
      sha256,
      bytes: bytes.byteLength,
      mime: null,
      updatedAt: Date.now(),
    });
    await db.insert(playbookContentObjects).values({
      key: "topic:a",
      kind: "topic",
      slug: "a",
      path: "topics/a.md",
      contentHash: "hash",
      revision: 1,
      payload: JSON.stringify({
        version: 3,
        files: [
          { media, sha256, path: "a.bin" },
          { media, sha256, path: "b.bin" },
        ],
        artifacts: [],
        objects: [],
      }),
      updatedAt: Date.now(),
    });

    const report = await backfillContentFiles({ apply: true });
    expect(report.playbookRefs).toBe(1);
    expect(
      db
        .select()
        .from(contentFileRefs)
        .where(eq(contentFileRefs.contentKind, "playbook_topic"))
        .all()
    ).toHaveLength(1);
  });
});

describe("built-in data migration", () => {
  test("applies once and skips on the next migrate", async () => {
    const bytes = new TextEncoder().encode("built-in-bytes");
    await db.insert(contentMedia).values({
      path: "blog/assets/built-in.png",
      sha256: sha256Hex(bytes),
      bytes: bytes.byteLength,
      mime: "image/png",
      updatedAt: Date.now(),
    });
    writeContentFile("blog/assets/built-in.png", "built-in-bytes");
    await db.insert(posts).values(postFixture({ body: "![pic](./assets/built-in.png)" }));

    const first = await runContentFileDataMigration();
    expect(first.status).toBe("applied");
    const state = db
      .select()
      .from(dataMigrations)
      .where(eq(dataMigrations.id, CONTENT_FILE_DATA_MIGRATION_ID))
      .get();
    expect(state?.status).toBe("applied");

    const second = await runContentFileDataMigration();
    expect(second.status).toBe("skipped");
  });

  test("records partial state when legacy media is missing", async () => {
    await db.insert(contentMedia).values({
      path: "blog/assets/missing.png",
      sha256: "0".repeat(64),
      bytes: 1,
      mime: "image/png",
      updatedAt: Date.now(),
    });

    const result = await runContentFileDataMigration();
    expect(result.status).toBe("partial");
    const state = db
      .select()
      .from(dataMigrations)
      .where(eq(dataMigrations.id, CONTENT_FILE_DATA_MIGRATION_ID))
      .get();
    expect(state?.status).toBe("partial");
    expect(state?.detail).toContain("missing");
  });
});

describe("content repository pins", () => {
  test("push reads the pinned blob, not the path's current bytes", async () => {
    const pinned = new TextEncoder().encode("pinned-bytes");
    const record = await ensureContentFile({ bytes: pinned, mime: "image/png" });
    writeContentFile("blog/assets/pic.png", "overwritten-on-disk");
    await db.insert(posts).values(
      postFixture({
        metadata: writeContentMediaManifest(null, [
          {
            path: "blog/assets/pic.png",
            role: "content",
            sha256: record.sha256,
            originalName: "pic.png",
            mime: "image/png",
          },
        ]),
      })
    );

    const { entries, missingMedia } = await loadContentRepoEntries(["post-a"]);
    expect(missingMedia.size).toBe(0);
    expect(entries[0]?.media).toEqual([
      { path: "blog/assets/pic.png", bytes: pinned, sha256: record.sha256 },
    ]);
  });

  test("a scoped push refuses a path another content pins to different bytes", async () => {
    const mine = await ensureContentFile({ bytes: new TextEncoder().encode("mine") });
    const theirs = await ensureContentFile({ bytes: new TextEncoder().encode("theirs") });
    const manifest = (sha256: string) =>
      writeContentMediaManifest(null, [
        {
          path: "blog/assets/shared.png",
          role: "content" as const,
          sha256,
          originalName: "shared.png",
          mime: "image/png",
        },
      ]);
    await db.insert(posts).values([
      postFixture({
        body: "![pic](./assets/shared.png)",
        metadata: manifest(mine.sha256),
      }),
      postFixture({
        id: "post-b",
        slug: "post-b",
        body: "Body",
        metadata: manifest(theirs.sha256),
      }),
    ]);

    await expect(loadContentRepoEntries(["post-a"])).rejects.toThrow(/pinned to different bytes/u);
  });
});
