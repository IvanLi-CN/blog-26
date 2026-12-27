import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { dump as dumpYaml } from "js-yaml";
import type { ContentRepoTreeEntry } from "@/lib/content-repo/github";
import { ContentRepoError } from "@/lib/content-repo/github";
import { db, initializeDB } from "@/lib/db";
import {
  gitBlobSha,
  PLAYBOOK_POLICY_ROOT,
  PLAYBOOK_PROJECT_FINGERPRINT_ROOT,
  PLAYBOOK_PROJECT_RECORD_ROOT,
  PLAYBOOK_PROJECT_ROOT,
  PLAYBOOK_TOPIC_REPORT_ROOT,
  PLAYBOOK_TOPIC_ROOT,
  parsePlaybookDocumentText,
  validatePlaybookCandidateFiles,
} from "@/lib/playbook/authoring";
import { computePlaybookContentHash } from "@/lib/playbook/manifest";
import { projectPlaybookSourceSnapshot } from "@/lib/playbook/projection";
import {
  createPlaybookSourceSnapshotCache,
  loadPlaybookSourceSnapshot,
} from "@/lib/playbook/source-snapshot";
import type {
  PlaybookSourceSnapshotTransport,
  PlaybookSourceTreeEntry,
} from "@/lib/playbook/source-snapshot-transport";
import {
  contentRevisionFiles,
  contentRevisions,
  contentTasks,
  playbookActionAudits,
  playbookContentObjects,
  playbookContentRevisions,
  playbookDrafts,
  playbookPublishBatches,
  playbookPublishBatchItems,
  playbookSnapshots,
  playbookSyncBaselines,
} from "@/lib/schema";
import { getContentRevision } from "./content-revision-service";
import { PlaybookActionStore } from "./playbook-action-store";
import {
  PlaybookActionService,
  type PlaybookActor,
  type PlaybookEditionView,
  type PlaybookWriteTransport,
} from "./playbook-actions";
import { PlaybookSnapshotStore } from "./playbook-snapshot-store";

const repository = "IvanLi-CN/style-playbook-skills";
const ref = "main";
const commitA = "a".repeat(40);
const treeA = "1".repeat(40);
const commitB = "b".repeat(40);
const treeB = "2".repeat(40);

const actor: PlaybookActor = { id: "admin-1", source: "admin" };

const topicPath = `${PLAYBOOK_TOPIC_ROOT}delivery/TOPIC.md`;
const topicChecklist = `${PLAYBOOK_TOPIC_ROOT}delivery/assets/checklist.md`;
const projectPath = `${PLAYBOOK_PROJECT_ROOT}blog-platform.md`;
const projectRecordPath = `${PLAYBOOK_PROJECT_RECORD_ROOT}blog-platform.json`;
const policyPath = `${PLAYBOOK_POLICY_ROOT}safe-release/SKILL.md`;
const policyScript = `${PLAYBOOK_POLICY_ROOT}safe-release/assets/verify.sh`;
const topicReport = `${PLAYBOOK_TOPIC_REPORT_ROOT}delivery.json`;
const projectFingerprint = `${PLAYBOOK_PROJECT_FINGERPRINT_ROOT}blog-platform.json`;

let root: string;
const environment = { ...process.env };
let sequence = 0;

function document(frontmatter: Record<string, unknown>, body: string) {
  return `---\n${dumpYaml(frontmatter)}---\n\n${body}\n`;
}

function bytesOf(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? new TextEncoder().encode(content) : content;
}

function fixtureFiles(): Record<string, string | Uint8Array> {
  return {
    [topicPath]: document(
      {
        slug: "delivery",
        token: "可靠交付",
        catalog_visibility: "public",
        catalog_categories: ["工程"],
        related_projects: ["blog-platform"],
        routing: [{ group: "engineering", match: ["delivery"] }],
      },
      "# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n可靠交付定义。"
    ),
    [topicChecklist]: "# Checklist\n\n- verify\n",
    [projectPath]: document(
      { slug: "blog-platform", project: "Blog Platform" },
      "# Blog Platform\n\nPreamble.\n\n## Purpose\n\nPurpose.\n\n## Taxonomy\n\n- Tags: delivery"
    ),
    [projectRecordPath]: JSON.stringify(
      {
        slug: "blog-platform",
        project: "Blog Platform",
        description: "Blog platform",
        source: "https://github.com/example/blog",
        catalog_visibility: "public",
        source_visibility: "public",
        stack: { framework: "Astro" },
      },
      null,
      2
    ),
    [policyPath]: document(
      {
        slug: "safe-release",
        name: "Safe Release",
        description: "Release policy",
        primary_topic: "delivery",
        visibility: "public",
        policy_dependencies: [],
      },
      "# Safe Release\n\nRelease instructions."
    ),
    [policyScript]: "#!/bin/sh\necho verify\n",
    [topicReport]: JSON.stringify({ tags: [] }),
    [projectFingerprint]: JSON.stringify({ fingerprint: "a" }),
  };
}

class SourceHarness {
  private readonly trees = new Map<string, PlaybookSourceTreeEntry[]>();
  private readonly blobs = new Map<string, Uint8Array>();
  revision = { commit: commitA, tree: treeA };

  constructor(files: Record<string, string | Uint8Array>) {
    this.addTree(treeA, files);
  }

  addTree(tree: string, files: Record<string, string | Uint8Array>) {
    const entries: PlaybookSourceTreeEntry[] = [];
    for (const [path, content] of Object.entries(files)) {
      const bytes = bytesOf(content);
      const sha = gitBlobSha(bytes);
      if (!this.blobs.has(sha)) this.blobs.set(sha, bytes);
      entries.push({ path, sha, type: "blob" });
    }
    entries.sort((left, right) => (left.path < right.path ? -1 : 1));
    this.trees.set(tree, entries);
  }

  adopt(files: Map<string, Uint8Array>, commit: string, tree: string) {
    this.addTree(tree, Object.fromEntries(files));
    this.revision = { commit, tree };
  }

  transport: PlaybookSourceSnapshotTransport = {
    resolveRevision: async () => this.revision,
    readTree: async ({ tree }) => ({ truncated: false, entries: this.trees.get(tree) ?? [] }),
    readBlob: async ({ blobSha }) => {
      const bytes = this.blobs.get(blobSha);
      if (!bytes) throw new Error(`Missing test blob: ${blobSha}`);
      return bytes;
    },
  };
}

class FakeWriter implements PlaybookWriteTransport {
  files: Map<string, Uint8Array>;
  readonly blobs = new Map<string, Uint8Array>();
  readonly messages: string[] = [];
  readonly refUpdates: string[] = [];
  readonly treeEntries: ContentRepoTreeEntry[][] = [];
  private readonly stagedTrees = new Map<string, Map<string, Uint8Array>>();
  tree = treeA;
  commit = commitA;
  failCreateCommit: Error | null = null;
  failUpdateRef: Error | null = null;
  blockNextCommit: Promise<void> | null = null;

  constructor(files: Record<string, string | Uint8Array>) {
    this.files = new Map(Object.entries(files).map(([path, content]) => [path, bytesOf(content)]));
  }

  async createBlob(bytes: Uint8Array) {
    const sha = gitBlobSha(bytes);
    this.blobs.set(sha, bytes);
    return sha;
  }

  async createTree(_baseTree: string, entries: ContentRepoTreeEntry[]) {
    this.treeEntries.push(entries);
    const nextFiles = new Map(this.files);
    for (const entry of entries) {
      if (entry.sha === null) {
        nextFiles.delete(entry.path);
        continue;
      }
      const bytes = this.blobs.get(entry.sha);
      if (!bytes) throw new Error(`Writer blob is missing: ${entry.sha}`);
      nextFiles.set(entry.path, bytes);
    }
    const tree = createHash("sha1")
      .update(
        [...nextFiles]
          .map(([path]) => path)
          .sort()
          .join("\n")
      )
      .digest("hex");
    this.stagedTrees.set(tree, nextFiles);
    return tree;
  }

  async createCommit(input: { message: string; tree: string; parents: string[] }) {
    const gate = this.blockNextCommit;
    this.blockNextCommit = null;
    if (gate) await gate;
    if (this.failCreateCommit) throw this.failCreateCommit;
    const staged = this.stagedTrees.get(input.tree);
    if (staged) this.files = staged;
    this.tree = input.tree;
    this.messages.push(input.message);
    this.commit = createHash("sha1").update(`${input.message}\n${input.tree}`).digest("hex");
    return this.commit;
  }

  async updateRef(commit: string) {
    this.refUpdates.push(commit);
    if (this.failUpdateRef) throw this.failUpdateRef;
    return commit;
  }
}

interface Harness {
  service: PlaybookActionService;
  source: SourceHarness;
  writer: FakeWriter;
}

function createHarness(files: Record<string, string | Uint8Array> = fixtureFiles()): Harness {
  const source = new SourceHarness(files);
  const writer = new FakeWriter(files);
  const service = new PlaybookActionService({
    config: { repository, ref, token: "read-token" },
    sourceTransport: source.transport,
    writeTransport: writer,
    clock: { now: () => new Date("2026-11-29T00:00:00.000Z") },
    generateId: () => `id-${++sequence}`,
    edition: harnessEdition(source),
  });
  return { service, source, writer };
}

function bytesAt(files: Map<string, Uint8Array>, path: string): string {
  const bytes = files.get(path);
  if (!bytes) throw new Error(`Missing file: ${path}`);
  return new TextDecoder().decode(bytes);
}

/** Per-harness edition reader so tests never share a source snapshot cache. */
function harnessEdition(source: SourceHarness) {
  const cache = createPlaybookSourceSnapshotCache();
  return async (): Promise<PlaybookEditionView | null> => {
    const loaded = await loadPlaybookSourceSnapshot(
      { repository, ref, token: "read-token" },
      { transport: source.transport, cache }
    );
    if (loaded.status !== "ready") return null;
    const projection = projectPlaybookSourceSnapshot(loaded.snapshot);
    return {
      sourceRevision: loaded.snapshot.sourceRevision,
      contentHash: computePlaybookContentHash(projection.public),
      catalog: projection.public.catalog,
      admin: projection.admin,
      sourceSnapshot: loaded.snapshot,
      adoptedAt: 0,
      checkedAt: 0,
    };
  };
}

