import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { dump as dumpYaml } from "js-yaml";
import { db, initializeDB } from "@/lib/db";
import { publicFixtureCatalog, publicFixtureSearch } from "@/lib/playbook/fixture";
import type { PlaybookGitHubSourceResult } from "@/lib/playbook/github-source";
import { computePlaybookContentHash, encodeJson } from "@/lib/playbook/manifest";
import { PLAYBOOK_SOURCE_PREFIXES } from "@/lib/playbook/source-snapshot";
import type {
  PlaybookSourceSnapshotTransport,
  PlaybookSourceTreeEntry,
} from "@/lib/playbook/source-snapshot-transport";
import type { PlaybookGitHubSnapshot } from "@/lib/playbook/types";
import { contentTaskCounters, contentTasks, playbookSnapshots } from "@/lib/schema";
import { makePublicBundle } from "../../../tests/lib/playbook-fixture";
import { handlePlaybookRequest } from "../public-api/playbook";
import {
  checkPlaybook,
  PLAYBOOK_SYNC_INTERVAL_MS,
  resolvePlaybookSourceMode,
  startContentSyncRuntime,
} from "./content-sync-runtime";
import {
  beginContentTask,
  cancelContentTask,
  finishContentTask,
  getContentTask,
  updateContentTask,
} from "./content-tasks";
import { administratorSearchEdition, searchPlaybookCandidates } from "./playbook-search";
import { PlaybookSnapshotStore } from "./playbook-snapshot-store";

let root: string;
let seedPath: string;
const environment = { ...process.env };
const runtimeRepository = "IvanLi-CN/style-playbook-runtime-test";
const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const commitC = "c".repeat(40);
const commitD = "d".repeat(40);
const commitE = "e".repeat(40);
const commitF = "f".repeat(40);
const commitG = "7".repeat(40);
const commitH = "8".repeat(40);
const treeA = "1".repeat(40);
const treeB = "2".repeat(40);
const treeC = "3".repeat(40);
const treeD = "4".repeat(40);
const treeE = "5".repeat(40);
const treeF = "6".repeat(40);
const treeG = "7".repeat(40);
const treeH = "8".repeat(40);

function sourceDocument(frontmatter: Record<string, unknown>, body: string) {
  return `---\n${dumpYaml(frontmatter)}---\n\n${body}\n`;
}

function sourceFiles(options: { privateDescription?: string; privateBody?: string } = {}) {
  return {
    [`${PLAYBOOK_SOURCE_PREFIXES.topics}delivery/TOPIC.md`]: sourceDocument(
      {
        slug: "delivery",
        token: "Reliable Delivery",
        catalog_categories: ["Engineering"],
        catalog_visibility: "public",
        related_projects: ["blog-platform"],
      },
      "# Topic: Reliable Delivery\n\nDelivery preamble.\n\n## Definition\n\nDelivery means safe releases.\n"
    ),
    [`${PLAYBOOK_SOURCE_PREFIXES.projects}blog-platform.md`]: sourceDocument(
      { slug: "blog-platform", project: "Blog Platform", catalog_visibility: "public" },
      "# Blog Platform\n\nBlog preamble.\n\n## Purpose\n\nBlog purpose.\n\n## Taxonomy\n\n- Tags: Reliable Delivery\n"
    ),
    [`${PLAYBOOK_SOURCE_PREFIXES.projectRecords}blog-platform.json`]: JSON.stringify(
      {
        slug: "blog-platform",
        project: "Blog Platform",
        source: "https://github.com/example/blog-platform",
        catalog_visibility: "public",
        source_visibility: "public",
        description: "Public blog platform",
        stack: { framework: "Astro" },
        insights: { tags: ["delivery"] },
      },
      null,
      2
    ),
    [`${PLAYBOOK_SOURCE_PREFIXES.projects}secret-lab.md`]: sourceDocument(
      { slug: "secret-lab", project: "Secret Lab", catalog_visibility: "private" },
      options.privateBody ??
        "# Secret Lab\n\nPrivate preamble.\n\n## Purpose\n\nSecret research purpose.\n"
    ),
    [`${PLAYBOOK_SOURCE_PREFIXES.projectRecords}secret-lab.json`]: JSON.stringify(
      {
        slug: "secret-lab",
        project: "Secret Lab",
        source: "https://github.com/example/secret-lab",
        catalog_visibility: "private",
        source_visibility: "private",
        description: options.privateDescription ?? "Hidden secret research",
        stack: { runtime: "Bun" },
      },
      null,
      2
    ),
  };
}

