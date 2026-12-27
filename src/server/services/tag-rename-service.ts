/**
 * Tag identity rename.
 *
 * A tag identity is data-owned: `posts.tags` for posts, projects, and memos,
 * the `tags` metadata row (icon, description, group, counts), and the derived
 * search/tag projections. Renaming therefore rewrites the stored assignments
 * and moves the metadata row in one transaction. The project catalog is
 * build-time source, so a rename that would leave it inconsistent is rejected
 * instead of being applied partially.
 */
import { asc, eq } from "drizzle-orm";
import { clearSearchCache } from "@/lib/ai/search-cache";
import { buildCanonicalDocument } from "@/lib/content-repo/canonical";
import { db, initializeDB } from "@/lib/db";
import { playbookObjectKey } from "@/lib/playbook/authoring";
import { projectCatalog } from "@/lib/project-catalog";
import { memoClippings, type Post, posts, tags as tagsTable } from "@/lib/schema";
import { normalizeTagPath, normalizeTags } from "@/lib/tag-directory";
import { extractInlineTagDetails, rewriteInlineTags } from "@/lib/tag-parser";
import { storedAuthoredBody } from "@/server/clipping/store";
import { toContentRecord } from "./content-authority-writer";
import { PlaybookActionStore } from "./playbook-action-store";
import type { PlaybookActionErrorCode } from "./playbook-actions";
import { listPlaybookContentObjects } from "./playbook-content-store";
import { type PlaybookTagDeclarations, readPlaybookTagDeclarations } from "./playbook-tag-source";

export type TagRenameErrorCode = "NOT_FOUND" | "VALIDATION" | "CONFLICT" | "UPSTREAM_FAILED";

export class TagRenameError extends Error {
  readonly code: TagRenameErrorCode;
  readonly details?: unknown;

  constructor(code: TagRenameErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "TagRenameError";
    this.code = code;
    this.details = details;
  }
}

export interface TagRenameInput {
  from: string;
  to: string;
}

export interface TagRenameGroupSummary {
  key: string;
  title: string;
}

export interface TagRenameSkippedReference {
  tag: string;
  projects: string[];
}

export interface TagRenamePlaybookDraft {
  kind: "topic" | "project";
  slug: string;
}

export interface TagRenamePlaybookSummary {
  /** Playbook topic slugs whose catalog_categories include the renamed tag. */
  topics: string[];
  /** Playbook project slugs whose record insights.tags include the renamed tag. */
  projects: string[];
  /** Drafts generated for affected objects; no object is published automatically. */
  draftsCreated: TagRenamePlaybookDraft[];
}

export interface TagRenameSummary {
  from: string;
  to: string;
  /** Content rows whose stored tag assignments changed. */
  contentRows: number;
  /** `tags` metadata rows moved to the new identity. */
  tagRows: number;
  /** Groups that gained the renamed identity through the moved metadata row. */
  groups: TagRenameGroupSummary[];
  /** Code-defined references the rename left untouched; always empty on success. */
  skippedCodeDefined: TagRenameSkippedReference[];
  /** Playbook content affected by the rename; drafts are generated, never published. */
  playbook: TagRenamePlaybookSummary;
}

type RenameFn = (tag: string) => string | null;

/**
 * Exact identity and descendants move together: `from` becomes `to`, and
 * `from/...` becomes `to/...`. Unrelated tags keep their value.
 */
function renameInSubtree(tag: string, from: string, to: string): string | null {
  if (tag === from) return to;
  if (tag.startsWith(`${from}/`)) return `${to}${tag.slice(from.length)}`;
  return null;
}

function mappedTags(tags: string[], rename: RenameFn): { changed: boolean; tags: string[] } {
  const next: string[] = [];
  const seen = new Set<string>();
  let changed = false;
  for (const tag of tags) {
    const mapped = rename(tag);
    const value = mapped ?? tag;
    if (mapped !== null && mapped !== tag) changed = true;
    if (seen.has(value)) continue;
    seen.add(value);
    next.push(value);
  }
  return { changed, tags: next };
}

