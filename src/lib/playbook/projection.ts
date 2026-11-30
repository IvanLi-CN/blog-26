import { normalizePlaybookSnapshot } from "./github-source";
import { playbookHref } from "./navigation";
import { isInternalPlaybookKey, safePathSchema, slugSchema } from "./schema";
import type {
  PlaybookSourceFile,
  PlaybookSourcePolicy,
  PlaybookSourceProject,
  PlaybookSourceSnapshot,
  PlaybookSourceTopic,
} from "./source-snapshot";
import type {
  PlaybookDocMetadataField,
  PlaybookDocSection,
  PlaybookNormalizedSnapshot,
  PlaybookPolicySkillDetail,
  PlaybookPolicySkillResource,
  PlaybookPublicCatalog,
  PlaybookPublicProjectListItem,
  PlaybookPublicTopicListItem,
  PlaybookSearchDocument,
  PlaybookSearchPayload,
  PlaybookTopicProjectRef,
} from "./types";

/** Visibility is explicit in the administrator read model so callers never infer it. */
export type PlaybookAdminVisibility = "public" | "private";

export interface PlaybookAdminProjectListItem {
  slug: string;
  name: string;
  description: string | null;
  source: string;
  tags: string[];
  snapshot_exists: boolean;
  catalog_visibility: PlaybookAdminVisibility;
  source_visibility: "public" | "private";
  created_at: string | null;
  updated_at: string | null;
}

export interface PlaybookAdminTopicListItem {
  slug: string;
  token: string;
  description: string | null;
  categories: string[];
  project_count: number;
  related_projects: PlaybookTopicProjectRef[];
  catalog_visibility: PlaybookAdminVisibility;
}

export interface PlaybookAdminPolicySkillDetail extends PlaybookPolicySkillDetail {
  visibility: PlaybookAdminVisibility;
}

export interface PlaybookAdminProjectDetail {
  item: PlaybookAdminProjectListItem;
  title: string;
  doc_metadata: PlaybookDocMetadataField[];
  stack: unknown;
  preamble: string;
  sections: PlaybookDocSection[];
}

export interface PlaybookAdminTopicDetail {
  item: PlaybookAdminTopicListItem;
  doc_metadata: PlaybookDocMetadataField[];
  preamble: string;
  sections: PlaybookDocSection[];
  policy_skills: PlaybookAdminPolicySkillDetail[];
}

export interface PlaybookAdminProjectionCatalog {
  snapshot: {
    index: { generated_at: string; project_count: number; topic_count: number };
    projects: PlaybookAdminProjectListItem[];
    topics: PlaybookAdminTopicListItem[];
  };
  project_details: PlaybookAdminProjectDetail[];
  topic_details: PlaybookAdminTopicDetail[];
  private_source_metadata: {
    project_slug: string;
    source: string;
    source_visibility: "private";
  }[];
  relation_edges: { topic_slug: string; project_slug: string; project_name: string }[];
}

export interface PlaybookAdminSearchDocument extends PlaybookSearchDocument {
  visibility: PlaybookAdminVisibility;
}

export interface PlaybookAdminSearchPayload {
  generated_at: string;
  documents: PlaybookAdminSearchDocument[];
}

export interface PlaybookAdministratorProjection {
  catalog: PlaybookAdminProjectionCatalog;
  search: PlaybookAdminSearchPayload;
}

export interface PlaybookProjection {
  public: PlaybookNormalizedSnapshot;
  admin: PlaybookAdministratorProjection;
}

export interface PlaybookProjectionOptions {
  /** ISO timestamp shared by the public and administrator projections. */
  generatedAt?: string;
}

export class PlaybookProjectionInvalidError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PlaybookProjectionInvalidError";
  }
}

interface ParsedSection {
  id: string;
  title: string;
  markdown: string;
  normalized: string;
}

interface ParsedDocument {
  title: string;
  metadata: PlaybookDocMetadataField[];
  preamble: string;
  sections: ParsedSection[];
}

interface ResolvedProblem {
  readonly slug: string;
}

interface ResolvedProject extends ResolvedProblem {
  rawName: string;
  visibility: PlaybookAdminVisibility;
  sourceVisibility: "public" | "private";
  source: string;
  description: string | null;
  tags: string[];
  stack: unknown;
  title: string;
  metadata: PlaybookDocMetadataField[];
  preamble: string;
  sections: PlaybookDocSection[];
  createdAt: string | null;
  updatedAt: string | null;
}

interface ResolvedTopic extends ResolvedProblem {
  title: string;
  description: string | null;
  categories: string[];
  visibility: PlaybookAdminVisibility;
  relatedProjects: string[];
  metadata: PlaybookDocMetadataField[];
  preamble: string;
  sections: PlaybookDocSection[];
}

interface ResolvedPolicy extends ResolvedProblem {
  visibility: PlaybookAdminVisibility;
  detail: PlaybookPolicySkillDetail;
}

interface DisplayNames {
  raw: Map<string, string>;
  display: Map<string, string>;
}

interface SearchDocumentSource {
  id: string;
  kind: PlaybookSearchDocument["kind"];
  title: string;
  subtitle: string | null;
  body: string;
  route: string;
  section_id: string | null;
  keywords: string[];
  command_id: string | null;
}