interface SourceHarness {
  transport: PlaybookSourceSnapshotTransport;
  add(commit: string, tree: string, files: Record<string, string>): void;
}

function sourceHarness(): SourceHarness {
  const blobs = new Map<string, Uint8Array>();
  const trees = new Map<string, PlaybookSourceTreeEntry[]>();
  let revision = { commit: commitA, tree: treeA };
  return {
    add(commit, tree, files) {
      const entries = Object.entries(files)
        .map(([path, text]) => {
          const bytes = new TextEncoder().encode(text);
          const sha = createHash("sha1")
            .update(`blob ${bytes.byteLength}\u0000`)
            .update(bytes)
            .digest("hex");
          blobs.set(sha, bytes);
          return { path, sha, type: "blob" as const };
        })
        .sort((left, right) => (left.path < right.path ? -1 : 1));
      trees.set(tree, entries);
      revision = { commit, tree };
    },
    transport: {
      async resolveRevision() {
        return revision;
      },
      async readTree({ tree }) {
        return { truncated: false, entries: trees.get(tree) ?? [] };
      },
      async readBlob({ blobSha }) {
        const bytes = blobs.get(blobSha);
        if (!bytes) throw new Error(`Missing synthetic source blob: ${blobSha}`);
        return bytes;
      },
    },
  };
}

async function latestPlaybookTask() {
  return (await db.select().from(contentTasks))
    .filter((task) => task.source === "playbook" && task.kind === "sync")
    .at(-1);
}

function snapshot(commit: string): PlaybookGitHubSnapshot {
  const normalized = {
    catalog: structuredClone(publicFixtureCatalog),
    search: structuredClone(publicFixtureSearch),
  };
  return {
    ...normalized,
    sourceRevision: {
      provider: "github",
      repository: "IvanLi-CN/style-playbook-skills",
      ref: "main",
      commit,
    },
    contentHash: computePlaybookContentHash(normalized),
  };
}

async function waitForTask(id: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const task = await getContentTask(id);
    if (task?.finishedAt !== null && task) return task;
    await Bun.sleep(5);
  }
  throw new Error(`Task did not finish: ${id}`);
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "playbook-snapshot-runtime-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.LOCAL_CONTENT_BASE_PATH = root;
  seedPath = join(root, "playbook-edition.json");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(playbookSnapshots);
  await db.delete(contentTasks);
  await db.delete(contentTaskCounters);
  delete process.env.STYLE_PLAYBOOK_GITHUB_TOKEN;
  delete process.env.STYLE_PLAYBOOK_GITHUB_REPOSITORY;
  delete process.env.STYLE_PLAYBOOK_GITHUB_REF;
  process.env.STYLE_PLAYBOOK_SOURCE_MODE = "legacy";
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

test("empty database adopts the seed and then rotates current to previous", async () => {
  const seed = await import("../../../tests/lib/playbook-fixture");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(seedPath, encodeJson(seed.makePublicBundle("v3.0.0", "100").edition));
  const store = new PlaybookSnapshotStore();

  const seeded = await store.load(seedPath);
  expect(seeded?.sourceRevision.provider).toBe("seed");
  const candidate = snapshot("a".repeat(40));
  const adopted = store.adopt(candidate, { expectedCurrent: seeded });

  expect(adopted.status).toBe("adopted");
  expect(store.current?.sourceRevision).toEqual(candidate.sourceRevision);
  expect(store.previous?.sourceRevision.provider).toBe("seed");
  const { contentSyncStatus } = await import("./content-sync-status");
  const status = await contentSyncStatus({ source: "playbook" });
  expect(status.playbook.current).toMatchObject({
    editionDigest: candidate.contentHash,
    source: { releaseId: candidate.sourceRevision.commit, tag: candidate.sourceRevision.ref },
  });
});