function metadataTagsChanged(metadata: string | null, rename: RenameFn): string[] | null {
  if (!metadata) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(metadata);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.tags)) return null;
  // Stored projections may still hold non-canonical forms (`#Tools`, padded
  // segments, NFD). Normalize before matching so the rename cannot leave the
  // metadata row pointing at the old identity.
  const current = normalizeTags(record.tags);
  if (current.length === 0) return null;
  const { changed, tags } = mappedTags(current, rename);
  return changed ? tags : null;
}

function patchMetadataTags(metadata: string | null, tags: string[]): string {
  const record: Record<string, unknown> = {};
  if (metadata) {
    try {
      const parsed: unknown = JSON.parse(metadata);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        Object.assign(record, parsed);
      }
    } catch {
      /* Rebuildable projection; the caller only needs the tag list patched. */
    }
  }
  record.tags = tags;
  return JSON.stringify(record);
}

/** `metadata.content` 是作者原稿；改名同步改写它，其余字段保持不动。 */
function patchMetadataContent(metadata: string | null, content: string): string {
  const record: Record<string, unknown> = {};
  if (metadata) {
    try {
      const parsed: unknown = JSON.parse(metadata);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        Object.assign(record, parsed);
      }
    } catch {
      /* Rebuildable projection; the caller only needs the body patched. */
    }
  }
  record.content = content;
  return JSON.stringify(record);
}

function hasAuthoredContent(metadata: string | null): boolean {
  if (!metadata) return false;
  try {
    const parsed: unknown = JSON.parse(metadata);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    return typeof (parsed as { content?: unknown }).content === "string";
  } catch {
    return false;
  }
}

function playbookReferences(
  from: string,
  declarations: PlaybookTagDeclarations
): { topics: string[]; projects: string[] } {
  const topics = Array.from(
    new Set(
      declarations.topics
        .filter((topic) => topic.categories.some((category) => inSubtree(category, from)))
        .map((topic) => topic.slug)
    )
  );
  const projects = Array.from(
    new Set(
      declarations.projects
        .filter((project) => project.tags.some((tag) => inSubtree(tag, from)))
        .map((project) => project.slug)
    )
  );
  return { topics, projects };
}

function inSubtree(tag: string, from: string): boolean {
  const path = normalizeTagPath(tag);
  return path === from || path.startsWith(`${from}/`);
}

/** Every identity owned by stored assignments, metadata rows, the project catalog, or Playbook content. */
function collectKnownIdentities(
  contentRows: Post[],
  tagIds: string[],
  playbook: PlaybookTagDeclarations
): Set<string> {
  const identities = new Set<string>();
  const add = (value: string) => {
    const path = normalizeTagPath(value);
    if (!path) return;
    const segments = path.split("/");
    for (let length = 1; length <= segments.length; length += 1) {
      identities.add(segments.slice(0, length).join("/"));
    }
  };
  for (const row of contentRows) for (const tag of normalizeTags(row.tags)) add(tag);
  for (const id of tagIds) add(id);
  for (const project of projectCatalog) {
    for (const tag of project.techTags) add(tag);
    for (const tag of project.featuredTags ?? []) add(tag);
  }
  for (const topic of playbook.topics) for (const category of topic.categories) add(category);
  for (const project of playbook.projects) for (const tag of project.tags) add(tag);
  return identities;
}

function catalogReferences(from: string): TagRenameSkippedReference[] {
  const references = new Map<string, string[]>();
  const add = (tag: string, slug: string) => {
    const path = normalizeTagPath(tag);
    if (!path) return;
    if (path !== from && !path.startsWith(`${from}/`)) return;
    const projects = references.get(path) ?? [];
    if (!projects.includes(slug)) projects.push(slug);
    references.set(path, projects);
  };
  for (const project of projectCatalog) {
    for (const tag of project.techTags) add(tag, project.slug);
    for (const tag of project.featuredTags ?? []) add(tag, project.slug);
  }
  return [...references.entries()].map(([tag, projects]) => ({ tag, projects }));
}

function validatePaths(input: TagRenameInput): { from: string; to: string } {
  const from = normalizeTagPath(input.from);
  const to = normalizeTagPath(input.to);
  if (!from || !to) {
    throw new TagRenameError("VALIDATION", "Tag paths must not be empty");
  }
  if (from === to) {
    throw new TagRenameError("VALIDATION", "Source and target tags must differ");
  }
  if (to.startsWith(`${from}/`)) {
    throw new TagRenameError("VALIDATION", "Target tag cannot be a descendant of the source tag");
  }
  return { from, to };
}

