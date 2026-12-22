import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { dump as dumpYaml } from "js-yaml";
import {
  PlaybookProjectionInvalidError,
  projectPlaybookPublicSnapshot,
  projectPlaybookSourceSnapshot,
} from "./projection";
import { catalogSchema, searchSchema } from "./schema";
import {
  PLAYBOOK_SOURCE_PREFIXES,
  type PlaybookSourceFile,
  type PlaybookSourcePolicy,
  type PlaybookSourceProject,
  type PlaybookSourceSnapshot,
  type PlaybookSourceTopic,
} from "./source-snapshot";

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

function sourceTopic(input: {
  slug: string;
  frontmatter: Record<string, unknown>;
  body: string;
  resources?: { relativePath: string; content: string }[];
}): PlaybookSourceTopic {
  const dir = `${PLAYBOOK_SOURCE_PREFIXES.topics}${input.slug}`;
  const doc = document(`${dir}/TOPIC.md`, { slug: input.slug, ...input.frontmatter }, input.body);
  const files = [file(doc.path, doc.text)];
  const resources = (input.resources ?? []).map((resource) => {
    const path = `${dir}/${resource.relativePath}`;
    return { path, relativePath: resource.relativePath, file: file(path, resource.content) };
  });
  for (const resource of resources) files.push(resource.file);
  return {
    kind: "topic",
    slug: input.slug,
    path: doc.path,
    frontmatter: doc.frontmatter,
    body: doc.body,
    sourceHash: createHash("sha256").update(doc.text).digest("hex"),
    files,
    resources,
    generatedArtifacts: [],
    visibility:
      doc.frontmatter.catalog_visibility === "public" ||
      doc.frontmatter.catalog_visibility === "private"
        ? doc.frontmatter.catalog_visibility
        : null,
  };
}

function sourceProject(input: {
  slug: string;
  frontmatter: Record<string, unknown>;
  body: string;
  record: Record<string, unknown>;
}): PlaybookSourceProject {
  const doc = document(
    `${PLAYBOOK_SOURCE_PREFIXES.projects}${input.slug}.md`,
    { slug: input.slug, ...input.frontmatter },
    input.body
  );
  const recordPath = `${PLAYBOOK_SOURCE_PREFIXES.projectRecords}${input.slug}.json`;
  const recordFile = file(recordPath, JSON.stringify(input.record, null, 2));
  const visibility =
    input.record.catalog_visibility === "public" || input.record.catalog_visibility === "private"
      ? input.record.catalog_visibility
      : null;
  const sourceVisibility =
    input.record.source_visibility === "public" || input.record.source_visibility === "private"
      ? input.record.source_visibility
      : null;
  return {
    kind: "project",
    slug: input.slug,
    path: doc.path,
    frontmatter: doc.frontmatter,
    body: doc.body,
    sourceHash: createHash("sha256").update(doc.text).digest("hex"),
    files: [file(doc.path, doc.text), recordFile],
    resources: [],
    generatedArtifacts: [],
    visibility,
    record: recordFile,
    recordMetadata: input.record,
    sourceVisibility,
  };
}

function sourcePolicy(input: {
  slug: string;
  frontmatter: Record<string, unknown>;
  body: string;
  resources?: { relativePath: string; content: string }[];
}): PlaybookSourcePolicy {
  const dir = `${PLAYBOOK_SOURCE_PREFIXES.policies}${input.slug}`;
  const doc = document(`${dir}/SKILL.md`, { slug: input.slug, ...input.frontmatter }, input.body);
  const files = [file(doc.path, doc.text)];
  const resources = (input.resources ?? []).map((resource) => {
    const path = `${dir}/${resource.relativePath}`;
    return { path, relativePath: resource.relativePath, file: file(path, resource.content) };
  });
  for (const resource of resources) files.push(resource.file);
  return {
    kind: "policy",
    slug: input.slug,
    path: doc.path,
    frontmatter: doc.frontmatter,
    body: doc.body,
    sourceHash: createHash("sha256").update(doc.text).digest("hex"),
    files,
    resources,
    generatedArtifacts: [],
    visibility:
      doc.frontmatter.visibility === "public" || doc.frontmatter.visibility === "private"
        ? doc.frontmatter.visibility
        : null,
  };
}