function unavailableService() {
  return new PlaybookActionService({
    config: { repository, ref, token: "" },
    sourceTransport: null,
    writeTransport: null,
  });
}

/** Adopt a source snapshot into the real store, as the sync runtime does. */
async function adoptSource(source: SourceHarness) {
  const loaded = await loadPlaybookSourceSnapshot(
    { repository, ref, token: "read-token" },
    { transport: source.transport, cache: createPlaybookSourceSnapshotCache() }
  );
  if (loaded.status !== "ready") throw new Error("Fixture snapshot could not be loaded");
  const projection = projectPlaybookSourceSnapshot(loaded.snapshot);
  new PlaybookSnapshotStore().adopt(
    {
      ...projection.public,
      sourceRevision: loaded.snapshot.sourceRevision,
      contentHash: computePlaybookContentHash(projection.public),
      sourceSnapshot: loaded.snapshot,
      admin: projection.admin,
    },
    { expectedCurrent: null }
  );
  return loaded.snapshot;
}

function advanceCurrentProvenance(index: number) {
  const store = new PlaybookSnapshotStore();
  const current = store.getCurrent();
  if (!current?.sourceSnapshot) throw new Error("Current snapshot is missing");
  const updated = store.updateCurrentProvenance(
    current.sourceRevision.commit,
    current.contentHash,
    current.sourceIdentity.contentHash,
    current.sourceIdentity.tree ?? "",
    String(index).repeat(40),
    String(index + 4).repeat(40)
  );
  if (!updated) throw new Error("Current provenance could not be advanced");
}

async function adoptSourceFiles(
  source: SourceHarness,
  files: Record<string, string | Uint8Array>,
  commit = commitA,
  tree = treeA
) {
  const map = new Map(Object.entries(files).map(([path, content]) => [path, bytesOf(content)]));
  source.adopt(map, commit, tree);
  const loaded = await loadPlaybookSourceSnapshot(
    { repository, ref, token: "read-token" },
    { transport: source.transport, cache: createPlaybookSourceSnapshotCache() }
  );
  if (loaded.status !== "ready") throw new Error("Fixture snapshot could not be loaded");
  const projection = projectPlaybookSourceSnapshot(loaded.snapshot);
  new PlaybookSnapshotStore().adopt({
    ...projection.public,
    sourceRevision: loaded.snapshot.sourceRevision,
    contentHash: computePlaybookContentHash(projection.public),
    sourceSnapshot: loaded.snapshot,
    admin: projection.admin,
  });
  return loaded.snapshot;
}