interface BlogRenameInputs {
  contentRows: Post[];
  metadataRows: Array<typeof tagsTable.$inferSelect>;
  clippingTargets: Map<string, string>;
}

interface BlogRenamePlan {
  contentUpdates: Array<{
    id: string;
    tags?: string;
    metadata?: string;
    body?: string;
    contentHash?: string;
    lastModified: number;
  }>;
  tagMoves: Array<{
    oldId: string;
    nextId: string;
    row: typeof tagsTable.$inferSelect;
  }>;
  groups: Map<string, TagRenameGroupSummary>;
}

async function readBlogRenameInputs(): Promise<BlogRenameInputs> {
  const contentRows = await db.select().from(posts).orderBy(asc(posts.id));
  const metadataRows = await db.select().from(tagsTable).orderBy(asc(tagsTable.id));
  const clippingTargets = new Map(
    (
      await db
        .select({ memoId: memoClippings.memoId, targetUrl: memoClippings.targetUrl })
        .from(memoClippings)
    )
      .filter((row) => Boolean(row.targetUrl))
      .map((row) => [row.memoId, row.targetUrl as string])
  );
  return { contentRows, metadataRows, clippingTargets };
}

function buildBlogRenamePlan(
  inputs: BlogRenameInputs,
  rename: RenameFn,
  from: string,
  to: string,
  inlineWritable: boolean,
  now: number
): BlogRenamePlan {
  const contentUpdates: BlogRenamePlan["contentUpdates"] = [];
  for (const row of inputs.contentRows) {
    const currentTags = normalizeTags(row.tags);
    const nextTags = mappedTags(currentTags, rename);
    const nextMetadataTags = metadataTagsChanged(row.metadata, rename);
    // 正文拥有自己解析出的标签：改名不同步改写正文，下一次保存就会把旧身份解析回存储值。
    const authored = row.type === "memo" ? storedAuthoredBody(row) : (row.body ?? "");
    const nextAuthored =
      row.type === "memo"
        ? rewriteInlineTags(authored, (name) => rename(normalizeTagPath(name)))
        : authored;
    const authoredChanged = nextAuthored !== authored;
    if (authoredChanged && !inlineWritable) {
      throw new TagRenameError(
        "VALIDATION",
        `Target tag cannot be written as an inline tag: #${to}`
      );
    }
    if (!nextTags.changed && !nextMetadataTags && !authoredChanged) continue;

    const tags = JSON.stringify(nextTags.tags);
    let metadata = nextMetadataTags ? patchMetadataTags(row.metadata, nextMetadataTags) : null;
    if (authoredChanged && hasAuthoredContent(row.metadata)) {
      metadata = patchMetadataContent(metadata ?? row.metadata, nextAuthored);
    }
    // 只写作者原稿：剪藏行的 `posts.body` 是阅读投影，等下一次投影重建。
    const body = authoredChanged && (row.body ?? "") === authored ? nextAuthored : null;
    const patch: BlogRenamePlan["contentUpdates"][number] = {
      id: row.id,
      lastModified: now,
      ...(nextTags.changed ? { tags } : {}),
      ...(metadata ? { metadata } : {}),
      ...(body !== null ? { body } : {}),
    };
    if (row.type === "post" || row.type === "memo") {
      const clipping = row.type === "memo" ? (inputs.clippingTargets.get(row.id) ?? null) : null;
      const record = toContentRecord({
        ...row,
        body: body ?? row.body,
        tags: nextTags.changed ? tags : row.tags,
        metadata: metadata ?? row.metadata,
      });
      patch.contentHash = buildCanonicalDocument(record, {
        clipping: clipping ? { targetUrl: clipping } : null,
      }).contentHash;
    }
    contentUpdates.push(patch);
  }

  const tagMoves = inputs.metadataRows
    .map((row) => ({ row, path: normalizeTagPath(row.id) }))
    .filter(({ path }) => path === from || path.startsWith(`${from}/`))
    .map(({ row, path }) => ({
      oldId: row.id,
      nextId: `${to}${path.slice(from.length)}`,
      row,
    }));

  const groups = new Map<string, TagRenameGroupSummary>();
  for (const move of tagMoves) {
    const key = move.row.categoryKey;
    if (!key) continue;
    groups.set(key, { key, title: move.row.categoryTitle ?? key });
  }
  return { contentUpdates, tagMoves, groups };
}

