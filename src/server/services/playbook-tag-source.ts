import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parsePlaybookDocumentText } from "@/lib/playbook/authoring";
import { readPublicArchive } from "@/lib/playbook/bundle";
import { validatePlaybookEdition } from "@/lib/playbook/cache";
import { decodeUtf8, parseJson, parseManifest } from "@/lib/playbook/manifest";
import { assertPublicCatalog } from "@/lib/playbook/schema";
import type { PlaybookSourceObject } from "@/lib/playbook/source-snapshot";
import {
  PlaybookActionStore,
  type PlaybookDraftRecord,
} from "@/server/services/playbook-action-store";
import {
  listPlaybookContentObjects,
  type PlaybookContentObjectRecord,
} from "@/server/services/playbook-content-store";
import { getPlaybookSnapshotStore } from "@/server/services/playbook-snapshot-store";

/** The tag declarations a Playbook object contributes to the shared tag set. */
export interface PlaybookTagTopicDeclaration {
  slug: string;
  categories: string[];
  /** Display title from the adopted public catalog, when available. */
  title?: string;
  description?: string;
}

export interface PlaybookTagProjectDeclaration {
  slug: string;
  tags: string[];
  /** Display name from the adopted public catalog, when available. */
  name?: string;
  description?: string;
}

export interface PlaybookTagDeclarations {
  /** Topic catalog categories, one entry per public or private topic. */
  topics: PlaybookTagTopicDeclaration[];
  /** Project record `insights.tags`, one entry per project. */
  projects: PlaybookTagProjectDeclaration[];
}

export interface PlaybookTagSourceOptions {
  /**
   * Include private objects. Public projections pass `false`; administrator
   * recommendations pass `true` so unpublished work is also offered.
   */
  includePrivate: boolean;
  /** Include unsaved drafts when the caller can read them (administrator). */
  includeDrafts?: boolean;
  /** Throw on read/parse failures instead of returning an empty declaration set. */
  strict?: boolean;
}

function readTopicCategories(frontmatter: Record<string, unknown>): string[] {
  const value = frontmatter.catalog_categories;
  const raw = Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : typeof value === "string"
      ? value.split(",")
      : [];
  const seen = new Set<string>();
  const categories: string[] = [];
  for (const entry of raw) {
    const category = entry.trim();
    if (category && !seen.has(category)) {
      seen.add(category);
      categories.push(category);
    }
  }
  return categories;
}

function readProjectTags(record: Record<string, unknown>): string[] {
  const insights = record.insights;
  if (!insights || typeof insights !== "object" || Array.isArray(insights)) return [];
  const tags = (insights as Record<string, unknown>).tags;
  if (!Array.isArray(tags)) return [];
  return tags.filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "");
}

function readVisibility(frontmatter: Record<string, unknown>): "public" | "private" | null {
  const value = frontmatter.catalog_visibility;
  return value === "public" || value === "private" ? value : null;
}

function pushObject(declarations: PlaybookTagDeclarations, object: PlaybookSourceObject) {
  if (object.kind === "topic") {
    const categories = readTopicCategories(object.frontmatter);
    if (categories.length > 0) declarations.topics.push({ slug: object.slug, categories });
  } else if (object.kind === "project") {
    const tags = readProjectTags(object.recordMetadata);
    if (tags.length > 0) declarations.projects.push({ slug: object.slug, tags });
  }
}

function pushCatalogDeclarations(
  declarations: PlaybookTagDeclarations,
  catalog: {
    topics: Array<{
      slug: string;
      categories: string[];
      token?: string;
      description?: string | null;
    }>;
    projects: Array<{
      slug: string;
      tags: string[];
      name?: string;
      description?: string | null;
    }>;
  }
) {
  for (const topic of catalog.topics) {
    if (topic.categories.length > 0)
      declarations.topics.push({
        slug: topic.slug,
        categories: topic.categories,
        ...(topic.token ? { title: topic.token } : {}),
        ...(topic.description ? { description: topic.description } : {}),
      });
  }
  for (const project of catalog.projects) {
    if (project.tags.length > 0)
      declarations.projects.push({
        slug: project.slug,
        tags: project.tags,
        ...(project.name ? { name: project.name } : {}),
        ...(project.description ? { description: project.description } : {}),
      });
  }
}

type DraftTagDeclarations =
  | { kind: "topic"; visibility: "public" | "private" | null; categories: string[] }
  | { kind: "project"; visibility: "public" | "private" | null; tags: string[] };