function privateFixtureFiles() {
  return {
    ...fixtureFiles(),
    [`${PLAYBOOK_TOPIC_ROOT}internal/TOPIC.md`]: document(
      {
        slug: "internal",
        token: "内部",
        catalog_visibility: "private",
        catalog_categories: ["工程"],
        related_projects: [],
        routing: [{ group: "engineering", match: ["internal"] }],
      },
      "# Topic: 内部\n\n内部定义。"
    ),
  };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "playbook-actions-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(contentRevisionFiles);
  await db.delete(contentRevisions);
  await db.delete(playbookContentObjects);
  await db.delete(playbookContentRevisions);
  await db.delete(playbookActionAudits);
  await db.delete(playbookPublishBatchItems);
  await db.delete(playbookPublishBatches);
  await db.delete(playbookDrafts);
  await db.delete(playbookSnapshots);
  await db.delete(contentTasks);
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

describe("playbook action service", () => {
  test("records a draft revision with the MCP reason and a batch revision per changed object", async () => {
    const { service, source } = createHarness();
    await adoptSource(source);
    const current = await service.get({ kind: "topic", slug: "delivery" });
    if (!current.ok) throw new Error("topic missing");
    const revision = {
      actorKind: "mcp" as const,
      actorId: "pat-1",
      surface: "mcp",
      tool: "playbook.update_draft",
      requestId: null,
      approvalId: null,
      reason: "补充正文",
    };

    const update = await service.update(
      {
        actor,
        kind: "topic",
        slug: "delivery",
        baseHash: current.value.baseHash,
        body: "# Topic: 可靠交付\n\n补充后的正文。\n",
      },
      undefined,
      revision
    );
    expect(update.ok).toBe(true);

    const draftRows = db.select().from(contentRevisions).all();
    expect(draftRows).toHaveLength(1);
    expect(draftRows[0]?.changeKind).toBe("update_draft");
    expect(draftRows[0]?.reason).toBe("补充正文");
    expect(draftRows[0]?.tool).toBe("playbook.update_draft");

    const draftRevisionId = draftRows[0]?.id;
    if (!draftRevisionId) throw new Error("draft revision missing");
    const detail = await getContentRevision(draftRevisionId);
    expect(detail.before).not.toBeNull();
    const documents = detail.documents.filter((entry) => entry.path.endsWith("/TOPIC.md"));
    expect(documents).toHaveLength(1);
    expect(documents[0]?.before).toContain("稳定发布。");
    expect(documents[0]?.after).toContain("补充后的正文。");

    const publish = await service.publish(
      { actor, objects: [{ kind: "topic", slug: "delivery" }] },
      undefined,
      { ...revision, tool: "playbook.publish_batch", reason: "发布补充" }
    );
    expect(publish.status).toBe("published");

    const batchRows = db
      .select()
      .from(contentRevisions)
      .where(eq(contentRevisions.changeKind, "publish_batch"))
      .all();
    expect(batchRows).toHaveLength(1);
    expect(batchRows[0]?.batchId).toBe(publish.batchId);
    expect(batchRows[0]?.reason).toBe("发布补充");
  });

  test("lists and reads public and private source objects without drafts", async () => {
    const { service } = createHarness();
    const listed = await service.list();
    expect(listed.map((entry) => entry.key)).toEqual([
      "policy:safe-release",
      "project:blog-platform",
      "topic:delivery",
    ]);
    expect(listed.every((entry) => entry.draft === null)).toBe(true);

    const topic = await service.get({ kind: "topic", slug: "delivery" });
    expect(topic.ok).toBe(true);
    if (!topic.ok) return;
    expect(topic.value.source?.body).toContain("可靠交付定义");
    expect(topic.value.source?.frontmatter.token).toBe("可靠交付");
    expect(topic.value.source?.resources.map((entry) => entry.relativePath)).toEqual([
      "assets/checklist.md",
    ]);
    expect(topic.value.visibility).toBe("public");
    expect(topic.value.baseHash).toBeString();

    const policy = await service.get({ kind: "policy", slug: "safe-release" });
    expect(policy.ok).toBe(true);
    if (!policy.ok) return;
    expect(policy.value.source?.frontmatter.visibility).toBe("public");
  });

  test("publishes a single object draft as one commit and adopts it after the ref moves", async () => {
    const { service, source, writer } = createHarness();
    const current = await service.get({ kind: "topic", slug: "delivery" });
    if (!current.ok) throw new Error("topic missing");

    const update = await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: current.value.baseHash,
      body: "# Topic: 可靠交付\n\n新的正文。\n",
    });
    expect(update.ok).toBe(true);

    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(publish.status).toBe("published");
    expect(publish.objects[0]?.status).toBe("pushed");
    expect(publish.commit).toBe(writer.commit);
    expect(writer.refUpdates).toEqual([writer.commit]);
    expect(writer.treeEntries).toHaveLength(1);
    expect(writer.treeEntries[0]?.map((entry) => entry.path)).toEqual([topicPath]);
    expect(writer.messages[0]).toContain(publish.batchId);
    expect(writer.messages[0]).toContain("topic:delivery base=");
    expect(writer.messages[0]).toContain("source: admin");
    expect(bytesAt(writer.files, topicPath)).toContain("新的正文");

    const status = await service.status({ batchId: publish.batchId });
    expect(status.batches[0]?.batch.status).toBe("published");
    expect(status.batches[0]?.items.map((item) => item.status)).toEqual(["pushed"]);
    expect(status.drafts).toEqual([]);
    expect(status.audits.every((audit) => audit.batchId === publish.batchId)).toBe(true);
    expect(status.audits.some((audit) => audit.action === "publish")).toBe(true);
    const allAudits = await service.status();
    expect(allAudits.audits.some((audit) => audit.action === "update")).toBe(true);
    expect(allAudits.audits.every((audit) => audit.actor === actor.id)).toBe(true);

    source.adopt(writer.files, writer.commit, writer.tree);
    const adopted = await service.status();
    expect(adopted.drafts).toEqual([]);
  });

  test("publishes multiple objects, including a visibility switch, in one commit", async () => {
    const { service, writer } = createHarness();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    const policy = await service.get({ kind: "policy", slug: "safe-release" });
    if (!topic.ok || !policy.ok) throw new Error("fixture missing");

    const topicUpdate = await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      frontmatter: { catalog_categories: ["工程", "发布"] },
    });
    const policyUpdate = await service.update({
      actor,
      kind: "policy",
      slug: "safe-release",
      baseHash: policy.value.baseHash,
      frontmatter: { visibility: "private" },
    });
    expect(topicUpdate.ok).toBe(true);
    expect(policyUpdate.ok).toBe(true);

    const publish = await service.publish({
      actor,
      objects: [
        { kind: "topic", slug: "delivery" },
        { kind: "policy", slug: "safe-release" },
      ],
    });
    expect(publish.status).toBe("published");
    expect(publish.objects.map((entry) => entry.status)).toEqual(["pushed", "pushed"]);
    expect(writer.refUpdates).toHaveLength(1);
    expect(writer.treeEntries).toHaveLength(1);
    expect(writer.treeEntries[0]?.map((entry) => entry.path).sort()).toEqual(
      [policyPath, topicPath].sort()
    );

    const { projection } = await validatePlaybookCandidateFiles(writer.files);
    expect(projection.public.catalog.snapshot.topics).toHaveLength(1);
    expect(projection.public.catalog.topic_details[0]?.policy_skills).toEqual([]);
    expect(projection.admin.catalog.topic_details[0]?.policy_skills[0]?.visibility).toBe("private");
  });

  test("one stale object base rejects the whole batch and preserves drafts", async () => {
    const { service, source, writer } = createHarness();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    const policy = await service.get({ kind: "policy", slug: "safe-release" });
    if (!topic.ok || !policy.ok) throw new Error("fixture missing");

    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n草稿正文。\n",
    });
    await service.update({
      actor,
      kind: "policy",
      slug: "safe-release",
      baseHash: policy.value.baseHash,
      body: "# Safe Release\n\n草稿规则。\n",
    });

    const changed = new Map(writer.files);
    changed.set(
      topicPath,
      new TextEncoder().encode(
        document(
          {
            slug: "delivery",
            token: "可靠交付",
            catalog_visibility: "public",
            catalog_categories: ["工程"],
            related_projects: ["blog-platform"],
            routing: [{ group: "engineering", match: ["delivery"] }],
          },
          "# Topic: 可靠交付\n\n远端正文。\n"
        )
      )
    );
    source.adopt(changed, commitB, treeB);

    const publish = await service.publish({
      actor,
      objects: [
        { kind: "topic", slug: "delivery" },
        { kind: "policy", slug: "safe-release" },
      ],
    });
    expect(publish.status).toBe("conflict");
    expect(publish.commit).toBeNull();
    expect(publish.objects.map((entry) => entry.status)).toEqual(["conflict", "conflict"]);
    expect(writer.refUpdates).toEqual([]);
    expect(writer.messages).toEqual([]);

    const status = await service.status({ batchId: publish.batchId });
    expect(status.drafts.map((draft) => draft.status)).toEqual(["conflict", "conflict"]);
    expect(status.batches[0]?.batch.errorCode).toBe("base-conflict");
  });

  test("rejects a stale caller base hash before opening a draft", async () => {
    const { service } = createHarness();
    const result = await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: "deadbeef",
      body: "# Changed\n",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("base-conflict");
    const status = await service.status();
    expect(status.drafts).toEqual([]);
  });

  test("rejects a stale caller base commit", async () => {
    const { service } = createHarness();
    const result = await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseCommit: "deadbeef",
      body: "# Changed\n",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("base-conflict");
    expect((await service.status()).drafts).toEqual([]);
  });

  test("requireNoDraft refuses to overwrite an existing draft", async () => {
    const { service } = createHarness();
    const first = await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      body: "# First\n",
    });
    expect(first.ok).toBe(true);

    const second = await service.update({
      actor: { id: "other-admin", source: "admin" },
      kind: "topic",
      slug: "delivery",
      body: "# Second\n",
      requireNoDraft: true,
    });
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.code).toBe("base-conflict");
    const status = await service.status();
    expect(status.drafts).toHaveLength(1);
    expect(status.drafts[0]).toMatchObject({ actor: "admin-1", source: "admin" });
  });

  test("rejects duplicate identity, invalid resource paths and dangling relations before commit", async () => {
    const { service, writer } = createHarness();
    const duplicate = await service.create({
      actor,
      kind: "topic",
      slug: "delivery",
      body: "# Topic: 重复\n",
      frontmatter: {
        token: "重复",
        catalog_visibility: "public",
        catalog_categories: ["工程"],
        related_projects: [],
        routing: [{ group: "engineering", match: ["repeat"] }],
      },
    });
    expect(duplicate.ok).toBe(false);

    const badResource = await service.writeResource({
      actor,
      kind: "policy",
      slug: "safe-release",
      path: "../escape.md",
      text: "x",
    });
    expect(badResource.ok).toBe(false);
    if (!badResource.ok) expect(badResource.error.code).toBe("validation");

    const unsupportedType = await service.writeResource({
      actor,
      kind: "policy",
      slug: "safe-release",
      path: "assets/tool.exe",
      base64: Buffer.from([0x4d, 0x5a]).toString("base64"),
    });
    expect(unsupportedType.ok).toBe(false);
    if (!unsupportedType.ok) expect(unsupportedType.error.message).toContain("not supported");

    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error("topic missing");
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      frontmatter: { related_projects: ["missing-project"] },
    });
    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(publish.status).toBe("invalid");
    expect(publish.error?.code).toBe("validation");
    expect(publish.error?.message).toContain("missing-project");
    expect(writer.refUpdates).toEqual([]);
    const status = await service.status({ batchId: publish.batchId });
    expect(status.drafts[0]?.status).toBe("draft");
  });

  test("moves an object and its generated artifact, updating relations in one commit", async () => {
    const { service, source, writer } = createHarness();
    const move = await service.move({
      actor,
      kind: "topic",
      slug: "delivery",
      toSlug: "reliable-delivery",
    });
    expect(move.ok).toBe(true);
    if (!move.ok) return;
    expect(move.value.draft?.targetSlug).toBe("reliable-delivery");
    expect(move.value.draft?.operation).toBe("move");

    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "reliable-delivery" }],
    });
    expect(publish.status).toBe("published");
    expect(writer.refUpdates).toHaveLength(1);

    const newTopic = `${PLAYBOOK_TOPIC_ROOT}reliable-delivery/TOPIC.md`;
    const newChecklist = `${PLAYBOOK_TOPIC_ROOT}reliable-delivery/assets/checklist.md`;
    const newReport = `${PLAYBOOK_TOPIC_REPORT_ROOT}reliable-delivery.json`;
    expect(writer.files.has(topicPath)).toBe(false);
    expect(writer.files.has(topicChecklist)).toBe(false);
    expect(writer.files.has(topicReport)).toBe(false);
    expect(bytesAt(writer.files, newTopic)).toContain("slug: reliable-delivery");
    expect(writer.files.has(newChecklist)).toBe(true);
    expect(writer.files.has(newReport)).toBe(true);
    expect(bytesAt(writer.files, policyPath)).toContain("primary_topic: reliable-delivery");

    const { snapshot } = await validatePlaybookCandidateFiles(writer.files);
    expect(snapshot.topics.map((topic) => topic.slug)).toEqual(["reliable-delivery"]);
    expect(snapshot.policies[0]?.frontmatter.primary_topic).toBe("reliable-delivery");
    const expectedHash = snapshot.topics[0]?.sourceHash;
    expect(publish.objects[0]?.hash).toBe(expectedHash);

    source.adopt(writer.files, writer.commit, writer.tree);
    const status = await service.status();
    expect(status.drafts).toEqual([]);
  });

  test("lists, writes and deletes object resources", async () => {
    const { service, writer } = createHarness();
    const before = await service.listResources({ actor, kind: "policy", slug: "safe-release" });
    expect(before.ok).toBe(true);
    if (!before.ok) return;
    expect(before.value.resources.map((entry) => entry.relativePath)).toEqual(["assets/verify.sh"]);

    const written = await service.writeResource({
      actor,
      kind: "policy",
      slug: "safe-release",
      path: "assets/notes.md",
      text: "# Notes\n",
    });
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    expect(written.value.mime).toBe("text/markdown");

    const read = await service.readResource({
      actor,
      kind: "policy",
      slug: "safe-release",
      path: "assets/notes.md",
    });
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value.text).toBe("# Notes\n");

    const deleted = await service.deleteResource({
      actor,
      kind: "policy",
      slug: "safe-release",
      path: "assets/verify.sh",
    });
    expect(deleted.ok).toBe(true);
    const afterDelete = await service.listResources({
      actor,
      kind: "policy",
      slug: "safe-release",
    });
    expect(afterDelete.ok).toBe(true);
    if (!afterDelete.ok) return;
    expect(afterDelete.value.resources.map((entry) => entry.relativePath)).toEqual([
      "assets/notes.md",
    ]);
    const staleRead = await service.readResource({
      actor,
      kind: "policy",
      slug: "safe-release",
      path: "assets/verify.sh",
    });
    expect(staleRead.ok).toBe(false);

    const publish = await service.publish({
      actor,
      objects: [{ kind: "policy", slug: "safe-release" }],
    });
    expect(publish.status).toBe("published");
    expect(writer.files.has(policyScript)).toBe(false);
    expect(bytesAt(writer.files, `${PLAYBOOK_POLICY_ROOT}safe-release/assets/notes.md`)).toBe(
      "# Notes\n"
    );
  });

  test("blocks deleting referenced objects and deletes the referenced policy once free", async () => {
    const { service, writer } = createHarness();
    const blocked = await service.delete({
      actor,
      kind: "project",
      slug: "blog-platform",
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.blockers).toEqual(["topic:delivery"]);
      expect(blocked.error.message).toContain("topic:delivery");
    }

    const removed = await service.delete({
      actor,
      kind: "policy",
      slug: "safe-release",
    });
    expect(removed.ok).toBe(true);
    const publish = await service.publish({
      actor,
      objects: [{ kind: "policy", slug: "safe-release" }],
    });
    expect(publish.status).toBe("published");
    expect(writer.files.has(policyPath)).toBe(false);
    expect(writer.files.has(policyScript)).toBe(false);
    const { projection } = await validatePlaybookCandidateFiles(writer.files);
    expect(projection.public.catalog.topic_details[0]?.policy_skills).toEqual([]);
  });

  test("creates a new policy through a draft and publishes it", async () => {
    const { service, writer } = createHarness();
    const missing = await service.create({
      actor,
      kind: "policy",
      slug: "strict-release",
      body: "# Strict Release\n",
      frontmatter: {
        description: "Strict policy",
        primary_topic: "delivery",
        visibility: "public",
      },
    });
    expect(missing.ok).toBe(false);

    const created = await service.create({
      actor,
      kind: "policy",
      slug: "strict-release",
      body: "# Strict Release\n\nStrict instructions.",
      frontmatter: {
        name: "Strict Release",
        description: "Strict policy",
        primary_topic: "delivery",
        visibility: "public",
        policy_dependencies: ["safe-release"],
      },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.draft?.operation).toBe("create");

    const publish = await service.publish({
      actor,
      objects: [{ kind: "policy", slug: "strict-release" }],
    });
    expect(publish.status).toBe("published");
    expect(publish.objects[0]?.baseHash).toBeNull();
    expect(bytesAt(writer.files, `${PLAYBOOK_POLICY_ROOT}strict-release/SKILL.md`)).toContain(
      "Strict instructions"
    );
    const status = await service.status();
    expect(status.audits.some((audit) => audit.action === "create" && audit.result === "ok")).toBe(
      true
    );
  });

  test("moves a new topic draft and publishes it under the new identity", async () => {
    const { service, writer } = createHarness();
    const created = await service.create({
      actor,
      kind: "topic",
      slug: "new-topic",
      body: "# New Topic\n\n## Definition\n\nNew definition.",
      frontmatter: {
        catalog_visibility: "public",
        catalog_categories: ["工程"],
        related_projects: [],
        routing: [{ group: "engineering", match: ["new"] }],
      },
    });
    expect(created.ok).toBe(true);
    const moved = await service.move({
      actor,
      kind: "topic",
      slug: "new-topic",
      toSlug: "renamed-topic",
    });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.value.key).toBe("topic:renamed-topic");
    expect(moved.value.draft?.effectiveSlug).toBe("renamed-topic");

    const detail = await service.get({ kind: "topic", slug: "renamed-topic" });
    expect(detail.ok).toBe(true);
    if (!detail.ok) return;
    expect(detail.value.documentText).toContain("New definition");

    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "renamed-topic" }],
    });
    expect(publish.status).toBe("published");
    expect(writer.files.has(`${PLAYBOOK_TOPIC_ROOT}new-topic/TOPIC.md`)).toBe(false);
    expect(writer.files.has(`${PLAYBOOK_TOPIC_ROOT}renamed-topic/TOPIC.md`)).toBe(true);
  });

  test("keeps authoring available when GitHub is unreachable", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "" },
      sourceTransport: null,
      writeTransport: null,
      clock: { now: () => new Date("2026-11-29T00:00:00.000Z") },
      generateId: () => `offline-${++sequence}`,
    });

    const listed = await service.list();
    expect(listed.map((entry) => entry.key)).toContain("topic:delivery");
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    expect(topic.ok).toBe(true);
    if (!topic.ok) return;

    const updated = await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n源库不可达时仍可编辑。\n",
    });
    expect(updated.ok).toBe(true);

    const preview = await service.preview({ kind: "topic", slug: "delivery" });
    expect(preview.ok).toBe(true);

    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(publish.status).toBe("published");
    expect(publish.commit).toBeNull();
  });

  test("records a moved pending create under the identity the draft now holds", async () => {
    const { service } = createHarness();
    const revision = {
      actorKind: "mcp" as const,
      actorId: "pat-1",
      surface: "mcp",
      tool: "playbook.move",
      requestId: null,
      approvalId: null,
      reason: "改名",
    };
    const created = await service.create(
      {
        actor,
        kind: "topic",
        slug: "moving-topic",
        body: "# Moving Topic\n\n## Definition\n\nMoved definition.",
        frontmatter: {
          catalog_visibility: "public",
          catalog_categories: ["工程"],
          related_projects: [],
          routing: [{ group: "engineering", match: ["moving"] }],
        },
      },
      undefined,
      revision
    );
    expect(created.ok).toBe(true);

    const moved = await service.move(
      { actor, kind: "topic", slug: "moving-topic", toSlug: "moved-topic" },
      undefined,
      revision
    );
    expect(moved.ok).toBe(true);

    const [row] = db
      .select()
      .from(contentRevisions)
      .where(eq(contentRevisions.changeKind, "update_draft"))
      .all();
    expect(row?.contentKey).toBe("topic:moved-topic");
    expect(row?.slug).toBe("moved-topic");
    if (!row) throw new Error("move revision missing");

    // The after state comes from the draft the move left behind, at its new key.
    const detail = await getContentRevision(row.id);
    expect(detail.afterUnavailable).toBe(false);
    // The after side is the moved draft, not the library object still at the old key.
    expect(detail.documents.some((entry) => entry.after?.includes("Moved definition"))).toBe(true);
  });

  test("keeps the content publish when the repository mirror fails", async () => {
    const { service, writer } = createHarness();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error("topic missing");
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n失败正文。\n",
    });
    writer.failCreateCommit = new Error("GitHub is unavailable");
    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(publish.status).toBe("published");
    expect(publish.commit).toBeNull();
    expect(writer.refUpdates).toEqual([]);
    const status = await service.status({ batchId: publish.batchId });
    expect(status.drafts).toEqual([]);
  });

  test("retries failed mirror batches explicitly", async () => {
    const { service, source, writer } = createHarness();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error("topic missing");
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n镜像重试正文。\n",
    });
    writer.failCreateCommit = new Error("GitHub is unavailable");
    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(publish.status).toBe("published");
    writer.failCreateCommit = null;

    const retried = await service.retryMirrors();
    expect(retried.status).toBe("mirrored");
    expect(retried.mirrored).toBe(1);
    const retriedCommit = retried.results[0]?.commit ?? null;
    expect(retriedCommit).not.toBeNull();
    expect(writer.refUpdates).toEqual([retriedCommit]);
    expect(writer.commit).toBe(retriedCommit);
    expect(writer.messages.at(-1)).toContain(`publish ${publish.batchId}`);
    expect(bytesAt(writer.files, topicPath)).toContain("镜像重试正文");
    source.adopt(writer.files, writer.commit, writer.tree);
    const diff = await service.diff();
    expect(diff.items.find((item) => item.key === "topic:delivery")?.state).toBe("synced");
    const status = await service.status({ batchId: publish.batchId });
    expect(status.batches[0]?.batch.mirrorStatus).toBe("mirrored");
    expect(status.audits.some((entry) => entry.action === "mirror_retry")).toBe(true);
    await expect(service.retryMirrors({ batchId: publish.batchId })).rejects.toThrow(
      /No mirror plan/u
    );
  });

  test("coalesces pending mirror plans so retry mirrors all published objects", async () => {
    const { service, writer } = createHarness();
    writer.failCreateCommit = new Error("GitHub is unavailable");
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error("topic missing");
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n第一批待镜像正文。\n",
    });
    const first = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(first.status).toBe("published");

    const project = await service.get({ kind: "project", slug: "blog-platform" });
    if (!project.ok) throw new Error("project missing");
    await service.update({
      actor,
      kind: "project",
      slug: "blog-platform",
      baseHash: project.value.baseHash,
      body: "# Blog Platform\n\n第二批待镜像正文。\n",
    });
    const second = await service.publish({
      actor,
      objects: [{ kind: "project", slug: "blog-platform" }],
    });
    expect(second.status).toBe("published");
    expect(bytesAt(writer.files, topicPath)).not.toContain("第一批待镜像正文");

    writer.failCreateCommit = null;
    const retried = await service.retryMirrors();
    expect(retried.mirrored).toBe(1);
    expect(retried.results.map((entry) => entry.batchId)).toEqual([second.batchId]);
    expect(writer.refUpdates).toEqual([retried.results[0]?.commit]);
    expect(writer.commit).toBe(retried.results[0]?.commit);
    expect(writer.messages.at(-1)).toContain(`publish ${second.batchId}`);
    expect(writer.treeEntries.at(-1)?.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([topicPath, projectPath])
    );
    expect(bytesAt(writer.files, topicPath)).toContain("第一批待镜像正文");
    expect(bytesAt(writer.files, projectPath)).toContain("第二批待镜像正文");
    const status = await service.status({ batchId: second.batchId });
    expect(status.batches[0]?.batch.mirrorStatus).toBe("mirrored");
    const firstStatus = await service.status({ batchId: first.batchId });
    expect(firstStatus.batches[0]?.batch.mirrorStatus).toBe("mirrored");
    expect(firstStatus.batches[0]?.batch.mirrorCommit).toBe(retried.results[0]?.commit);
  });

  test("does not coalesce an in-flight async mirror batch", async () => {
    const source = new SourceHarness(fixtureFiles());
    const writer = new FakeWriter(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: writer,
      clock: { now: () => new Date("2026-11-29T00:00:00.000Z") },
      generateId: () => `async-${++sequence}`,
      asyncMirror: true,
    });
    const gate = Promise.withResolvers<void>();
    writer.blockNextCommit = gate.promise;
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error("topic missing");
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n异步镜像第一批正文。\n",
    });
    const first = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(first.status).toBe("published");
    const store = new PlaybookActionStore();
    expect(store.getMirrorPlan(first.batchId)).not.toBeNull();
    expect(store.getBatch(first.batchId)?.batch.mirrorStatus).toBe("pending");

    writer.failCreateCommit = new Error("second mirror failed");
    const project = await service.get({ kind: "project", slug: "blog-platform" });
    if (!project.ok) throw new Error("project missing");
    await service.update({
      actor,
      kind: "project",
      slug: "blog-platform",
      baseHash: project.value.baseHash,
      body: "# Blog Platform\n\n异步镜像第二批正文。\n",
    });
    const second = await service.publish({
      actor,
      objects: [{ kind: "project", slug: "blog-platform" }],
    });
    expect(second.status).toBe("published");
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (store.getBatch(second.batchId)?.batch.mirrorStatus === "failed") break;
      await Promise.resolve();
    }
    expect(store.getMirrorPlan(first.batchId)).not.toBeNull();
    expect(store.getBatch(first.batchId)?.batch.mirrorStatus).toBe("pending");
    expect(store.getBatch(second.batchId)?.batch.mirrorStatus).toBe("failed");

    writer.failCreateCommit = null;
    gate.resolve();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const status = store.getBatch(first.batchId)?.batch.mirrorStatus;
      if (status !== "pending") break;
      await Promise.resolve();
    }
    expect(store.getBatch(first.batchId)?.batch.mirrorStatus).not.toBe("pending");
  });

  test("maps mirror retry ref conflicts to base-conflict", async () => {
    const { service, writer } = createHarness();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error("topic missing");
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n镜像冲突重试正文。\n",
    });
    writer.failCreateCommit = new Error("GitHub is unavailable");
    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    writer.failCreateCommit = null;
    writer.failUpdateRef = new ContentRepoError("conflict", "GitHub rejected the update: 409");
    const retried = await service.retryMirrors({ batchId: publish.batchId });
    expect(retried.status).toBe("failed");
    expect(retried.results[0]?.errorCode).toBe("base-conflict");
    const status = await service.status({ batchId: publish.batchId });
    expect(status.audits.find((entry) => entry.action === "mirror_retry")?.errorCode).toBe(
      "base-conflict"
    );
  });

  test("limits mirror retry candidates across multiple pending plans", async () => {
    const source = new SourceHarness(fixtureFiles());
    const writer = new FakeWriter(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: writer,
      clock: { now: () => new Date("2026-11-29T00:00:00.000Z") },
      generateId: () => `limit-${++sequence}`,
    });
    writer.failCreateCommit = new Error("GitHub is unavailable");
    const versions = ["第一批", "第二批", "第三批", "第四批"];
    for (const [index, version] of versions.entries()) {
      const topic = await service.get({ kind: "topic", slug: "delivery" });
      if (!topic.ok) throw new Error("topic missing");
      await service.update({
        actor,
        kind: "topic",
        slug: "delivery",
        baseHash: topic.value.baseHash,
        body: `# Topic: 可靠交付\n\n${version}待镜像正文。\n`,
      });
      const publish = await service.publish({
        actor,
        objects: [{ kind: "topic", slug: "delivery" }],
      });
      expect(publish.status).toBe("published");
      advanceCurrentProvenance(index + 1);
    }

    const store = new PlaybookActionStore();
    expect(store.countMirrorRetryCandidates()).toBe(4);
    writer.failCreateCommit = null;
    const retried = await service.retryMirrors();
    expect(retried.status).toBe("failed");
    expect(retried.results).toHaveLength(3);
    expect(store.countMirrorRetryCandidates()).toBe(1);
    const limited = await service.retryMirrors({ limit: 1 });
    expect(limited.results).toHaveLength(1);
    expect(limited.results[0]?.status).toBe("failed");
    expect(store.countMirrorRetryCandidates()).toBe(0);
    expect(writer.refUpdates).toEqual([]);
  });

  test("does not coalesce mirror plans across a content lineage reset", async () => {
    const source = new SourceHarness(fixtureFiles());
    const writer = new FakeWriter(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: writer,
      clock: { now: () => new Date("2026-11-29T00:00:00.000Z") },
      generateId: () => `lineage-${++sequence}`,
    });
    writer.failCreateCommit = new Error("GitHub is unavailable");
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error("topic missing");
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n第一代镜像正文。\n",
    });
    const first = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(first.status).toBe("published");

    const resetFiles = fixtureFiles();
    resetFiles[topicPath] = String(resetFiles[topicPath]).replace(
      "可靠交付定义。",
      "重置后的定义。"
    );
    await adoptSourceFiles(source, resetFiles);

    const current = await service.get({ kind: "topic", slug: "delivery" });
    if (!current.ok) throw new Error("topic missing after reset");
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: current.value.baseHash,
      body: "# Topic: 可靠交付\n\n第二代镜像正文。\n",
    });
    const second = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(second.status).toBe("published");
    const store = new PlaybookActionStore();
    expect(store.countMirrorRetryCandidates()).toBe(2);

    writer.failCreateCommit = null;
    const retried = await service.retryMirrors();
    expect(retried.results).toHaveLength(2);
    expect(retried.mirrored).toBe(1);
    expect(retried.results.find((entry) => entry.status === "failed")?.errorCode).toBe(
      "base-conflict"
    );
    expect(bytesAt(writer.files, topicPath)).toContain("第二代镜像正文");
    expect(bytesAt(writer.files, topicPath)).not.toContain("第一代镜像正文");
  });

  test("clears a stale mirror plan when newer provenance advanced", async () => {
    const { service, writer } = createHarness();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error("topic missing");
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n第一个镜像失败正文。\n",
    });
    writer.failCreateCommit = new Error("GitHub is unavailable");
    const first = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(first.status).toBe("published");
    writer.failCreateCommit = null;
    advanceCurrentProvenance(1);

    const refUpdates = writer.refUpdates.length;
    const retried = await service.retryMirrors({
      batchId: first.batchId,
      reason: "retry stale",
    });
    expect(retried.status).toBe("failed");
    expect(retried.results[0]?.errorCode).toBe("base-conflict");
    expect(writer.refUpdates).toHaveLength(refUpdates);
    const status = await service.status({ batchId: first.batchId });
    expect(status.batches[0]?.batch.mirrorStatus).toBe("failed");
    const audit = status.audits.find((entry) => entry.action === "mirror_retry");
    expect(audit?.errorCode).toBe("base-conflict");
    expect(audit?.reason).toBe("retry stale");
    await expect(service.retryMirrors({ batchId: first.batchId })).rejects.toThrow(
      /No mirror plan/u
    );
  });

  test("rejects mirror retry when only private source content changed", async () => {
    const files = privateFixtureFiles();
    const source = new SourceHarness(files);
    const writer = new FakeWriter(files);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: writer,
      clock: { now: () => new Date("2026-11-29T00:00:00.000Z") },
      generateId: () => `private-${++sequence}`,
    });
    await adoptSource(source);
    const initial = await service.get({ kind: "topic", slug: "internal" });
    if (!initial.ok) throw new Error("private topic missing");
    writer.failCreateCommit = new Error("GitHub is unavailable");
    await service.update({
      actor,
      kind: "topic",
      slug: "internal",
      baseHash: initial.value.baseHash,
      baseCommit: initial.value.baseCommit,
      body: "# Topic: 内部\n\n第一次私有改动。\n",
    });
    const first = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "internal" }],
    });
    expect(first.status).toBe("published");
    const changed = privateFixtureFiles();
    changed[`${PLAYBOOK_TOPIC_ROOT}internal/TOPIC.md`] = document(
      {
        slug: "internal",
        token: "内部",
        catalog_visibility: "private",
        catalog_categories: ["工程"],
        related_projects: [],
        routing: [{ group: "engineering", match: ["internal"] }],
      },
      "# Topic: 内部\n\n远端私有改动。\n"
    );
    const before = new PlaybookSnapshotStore().getCurrent();
    await adoptSourceFiles(source, changed);
    const after = new PlaybookSnapshotStore().getCurrent();
    expect(after?.contentHash).toBe(before?.contentHash);
    expect(after?.sourceIdentity.contentHash).not.toBe(before?.sourceIdentity.contentHash);

    const retried = await service.retryMirrors({ batchId: first.batchId });
    expect(retried.status).toBe("failed");
    expect(retried.results[0]?.errorCode).toBe("base-conflict");
    expect(writer.refUpdates).toHaveLength(0);
    const status = await service.status({ batchId: first.batchId });
    expect(status.batches[0]?.batch.mirrorStatus).toBe("failed");
    const audit = status.audits.find((entry) => entry.action === "mirror_retry");
    expect(audit?.errorCode).toBe("base-conflict");
    await expect(service.retryMirrors({ batchId: first.batchId })).rejects.toThrow(
      /No mirror plan/u
    );
  });

  test("treats drafts as private until publish leaves the base snapshot unchanged", async () => {
    const { service, writer } = createHarness();
    const current = await service.get({ kind: "project", slug: "blog-platform" });
    if (!current.ok) throw new Error("project missing");
    await service.update({
      actor,
      kind: "project",
      slug: "blog-platform",
      baseHash: current.value.baseHash,
      record: { description: "Draft description" },
    });
    expect(writer.files.get(projectRecordPath)).toBeDefined();
    expect(bytesAt(writer.files, projectRecordPath)).toContain("Blog platform");

    const publish = await service.publish({
      actor,
      objects: [{ kind: "project", slug: "blog-platform" }],
    });
    expect(publish.status).toBe("published");
    expect(bytesAt(writer.files, projectRecordPath)).toContain("Draft description");
    const parsed = parsePlaybookDocumentText(bytesAt(writer.files, projectPath));
    expect(parsed.frontmatter.slug).toBe("blog-platform");
  });

  test("auto-merges non-overlapping frontmatter and body edits", async () => {
    const { service, source, writer } = createHarness();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error("topic missing");

    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n本地发布。\n\n## Definition\n\n可靠交付定义。",
    });
    const remote = new Map(writer.files);
    remote.set(
      topicPath,
      new TextEncoder().encode(
        document(
          {
            slug: "delivery",
            token: "远端交付",
            catalog_visibility: "public",
            catalog_categories: ["工程"],
            related_projects: ["blog-platform"],
            routing: [{ group: "engineering", match: ["delivery"] }],
          },
          "# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n可靠交付定义。"
        )
      )
    );
    source.adopt(remote, commitB, treeB);

    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(publish.status).toBe("published");
    expect(publish.objects[0]?.status).toBe("pushed");
    expect(writer.refUpdates).toHaveLength(1);
    const merged = bytesAt(writer.files, topicPath);
    expect(merged).toContain("token: 远端交付");
    expect(merged).toContain("本地发布。");
    expect(merged).not.toContain("稳定发布。");

    const status = await service.status({ batchId: publish.batchId });
    expect(
      status.audits.some(
        (audit) =>
          audit.action === "merge" && audit.result === "merged" && audit.slug === "delivery"
      )
    ).toBe(true);
  });

  test("reports structured conflicts for overlapping field and section edits", async () => {
    const { service, source, writer } = createHarness();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error("topic missing");

    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      frontmatter: { token: "本地交付" },
      body: "# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n本地定义。",
    });
    const remote = new Map(writer.files);
    remote.set(
      topicPath,
      new TextEncoder().encode(
        document(
          {
            slug: "delivery",
            token: "远端交付",
            catalog_visibility: "public",
            catalog_categories: ["工程"],
            related_projects: ["blog-platform"],
            routing: [{ group: "engineering", match: ["delivery"] }],
          },
          "# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n远端定义。"
        )
      )
    );
    source.adopt(remote, commitB, treeB);

    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(publish.status).toBe("conflict");
    expect(publish.commit).toBeNull();
    expect(writer.refUpdates).toEqual([]);
    const conflicts = publish.objects[0]?.error?.conflicts ?? [];
    const field = conflicts.find(
      (conflict) => conflict.target === "frontmatter" && conflict.field === "token"
    );
    expect(field).toMatchObject({ base: "可靠交付", local: "本地交付", remote: "远端交付" });
    expect(field?.localLine).toBeGreaterThan(0);
    const body = conflicts.find((conflict) => conflict.target === "body");
    expect(body?.section).toBe("Definition");
    expect(body?.base).toContain("可靠交付定义。");
    expect(body?.local).toContain("本地定义。");
    expect(body?.remote).toContain("远端定义。");
    expect(body?.localLine).toBeGreaterThan(0);
    expect(publish.error?.conflicts?.length).toBe(conflicts.length);

    const draft = await service.get({ kind: "topic", slug: "delivery" });
    if (!draft.ok) throw new Error("draft missing");
    expect(draft.value.draftDocumentText).toContain("本地定义。");
    expect(draft.value.draftDocumentText).toContain("token: 本地交付");
    const status = await service.status({ batchId: publish.batchId });
    expect(
      status.audits.some((audit) => audit.action === "merge" && audit.result === "conflict")
    ).toBe(true);
  });

  test("one merge conflict rejects a multi-object batch without persisting clean merges", async () => {
    const { service, source, writer } = createHarness();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    const policy = await service.get({ kind: "policy", slug: "safe-release" });
    if (!topic.ok || !policy.ok) throw new Error("fixture missing");

    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      body: "# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n本地定义。",
    });
    await service.update({
      actor,
      kind: "policy",
      slug: "safe-release",
      baseHash: policy.value.baseHash,
      frontmatter: { description: "Local release policy" },
    });
    const remote = new Map(writer.files);
    remote.set(
      topicPath,
      new TextEncoder().encode(
        document(
          {
            slug: "delivery",
            token: "可靠交付",
            catalog_visibility: "public",
            catalog_categories: ["工程"],
            related_projects: ["blog-platform"],
            routing: [{ group: "engineering", match: ["delivery"] }],
          },
          "# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n远端定义。"
        )
      )
    );
    remote.set(
      policyPath,
      new TextEncoder().encode(
        document(
          {
            slug: "safe-release",
            name: "Safe Release",
            description: "Release policy",
            primary_topic: "delivery",
            visibility: "public",
            policy_dependencies: [],
          },
          "# Safe Release\n\nRemote release instructions."
        )
      )
    );
    source.adopt(remote, commitB, treeB);

    const publish = await service.publish({
      actor,
      objects: [
        { kind: "topic", slug: "delivery" },
        { kind: "policy", slug: "safe-release" },
      ],
    });
    expect(publish.status).toBe("conflict");
    expect(writer.refUpdates).toEqual([]);
    expect(writer.messages).toEqual([]);
    expect(publish.objects.map((item) => item.status)).toEqual(["conflict", "conflict"]);
    expect(publish.objects[0]?.error?.conflicts?.length).toBeGreaterThan(0);
    expect(publish.objects[1]?.error?.conflicts).toBeUndefined();

    const policyDraft = await service.get({ kind: "policy", slug: "safe-release" });
    if (!policyDraft.ok) throw new Error("policy draft missing");
    expect(policyDraft.value.draftDocumentText).not.toContain("Remote release instructions.");
    expect(policyDraft.value.draftDocumentText).toContain("Release instructions.");
    const status = await service.status({ batchId: publish.batchId });
    const mergeAudits = status.audits.filter((audit) => audit.action === "merge");
    expect(mergeAudits.map((audit) => audit.result).sort()).toEqual(["conflict", "merged"]);
  });

  test("resolves conflicts and republishes every object in one commit", async () => {
    const { service, source, writer } = createHarness();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    const policy = await service.get({ kind: "policy", slug: "safe-release" });
    if (!topic.ok || !policy.ok) throw new Error("fixture missing");

    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      frontmatter: { token: "本地交付" },
      body: "# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n本地定义。",
    });
    await service.update({
      actor,
      kind: "policy",
      slug: "safe-release",
      baseHash: policy.value.baseHash,
      frontmatter: { description: "Local release policy" },
    });
    const remote = new Map(writer.files);
    remote.set(
      topicPath,
      new TextEncoder().encode(
        document(
          {
            slug: "delivery",
            token: "远端交付",
            catalog_visibility: "public",
            catalog_categories: ["工程"],
            related_projects: ["blog-platform"],
            routing: [{ group: "engineering", match: ["delivery"] }],
          },
          "# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n远端定义。"
        )
      )
    );
    remote.set(
      policyPath,
      new TextEncoder().encode(
        document(
          {
            slug: "safe-release",
            name: "Safe Release",
            description: "Release policy",
            primary_topic: "delivery",
            visibility: "public",
            policy_dependencies: [],
          },
          "# Safe Release\n\nRemote release instructions."
        )
      )
    );
    source.adopt(remote, commitB, treeB);

    const conflicted = await service.publish({
      actor,
      objects: [
        { kind: "topic", slug: "delivery" },
        { kind: "policy", slug: "safe-release" },
      ],
    });
    expect(conflicted.status).toBe("conflict");
    const conflicts = conflicted.objects[0]?.error?.conflicts ?? [];
    const resolutions = conflicts.map((conflict) => ({
      conflictId: conflict.id,
      choice: conflict.target === "body" ? ("local" as const) : ("remote" as const),
    }));

    const published = await service.publish({
      actor,
      objects: [
        { kind: "topic", slug: "delivery", resolutions },
        { kind: "policy", slug: "safe-release" },
      ],
    });
    expect(published.status).toBe("published");
    expect(published.objects.map((item) => item.status)).toEqual(["pushed", "pushed"]);
    expect(writer.refUpdates).toHaveLength(1);
    expect(writer.treeEntries).toHaveLength(1);
    const merged = bytesAt(writer.files, topicPath);
    expect(merged).toContain("token: 远端交付");
    expect(merged).toContain("本地定义。");
    const policyText = bytesAt(writer.files, policyPath);
    expect(parsePlaybookDocumentText(policyText).frontmatter.description).toBe(
      "Local release policy"
    );
    expect(policyText).toContain("Remote release instructions.");

    const status = await service.status({ batchId: published.batchId });
    expect(status.drafts.every((draft) => draft.baseCommit === commitB)).toBe(true);
    expect(status.drafts.every((draft) => draft.baseHash !== null)).toBe(true);
    expect(status.batches[0]?.items.every((item) => item.baseCommit === commitB)).toBe(true);

    source.adopt(writer.files, writer.commit, writer.tree);
    expect((await service.status()).drafts).toEqual([]);
  });

  test("publishes from content authority despite an unadopted source deletion", async () => {
    const files = fixtureFiles();
    const source = new SourceHarness(files);
    const writer = new FakeWriter(files);
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: writer,
    });
    const policy = await service.get({ kind: "policy", slug: "safe-release" });
    if (!policy.ok) throw new Error("policy missing");
    await service.update({
      actor,
      kind: "policy",
      slug: "safe-release",
      baseHash: policy.value.baseHash,
      body: "# Safe Release\n\n本地发布规则。",
    });
    const withoutPolicy = new Map(writer.files);
    withoutPolicy.delete(policyPath);
    withoutPolicy.delete(policyScript);
    source.adopt(withoutPolicy, commitB, treeB);

    const published = await service.publish({
      actor,
      objects: [{ kind: "policy", slug: "safe-release" }],
    });
    expect(published.status).toBe("published");
    expect(bytesAt(writer.files, policyPath)).toContain("本地发布规则。");
    expect((await service.status()).drafts).toEqual([]);
  });
});