function playbookDeclarationsSignature(declarations: PlaybookTagDeclarations): string {
  const topics = [...declarations.topics]
    .map((topic) => ({ slug: topic.slug, categories: [...topic.categories].sort() }))
    .sort((left, right) => left.slug.localeCompare(right.slug));
  const projects = [...declarations.projects]
    .map((project) => ({ slug: project.slug, tags: [...project.tags].sort() }))
    .sort((left, right) => left.slug.localeCompare(right.slug));
  return JSON.stringify({ topics, projects });
}

let renameChain: Promise<unknown> = Promise.resolve();

/**
 * Rename one tag identity and its descendants across every data-owned
 * reference. Throws `TagRenameError` before writing when the identity is
 * unknown, the target already exists, or the project catalog owns the tag.
 */
export async function renameTagIdentity(input: TagRenameInput): Promise<TagRenameSummary> {
  const run = renameChain.then(
    () => renameTagIdentityUnlocked(input),
    () => renameTagIdentityUnlocked(input)
  );
  renameChain = run.catch(() => undefined);
  return run;
}

async function renameTagIdentityUnlocked(input: TagRenameInput): Promise<TagRenameSummary> {
  await initializeDB();
  const { from, to } = validatePaths(input);

  const initialInputs = await readBlogRenameInputs();
  const playbookDeclarations = readPlaybookTagDeclarations({
    includePrivate: true,
    includeDrafts: true,
    strict: true,
  });
  const playbookBaseDeclarations = readPlaybookTagDeclarations({
    includePrivate: true,
    includeDrafts: false,
    strict: true,
  });
  const playbookObjects = listPlaybookContentObjects();
  const knownIdentities = collectKnownIdentities(
    initialInputs.contentRows,
    initialInputs.metadataRows.map((row) => row.id),
    playbookDeclarations
  );
  if (!knownIdentities.has(from)) {
    throw new TagRenameError("NOT_FOUND", `Unknown tag: ${from}`);
  }
  if (knownIdentities.has(to)) {
    throw new TagRenameError("CONFLICT", `Target tag already exists: ${to}`, { tag: to });
  }
  const playbook = playbookReferences(from, playbookDeclarations);
  const draftStore = new PlaybookActionStore();
  const playbookDraftConflicts: TagRenamePlaybookDraft[] = [];
  for (const slug of playbook.topics) {
    if (draftStore.findDraft("topic", slug)) playbookDraftConflicts.push({ kind: "topic", slug });
  }
  for (const slug of playbook.projects) {
    if (draftStore.findDraft("project", slug))
      playbookDraftConflicts.push({ kind: "project", slug });
  }
  if (playbookDraftConflicts.length > 0) {
    throw new TagRenameError(
      "CONFLICT",
      "Playbook objects affected by this rename already have unsaved drafts. Resolve them before renaming.",
      {
        playbook: {
          topics: playbook.topics,
          projects: playbook.projects,
          draftConflicts: playbookDraftConflicts,
        },
      }
    );
  }
  const codeDefined = catalogReferences(from);
  if (codeDefined.length > 0) {
    const tags = codeDefined.map((reference) => reference.tag).join(", ");
    throw new TagRenameError(
      "CONFLICT",
      `The project catalog defines ${tags} as build-time source. Update src/lib/project-catalog.ts in code instead of renaming this tag at runtime.`,
      { references: codeDefined }
    );
  }
  if (
    (playbook.topics.length > 0 || playbook.projects.length > 0) &&
    playbookObjects.length === 0
  ) {
    throw new TagRenameError(
      "CONFLICT",
      "Playbook tags come from the shipped catalog without a source content library. Sync the Playbook source library before renaming Playbook tags.",
      {
        playbook: {
          topics: playbook.topics,
          projects: playbook.projects,
        },
      }
    );
  }

  const rename: RenameFn = (tag) => renameInSubtree(tag, from, to);
  // 内联语法解析不了的目标（`#Node.js`、`#C++`）会在下一次保存时被截断成
  // `Node`、`C` 并被写回存储值，因此只要正文真的写了来源标签就直接拒绝。
  const inlineWritable = extractInlineTagDetails(`#${to}`)[0]?.name === to;
  const now = Date.now();
  let plan = buildBlogRenamePlan(initialInputs, rename, from, to, inlineWritable, now);

  // Playbook drafts are prepared before the blog transaction so a failed
  // Playbook update aborts before any blog row changes.
  const playbookDrafts = await createPlaybookRenameDrafts(
    playbook,
    rename,
    playbookDeclarations,
    playbookObjects
  );

  // Playbook draft creation awaits; re-read and recompute blog state so a
  // concurrent post/memo/tag edit is not overwritten by the earlier snapshot.
  try {
    const finalInputs = await readBlogRenameInputs();
    const finalKnownIdentities = collectKnownIdentities(
      finalInputs.contentRows,
      finalInputs.metadataRows.map((row) => row.id),
      playbookDeclarations
    );
    if (!finalKnownIdentities.has(from)) {
      throw new TagRenameError("NOT_FOUND", `Unknown tag: ${from}`);
    }
    if (finalKnownIdentities.has(to)) {
      throw new TagRenameError("CONFLICT", `Target tag already exists: ${to}`, { tag: to });
    }
    const currentPlaybookBase = readPlaybookTagDeclarations({
      includePrivate: true,
      includeDrafts: false,
      strict: true,
    });
    if (
      playbookDeclarationsSignature(playbookBaseDeclarations) !==
      playbookDeclarationsSignature(currentPlaybookBase)
    ) {
      throw new TagRenameError(
        "CONFLICT",
        "Playbook content changed during the rename; retry with the latest edition."
      );
    }
    plan = buildBlogRenamePlan(finalInputs, rename, from, to, inlineWritable, now);
  } catch (error) {
    deletePlaybookDrafts(playbookDrafts.keys);
    throw error;
  }

  // Content assignments first, then the metadata identity. Any failure rolls
  // back both, so readers never observe a half-renamed tag.
  try {
    db.transaction((tx) => {
      for (const update of plan.contentUpdates) {
        tx.update(posts)
          .set({
            ...(update.tags !== undefined ? { tags: update.tags } : {}),
            ...(update.metadata !== undefined ? { metadata: update.metadata } : {}),
            ...(update.body !== undefined ? { body: update.body } : {}),
            ...(update.contentHash !== undefined ? { contentHash: update.contentHash } : {}),
            lastModified: update.lastModified,
          })
          .where(eq(posts.id, update.id))
          .run();
      }
      for (const move of plan.tagMoves) {
        tx.insert(tagsTable)
          .values({
            id: move.nextId,
            categoryKey: move.row.categoryKey,
            categoryTitle: move.row.categoryTitle,
            icon: move.row.icon,
            description: move.row.description,
            postCount: move.row.postCount,
            memoCount: move.row.memoCount,
            createdAt: move.row.createdAt,
            updatedAt: Math.floor(now / 1000),
          })
          .run();
        tx.delete(tagsTable).where(eq(tagsTable.id, move.oldId)).run();
      }
    });
  } catch (error) {
    deletePlaybookDrafts(playbookDrafts.keys);
    throw error;
  }

  // Same projection refresh as every content write: the SQLite triggers queue
  // the search index, and the AI/query cache must not serve stale identities.
  clearSearchCache();

  return {
    from,
    to,
    contentRows: plan.contentUpdates.length,
    tagRows: plan.tagMoves.length,
    groups: [...plan.groups.values()].sort((left, right) => left.key.localeCompare(right.key)),
    skippedCodeDefined: [],
    playbook: {
      topics: playbook.topics,
      projects: playbook.projects,
      draftsCreated: playbookDrafts.created,
    },
  };
}