function snapshot(input: {
  topics?: PlaybookSourceTopic[];
  projects?: PlaybookSourceProject[];
  policies?: PlaybookSourcePolicy[];
}): PlaybookSourceSnapshot {
  const topics = input.topics ?? [];
  const projects = input.projects ?? [];
  const policies = input.policies ?? [];
  return {
    sourceRevision: {
      provider: "github",
      repository: "IvanLi-CN/style-playbook-skills",
      ref: "main",
      commit: "a".repeat(40),
    },
    tree: "1".repeat(40),
    contentHash: "b".repeat(64),
    files: [...topics, ...projects, ...policies]
      .flatMap((object) => object.files)
      .sort((left, right) => (left.path < right.path ? -1 : 1)),
    artifacts: [],
    topics,
    projects,
    policies,
  };
}

function publicTopic(frontmatter: Record<string, unknown> = {}) {
  return sourceTopic({
    slug: "topic-one",
    frontmatter: {
      token: "Topic One",
      catalog_categories: ["工程", "工程"],
      catalog_visibility: "public",
      related_projects: ["alpha", "beta-private"],
      ...frontmatter,
    },
    body: "# Topic: Topic One\n\nTopic preamble.\n\n## Definition\n\nTopic definition.\n\n## Habits / defaults\n\nHabit body.\n",
  });
}

function privateTopic(related: string[] = ["beta-private"]) {
  return sourceTopic({
    slug: "hidden-topic",
    frontmatter: {
      catalog_visibility: "private",
      catalog_categories: ["内部"],
      related_projects: related,
    },
    body: "# Topic: Hidden Topic\n\n## Definition\n\nHidden definition.\n",
  });
}

function alphaProject(record: Record<string, unknown> = {}) {
  return sourceProject({
    slug: "alpha",
    frontmatter: { project: "Alpha", catalog_visibility: "public" },
    body: "# Alpha\n\nAlpha preamble.\n\n## Purpose\n\nAlpha purpose.\n\n## Taxonomy\n\n- Tags: Hidden Topic\n- Tag rationale: chosen for the delivery topic.\n\n## Architecture\n\nAlpha architecture.\n",
    record: {
      slug: "alpha",
      project: "Alpha",
      source: "https://github.com/example/alpha",
      catalog_visibility: "public",
      source_visibility: "public",
      description: "Alpha record description",
      stack: { framework: "Astro" },
      insights: { tags: ["Topic One"] },
      ...record,
    },
  });
}

function privateProject(sourceVisibility: "public" | "private" = "private") {
  return sourceProject({
    slug: "beta-private",
    frontmatter: { project: "Beta Private", catalog_visibility: "private" },
    body: "# Beta Private\n\n## Purpose\n\nBeta purpose.\n\n## Taxonomy\n\n- Tag rationale: private project.\n",
    record: {
      slug: "beta-private",
      project: "Beta Private",
      source: "https://github.com/example/private-repo",
      catalog_visibility: "private",
      source_visibility: sourceVisibility,
      description: "Beta description",
      stack: { runtime: "Bun" },
      insights: { tags: ["Hidden Topic"] },
    },
  });
}

function publicPolicy() {
  return sourcePolicy({
    slug: "public-policy",
    frontmatter: {
      name: "Public Policy",
      description: "Public instruction",
      schema_version: 1,
      kind: "policy-skill",
      slug: "public-policy",
      primary_topic: "topic-one",
      policy_dependencies: [],
      visibility: "public",
      public_url_hosts: ["example.com"],
    },
    body: "# Public policy\n\nFollow the public instruction.",
    resources: [{ relativePath: "assets/scripts/check.sh", content: "#!/bin/sh\necho check\n" }],
  });
}

function privatePolicy() {
  return sourcePolicy({
    slug: "private-policy",
    frontmatter: {
      name: "Private Policy",
      description: "Private instruction",
      schema_version: 1,
      kind: "policy-skill",
      slug: "private-policy",
      primary_topic: "topic-one",
      policy_dependencies: [],
      visibility: "private",
      public_url_hosts: [],
    },
    body: "# Private policy\n\nInternal instructions.\n",
    resources: [{ relativePath: "assets/note.md", content: "# Note\n" }],
  });
}

