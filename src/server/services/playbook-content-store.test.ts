import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import {
  computePlaybookSourceContentHash,
  PLAYBOOK_SOURCE_PREFIXES,
  type PlaybookSourceFile,
  type PlaybookSourcePolicy,
  type PlaybookSourceProject,
  type PlaybookSourceResource,
  type PlaybookSourceSnapshot,
  type PlaybookSourceTopic,
} from "@/lib/playbook/source-snapshot";
import {
  contentFileRefs,
  contentFiles,
  playbookContentObjects,
  playbookContentRevisions,
} from "@/lib/schema";
import { getContentRevision, listContentRevisions } from "./content-revision-service";
import {
  buildPlaybookSourceSnapshotFromContent,
  countPlaybookContentObjects,
  getPlaybookContentObject,
  getPlaybookContentRevision,
  importPlaybookSourceSnapshot,
  listPlaybookContentObjects,
  writePlaybookSyncBaselines,
} from "./playbook-content-store";

const repository = "IvanLi-CN/style-playbook-skills";
const ref = "main";
const commit = "a".repeat(40);
const tree = "1".repeat(40);

let root: string;
const environment = { ...process.env };

function file(path: string, bytes: Uint8Array): PlaybookSourceFile {
  let text: string | null = null;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = null;
  }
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

function topic(slug: string, asset?: PlaybookSourceResource): PlaybookSourceTopic {
  const path = `${PLAYBOOK_SOURCE_PREFIXES.topics}${slug}/TOPIC.md`;
  const document = file(path, new TextEncoder().encode(`# Topic: ${slug}\n`));
  const files = asset ? [document, asset.file] : [document];
  return {
    kind: "topic",
    slug,
    path,
    frontmatter: { slug, catalog_visibility: "public" },
    body: `\n# Topic: ${slug}\n`,
    sourceHash: computePlaybookSourceContentHash(files),
    files,
    resources: asset ? [asset] : [],
    generatedArtifacts: [],
    visibility: "public",
  };
}

function project(slug: string): PlaybookSourceProject {
  const path = `${PLAYBOOK_SOURCE_PREFIXES.projects}${slug}.md`;
  const recordPath = `${PLAYBOOK_SOURCE_PREFIXES.projectRecords}${slug}.json`;
  const document = file(path, new TextEncoder().encode(`# Project: ${slug}\n`));
  const record = file(recordPath, new TextEncoder().encode(JSON.stringify({ slug })));
  const files = [document, record];
  return {
    kind: "project",
    slug,
    path,
    frontmatter: { slug, catalog_visibility: "public" },
    body: `\n# Project: ${slug}\n`,
    sourceHash: computePlaybookSourceContentHash(files),
    files,
    resources: [],
    generatedArtifacts: [],
    visibility: "public",
    record,
    recordMetadata: { slug },
    sourceVisibility: "public",
  };
}

function policy(slug: string): PlaybookSourcePolicy {
  const path = `${PLAYBOOK_SOURCE_PREFIXES.policies}${slug}/SKILL.md`;
  const document = file(path, new TextEncoder().encode(`# Policy: ${slug}\n`));
  return {
    kind: "policy",
    slug,
    path,
    frontmatter: { slug, visibility: "public" },
    body: `\n# Policy: ${slug}\n`,
    sourceHash: computePlaybookSourceContentHash([document]),
    files: [document],
    resources: [],
    generatedArtifacts: [],
    visibility: "public",
  };
}