test("missing token and failed candidates retain the durable current snapshot", async () => {
  const store = new PlaybookSnapshotStore();
  const current = snapshot("b".repeat(40));
  store.adopt(current, { expectedCurrent: null });

  const unconfigured = await checkPlaybook("manual", undefined, { store });
  expect(unconfigured).toEqual({ cancelled: false, adopted: false });
  expect(store.current?.contentHash).toBe(current.contentHash);
  const unconfiguredTask = (await db.select().from(contentTasks)).at(-1);
  expect(JSON.parse(unconfiguredTask?.result ?? "null")).toMatchObject({
    sourceStatus: "unconfigured",
  });

  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  await expect(
    checkPlaybook("manual", undefined, {
      store,
      sourceLoader: async (config) => ({
        status: "failed",
        repository: config.repository,
        ref: config.ref,
        message: "synthetic GitHub outage",
      }),
    })
  ).rejects.toThrow("synthetic GitHub outage");
  expect(store.current?.sourceRevision).toEqual(current.sourceRevision);
  const failedTask = (await db.select().from(contentTasks)).at(-1);
  expect(failedTask?.status).toBe("failed");
  expect(JSON.parse(failedTask?.result ?? "null")).toMatchObject({ sourceStatus: "failed" });
});

test("duplicate active checks reuse one durable task and startup keeps the five-minute cadence", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  let release!: (result: PlaybookGitHubSourceResult) => void;
  const candidate = snapshot("c".repeat(40));
  const sourceLoader = async () =>
    await new Promise<PlaybookGitHubSourceResult>((resolve) => {
      release = resolve;
    });
  const first = checkPlaybook("manual", undefined, { sourceLoader });
  const active = db.select().from(contentTasks).where(eq(contentTasks.source, "playbook")).get();
  expect(active?.status).toBe("running");
  const second = checkPlaybook("manual", undefined, { sourceLoader });
  expect(second).toBe(first);
  for (let attempt = 0; attempt < 100 && !release; attempt++) await Bun.sleep(1);
  expect(release).toBeDefined();
  release({ status: "ready", snapshot: candidate });
  await Promise.all([first, second]);
  expect(
    (await db.select().from(contentTasks)).filter((task) => task.source === "playbook")
  ).toHaveLength(1);

  await db.delete(contentTasks);
  let interval = 0;
  const stop = await startContentSyncRuntime({
    schedule: (_run, intervalMs) => {
      interval = intervalMs;
      return () => undefined;
    },
    sourceLoader: async () => ({ status: "ready", snapshot: candidate }),
  });
  stop();
  expect(interval).toBe(PLAYBOOK_SYNC_INTERVAL_MS);
  await checkPlaybook("automatic", undefined, {
    sourceLoader: async () => ({ status: "ready", snapshot: candidate }),
  });
});

test("expired Playbook lease resumes the original task and records its adoption checkpoint", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  const candidate = snapshot("d".repeat(40));
  const { task } = await beginContentTask({
    kind: "sync",
    source: "playbook",
    requestKey: "github-public-snapshot",
    origin: "test",
    target: "null",
  });
  await db.update(contentTasks).set({ leaseUntil: 0 }).where(eq(contentTasks.id, task.id));
  finishContentTask(task.id, "failed", "late owner", task.ownerToken ?? undefined);
  expect((await getContentTask(task.id))?.finishedAt).toBeNull();
  const stop = await startContentSyncRuntime({
    schedule: () => () => undefined,
    sourceLoader: async () => ({ status: "ready", snapshot: candidate }),
  });
  stop();
  await checkPlaybook("automatic", undefined, {
    sourceLoader: async () => ({ status: "ready", snapshot: candidate }),
  });
  const recovered = await waitForTask(task.id);
  expect(recovered.status).toBe("success");
  expect(recovered.id).toBe(task.id);
  expect(new PlaybookSnapshotStore().current?.taskId).toBe(task.id);
});

test("scheduled checks recover an expired Playbook lease before starting a fresh check", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  const initial = snapshot("7".repeat(40));
  const recoveredCandidate = snapshot("8".repeat(40));
  let nextCandidate = initial;
  let scheduledRun!: () => void | Promise<void>;
  const stop = await startContentSyncRuntime({
    schedule: (run) => {
      scheduledRun = run;
      return () => undefined;
    },
    sourceLoader: async () => ({ status: "ready", snapshot: nextCandidate }),
  });
  stop();
  await checkPlaybook("automatic", undefined, {
    sourceLoader: async () => ({ status: "ready", snapshot: initial }),
  });
  expect(scheduledRun).toBeDefined();

  const { task } = await beginContentTask({
    kind: "sync",
    source: "playbook",
    requestKey: "github-public-snapshot",
    origin: "test",
    target: "null",
  });
  await db.update(contentTasks).set({ leaseUntil: 0 }).where(eq(contentTasks.id, task.id));
  nextCandidate = recoveredCandidate;
  await scheduledRun();

  const recovered = await waitForTask(task.id);
  expect(recovered.status).toBe("success");
  expect(new PlaybookSnapshotStore().current?.taskId).toBe(task.id);
});

