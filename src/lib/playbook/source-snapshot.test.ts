import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { dump as dumpYaml } from "js-yaml";
import {
  createPlaybookSourceSnapshotCache,
  loadPlaybookSourceSnapshot,
  PLAYBOOK_SOURCE_ARTIFACT_PREFIXES,
  PLAYBOOK_SOURCE_PREFIXES,
  type PlaybookSourceProgress,
  type PlaybookSourceSnapshot,
  type PlaybookSourceSnapshotCache,
  type PlaybookSourceSnapshotClock,
  type PlaybookSourceSnapshotConfig,
  type PlaybookSourceSnapshotResult,
} from "./source-snapshot";
import {
  createPlaybookSourceSnapshotTransport,
  PlaybookSourceSnapshotReadError,
  type PlaybookSourceSnapshotTransport,
  type PlaybookSourceTreeEntry,
} from "./source-snapshot-transport";

const repository = "IvanLi-CN/style-playbook-skills";
const ref = "main";
const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const treeA = "1".repeat(40);
const treeB = "2".repeat(40);

const clock: PlaybookSourceSnapshotClock = {
  now: () => new Date("2026-11-29T00:00:00.000Z"),
};

const config: PlaybookSourceSnapshotConfig = {
  repository,
  ref,
  token: "source-token",
};

const topicPath = `${PLAYBOOK_SOURCE_PREFIXES.topics}delivery`;
const privateTopicPath = `${PLAYBOOK_SOURCE_PREFIXES.topics}private-notes`;
const projectSlug = "blog-platform";
const privateProjectSlug = "private-project";
const policySlug = "safe-release";
const policyPath = `${PLAYBOOK_SOURCE_PREFIXES.policies}${policySlug}`;

const paths = {
  topic: `${topicPath}/TOPIC.md`,
  topicChecklist: `${topicPath}/assets/checklist.md`,
  topicCover: `${topicPath}/assets/cover.bin`,
  privateTopic: `${privateTopicPath}/TOPIC.md`,
  project: `${PLAYBOOK_SOURCE_PREFIXES.projects}${projectSlug}.md`,
  projectRecord: `${PLAYBOOK_SOURCE_PREFIXES.projectRecords}${projectSlug}.json`,
  privateProject: `${PLAYBOOK_SOURCE_PREFIXES.projects}${privateProjectSlug}.md`,
  privateProjectRecord: `${PLAYBOOK_SOURCE_PREFIXES.projectRecords}${privateProjectSlug}.json`,
  policy: `${policyPath}/SKILL.md`,
  policyScript: `${policyPath}/assets/verify.sh`,
  topicReport: `${PLAYBOOK_SOURCE_ARTIFACT_PREFIXES.topicReports}delivery.json`,
  projectFingerprint: `${PLAYBOOK_SOURCE_ARTIFACT_PREFIXES.projectFingerprints}${projectSlug}.json`,
} as const;

function document(frontmatter: Record<string, unknown>, body: string) {
  return `---\n${dumpYaml(frontmatter)}---\n\n${body}\n`;
}

function bytesOf(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? Buffer.from(content) : content;
}

function gitBlobSha(content: string | Uint8Array) {
  const bytes = bytesOf(content);
  return createHash("sha1").update(`blob ${bytes.byteLength}\u0000`).update(bytes).digest("hex");
}

function fixtureFiles(): Record<string, string | Uint8Array> {
  return {
    [paths.topic]: document(
      { slug: "delivery", token: "可靠交付", catalog_visibility: "public" },
      "# 可靠交付\n\n稳定发布。"
    ),
    [paths.topicChecklist]: "# Checklist\n\n- verify\n",
    [paths.topicCover]: new Uint8Array([0xff, 0xfe, 0xfd]),
    [paths.privateTopic]: document(
      { slug: "private-notes", token: "内部主题", catalog_visibility: "private" },
      "# 内部主题\n"
    ),
    [paths.project]: document({ slug: projectSlug, project: "Blog Platform" }, "# 项目快照\n"),
    [paths.projectRecord]: JSON.stringify(
      {
        project: "Blog Platform",
        description: "Blog content platform",
        catalog_visibility: "public",
        source_visibility: "public",
        stack: { framework: "Astro" },
      },
      null,
      2
    ),
    [paths.privateProject]: document(
      { slug: privateProjectSlug, project: "Private Project" },
      "# 私有项目\n"
    ),
    [paths.privateProjectRecord]: JSON.stringify(
      {
        project: "Private Project",
        catalog_visibility: "private",
        source_visibility: "private",
      },
      null,
      2
    ),
    [paths.policy]: document(
      {
        slug: policySlug,
        name: "Safe Release",
        description: "Release policy",
        visibility: "private",
      },
      "# 发布规则\n"
    ),
    [paths.policyScript]: "#!/bin/sh\necho verify\n",
    [paths.topicReport]: JSON.stringify({ tags: [{ tag: "delivery", count: 2 }] }),
    [paths.projectFingerprint]: JSON.stringify({ fingerprint: "fingerprint-a" }),
  };
}

