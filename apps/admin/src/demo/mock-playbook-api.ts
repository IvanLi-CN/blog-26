import { dump as dumpYaml } from "js-yaml";
import type {
  PlaybookObjectDetail,
  PlaybookObjectKind,
  PlaybookObjectSummary,
  PlaybookPreviewView,
  PlaybookPublishResult,
  PlaybookResourceView,
  PlaybookStatusResult,
} from "@/lib/admin-api-client";
import { parseFrontmatterDocument } from "@/lib/frontmatter-document";

type PlaybookDraftView = NonNullable<PlaybookObjectSummary["draft"]>;

type DemoPlaybookObject = {
  key: string;
  kind: PlaybookObjectKind;
  slug: string;
  path: string;
  visibility: "public" | "private" | "unknown";
  baseHash: string;
  baseCommit: string;
  sourceText: string;
  draftText: string | null;
  record: Record<string, unknown> | null;
  resources: PlaybookResourceView[];
  draft: PlaybookDraftView | null;
};

const now = Date.UTC(2026, 0, 2, 9, 30, 0);

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sourcePath(kind: PlaybookObjectKind, slug: string) {
  if (kind === "topic") return `skills/style-playbook/references/topics/${slug}/TOPIC.md`;
  if (kind === "project") return `skills/style-playbook/references/projects/${slug}.md`;
  return `skills/policies/${slug}/SKILL.md`;
}

function formatDocument(frontmatter: Record<string, unknown>, body: string) {
  const yaml = dumpYaml(frontmatter, { lineWidth: -1, noRefs: true }).trimEnd();
  return `---\n${yaml}\n---\n${body.startsWith("\n") ? "" : "\n"}${body}`;
}

function resource(
  kind: PlaybookObjectKind,
  slug: string,
  relativePath: string,
  text: string
): PlaybookResourceView {
  const path =
    kind === "policy"
      ? `skills/policies/${slug}/${relativePath}`
      : `skills/style-playbook/references/${kind === "topic" ? "topics" : "projects"}/${slug}/${relativePath}`;
  return {
    path,
    relativePath,
    mime: "text/markdown",
    kind: "text",
    size: text.length,
    sha256: `demo-${relativePath.replace(/[^a-z0-9]/gi, "-")}`,
    text,
    base64: null,
  };
}

function makeObject(input: {
  kind: PlaybookObjectKind;
  slug: string;
  visibility: "public" | "private";
  frontmatter: Record<string, unknown>;
  body: string;
  draftBody?: string;
  record?: Record<string, unknown> | null;
  resources?: PlaybookResourceView[];
  draft?: boolean;
}): DemoPlaybookObject {
  const key = `${input.kind}:${input.slug}`;
  const sourceText = formatDocument({ slug: input.slug, ...input.frontmatter }, input.body);
  const object: DemoPlaybookObject = {
    key,
    kind: input.kind,
    slug: input.slug,
    path: sourcePath(input.kind, input.slug),
    visibility: input.visibility,
    baseHash: `demo-base-${input.slug}`,
    baseCommit: "demo-commit-0001",
    sourceText,
    draftText:
      input.draftBody === undefined
        ? null
        : formatDocument({ slug: input.slug, ...input.frontmatter }, input.draftBody),
    record: input.record ?? null,
    resources: input.resources ?? [],
    draft: null,
  };
  if (object.draftText !== null || input.draft) {
    object.draft = draftView(object, "update");
  }
  return object;
}

function draftView(
  object: DemoPlaybookObject,
  operation: PlaybookDraftView["operation"]
): PlaybookDraftView {
  return {
    key: object.key,
    kind: object.kind,
    slug: object.slug,
    effectiveSlug: object.slug,
    operation,
    targetSlug: null,
    baseHash: object.baseHash,
    baseCommit: object.baseCommit,
    status: "draft",
    commit: null,
    pushedHash: null,
    error: null,
    actor: "demo-admin",
    source: "admin",
    updatedAt: now,
  };
}

const demoObjects: DemoPlaybookObject[] = [
  makeObject({
    kind: "topic",
    slug: "delivery",
    visibility: "public",
    frontmatter: {
      token: "可靠交付",
      catalog_visibility: "public",
      catalog_categories: ["delivery"],
      routing: [{ group: "general", match: ["delivery"] }],
    },
    body: "# Topic: 可靠交付\n\n## Definition\n\n稳定、可回滚的发布流程。\n",
    draftBody:
      "# Topic: 可靠交付\n\n## Definition\n\n稳定、可回滚的发布流程。\n\n## Demo draft\n\n这一段只存在于演示草稿。\n",
    resources: [
      resource(
        "topic",
        "delivery",
        "assets/checklist.md",
        "# 发布前检查\n\n- 冒烟测试\n- 回滚方案\n"
      ),
    ],
    draft: true,
  }),
  makeObject({
    kind: "project",
    slug: "alpha",
    visibility: "public",
    frontmatter: { description: "演示项目实践" },
    body: "# Alpha\n\n一个用于演示的项目实践快照。\n",
    record: {
      slug: "alpha",
      project: "Alpha",
      description: "演示项目实践",
      source: "https://example.com/alpha",
      catalog_visibility: "public",
      source_visibility: "public",
      stack: { runtime: "Bun", deploy: "Docker" },
      insights: { tags: ["bun", "docker"] },
    },
    resources: [],
  }),
  makeObject({
    kind: "policy",
    slug: "private-policy",
    visibility: "private",
    frontmatter: {
      name: "私有规则",
      description: "仅管理员可见的演示规则",
      visibility: "private",
      primary_topic: "delivery",
    },
    body: "# 私有规则\n\n这条规则不会进入公开投影。\n",
    draftBody: "# 私有规则\n\n这条规则不会进入公开投影。\n\n## 草稿补充\n\n仅管理员可见。\n",
    resources: [
      resource("policy", "private-policy", "assets/notes.md", "# 内部备注\n\n演示资源。\n"),
    ],
    draft: true,
  }),
];