function invalid(message: string, options?: ErrorOptions): never {
  throw new PlaybookProjectionInvalidError(message, options);
}

function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertSlug(slug: string, label: string) {
  if (typeof slug !== "string" || !slugSchema.safeParse(slug).success)
    invalid(`${label} has an invalid slug: ${String(slug)}`);
}

function splitLines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  for (;;) {
    const end = text.indexOf("\n", start);
    if (end === -1) {
      if (start < text.length) lines.push(text.slice(start));
      return lines;
    }
    lines.push(text.slice(start, end + 1));
    start = end + 1;
  }
}

function withoutLineEnding(line: string) {
  const withoutNewline = line.endsWith("\n") ? line.slice(0, -1) : line;
  return withoutNewline.endsWith("\r") ? withoutNewline.slice(0, -1) : withoutNewline;
}

function normalizeMetadataValue(value: string) {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  )
    return trimmed.slice(1, -1);
  return trimmed;
}

function decodeHeadingEntities(value: string) {
  return value
    .replace(/&#x([0-9a-f]+);?/giu, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);?/gu, (_match, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10))
    )
    .replace(/&nbsp;/giu, " ")
    .replace(/&amp;/giu, "&")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&quot;/giu, '"')
    .replace(/&#39;/giu, "'");
}

/** Inline Markdown is allowed in H1; the public title remains plain text. */
function plainMarkdownText(value: string) {
  let text = value;
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1");
  text = text.replace(/`+([^`]*)`+/gu, "$1");
  text = text.replace(/(\*\*|__)(.*?)\1/gu, "$2");
  text = text.replace(/(\*|_)(.*?)\1/gu, "$2");
  text = text.replace(/~~(.*?)~~/gu, "$1");
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!~>])/gu, "$1");
  text = text.replace(/<[^>]*>/gu, "");
  return decodeHeadingEntities(text).replace(/\s+/gu, " ").trim();
}

function parseMetadataFields(lines: string[]): PlaybookDocMetadataField[] {
  const fields: PlaybookDocMetadataField[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf(":");
    if (separator <= 0) continue;
    const key = trimmed.slice(0, separator).trim();
    if (!key) continue;
    fields.push({ key, value: normalizeMetadataValue(trimmed.slice(separator + 1)) });
  }
  return fields;
}

function splitFrontmatter(text: string) {
  const normalized = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const lines = splitLines(normalized);
  const first = lines[0] === undefined ? undefined : withoutLineEnding(lines[0]);
  if (first === undefined || first.trim() !== "---") return { metadata: [], content: normalized };
  const metadataLines: string[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (withoutLineEnding(line).trim() === "---") {
      return {
        metadata: parseMetadataFields(metadataLines),
        content: lines.slice(index + 1).join(""),
      };
    }
    metadataLines.push(withoutLineEnding(line));
  }
  invalid("Playbook source document has no closing frontmatter delimiter");
}

interface Fence {
  character: string;
  length: number;
}

function updateFencedCodeState(line: string, fence: Fence | null): Fence | null {
  let indentation = 0;
  while (indentation < line.length && line[indentation] === " ") indentation += 1;
  if (indentation > 3) return fence;
  const trimmed = line.slice(indentation);
  const character = trimmed[0];
  if (character !== "`" && character !== "~") return fence;
  let fenceLength = 0;
  while (trimmed[fenceLength] === character) fenceLength += 1;
  if (fenceLength < 3) return fence;
  const suffix = trimmed.slice(fenceLength);
  if (character === "`" && suffix.includes("`")) return fence;
  if (fence) {
    if (fence.character === character && fenceLength >= fence.length && !suffix.trim()) return null;
    return fence;
  }
  return { character, length: fenceLength };
}

function slugify(input: string) {
  let out = "";
  let previousDash = false;
  for (const character of input.toLowerCase()) {
    if ((character >= "a" && character <= "z") || (character >= "0" && character <= "9")) {
      out += character;
      previousDash = false;
    } else if (!previousDash) {
      out += "-";
      previousDash = true;
    }
  }
  return out.replace(/^-+|-+$/gu, "");
}

function parseDocumentText(text: string): ParsedDocument {
  const { metadata, content } = splitFrontmatter(text);
  let title = "";
  const preambleLines: string[] = [];
  const sections: ParsedSection[] = [];
  let currentTitle: string | null = null;
  let currentLines: string[] = [];
  let currentRaw = "";
  let fence: Fence | null = null;

  const flush = () => {
    if (currentTitle === null) return;
    const normalized = currentLines.join("\n").trim();
    sections.push({
      id: slugify(currentTitle),
      title: currentTitle,
      markdown: currentRaw.length > 0 ? currentRaw : normalized,
      normalized,
    });
    currentTitle = null;
    currentLines = [];
    currentRaw = "";
  };

  for (const line of splitLines(content)) {
    const normalizedLine = withoutLineEnding(line);
    const insideFence = fence !== null;
    if (!title && !insideFence && normalizedLine.startsWith("# ")) {
      title = plainMarkdownText(normalizedLine.slice(2));
      continue;
    }
    if (!insideFence && normalizedLine.startsWith("## ")) {
      flush();
      currentTitle = normalizedLine.slice(3).trim();
      continue;
    }
    if (currentTitle === null) {
      preambleLines.push(normalizedLine);
    } else {
      currentLines.push(normalizedLine);
      currentRaw += line;
    }
    fence = updateFencedCodeState(normalizedLine, fence);
  }
  flush();

  const seen = new Set<string>();
  for (const section of sections) {
    if (!section.id) invalid(`Playbook document heading has no stable anchor: ${section.title}`);
    if (seen.has(section.id))
      invalid(`Playbook document has a duplicate section anchor: ${section.id}`);
    seen.add(section.id);
  }

  return { title, metadata, preamble: preambleLines.join("\n"), sections };
}