describe("playbook projection", () => {
  test("projects public objects, policies, search and private visibility", () => {
    const result = projectPlaybookSourceSnapshot(
      snapshot({
        topics: [publicTopic(), privateTopic()],
        projects: [alphaProject(), privateProject()],
        policies: [privatePolicy(), publicPolicy()],
      }),
      { generatedAt: "2026-11-29T00:00:00.000Z" }
    );
    const { public: projected } = result;

    expect(projected.catalog.snapshot.projects.map((project) => project.slug)).toEqual(["alpha"]);
    expect(projected.catalog.snapshot.topics.map((topic) => topic.slug)).toEqual(["topic-one"]);
    expect(projected.catalog.topic_details[0]?.item).toEqual({
      slug: "topic-one",
      token: "Topic One",
      description: "Topic definition.",
      categories: ["工程"],
      project_count: 1,
      related_projects: [{ slug: "alpha", name: "Alpha" }],
      catalog_visibility: "public",
    });
    expect(
      projected.catalog.topic_details[0]?.policy_skills.map((policy) => policy.summary.slug)
    ).toEqual(["public-policy"]);
    expect(projected.catalog.project_details[0]?.item).toMatchObject({
      slug: "alpha",
      source_visibility: "public",
      tags: ["Topic One"],
      catalog_visibility: "public",
    });
    expect(
      projected.search.documents.find((document) => document.id === "project:alpha")?.keywords
    ).not.toContain("Hidden Topic");
    expect(catalogSchema.safeParse(projected.catalog).success).toBe(true);
    expect(searchSchema.safeParse(projected.search).success).toBe(true);

    const policyDocument = projected.search.documents.find(
      (document) => document.id === "policy:public-policy"
    );
    expect(policyDocument).toMatchObject({
      kind: "page",
      body: "# Public policy\n\nFollow the public instruction.\n",
      route: "/playbook/policies/public-policy/",
      keywords: ["public-policy", "topic-one"],
    });
    const resourceDocument = projected.search.documents.find(
      (document) =>
        document.id ===
        "resource:public-policy:skills/policies/public-policy/assets/scripts/check.sh"
    );
    expect(resourceDocument).toMatchObject({
      kind: "section",
      route: "/playbook/policies/public-policy/#resources",
      section_id: "resources",
      body: "#!/bin/sh\necho check\n",
    });
    expect(projected.search.documents.some((document) => document.id.includes("private"))).toBe(
      false
    );

    const admin = result.admin;
    expect(admin.catalog.snapshot.projects.map((project) => project.slug)).toEqual([
      "alpha",
      "beta-private",
    ]);
    expect(admin.catalog.snapshot.topics.map((topic) => topic.slug)).toEqual([
      "hidden-topic",
      "topic-one",
    ]);
    expect(
      admin.catalog.topic_details
        .find((topic) => topic.item.slug === "topic-one")
        ?.policy_skills.map((policy) => [policy.summary.slug, policy.visibility])
    ).toEqual([
      ["private-policy", "private"],
      ["public-policy", "public"],
    ]);
    expect(admin.catalog.private_source_metadata).toEqual([
      {
        project_slug: "beta-private",
        source: "https://github.com/example/private-repo",
        source_visibility: "private",
      },
    ]);
    expect(
      admin.search.documents.find((document) => document.id === "policy:private-policy")
    ).toMatchObject({ visibility: "private" });
    expect(
      admin.search.documents.find((document) => document.id === "topic:topic-one")
    ).toMatchObject({ visibility: "public" });
    expect(projected.catalog.snapshot.topics.some((topic) => topic.slug === "hidden-topic")).toBe(
      false
    );
  });

  test("uses project records as fallback for name, tags, description and stack", () => {
    const record = alphaProject({
      description: "Record fallback description",
      stack: {
        framework: "Bun",
        repo_path: "/srv/alpha",
        api_key: "secret",
        nested: { password: "hidden", runtime: "bun" },
      },
      insights: { tags: ["Topic One"] },
    });
    record.files[0] = file(
      record.path,
      "---\nslug: alpha\nproject: Alpha\n---\n\n# Alpha\n\n## Architecture\n\nBody.\n"
    );
    const projected = projectPlaybookPublicSnapshot(
      snapshot({ topics: [publicTopic({ related_projects: ["alpha"] })], projects: [record] }),
      { generatedAt: "2026-11-29T00:00:00.000Z" }
    );
    const detail = projected.catalog.project_details[0];
    expect(detail?.item).toMatchObject({
      name: "Alpha",
      description: "Record fallback description",
      tags: ["Topic One"],
    });
    expect(detail?.stack).toEqual({ framework: "Bun", nested: { runtime: "bun" } });
  });

  test("keeps hierarchical project tags on public project records", () => {
    const record = alphaProject({
      insights: { tags: ["Develop/Rust/Embedded", "Topic One"] },
    });
    const projected = projectPlaybookPublicSnapshot(
      snapshot({ topics: [publicTopic({ related_projects: ["alpha"] })], projects: [record] }),
      { generatedAt: "2026-11-29T00:00:00.000Z" }
    );
    expect(projected.catalog.snapshot.projects[0]?.tags).toEqual([
      "Develop/Rust/Embedded",
      "Topic One",
    ]);
    expect(projected.catalog.project_details[0]?.item.tags).toEqual([
      "Develop/Rust/Embedded",
      "Topic One",
    ]);
  });

  test("trims, filters, and deduplicates project record tags", () => {
    const record = alphaProject({
      insights: { tags: [" Topic One ", "", "   ", "Topic One", "Develop/React"] },
    });
    const projected = projectPlaybookPublicSnapshot(
      snapshot({ topics: [publicTopic({ related_projects: ["alpha"] })], projects: [record] }),
      { generatedAt: "2026-11-29T00:00:00.000Z" }
    );
    expect(projected.catalog.snapshot.projects[0]?.tags).toEqual(["Topic One", "Develop/React"]);
    expect(projected.catalog.project_details[0]?.item.tags).toEqual(["Topic One", "Develop/React"]);
    expect(
      projected.search.documents.find((document) => document.id === "project:alpha")?.keywords
    ).toEqual(["Topic One", "Develop/React"]);
  });

  test("keeps headings inside fenced code blocks out of sections", () => {
    const topic = sourceTopic({
      slug: "fenced",
      frontmatter: { catalog_visibility: "public", related_projects: [] },
      body: "# Topic: Fenced\n\nPreamble.\n\n## Definition\n\nBefore.\n\n```markdown\n## Not a section\n```\n\n## Habits / defaults\n\nAfter.\n",
    });
    const projected = projectPlaybookPublicSnapshot(snapshot({ topics: [topic] }), {
      generatedAt: "2026-11-29T00:00:00.000Z",
    });
    expect(projected.catalog.topic_details[0]?.sections.map((section) => section.id)).toEqual([
      "definition",
      "habits-defaults",
    ]);
    expect(projected.search.documents.map((document) => document.id)).not.toContain(
      "section:topic:fenced:not-a-section"
    );
  });

  test("uses the plain H1 title and preserves multiline preamble", () => {
    const topic = sourceTopic({
      slug: "markdown-title",
      frontmatter: { catalog_visibility: "public", related_projects: [] },
      body: "# **Reliable** [Delivery](https://example.com)\n\nFirst line.\nSecond line.\n\n## Definition\n\nDefinition.",
    });
    const projected = projectPlaybookPublicSnapshot(snapshot({ topics: [topic] }), {
      generatedAt: "2026-11-29T00:00:00.000Z",
    });
    expect(projected.catalog.topic_details[0]?.item.token).toBe("Reliable Delivery");
    expect(projected.catalog.topic_details[0]?.preamble).toContain("First line.\nSecond line.");
  });

  test("falls back to Topic and project records when resolved visibility is absent", () => {
    const topic = publicTopic({ related_projects: ["alpha"] });
    topic.visibility = null;
    const project = alphaProject();
    project.visibility = null;
    project.sourceVisibility = null;
    const projected = projectPlaybookPublicSnapshot(
      snapshot({ topics: [topic], projects: [project] }),
      { generatedAt: "2026-11-29T00:00:00.000Z" }
    );
    expect(projected.catalog.snapshot.projects).toHaveLength(1);
    expect(projected.catalog.snapshot.topics).toHaveLength(1);
    expect(projected.catalog.snapshot.projects[0]?.source_visibility).toBe("public");
  });

  test("fails closed on duplicate section anchors", () => {
    const topic = sourceTopic({
      slug: "duplicate",
      frontmatter: { catalog_visibility: "public", related_projects: [] },
      body: "# Topic: Duplicate\n\n## Same\n\nOne.\n\n## Same\n\nTwo.\n",
    });
    expect(() =>
      projectPlaybookPublicSnapshot(snapshot({ topics: [topic] }), {
        generatedAt: "2026-11-29T00:00:00.000Z",
      })
    ).toThrow(PlaybookProjectionInvalidError);
  });

  test("fails closed on dangling Topic relations", () => {
    const topic = publicTopic({ related_projects: ["alpha", "missing-project"] });
    expect(() =>
      projectPlaybookPublicSnapshot(snapshot({ topics: [topic], projects: [alphaProject()] }), {
        generatedAt: "2026-11-29T00:00:00.000Z",
      })
    ).toThrow(/unknown project missing-project/u);
  });

  test("fails closed when a private source URL leaks into public prose", () => {
    const project = sourceProject({
      slug: "source-private",
      frontmatter: { project: "Source Private", catalog_visibility: "public" },
      body: "# Source Private\n\n## Purpose\n\nSee https://github.com/example/private-repo for context.\n",
      record: {
        slug: "source-private",
        project: "Source Private",
        source: "https://github.com/example/private-repo",
        catalog_visibility: "public",
        source_visibility: "private",
        stack: {},
      },
    });
    expect(() =>
      projectPlaybookPublicSnapshot(snapshot({ projects: [project] }), {
        generatedAt: "2026-11-29T00:00:00.000Z",
      })
    ).toThrow(/private source URL/u);
  });

  test("marks a public project with a private source using the literal marker", () => {
    const project = sourceProject({
      slug: "source-private",
      frontmatter: { project: "Source Private", catalog_visibility: "public" },
      body: "# Source Private\n\n## Purpose\n\nPublic body.\n",
      record: {
        slug: "source-private",
        project: "Source Private",
        source: "https://example.com/private/source-private",
        catalog_visibility: "public",
        source_visibility: "private",
        stack: {},
      },
    });
    const projected = projectPlaybookPublicSnapshot(snapshot({ projects: [project] }), {
      generatedAt: "2026-11-29T00:00:00.000Z",
    });
    expect(projected.catalog.snapshot.projects[0]).toMatchObject({
      source: "private",
      source_visibility: "private",
    });
    expect(JSON.stringify(projected.catalog)).not.toContain("example.com/private");
  });

  test("fails closed on malformed policy resources", () => {
    const policy = publicPolicy();
    const resource = policy.resources[0];
    if (!resource) throw new Error("fixture resource is missing");
    resource.file = file(resource.path, "bad\u0001text");
    expect(() =>
      projectPlaybookPublicSnapshot(snapshot({ topics: [publicTopic()], policies: [policy] }), {
        generatedAt: "2026-11-29T00:00:00.000Z",
      })
    ).toThrow(/control bytes/u);
  });

  test("disambiguates duplicate project display names", () => {
    const make = (slug: string) =>
      sourceProject({
        slug,
        frontmatter: { project: "Same Name", catalog_visibility: "public" },
        body: "# Same Name\n\n## Purpose\n\nProject body.\n",
        record: {
          slug,
          project: "Same Name",
          source: `https://example.com/${slug}`,
          catalog_visibility: "public",
          source_visibility: "public",
          stack: {},
        },
      });
    const projected = projectPlaybookPublicSnapshot(
      snapshot({ projects: [make("one"), make("two")] }),
      { generatedAt: "2026-11-29T00:00:00.000Z" }
    );
    expect(projected.catalog.snapshot.projects.map((project) => project.name)).toEqual([
      "Same Name (one)",
      "Same Name (two)",
    ]);
    expect(projected.catalog.project_details.map((detail) => detail.title)).toEqual([
      "Same Name (one)",
      "Same Name (two)",
    ]);
  });
});