const demoBatches = [
  {
    batch: {
      id: "demo-batch-0001",
      actor: "demo-admin",
      source: "admin",
      status: "published" as const,
      commit: "demo-commit-0002",
      errorCode: null,
      error: null,
      createdAt: now - 86_400_000,
      completedAt: now - 86_390_000,
      durationMs: 10_000,
    },
    items: [],
  },
];

const demoAudits = [
  {
    id: "demo-audit-0001",
    batchId: "demo-batch-0001",
    actor: "demo-admin",
    source: "admin",
    action: "publish",
    kind: "topic",
    slug: "delivery",
    result: "success",
    baseHash: "demo-base-delivery",
    commit: "demo-commit-0002",
    errorCode: null,
    error: null,
    startedAt: now - 86_400_000,
    finishedAt: now - 86_390_000,
    durationMs: 10_000,
  },
];

function toSummary(object: DemoPlaybookObject): PlaybookObjectSummary {
  return {
    key: object.key,
    kind: object.kind,
    slug: object.slug,
    path: object.path,
    visibility: object.visibility,
    baseHash: object.baseHash,
    baseCommit: object.baseCommit,
    draft: object.draft,
  };
}

function parseDocument(text: string) {
  return parseFrontmatterDocument(text);
}

function previewDocument(object: DemoPlaybookObject, text: string) {
  const parsed = parseDocument(text);
  const title = String(parsed.frontmatter.title ?? parsed.frontmatter.name ?? object.slug);
  const description =
    typeof parsed.frontmatter.description === "string" ? parsed.frontmatter.description : null;
  return {
    title,
    description,
    preamble: "",
    sections: parsed.body.trim()
      ? [{ id: "body", title: "正文", markdown: parsed.body.trim() }]
      : [],
    resources: object.resources.map((entry) => ({
      path: entry.relativePath,
      text: entry.text,
    })),
  };
}

function toDetail(object: DemoPlaybookObject): PlaybookObjectDetail {
  const documentText = object.draftText ?? object.sourceText;
  const source = parseDocument(object.sourceText);
  return {
    ...toSummary(object),
    source: {
      commit: object.baseCommit,
      frontmatter: source.frontmatter,
      body: source.body,
      record: object.record,
      files: [],
      resources: object.resources,
    },
    draftFiles: object.draftText
      ? [
          {
            path: object.path,
            size: object.draftText.length,
            sha256: "demo-draft",
            text: object.draftText,
            base64: null,
          },
        ]
      : null,
    documentText,
    sourceDocumentText: object.sourceText,
    draftDocumentText: object.draftText,
  };
}

function toPreview(object: DemoPlaybookObject): PlaybookPreviewView {
  return {
    ...toSummary(object),
    public:
      object.visibility === "public"
        ? previewDocument(object, object.draftText ?? object.sourceText)
        : null,
    full: previewDocument(object, object.draftText ?? object.sourceText),
    publicError: null,
    draft: object.draftText
      ? {
          title: String(
            parseDocument(object.draftText).frontmatter.title ??
              parseDocument(object.draftText).frontmatter.name ??
              object.slug
          ),
          markdown: object.draftText,
          visibility: object.visibility,
          updatedAt: now,
        }
      : null,
  };
}

function findObject(kind: string, slug: string) {
  return demoObjects.find((object) => object.kind === kind && object.slug === slug);
}

