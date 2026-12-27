import { createHash } from "node:crypto";
import {
  getPlaybookPolicies,
  normalizePlaybookSearch,
  playbookHref,
  playbookVersionHref,
} from "@/lib/playbook/navigation";
import type {
  PlaybookAdminProjectionCatalog,
  PlaybookAdminSearchPayload,
  PlaybookAdminVisibility,
} from "@/lib/playbook/projection";
import { createPlaybookSearchPages } from "@/lib/playbook/search";
import type {
  PlaybookEdition,
  PlaybookGitHubSnapshot,
  PlaybookPolicySkillDetail,
  PlaybookPublicCatalog,
  PlaybookSearchDocument,
} from "@/lib/playbook/types";
import {
  positiveSearchTerms,
  type SearchHighlightTerm,
  searchHighlightSpans,
} from "@/lib/search/highlights";
import {
  parseSearchQuery,
  type SearchColumn,
  type SearchQueryAst,
  type SearchQueryPlan,
} from "@/lib/search/query";
import type { PlaybookStoredSnapshot, PlaybookStoredVersion } from "./playbook-snapshot-store";

export type PlaybookSearchType = "topic" | "experience" | "policy";
export type PlaybookSearchLocation = {
  kind: "section" | "resource";
  id: string;
  title: string;
  href: string;
  snippet: string;
  order: number;
  score?: number;
  resourcePath?: string;
};

export type PlaybookSearchCandidate = {
  id: string;
  source: "playbook";
  type: PlaybookSearchType;
  slug: string;
  title: string;
  excerpt: string | null;
  body: string;
  tags: string[];
  route: string;
  href: string;
  version: string;
  visibility: PlaybookAdminVisibility;
  score: number;
  locations: PlaybookSearchLocation[];
  edition: {
    edition: string;
    sourceReleaseId: string;
    sourceTag: string;
  };
  contentHash: string;
};

export type PlaybookSearchSnapshot = PlaybookGitHubSnapshot | PlaybookStoredSnapshot;
/** Administrator edition bound to the same stored snapshot identity. */
export type PlaybookAdministratorSearchEdition = Omit<
  PlaybookStoredSnapshot,
  "catalog" | "search"
> & {
  catalog: PlaybookAdminProjectionCatalog;
  search: PlaybookAdminSearchPayload;
};
export type PlaybookSearchEdition =
  | PlaybookEdition
  | PlaybookSearchSnapshot
  | PlaybookAdministratorSearchEdition;

export type PlaybookSearchChunk = {
  id: string;
  parentId: string;
  type: PlaybookSearchType;
  slug: string;
  title: string;
  excerpt: string | null;
  body: string;
  route: string;
  location?: PlaybookSearchLocation;
  chunkIndex: number;
  contentHash: string;
};

type PlaybookChunk = {
  document: PlaybookSearchDocument;
  type: PlaybookSearchType;
  slug: string;
  visibility: PlaybookAdminVisibility;
  canonicalRoute: string;
  title: string;
  excerpt: string | null;
  body: string;
  tags: string[];
  location?: PlaybookSearchLocation;
};

const FIELD_WEIGHT: Record<SearchColumn, number> = {
  title: 8,
  excerpt: 4,
  body: 1,
  slug: 1,
  tags: 4,
};

export function isPlaybookStoredSnapshot(
  edition: PlaybookSearchEdition
): edition is PlaybookSearchSnapshot | PlaybookAdministratorSearchEdition {
  return "contentHash" in edition && "sourceRevision" in edition;
}

export function playbookEditionIdentity(edition: PlaybookSearchEdition) {
  return isPlaybookStoredSnapshot(edition)
    ? {
        edition: edition.contentHash,
        sourceReleaseId: edition.sourceRevision.commit,
        sourceTag: edition.sourceRevision.ref,
      }
    : {
        edition: edition.edition.editionDigest,
        sourceReleaseId: edition.edition.source.releaseId,
        sourceTag: edition.edition.source.tag,
      };
}

export function playbookContentIdentity(edition: PlaybookSearchEdition) {
  return isPlaybookStoredSnapshot(edition) ? edition.contentHash : edition.edition.editionDigest;
}

