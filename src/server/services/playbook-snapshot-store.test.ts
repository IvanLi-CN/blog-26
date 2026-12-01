import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { dump as dumpYaml } from "js-yaml";
import { db, initializeDB } from "@/lib/db";
import { publicFixtureCatalog, publicFixtureSearch } from "@/lib/playbook/fixture";
import { computePlaybookContentHash, encodeJson } from "@/lib/playbook/manifest";
import { projectPlaybookSourceSnapshot } from "@/lib/playbook/projection";
import {
  computePlaybookSourceContentHash,
  PLAYBOOK_SOURCE_ARTIFACT_PREFIXES,
  PLAYBOOK_SOURCE_PREFIXES,
  type PlaybookSourceFile,
  type PlaybookSourceObject,
  type PlaybookSourceProject,
  type PlaybookSourceResource,
  type PlaybookSourceSnapshot,
  type PlaybookSourceTopic,
} from "@/lib/playbook/source-snapshot";
import {
  decodePlaybookSourceSnapshot,
  encodePlaybookSourceSnapshot,
} from "@/lib/playbook/source-snapshot-codec";
import type { PlaybookGitHubSnapshot } from "@/lib/playbook/types";
import { playbookSnapshots } from "@/lib/schema";
import { makePublicBundle } from "../../../tests/lib/playbook-fixture";
import { type PlaybookSnapshotCandidate, PlaybookSnapshotStore } from "./playbook-snapshot-store";

const repository = "IvanLi-CN/style-playbook-skills";
const ref = "main";
const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const treeA = "1".repeat(40);
const treeB = "2".repeat(40);

let root: string;
const environment = { ...process.env };

function file(path: string, text: string): PlaybookSourceFile {
  const bytes = new TextEncoder().encode(text);
  return {
    path,
    blobSha: createHash("sha1")
      .update(`blob ${bytes.byteLength}\u0000`)
      .update(bytes)
      .digest("hex"),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes,
    text,
  };
}

function document(path: string, frontmatter: Record<string, unknown>, body: string) {
  const text = `---\n${dumpYaml(frontmatter)}---\n\n${body}\n`;
  return { path, text, frontmatter, body: `\n${body}\n` };
}

function sortedFiles(files: PlaybookSourceFile[]) {
  return files.sort((left, right) => (left.path < right.path ? -1 : 1));
}

function sourceTopic(slug: string, frontmatter: Record<string, unknown>, body: string) {
  const path = `${PLAYBOOK_SOURCE_PREFIXES.topics}${slug}/TOPIC.md`;
  const doc = document(path, { slug, ...frontmatter }, body);
  const files = [file(path, doc.text)];
  return {
    kind: "topic" as const,
    slug,
    path,
    frontmatter: doc.frontmatter,
    body: doc.body,
    sourceHash: computePlaybookSourceContentHash(files),
    files,
    resources: [] as PlaybookSourceResource[],
    generatedArtifacts: [],
    visibility:
      doc.frontmatter.catalog_visibility === "public" ||
      doc.frontmatter.catalog_visibility === "private"
        ? doc.frontmatter.catalog_visibility
        : null,
  } satisfies PlaybookSourceTopic;
}

function sourceProject(input: {
  slug: string;
  frontmatter: Record<string, unknown>;
  body: string;
  record: Record<string, unknown>;
}) {
  const path = `${PLAYBOOK_SOURCE_PREFIXES.projects}${input.slug}.md`;
  const doc = document(path, { slug: input.slug, ...input.frontmatter }, input.body);
  const recordPath = `${PLAYBOOK_SOURCE_PREFIXES.projectRecords}${input.slug}.json`;
  const recordFile = file(recordPath, JSON.stringify(input.record, null, 2));
  const files = sortedFiles([file(path, doc.text), recordFile]);
  const visibility =
    input.record.catalog_visibility === "public" || input.record.catalog_visibility === "private"
      ? input.record.catalog_visibility
      : null;
  const sourceVisibility =
    input.record.source_visibility === "public" || input.record.source_visibility === "private"
      ? input.record.source_visibility
      : null;
  return {
    kind: "project" as const,
    slug: input.slug,
    path: doc.path,
    frontmatter: doc.frontmatter,
    body: doc.body,
    sourceHash: computePlaybookSourceContentHash(files),
    files,
    resources: [] as PlaybookSourceResource[],
    generatedArtifacts: [],
    visibility,
    record: recordFile,
    recordMetadata: input.record,
    sourceVisibility,
  } satisfies PlaybookSourceProject;
}