test("recovery pins the persisted candidate source revision", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  const store = new PlaybookSnapshotStore();
  const current = snapshot("e".repeat(40));
  const candidate = snapshot("f".repeat(40));
  candidate.catalog.snapshot.topics[0].token = "Changed topic";
  candidate.catalog.topic_details[0].item.token = "Changed topic";
  candidate.contentHash = computePlaybookContentHash(candidate);
  store.adopt(current, { expectedCurrent: null });
  const { task } = await beginContentTask({
    kind: "sync",
    source: "playbook",
    requestKey: "github-public-snapshot",
    origin: "test",
    target: "null",
  });
  await updateContentTask(
    task.id,
    {
      target: JSON.stringify({
        base: { sourceRevision: current.sourceRevision, contentHash: current.contentHash },
        candidate: { sourceRevision: candidate.sourceRevision, contentHash: candidate.contentHash },
      }),
    },
    task.ownerToken ?? undefined
  );
  await db
    .update(contentTasks)
    .set({ status: "interrupted", phase: "interrupted", leaseUntil: 0 })
    .where(eq(contentTasks.id, task.id));

  let fixedSourceRevision: unknown;
  const result = await checkPlaybook("recovery", task.id, {
    store,
    sourceLoader: async (_config, options) => {
      fixedSourceRevision = options?.fixedSourceRevision;
      return { status: "ready", snapshot: candidate };
    },
  });

  expect(result).toEqual({ cancelled: false, adopted: true });
  expect(fixedSourceRevision).toEqual(candidate.sourceRevision);
  expect(store.current?.sourceRevision).toEqual(candidate.sourceRevision);
  expect((await getContentTask(task.id))?.status).toBe("success");
});

test("cancelling a Playbook check aborts the source loader", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let signal: AbortSignal | undefined;
  const promise = checkPlaybook("manual", undefined, {
    sourceLoader: async (_config, options) => {
      signal = options?.signal;
      start();
      return await new Promise<PlaybookGitHubSourceResult>((_resolve, reject) => {
        if (!signal) {
          reject(new Error("Playbook source signal was not provided"));
          return;
        }
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        signal.addEventListener(
          "abort",
          () => reject(signal?.reason ?? new DOMException("Task cancelled", "AbortError")),
          { once: true }
        );
      });
    },
  });
  await started;
  const task = db.select().from(contentTasks).where(eq(contentTasks.source, "playbook")).get();
  expect(task).toBeDefined();
  await cancelContentTask(task?.id ?? "");
  expect(signal?.aborted).toBe(true);
  expect(await promise).toEqual({ cancelled: true, adopted: false });
  expect((await getContentTask(task?.id ?? ""))?.status).toBe("cancelled");
});

test("source mode is the default and legacy is an explicit migration switch", () => {
  const withoutMode = { ...process.env };
  delete withoutMode.STYLE_PLAYBOOK_SOURCE_MODE;
  expect(resolvePlaybookSourceMode(withoutMode)).toBe("source");
  expect(resolvePlaybookSourceMode({ ...withoutMode, STYLE_PLAYBOOK_SOURCE_MODE: "legacy" })).toBe(
    "legacy"
  );
  expect(
    resolvePlaybookSourceMode({ ...withoutMode, STYLE_PLAYBOOK_SOURCE_MODE: " LEGACY " })
  ).toBe("legacy");
});

test("legacy mode still adopts the fixed public export", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  const candidate = snapshot("9".repeat(40));

  const result = await checkPlaybook("manual", undefined, {
    mode: "legacy",
    sourceLoader: async () => ({ status: "ready", snapshot: candidate }),
  });

  expect(result).toEqual({ cancelled: false, adopted: true });
  const current = new PlaybookSnapshotStore().getCurrent();
  expect(current?.contentHash).toBe(candidate.contentHash);
  expect(current?.sourceSnapshot).toBeNull();
  expect(current?.admin).toBeNull();
  expect(current?.sourceIdentity.tree).toBeNull();
});