/**
 * Bind the stored administrator projection to its snapshot identity so the
 * shared search path can consume private objects without a second reader.
 */
export function administratorSearchEdition(
  version: PlaybookStoredVersion
): PlaybookAdministratorSearchEdition | null {
  if (!version.admin) return null;
  return { ...version, catalog: version.admin.catalog, search: version.admin.search };
}

function editionVersion(edition: PlaybookSearchEdition) {
  return isPlaybookStoredSnapshot(edition)
    ? playbookContentIdentity(edition)
    : `${playbookContentIdentity(edition)}:${edition.edition.source.releaseId}:${edition.edition.source.tag}`;
}

/** Private objects are not routable publicly; link them to the admin workspace. */
function objectHref(
  edition: PlaybookSearchEdition,
  chunk: Pick<PlaybookChunk, "type" | "slug" | "visibility" | "canonicalRoute">,
  sectionId?: string | null
) {
  if (chunk.visibility === "private") {
    const kind = chunk.type === "experience" ? "project" : chunk.type;
    return `/admin/playbook?key=${kind}:${chunk.slug}`;
  }
  return publicHref(edition, chunk.canonicalRoute, sectionId);
}

function publicHref(edition: PlaybookSearchEdition, route: string, sectionId?: string | null) {
  return isPlaybookStoredSnapshot(edition)
    ? playbookHref(route, sectionId)
    : playbookVersionHref(edition.edition, route, sectionId);
}

function parentIdentity(_edition: PlaybookSearchEdition, type: PlaybookSearchType, slug: string) {
  return `playbook:${type}:${slug}`;
}

function parseRoute(route: string) {
  const canonical = playbookHref(route).replace(/\/$/u, "");
  const [, , type, slug] = canonical.split("/");
  if (!slug || !["topics", "projects", "policies"].includes(type)) return undefined;
  return {
    canonicalRoute: `${canonical}/`,
    type:
      type === "topics"
        ? ("topic" as const)
        : type === "projects"
          ? ("experience" as const)
          : ("policy" as const),
    slug,
  };
}

function snippet(body: string, _query: string, terms: SearchHighlightTerm[]) {
  const points = Array.from(body);
  if (!points.length) return "";
  const spans = searchHighlightSpans(body, terms);
  const startPoint = spans.length
    ? Math.max(0, Array.from(body.slice(0, spans[0].start)).length - 50)
    : 0;
  const slice = points.slice(startPoint, startPoint + 180).join("");
  return `${startPoint ? "…" : ""}${slice}`;
}

function fieldValue(chunk: PlaybookChunk, field: SearchColumn) {
  switch (field) {
    case "slug":
      return chunk.slug;
    case "title":
      return chunk.title;
    case "excerpt":
      return chunk.excerpt ?? "";
    case "body":
      return chunk.body;
    case "tags":
      return chunk.tags.join(" ");
  }
}

function contains(chunk: PlaybookChunk, value: string, field?: SearchColumn, prefix = false) {
  const fields = field ? [field] : (Object.keys(FIELD_WEIGHT) as SearchColumn[]);
  return fields.some(
    (name) => searchHighlightSpans(fieldValue(chunk, name), [{ value, prefix }]).length
  );
}

function evaluateAst(chunk: PlaybookChunk, ast: SearchQueryAst): boolean {
  switch (ast.kind) {
    case "term":
      return contains(chunk, ast.value);
    case "phrase":
      return contains(chunk, ast.value);
    case "prefix":
      return contains(chunk, ast.value, undefined, true);
    case "column":
      return evaluateColumn(chunk, ast.column, ast.child);
    case "near":
      return ast.atoms.every((atom) => evaluateAst(chunk, atom));
    case "and":
      return ast.children.every((child) => evaluateAst(chunk, child));
    case "or":
      return ast.children.some((child) => evaluateAst(chunk, child));
    case "not":
      return evaluateAst(chunk, ast.include) && !evaluateAst(chunk, ast.exclude);
  }
}

