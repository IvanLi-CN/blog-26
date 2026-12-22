import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { computePlaybookContentHash } from "@/lib/playbook/manifest";
import { projectPlaybookSourceSnapshot } from "@/lib/playbook/projection";
import {
  computePlaybookSourceContentHash,
  PLAYBOOK_SOURCE_PREFIXES,
  type PlaybookSourceProject,
  type PlaybookSourceSnapshot,
  type PlaybookSourceTopic,
} from "@/lib/playbook/source-snapshot";
import {
  contentFileRefs,
  contentFiles,
  playbookContentObjects,
  playbookContentRevisions,
  playbookDrafts,
  playbookSnapshots,
  posts,
  searchOutbox,
  tags as tagsTable,
} from "@/lib/schema";
import { PlaybookActionStore } from "@/server/services/playbook-action-store";
import { importPlaybookSourceSnapshot } from "@/server/services/playbook-content-store";
import {
  getPlaybookSnapshotStore,
  PlaybookSnapshotStore,
} from "@/server/services/playbook-snapshot-store";
import { readTagGroupsFromDB } from "@/server/services/tag-groups";
import { getTagSummaries } from "@/server/services/tag-service";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";
import { executeTool, getTool } from "@/server/tools/registry";
import type { ToolExecutionContext, ToolPrincipal, ToolResult } from "@/server/tools/types";
import "@/server/tools/register";
import { makePublicBundle } from "../../../../tests/lib/playbook-fixture";

const environment = { ...process.env };
let root: string;

const admin: ToolPrincipal = {
  kind: "admin",
  userId: "admin-1",
  email: "admin@example.com",
  scopes: [...ALL_TOOL_CAPABILITIES],
};
const reader: ToolPrincipal = {
  kind: "reader",
  userId: "reader-1",
  scopes: ["content.read_public"],
};

function context(principal: ToolPrincipal, surface: "mcp" | "command" = "command") {
  return {
    principal,
    surface,
    requestId: `req-${Math.random().toString(36).slice(2)}`,
  } satisfies ToolExecutionContext;
}

async function execute(
  principal: ToolPrincipal,
  input: { from: string; to: string }
): Promise<ToolResult<unknown>> {
  const first = await executeTool({ name: "tag.rename", input, ctx: context(principal) });
  if (first.status !== "approval_required") return first;
  return executeTool({
    name: "tag.rename",
    input,
    ctx: { ...context(principal), approvalId: first.approval.id },
    approvalId: first.approval.id,
  });
}