function sourceSnapshot(input: {
  commit: string;
  tree: string;
  privateBody?: string;
}): PlaybookSourceSnapshot {
  const binaryBytes = new Uint8Array([0xff, 0x00, 0xfe]);
  const binaryPath = `${PLAYBOOK_SOURCE_PREFIXES.topics}topic-one/assets/cover.bin`;
  const binaryFile = {
    path: binaryPath,
    blobSha: createHash("sha1")
      .update(`blob ${binaryBytes.byteLength}\u0000`)
      .update(binaryBytes)
      .digest("hex"),
    sha256: createHash("sha256").update(binaryBytes).digest("hex"),
    bytes: binaryBytes,
    text: null,
  } satisfies PlaybookSourceFile;
  const topic = sourceTopic(
    "topic-one",
    {
      token: "Topic One",
      catalog_categories: ["工程"],
      catalog_visibility: "public",
      related_projects: ["alpha", "beta-private"],
    },
    "# Topic: Topic One\n\nTopic preamble.\n\n## Definition\n\nTopic definition.\n"
  );
  topic.files.push(binaryFile);
  topic.resources.push({ path: binaryPath, relativePath: "assets/cover.bin", file: binaryFile });
  topic.sourceHash = computePlaybookSourceContentHash(topic.files);
  const project = sourceProject({
    slug: "alpha",
    frontmatter: { project: "Alpha", catalog_visibility: "public" },
    body: "# Alpha\n\nAlpha preamble.\n\n## Purpose\n\nAlpha purpose.\n\n## Taxonomy\n\n- Tags: Topic One\n",
    record: {
      slug: "alpha",
      project: "Alpha",
      source: "https://github.com/example/alpha",
      catalog_visibility: "public",
      source_visibility: "public",
      description: "Alpha record description",
      stack: { framework: "Astro" },
      insights: { tags: ["delivery"] },
    },
  });
  const privateProject = sourceProject({
    slug: "beta-private",
    frontmatter: { project: "Beta Private", catalog_visibility: "private" },
    body:
      input.privateBody ??
      "# Beta Private\n\n## Purpose\n\nBeta purpose.\n\n## Taxonomy\n\n- Tags: Topic One\n",
    record: {
      slug: "beta-private",
      project: "Beta Private",
      source: "https://github.com/example/private-repo",
      catalog_visibility: "private",
      source_visibility: "private",
      description: "Beta description",
      stack: { runtime: "Bun" },
    },
  });
  const files = sortedFiles([...topic.files, ...project.files, ...privateProject.files]);
  return {
    sourceRevision: { provider: "github", repository, ref, commit: input.commit },
    tree: input.tree,
    contentHash: computePlaybookSourceContentHash(files),
    files,
    artifacts: [],
    topics: [topic],
    projects: [project, privateProject],
    policies: [],
  };
}

function candidateFromSnapshot(
  snapshot: PlaybookSourceSnapshot,
  generatedAt = "2026-11-29T00:00:00.000Z"
): PlaybookSnapshotCandidate {
  const projection = projectPlaybookSourceSnapshot(snapshot, { generatedAt });
  return {
    ...projection.public,
    sourceRevision: snapshot.sourceRevision,
    contentHash: computePlaybookContentHash(projection.public),
    sourceSnapshot: snapshot,
    admin: projection.admin,
  };
}