function evaluateColumn(chunk: PlaybookChunk, column: SearchColumn, ast: SearchQueryAst): boolean {
  switch (ast.kind) {
    case "term":
      return contains(chunk, ast.value, column);
    case "phrase":
      return contains(chunk, ast.value, column);
    case "prefix":
      return contains(chunk, ast.value, column, true);
    case "column":
      return evaluateColumn(chunk, ast.column, ast.child);
    case "near":
      return ast.atoms.every((atom) => evaluateColumn(chunk, column, atom));
    case "and":
      return ast.children.every((child) => evaluateColumn(chunk, column, child));
    case "or":
      return ast.children.some((child) => evaluateColumn(chunk, column, child));
    case "not":
      return (
        evaluateColumn(chunk, column, ast.include) && !evaluateColumn(chunk, column, ast.exclude)
      );
  }
}

function scoreAst(chunk: PlaybookChunk, ast: SearchQueryAst): number {
  switch (ast.kind) {
    case "term":
    case "phrase":
    case "prefix": {
      const value = ast.kind === "prefix" ? ast.value : ast.value;
      return (Object.keys(FIELD_WEIGHT) as SearchColumn[]).reduce(
        (score, field) =>
          score + (contains(chunk, value, field, ast.kind === "prefix") ? FIELD_WEIGHT[field] : 0),
        0
      );
    }
    case "column":
      return evaluateColumn(chunk, ast.column, ast.child)
        ? FIELD_WEIGHT[ast.column] * scoreAstInField(chunk, ast.child, ast.column)
        : 0;
    case "near":
      return ast.atoms.reduce((score, child) => score + scoreAst(chunk, child), 0);
    case "and":
    case "or":
      return ast.children.reduce((score, child) => score + scoreAst(chunk, child), 0);
    case "not":
      return scoreAst(chunk, ast.include);
  }
}

function scoreAstInField(chunk: PlaybookChunk, ast: SearchQueryAst, field: SearchColumn): number {
  switch (ast.kind) {
    case "term":
    case "phrase":
    case "prefix":
      return contains(chunk, ast.value, field, ast.kind === "prefix") ? 1 : 0;
    case "column":
      return scoreAstInField(chunk, ast.child, ast.column);
    case "near":
      return ast.atoms.reduce((score, child) => score + scoreAstInField(chunk, child, field), 0);
    case "and":
    case "or":
      return ast.children.reduce((score, child) => score + scoreAstInField(chunk, child, field), 0);
    case "not":
      return scoreAstInField(chunk, ast.include, field);
  }
}

function resourceChunk(
  edition: PlaybookSearchEdition,
  policy: PlaybookPolicySkillDetail,
  path: string,
  kind: string,
  content: string,
  visibility: PlaybookAdminVisibility
): PlaybookChunk {
  const route = `/policies/${policy.summary.slug}/`;
  const fileIndex =
    path === "SKILL.md" ? 0 : policy.resources.findIndex((item) => item.path === path) + 1;
  const resourceAnchor = `policy-${policy.summary.slug}-resources-file-${Math.max(0, fileIndex)}`;
  return {
    document: {
      id: `resource:${policy.summary.slug}:${path}`,
      kind: "section",
      title: path,
      subtitle: kind,
      body: content,
      route,
      section_id: "resources",
      keywords: [path, kind, policy.summary.slug],
      command_id: null,
    },
    type: "policy",
    slug: policy.summary.slug,
    visibility,
    canonicalRoute: route,
    title: policy.summary.name,
    excerpt: policy.summary.description,
    body: content,
    tags: [path, kind, policy.summary.slug],
    location: {
      kind: "resource",
      id: `resource:${path}`,
      title: path,
      href:
        visibility === "private"
          ? `/admin/playbook?key=policy:${policy.summary.slug}`
          : `${publicHref(edition, route)}#${resourceAnchor}`,
      snippet: snippet(content, path, [{ value: path }]),
      order: 1,
      resourcePath: path,
    },
  };
}

