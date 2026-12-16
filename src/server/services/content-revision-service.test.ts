import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { playbookObjectPaths } from "@/lib/playbook/authoring";
import { contentFiles, contentRevisionFiles, contentRevisions, posts } from "@/lib/schema";
import {
  contentStoragePath,
  deleteContentFile,
  ensureContentFile,
  readContentFileBytes,
} from "./content-files";
import {
  CONTENT_REVISION_PAYLOAD_BLOB_LIMIT,
  CONTENT_REVISION_RETENTION_MS,
  type ContentRevisionChangeKind,
  ContentRevisionError,
  contentRevisionDayCounts,
  contentRevisionRootShas,
  getContentRevision,
  listContentRevisions,
  normalizeContentRevisionReason,
  pruneContentRevisions,
  rebuildContentRevisionFiles,
  recordContentRevision,
  recordPlaybookRevision,
  runContentWriteTransaction,
  writeContentBlobSync,
} from "./content-revision-service";
import { transitionContent } from "./content-tool-service";
import { PlaybookActionStore } from "./playbook-action-store";

const environment = { ...process.env };
let root: string;

function postFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-a",
    slug: "post-a",
    type: "post" as const,
    title: "Post A",
    body: "original body",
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

function actor(reason: string | null = "因为要修正错别字") {
  return {
    actorKind: "mcp" as const,
    actorId: "pat-1",
    surface: "mcp",
    tool: "post.update",
    requestId: "req-1",
    approvalId: null,
    reason,
  };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "content-revisions-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.CONTENT_BLOB_ROOT = join(root, "blobs");
  mkdirSync(join(root, "blobs"), { recursive: true });
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(contentRevisionFiles);
  await db.delete(contentRevisions);
  await db.delete(contentFiles);
  await db.delete(posts);
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

describe("content revision history", () => {
  test("records the pre-change snapshot with an increasing per-content sequence", async () => {
    const row = postFixture();
    await db.insert(posts).values(row);

    db.transaction((tx) =>
      recordContentRevision(tx, { row, changeKind: "update", actor: actor() })
    );
    await db.update(posts).set({ body: "changed body" }).where(eq(posts.id, row.id));
    db.transaction((tx) =>
      recordContentRevision(tx, {
        row: { ...row, body: "changed body" },
        changeKind: "update",
        actor: actor("第二次修改"),
      })
    );

    const list = await listContentRevisions({ domain: "post", slug: "post-a" });
    expect(list.items).toHaveLength(2);
    expect(list.items.map((item) => item.revision)).toEqual([2, 1]);
    expect(list.items[0]?.reason).toBe("第二次修改");
    expect(list.items[0]?.tool).toBe("post.update");

    const oldest = list.items[1];
    if (!oldest) throw new Error("expected two revisions");
    const detail = await getContentRevision(oldest.id);
    expect(detail.before).toMatchObject({ body: "original body" });
    expect(detail.after).toMatchObject({ body: "changed body" });
    expect(detail.documents).toHaveLength(1);
    expect(detail.documents[0]?.path).toBe("blog/post-a.md");
    expect(detail.documents[0]?.before?.startsWith("---\n")).toBe(true);
    expect(detail.documents[0]?.before).toContain("original body");
    expect(detail.documents[0]?.after).toContain("changed body");
  });

  test("replays a write that lost its revision number to a concurrent writer", async () => {
    const row = postFixture();
    await db.insert(posts).values(row);

    let attempts = 0;
    runContentWriteTransaction((tx) => {
      attempts += 1;
      if (attempts === 1)
        throw new Error(
          "UNIQUE constraint failed: content_revisions.domain, content_revisions.content_key, content_revisions.revision"
        );
      recordContentRevision(tx, { row, changeKind: "update", actor: actor() });
    });

    const stored = await listContentRevisions({ domain: "post", slug: "post-a" });
    expect(attempts).toBe(2);
    expect(stored.items.map((item) => item.revision)).toEqual([1]);
  });

  test("keeps losing under contention within a bound and never retries other errors", () => {
    const contention = new Error(
      "UNIQUE constraint failed: content_revisions.domain, content_revisions.content_key, content_revisions.revision"
    );
    let attempts = 0;
    expect(() =>
      runContentWriteTransaction(() => {
        attempts += 1;
        throw contention;
      })
    ).toThrow(contention.message);
    expect(attempts).toBe(5);
    let nonRetryableAttempts = 0;
    expect(() =>
      runContentWriteTransaction(() => {
        nonRetryableAttempts += 1;
        throw new Error("CHECK constraint failed: posts");
      })
    ).toThrow("CHECK constraint failed: posts");
    // A single run proves the error was not retried; the message alone would not.
    expect(nonRetryableAttempts).toBe(1);
  });

  test("requires a reason for MCP callers and stores null elsewhere", () => {
    expect(() => normalizeContentRevisionReason("mcp", "   ")).toThrow(ContentRevisionError);
    expect(normalizeContentRevisionReason("admin", undefined)).toBeNull();
    expect(normalizeContentRevisionReason("mcp", " 修复  ")).toBe("修复");
  });

  test("records a lifecycle transition through the tool service", async () => {
    await db.insert(posts).values(postFixture({ draft: true, public: false }));
    await transitionContent({ kind: "post", slug: "post-a" }, "publish", {
      actor: actor("正式发布"),
    });

    const list = await listContentRevisions({ changeKind: "publish" });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.reason).toBe("正式发布");
    expect(list.items[0]?.actorKind).toBe("mcp");
    const remaining = db.select().from(posts).all();
    expect(remaining[0]?.draft).toBe(false);
    expect(remaining[0]?.public).toBe(true);
  });

  test("prunes only revisions older than the retention window", async () => {
    const row = postFixture();
    await db.insert(posts).values(row);
    const now = Date.now();
    const stale = db.transaction((tx) =>
      recordContentRevision(tx, { row, changeKind: "update", actor: actor() })
    );
    const fresh = db.transaction((tx) =>
      recordContentRevision(tx, { row, changeKind: "update", actor: actor() })
    );
    await db
      .update(contentRevisions)
      .set({ createdAt: now - CONTENT_REVISION_RETENTION_MS - 1000 })
      .where(eq(contentRevisions.id, stale));

    const result = await pruneContentRevisions({ now });
    expect(result.deleted).toBe(1);
    expect(
      db
        .select()
        .from(contentRevisions)
        .all()
        .map((entry) => entry.id)
    ).toEqual([fresh]);
  });

  test("keeps revision payloads referenced by an unexpired revision as file roots", async () => {
    const bytes = new TextEncoder().encode("playbook binary asset");
    const file = await ensureContentFile({ bytes, mime: "image/png" });
    db.transaction((inner) => {
      recordPlaybookRevision(inner, {
        domain: "playbook_topic",
        object: {
          kind: "topic",
          slug: "ai-coding",
          path: "skills/style-playbook/references/topics/ai-coding.md",
          contentHash: "hash-topic",
          revision: 0,
        },
        files: [
          {
            path: "skills/style-playbook/references/topics/assets/pic.png",
            sha256: file.sha256,
          },
        ],
        changeKind: "update_draft",
        actor: actor(),
      });
    });

    expect(contentRevisionRootShas().has(file.sha256)).toBe(true);
    await expect(deleteContentFile(file.sha256)).rejects.toThrow(/still referenced/u);

    await pruneContentRevisions({ now: Date.now() + CONTENT_REVISION_RETENTION_MS + 1000 });
    expect(contentRevisionRootShas().has(file.sha256)).toBe(false);
    await deleteContentFile(file.sha256);
    expect(db.select().from(contentFiles).all()).toHaveLength(0);
  });

  test("rebuilds an oversized payload's file roots from the stored digest list", async () => {
    const innerSha = "a".repeat(64);
    const id = db.transaction((tx) =>
      recordPlaybookRevision(tx, {
        domain: "playbook_topic",
        object: {
          kind: "topic",
          slug: "ai-coding",
          path: "skills/style-playbook/references/topics/ai-coding.md",
          contentHash: "hash-topic",
          revision: 0,
        },
        files: [
          {
            path: "skills/style-playbook/references/topics/assets/big.md",
            sha256: innerSha,
            text: "x".repeat(CONTENT_REVISION_PAYLOAD_BLOB_LIMIT + 1024),
          },
        ],
        changeKind: "update_draft",
        actor: actor(),
      })
    );

    const row = db.select().from(contentRevisions).where(eq(contentRevisions.id, id)).get();
    if (!row) throw new Error("expected a revision");
    const payload = JSON.parse(row.payload) as { kind: string; sha256: string; files: string[] };
    expect(payload.kind).toBe("blob");
    expect(payload.files).toEqual([innerSha]);

    await db.delete(contentRevisionFiles);
    const rebuilt = rebuildContentRevisionFiles();
    expect(rebuilt.files).toBe(2);
    const shas = db
      .select()
      .from(contentRevisionFiles)
      .all()
      .map((entry) => entry.sha256);
    expect(shas).toContain(payload.sha256);
    expect(shas).toContain(innerSha);
  });

  test("rejects an MCP actor without a reason at the write boundary", () => {
    const row = postFixture();
    expect(() =>
      db.transaction((tx) =>
        recordContentRevision(tx, { row, changeKind: "update", actor: actor(null) })
      )
    ).toThrow(ContentRevisionError);
    expect(db.select().from(contentRevisions).all()).toHaveLength(0);
  });

  test("filters by actor identity and content key", async () => {
    const row = postFixture();
    const other = postFixture({ id: "post-b", slug: "post-b" });
    await db.insert(posts).values(row);
    await db.insert(posts).values(other);
    db.transaction((tx) =>
      recordContentRevision(tx, { row, changeKind: "update", actor: actor("改正文") })
    );
    db.transaction((tx) =>
      recordContentRevision(tx, {
        row: other,
        changeKind: "update",
        actor: { ...actor("改另一个"), actorId: "pat-2" },
      })
    );

    const mine = await listContentRevisions({ actorId: "pat-2" });
    expect(mine.items.map((item) => item.slug)).toEqual(["post-b"]);
    const oneContent = await listContentRevisions({ contentKey: "post-a" });
    expect(oneContent.items.map((item) => item.slug)).toEqual(["post-a"]);
  });

  test("counts revisions per local day for the range picker", async () => {
    const row = postFixture();
    await db.insert(posts).values(row);
    const stamps = [
      new Date(2026, 4, 10, 9, 0, 0).getTime(),
      new Date(2026, 4, 10, 21, 30, 0).getTime(),
      new Date(2026, 4, 11, 0, 5, 0).getTime(),
      new Date(2026, 3, 30, 12, 0, 0).getTime(),
    ];
    for (const stamp of stamps) {
      const id = db.transaction((tx) =>
        recordContentRevision(tx, { row, changeKind: "update", actor: actor("改正文") })
      );
      db.update(contentRevisions)
        .set({ createdAt: stamp })
        .where(eq(contentRevisions.id, id))
        .run();
    }

    const days = await contentRevisionDayCounts({
      from: new Date(2026, 4, 1).getTime(),
      to: new Date(2026, 4, 31, 23, 59, 59, 999).getTime(),
    });
    expect(days).toEqual([
      { date: "2026-05-10", count: 2 },
      { date: "2026-05-11", count: 1 },
    ]);
  });

  test("buckets days in the caller's zone, not the server's", async () => {
    const row = postFixture();
    await db.insert(posts).values(row);
    for (const stamp of [Date.UTC(2026, 4, 10, 18, 0, 0), Date.UTC(2026, 4, 10, 3, 0, 0)]) {
      const id = db.transaction((tx) =>
        recordContentRevision(tx, { row, changeKind: "update", actor: actor("改正文") })
      );
      db.update(contentRevisions)
        .set({ createdAt: stamp })
        .where(eq(contentRevisions.id, id))
        .run();
    }
    const window = { from: Date.UTC(2026, 4, 1), to: Date.UTC(2026, 4, 31, 23, 59, 59, 999) };

    // 18:00Z is the 11th east of UTC and the 10th at UTC: the reader's zone decides.
    expect(await contentRevisionDayCounts({ ...window, offsetMinutes: 0 })).toEqual([
      { date: "2026-05-10", count: 2 },
    ]);
    expect(await contentRevisionDayCounts({ ...window, offsetMinutes: 480 })).toEqual([
      { date: "2026-05-10", count: 1 },
      { date: "2026-05-11", count: 1 },
    ]);
  });

  test("takes an after-state only from the same revision chain", async () => {
    const documentPath = playbookObjectPaths("topic", "chain-topic").document;
    const record = (changeKind: ContentRevisionChangeKind, body: string) =>
      db.transaction((tx) =>
        recordPlaybookRevision(tx, {
          domain: "playbook_topic",
          object: {
            kind: "topic",
            slug: "chain-topic",
            path: documentPath,
            contentHash: "object-hash",
            revision: 0,
          },
          files: [{ path: documentPath, sha256: `sha-${body}`, text: body }],
          changeKind,
          actor: actor("改草稿"),
        })
      );

    const draftSave = record("update_draft", "draft A");
    record("publish_batch", "published A");

    // The publication's pre-state is the published copy; using it would render the
    // draft save as an untouched file.
    const mixed = await getContentRevision(draftSave);
    expect(mixed.documents[0]?.after).toBeNull();

    // A later save in the same chain is still the draft save's result.
    record("update_draft", "draft B");
    const chained = await getContentRevision(draftSave);
    expect(chained.documents[0]?.after).toBe("draft B");
  });

  test("reads a consumed draft's result from the publish that took it", async () => {
    const documentPath = playbookObjectPaths("topic", "consumed-topic").document;
    const record = (changeKind: ContentRevisionChangeKind, body: string) =>
      db.transaction((tx) =>
        recordPlaybookRevision(tx, {
          domain: "playbook_topic",
          object: {
            kind: "topic",
            slug: "consumed-topic",
            path: documentPath,
            contentHash: "object-hash",
            revision: 0,
          },
          files: [{ path: documentPath, sha256: `sha-${body}`, text: body }],
          changeKind,
          actor: actor("改草稿"),
        })
      );

    const draftSave = record("update_draft", "draft A");
    record("publish_batch", "library before publish");
    // A later pull's pre-state is what the publish produced, so the draft save must
    // read that instead of the object's current state.
    record("pull", "draft A");

    const detail = await getContentRevision(draftSave);
    expect(detail.documents[0]?.after).toBe("draft A");
  });

  test("repairs a blob whose record outlived its file", async () => {
    const bytes = new TextEncoder().encode("payload whose file went missing");
    const sha = writeContentBlobSync(bytes, "application/json");
    const canonical = contentStoragePath(`${sha.slice(0, 2)}/${sha}`, "blob");

    // A surviving record is not proof of bytes, and its key may not even be the
    // canonical one: both must end up readable rather than reused as-is.
    rmSync(canonical);
    db.update(contentFiles)
      .set({ storageKey: "stale/missing" })
      .where(eq(contentFiles.sha256, sha))
      .run();

    expect(writeContentBlobSync(bytes, "application/json")).toBe(sha);
    const repaired = db.select().from(contentFiles).where(eq(contentFiles.sha256, sha)).get();
    expect(repaired?.storageKey).toBe(`${sha.slice(0, 2)}/${sha}`);
    expect(repaired?.storageClass).toBe("blob");
    expect(await readContentFileBytes(sha)).toEqual(bytes);
  });

  test("spills an oversized content payload and keeps every media root", async () => {
    const media = await ensureContentFile({
      bytes: new TextEncoder().encode("image-bytes"),
      mime: "image/png",
    });
    const row = postFixture({
      body: "x".repeat(CONTENT_REVISION_PAYLOAD_BLOB_LIMIT + 1),
      metadata: JSON.stringify({
        content: "body",
        media: [{ path: "/uploads/images/large.png", role: "content", sha256: media.sha256 }],
      }),
    });
    await db.insert(posts).values(row);
    const id = db.transaction((tx) =>
      recordContentRevision(tx, { row, changeKind: "update", actor: actor("改正文") })
    );
    const stored = db.select().from(contentRevisions).where(eq(contentRevisions.id, id)).get();
    if (!stored) throw new Error("expected a revision");
    const payload = JSON.parse(stored.payload) as {
      kind: string;
      sha256?: string;
      files?: string[];
    };
    expect(payload.kind).toBe("blob");
    expect(payload.files).toContain(media.sha256);
    const roots = db
      .select()
      .from(contentRevisionFiles)
      .all()
      .map((entry) => entry.sha256);
    expect(roots).toContain(media.sha256);
    expect(roots).toContain(payload.sha256);
  });

  test("rejects a spilled payload whose version is unsupported", async () => {
    const blob = await ensureContentFile({
      bytes: new TextEncoder().encode(JSON.stringify({ version: 2, kind: "content" })),
      mime: "application/json",
    });
    const id = "revision-future-version";
    db.insert(contentRevisions)
      .values({
        id,
        domain: "post",
        contentKey: "post-a",
        revision: 1,
        slug: "post-a",
        changeKind: "update",
        createdAt: Date.now(),
        actorKind: "mcp",
        actorId: "pat-1",
        surface: "mcp",
        tool: "post.update",
        reason: "未来版本",
        contentHash: "hash-a",
        payloadVersion: 1,
        payload: JSON.stringify({ version: 1, kind: "blob", sha256: blob.sha256, files: [] }),
      })
      .run();

    await expect(getContentRevision(id)).rejects.toThrow("Unsupported revision payload version");
  });
  test("keeps a revision readable when its payload blob is gone", async () => {
    const id = "revision-lost-payload";
    db.insert(contentRevisions)
      .values({
        id,
        domain: "post",
        contentKey: "post-a",
        revision: 1,
        slug: "post-a",
        changeKind: "update",
        createdAt: Date.now(),
        actorKind: "mcp",
        actorId: "pat-1",
        surface: "mcp",
        tool: "post.update",
        reason: "丢失的 payload",
        contentHash: "hash-a",
        payloadVersion: 1,
        payload: JSON.stringify({ version: 1, kind: "blob", sha256: "0".repeat(64), files: [] }),
      })
      .run();

    const detail = await getContentRevision(id);
    expect(detail.payloadUnavailable).toBe(true);
    expect(detail.before).toBeNull();
    expect(detail.after).toBeNull();
    expect(detail.documents).toEqual([]);
    expect(detail.media).toEqual([]);
    expect(detail.reason).toBe("丢失的 payload");
  });

  test("fingerprints the document, not the media manifest", async () => {
    const first = await ensureContentFile({
      bytes: new TextEncoder().encode("first-image"),
      mime: "image/png",
    });
    const second = await ensureContentFile({
      bytes: new TextEncoder().encode("second-image"),
      mime: "image/png",
    });
    const withMedia = (sha256: string) =>
      postFixture({
        metadata: JSON.stringify({
          media: [{ path: "/uploads/images/post-a.png", role: "content", sha256 }],
        }),
      });
    db.transaction((tx) =>
      recordContentRevision(tx, {
        row: withMedia(first.sha256),
        changeKind: "update",
        actor: actor("换附件"),
      })
    );
    const swapped = withMedia(second.sha256);
    db.transaction((tx) =>
      recordContentRevision(tx, { row: swapped, changeKind: "update", actor: actor("再换附件") })
    );
    db.transaction((tx) =>
      recordContentRevision(tx, {
        row: { ...swapped, body: "rewritten body" },
        changeKind: "update",
        actor: actor("改正文"),
      })
    );

    const items = (await listContentRevisions({ domain: "post", slug: "post-a" })).items.sort(
      (left, right) => left.revision - right.revision
    );
    expect(items[0]?.contentHash).toBe(items[1]?.contentHash);
    expect(items[2]?.contentHash).not.toBe(items[1]?.contentHash);
  });

  test("keeps a published revision out of the pending draft's state", async () => {
    const documentPath = playbookObjectPaths("topic", "chain-topic").document;
    new PlaybookActionStore().saveDraft({
      key: "topic:chain-topic",
      kind: "topic",
      slug: "chain-topic",
      operation: "update",
      targetSlug: null,
      baseHash: null,
      baseCommit: null,
      status: "draft",
      files: [{ path: documentPath, data: Buffer.from("# Draft only").toString("base64") }],
      baseFiles: [],
      pushedHash: null,
      actor: "admin",
      source: "admin",
      commit: null,
      error: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const published = db.transaction((tx) =>
      recordPlaybookRevision(tx, {
        domain: "playbook_topic",
        object: {
          kind: "topic",
          slug: "chain-topic",
          path: documentPath,
          contentHash: "object-hash",
          revision: 1,
        },
        files: [{ path: documentPath, sha256: "published-sha", text: "# Published" }],
        changeKind: "publish_batch",
        actor: actor("发布"),
      })
    );

    const detail = await getContentRevision(published);
    // No stored object exists, so the published revision has no after-state; the
    // pending draft must not be shown as its outcome.
    expect(detail.after).toBeNull();
    expect(detail.documents[0]?.after).toBeNull();
  });

  test("fingerprints the Playbook document, not its binary resources", async () => {
    const documentPath = playbookObjectPaths("topic", "fingerprint-topic").document;
    const record = (binarySha: string, documentText = "# Topic") =>
      db.transaction((tx) =>
        recordPlaybookRevision(tx, {
          domain: "playbook_topic",
          object: {
            kind: "topic",
            slug: "fingerprint-topic",
            path: documentPath,
            contentHash: "object-hash",
            revision: 1,
          },
          files: [
            {
              path: documentPath,
              sha256: `document-sha-${documentText.length}`,
              text: documentText,
            },
            { path: "topics/fingerprint-topic/assets/cover.png", sha256: binarySha },
          ],
          changeKind: "update_draft",
          actor: actor("换封面"),
        })
      );
    record("binary-one");
    record("binary-two");
    record("binary-two", "# Topic\n\nEdited body\n");

    const items = (
      await listContentRevisions({ domain: "playbook_topic", slug: "fingerprint-topic" })
    ).items.sort((left, right) => left.revision - right.revision);
    expect(items).toHaveLength(3);
    // Swapping only the binary keeps the fingerprint; editing the document must move it.
    expect(items[0]?.contentHash).toBe(items[1]?.contentHash);
    expect(items[2]?.contentHash).not.toBe(items[1]?.contentHash);
  });
});