interface Harness {
  calls: { resolve: number; tree: number; blob: string[] };
  addTree(
    tree: string,
    files: Record<string, string | Uint8Array>,
    options?: { truncated?: boolean; extraEntries?: PlaybookSourceTreeEntry[] }
  ): void;
  select(commit: string, tree: string): void;
  transport: PlaybookSourceSnapshotTransport;
}

function createHarness(): Harness {
  const trees = new Map<string, PlaybookSourceTreeEntry[]>();
  const truncated = new Set<string>();
  const blobs = new Map<string, Uint8Array>();
  const calls = { resolve: 0, tree: 0, blob: [] as string[] };
  let revision = { commit: commitA, tree: treeA };
  return {
    calls,
    addTree(tree, files, options = {}) {
      const entries: PlaybookSourceTreeEntry[] = Object.entries(files)
        .map(([path, content]) => {
          const bytes = bytesOf(content);
          const sha = gitBlobSha(content);
          blobs.set(sha, bytes);
          return { path, sha, type: "blob" as const };
        })
        .sort((left, right) => (left.path < right.path ? -1 : 1));
      for (const entry of options.extraEntries ?? []) entries.push(entry);
      trees.set(tree, entries);
      if (options.truncated) truncated.add(tree);
    },
    select(commit, tree) {
      revision = { commit, tree };
    },
    transport: {
      async resolveRevision() {
        calls.resolve += 1;
        return revision;
      },
      async readTree({ tree }) {
        calls.tree += 1;
        return {
          truncated: truncated.has(tree),
          entries: trees.get(tree) ?? [],
        };
      },
      async readBlob({ blobSha }) {
        calls.blob.push(blobSha);
        const bytes = blobs.get(blobSha);
        if (!bytes) throw new Error(`Missing test blob: ${blobSha}`);
        return bytes;
      },
    },
  };
}

function load(
  transport: PlaybookSourceSnapshotTransport,
  options: {
    config?: Partial<PlaybookSourceSnapshotConfig>;
    cache?: PlaybookSourceSnapshotCache;
    signal?: AbortSignal;
    onProgress?: (progress: PlaybookSourceProgress) => void;
  } = {}
) {
  return loadPlaybookSourceSnapshot(
    { ...config, ...options.config },
    {
      transport,
      cache: options.cache ?? createPlaybookSourceSnapshotCache(),
      clock,
      signal: options.signal,
      onProgress: options.onProgress,
    }
  );
}

function expectReady(result: PlaybookSourceSnapshotResult): PlaybookSourceSnapshot {
  if (result.status !== "ready")
    throw new Error(
      `Expected ready, got ${result.status}${"message" in result ? `: ${result.message}` : ""}`
    );
  return result.snapshot;
}