function snapshot(
  overrides: { removePolicy?: boolean; topicBody?: string; topicDocumentText?: string } = {}
) {
  const assetPath = `${PLAYBOOK_SOURCE_PREFIXES.topics}alpha/assets/template.bin`;
  const asset: PlaybookSourceResource = {
    path: assetPath,
    relativePath: "assets/template.bin",
    file: file(assetPath, Uint8Array.from([0, 255, 1, 128])),
  };
  const alpha = topic("alpha", asset);
  if (overrides.topicBody) alpha.body = overrides.topicBody;
  if (overrides.topicDocumentText) {
    const document = file(alpha.path, new TextEncoder().encode(overrides.topicDocumentText));
    alpha.files = [document, ...alpha.files.slice(1)];
    alpha.body = overrides.topicDocumentText;
    alpha.sourceHash = computePlaybookSourceContentHash(alpha.files);
  }
  const files = [
    alpha,
    project("beta"),
    ...(overrides.removePolicy ? [] : [policy("gamma")]),
  ].flatMap((object) => object.files);
  return {
    sourceRevision: { provider: "github", repository, ref, commit },
    tree,
    contentHash: computePlaybookSourceContentHash(files),
    files,
    artifacts: [],
    topics: [alpha],
    projects: [project("beta")],
    policies: overrides.removePolicy ? [] : [policy("gamma")],
  } satisfies PlaybookSourceSnapshot;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "playbook-content-store-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(contentFileRefs);
  await db.delete(contentFiles);
  await db.delete(playbookContentObjects);
  await db.delete(playbookContentRevisions);
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

test("imports objects with files and resources", () => {
  const result = importPlaybookSourceSnapshot(snapshot(), {
    actor: "tester",
    source: "test",
  });

  expect(result.unchanged).toBe(false);
  expect(result.imported).toBe(3);
  expect(result.revision).toBeGreaterThan(0);
  expect(countPlaybookContentObjects()).toBe(3);

  const objects = listPlaybookContentObjects();
  expect(objects.map((object) => object.key)).toEqual([
    "policy:gamma",
    "project:beta",
    "topic:alpha",
  ]);

  const alpha = getPlaybookContentObject("topic", "alpha");
  expect(alpha?.contentHash).toBe(alpha?.object.sourceHash);
  expect(alpha?.object.kind).toBe("topic");
  if (!alpha || alpha.object.kind !== "topic") throw new Error("expected topic");
  expect(alpha.object.resources[0]?.file.bytes).toEqual(Uint8Array.from([0, 255, 1, 128]));
  expect(alpha.object.resources[0]?.relativePath).toBe("assets/template.bin");
  const row = db
    .select()
    .from(playbookContentObjects)
    .where(eq(playbookContentObjects.key, "topic:alpha"))
    .get();
  expect(row?.payload).not.toContain("AP8BgA==");
  expect(row?.payload).toContain('"media":"topic/alpha/');

  const beta = getPlaybookContentObject("project", "beta");
  if (!beta || beta.object.kind !== "project") throw new Error("expected project");
  expect(beta.object.recordMetadata).toEqual({ slug: "beta" });

  expect(getPlaybookContentRevision()?.snapshotFingerprint).toBe(result.snapshotFingerprint);
});

test("sync baselines do not replace live playbook refs", () => {
  const live = snapshot();
  importPlaybookSourceSnapshot(live, { actor: "tester", source: "test" });
  const before = db
    .select({ path: contentFileRefs.path, sha256: contentFileRefs.sha256 })
    .from(contentFileRefs)
    .where(eq(contentFileRefs.contentId, "topic:alpha"))
    .all();
  expect(before.length).toBeGreaterThan(0);

  const baseline = snapshot();
  const resource = baseline.topics[0]?.resources[0];
  if (!resource) throw new Error("expected resource");
  resource.file = file(resource.path, Uint8Array.from([0, 255, 1, 129]));
  writePlaybookSyncBaselines(baseline);
  const baselineSha = createHash("sha256").update(resource.file.bytes).digest("hex");
  expect(
    db.select().from(contentFiles).where(eq(contentFiles.sha256, baselineSha)).get()
  ).toBeUndefined();

  const after = db
    .select({ path: contentFileRefs.path, sha256: contentFileRefs.sha256 })
    .from(contentFileRefs)
    .where(eq(contentFileRefs.contentId, "topic:alpha"))
    .all();
  expect(after).toEqual(before);
});

test("removing a playbook object deletes its refs", () => {
  importPlaybookSourceSnapshot(snapshot(), { actor: "tester", source: "test" });
  const withoutTopic = { ...snapshot(), topics: [], files: [] };
  importPlaybookSourceSnapshot(withoutTopic, { actor: "tester", source: "test" });

  const refs = db
    .select()
    .from(contentFileRefs)
    .where(eq(contentFileRefs.contentId, "topic:alpha"))
    .all();
  expect(refs).toHaveLength(0);
});

test("re-importing the same snapshot is idempotent", () => {
  const first = importPlaybookSourceSnapshot(snapshot(), { actor: "tester", source: "test" });
  const second = importPlaybookSourceSnapshot(snapshot(), { actor: "tester", source: "test" });

  expect(second.unchanged).toBe(true);
  expect(second.revision).toBe(first.revision);
  expect(countPlaybookContentObjects()).toBe(3);
});

test("a forced publish creates a new revision for the same snapshot", () => {
  const first = importPlaybookSourceSnapshot(snapshot(), { actor: "tester", source: "test" });
  const second = importPlaybookSourceSnapshot(snapshot(), {
    actor: "tester",
    source: "test",
    forceNewRevision: true,
  });

  expect(second.unchanged).toBe(false);
  expect(second.revision).toBeGreaterThan(first.revision);
});

test("a changed snapshot replaces objects and removes missing ones", () => {
  const first = importPlaybookSourceSnapshot(snapshot(), { actor: "tester", source: "test" });
  const next = importPlaybookSourceSnapshot(
    snapshot({ removePolicy: true, topicBody: "\n# Topic: changed\n" }),
    { actor: "tester", source: "test" }
  );

  expect(next.unchanged).toBe(false);
  expect(next.revision).toBeGreaterThan(first.revision);
  expect(next.removed).toBe(1);
  expect(getPlaybookContentObject("policy", "gamma")).toBeNull();

  const alpha = getPlaybookContentObject("topic", "alpha");
  expect(alpha?.object.body).toBe("\n# Topic: changed\n");
  expect(alpha?.revision).toBe(next.revision);
});

test("builds a source snapshot from stored objects", () => {
  const input = snapshot();
  const imported = importPlaybookSourceSnapshot(input, { actor: "tester", source: "test" });
  const built = buildPlaybookSourceSnapshotFromContent(
    { provider: "github", repository, ref, commit },
    tree
  );

  expect(built?.topics.map((object) => object.slug)).toEqual(["alpha"]);
  expect(built?.projects.map((object) => object.slug)).toEqual(["beta"]);
  expect(built?.policies.map((object) => object.slug)).toEqual(["gamma"]);
  expect(built?.topics[0]?.sourceHash).toBe(input.topics[0]?.sourceHash);
  expect(built?.topics[0]?.resources[0]?.file.bytes).toEqual(Uint8Array.from([0, 255, 1, 128]));
  expect(built?.contentHash).toBe(computePlaybookSourceContentHash(built?.files ?? []));
  expect(built?.sourceRevision.commit).toBe(commit);
  expect(imported.imported).toBe(3);
});

test("a playbook revision compares every file on its own", async () => {
  importPlaybookSourceSnapshot(snapshot(), { actor: "tester", source: "test" });
  importPlaybookSourceSnapshot(snapshot({ topicDocumentText: "# Topic: alpha v2\n" }), {
    actor: "tester",
    source: "test",
    revision: {
      changeKind: "pull",
      actor: { actorKind: "system", surface: "test" },
    },
  });

  const list = await listContentRevisions({
    domain: "playbook_topic",
    changeKind: "pull",
  });
  const item = list.items.find((entry) => entry.slug === "alpha");
  if (!item) throw new Error("expected a topic revision");
  const detail = await getContentRevision(item.id);
  const topicDocument = detail.documents.find((document) => document.path.endsWith("/TOPIC.md"));
  const assetDocument = detail.documents.find((document) => document.path.endsWith("template.bin"));

  expect(topicDocument?.before).toContain("# Topic: alpha\n");
  expect(topicDocument?.after).toContain("# Topic: alpha v2");
  expect(topicDocument?.changed).toBe(true);
  expect(assetDocument?.binary).toBe(true);
  expect(assetDocument?.changed).toBe(false);
  expect(detail.documents.some((document) => document.before?.includes("<!--"))).toBe(false);
});

test("a pull that first imports objects records creation revisions", async () => {
  importPlaybookSourceSnapshot(snapshot(), {
    actor: "tester",
    source: "test",
    revision: { changeKind: "pull", actor: { actorKind: "system", surface: "test" } },
  });

  const list = await listContentRevisions({ domain: "playbook_topic", changeKind: "create" });
  expect(list.items).toHaveLength(1);
  const item = list.items[0];
  if (!item) throw new Error("expected a creation revision");
  const detail = await getContentRevision(item.id);
  expect(detail.before).toBeNull();
  expect(detail.documents.length).toBeGreaterThan(0);
  expect(detail.documents.every((document) => document.before === null)).toBe(true);
  expect(detail.documents.some((document) => document.after?.includes("# Topic: alpha"))).toBe(
    true
  );
});