function publicCandidate(
  commit: string,
  mutation?: (catalog: typeof publicFixtureCatalog) => void
) {
  const normalized = {
    catalog: structuredClone(publicFixtureCatalog),
    search: structuredClone(publicFixtureSearch),
  };
  mutation?.(normalized.catalog);
  return {
    ...normalized,
    sourceRevision: { provider: "github" as const, repository, ref, commit },
    contentHash: computePlaybookContentHash(normalized),
  } satisfies PlaybookGitHubSnapshot;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "playbook-snapshot-store-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(playbookSnapshots);
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

test("load() seeds an empty store from the shipped edition image", async () => {
  const edition = makePublicBundle();
  const seedPath = join(root, "seed-edition.json");
  writeFileSync(seedPath, encodeJson(edition.edition));

  const store = new PlaybookSnapshotStore();
  expect(store.getCurrent()).toBeNull();
  const seeded = await store.load(seedPath);
  if (!seeded) throw new Error("Seed did not produce a current version");

  expect(seeded.sourceRevision.provider).toBe("seed");
  expect(seeded.sourceRevision.ref).toBe(edition.edition.edition.source.tag);
  expect(seeded.catalog).toEqual(edition.edition.catalog);
  expect(seeded.search).toEqual(edition.edition.search);
  // A later load must not replace an already adopted version.
  const next = candidateFromSnapshot(sourceSnapshot({ commit: commitA, tree: treeA }));
  store.adopt(next, {
    expectedCurrent: { sourceRevision: seeded.sourceRevision, contentHash: seeded.contentHash },
  });
  await store.load(seedPath);
  expect(store.getCurrent()?.sourceRevision.provider).toBe("github");
});

test("legacy rows without projection columns keep the public read contract", () => {
  const normalized = {
    catalog: structuredClone(publicFixtureCatalog),
    search: structuredClone(publicFixtureSearch),
  };
  const contentHash = computePlaybookContentHash(normalized);
  db.insert(playbookSnapshots)
    .values({
      slot: "current",
      provider: "github",
      repository,
      ref,
      commit: commitA,
      contentHash,
      catalog: encodeJson(normalized.catalog),
      search: encodeJson(normalized.search),
      checkedAt: 10,
      adoptedAt: 20,
      taskId: "legacy-task",
    })
    .run();

  const current = new PlaybookSnapshotStore().getCurrent();
  expect(current?.catalog).toEqual(normalized.catalog);
  expect(current?.search).toEqual(normalized.search);
  expect(current?.contentHash).toBe(contentHash);
  expect(current?.publicProjectionHash).toBe(contentHash);
  expect(current?.sourceSnapshot).toBeNull();
  expect(current?.admin).toBeNull();
  expect(current?.sourceIdentity).toEqual({
    sourceRevision: { provider: "github", repository, ref, commit: commitA },
    tree: null,
    contentHash,
    files: [],
  });
});

test("current and previous versions rotate for public-only candidates", () => {
  const store = new PlaybookSnapshotStore();
  const first = publicCandidate(commitA);
  const second = publicCandidate(commitB, (catalog) => {
    const project = catalog.snapshot.projects[0];
    const detail = catalog.project_details[0];
    const topic = catalog.snapshot.topics[0];
    const related = topic?.related_projects[0];
    if (!project || !detail || !related) throw new Error("Public fixture is incomplete");
    project.name = "Sample Project Renamed";
    detail.item.name = "Sample Project Renamed";
    related.name = "Sample Project Renamed";
  });
  second.contentHash = computePlaybookContentHash(second);

  expect(store.adopt(first).status).toBe("adopted");
  expect(store.adopt(second).status).toBe("adopted");
  expect(store.current?.sourceRevision.commit).toBe(commitB);
  expect(store.current?.catalog.snapshot.projects[0]?.name).toBe("Sample Project Renamed");
  expect(store.previous?.sourceRevision.commit).toBe(commitA);
  expect(store.previous?.contentHash).toBe(first.contentHash);
});

test("a full source snapshot and administrator projection round-trip", () => {
  const store = new PlaybookSnapshotStore();
  const snapshot = sourceSnapshot({ commit: commitA, tree: treeA });
  const candidate = candidateFromSnapshot(snapshot);

  expect(store.adopt(candidate).status).toBe("adopted");
  const current = store.getCurrent();
  expect(current?.sourceSnapshot).toEqual(snapshot);
  expect(current?.admin).toEqual(candidate.admin);
  expect(current?.publicProjectionHash).toBe(candidate.contentHash);
  expect(current?.sourceIdentity).toEqual({
    sourceRevision: snapshot.sourceRevision,
    tree: treeA,
    contentHash: snapshot.contentHash,
    files: snapshot.files.map((file) => ({
      path: file.path,
      blobSha: file.blobSha,
      sha256: file.sha256,
    })),
  });

  const row = db
    .select()
    .from(playbookSnapshots)
    .where(eq(playbookSnapshots.slot, "current"))
    .get();
  expect(row?.sourceSnapshot).toBeString();
  expect(row?.sourceIdentity).toBeString();
  expect(row?.publicProjectionHash).toBe(candidate.contentHash);
  expect(row?.adminCatalog).toBeString();
  expect(row?.adminSearch).toBeString();
});

test("a private-only change advances the version while the public projection hash stays stable", () => {
  const store = new PlaybookSnapshotStore();
  const first = candidateFromSnapshot(sourceSnapshot({ commit: commitA, tree: treeA }));
  const second = candidateFromSnapshot(
    sourceSnapshot({
      commit: commitB,
      tree: treeB,
      privateBody: "# Beta Private\n\n## Purpose\n\nChanged beta purpose.\n",
    })
  );

  expect(first.contentHash).toBe(second.contentHash);
  expect(first.sourceSnapshot?.contentHash).not.toBe(second.sourceSnapshot?.contentHash);
  expect(store.adopt(first).status).toBe("adopted");
  expect(store.adopt(second).status).toBe("adopted");
  expect(store.current?.publicProjectionHash).toBe(first.contentHash);
  expect(store.current?.contentHash).toBe(first.contentHash);
  expect(store.current?.sourceIdentity.contentHash).toBe(second.sourceSnapshot?.contentHash);
  expect(store.previous?.sourceIdentity.contentHash).toBe(first.sourceSnapshot?.contentHash);
});

test("the same source content identity only refreshes provenance", () => {
  const store = new PlaybookSnapshotStore();
  const snapshot = sourceSnapshot({ commit: commitA, tree: treeA });
  const candidate = candidateFromSnapshot(snapshot);
  const adopted = store.adopt(candidate, { checkedAt: 100, adoptedAt: 100, taskId: "task-1" });
  expect(adopted.status).toBe("adopted");

  const repeated = store.adopt(
    {
      ...candidate,
      sourceRevision: { ...candidate.sourceRevision, commit: commitB },
      sourceSnapshot: sourceSnapshot({ commit: commitB, tree: treeB }),
    },
    { checkedAt: 200, adoptedAt: 200, taskId: "task-2" }
  );
  expect(repeated.status).toBe("unchanged");
  expect(store.previous).toBeNull();
  expect(store.current?.taskId).toBe("task-2");
  expect(store.current?.checkedAt).toBe(200);
  expect(store.current?.adoptedAt).toBe(100);
  expect(store.current?.sourceRevision.commit).toBe(commitB);
  expect(store.current?.sourceSnapshot?.sourceRevision.commit).toBe(commitB);
});

test("invalid administrator and source payloads are rejected", () => {
  const store = new PlaybookSnapshotStore();
  const snapshot = sourceSnapshot({ commit: commitA, tree: treeA });
  const valid = candidateFromSnapshot(snapshot);

  const invalidAdmin = structuredClone(valid);
  if (!invalidAdmin.admin) throw new Error("Candidate has no administrator projection");
  invalidAdmin.admin.catalog.snapshot.index.project_count = 99;
  expect(() => store.adopt(invalidAdmin)).toThrow();

  const invalidSource = sourceSnapshot({ commit: commitA, tree: treeA });
  invalidSource.contentHash = "b".repeat(64);
  expect(() => store.adopt(candidateFromSnapshot(invalidSource))).toThrow(/content hash mismatch/u);
});

function legacyEncodedFile(file: PlaybookSourceFile) {
  return {
    path: file.path,
    blobSha: file.blobSha,
    sha256: file.sha256,
    bytes: Buffer.from(file.bytes).toString("base64"),
    text: file.text,
  };
}

/** The previous duplicated payload format: every object embeds full file bodies. */
function legacyEncodeSnapshot(snapshot: PlaybookSourceSnapshot) {
  const base = (object: PlaybookSourceObject) => ({
    slug: object.slug,
    path: object.path,
    frontmatter: object.frontmatter,
    body: object.body,
    sourceHash: object.sourceHash,
    files: object.files.map(legacyEncodedFile),
    resources: object.resources.map((resource) => ({
      path: resource.path,
      relativePath: resource.relativePath,
      file: legacyEncodedFile(resource.file),
    })),
    generatedArtifacts: object.generatedArtifacts.map((artifact) => ({
      kind: artifact.kind,
      path: artifact.path,
      file: legacyEncodedFile(artifact.file),
      metadata: artifact.metadata,
    })),
    visibility: object.visibility,
  });
  return JSON.stringify({
    sourceRevision: snapshot.sourceRevision,
    tree: snapshot.tree,
    contentHash: snapshot.contentHash,
    files: snapshot.files.map(legacyEncodedFile),
    artifacts: snapshot.artifacts.map(legacyEncodedFile),
    topics: snapshot.topics.map((topic) => ({ kind: "topic", ...base(topic) })),
    projects: snapshot.projects.map((project) => ({
      kind: "project",
      ...base(project),
      record: legacyEncodedFile(project.record),
      recordMetadata: project.recordMetadata,
      sourceVisibility: project.sourceVisibility,
    })),
    policies: snapshot.policies.map((policy) => ({ kind: "policy", ...base(policy) })),
  });
}

test("stores each source file body once per stored version", () => {
  const snapshot = sourceSnapshot({ commit: commitA, tree: treeA });
  new PlaybookSnapshotStore().adopt(candidateFromSnapshot(snapshot), { expectedCurrent: null });

  const raw = db
    .select()
    .from(playbookSnapshots)
    .where(eq(playbookSnapshots.slot, "current"))
    .get();
  const text = raw?.sourceSnapshot ?? "";
  const encoded = JSON.parse(text) as {
    version: number;
    files: Array<{ path: string; text?: string; bytes?: string }>;
    topics: Array<{ files: string[] }>;
  };
  expect(encoded.version).toBe(2);
  expect(encoded.files.map((entry) => entry.path)).toEqual(
    snapshot.files.map((entry) => entry.path)
  );
  expect(encoded.files.every((entry) => "text" in entry !== "bytes" in entry)).toBe(true);
  expect(encoded.topics[0]?.files).toEqual(
    snapshot.topics[0]?.files.map((entry) => entry.path) ?? []
  );

  const binary = snapshot.files.find((entry) => entry.path.endsWith("cover.bin"));
  if (!binary) throw new Error("Binary fixture is missing");
  const base64 = Buffer.from(binary.bytes).toString("base64");
  expect(text.split(base64)).toHaveLength(2);

  expect(text.length).toBeLessThan(legacyEncodeSnapshot(snapshot).length);
});

test("reuses the decoded version until the adopted row changes", () => {
  const store = new PlaybookSnapshotStore();
  store.adopt(candidateFromSnapshot(sourceSnapshot({ commit: commitA, tree: treeA })), {
    expectedCurrent: null,
  });
  const first = store.getCurrent();
  expect(store.getCurrent()).toBe(first);
  expect(store.getPrevious()).toBeNull();

  store.adopt(
    candidateFromSnapshot(
      sourceSnapshot({ commit: commitB, tree: treeB, privateBody: "# Beta\n" })
    ),
    {}
  );
  const second = store.getCurrent();
  expect(second).not.toBe(first);
  expect(second?.sourceRevision.commit).toBe(commitB);
  expect(store.getCurrent()).toBe(second);
});

test("compacts a legacy duplicated snapshot row in place", () => {
  const snapshot = sourceSnapshot({ commit: commitA, tree: treeA });
  new PlaybookSnapshotStore().adopt(candidateFromSnapshot(snapshot), { expectedCurrent: null });
  const legacy = legacyEncodeSnapshot(snapshot);
  db.update(playbookSnapshots)
    .set({ sourceSnapshot: legacy })
    .where(eq(playbookSnapshots.slot, "current"))
    .run();

  const store = new PlaybookSnapshotStore();
  expect(store.getCurrent()?.sourceSnapshot).toEqual(snapshot);
  expect(store.compact()).toBe(1);

  const raw = db
    .select()
    .from(playbookSnapshots)
    .where(eq(playbookSnapshots.slot, "current"))
    .get();
  expect((JSON.parse(raw?.sourceSnapshot ?? "") as { version?: unknown }).version).toBe(2);
  expect((raw?.sourceSnapshot ?? "").length).toBeLessThan(legacy.length);
  expect(store.compact()).toBe(0);
  expect(store.getCurrent()?.sourceSnapshot).toEqual(snapshot);
});

function bomFile(path: string, content: string): PlaybookSourceFile {
  const body = new TextEncoder().encode(content);
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...body]);
  return {
    path,
    blobSha: createHash("sha1")
      .update(`blob ${bytes.byteLength}\u0000`)
      .update(bytes)
      .digest("hex"),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes,
    text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  };
}