describe("playbook source snapshot", () => {
  test("reads every canonical prefix and object kind", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const snapshot = expectReady(await load(harness.transport));

    expect(snapshot.sourceRevision).toEqual({
      provider: "github",
      repository,
      ref,
      commit: commitA,
    });
    expect(snapshot.topics.map((topic) => topic.slug)).toEqual(["delivery", "private-notes"]);
    expect(snapshot.projects.map((project) => project.slug)).toEqual([
      "blog-platform",
      "private-project",
    ]);
    expect(snapshot.policies.map((policy) => policy.slug)).toEqual([policySlug]);

    const topic = snapshot.topics[0];
    expect(topic?.path).toBe(paths.topic);
    expect(topic?.frontmatter.token).toBe("可靠交付");
    expect(topic?.body).toContain("稳定发布");
    expect(topic?.resources.map((resource) => resource.relativePath)).toEqual([
      "assets/checklist.md",
      "assets/cover.bin",
    ]);
    expect(topic?.files.map((file) => file.path)).toEqual([
      paths.topic,
      paths.topicChecklist,
      paths.topicCover,
    ]);
    expect(topic?.files[0]?.blobSha).toBe(gitBlobSha(fixtureFiles()[paths.topic] ?? ""));
    expect(topic?.files[0]?.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(topic?.files[1]?.text).toContain("Checklist");
    expect(topic?.files[2]?.text).toBeNull();
    expect(topic?.visibility).toBe("public");

    const project = snapshot.projects[0];
    expect(project?.record.path).toBe(paths.projectRecord);
    expect(project?.recordMetadata.project).toBe("Blog Platform");
    expect(project?.files.map((file) => file.path)).toEqual([paths.project, paths.projectRecord]);
    expect(project?.sourceVisibility).toBe("public");
    expect(project?.visibility).toBe("public");

    const policy = snapshot.policies[0];
    expect(policy?.path).toBe(paths.policy);
    expect(policy?.resources[0]?.file.text).toContain("echo verify");
    expect(policy?.visibility).toBe("private");

    expect(snapshot.files.map((file) => file.path)).toEqual(
      [...snapshot.files.map((file) => file.path)].sort()
    );
    expect(snapshot.files.map((file) => file.path)).not.toContain(paths.topicReport);
  });

  test("keeps private objects in the source snapshot", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const snapshot = expectReady(await load(harness.transport));

    expect(snapshot.topics.find((topic) => topic.slug === "private-notes")?.visibility).toBe(
      "private"
    );
    expect(
      snapshot.projects.find((project) => project.slug === "private-project")?.visibility
    ).toBe("private");
    expect(
      snapshot.projects.find((project) => project.slug === "private-project")?.sourceVisibility
    ).toBe("private");
    expect(snapshot.policies[0]?.visibility).toBe("private");
  });

  test("separates object-owned generated artifacts from canonical files", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const snapshot = expectReady(await load(harness.transport));

    expect(snapshot.artifacts.map((artifact) => artifact.path)).toEqual([
      paths.projectFingerprint,
      paths.topicReport,
    ]);
    expect(snapshot.topics[0]?.generatedArtifacts).toHaveLength(1);
    expect(snapshot.topics[0]?.generatedArtifacts[0]?.kind).toBe("topic-report");
    expect(snapshot.topics[0]?.generatedArtifacts[0]?.metadata).toEqual({
      tags: [{ tag: "delivery", count: 2 }],
    });
    expect(snapshot.projects[0]?.generatedArtifacts[0]?.kind).toBe("project-fingerprint");
    expect(snapshot.projects[0]?.generatedArtifacts[0]?.metadata).toEqual({
      fingerprint: "fingerprint-a",
    });
    expect(snapshot.files.map((file) => file.path)).not.toContain(paths.projectFingerprint);
  });

  test("reuses a ready snapshot for an unchanged commit", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const cache = createPlaybookSourceSnapshotCache();
    const first = expectReady(await load(harness.transport, { cache }));
    const blobReads = [...harness.calls.blob];
    const second = expectReady(await load(harness.transport, { cache }));

    expect(second).toBe(first);
    expect(harness.calls.resolve).toBe(2);
    expect(harness.calls.tree).toBe(1);
    expect(harness.calls.blob).toEqual(blobReads);
  });

  test("reads only changed blobs when the commit changes", async () => {
    const harness = createHarness();
    const initial = fixtureFiles();
    harness.addTree(treeA, initial);
    const cache = createPlaybookSourceSnapshotCache();
    const first = expectReady(await load(harness.transport, { cache }));
    const initialBlobCount = harness.calls.blob.length;

    const changed = {
      ...initial,
      [paths.topic]: document(
        { slug: "delivery", token: "可靠交付", catalog_visibility: "public" },
        "# 可靠交付\n\n更新后的正文。"
      ),
    };
    harness.addTree(treeB, changed);
    harness.select(commitB, treeB);
    const second = expectReady(await load(harness.transport, { cache }));

    expect(second.sourceRevision.commit).toBe(commitB);
    expect(second.contentHash).not.toBe(first.contentHash);
    expect(harness.calls.blob.slice(initialBlobCount)).toEqual([
      gitBlobSha(changed[paths.topic] ?? ""),
    ]);
    expect(second.topics[0]?.body).toContain("更新后的正文");
  });

  test("rebuilds identity from the new commit even when every blob is unchanged", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const cache = createPlaybookSourceSnapshotCache();
    const first = expectReady(await load(harness.transport, { cache }));
    const blobReads = harness.calls.blob.length;

    harness.addTree(treeB, fixtureFiles());
    harness.select(commitB, treeB);
    const second = expectReady(await load(harness.transport, { cache }));

    expect(second.sourceRevision.commit).toBe(commitB);
    expect(second.contentHash).toBe(first.contentHash);
    expect(second.topics[0]?.sourceHash).toBe(first.topics[0]?.sourceHash);
    expect(harness.calls.blob).toHaveLength(blobReads);
  });

  test("keeps generated artifacts outside the snapshot content identity", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const cache = createPlaybookSourceSnapshotCache();
    const first = expectReady(await load(harness.transport, { cache }));

    const changed = {
      ...fixtureFiles(),
      [paths.topicReport]: JSON.stringify({ tags: [{ tag: "delivery", count: 9 }] }),
    };
    harness.addTree(treeB, changed);
    harness.select(commitB, treeB);
    const second = expectReady(await load(harness.transport, { cache }));

    expect(second.contentHash).toBe(first.contentHash);
    expect(second.topics[0]?.sourceHash).toBe(first.topics[0]?.sourceHash);
    expect(second.topics[0]?.generatedArtifacts[0]?.metadata).toEqual({
      tags: [{ tag: "delivery", count: 9 }],
    });
  });

  test("does not let a malformed generated artifact invalidate canonical content", async () => {
    const harness = createHarness();
    harness.addTree(treeA, {
      ...fixtureFiles(),
      [paths.topicReport]: "{not-json",
    });
    const snapshot = expectReady(await load(harness.transport));
    expect(snapshot.topics[0]?.generatedArtifacts[0]?.metadata).toBeNull();
  });

  test("rejects a tree without canonical documents", async () => {
    const harness = createHarness();
    harness.addTree(treeA, {});
    const result = await load(harness.transport);
    expect(result.status).toBe("invalid");
    expect(result.status === "invalid" && result.message).toContain("no canonical documents");
  });

  test("rejects path escapes, invalid slugs and duplicate paths", async () => {
    const escaped = createHarness();
    escaped.addTree(treeA, {
      [`${PLAYBOOK_SOURCE_PREFIXES.topics}../delivery/TOPIC.md`]: document(
        { slug: "delivery" },
        "# Escape\n"
      ),
    });
    const escapedResult = await load(escaped.transport);
    expect(escapedResult.status).toBe("invalid");
    expect(escapedResult.status === "invalid" && escapedResult.message).toContain(
      "safe repository-relative path"
    );

    const invalidSlug = createHarness();
    invalidSlug.addTree(treeA, {
      [`${PLAYBOOK_SOURCE_PREFIXES.topics}Delivery/TOPIC.md`]: document(
        { slug: "Delivery" },
        "# Delivery\n"
      ),
    });
    const invalidSlugResult = await load(invalidSlug.transport);
    expect(invalidSlugResult.status).toBe("invalid");
    expect(invalidSlugResult.status === "invalid" && invalidSlugResult.message).toContain("slug");

    const duplicate = createHarness();
    duplicate.addTree(treeA, fixtureFiles(), {
      extraEntries: [
        {
          path: paths.topic,
          sha: gitBlobSha("duplicate"),
          type: "blob",
        },
      ],
    });
    const duplicateResult = await load(duplicate.transport);
    expect(duplicateResult.status).toBe("invalid");
    expect(duplicateResult.status === "invalid" && duplicateResult.message).toContain(
      "duplicate path"
    );
  });

  test("ignores VCS placeholders in otherwise empty canonical prefixes", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles(), {
      extraEntries: [
        {
          path: `${PLAYBOOK_SOURCE_ARTIFACT_PREFIXES.projectFingerprints}.gitkeep`,
          sha: gitBlobSha("k1"),
          type: "blob",
        },
        {
          path: `${PLAYBOOK_SOURCE_ARTIFACT_PREFIXES.topicReports}.gitkeep`,
          sha: gitBlobSha("k2"),
          type: "blob",
        },
        {
          path: `${PLAYBOOK_SOURCE_PREFIXES.projectRecords}.gitkeep`,
          sha: gitBlobSha("k3"),
          type: "blob",
        },
        {
          path: `${PLAYBOOK_SOURCE_PREFIXES.projects}.gitkeep`,
          sha: gitBlobSha("k4"),
          type: "blob",
        },
        {
          path: `${PLAYBOOK_SOURCE_PREFIXES.topics}index.md`,
          sha: gitBlobSha("idx"),
          type: "blob",
        },
      ],
    });
    const snapshot = expectReady(await load(harness.transport));

    // Placeholders never become artifacts, records or documents, and never enter the snapshot.
    const placeholderPaths = snapshot.files
      .map((file) => file.path)
      .filter((path) => path.endsWith(".gitkeep"));
    expect(placeholderPaths).toEqual([]);
    expect(snapshot.artifacts.every((artifact) => !artifact.path.endsWith(".gitkeep"))).toBe(true);
    expect(snapshot.projects.map((project) => project.slug)).not.toContain(".gitkeep");
    expect(snapshot.topics.map((topic) => topic.slug)).not.toContain("index");
    expect(snapshot.files.some((file) => file.path.endsWith("/reference-index.md"))).toBe(false);
  });

  test("rejects a canonical path whose frontmatter slug disagrees", async () => {
    const harness = createHarness();
    harness.addTree(treeA, {
      ...fixtureFiles(),
      [paths.project]: document({ slug: "other-project" }, "# 项目快照\n"),
    });
    const result = await load(harness.transport);
    expect(result.status).toBe("invalid");
    expect(result.status === "invalid" && result.message).toContain("does not match path slug");
  });

  test("rejects partial or truncated trees", async () => {
    const partial = createHarness();
    const files = fixtureFiles();
    const withoutRecord = Object.fromEntries(
      Object.entries(files).filter(([path]) => path !== paths.projectRecord)
    );
    partial.addTree(treeA, withoutRecord);
    const partialResult = await load(partial.transport);
    expect(partialResult.status).toBe("invalid");
    expect(partialResult.status === "invalid" && partialResult.message).toContain("no record");

    const truncated = createHarness();
    truncated.addTree(treeA, fixtureFiles(), { truncated: true });
    const truncatedResult = await load(truncated.transport);
    expect(truncatedResult.status).toBe("invalid");
    expect(truncatedResult.status === "invalid" && truncatedResult.message).toContain("truncated");
  });

  test("classifies missing credentials and transport failures", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const unconfigured = await load(harness.transport, {
      config: { token: null },
    });
    expect(unconfigured).toMatchObject({ status: "unconfigured", repository, ref });
    expect(harness.calls.resolve).toBe(0);

    const failing: PlaybookSourceSnapshotTransport = {
      async resolveRevision() {
        throw new Error("network down");
      },
      async readTree() {
        throw new Error("network down");
      },
      async readBlob() {
        throw new Error("network down");
      },
    };
    const failed = await load(failing);
    expect(failed.status).toBe("failed");
    expect(failed.status === "failed" && failed.message).toContain("ref resolution failed");
  });

  test("keeps the transport cause in file read errors", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    harness.transport.readBlob = async () => {
      throw new PlaybookSourceSnapshotReadError("GitHub Playbook source request failed: 502");
    };

    const failed = await load(harness.transport);
    expect(failed.status).toBe("failed");
    if (failed.status !== "failed") return;
    expect(failed.message).toContain("GitHub blob read failed:");
    expect(failed.message).toContain("502");
  });
});

