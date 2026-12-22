import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import {
  computePlaybookSourceContentHash,
  PLAYBOOK_SOURCE_PREFIXES,
  type PlaybookSourceFile,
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
} from "@/lib/schema";
import { makePublicBundle } from "../../../../tests/lib/playbook-fixture";
import { PlaybookActionStore } from "../playbook-action-store";
import { importPlaybookSourceSnapshot } from "../playbook-content-store";
import { getPlaybookSnapshotStore } from "../playbook-snapshot-store";
import {
  readPlaybookTagDeclarations,
  readPublicPlaybookTagDeclarations,
} from "../playbook-tag-source";

const repository = "IvanLi-CN/style-playbook-skills";
const ref = "main";
const commit = "b".repeat(40);
const tree = "2".repeat(40);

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

function topic(slug: string, categories: string[], visibility: "public" | "private") {
  const path = `${PLAYBOOK_SOURCE_PREFIXES.topics}${slug}/TOPIC.md`;
  const document = file(path, `# Topic: ${slug}\n`);
  return {
    kind: "topic" as const,
    slug,
    path,
    frontmatter: { slug, catalog_visibility: visibility, catalog_categories: categories },
    body: `\n# Topic: ${slug}\n`,
    sourceHash: computePlaybookSourceContentHash([document]),
    files: [document],
    resources: [],
    generatedArtifacts: [],
    visibility,
  } satisfies PlaybookSourceTopic;
}

function project(
  slug: string,
  tags: string[],
  visibility: "public" | "private",
  body = "# Project\n"
) {
  const path = `${PLAYBOOK_SOURCE_PREFIXES.projects}${slug}.md`;
  const recordPath = `${PLAYBOOK_SOURCE_PREFIXES.projectRecords}${slug}.json`;
  const document = file(path, body);
  const record = file(recordPath, JSON.stringify({ slug, insights: { tags } }));
  const files = [document, record];
  return {
    kind: "project" as const,
    slug,
    path,
    frontmatter: { slug, catalog_visibility: visibility },
    body: `\n${body}\n`,
    sourceHash: computePlaybookSourceContentHash(files),
    files,
    resources: [],
    generatedArtifacts: [],
    visibility,
    record,
    recordMetadata: { slug, insights: { tags } },
    sourceVisibility: "public" as const,
  } satisfies PlaybookSourceProject;
}