function editionVisibility(
  edition: PlaybookSearchEdition,
  type: PlaybookSearchType,
  slug: string
): PlaybookAdminVisibility {
  if (!isPlaybookStoredSnapshot(edition)) return "public";
  const catalog = edition.catalog as unknown as PlaybookAdminProjectionCatalog;
  if (type === "topic")
    return (
      catalog.snapshot.topics.find((item) => item.slug === slug)?.catalog_visibility ?? "private"
    );
  if (type === "experience")
    return (
      catalog.snapshot.projects.find((item) => item.slug === slug)?.catalog_visibility ?? "private"
    );
  for (const topic of catalog.topic_details)
    for (const policy of topic.policy_skills)
      if (policy.summary.slug === slug)
        return "visibility" in policy ? (policy.visibility ?? "private") : "public";
  return "private";
}

function chunksForEdition(edition: PlaybookSearchEdition) {
  // Public and administrator catalogs share the fields search reads; the
  // administrator catalog only widens object visibility.
  const catalog = edition.catalog as unknown as PlaybookPublicCatalog;
  const pages = createPlaybookSearchPages(catalog);
  const pageMap = new Map(pages.map((page) => [page.href, page]));
  const normalized = normalizePlaybookSearch(catalog, edition.search);
  // The adopted catalog is authoritative; an incomplete search payload must not
  // silently remove a public parent from coverage or its expected target list.
  const represented = new Set(
    normalized.documents.map((document) => parseRoute(document.route)?.canonicalRoute)
  );
  for (const detail of [...edition.catalog.topic_details, ...edition.catalog.project_details]) {
    const type = "policy_skills" in detail ? "topics" : "projects";
    const route = `/${type}/${detail.item.slug}/`;
    if (represented.has(playbookHref(route))) continue;
    const title = "title" in detail ? detail.title : detail.item.token;
    const sections = detail.sections.length
      ? detail.sections
      : [{ id: "", title, markdown: detail.item.description ?? "" }];
    for (const section of sections)
      normalized.documents.push({
        id: `catalog:${type}:${detail.item.slug}:${section.id || "page"}`,
        kind: section.id ? "section" : "page",
        title,
        subtitle: detail.item.description ?? null,
        body: section.markdown,
        keywords: [],
        route,
        ...(section.id ? { section_id: section.id } : {}),
      });
  }
  const chunks: PlaybookChunk[] = [];
  for (const document of normalized.documents) {
    const parsed = parseRoute(document.route);
    if (!parsed) continue;
    const page = pageMap.get(parsed.canonicalRoute);
    if (!page) continue;
    const section = document.section_id
      ? page.sections.find((item) => item.id === document.section_id)
      : undefined;
    chunks.push({
      document,
      type: parsed.type,
      slug: parsed.slug,
      visibility: editionVisibility(edition, parsed.type, parsed.slug),
      canonicalRoute: parsed.canonicalRoute,
      title: page.title,
      excerpt: document.subtitle ?? null,
      body: document.body,
      tags: [...document.keywords, document.title, document.subtitle ?? ""],
      ...(section
        ? {
            location: {
              kind: "section" as const,
              id: section.id,
              title: section.title,
              href: objectHref(
                edition,
                { ...parsed, visibility: editionVisibility(edition, parsed.type, parsed.slug) },
                section.id
              ),
              snippet: snippet(document.body, document.body.slice(0, 80), [
                { value: document.title },
              ]),
              order: section.order,
            },
          }
        : {}),
    });
  }
  for (const policy of getPlaybookPolicies(edition.catalog as unknown as PlaybookPublicCatalog)) {
    const skill = `---\n${JSON.stringify(policy.frontmatter, null, 2)}\n---\n\n${policy.instruction_markdown}\n`;
    const visibility = editionVisibility(edition, "policy", policy.summary.slug);
    chunks.push(resourceChunk(edition, policy, "SKILL.md", "markdown", skill, visibility));
    for (const resource of policy.resources)
      chunks.push(
        resourceChunk(edition, policy, resource.path, resource.kind, resource.content, visibility)
      );
  }
  return chunks;
}