function data<T>(result: ToolResult<unknown>): T {
  if (result.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result.data as T;
}

function content(input: {
  id: string;
  type: "post" | "memo" | "project";
  tags: string[];
  archived?: boolean;
}) {
  return {
    id: input.id,
    slug: input.id.replace(/[^a-z0-9]+/gi, "-"),
    type: input.type,
    title: input.id,
    body: `body ${input.id}`,
    excerpt: "",
    publishDate: Date.now(),
    draft: false,
    public: true,
    archivedAt: input.archived ? Date.now() : null,
    tags: JSON.stringify(input.tags),
    metadata: JSON.stringify({ tags: input.tags, content: `body ${input.id}` }),
    contentHash: `hash-${input.id}`,
    lastModified: 1000,
    source: "database",
    filePath: input.id,
  };
}

function baseContent() {
  return [
    content({ id: "posts/a.md", type: "post", tags: ["Tools", "Tools/CLI", "Other"] }),
    content({ id: "Memos/b.md", type: "memo", tags: ["Tools"] }),
    content({ id: "projects/c.md", type: "project", tags: ["Tools/CLI"] }),
    content({ id: "posts/d.md", type: "post", tags: ["Tools/CI"], archived: true }),
    content({ id: "posts/untouched.md", type: "post", tags: ["Other"] }),
  ];
}

function sourceFile(path: string, text: string) {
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

function playbookTopicSnapshot(slug: string, categories: string[]): PlaybookSourceSnapshot {
  const path = `${PLAYBOOK_SOURCE_PREFIXES.topics}${slug}/TOPIC.md`;
  const text = `---\nschema_version: 3\nkind: topic\nslug: ${slug}\ncatalog_visibility: public\nrelated_projects: []\ncatalog_categories:\n${categories.map((category) => `- ${category}`).join("\n")}\n---\n# Topic: ${slug}\n`;
  const file = sourceFile(path, text);
  const topic = {
    kind: "topic" as const,
    slug,
    path,
    frontmatter: {
      slug,
      catalog_visibility: "public",
      related_projects: [],
      catalog_categories: categories,
    },
    body: `\n# Topic: ${slug}\n`,
    sourceHash: computePlaybookSourceContentHash([file]),
    files: [file],
    resources: [],
    generatedArtifacts: [],
    visibility: "public" as const,
  } satisfies PlaybookSourceTopic;
  return {
    sourceRevision: {
      provider: "github" as const,
      repository: "IvanLi-CN/style-playbook-skills",
      ref: "main",
      commit: "b".repeat(40),
    },
    tree: "2".repeat(40),
    contentHash: computePlaybookSourceContentHash([file]),
    files: [file],
    artifacts: [],
    topics: [topic],
    projects: [],
    policies: [],
  } satisfies PlaybookSourceSnapshot;
}

function playbookProjectSnapshot(slug: string, tags: string[]): PlaybookSourceSnapshot {
  const path = `${PLAYBOOK_SOURCE_PREFIXES.projects}${slug}.md`;
  const recordPath = `${PLAYBOOK_SOURCE_PREFIXES.projectRecords}${slug}.json`;
  const text = `---\nschema_version: 2\nkind: project\nslug: ${slug}\nproject: ${slug}\ncatalog_visibility: public\nsource_visibility: public\n---\n# ${slug}\n`;
  const recordText = JSON.stringify({
    slug,
    project: slug,
    source: `https://github.com/IvanLi-CN/${slug}`,
    stack: {},
    insights: { tags },
  });
  const document = sourceFile(path, text);
  const record = sourceFile(recordPath, recordText);
  const files = [document, record].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0
  );
  const project = {
    kind: "project" as const,
    slug,
    path,
    frontmatter: {
      slug,
      project: slug,
      catalog_visibility: "public",
      source_visibility: "public",
    },
    body: `\n# ${slug}\n`,
    sourceHash: computePlaybookSourceContentHash(files),
    files,
    resources: [],
    generatedArtifacts: [],
    visibility: "public" as const,
    record,
    recordMetadata: JSON.parse(recordText) as Record<string, unknown>,
    sourceVisibility: "public" as const,
  } satisfies PlaybookSourceProject;
  return {
    sourceRevision: {
      provider: "github" as const,
      repository: "IvanLi-CN/style-playbook-skills",
      ref: "main",
      commit: "b".repeat(40),
    },
    tree: "2".repeat(40),
    contentHash: computePlaybookSourceContentHash(files),
    files,
    artifacts: [],
    topics: [],
    projects: [project],
    policies: [],
  } satisfies PlaybookSourceSnapshot;
}

function tagRow(input: {
  id: string;
  icon?: string | null;
  categoryKey?: string | null;
  categoryTitle?: string | null;
  postCount?: number;
  memoCount?: number;
}) {
  return {
    id: input.id,
    categoryKey: input.categoryKey ?? null,
    categoryTitle: input.categoryTitle ?? null,
    icon: input.icon ?? null,
    description: `description ${input.id}`,
    postCount: input.postCount ?? 0,
    memoCount: input.memoCount ?? 0,
    createdAt: 100,
    updatedAt: 100,
  };
}

async function storedTags(id: string): Promise<string[]> {
  const row = db.select({ tags: posts.tags }).from(posts).where(eq(posts.id, id)).get();
  return JSON.parse(row?.tags ?? "[]") as string[];
}

async function storedMetadataTags(id: string): Promise<string[]> {
  const row = db.select({ metadata: posts.metadata }).from(posts).where(eq(posts.id, id)).get();
  const metadata = JSON.parse(row?.metadata ?? "{}") as { tags?: string[] };
  return metadata.tags ?? [];
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "tag-rename-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.CONTENT_AUTHORITY = "database";
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  if (!db) throw new Error("database not initialized");
  db.run(sql.raw("DROP TRIGGER IF EXISTS tag_rename_failure"));
  await db.delete(posts);
  await db.delete(tagsTable);
  await db.delete(playbookDrafts);
  await db.delete(playbookContentObjects);
  await db.delete(playbookContentRevisions);
  await db.delete(playbookSnapshots);
  await db.delete(contentFileRefs);
  await db.delete(contentFiles);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
});