describe("adopted Playbook version reads", () => {
  test("serves objects, detail and preview from the adopted version without upstream access", async () => {
    await adoptSource(new SourceHarness(fixtureFiles()));
    const service = unavailableService();

    const listed = await service.list();
    expect(listed.map((entry) => entry.key)).toEqual([
      "policy:safe-release",
      "project:blog-platform",
      "topic:delivery",
    ]);
    expect(listed.every((entry) => entry.draft === null)).toBe(true);

    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error(topic.error.message);
    expect(topic.value.source?.body).toContain("可靠交付定义");
    expect(topic.value.baseCommit).toBe(commitA);

    const preview = await service.preview({ kind: "policy", slug: "safe-release" });
    if (!preview.ok) throw new Error(preview.error.message);
    expect(preview.value.public?.title).toBe("Safe Release");
    expect(preview.value.full?.title).toBe("Safe Release");
    expect(preview.value.publicError).toBeNull();
  });

  test("derives the public preview from the adopted public projection", async () => {
    await adoptSource(new SourceHarness(privateFixtureFiles()));
    const preview = await unavailableService().preview({ kind: "topic", slug: "internal" });
    if (!preview.ok) throw new Error(preview.error.message);
    expect(preview.value.visibility).toBe("private");
    expect(preview.value.public).toBeNull();
    expect(preview.value.full?.title).toBe("内部");
  });

  test("keeps the adopted version when upstream moves without adoption", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    const previous = bytesAt(moved, topicPath);
    moved.set(topicPath, bytesOf(previous.replace("可靠交付定义。", "上游新正文。")));
    source.adopt(moved, commitB, treeB);

    const service = unavailableService();
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error(topic.error.message);
    expect(topic.value.source?.body).toContain("可靠交付定义");
    expect(topic.value.baseCommit).toBe(commitA);

    const preview = await service.preview({ kind: "topic", slug: "delivery" });
    if (!preview.ok) throw new Error(preview.error.message);
    const sections = (preview.value.public?.sections ?? [])
      .map((section) => section.markdown)
      .join("\n");
    expect(sections).toContain("可靠交付定义");

    const status = await service.status();
    expect(status.adopted?.commit).toBe(commitA);
    expect(status.adopted?.repository).toBe(repository);
    expect(status.drafts).toEqual([]);
  });

  test("reports an explicit unavailable state when no version is adopted", async () => {
    const service = unavailableService();
    await expect(service.list()).rejects.toMatchObject({ code: "unavailable" });

    const detail = await service.get({ kind: "topic", slug: "delivery" });
    expect(detail.ok).toBe(false);
    if (!detail.ok) expect(detail.error.code).toBe("unavailable");

    const status = await service.status();
    expect(status.adopted).toBeNull();
    expect(status.drift).toEqual({
      state: "unknown",
      candidateCommit: null,
      checkedAt: null,
      message: null,
    });
  });

  test("keeps every draft mutation on the adopted version without upstream access", async () => {
    await adoptSource(new SourceHarness(fixtureFiles()));
    const service = unavailableService();

    const created = await service.create({
      actor,
      kind: "topic",
      slug: "adopted-topic",
      body: "# Topic: Adopted\n\n## Definition\n\nAdopted definition.",
      frontmatter: {
        token: "已采用主题",
        catalog_visibility: "public",
        catalog_categories: ["工程"],
        related_projects: [],
        routing: [{ group: "engineering", match: ["adopted"] }],
      },
    });
    if (!created.ok) throw new Error(created.error.message);
    expect(created.value.draft?.operation).toBe("create");

    const written = await service.writeResource({
      actor,
      kind: "topic",
      slug: "adopted-topic",
      path: "assets/note.md",
      text: "# Note\n",
    });
    expect(written.ok).toBe(true);

    const read = await service.readResource({
      actor,
      kind: "topic",
      slug: "adopted-topic",
      path: "assets/note.md",
    });
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value.text).toContain("# Note");

    const removed = await service.deleteResource({
      actor,
      kind: "topic",
      slug: "adopted-topic",
      path: "assets/note.md",
    });
    expect(removed.ok).toBe(true);

    const moved = await service.move({
      actor,
      kind: "topic",
      slug: "adopted-topic",
      toSlug: "adopted-renamed",
      baseHash: null,
    });
    expect(moved.ok).toBe(true);
    if (moved.ok) expect(moved.value.slug).toBe("adopted-renamed");

    const deletion = await service.delete({
      actor,
      kind: "policy",
      slug: "safe-release",
    });
    expect(deletion.ok).toBe(true);
    if (deletion.ok) expect(deletion.value.draft?.operation).toBe("delete");
  });

  test("edits on the adopted base ignore unadopted upstream movement", async () => {
    const files = fixtureFiles();
    const source = new SourceHarness(files);
    const writer = new FakeWriter(files);
    await adoptSource(source);

    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    moved.set(
      topicPath,
      bytesOf(bytesAt(moved, topicPath).replace("可靠交付定义。", "远端新定义。"))
    );
    source.adopt(moved, commitB, treeB);

    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: writer,
    });
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error(topic.error.message);
    expect(topic.value.baseCommit).toBe(commitA);

    const update = await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: topic.value.baseHash,
      baseCommit: topic.value.baseCommit,
      frontmatter: { token: "新交付" },
    });
    expect(update.ok).toBe(true);
    if (!update.ok) throw new Error(update.error.message);
    expect(update.value.baseCommit).toBe(commitA);

    const publish = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(publish.status).toBe("published");
    const merged = bytesAt(writer.files, topicPath);
    expect(merged).toContain("token: 新交付");
    expect(merged).toContain("可靠交付定义。");
    expect(merged).not.toContain("远端新定义。");
  });

  test("pulls changed objects from the source library", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    moved.set(
      topicPath,
      bytesOf(bytesAt(moved, topicPath).replace("可靠交付定义。", "拉取定义。"))
    );
    source.adopt(moved, commitB, treeB);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });

    const pulled = await service.pull({ actor });
    expect(pulled.status).toBe("merged");
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error(topic.error.message);
    expect(topic.value.source?.body).toContain("拉取定义");
  });

  test("preserves generated artifacts when pulling into an empty content library", async () => {
    const source = new SourceHarness(fixtureFiles());
    db.delete(playbookSyncBaselines).run();
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });

    const pulled = await service.pull({ actor });
    expect(pulled.status).toBe("merged");
    const snapshot = new PlaybookSnapshotStore().getCurrent()?.sourceSnapshot;
    expect(snapshot?.artifacts.map((artifact) => artifact.path).sort()).toEqual(
      [projectFingerprint, topicReport].sort()
    );
  });

  test("diffs and pulls remote-only generated artifact changes", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    moved.set(topicReport, bytesOf(JSON.stringify({ tags: ["remote-artifact"] })));
    source.adopt(moved, commitB, treeB);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });

    const diff = await service.diff();
    const item = diff.items.find((entry) => entry.key === "topic:delivery");
    expect(item?.state).toBe("to-pull");
    expect(item?.files.some((file) => file.path === topicReport)).toBe(true);

    const pulled = await service.pull({ actor });
    expect(pulled.status).toBe("merged");
    const artifact = new PlaybookSnapshotStore()
      .getCurrent()
      ?.sourceSnapshot?.artifacts.find((entry) => entry.path === topicReport);
    expect(artifact?.text ?? new TextDecoder().decode(artifact?.bytes)).toContain(
      "remote-artifact"
    );
  });

  test("pulls remote artifact changes when local source changed but remote source matches baseline", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });
    const current = await service.get({ kind: "topic", slug: "delivery" });
    if (!current.ok) throw new Error(current.error.message);
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: current.value.baseHash,
      body: "# Topic: 可靠交付\n\n本地正文。\n",
    });
    const published = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(published.status).toBe("published");

    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    moved.set(topicReport, bytesOf(JSON.stringify({ tags: ["remote-artifact"] })));
    source.adopt(moved, commitB, treeB);

    const diff = await service.diff();
    expect(diff.items.find((entry) => entry.key === "topic:delivery")?.state).toBe("to-pull");
    const pulled = await service.pull({ actor });
    expect(pulled.status).toBe("merged");
    const artifact = new PlaybookSnapshotStore()
      .getCurrent()
      ?.sourceSnapshot?.artifacts.find((entry) => entry.path === topicReport);
    expect(artifact?.text ?? new TextDecoder().decode(artifact?.bytes)).toContain(
      "remote-artifact"
    );
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error(topic.error.message);
    expect(topic.value.source?.body).toContain("本地正文");
  });

  test("diffs remote changes without writing to the content library", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    moved.set(
      topicPath,
      bytesOf(bytesAt(moved, topicPath).replace("可靠交付定义。", "差异定义。"))
    );
    source.adopt(moved, commitB, treeB);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });

    const diff = await service.diff();
    expect(diff.status).toBe("ready");
    expect(diff.counts["to-pull"]).toBe(1);
    expect(diff.items.find((item) => item.key === "topic:delivery")?.state).toBe("to-pull");
    expect(diff.counts.synced).toBe(diff.items.length - 1);

    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error(topic.error.message);
    expect(topic.value.source?.body).not.toContain("差异定义");
  });

  test("classifies local-only changes as to-push and keeps pull idempotent", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });
    const current = await service.get({ kind: "topic", slug: "delivery" });
    if (!current.ok) throw new Error(current.error.message);
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: current.value.baseHash,
      baseCommit: current.value.baseCommit,
      body: "# Topic: 可靠交付\n\n本地发布正文。\n",
    });
    const published = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(published.status).toBe("published");

    const diff = await service.diff();
    expect(diff.items.find((item) => item.key === "topic:delivery")?.state).toBe("to-push");
    expect(diff.counts["to-pull"]).toBe(0);
    const pulled = await service.pull({ actor });
    expect(pulled.status).toBe("unchanged");
  });

  test("advances the baseline after a clean no-op merge", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });
    const current = await service.get({ kind: "topic", slug: "delivery" });
    if (!current.ok) throw new Error(current.error.message);
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: current.value.baseHash,
      baseCommit: current.value.baseCommit,
      frontmatter: { token: "未来 token" },
      body: "# Topic: 可靠交付\n\n本地正文。\n",
    });
    const published = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(published.status).toBe("published");

    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    moved.set(
      topicPath,
      bytesOf(bytesAt(moved, topicPath).replace("token: 可靠交付", "token: 未来 token"))
    );
    source.adopt(moved, commitB, treeB);

    const noop = await service.pull({ actor });
    expect(noop.status).toBe("unchanged");

    const movedAgain = new Map(moved);
    movedAgain.set(
      topicPath,
      bytesOf(bytesAt(movedAgain, topicPath).replace("token: 未来 token", "token: 远端 token"))
    );
    source.adopt(movedAgain, "c".repeat(40), "3".repeat(40));

    const diff = await service.diff();
    expect(diff.items.find((item) => item.key === "topic:delivery")?.state).toBe("to-pull");
  });

  test("classifies local deletions as to-push when the remote is unchanged", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });
    const current = await service.get({ kind: "policy", slug: "safe-release" });
    if (!current.ok) throw new Error(current.error.message);
    await service.delete({
      actor,
      kind: "policy",
      slug: "safe-release",
      baseHash: current.value.baseHash,
      baseCommit: current.value.baseCommit,
    });
    const published = await service.publish({
      actor,
      objects: [{ kind: "policy", slug: "safe-release" }],
    });
    expect(published.status).toBe("published");

    const diff = await service.diff();
    expect(diff.items.find((item) => item.key === "policy:safe-release")?.state).toBe("to-push");
    const pulled = await service.pull({ actor });
    expect(pulled.status).toBe("unchanged");
  });

  test("scopes a Playbook pull to the requested object", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    moved.set(
      topicPath,
      bytesOf(bytesAt(moved, topicPath).replace("可靠交付定义。", "范围定义。"))
    );
    moved.set(
      policyPath,
      bytesOf(
        bytesAt(moved, policyPath).replace("Release instructions.", "Scoped release instructions.")
      )
    );
    source.adopt(moved, commitB, treeB);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });

    const pulled = await service.pull({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(pulled.status).toBe("merged");
    const diff = await service.diff();
    expect(diff.items.find((item) => item.key === "topic:delivery")?.state).toBe("synced");
    expect(diff.items.find((item) => item.key === "policy:safe-release")?.state).toBe("to-pull");
  });

  test("reports a merge conflict when the remote and local sides diverged", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });
    db.delete(playbookSyncBaselines)
      .where(eq(playbookSyncBaselines.objectKey, "topic:delivery"))
      .run();
    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    moved.set(
      topicPath,
      bytesOf(bytesAt(moved, topicPath).replace("可靠交付定义。", "远端定义。"))
    );
    source.adopt(moved, commitB, treeB);

    const diff = await service.diff();
    const item = diff.items.find((entry) => entry.key === "topic:delivery");
    expect(item?.state).toBe("merge-conflict");
    expect(item?.conflicts[0]?.id).toBe("topic:delivery|baseline");
    expect(
      item?.files.some((file) =>
        file.regions.some(
          (region) => region.kind === "conflict" && region.conflictId === item.conflicts[0]?.id
        )
      )
    ).toBe(true);
  });

  test("resolves pull conflicts with explicit choices", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });
    db.delete(playbookSyncBaselines)
      .where(eq(playbookSyncBaselines.objectKey, "topic:delivery"))
      .run();

    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    moved.set(
      topicPath,
      bytesOf(bytesAt(moved, topicPath).replace("可靠交付定义。", "远端定义。"))
    );
    source.adopt(moved, commitB, treeB);

    const conflicted = await service.pull({ actor });
    expect(conflicted.status).toBe("conflict");
    const conflictId = conflicted.conflicts[0]?.conflicts[0]?.id;
    expect(conflictId).toBeString();

    const merged = await service.pull({
      actor,
      objects: [
        {
          kind: "topic",
          slug: "delivery",
          resolutions: [{ conflictId: conflictId ?? "", choice: "remote" }],
        },
      ],
    });
    expect(merged.status).toBe("merged");
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error(topic.error.message);
    expect(topic.value.source?.body).toContain("远端定义");
  });

  test("advances the baseline when a pull conflict keeps local content", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "read-token" },
      sourceTransport: source.transport,
      writeTransport: null,
    });
    db.delete(playbookSyncBaselines)
      .where(eq(playbookSyncBaselines.objectKey, "topic:delivery"))
      .run();

    const moved = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    moved.set(
      topicPath,
      bytesOf(bytesAt(moved, topicPath).replace("可靠交付定义。", "远端定义。"))
    );
    source.adopt(moved, commitB, treeB);

    const conflicted = await service.pull({ actor });
    expect(conflicted.status).toBe("conflict");
    const conflictId = conflicted.conflicts[0]?.conflicts[0]?.id;
    expect(conflictId).toBeString();

    const resolved = await service.pull({
      actor,
      objects: [
        {
          kind: "topic",
          slug: "delivery",
          resolutions: [{ conflictId: conflictId ?? "", choice: "local" }],
        },
      ],
    });
    expect(resolved.status).toBe("unchanged");
    const diff = await service.diff();
    expect(diff.items.find((item) => item.key === "topic:delivery")?.state).toBe("to-push");
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error(topic.error.message);
    expect(topic.value.source?.body).toContain("可靠交付定义");
  });

  test("normalizes CRLF text in Playbook diff file payloads", async () => {
    db.delete(playbookSyncBaselines).run();
    const files = fixtureFiles();
    files[topicPath] = String(files[topicPath]).replace(/\n/gu, "\r\n");
    const { service } = createHarness(files);
    const diff = await service.diff();
    const item = diff.items.find((entry) => entry.key === "topic:delivery");
    expect(item?.state).toBe("remote-new");
    const topicFile = item?.files.find((file) => file.path === topicPath);
    expect(topicFile?.remote).not.toContain("\r");
    expect(topicFile?.remote).toContain("\n");
  });

  test("publishes without repository credentials", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const service = new PlaybookActionService({
      config: { repository, ref, token: "" },
      sourceTransport: null,
      writeTransport: null,
    });
    const current = await service.get({ kind: "topic", slug: "delivery" });
    if (!current.ok) throw new Error("topic missing");
    await service.update({
      actor,
      kind: "topic",
      slug: "delivery",
      baseHash: current.value.baseHash,
      body: "# Topic: 可靠交付\n\n离线发布正文。\n",
    });
    const published = await service.publish({
      actor,
      objects: [{ kind: "topic", slug: "delivery" }],
    });
    expect(published.status).toBe("published");
    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error(topic.error.message);
    expect(topic.value.source?.body).toContain("离线发布正文");
  });

  test("rolls back to the previous projection generation as a new revision", async () => {
    const source = new SourceHarness(fixtureFiles());
    await adoptSource(source);
    const files = new Map(
      Object.entries(fixtureFiles()).map(([path, content]) => [path, bytesOf(content)])
    );
    files.set(
      topicPath,
      bytesOf(bytesAt(files, topicPath).replace("可靠交付定义。", "第二代定义。"))
    );
    source.adopt(files, commitB, treeB);
    const loaded = await loadPlaybookSourceSnapshot(
      { repository, ref, token: "read-token" },
      { transport: source.transport, cache: createPlaybookSourceSnapshotCache() }
    );
    if (loaded.status !== "ready") throw new Error("second snapshot failed");
    const projection = projectPlaybookSourceSnapshot(loaded.snapshot);
    new PlaybookSnapshotStore().adopt({
      ...projection.public,
      sourceRevision: loaded.snapshot.sourceRevision,
      contentHash: computePlaybookContentHash(projection.public),
      sourceSnapshot: loaded.snapshot,
      admin: projection.admin,
    });

    const service = unavailableService();
    const before = await service.get({ kind: "topic", slug: "delivery" });
    if (!before.ok) throw new Error(before.error.message);
    expect(before.value.source?.body).toContain("第二代定义");

    const rollback = await service.rollback({ actor });
    expect(rollback.status).toBe("published");
    const after = await service.get({ kind: "topic", slug: "delivery" });
    if (!after.ok) throw new Error(after.error.message);
    expect(after.value.source?.body).toContain("可靠交付定义");
  });

  test("reports unavailable for browsing a version without a source snapshot", async () => {
    await adoptSource(new SourceHarness(fixtureFiles()));
    db.update(playbookSnapshots).set({ sourceSnapshot: null, sourceIdentity: null }).run();

    const service = unavailableService();
    await expect(service.list()).rejects.toMatchObject({ code: "unavailable" });
    const detail = await service.get({ kind: "topic", slug: "delivery" });
    expect(detail.ok).toBe(false);
    if (!detail.ok) expect(detail.error.message).toContain("source snapshot");
    const resources = await service.listResources({ kind: "topic", slug: "delivery" });
    expect(resources.ok).toBe(false);
    if (!resources.ok) expect(resources.error.code).toBe("unavailable");
  });

  test("reports drift from the latest persisted check and its error", async () => {
    await adoptSource(new SourceHarness(fixtureFiles()));
    db.insert(contentTasks)
      .values([
        {
          id: "task-old",
          kind: "sync",
          source: "playbook",
          requestKey: "playbook",
          origin: "manual",
          target: JSON.stringify({
            base: null,
            candidate: {
              sourceRevision: { provider: "github", repository, ref, commit: commitA },
              contentHash: "a".repeat(64),
            },
          }),
          result: JSON.stringify({ sourceStatus: "ready", comparison: "current", commit: commitA }),
          status: "success",
          phase: "checked",
          startedAt: 1,
          finishedAt: 2,
        },
        {
          id: "task-new",
          kind: "sync",
          source: "playbook",
          requestKey: "playbook",
          origin: "manual",
          target: JSON.stringify({
            base: { sourceRevision: { provider: "github", repository, ref, commit: commitA } },
            candidate: {
              sourceRevision: { provider: "github", repository, ref, commit: commitB },
              contentHash: "b".repeat(64),
            },
          }),
          result: null,
          error: "GitHub ref resolution failed",
          status: "failed",
          phase: "reading",
          startedAt: 3,
          finishedAt: 4,
        },
      ])
      .run();

    const status = await unavailableService().status();
    expect(status.drift.state).toBe("stale");
    expect(status.drift.candidateCommit).toBe(commitB);
    expect(status.sourceError).toBe("GitHub ref resolution failed");
  });

  test("exposes upstream drift from the persisted check without reading upstream", async () => {
    await adoptSource(new SourceHarness(fixtureFiles()));
    db.insert(contentTasks)
      .values({
        id: "task-drift",
        kind: "sync",
        source: "playbook",
        requestKey: "playbook",
        origin: "manual",
        target: JSON.stringify({
          base: null,
          candidate: {
            sourceRevision: { provider: "github", repository, ref, commit: commitB },
            contentHash: "c".repeat(64),
          },
        }),
        result: JSON.stringify({
          sourceStatus: "ready",
          repository,
          ref,
          commit: commitB,
          comparison: "stale",
        }),
        status: "failed",
        phase: "adopting",
        startedAt: 10,
        finishedAt: 20,
      })
      .run();

    const service = unavailableService();
    const status = await service.status();
    expect(status.adopted?.commit).toBe(commitA);
    expect(status.drift.state).toBe("stale");
    expect(status.drift.candidateCommit).toBe(commitB);
    expect(status.drift.checkedAt).toBe(20);

    const topic = await service.get({ kind: "topic", slug: "delivery" });
    if (!topic.ok) throw new Error(topic.error.message);
    expect(topic.value.baseCommit).toBe(commitA);
  });
});