function snapshot(topics: PlaybookSourceTopic[], projects: PlaybookSourceProject[]) {
  const files = [...topics, ...projects].flatMap((object) => object.files);
  return {
    sourceRevision: { provider: "github" as const, repository, ref, commit },
    tree,
    contentHash: computePlaybookSourceContentHash(files),
    files,
    artifacts: [],
    topics,
    projects,
    policies: [],
  } satisfies PlaybookSourceSnapshot;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "playbook-tag-source-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(contentFileRefs);
  await db.delete(contentFiles);
  await db.delete(playbookDrafts);
  await db.delete(playbookContentObjects);
  await db.delete(playbookContentRevisions);
  await db.delete(playbookSnapshots);
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

describe("readPlaybookTagDeclarations", () => {
  test("reads topic categories and project record tags, ignoring body tag lines", () => {
    importPlaybookSourceSnapshot(
      snapshot(
        [topic("alpha", ["Develop/Rust", "工具"], "public")],
        // Body still contains a legacy `- Tags:` line; it must not be parsed.
        [project("beta", ["Develop/React"], "public", "## Taxonomy\n\n- Tags: Legacy Tag\n")]
      ),
      { actor: "tester", source: "test" }
    );

    const declarations = readPlaybookTagDeclarations({ includePrivate: false });
    expect(declarations.topics).toEqual([{ slug: "alpha", categories: ["Develop/Rust", "工具"] }]);
    expect(declarations.projects).toEqual([{ slug: "beta", tags: ["Develop/React"] }]);
  });

  test("excludes private objects unless the caller can read them", () => {
    importPlaybookSourceSnapshot(
      snapshot(
        [topic("public-topic", ["Frontend"], "public"), topic("secret", ["Internal"], "private")],
        [project("visible", ["Svelte"], "public"), project("hidden", ["Svelte"], "private")]
      ),
      { actor: "tester", source: "test" }
    );

    const publicView = readPlaybookTagDeclarations({ includePrivate: false });
    expect(publicView.topics.map((topic) => topic.slug)).toEqual(["public-topic"]);
    expect(publicView.projects.map((project) => project.slug)).toEqual(["visible"]);

    const adminView = readPlaybookTagDeclarations({ includePrivate: true });
    expect(adminView.topics.map((topic) => topic.slug).sort()).toEqual(["public-topic", "secret"]);
    expect(adminView.projects.map((project) => project.slug).sort()).toEqual(["hidden", "visible"]);
  });

  test("reads drafts, filters private drafts from public views, and throws in strict mode", () => {
    const store = new PlaybookActionStore();
    const encode = (text: string) => Buffer.from(text, "utf8").toString("base64");
    store.saveDraft({
      key: "topic:draft-topic",
      kind: "topic",
      slug: "draft-topic",
      operation: "update",
      targetSlug: null,
      baseHash: null,
      baseCommit: null,
      status: "draft",
      files: [
        {
          path: "skills/style-playbook/references/topics/draft-topic/TOPIC.md",
          data: encode(
            "---\nschema_version: 3\nkind: topic\nslug: draft-topic\ncatalog_visibility: private\ncatalog_categories:\n- DraftTag\n---\n# Topic: Draft\n"
          ),
        },
      ],
      baseFiles: [],
      pushedHash: null,
      actor: "tester",
      source: "test",
      commit: null,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    });

    expect(
      readPlaybookTagDeclarations({ includePrivate: true, includeDrafts: true }).topics
    ).toContainEqual({ slug: "draft-topic", categories: ["DraftTag"] });
    expect(
      readPlaybookTagDeclarations({ includePrivate: false, includeDrafts: true }).topics
    ).toEqual([]);
    expect(
      readPlaybookTagDeclarations({ includePrivate: true, includeDrafts: false }).topics
    ).toEqual([]);

    store.saveDraft({
      key: "project:draft-project",
      kind: "project",
      slug: "draft-project",
      operation: "update",
      targetSlug: null,
      baseHash: null,
      baseCommit: null,
      status: "draft",
      files: [
        {
          path: "skills/style-playbook/references/data/projects/draft-project.json",
          data: encode(
            JSON.stringify({
              slug: "draft-project",
              insights: { tags: ["ProjectDraftTag"] },
            })
          ),
        },
        {
          path: "skills/style-playbook/references/projects/draft-project.md",
          data: encode(
            "---\nschema_version: 2\nkind: project\nslug: draft-project\ncatalog_visibility: public\n---\n# Draft Project\n"
          ),
        },
      ],
      baseFiles: [],
      pushedHash: null,
      actor: "tester",
      source: "test",
      commit: null,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    });
    expect(
      readPlaybookTagDeclarations({ includePrivate: false, includeDrafts: true }).projects
    ).toContainEqual({ slug: "draft-project", tags: ["ProjectDraftTag"] });
    expect(
      readPlaybookTagDeclarations({ includePrivate: true, includeDrafts: false }).projects
    ).toEqual([]);

    store.saveDraft({
      key: "project:broken-record",
      kind: "project",
      slug: "broken-record",
      operation: "update",
      targetSlug: null,
      baseHash: null,
      baseCommit: null,
      status: "draft",
      files: [
        {
          path: "skills/style-playbook/references/data/projects/broken-record.json",
          data: encode("{not-json"),
        },
      ],
      baseFiles: [],
      pushedHash: null,
      actor: "tester",
      source: "test",
      commit: null,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    });

    expect(
      readPlaybookTagDeclarations({ includePrivate: true, includeDrafts: true }).projects
    ).toEqual([{ slug: "draft-project", tags: ["ProjectDraftTag"] }]);
    expect(() =>
      readPlaybookTagDeclarations({
        includePrivate: true,
        includeDrafts: true,
        strict: true,
      })
    ).toThrow();
  });

  test("falls back to the adopted snapshot catalog when the content library is empty", async () => {
    const seedPath = join(root, "seed-edition.json");
    writeFileSync(seedPath, JSON.stringify(makePublicBundle().edition));
    await getPlaybookSnapshotStore().seedIfEmpty(seedPath);

    expect(readPlaybookTagDeclarations({ includePrivate: false })).toEqual({
      topics: [
        expect.objectContaining({
          slug: "delivery",
          categories: ["工程", "Release"],
          title: "可靠交付",
        }),
      ],
      projects: [
        expect.objectContaining({
          slug: "sample-project",
          tags: ["astro", "交付"],
          name: "Sample Project",
        }),
      ],
    });
  });

  test("public reader returns only the adopted public catalog declarations", async () => {
    importPlaybookSourceSnapshot(
      snapshot(
        [topic("private-topic", ["Hidden"], "private")],
        [project("private-project", ["HiddenProject"], "private")]
      ),
      { actor: "tester", source: "test" }
    );
    const seedPath = join(root, "seed-public-edition.json");
    writeFileSync(seedPath, JSON.stringify(makePublicBundle().edition));
    await getPlaybookSnapshotStore().seedIfEmpty(seedPath);

    expect(readPublicPlaybookTagDeclarations()).toEqual({
      topics: [
        expect.objectContaining({
          slug: "delivery",
          categories: ["工程", "Release"],
          title: "可靠交付",
        }),
      ],
      projects: [
        expect.objectContaining({
          slug: "sample-project",
          tags: ["astro", "交付"],
          name: "Sample Project",
        }),
      ],
    });
  });

  test("public reader falls back to a static bundle when no snapshot is adopted", () => {
    const bundleDir = join(root, "static-bundle");
    mkdirSync(bundleDir, { recursive: true });
    const bundle = makePublicBundle();
    writeFileSync(
      join(bundleDir, "playbook-public-manifest.json"),
      JSON.stringify(bundle.manifest)
    );
    writeFileSync(join(bundleDir, bundle.manifest.bundle.name), bundle.archive);
    const previous = process.env.PLAYBOOK_BUNDLE_DIR;
    process.env.PLAYBOOK_BUNDLE_DIR = bundleDir;
    try {
      expect(readPublicPlaybookTagDeclarations()).toEqual({
        topics: [
          expect.objectContaining({
            slug: "delivery",
            categories: ["工程", "Release"],
            title: "可靠交付",
          }),
        ],
        projects: [
          expect.objectContaining({
            slug: "sample-project",
            tags: ["astro", "交付"],
            name: "Sample Project",
          }),
        ],
      });
    } finally {
      if (previous === undefined) delete process.env.PLAYBOOK_BUNDLE_DIR;
      else process.env.PLAYBOOK_BUNDLE_DIR = previous;
    }
  });
});