describe("tag.rename", () => {
  test("moves the identity, its descendants, metadata, and group membership", async () => {
    await db.insert(posts).values(baseContent());
    await db.insert(tagsTable).values([
      tagRow({
        id: "Tools",
        icon: "lucide:wrench",
        categoryKey: "dev",
        categoryTitle: "Dev",
        postCount: 3,
        memoCount: 1,
      }),
      tagRow({
        id: "Tools/CLI",
        icon: "lucide:terminal",
        categoryKey: "cli",
        categoryTitle: "CLI",
      }),
    ]);

    const summary = data<{
      from: string;
      to: string;
      contentRows: number;
      tagRows: number;
      groups: Array<{ key: string; title: string }>;
      skippedCodeDefined: unknown[];
      playbook: {
        topics: string[];
        projects: string[];
        draftsCreated: Array<{ kind: string; slug: string }>;
      };
    }>(await execute(admin, { from: "#Tools", to: " /Beta " }));

    expect(summary).toEqual({
      from: "Tools",
      to: "Beta",
      contentRows: 4,
      tagRows: 2,
      groups: [
        { key: "cli", title: "CLI" },
        { key: "dev", title: "Dev" },
      ],
      skippedCodeDefined: [],
      playbook: { topics: [], projects: [], draftsCreated: [] },
    });

    expect(await storedTags("posts/a.md")).toEqual(["Beta", "Beta/CLI", "Other"]);
    expect(await storedTags("Memos/b.md")).toEqual(["Beta"]);
    expect(await storedTags("projects/c.md")).toEqual(["Beta/CLI"]);
    expect(await storedTags("posts/d.md")).toEqual(["Beta/CI"]);
    expect(await storedTags("posts/untouched.md")).toEqual(["Other"]);
    expect(await storedMetadataTags("posts/a.md")).toEqual(["Beta", "Beta/CLI", "Other"]);
    expect(await storedMetadataTags("projects/c.md")).toEqual(["Beta/CLI"]);

    const moved = await db.select().from(tagsTable).orderBy(tagsTable.id);
    expect(moved.map((row) => row.id)).toEqual(["Beta", "Beta/CLI"]);
    expect(moved[0]).toMatchObject({
      icon: "lucide:wrench",
      description: "description Tools",
      categoryKey: "dev",
      categoryTitle: "Dev",
      postCount: 3,
      memoCount: 1,
      createdAt: 100,
    });
    expect(moved[1]).toMatchObject({
      icon: "lucide:terminal",
      categoryKey: "cli",
      categoryTitle: "CLI",
    });

    const groups = await readTagGroupsFromDB();
    expect(groups.groups).toEqual([
      { key: "cli", title: "CLI", tags: ["Beta/CLI"] },
      { key: "dev", title: "Dev", tags: ["Beta"] },
    ]);

    const names = (await getTagSummaries({ includeDrafts: true, includeUnpublished: true })).map(
      (tag) => tag.name
    );
    expect(names).toContain("Beta");
    expect(names).toContain("Beta/CLI");
    expect(names).not.toContain("Tools");
    expect(names).not.toContain("Tools/CLI");

    const queued = await db
      .select({ contentId: searchOutbox.contentId })
      .from(searchOutbox)
      .where(inArray(searchOutbox.contentId, ["posts/a.md", "Memos/b.md", "projects/c.md"]));
    expect(new Set(queued.map((row) => row.contentId))).toEqual(
      new Set(["posts/a.md", "Memos/b.md", "projects/c.md"])
    );

    const hashed = db
      .select({ contentHash: posts.contentHash })
      .from(posts)
      .where(eq(posts.id, "posts/a.md"))
      .get();
    expect(hashed?.contentHash).not.toBe("hash-posts/a.md");
  });

  test("normalizes non-canonical metadata tags before matching the rename", async () => {
    const nfd = "Cafe\u0301";
    await db.insert(posts).values([
      {
        ...content({ id: "posts/nfd.md", type: "post", tags: ["Café"] }),
        metadata: JSON.stringify({ tags: [`#${nfd}`, ` ${nfd} `], content: "body posts/nfd.md" }),
      },
      {
        ...content({ id: "posts/child.md", type: "post", tags: ["Café/Roast"] }),
        metadata: JSON.stringify({ tags: ["#Café/Roast"], content: "body posts/child.md" }),
      },
      {
        ...content({ id: "posts/stray.md", type: "post", tags: ["Other"] }),
        metadata: JSON.stringify({ tags: ["Other"], content: "body posts/stray.md" }),
      },
    ]);

    const summary = data<{ contentRows: number }>(
      await execute(admin, { from: nfd, to: "Coffee" })
    );
    expect(summary.contentRows).toBe(2);

    expect(await storedTags("posts/nfd.md")).toEqual(["Coffee"]);
    expect(await storedMetadataTags("posts/nfd.md")).toEqual(["Coffee"]);
    expect(await storedTags("posts/child.md")).toEqual(["Coffee/Roast"]);
    expect(await storedMetadataTags("posts/child.md")).toEqual(["Coffee/Roast"]);
    expect(await storedMetadataTags("posts/stray.md")).toEqual(["Other"]);
  });

  test("rejects an existing target instead of merging identities", async () => {
    await db
      .insert(posts)
      .values([
        ...baseContent(),
        content({ id: "posts/existing.md", type: "post", tags: ["Beta", "Beta/Legacy"] }),
      ]);
    await db.insert(tagsTable).values([tagRow({ id: "Tools", categoryKey: "dev" })]);

    const result = await execute(admin, { from: "Tools", to: "Beta" });
    expect(result).toMatchObject({ status: "error", error: { code: "CONFLICT" } });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).toContain("already exists");

    expect(await storedTags("posts/a.md")).toEqual(["Tools", "Tools/CLI", "Other"]);
    expect(await storedTags("posts/existing.md")).toEqual(["Beta", "Beta/Legacy"]);
    const rows = await db.select().from(tagsTable);
    expect(rows.map((row) => row.id)).toEqual(["Tools"]);
  });

  test("rejects code-defined project catalog tags without writing", async () => {
    await db
      .insert(posts)
      .values([...baseContent(), content({ id: "posts/rust.md", type: "post", tags: ["Rust"] })]);

    const result = await execute(admin, { from: "Rust", to: "Rustacean" });
    expect(result).toMatchObject({ status: "error", error: { code: "CONFLICT" } });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).toContain("project catalog");
    expect(result.error.message).toContain("build-time source");

    expect(await storedTags("posts/rust.md")).toEqual(["Rust"]);
    expect(await storedTags("posts/a.md")).toEqual(["Tools", "Tools/CLI", "Other"]);
  });

  test("validates empty, identical, and self-descendant targets", async () => {
    await db.insert(posts).values(baseContent());

    const identical = await execute(admin, { from: "Tools", to: "Tools" });
    expect(identical).toMatchObject({ status: "error", error: { code: "VALIDATION" } });

    const nested = await execute(admin, { from: "Tools", to: "Tools/Next" });
    expect(nested).toMatchObject({ status: "error", error: { code: "VALIDATION" } });

    const missing = await execute(admin, { from: "Missing", to: "Beta" });
    expect(missing).toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });

    expect(await storedTags("posts/a.md")).toEqual(["Tools", "Tools/CLI", "Other"]);
  });

  test("declares write metadata, approval, and the interactive surfaces", async () => {
    const tool = getTool("tag.rename");
    expect(tool).toMatchObject({
      name: "tag.rename",
      capabilities: ["config.write"],
      approval: "required",
      readOnly: false,
    });
    expect(tool?.surfaces).toEqual(["mcp", "assistant", "command"]);

    await db.insert(posts).values(baseContent());
    const readerResult = await executeTool({
      name: "tag.rename",
      input: { from: "Tools", to: "Beta" },
      ctx: context(reader),
    });
    expect(readerResult).toMatchObject({ status: "error", error: { code: "FORBIDDEN" } });

    const challenge = await executeTool({
      name: "tag.rename",
      input: { from: "Tools", to: "Beta" },
      ctx: context(admin),
    });
    expect(challenge.status).toBe("approval_required");
    if (challenge.status !== "approval_required") throw new Error("expected approval_required");
    expect(challenge.approval.preview).toEqual({ from: "Tools", to: "Beta" });
    expect(await storedTags("posts/a.md")).toEqual(["Tools", "Tools/CLI", "Other"]);
  });

  test("rewrites an inline tag in the memo body so a later save cannot resurrect it", async () => {
    await db.insert(posts).values({
      ...content({ id: "Memos/inline.md", type: "memo", tags: ["Tools", "Tools/CLI"] }),
      body: "想法 #Tools 与 #Tools/CLI",
      metadata: JSON.stringify({
        tags: ["Tools", "Tools/CLI"],
        content: "想法 #Tools 与 #Tools/CLI",
      }),
    });
    await db
      .insert(tagsTable)
      .values([
        tagRow({ id: "Tools", categoryKey: "dev" }),
        tagRow({ id: "Tools/CLI", categoryKey: "cli" }),
      ]);

    data(await execute(admin, { from: "Tools", to: "Beta" }));

    const row = await db.select().from(posts).where(eq(posts.id, "Memos/inline.md")).get();
    expect(row?.body).toBe("想法 #Beta 与 #Beta/CLI");
    expect(JSON.parse(row?.metadata ?? "{}").content).toBe("想法 #Beta 与 #Beta/CLI");
    expect(JSON.parse(row?.tags ?? "[]")).toEqual(["Beta", "Beta/CLI"]);
  });

  test("leaves the reading projection alone when it is not the authored body", async () => {
    await db.insert(posts).values({
      ...content({ id: "Memos/projected.md", type: "memo", tags: ["Tools"] }),
      body: "摘要正文 #Tools",
      metadata: JSON.stringify({ tags: ["Tools"], content: "想法 #Tools", public: false }),
    });
    await db.insert(tagsTable).values([tagRow({ id: "Tools", categoryKey: "dev" })]);

    data(await execute(admin, { from: "Tools", to: "Beta" }));

    const row = await db.select().from(posts).where(eq(posts.id, "Memos/projected.md")).get();
    expect(row?.body).toBe("摘要正文 #Tools");
    expect(JSON.parse(row?.metadata ?? "{}")).toMatchObject({
      content: "想法 #Beta",
      public: false,
    });
    expect(JSON.parse(row?.tags ?? "[]")).toEqual(["Beta"]);
  });

  test("rejects a target the inline grammar would truncate on the next save", async () => {
    await db.insert(posts).values({
      ...content({ id: "Memos/inline.md", type: "memo", tags: ["Tools"] }),
      body: "想法 #Tools",
      metadata: JSON.stringify({ tags: ["Tools"], content: "想法 #Tools" }),
    });
    await db.insert(tagsTable).values([tagRow({ id: "Tools", categoryKey: "dev" })]);

    const result = await execute(admin, { from: "Tools", to: "Node.js" });
    expect(result).toMatchObject({ status: "error", error: { code: "VALIDATION" } });

    const row = await db.select().from(posts).where(eq(posts.id, "Memos/inline.md")).get();
    expect(JSON.parse(row?.tags ?? "[]")).toEqual(["Tools"]);
    expect(row?.body).toBe("想法 #Tools");
  });

  test("aborts before blog writes when an affected Playbook object has a draft", async () => {
    await db.insert(posts).values(baseContent());
    importPlaybookSourceSnapshot(playbookTopicSnapshot("alpha", ["Tools"]), {
      actor: "tester",
      source: "test",
    });
    new PlaybookActionStore().saveDraft({
      key: "topic:alpha",
      kind: "topic",
      slug: "alpha",
      operation: "update",
      targetSlug: null,
      baseHash: null,
      baseCommit: null,
      status: "draft",
      files: [],
      baseFiles: [],
      pushedHash: null,
      actor: "tester",
      source: "test",
      commit: null,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    });

    const result = await execute(admin, { from: "Tools", to: "Beta" });
    expect(result).toMatchObject({ status: "error", error: { code: "CONFLICT" } });
    expect(await storedTags("posts/a.md")).toEqual(["Tools", "Tools/CLI", "Other"]);
    expect(await db.select().from(playbookDrafts)).toHaveLength(1);
  });

  test("rejects renaming catalog-only Playbook tags without a source content library", async () => {
    await db.insert(posts).values(content({ id: "posts/topic.md", type: "post", tags: ["工程"] }));
    const seedPath = join(root, "seed-edition.json");
    writeFileSync(seedPath, JSON.stringify(makePublicBundle().edition));
    await getPlaybookSnapshotStore().seedIfEmpty(seedPath);

    const result = await execute(admin, { from: "工程", to: "Engineering" });
    expect(result).toMatchObject({ status: "error", error: { code: "CONFLICT" } });
    if (result.status !== "error") throw new Error("expected error");
    expect(result.error.message).toContain("source content library");
    expect(await storedTags("posts/topic.md")).toEqual(["工程"]);
    expect(await db.select().from(playbookDrafts)).toHaveLength(0);
  });

  test("creates a Playbook topic draft without publishing when a topic category is renamed", async () => {
    await db.insert(posts).values(baseContent());
    const source = playbookTopicSnapshot("alpha", ["Tools"]);
    importPlaybookSourceSnapshot(source, { actor: "tester", source: "test" });
    const projection = projectPlaybookSourceSnapshot(source);
    new PlaybookSnapshotStore().adopt(
      {
        ...projection.public,
        sourceRevision: source.sourceRevision,
        contentHash: computePlaybookContentHash(projection.public),
        sourceSnapshot: source,
        admin: projection.admin,
      },
      { expectedCurrent: null }
    );

    const summary = data<{
      playbook: {
        topics: string[];
        projects: string[];
        draftsCreated: Array<{ kind: string; slug: string }>;
      };
    }>(await execute(admin, { from: "Tools", to: "Beta" }));

    expect(summary.playbook).toEqual({
      topics: ["alpha"],
      projects: [],
      draftsCreated: [{ kind: "topic", slug: "alpha" }],
    });
    const draft = new PlaybookActionStore().getDraft("topic:alpha");
    expect(draft?.operation).toBe("update");
    const topicFile = draft?.files.find((file) => file.path.endsWith("/TOPIC.md"));
    expect(topicFile).toBeDefined();
    const text = Buffer.from(topicFile?.data ?? "", "base64").toString("utf8");
    expect(text).toContain("- Beta");
    expect(text).not.toContain("- Tools");
  });

  test("creates a Playbook project draft without publishing when a project tag is renamed", async () => {
    await db.insert(posts).values(baseContent());
    const source = playbookProjectSnapshot("alpha-project", ["Tools", "Other"]);
    importPlaybookSourceSnapshot(source, { actor: "tester", source: "test" });
    const projection = projectPlaybookSourceSnapshot(source);
    new PlaybookSnapshotStore().adopt(
      {
        ...projection.public,
        sourceRevision: source.sourceRevision,
        contentHash: computePlaybookContentHash(projection.public),
        sourceSnapshot: source,
        admin: projection.admin,
      },
      { expectedCurrent: null }
    );

    const summary = data<{
      playbook: {
        topics: string[];
        projects: string[];
        draftsCreated: Array<{ kind: string; slug: string }>;
      };
    }>(await execute(admin, { from: "Tools", to: "Beta" }));

    expect(summary.playbook).toEqual({
      topics: [],
      projects: ["alpha-project"],
      draftsCreated: [{ kind: "project", slug: "alpha-project" }],
    });
    const draft = new PlaybookActionStore().getDraft("project:alpha-project");
    expect(draft?.operation).toBe("update");
    const recordFile = draft?.files.find((file) =>
      /\/data\/projects\/alpha-project\.json$/u.test(file.path)
    );
    expect(recordFile).toBeDefined();
    const record = JSON.parse(Buffer.from(recordFile?.data ?? "", "base64").toString("utf8")) as {
      insights?: { tags?: string[] };
    };
    expect(record.insights?.tags).toEqual(["Beta", "Other"]);
  });

  test("rolls back content and metadata when the transaction fails", async () => {
    await db.insert(posts).values(baseContent());
    const source = playbookTopicSnapshot("alpha", ["Tools"]);
    importPlaybookSourceSnapshot(source, { actor: "tester", source: "test" });
    const projection = projectPlaybookSourceSnapshot(source);
    new PlaybookSnapshotStore().adopt(
      {
        ...projection.public,
        sourceRevision: source.sourceRevision,
        contentHash: computePlaybookContentHash(projection.public),
        sourceSnapshot: source,
        admin: projection.admin,
      },
      { expectedCurrent: null }
    );
    await db
      .insert(tagsTable)
      .values([
        tagRow({ id: "Tools", icon: "lucide:wrench", categoryKey: "dev", postCount: 3 }),
        tagRow({ id: "Tools/CLI", categoryKey: "cli" }),
      ]);
    db.run(
      sql.raw(
        "CREATE TRIGGER tag_rename_failure BEFORE INSERT ON tags WHEN NEW.id = 'Beta' BEGIN SELECT RAISE(ABORT, 'rename failure'); END"
      )
    );

    const result = await execute(admin, { from: "Tools", to: "Beta" });
    expect(result).toMatchObject({ status: "error", error: { code: "INTERNAL" } });

    expect(await storedTags("posts/a.md")).toEqual(["Tools", "Tools/CLI", "Other"]);
    expect(await storedTags("Memos/b.md")).toEqual(["Tools"]);
    expect(await storedTags("projects/c.md")).toEqual(["Tools/CLI"]);
    expect(await storedTags("posts/d.md")).toEqual(["Tools/CI"]);
    expect(await storedMetadataTags("posts/a.md")).toEqual(["Tools", "Tools/CLI", "Other"]);

    const rows = await db.select().from(tagsTable).orderBy(tagsTable.id);
    expect(rows.map((row) => row.id)).toEqual(["Tools", "Tools/CLI"]);
    expect(rows[0]).toMatchObject({ icon: "lucide:wrench", categoryKey: "dev", postCount: 3 });

    const hashed = db
      .select({ contentHash: posts.contentHash, lastModified: posts.lastModified })
      .from(posts)
      .where(eq(posts.id, "posts/a.md"))
      .get();
    expect(hashed).toEqual({ contentHash: "hash-posts/a.md", lastModified: 1000 });
    expect(await db.select().from(playbookDrafts)).toHaveLength(0);
  });
});