function readDraftDeclarations(
  draft: PlaybookDraftRecord,
  strict = false
): DraftTagDeclarations | null {
  const decode = (data: string) =>
    new TextDecoder().decode(Uint8Array.from(Buffer.from(data, "base64")));
  try {
    if (draft.kind === "topic") {
      const document = draft.files.find((file) => /\/TOPIC\.md$/u.test(file.path));
      if (!document) return null;
      const { frontmatter } = parsePlaybookDocumentText(decode(document.data));
      return {
        kind: "topic",
        visibility: readVisibility(frontmatter),
        categories: readTopicCategories(frontmatter),
      };
    }
    if (draft.kind === "project") {
      const record = draft.files.find((file) => /\/data\/projects\/[^/]+\.json$/u.test(file.path));
      if (!record) return null;
      const parsed = JSON.parse(decode(record.data)) as Record<string, unknown>;
      const document = draft.files.find((file) => /\/projects\/[^/]+\.md$/u.test(file.path));
      const frontmatter = document
        ? parsePlaybookDocumentText(decode(document.data)).frontmatter
        : {};
      return {
        kind: "project",
        visibility: readVisibility(parsed) ?? readVisibility(frontmatter),
        tags: readProjectTags(parsed),
      };
    }
  } catch (error) {
    if (strict) throw error;
    return null;
  }
  return null;
}

/**
 * Derive the Playbook side of the shared tag collection from the content
 * library. Tags are metadata-only: topic `catalog_categories` and project
 * record `insights.tags`. The project body's Taxonomy section is never parsed.
 */
export function readPlaybookTagDeclarations(
  options: PlaybookTagSourceOptions
): PlaybookTagDeclarations {
  const declarations: PlaybookTagDeclarations = { topics: [], projects: [] };
  let objects: PlaybookContentObjectRecord[];
  let store: ReturnType<typeof getPlaybookSnapshotStore>;
  try {
    store = getPlaybookSnapshotStore();
    objects = listPlaybookContentObjects();
  } catch (error) {
    if (options.strict) throw error;
    return declarations;
  }
  // Seed/new databases may only have the shipped public edition and no source
  // content library yet. Fall back to that catalog so administrator reads
  // still see the same Playbook tag identities; rename rejects catalog-only
  // objects because no source draft can be generated.
  if (objects.length === 0) {
    try {
      const catalog = store.getCurrent()?.catalog.snapshot ?? readStaticPlaybookCatalogSnapshot();
      if (catalog) pushCatalogDeclarations(declarations, catalog);
    } catch (error) {
      if (options.strict) throw error;
    }
  }
  for (const record of objects) {
    if (!options.includePrivate && record.object.visibility !== "public") continue;
    pushObject(declarations, record.object);
  }

  if (!options.includeDrafts) return declarations;
  let drafts: PlaybookDraftRecord[];
  try {
    drafts = new PlaybookActionStore().listDrafts();
  } catch (error) {
    if (options.strict) throw error;
    return declarations;
  }
  for (const draft of drafts) {
    if (draft.operation === "delete") continue;
    const parsed = readDraftDeclarations(draft, options.strict);
    if (!parsed) continue;
    if (!options.includePrivate && parsed.visibility !== "public") continue;
    if (parsed.kind === "topic") {
      if (parsed.categories.length === 0) continue;
      declarations.topics.push({ slug: draft.slug, categories: parsed.categories });
    } else {
      if (parsed.tags.length === 0) continue;
      declarations.projects.push({ slug: draft.slug, tags: parsed.tags });
    }
  }
  return declarations;
}

/**
 * Public tag declarations come from the adopted public projection, so tag
 * summaries, timeline, and Playbook pages always describe the same edition.
 */
export function readPublicPlaybookTagDeclarations(): PlaybookTagDeclarations {
  const declarations: PlaybookTagDeclarations = { topics: [], projects: [] };
  let catalog: ReturnType<typeof assertPublicCatalog>["snapshot"] | null = null;
  try {
    catalog = getPlaybookSnapshotStore().getCurrent()?.catalog.snapshot ?? null;
  } catch {
    // Public tag reads degrade to the static Playbook bundle/seed when the
    // database snapshot is unavailable or malformed.
  }
  catalog ??= readStaticPlaybookCatalogSnapshot();
  if (!catalog) return declarations;
  pushCatalogDeclarations(declarations, catalog);
  return declarations;
}

function readStaticPlaybookCatalogSnapshot():
  | ReturnType<typeof assertPublicCatalog>["snapshot"]
  | null {
  const bundleDir = process.env.PLAYBOOK_BUNDLE_DIR?.trim();
  if (bundleDir) {
    try {
      const root = resolve(bundleDir);
      const manifest = parseManifest(
        parseJson(
          decodeUtf8(readFileSync(join(root, "playbook-public-manifest.json")), "Public manifest")
        )
      );
      const archive = readFileSync(join(root, manifest.bundle.name));
      const raw = readPublicArchive(archive, manifest).get("catalog.json");
      if (raw) {
        return assertPublicCatalog(parseJson(decodeUtf8(raw, "Public catalog")), {
          stripInternalMetadata: true,
        }).snapshot;
      }
    } catch {
      // Fall through to a prepared edition seed when a bundle is incomplete.
    }
  }
  const editionPath = resolve(
    process.env.PLAYBOOK_EDITION_INPUT_PATH ||
      process.env.PLAYBOOK_SEED_PATH ||
      "site/generated/playbook-edition.json"
  );
  try {
    const edition = validatePlaybookEdition(
      parseJson(readFileSync(editionPath, "utf8")),
      undefined,
      { stripInternalMetadata: true }
    );
    return edition.catalog.snapshot;
  } catch {
    return null;
  }
}