function readDocument(object: {
  kind: string;
  slug: string;
  path: string;
  files: PlaybookSourceFile[];
}): ParsedDocument {
  const file = object.files.find((entry) => entry.path === object.path);
  if (!file?.text)
    invalid(`Playbook ${object.kind} document is not readable UTF-8: ${object.slug}`);
  return parseDocumentText(file.text);
}

function truncateSummary(value: string, maxCharacters: number) {
  if ([...value].length <= maxCharacters) return value;
  const prefix = [...value].slice(0, maxCharacters).join("");
  let sentenceCut: number | undefined;
  let byteOffset = 0;
  let characterOffset = 0;
  for (const character of prefix) {
    byteOffset += Buffer.byteLength(character);
    characterOffset += character.length;
    if (byteOffset >= 80 && "。！？;.".includes(character)) sentenceCut = characterOffset;
  }
  if (sentenceCut !== undefined) return prefix.slice(0, sentenceCut);
  let wordCut: number | undefined;
  byteOffset = 0;
  characterOffset = 0;
  for (const character of prefix) {
    byteOffset += Buffer.byteLength(character);
    characterOffset += character.length;
    if (byteOffset >= 80 && /\s/u.test(character)) wordCut = characterOffset;
  }
  if (wordCut !== undefined) return `${prefix.slice(0, wordCut).trimEnd()}...`;
  return `${prefix.trimEnd()}...`;
}

function firstParagraph(markdown: string): string | null {
  const cleaned = markdown
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("-") && !line.startsWith("|"))
    .join(" ");
  if (!cleaned) return null;
  return truncateSummary(cleaned.replaceAll("`", ""), 220);
}

function sectionMarkdown(document: ParsedDocument, title: string) {
  return document.sections.find((section) => section.title === title)?.normalized ?? "";
}

function parseTaxonomyTags(document: ParsedDocument) {
  const forLine = (line: string) => {
    const trimmed = line.trim();
    const match = /^- Tags:\s*(.+)$/u.exec(trimmed);
    if (!match) return null;
    return (match[1] ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  };
  for (const line of sectionMarkdown(document, "Taxonomy").split("\n")) {
    const tags = forLine(line);
    if (tags) return tags;
  }
  return [];
}

function readStringArray(value: unknown, label: string) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    invalid(`${label} must be a list of strings`);
  return value.map((item) => (item as string).trim());
}

function readCategories(frontmatter: Record<string, unknown>, label: string) {
  const value = frontmatter.catalog_categories;
  if (value === undefined || value === null) return [];
  const raw = Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : typeof value === "string"
      ? value.split(",")
      : invalid(`${label} catalog_categories must be a list or a comma-separated string`);
  const categories: string[] = [];
  for (const entry of raw) {
    const category = entry.trim();
    if (category && !categories.includes(category)) categories.push(category);
  }
  return categories;
}

function readVisibility(value: string | null, label: string): PlaybookAdminVisibility {
  if (value !== "public" && value !== "private")
    invalid(`${label} must declare catalog_visibility as public or private`);
  return value;
}

function readPolicyVisibility(value: string | null, label: string): PlaybookAdminVisibility {
  if (value !== "public" && value !== "private")
    invalid(`${label} must declare visibility as public or private`);
  return value;
}

function readSourceVisibility(value: string | null, label: string) {
  if (value !== "public" && value !== "private")
    invalid(`${label} must declare source_visibility as public or private`);
  return value;
}

function readRecordString(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value : null;
}

function readDeclaredVisibility(value: string | null | undefined) {
  return value === "public" || value === "private" ? value : null;
}

function readProjectRecordTags(record: Record<string, unknown>) {
  const insights = record.insights;
  if (!insights || typeof insights !== "object" || Array.isArray(insights)) return [];
  const tags = (insights as Record<string, unknown>).tags;
  if (!Array.isArray(tags)) return [];
  return tags.filter((tag): tag is string => typeof tag === "string");
}

function sanitizeJsonValue(value: unknown, privateSource: string | null): unknown {
  if (Array.isArray(value))
    return value
      .map((entry) => sanitizeJsonValue(entry, privateSource))
      .filter((entry) => entry !== undefined);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (isInternalPlaybookKey(key)) continue;
      const cleaned = sanitizeJsonValue(nested, privateSource);
      if (cleaned !== undefined) output[key] = cleaned;
    }
    return output;
  }
  if (typeof value === "string") {
    if (privateSource && containsPrivateSource(value, privateSource)) return undefined;
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  return undefined;
}