export function handleDemoPlaybookRequest(
  path: string,
  method: string,
  body: Record<string, unknown>
): Response | null {
  if (path === "/api/admin/playbook/objects" && method === "GET") {
    return json({ objects: demoObjects.map(toSummary) });
  }

  if (path === "/api/admin/playbook/objects" && method === "POST") {
    const kind = (body.kind ?? "topic") as PlaybookObjectKind;
    const slug = String(body.slug ?? "demo-object");
    const frontmatter =
      body.frontmatter && typeof body.frontmatter === "object"
        ? (body.frontmatter as Record<string, unknown>)
        : {};
    const record =
      body.record && typeof body.record === "object"
        ? (body.record as Record<string, unknown>)
        : null;
    const object = makeObject({
      kind,
      slug,
      visibility:
        record?.catalog_visibility === "private" || frontmatter.visibility === "private"
          ? "private"
          : "public",
      frontmatter,
      body: String(body.body ?? `# ${slug}\n`),
      record,
      draft: true,
    });
    object.draft = draftView(object, "create");
    demoObjects.unshift(object);
    return json(toSummary(object));
  }

  if (path === "/api/admin/playbook/status" && method === "GET") {
    const drafts = demoObjects
      .filter((object) => object.draft)
      .map((object) => object.draft as PlaybookDraftView);
    return json({
      drafts,
      batches: demoBatches,
      audits: demoAudits,
      sourceError: null,
    } satisfies PlaybookStatusResult);
  }

  if (path === "/api/admin/playbook/publish" && method === "POST") {
    const requested = Array.isArray(body.objects) ? body.objects : [];
    const results: PlaybookPublishResult["objects"] = [];
    for (const entry of requested) {
      const item = entry as { kind?: string; slug?: string };
      const object = item.kind && item.slug ? findObject(item.kind, item.slug) : undefined;
      if (!object) continue;
      if (object.draftText) {
        object.sourceText = object.draftText;
        object.draftText = null;
      }
      if (object.draft) {
        object.draft = { ...object.draft, status: "pushed", commit: "demo-commit-0003" };
      }
      results.push({
        key: object.key,
        kind: object.kind,
        slug: object.slug,
        operation: "update",
        status: "pushed",
        baseHash: object.baseHash,
        baseCommit: object.baseCommit,
        commit: "demo-commit-0003",
        hash: "demo-hash",
        error: null,
      });
    }
    const result: PlaybookPublishResult = {
      batchId: "demo-batch-0002",
      status: "published",
      commit: "demo-commit-0003",
      objects: results,
      error: null,
    };
    demoBatches.unshift({
      batch: {
        id: result.batchId,
        actor: "demo-admin",
        source: "admin",
        status: "published",
        commit: result.commit ?? "demo-commit-0003",
        errorCode: null,
        error: null,
        createdAt: now,
        completedAt: now + 5_000,
        durationMs: 5_000,
      },
      items: [],
    });
    return json(result);
  }

  const match =
    /^\/api\/admin\/playbook\/objects\/([^/]+)\/([^/]+)(\/move|\/preview|\/resources)?$/.exec(path);
  if (!match) return null;
  const kind = decodeURIComponent(match[1] ?? "");
  const slug = decodeURIComponent(match[2] ?? "");
  const section = match[3];
  const object = findObject(kind, slug);
  if (!object) {
    return json({ error: { code: "not_found", message: "演示对象不存在" } }, 404);
  }

  if (!section && method === "GET") {
    return json(toDetail(object));
  }

  if (!section && method === "PATCH") {
    const frontmatter =
      body.frontmatter && typeof body.frontmatter === "object"
        ? (body.frontmatter as Record<string, unknown>)
        : parseDocument(object.draftText ?? object.sourceText).frontmatter;
    if (body.record && typeof body.record === "object") {
      object.record = body.record as Record<string, unknown>;
    }
    if (body.body !== undefined || body.frontmatter !== undefined) {
      object.draftText = formatDocument(frontmatter, String(body.body ?? ""));
    }
    object.draft = object.draft ?? draftView(object, "update");
    object.draft = { ...object.draft, status: "draft", updatedAt: now };
    return json(toSummary(object));
  }

  if (!section && method === "DELETE") {
    const index = demoObjects.indexOf(object);
    if (index >= 0) demoObjects.splice(index, 1);
    return json(toSummary(object));
  }

  if (section === "/move" && method === "POST") {
    const toSlug = String(body.toSlug ?? object.slug);
    const index = demoObjects.indexOf(object);
    if (index >= 0) demoObjects.splice(index, 1);
    object.slug = toSlug;
    object.key = `${object.kind}:${toSlug}`;
    object.path = sourcePath(object.kind, toSlug);
    object.draft = draftView(object, "move");
    demoObjects.splice(index >= 0 ? index : 0, 0, object);
    return json(toSummary(object));
  }

  if (section === "/preview" && method === "GET") {
    return json(toPreview(object));
  }

  if (section === "/resources") {
    if (method === "GET") {
      return json({ key: object.key, resources: object.resources });
    }
    if (method === "PUT") {
      const relativePath = String(body.path ?? "assets/demo.md");
      const text =
        typeof body.text === "string"
          ? body.text
          : typeof body.base64 === "string"
            ? "[二进制演示资源]"
            : "";
      const next = resource(object.kind, object.slug, relativePath, text);
      object.resources = [
        ...object.resources.filter((entry) => entry.relativePath !== relativePath),
        next,
      ];
      return json(next);
    }
    if (method === "DELETE") {
      const relativePath = String(body.path ?? "");
      object.resources = object.resources.filter((entry) => entry.relativePath !== relativePath);
      return json({ key: object.key, path: relativePath });
    }
  }

  return null;
}