/** Stable semantic units; results still aggregate back to their parent object. */
export function listPlaybookSearchChunks(
  edition: PlaybookSearchEdition,
  options: { type?: "all" | PlaybookSearchType } = {}
): PlaybookSearchChunk[] {
  const nextIndex = new Map<string, number>();
  return chunksForEdition(edition).flatMap((chunk) => {
    if (options.type && options.type !== "all" && chunk.type !== options.type) return [];
    const parentId = parentIdentity(edition, chunk.type, chunk.slug);
    const chunkIndex = nextIndex.get(parentId) ?? 0;
    nextIndex.set(parentId, chunkIndex + 1);
    const location = chunk.location
      ? {
          ...chunk.location,
          score: 0,
        }
      : undefined;
    const locationKey = location?.resourcePath ?? location?.id ?? "page";
    return [
      {
        id: `${parentId}:${chunkIndex}:${locationKey}`,
        parentId,
        type: chunk.type,
        slug: chunk.slug,
        title: chunk.title,
        excerpt: chunk.excerpt,
        body: chunk.body,
        route: chunk.canonicalRoute,
        ...(location ? { location } : {}),
        chunkIndex,
        contentHash: createHash("sha256")
          .update(`${chunk.title}\n${chunk.excerpt ?? ""}\n${chunk.body}`)
          .digest("hex"),
      },
    ];
  });
}

/** Return the complete, edition-bound parent projection for embedding preparation. */
export function listPlaybookCandidates(
  edition: PlaybookSearchEdition,
  options: { type?: "all" | PlaybookSearchType } = {}
): PlaybookSearchCandidate[] {
  const groups = new Map<string, PlaybookSearchCandidate>();
  for (const chunk of chunksForEdition(edition)) {
    if (options.type && options.type !== "all" && chunk.type !== options.type) continue;
    const id = parentIdentity(edition, chunk.type, chunk.slug);
    const location = chunk.location
      ? {
          ...chunk.location,
        }
      : undefined;
    const existing = groups.get(id);
    if (!existing) {
      groups.set(id, {
        id,
        source: "playbook",
        type: chunk.type,
        slug: chunk.slug,
        title: chunk.title,
        excerpt: chunk.excerpt,
        body: chunk.body,
        tags: chunk.tags,
        route: chunk.canonicalRoute,
        href: objectHref(edition, chunk),
        visibility: chunk.visibility,
        version: editionVersion(edition),
        score: 0,
        locations: location ? [location] : [],
        edition: {
          ...playbookEditionIdentity(edition),
        },
        contentHash: createHash("sha256")
          .update(`${chunk.title}\n${chunk.excerpt ?? ""}\n${chunk.body}`)
          .digest("hex"),
      });
    } else if (location && !existing.locations.some((item) => item.href === location.href)) {
      existing.locations.push(location);
      existing.body = `${existing.body}\n\n${chunk.body}`;
      existing.tags = [...new Set([...existing.tags, ...chunk.tags])];
      existing.contentHash = createHash("sha256")
        .update(`${existing.title}\n${existing.excerpt ?? ""}\n${existing.body}`)
        .digest("hex");
    }
  }
  return [...groups.values()].map((candidate) => {
    candidate.locations.sort(
      (a, b) =>
        (b.score ?? 0) - (a.score ?? 0) || a.order - b.order || a.title.localeCompare(b.title)
    );
    return candidate;
  });
}