test("round-trips a text file whose decoded text drops the BOM", () => {
  const path = `${PLAYBOOK_SOURCE_PREFIXES.topics}bom/TOPIC.md`;
  const file = bomFile(path, "# Topic: BOM\n");
  const snapshot: PlaybookSourceSnapshot = {
    sourceRevision: { provider: "github", repository, ref, commit: commitA },
    tree: treeA,
    contentHash: computePlaybookSourceContentHash([file]),
    files: [file],
    artifacts: [],
    topics: [
      {
        kind: "topic",
        slug: "bom",
        path,
        frontmatter: { slug: "bom" },
        body: "\n# Topic: BOM\n",
        sourceHash: computePlaybookSourceContentHash([file]),
        files: [file],
        resources: [],
        generatedArtifacts: [],
        visibility: "public",
      },
    ],
    projects: [],
    policies: [],
  };

  const encoded = encodePlaybookSourceSnapshot(snapshot);
  const stored = JSON.parse(encoded) as { files: Array<{ text?: string; bytes?: string }> };
  expect(stored.files[0]?.bytes).toBeString();
  expect(stored.files[0]?.text).toBeUndefined();

  const decoded = decodePlaybookSourceSnapshot(encoded);
  expect(Buffer.from(decoded.files[0]?.bytes ?? [])).toEqual(Buffer.from(file.bytes));
  expect(decoded.files[0]?.text).toBe(file.text);
});