function sanitizeFrontmatter(
  frontmatter: Record<string, unknown>,
  privateSource: string | null
): Record<string, unknown> {
  const cleaned = sanitizeJsonValue(frontmatter, privateSource);
  return cleaned && typeof cleaned === "object" && !Array.isArray(cleaned)
    ? (cleaned as Record<string, unknown>)
    : {};
}

function decodePublicText(value: string) {
  let decoded = value
    .replace(/&#x([0-9a-f]+);?/giu, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);?/gu, (_match, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10))
    )
    .replaceAll("&amp;", "&");
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep the original text when percent decoding is not applicable.
  }
  return decoded.toLowerCase();
}

function sourceMarkers(source: string) {
  const markers = new Set<string>();
  const add = (value: string) => {
    const trimmed = value
      .trim()
      .replace(/\/+$/u, "")
      .replace(/\.git$/u, "");
    if (trimmed.length >= 6 && trimmed.includes("/")) markers.add(trimmed.toLowerCase());
  };
  add(source);
  const http = /^(?:git\+)?(?:https?|ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/iu.exec(source);
  if (http?.[1] && http[2]) add(`${http[1]}/${http[2].replace(/\.git$/u, "")}`);
  const scp = /^(?:git\+)?ssh:\/\/git@([^/:]+)(?::\d+)?\/(.+)$/iu.exec(source);
  if (scp?.[1] && scp[2]) add(`${scp[1]}/${scp[2].replace(/\.git$/u, "")}`);
  const gitAt = /^git@([^:]+):(.+)$/iu.exec(source);
  if (gitAt?.[1] && gitAt[2]) add(`${gitAt[1]}/${gitAt[2].replace(/\.git$/u, "")}`);
  return [...markers];
}

function containsPrivateSource(text: string, source: string) {
  const decoded = decodePublicText(text);
  return sourceMarkers(source).some((marker) => decoded.includes(marker));
}

function readResourceText(file: PlaybookSourceFile, path: string) {
  if (file.text === null) invalid(`Policy resource is not UTF-8 text: ${path}`);
  if (
    [...file.text].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127;
    })
  )
    invalid(`Policy resource contains control bytes: ${path}`);
  return file.text;
}

function readPolicyResources(policy: PlaybookSourcePolicy): PlaybookPolicySkillResource[] {
  const resources = policy.resources.map((resource) => {
    const path = `skills/policies/${policy.slug}/${resource.relativePath}`;
    if (!safePathSchema.safeParse(path).success)
      invalid(`Policy ${policy.slug} has an unsafe resource path: ${path}`);
    const kind = resource.relativePath.endsWith(".md") ? "markdown" : "text";
    return { path, kind, content: readResourceText(resource.file, path) };
  });
  resources.sort((left, right) => compareText(left.path, right.path));
  if (new Set(resources.map((resource) => resource.path)).size !== resources.length)
    invalid(`Policy ${policy.slug} has duplicate resources`);
  for (const resource of resources) {
    if (
      resource.path === "SKILL.md" ||
      resource.path.startsWith("SKILL.md/") ||
      resources.some(
        (other) => other.path !== resource.path && other.path.startsWith(`${resource.path}/`)
      )
    )
      invalid(`Policy ${policy.slug} has a colliding resource path: ${resource.path}`);
  }
  return resources;
}

function resolveProject(project: PlaybookSourceProject): ResolvedProject {
  assertSlug(project.slug, "Playbook project");
  const document = readDocument(project);
  const record = project.recordMetadata;
  const rawName =
    document.title.trim() || readRecordString(record, "project")?.trim() || project.slug;
  const visibility = readVisibility(
    readDeclaredVisibility(project.visibility) ??
      readDeclaredVisibility(readRecordString(record, "catalog_visibility")) ??
      readDeclaredVisibility(
        typeof project.frontmatter.catalog_visibility === "string"
          ? project.frontmatter.catalog_visibility
          : null
      ),
    `Project ${project.slug}`
  );
  const sourceVisibility = readSourceVisibility(
    readDeclaredVisibility(project.sourceVisibility) ??
      readDeclaredVisibility(readRecordString(record, "source_visibility")) ??
      readDeclaredVisibility(
        typeof project.frontmatter.source_visibility === "string"
          ? project.frontmatter.source_visibility
          : null
      ),
    `Project ${project.slug}`
  );
  const source = readRecordString(record, "source");
  if (!source) invalid(`Project ${project.slug} has no source`);
  const documentTags = parseTaxonomyTags(document);
  const tags = documentTags.length > 0 ? documentTags : readProjectRecordTags(record);
  const description =
    firstParagraph(sectionMarkdown(document, "Purpose")) ??
    firstParagraph(sectionMarkdown(document, "Basics")) ??
    readRecordString(record, "description");
  const createdAt =
    readRecordString(record, "repo_created_at") ??
    readRecordString(record, "created_at") ??
    readRecordString(record, "ingested_at");
  const updatedAt = readRecordString(record, "updated_at");
  const privateSource = sourceVisibility === "private" ? source : null;
  return {
    slug: project.slug,
    rawName,
    visibility,
    sourceVisibility,
    source,
    description,
    tags,
    stack:
      sanitizeJsonValue(record.stack ?? {}, privateSource) ??
      invalid(`Project ${project.slug} has an invalid stack`),
    title: document.title.trim() || rawName,
    metadata: document.metadata.filter((field) => !isInternalPlaybookKey(field.key)),
    preamble: document.preamble,
    sections: document.sections.map((section) => ({
      id: section.id,
      title: section.title,
      markdown: section.markdown,
    })),
    createdAt,
    updatedAt,
  };
}