describe("playbook source snapshot transport", () => {
  function jsonResponse(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  test("reads Git Data API commits, trees and blobs", async () => {
    const calls: Array<{ url: string; accept: string | null }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, accept: headers.get("accept") });
      if (url.includes("/commits/main"))
        return jsonResponse({ sha: commitA, commit: { tree: { sha: treeA } } });
      if (url.includes("/git/trees/"))
        return jsonResponse({
          truncated: false,
          tree: [
            { path: "skills/policies/safe-release/SKILL.md", type: "blob", sha: commitB },
            { path: "skills/policies", type: "tree", sha: treeA },
          ],
        });
      if (url.includes("/git/blobs/")) return new Response("blob-body");
      throw new Error(`Unexpected request: ${url}`);
    }) as unknown as typeof fetch;

    const transport = createPlaybookSourceSnapshotTransport("token", fetchImpl);
    expect(await transport.resolveRevision({ repository, ref })).toEqual({
      commit: commitA,
      tree: treeA,
    });
    const tree = await transport.readTree({ repository, tree: treeA });
    expect(tree.entries).toHaveLength(2);
    expect(await transport.readBlob({ repository, blobSha: commitB })).toEqual(
      Buffer.from("blob-body")
    );
    expect(calls[0]?.url).toContain(`/repos/${repository}/commits/main`);
    expect(calls[1]?.url).toContain(`/git/trees/${treeA}?recursive=1`);
    expect(calls[2]?.url).toContain(`/git/blobs/${commitB}`);
    expect(calls[2]?.accept).toBe("application/vnd.github.raw+json");
  });

  test("retries transient blob reads and stops after success", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) return new Response("unavailable", { status: 502 });
      if (calls === 2) throw new Error("socket hang up");
      return new Response("blob-body");
    }) as unknown as typeof fetch;
    const transport = createPlaybookSourceSnapshotTransport("token", fetchImpl, {
      retry: { baseDelayMs: 0 },
    });

    expect(await transport.readBlob({ repository, blobSha: commitB })).toEqual(
      Buffer.from("blob-body")
    );
    expect(calls).toBe(3);
  });

  test("bounds retries and keeps the failing status", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("unavailable", { status: 502 });
    }) as unknown as typeof fetch;
    const transport = createPlaybookSourceSnapshotTransport("token", fetchImpl, {
      retry: { attempts: 2, baseDelayMs: 0 },
    });

    await expect(transport.readBlob({ repository, blobSha: commitB })).rejects.toThrow(/502/u);
    expect(calls).toBe(2);
  });

  test("does not retry invalid responses", async () => {
    let calls = 0;
    const transport = createPlaybookSourceSnapshotTransport(
      "token",
      (async () => {
        calls += 1;
        return jsonResponse({ message: "Not Found" }, 404);
      }) as unknown as typeof fetch,
      { retry: { baseDelayMs: 0 } }
    );

    await expect(transport.readBlob({ repository, blobSha: commitB })).rejects.toMatchObject({
      name: "PlaybookSourceSnapshotInvalidError",
    });
    expect(calls).toBe(1);
  });

  test("reports rate limiting with the reset time", async () => {
    const reset = Math.floor(Date.now() / 1000) + 120;
    const transport = createPlaybookSourceSnapshotTransport(
      "token",
      (async () =>
        new Response("rate limited", {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(reset),
          },
        })) as unknown as typeof fetch,
      { retry: { baseDelayMs: 0 } }
    );

    await expect(transport.resolveRevision({ repository, ref })).rejects.toThrow(/rate limited/u);
  });

  test("stops retrying when the caller aborts", async () => {
    let calls = 0;
    const transport = createPlaybookSourceSnapshotTransport(
      "token",
      (async () => {
        calls += 1;
        return new Response("unavailable", { status: 502 });
      }) as unknown as typeof fetch,
      { retry: { baseDelayMs: 1_000 } }
    );
    const controller = new AbortController();
    controller.abort(new DOMException("cancelled", "AbortError"));

    await expect(
      transport.readBlob({ repository, blobSha: commitB, signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(1);
  });

  test("classifies unavailable and truncated source responses", async () => {
    const unavailable = createPlaybookSourceSnapshotTransport("token", (async () =>
      jsonResponse({ message: "Not Found" }, 404)) as unknown as typeof fetch);
    await expect(unavailable.resolveRevision({ repository, ref })).rejects.toMatchObject({
      name: "PlaybookSourceSnapshotInvalidError",
    });

    const unauthorized = createPlaybookSourceSnapshotTransport("token", (async () =>
      jsonResponse({ message: "Bad credentials" }, 401)) as unknown as typeof fetch);
    await expect(unauthorized.resolveRevision({ repository, ref })).rejects.toMatchObject({
      name: "PlaybookSourceSnapshotReadError",
    });

    const truncated = createPlaybookSourceSnapshotTransport("token", (async () =>
      jsonResponse({ truncated: true, tree: [] })) as unknown as typeof fetch);
    await expect(truncated.readTree({ repository, tree: treeA })).rejects.toMatchObject({
      name: "PlaybookSourceSnapshotInvalidError",
    });
  });
});

describe("playbook source progress", () => {
  test("reports revision, tree, file and parse stages", async () => {
    const harness = createHarness();
    harness.addTree(treeA, {
      ...fixtureFiles(),
      [`${PLAYBOOK_SOURCE_ARTIFACT_PREFIXES.topicReports}orphan.json`]: JSON.stringify({
        tags: [],
      }),
    });
    const progress: PlaybookSourceProgress[] = [];
    expectReady(await load(harness.transport, { onProgress: (entry) => progress.push(entry) }));

    expect(progress[0]).toEqual({ phase: "revision" });
    expect(progress[1]).toEqual({ phase: "tree" });

    const files = progress.flatMap((entry) => (entry.phase === "files" ? [entry] : []));
    expect(files[0]?.done).toBe(0);
    expect(files.at(-1)?.done).toBe(files.at(-1)?.total);
    expect(files.at(-1)?.total).toBeGreaterThan(0);

    const parse = progress.flatMap((entry) => (entry.phase === "parse" ? [entry] : []));
    expect(parse.at(-1)?.total).toBe(5);
    expect(parse.at(-1)?.done).toBe(5);

    const lastFileIndex = progress.reduce(
      (index, entry, at) => (entry.phase === "files" ? at : index),
      -1
    );
    const firstParseIndex = progress.findIndex((entry) => entry.phase === "parse");
    expect(firstParseIndex).toBeGreaterThan(lastFileIndex);
  });

  test("shares one canonical read between concurrent loads", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const cache = createPlaybookSourceSnapshotCache();
    const secondProgress: PlaybookSourceProgress[] = [];
    const [first, second] = await Promise.all([
      load(harness.transport, { cache }),
      load(harness.transport, { cache, onProgress: (entry) => secondProgress.push(entry) }),
    ]);

    expect(first.status).toBe("ready");
    expect(second.status).toBe("ready");
    expect(harness.calls.tree).toBe(1);
    expect(secondProgress.some((entry) => entry.phase === "files")).toBe(true);
    expect(secondProgress.at(-1)?.phase).toBe("parse");
  });

  test("aborts a pending read and allows a fresh read afterwards", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const cache = createPlaybookSourceSnapshotCache();
    const controller = new AbortController();
    const pending = load(harness.transport, { cache, signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    const recovered = await load(harness.transport, { cache });
    expect(recovered.status).toBe("ready");
  });

  test("keeps a healthy reader alive when a sibling cancels", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const cache = createPlaybookSourceSnapshotCache();
    const aborter = new AbortController();
    const cancelled = load(harness.transport, { cache, signal: aborter.signal });
    const survivor = load(harness.transport, { cache });
    aborter.abort();

    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(expectReady(await survivor).sourceRevision.commit).toBe(commitA);
    expect(harness.calls.tree).toBe(1);
  });

  test("relabels a shared read to the caller's ref", async () => {
    const harness = createHarness();
    harness.addTree(treeA, fixtureFiles());
    const cache = createPlaybookSourceSnapshotCache();
    const [main, tag] = await Promise.all([
      load(harness.transport, { cache }),
      load(harness.transport, { cache, config: { ref: "v3.0.1" } }),
    ]);

    expect(expectReady(main).sourceRevision.ref).toBe("main");
    expect(expectReady(tag).sourceRevision.ref).toBe("v3.0.1");
    expect(harness.calls.tree).toBe(1);
  });

  test("cancels the upstream read when the last reader detaches", async () => {
    const cache = createPlaybookSourceSnapshotCache();
    let treeSignal: AbortSignal | undefined;
    let treeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      treeStarted = resolve;
    });
    const transport: PlaybookSourceSnapshotTransport = {
      async resolveRevision() {
        return { commit: commitA, tree: treeA };
      },
      readTree(input) {
        treeSignal = input.signal;
        treeStarted();
        return new Promise<never>((_, reject) => {
          input.signal?.addEventListener("abort", () =>
            reject(new DOMException("cancelled", "AbortError"))
          );
        });
      },
      async readBlob() {
        throw new Error("unreachable");
      },
    };
    const controller = new AbortController();
    const pending = load(transport, { cache, signal: controller.signal });
    await started;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(treeSignal?.aborted).toBe(true);
  });
});