test("source adoption stores the public and administrator projections", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  process.env.STYLE_PLAYBOOK_GITHUB_REPOSITORY = runtimeRepository;
  const sources = sourceHarness();
  sources.add(commitA, treeA, sourceFiles());

  const result = await checkPlaybook("manual", undefined, {
    mode: "source",
    sourceTransport: sources.transport,
    now: () => 1000,
  });

  expect(result).toEqual({ cancelled: false, adopted: true });
  const current = new PlaybookSnapshotStore().getCurrent();
  expect(current?.sourceRevision).toMatchObject({
    provider: "github",
    repository: runtimeRepository,
    ref: "main",
    commit: commitA,
  });
  expect(current?.sourceSnapshot?.sourceRevision.commit).toBe(commitA);
  expect(current?.sourceIdentity.tree).toBe(treeA);
  expect(current?.publicProjectionHash).toBe(current?.contentHash);
  expect(current?.catalog.snapshot.projects.map((project) => project.slug)).toEqual([
    "blog-platform",
  ]);
  expect(current?.catalog.snapshot.topics.map((topic) => topic.slug)).toEqual(["delivery"]);
  expect(current?.admin?.catalog.snapshot.projects.map((project) => project.slug)).toEqual([
    "blog-platform",
    "secret-lab",
  ]);
  expect(current?.search.documents.some((document) => document.id.includes("secret-lab"))).toBe(
    false
  );
  expect(
    current?.admin?.search.documents.some((document) => document.id.includes("secret-lab"))
  ).toBe(true);
  expect(JSON.parse((await latestPlaybookTask())?.result ?? "null")).toMatchObject({
    sourceStatus: "ready",
    commit: commitA,
    sourceTree: treeA,
  });
});

test("source read failure preserves the current version", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  process.env.STYLE_PLAYBOOK_GITHUB_REPOSITORY = runtimeRepository;
  const sources = sourceHarness();
  sources.add(commitB, treeB, sourceFiles());
  await checkPlaybook("manual", undefined, {
    mode: "source",
    sourceTransport: sources.transport,
  });
  const before = new PlaybookSnapshotStore().getCurrent();
  const failing = {
    ...sources.transport,
    async resolveRevision() {
      throw new Error("synthetic source outage");
    },
  };

  await expect(
    checkPlaybook("manual", undefined, { mode: "source", sourceTransport: failing })
  ).rejects.toThrow("GitHub ref resolution failed");

  const after = new PlaybookSnapshotStore().getCurrent();
  expect(after?.sourceRevision.commit).toBe(commitB);
  expect(after?.contentHash).toBe(before?.contentHash);
  expect((await latestPlaybookTask())?.status).toBe("failed");
  expect(JSON.parse((await latestPlaybookTask())?.result ?? "null")).toMatchObject({
    sourceStatus: "failed",
  });
});

test("source mode does not bootstrap from the public-export seed", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  process.env.STYLE_PLAYBOOK_GITHUB_REPOSITORY = runtimeRepository;
  await writeFile(seedPath, encodeJson(makePublicBundle("v3.0.0", "100").edition));
  const previousSeedPath = process.env.PLAYBOOK_SEED_PATH;
  process.env.PLAYBOOK_SEED_PATH = seedPath;
  try {
    const failing = {
      ...sourceHarness().transport,
      async resolveRevision() {
        throw new Error("synthetic source outage");
      },
    };
    await expect(
      checkPlaybook("manual", undefined, { mode: "source", sourceTransport: failing })
    ).rejects.toThrow("GitHub ref resolution failed");
    expect(new PlaybookSnapshotStore().getCurrent()).toBeNull();
  } finally {
    if (previousSeedPath === undefined) delete process.env.PLAYBOOK_SEED_PATH;
    else process.env.PLAYBOOK_SEED_PATH = previousSeedPath;
  }
});

test("a private-only change advances the version while the public projection hash stays stable", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  process.env.STYLE_PLAYBOOK_GITHUB_REPOSITORY = runtimeRepository;
  const sources = sourceHarness();
  sources.add(commitC, treeC, sourceFiles());
  await checkPlaybook("manual", undefined, { mode: "source", sourceTransport: sources.transport });
  const before = new PlaybookSnapshotStore().getCurrent();

  sources.add(
    commitD,
    treeD,
    sourceFiles({
      privateDescription: "Updated secret research",
      privateBody: "# Secret Lab\n\n## Purpose\n\nUpdated private purpose.\n",
    })
  );
  const result = await checkPlaybook("manual", undefined, {
    mode: "source",
    sourceTransport: sources.transport,
  });

  expect(result.adopted).toBe(true);
  const after = new PlaybookSnapshotStore().getCurrent();
  expect(after?.contentHash).toBe(before?.contentHash);
  expect(after?.publicProjectionHash).toBe(before?.publicProjectionHash);
  expect(after?.sourceIdentity.contentHash).not.toBe(before?.sourceIdentity.contentHash);
  expect(after?.sourceRevision.commit).toBe(commitD);
  expect((await new PlaybookSnapshotStore().getPrevious())?.sourceRevision.commit).toBe(commitC);
  expect(
    after?.admin?.catalog.project_details.find((detail) => detail.item.slug === "secret-lab")?.item
      .description
  ).toBe("Updated private purpose.");
});

