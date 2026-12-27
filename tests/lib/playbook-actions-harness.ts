import { createHash } from "node:crypto";
import { dump as dumpYaml } from "js-yaml";
import type { ContentRepoTreeEntry } from "@/lib/content-repo/github";
import {
  gitBlobSha,
  PLAYBOOK_POLICY_ROOT,
  PLAYBOOK_PROJECT_FINGERPRINT_ROOT,
  PLAYBOOK_PROJECT_RECORD_ROOT,
  PLAYBOOK_PROJECT_ROOT,
  PLAYBOOK_TOPIC_REPORT_ROOT,
  PLAYBOOK_TOPIC_ROOT,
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
  PlaybookActionService,
  type PlaybookActor,
  type PlaybookEditionView,
  type PlaybookWriteTransport,
} from "@/server/services/playbook-actions";

const repository = "IvanLi-CN/style-playbook-skills";
const ref = "main";
const commitA = "a".repeat(40);
const treeA = "1".repeat(40);

export const topicPath = `${PLAYBOOK_TOPIC_ROOT}delivery/TOPIC.md`;
export const topicChecklist = `${PLAYBOOK_TOPIC_ROOT}delivery/assets/checklist.md`;
export const projectPath = `${PLAYBOOK_PROJECT_ROOT}blog-platform.md`;
export const projectRecordPath = `${PLAYBOOK_PROJECT_RECORD_ROOT}blog-platform.json`;
export const policyPath = `${PLAYBOOK_POLICY_ROOT}safe-release/SKILL.md`;
export const policyScript = `${PLAYBOOK_POLICY_ROOT}safe-release/assets/verify.sh`;
export const privatePolicyPath = `${PLAYBOOK_POLICY_ROOT}private-policy/SKILL.md`;
export const topicReport = `${PLAYBOOK_TOPIC_REPORT_ROOT}delivery.json`;
export const projectFingerprint = `${PLAYBOOK_PROJECT_FINGERPRINT_ROOT}blog-platform.json`;

function document(frontmatter: Record<string, unknown>, body: string) {
  return `---\n${dumpYaml(frontmatter)}---\n\n${body}\n`;
}

function bytesOf(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? new TextEncoder().encode(content) : content;
}

export function playbookActionFixtureFiles(): Record<string, string | Uint8Array> {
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
    [privatePolicyPath]: document(
      {
        slug: "private-policy",
        name: "Private Policy",
        description: "Internal release policy",
        primary_topic: "delivery",
        visibility: "private",
        policy_dependencies: [],
      },
      "# Private Policy\n\nInternal instructions."
    ),
    [topicReport]: JSON.stringify({ tags: [] }),
    [projectFingerprint]: JSON.stringify({ fingerprint: "a" }),
  };
}

export class PlaybookSourceHarness {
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

export class PlaybookWriterHarness implements PlaybookWriteTransport {
  files: Map<string, Uint8Array>;
  readonly blobs = new Map<string, Uint8Array>();
  readonly messages: string[] = [];
  readonly refUpdates: string[] = [];
  readonly treeEntries: ContentRepoTreeEntry[][] = [];
  private readonly stagedTrees = new Map<string, Map<string, Uint8Array>>();
  tree = treeA;
  commit = commitA;
  failCreateCommit: Error | null = null;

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
      .update([...nextFiles.keys()].sort().join("\n"))
      .digest("hex");
    this.stagedTrees.set(tree, nextFiles);
    return tree;
  }

  async createCommit(input: { message: string; tree: string; parents: string[] }) {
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
    return commit;
  }
}

let sequence = 0;

/** Per-harness edition reader so each harness owns its snapshot cache. */
function harnessEdition(source: PlaybookSourceHarness) {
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

export function createPlaybookActionsHarness() {
  const files = playbookActionFixtureFiles();
  const source = new PlaybookSourceHarness(files);
  const writer = new PlaybookWriterHarness(files);
  const service = new PlaybookActionService({
    config: { repository, ref, token: "read-token" },
    sourceTransport: source.transport,
    writeTransport: writer,
    clock: { now: () => new Date("2026-11-29T00:00:00.000Z") },
    generateId: () => `id-${++sequence}`,
    edition: harnessEdition(source),
  });
  const actor: PlaybookActor = { id: "admin-1", source: "admin" };
  return { service, source, writer, actor };
}

export function bytesAt(files: Map<string, Uint8Array>, path: string): string {
  const bytes = files.get(path);
  if (!bytes) throw new Error(`Missing file: ${path}`);
  return new TextDecoder().decode(bytes);
}