function deletePlaybookDrafts(keys: string[]) {
  if (keys.length === 0) return;
  const store = new PlaybookActionStore();
  for (const key of keys) {
    try {
      const draft = store.getDraft(key);
      if (draft?.actor !== "tag-rename" || draft?.source !== "admin") continue;
      store.deleteDraft(key);
    } catch {
      /* Best effort cleanup; the rename has already failed. */
    }
  }
}

function tagRenameErrorCodeForPlaybook(code: PlaybookActionErrorCode): TagRenameErrorCode {
  switch (code) {
    case "validation":
      return "VALIDATION";
    case "not-found":
      return "NOT_FOUND";
    case "base-conflict":
      return "CONFLICT";
    case "upstream":
    case "unconfigured":
    case "unavailable":
      return "UPSTREAM_FAILED";
  }
}

/** Generate Playbook drafts for the affected objects; never publish them. */
async function createPlaybookRenameDrafts(
  playbook: { topics: string[]; projects: string[] },
  rename: RenameFn,
  declarations: PlaybookTagDeclarations,
  playbookObjects: ReturnType<typeof listPlaybookContentObjects>
): Promise<{ created: TagRenamePlaybookDraft[]; keys: string[] }> {
  const created: TagRenamePlaybookDraft[] = [];
  const keys: string[] = [];
  if (playbook.topics.length === 0 && playbook.projects.length === 0) return { created, keys };
  const { getPlaybookActionService } = await import("./playbook-actions");
  const service = getPlaybookActionService();
  const actor = { id: "tag-rename", source: "admin" as const };
  const remap = (tags: string[]) =>
    tags.map((tag) => {
      const mapped = rename(normalizeTagPath(tag));
      return mapped ?? tag;
    });
  const topicBySlug = new Map(declarations.topics.map((topic) => [topic.slug, topic.categories]));
  const projectBySlug = new Map(
    declarations.projects.map((project) => [project.slug, project.tags])
  );
  const recordBySlug = new Map(
    playbookObjects.flatMap((record) =>
      record.object.kind === "project"
        ? [[record.object.slug, record.object.recordMetadata] as const]
        : []
    )
  );
  type DraftPlan =
    | { kind: "topic"; slug: string; categories: string[] }
    | { kind: "project"; slug: string; insights: Record<string, unknown> };
  const plans: DraftPlan[] = [];
  for (const slug of playbook.topics) {
    const categories = topicBySlug.get(slug);
    if (!categories)
      throw new TagRenameError("CONFLICT", `Playbook topic metadata is unavailable: ${slug}`);
    plans.push({ kind: "topic", slug, categories: remap(categories) });
  }
  for (const slug of playbook.projects) {
    const tags = projectBySlug.get(slug);
    if (!tags)
      throw new TagRenameError("CONFLICT", `Playbook project metadata is unavailable: ${slug}`);
    const record = recordBySlug.get(slug);
    if (!record)
      throw new TagRenameError("CONFLICT", `Playbook project record is unavailable: ${slug}`);
    const existingInsights = record.insights;
    if (
      existingInsights !== undefined &&
      (typeof existingInsights !== "object" ||
        existingInsights === null ||
        Array.isArray(existingInsights))
    )
      throw new TagRenameError("CONFLICT", `Playbook project insights are malformed: ${slug}`);
    plans.push({
      kind: "project",
      slug,
      insights: {
        ...((existingInsights as Record<string, unknown> | undefined) ?? {}),
        tags: remap(tags),
      },
    });
  }
  try {
    for (const plan of plans) {
      const expectedKey = playbookObjectKey(plan.kind, plan.slug);
      const store = new PlaybookActionStore();
      try {
        const result =
          plan.kind === "topic"
            ? await service.update({
                actor,
                kind: "topic",
                slug: plan.slug,
                frontmatter: { catalog_categories: plan.categories },
                requireNoDraft: true,
              })
            : await service.update({
                actor,
                kind: "project",
                slug: plan.slug,
                record: { insights: plan.insights },
                requireNoDraft: true,
              });
        if (!result.ok) {
          throw new TagRenameError(
            tagRenameErrorCodeForPlaybook(result.error.code),
            result.error.message,
            {
              playbook: {
                topics: playbook.topics,
                projects: playbook.projects,
                failed: { kind: plan.kind, slug: plan.slug },
                error: result.error,
              },
            }
          );
        }
        keys.push(result.value.key);
        created.push({ kind: plan.kind, slug: plan.slug });
      } catch (error) {
        const draft = store.getDraft(expectedKey);
        if (draft && draft.actor === actor.id && draft.source === actor.source) {
          keys.push(expectedKey);
        }
        throw error;
      }
    }
  } catch (error) {
    deletePlaybookDrafts(keys);
    throw error;
  }
  return { created, keys };
}