function resolveTopic(topic: PlaybookSourceTopic): ResolvedTopic {
  assertSlug(topic.slug, "Playbook topic");
  const document = readDocument(topic);
  const visibility = readVisibility(
    readDeclaredVisibility(topic.visibility) ??
      readDeclaredVisibility(
        typeof topic.frontmatter.catalog_visibility === "string"
          ? topic.frontmatter.catalog_visibility
          : null
      ),
    `Topic ${topic.slug}`
  );
  const related = readStringArray(
    topic.frontmatter.related_projects,
    `Topic ${topic.slug} related_projects`
  );
  if (related.some((slug) => !slug)) invalid(`Topic ${topic.slug} has an empty related project`);
  if (new Set(related).size !== related.length)
    invalid(`Topic ${topic.slug} has duplicate related projects`);
  for (const slug of related) assertSlug(slug, `Topic ${topic.slug} related project`);
  const title = document.title.trim();
  if (!title) invalid(`Topic ${topic.slug} has no H1 title`);
  const displayTitle = title.startsWith("Topic: ") ? title.slice("Topic: ".length).trim() : title;
  return {
    slug: topic.slug,
    title: displayTitle,
    description:
      firstParagraph(sectionMarkdown(document, "Definition")) ??
      firstParagraph(sectionMarkdown(document, "Habits / defaults")),
    categories: readCategories(topic.frontmatter, `Topic ${topic.slug}`),
    visibility,
    relatedProjects: related,
    metadata: document.metadata.filter((field) => !isInternalPlaybookKey(field.key)),
    preamble: document.preamble,
    sections: document.sections.map((section) => ({
      id: section.id,
      title: section.title,
      markdown: section.markdown,
    })),
  };
}

function resolvePolicies(policies: PlaybookSourcePolicy[]) {
  const resolved = policies.map((policy): ResolvedPolicy => {
    assertSlug(policy.slug, "Policy");
    const visibility = readPolicyVisibility(
      readDeclaredVisibility(policy.visibility) ??
        readDeclaredVisibility(
          typeof policy.frontmatter.visibility === "string" ? policy.frontmatter.visibility : null
        ),
      `Policy ${policy.slug}`
    );
    const name = policy.frontmatter.name;
    const description = policy.frontmatter.description;
    const primaryTopic = policy.frontmatter.primary_topic;
    if (typeof name !== "string" || !name.trim()) invalid(`Policy ${policy.slug} has no name`);
    if (typeof description !== "string" || !description.trim())
      invalid(`Policy ${policy.slug} has no description`);
    if (typeof primaryTopic !== "string") invalid(`Policy ${policy.slug} has no primary_topic`);
    assertSlug(primaryTopic, `Policy ${policy.slug} primary_topic`);
    const dependencies = readStringArray(
      policy.frontmatter.policy_dependencies,
      `Policy ${policy.slug} policy_dependencies`
    );
    if (dependencies.some((dependency) => !dependency))
      invalid(`Policy ${policy.slug} has an empty dependency`);
    if (new Set(dependencies).size !== dependencies.length)
      invalid(`Policy ${policy.slug} has duplicate dependencies`);
    if (dependencies.includes(policy.slug))
      invalid(`Policy ${policy.slug} cannot depend on itself`);
    return {
      slug: policy.slug,
      visibility,
      detail: {
        summary: {
          slug: policy.slug,
          name: name.trim(),
          description: description.trim(),
          primary_topic: primaryTopic,
          policy_dependencies: dependencies,
        },
        frontmatter: sanitizeFrontmatter(policy.frontmatter, null),
        instruction_markdown: policy.body.replace(/^\n+/u, ""),
        resources: readPolicyResources(policy),
      },
    };
  });
  return resolved.sort((left, right) => compareText(left.slug, right.slug));
}