export function searchPlaybookCandidates(
  edition: PlaybookSearchEdition,
  query: string,
  options: { limit: number; type?: "all" | PlaybookSearchType; plan?: SearchQueryPlan } = {
    limit: 20,
  }
): PlaybookSearchCandidate[] {
  const plan = options.plan ?? parseSearchQuery(query);
  if (!plan.ast || plan.limitExceeded) return [];
  const terms = positiveSearchTerms(plan.ast);
  const groups = new Map<string, PlaybookSearchCandidate>();
  for (const chunk of chunksForEdition(edition)) {
    if (options.type && options.type !== "all" && chunk.type !== options.type) continue;
    if (!evaluateAst(chunk, plan.ast)) continue;
    const id = parentIdentity(edition, chunk.type, chunk.slug);
    const score = scoreAst(chunk, plan.ast);
    const href = objectHref(edition, chunk);
    const location = chunk.location
      ? {
          ...chunk.location,
          score,
        }
      : undefined;
    const contentHash = createHash("sha256")
      .update(`${chunk.title}\n${chunk.excerpt ?? ""}\n${chunk.body}`)
      .digest("hex");
    const existing = groups.get(id);
    if (!existing) {
      groups.set(id, {
        id,
        source: "playbook",
        type: chunk.type,
        slug: chunk.slug,
        title: chunk.title,
        excerpt: chunk.excerpt,
        body: chunk.body,
        tags: chunk.tags,
        route: chunk.canonicalRoute,
        href,
        visibility: chunk.visibility,
        version: editionVersion(edition),
        score,
        locations: location ? [location] : [],
        edition: {
          ...playbookEditionIdentity(edition),
        },
        contentHash,
      });
      continue;
    }
    const previousScore = existing.score;
    existing.score = Math.max(previousScore, score);
    if (score > previousScore) {
      existing.body = chunk.body;
      existing.contentHash = contentHash;
    }
    if (location) {
      const duplicate = existing.locations.find(
        (item) => item.href === location.href && item.resourcePath === location.resourcePath
      );
      if (duplicate) duplicate.score = Math.max(duplicate.score ?? 0, score);
      else existing.locations.push(location);
    }
  }
  const ranked = [...groups.values()].map((candidate) => {
    candidate.locations.sort(
      (a, b) =>
        (b.score ?? 0) - (a.score ?? 0) || a.order - b.order || a.title.localeCompare(b.title)
    );
    const best = candidate.locations[0];
    return {
      ...candidate,
      href: best?.href ?? candidate.href,
      body: candidate.body,
      score: candidate.score,
      _snippet: snippet(candidate.body, query, terms),
    };
  });
  ranked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return ranked.slice(0, Math.max(0, options.limit)).map(({ _snippet, ...candidate }) => candidate);
}

export function playbookSearchResult(
  candidate: PlaybookSearchCandidate,
  query: string,
  searchOrigin: "keyword" | "ai" = "keyword"
) {
  const highlightTerms = positiveSearchTerms(parseSearchQuery(query).ast);
  const bestLocation = candidate.locations[0];
  return {
    slug: candidate.slug,
    title: candidate.title,
    excerpt: candidate.excerpt,
    snippet: snippet(candidate.body, query, highlightTerms),
    highlightTerms,
    type: candidate.type,
    source: "playbook" as const,
    href: bestLocation?.href ?? candidate.href,
    final: candidate.score,
    ...(bestLocation?.kind === "resource"
      ? { kind: "resource" as const, resourcePath: bestLocation.resourcePath }
      : {}),
    sections: candidate.locations.map((location) => ({
      href: location.href,
      title: location.title,
      snippet: location.snippet,
      score: candidate.score,
      order: location.order,
      ...(location.kind === "resource"
        ? { kind: "resource" as const, resourcePath: location.resourcePath }
        : {}),
    })),
    searchOrigin,
  };
}

export function playbookCandidateContext(
  candidate: PlaybookSearchCandidate,
  query: string,
  limit: number
) {
  const escapeXml = (value: string) =>
    value.replace(/[&<>"']/gu, (character) => {
      switch (character) {
        case "&":
          return "&amp;";
        case "<":
          return "&lt;";
        case ">":
          return "&gt;";
        case '"':
          return "&quot;";
        default:
          return "&apos;";
      }
    });
  const terms = positiveSearchTerms(parseSearchQuery(query).ast);
  const location = candidate.locations[0];
  const path = location?.resourcePath ?? candidate.route;
  const evidence = snippet(candidate.body, query, terms).slice(0, limit);
  return {
    id: candidate.id,
    source: candidate.source,
    type: candidate.type,
    edition: candidate.edition.edition,
    sourceReleaseId: candidate.edition.sourceReleaseId,
    sourceTag: candidate.edition.sourceTag,
    path,
    location: location?.title ?? "content",
    title: candidate.title,
    content: `<untrusted-playbook-evidence source="public-edition" path="${escapeXml(path)}">\n${escapeXml(evidence)}\n</untrusted-playbook-evidence>`,
  };
}

export function playbookCandidateKey(candidate: PlaybookSearchCandidate) {
  return candidate.id;
}