test("keeps generated artifacts once and through compaction", () => {
  const base = sourceSnapshot({ commit: commitA, tree: treeA });
  const artifactPath = `${PLAYBOOK_SOURCE_ARTIFACT_PREFIXES.topicReports}topic-one.json`;
  const artifact = file(artifactPath, JSON.stringify({ tags: ["delivery"] }));
  const topic = base.topics[0];
  if (!topic) throw new Error("Topic fixture is missing");
  topic.generatedArtifacts = [
    { kind: "topic-report", path: artifactPath, file: artifact, metadata: { tags: ["delivery"] } },
  ];
  const snapshot: PlaybookSourceSnapshot = { ...base, artifacts: [artifact] };

  new PlaybookSnapshotStore().adopt(candidateFromSnapshot(snapshot), { expectedCurrent: null });
  const raw = db
    .select()
    .from(playbookSnapshots)
    .where(eq(playbookSnapshots.slot, "current"))
    .get();
  const stored = JSON.parse(raw?.sourceSnapshot ?? "") as {
    artifacts: Array<{ path: string; text?: string; bytes?: string }>;
    topics: Array<{ generatedArtifacts: Array<{ path: string }> }>;
  };
  expect(stored.artifacts.map((entry) => entry.path)).toEqual([artifactPath]);
  expect(stored.topics[0]?.generatedArtifacts.map((entry) => entry.path)).toEqual([artifactPath]);
  expect(stored.artifacts[0]?.text).toBeString();

  const store = new PlaybookSnapshotStore();
  expect(store.getCurrent()?.sourceSnapshot?.artifacts[0]?.text).toBe(artifact.text);

  db.update(playbookSnapshots)
    .set({ sourceSnapshot: legacyEncodeSnapshot(snapshot) })
    .where(eq(playbookSnapshots.slot, "current"))
    .run();
  const compacted = new PlaybookSnapshotStore();
  expect(compacted.compact()).toBe(1);
  expect(compacted.getCurrent()?.sourceSnapshot?.artifacts.map((entry) => entry.path)).toEqual([
    artifactPath,
  ]);
  expect(compacted.getCurrent()?.sourceSnapshot?.topics[0]?.generatedArtifacts[0]?.file.text).toBe(
    artifact.text
  );
});