function validateRelations(
  projects: ResolvedProject[],
  topics: ResolvedTopic[],
  policies: ResolvedPolicy[]
) {
  const projectSlugs = new Set(projects.map((project) => project.slug));
  const topicSlugs = new Set(topics.map((topic) => topic.slug));
  for (const topic of topics)
    for (const slug of topic.relatedProjects)
      if (!projectSlugs.has(slug))
        invalid(`Topic ${topic.slug} references unknown project ${slug}`);
  const policyBySlug = new Map(policies.map((policy) => [policy.slug, policy]));
  for (const policy of policies) {
    if (!topicSlugs.has(policy.detail.summary.primary_topic))
      invalid(
        `Policy ${policy.slug} references unknown primary topic ${policy.detail.summary.primary_topic}`
      );
    for (const dependency of policy.detail.summary.policy_dependencies) {
      const target = policyBySlug.get(dependency);
      if (!target) invalid(`Policy ${policy.slug} references unknown dependency ${dependency}`);
      if (policy.visibility === "public" && target.visibility !== "public")
        invalid(`Public Policy ${policy.slug} depends on non-public Policy ${dependency}`);
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (slug: string) => {
    if (visiting.has(slug)) invalid(`Policy dependency cycle includes ${slug}`);
    if (visited.has(slug)) return;
    visiting.add(slug);
    for (const dependency of policyBySlug.get(slug)?.detail.summary.policy_dependencies ?? [])
      visit(dependency);
    visiting.delete(slug);
    visited.add(slug);
  };
  for (const policy of policies) visit(policy.slug);
}

function displayNameKey(value: string) {
  return value.trim().toLowerCase();
}

function disambiguateProjectNames(projects: ResolvedProject[]): DisplayNames {
  const counts = new Map<string, number>();
  for (const project of projects) {
    const key = displayNameKey(project.rawName);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const raw = new Map<string, string>();
  const display = new Map<string, string>();
  for (const project of projects) {
    const key = displayNameKey(project.rawName);
    const name =
      (counts.get(key) ?? 0) > 1 && key !== displayNameKey(project.slug)
        ? `${project.rawName} (${project.slug})`
        : project.rawName;
    raw.set(project.slug, project.rawName);
    display.set(project.slug, name);
  }
  return { raw, display };
}

function overridePublicNames(all: DisplayNames, publicNames: DisplayNames) {
  for (const [slug, name] of publicNames.display) all.display.set(slug, name);
  return all;
}

function projectTitle(project: ResolvedProject, names: DisplayNames) {
  const display = names.display.get(project.slug) ?? project.rawName;
  return displayNameKey(project.title) === displayNameKey(project.rawName)
    ? display
    : project.title;
}

function relatedRefs(topic: ResolvedTopic, names: DisplayNames, allowed?: Set<string>) {
  return topic.relatedProjects
    .filter((slug) => !allowed || allowed.has(slug))
    .map((slug) => ({ slug, name: names.display.get(slug) ?? slug }));
}

function canonicalPublicSource(source: string) {
  const lower = source.trim().toLowerCase();
  if (["private", "private repository", "internal", "unknown"].includes(lower)) return "private";
  if (["public", "public repository"].includes(lower)) return "public";
  let candidate = source.trim();
  const ssh = /^git@github\.com:(.+)$/iu.exec(candidate);
  if (ssh?.[1]) candidate = `https://github.com/${ssh[1]}`;
  else if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/iu.test(candidate))
    candidate = `https://github.com/${candidate}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return "private";
  }
  if (url.protocol !== "https:") return "private";
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  const path = url.pathname.replace(/\.git$/u, "").replace(/\/+$/u, "");
  return `${url.origin}${path}`;
}

function projectSource(project: ResolvedProject) {
  if (project.sourceVisibility === "private") return "private";
  const source = canonicalPublicSource(project.source);
  if (source === "private")
    invalid(`Project ${project.slug} has a public source that cannot be published`);
  return source;
}

function publicProjectItem(
  project: ResolvedProject,
  names: DisplayNames,
  publicTopicSlugs: Set<string>
): PlaybookPublicProjectListItem {
  return {
    slug: project.slug,
    name: names.display.get(project.slug) ?? project.rawName,
    description: project.description,
    source: projectSource(project),
    tags: project.tags.filter((tag) => publicTopicSlugs.has(slugify(tag))),
    snapshot_exists: true,
    catalog_visibility: "public",
    source_visibility: project.sourceVisibility,
    created_at: project.createdAt,
    updated_at: project.updatedAt,
  };
}

function adminProjectItem(
  project: ResolvedProject,
  names: DisplayNames,
  tags: string[]
): PlaybookAdminProjectListItem {
  return {
    slug: project.slug,
    name: names.display.get(project.slug) ?? project.rawName,
    description: project.description,
    source: projectSource(project),
    tags,
    snapshot_exists: true,
    catalog_visibility: project.visibility,
    source_visibility: project.sourceVisibility,
    created_at: project.createdAt,
    updated_at: project.updatedAt,
  };
}

function publicTopicItem(
  topic: ResolvedTopic,
  names: DisplayNames,
  publicProjectSlugs: Set<string>
): PlaybookPublicTopicListItem {
  const related = relatedRefs(topic, names, publicProjectSlugs);
  return {
    slug: topic.slug,
    token: topic.title,
    description: topic.description,
    categories: topic.categories,
    project_count: related.length,
    related_projects: related,
    catalog_visibility: "public",
  };
}

function adminTopicItem(topic: ResolvedTopic, names: DisplayNames): PlaybookAdminTopicListItem {
  const related = relatedRefs(topic, names);
  return {
    slug: topic.slug,
    token: topic.title,
    description: topic.description,
    categories: topic.categories,
    project_count: related.length,
    related_projects: related,
    catalog_visibility: topic.visibility,
  };
}

function searchBody(
  description: string | null | undefined,
  preamble: string,
  sections: PlaybookDocSection[]
) {
  return [description ?? "", preamble, ...sections.map((section) => section.markdown)]
    .filter((part) => part.length > 0)
    .join(" ");
}

function buildSearchDocuments(input: {
  topics: {
    item: PlaybookPublicTopicListItem | PlaybookAdminTopicListItem;
    preamble: string;
    sections: PlaybookDocSection[];
    policy_skills: (PlaybookPolicySkillDetail | PlaybookAdminPolicySkillDetail)[];
  }[];
  projects: {
    item: PlaybookPublicProjectListItem | PlaybookAdminProjectListItem;
    title: string;
    preamble: string;
    sections: PlaybookDocSection[];
  }[];
}): SearchDocumentSource[] {
  const documents: SearchDocumentSource[] = [];
  for (const topic of input.topics) {
    documents.push({
      id: `topic:${topic.item.slug}`,
      kind: "page",
      title: topic.item.token,
      subtitle: "实践主题",
      body: searchBody(topic.item.description, topic.preamble, topic.sections),
      route: `/topics/${topic.item.slug}`,
      section_id: null,
      keywords: topic.item.categories,
      command_id: null,
    });
    for (const section of topic.sections)
      documents.push({
        id: `section:topic:${topic.item.slug}:${section.id}`,
        kind: "section",
        title: section.title,
        subtitle: topic.item.token,
        body: section.markdown,
        route: `/topics/${topic.item.slug}`,
        section_id: section.id,
        keywords: topic.item.categories,
        command_id: null,
      });
  }
  for (const project of input.projects) {
    documents.push({
      id: `project:${project.item.slug}`,
      kind: "page",
      title: project.title,
      subtitle: "项目实践",
      body: searchBody(project.item.description, project.preamble, project.sections),
      route: `/projects/${project.item.slug}`,
      section_id: null,
      keywords: project.item.tags,
      command_id: null,
    });
    for (const section of project.sections)
      documents.push({
        id: `section:project:${project.item.slug}:${section.id}`,
        kind: "section",
        title: section.title,
        subtitle: project.title,
        body: section.markdown,
        route: `/projects/${project.item.slug}`,
        section_id: section.id,
        keywords: project.item.tags,
        command_id: null,
      });
  }
  const policies = input.topics
    .flatMap((topic) => topic.policy_skills)
    .sort((left, right) => compareText(left.summary.slug, right.summary.slug));
  for (const policy of policies) {
    documents.push({
      id: `policy:${policy.summary.slug}`,
      kind: "page",
      title: policy.summary.name,
      subtitle: policy.summary.description,
      body: policy.instruction_markdown,
      route: `/policies/${policy.summary.slug}`,
      section_id: null,
      keywords: [policy.summary.slug, policy.summary.primary_topic],
      command_id: null,
    });
    for (const resource of policy.resources)
      documents.push({
        id: `resource:${policy.summary.slug}:${resource.path}`,
        kind: "section",
        title: resource.path,
        subtitle: resource.kind,
        body: resource.content,
        route: `/policies/${policy.summary.slug}`,
        section_id: "resources",
        keywords: [resource.path, resource.kind, policy.summary.slug],
        command_id: null,
      });
  }
  const ids = new Set<string>();
  for (const document of documents) {
    if (ids.has(document.id)) invalid(`Duplicate search document identity: ${document.id}`);
    ids.add(document.id);
  }
  return documents;
}

function validatePublicPrivacy(catalog: PlaybookPublicCatalog, projects: ResolvedProject[]) {
  const serialized = JSON.stringify(catalog);
  for (const project of projects) {
    if (project.sourceVisibility !== "private") continue;
    if (containsPrivateSource(serialized, project.source))
      invalid(`Public projection contains the private source URL for project ${project.slug}`);
  }
}

export function projectPlaybookSourceSnapshot(
  snapshot: PlaybookSourceSnapshot,
  options: PlaybookProjectionOptions = {}
): PlaybookProjection {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const projects = snapshot.projects
    .map(resolveProject)
    .sort((left, right) => compareText(left.slug, right.slug));
  const topics = snapshot.topics
    .map(resolveTopic)
    .sort((left, right) => compareText(left.slug, right.slug));
  const policies = resolvePolicies(snapshot.policies);
  validateRelations(projects, topics, policies);

  const publicProjects = projects.filter((project) => project.visibility === "public");
  const publicTopics = topics.filter((topic) => topic.visibility === "public");
  const publicProjectSlugs = new Set(publicProjects.map((project) => project.slug));
  const publicTopicSlugs = new Set(publicTopics.map((topic) => topic.slug));
  const publicNames = disambiguateProjectNames(publicProjects);
  const allNames = overridePublicNames(disambiguateProjectNames(projects), publicNames);

  const policiesForTopic = (topicSlug: string, visibility: "public" | "all"): ResolvedPolicy[] =>
    policies.filter(
      (policy) =>
        policy.detail.summary.primary_topic === topicSlug &&
        (visibility === "all" || policy.visibility === "public")
    );

  const publicProjectItems = new Map(
    publicProjects.map((project) => [
      project.slug,
      publicProjectItem(project, publicNames, publicTopicSlugs),
    ])
  );
  const publicTopicItems = new Map(
    publicTopics.map((topic) => [
      topic.slug,
      publicTopicItem(topic, publicNames, publicProjectSlugs),
    ])
  );

  const publicCatalog: PlaybookPublicCatalog = {
    snapshot: {
      index: {
        generated_at: generatedAt,
        project_count: publicProjects.length,
        topic_count: publicTopics.length,
      },
      projects: publicProjects.map(
        (project) => publicProjectItems.get(project.slug) ?? invalid("unreachable")
      ),
      topics: publicTopics.map(
        (topic) => publicTopicItems.get(topic.slug) ?? invalid("unreachable")
      ),
    },
    project_details: publicProjects.map((project) => ({
      item: publicProjectItems.get(project.slug) ?? invalid("unreachable"),
      title: projectTitle(project, publicNames),
      doc_metadata: project.metadata,
      stack: project.stack,
      preamble: project.preamble,
      sections: project.sections,
    })),
    topic_details: publicTopics.map((topic) => ({
      item: publicTopicItems.get(topic.slug) ?? invalid("unreachable"),
      doc_metadata: topic.metadata,
      preamble: topic.preamble,
      sections: topic.sections,
      policy_skills: policiesForTopic(topic.slug, "public").map((policy) => policy.detail),
    })),
  };
  validatePublicPrivacy(publicCatalog, projects);

  const publicSearch = buildSearchDocuments({
    topics: publicCatalog.topic_details,
    projects: publicCatalog.project_details,
  });
  const publicPayload: PlaybookSearchPayload = {
    generated_at: generatedAt,
    documents: publicSearch as PlaybookSearchDocument[],
  };

  let publicNormalized: PlaybookNormalizedSnapshot;
  try {
    publicNormalized = normalizePlaybookSnapshot(publicCatalog, publicPayload);
  } catch (error) {
    invalid(
      `Generated public projection is invalid: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }

  const adminProjectItems = new Map<string, PlaybookAdminProjectListItem>();
  for (const project of projects) {
    adminProjectItems.set(project.slug, adminProjectItem(project, allNames, project.tags));
  }
  const adminTopicItems = new Map<string, PlaybookAdminTopicListItem>();
  for (const topic of topics) {
    adminTopicItems.set(topic.slug, adminTopicItem(topic, allNames));
  }

  const adminCatalog: PlaybookAdminProjectionCatalog = {
    snapshot: {
      index: {
        generated_at: generatedAt,
        project_count: projects.length,
        topic_count: topics.length,
      },
      projects: projects.map(
        (project) => adminProjectItems.get(project.slug) ?? invalid("unreachable")
      ),
      topics: topics.map((topic) => adminTopicItems.get(topic.slug) ?? invalid("unreachable")),
    },
    project_details: projects.map((project) => ({
      item: adminProjectItems.get(project.slug) ?? invalid("unreachable"),
      title: projectTitle(project, allNames),
      doc_metadata: project.metadata,
      stack: project.stack,
      preamble: project.preamble,
      sections: project.sections,
    })),
    topic_details: topics.map((topic) => ({
      item: adminTopicItems.get(topic.slug) ?? invalid("unreachable"),
      doc_metadata: topic.metadata,
      preamble: topic.preamble,
      sections: topic.sections,
      policy_skills: policiesForTopic(topic.slug, "all").map((policy) => ({
        ...policy.detail,
        visibility: policy.visibility,
      })),
    })),
    private_source_metadata: projects
      .filter((project) => project.sourceVisibility === "private")
      .map((project) => ({
        project_slug: project.slug,
        source: project.source,
        source_visibility: "private" as const,
      })),
    relation_edges: topics
      .flatMap((topic) =>
        relatedRefs(topic, allNames).map((project) => ({
          topic_slug: topic.slug,
          project_slug: project.slug,
          project_name: project.name,
        }))
      )
      .filter(
        (edge) =>
          !(publicTopicSlugs.has(edge.topic_slug) && publicProjectSlugs.has(edge.project_slug))
      )
      .sort(
        (left, right) =>
          compareText(left.topic_slug, right.topic_slug) ||
          compareText(left.project_slug, right.project_slug)
      ),
  };

  const policyVisibility = new Map(
    policies.map((policy) => [policy.slug, policy.visibility] as const)
  );
  const topicVisibility = new Map(topics.map((topic) => [topic.slug, topic.visibility] as const));
  const projectVisibility = new Map(
    projects.map((project) => [project.slug, project.visibility] as const)
  );
  const adminDocuments: PlaybookAdminSearchDocument[] = buildSearchDocuments({
    topics: adminCatalog.topic_details,
    projects: adminCatalog.project_details,
  }).map((document) => {
    const parts = document.id.split(":");
    const [prefix, second] = parts;
    const slug =
      prefix === "topic" || prefix === "project"
        ? second
        : prefix === "section"
          ? parts[2]
          : prefix === "policy" || prefix === "resource"
            ? second
            : undefined;
    const visibility =
      prefix === "policy" || prefix === "resource"
        ? (policyVisibility.get(slug ?? "") ?? "private")
        : prefix === "topic" || (prefix === "section" && second === "topic")
          ? (topicVisibility.get(slug ?? "") ?? "private")
          : (projectVisibility.get(slug ?? "") ?? "private");
    return {
      ...document,
      route: playbookHref(document.route, document.section_id),
      visibility,
    } as PlaybookAdminSearchDocument;
  });

  return {
    public: publicNormalized,
    admin: {
      catalog: adminCatalog,
      search: { generated_at: generatedAt, documents: adminDocuments },
    },
  };
}

export function projectPlaybookPublicSnapshot(
  snapshot: PlaybookSourceSnapshot,
  options: PlaybookProjectionOptions = {}
): PlaybookNormalizedSnapshot {
  return projectPlaybookSourceSnapshot(snapshot, options).public;
}