test("first source adoption keeps the legacy public export as previous", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  process.env.STYLE_PLAYBOOK_GITHUB_REPOSITORY = runtimeRepository;
  await writeFile(seedPath, encodeJson(makePublicBundle("v3.0.0", "100").edition));
  const store = new PlaybookSnapshotStore();
  const legacy = await store.load(seedPath);
  expect(legacy?.sourceRevision.provider).toBe("seed");
  const sources = sourceHarness();
  sources.add(commitE, treeE, sourceFiles());

  const result = await checkPlaybook("manual", undefined, {
    mode: "source",
    store,
    seedPath,
    sourceTransport: sources.transport,
  });

  expect(result.adopted).toBe(true);
  expect(store.getCurrent()?.sourceRevision.provider).toBe("github");
  expect(store.getCurrent()?.sourceSnapshot).not.toBeNull();
  expect(store.getPrevious()?.contentHash).toBe(legacy?.contentHash);
  expect(store.getPrevious()?.sourceRevision.provider).toBe("seed");
});

test("public search and reading use the public projection while admin search uses the admin projection", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  process.env.STYLE_PLAYBOOK_GITHUB_REPOSITORY = runtimeRepository;
  const sources = sourceHarness();
  sources.add(commitF, treeF, sourceFiles());
  await checkPlaybook("manual", undefined, { mode: "source", sourceTransport: sources.transport });
  const current = new PlaybookSnapshotStore().getCurrent();
  if (!current) throw new Error("Source version was not adopted");

  expect(
    searchPlaybookCandidates(current, "secret research", { limit: 10 }).some(
      (candidate) => candidate.slug === "secret-lab"
    )
  ).toBe(false);
  const admin = administratorSearchEdition(current);
  if (!admin) throw new Error("Administrator projection was not stored");
  const privateCandidate = searchPlaybookCandidates(admin, "secret research", {
    limit: 10,
  }).find((candidate) => candidate.slug === "secret-lab");
  expect(privateCandidate?.visibility).toBe("private");
  expect(privateCandidate?.href).toBe("/admin/playbook?key=project:secret-lab");

  const response = handlePlaybookRequest(
    new Request("http://localhost/playbook/search-index"),
    "/playbook/search-index",
    current
  );
  expect(response.status).toBe(200);
  expect(await response.text()).not.toContain("secret-lab");
});

test("runtime startup performs a source check and keeps the five-minute schedule", async () => {
  process.env.STYLE_PLAYBOOK_GITHUB_TOKEN = "synthetic-token";
  process.env.STYLE_PLAYBOOK_GITHUB_REPOSITORY = runtimeRepository;
  const sources = sourceHarness();
  sources.add(commitG, treeG, sourceFiles());
  let scheduledRun: (() => void | Promise<void>) | undefined;
  let interval = 0;
  const stop = await startContentSyncRuntime({
    mode: "source",
    sourceTransport: sources.transport,
    schedule: (run, intervalMs) => {
      scheduledRun = run;
      interval = intervalMs;
      return () => undefined;
    },
  });
  try {
    let task = (await db.select().from(contentTasks)).find(
      (candidate) => candidate.source === "playbook" && candidate.kind === "sync"
    );
    for (let attempt = 0; attempt < 200 && !task; attempt++) {
      await Bun.sleep(5);
      task = (await db.select().from(contentTasks)).find(
        (candidate) => candidate.source === "playbook" && candidate.kind === "sync"
      );
    }
    if (!task) throw new Error("Startup source check did not start");
    expect((await waitForTask(task.id)).status).toBe("success");
    expect(new PlaybookSnapshotStore().getCurrent()?.sourceRevision.commit).toBe(commitG);
    expect(interval).toBe(PLAYBOOK_SYNC_INTERVAL_MS);

    sources.add(commitH, treeH, sourceFiles({ privateDescription: "Changed private metadata" }));
    await scheduledRun?.();
    expect(new PlaybookSnapshotStore().getCurrent()?.sourceRevision.commit).toBe(commitH);
  } finally {
    stop();
  }
});
