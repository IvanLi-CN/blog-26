import { randomUUID } from "node:crypto";
import {
  ContentRepoError,
  type ContentRepoTransport,
  type ContentRepoTreeEntry,
  createContentRepoTransport,
} from "@/lib/content-repo/github";
import {
  decodeBase64,
  decodeOptionalText,
  describePlaybookResource,
  encodeBase64,
  formatPlaybookDocument,
  isPlaybookObjectKind,
  isPlaybookSlug,
  PLAYBOOK_MAX_RESOURCE_BYTES,
  PLAYBOOK_MAX_RESOURCE_COUNT,
  type PlaybookObjectKind,
  type PlaybookResourceKind,
  parsePlaybookDocumentText,
  playbookObjectKey,
  playbookObjectPaths,
  replacePlaybookBody,
  replacePlaybookFrontmatter,
  sha256Hex,
  updatePlaybookFrontmatter,
  validatePlaybookCandidateFiles,
} from "@/lib/playbook/authoring";
import { readPlaybookGitHubSourceConfig } from "@/lib/playbook/github-source";
import {
  mergePlaybookFiles,
  type PlaybookMergeConflict,
  type PlaybookMergeResolution,
} from "@/lib/playbook/merge";
import type { PlaybookAdministratorProjection } from "@/lib/playbook/projection";
import {
  createPlaybookSourceSnapshotCache,
  isPlaybookSourceAbort,
  loadPlaybookSourceSnapshot,
  type PlaybookSourceControl,
  type PlaybookSourceObject,
  type PlaybookSourceSnapshot,
  type PlaybookSourceSnapshotConfig,
  type PlaybookSourceTopic,
} from "@/lib/playbook/source-snapshot";
import { computePlaybookSourceSnapshotIdentity } from "@/lib/playbook/source-snapshot-codec";
import {
  createPlaybookSourceSnapshotTransport,
  type PlaybookSourceSnapshotTransport,
} from "@/lib/playbook/source-snapshot-transport";
import type { PlaybookNormalizedSnapshot, PlaybookPolicySkillDetail } from "@/lib/playbook/types";
import {
  type ContentRevisionChangeKind,
  type ContentRevisionContext,
  type ContentRevisionDomain,
  encodePlaybookRevisionFilesSync,
  type RevisionTx,
  recordPlaybookRevision,
  runContentWriteTransaction,
} from "./content-revision-service";
import {
  PlaybookActionStore,
  type PlaybookAuditRecord,
  type PlaybookBatchDetail,
  type PlaybookBatchItemRecord,
  type PlaybookBatchItemStatus,
  type PlaybookBatchStatus,
  type PlaybookDraftOperation,
  type PlaybookDraftRecord,
  type PlaybookDraftStatus,
  type PlaybookStoredFile,
} from "./playbook-action-store";
import { publishPlaybookContent } from "./playbook-content-publish";
import {
  buildPlaybookSourceSnapshotFromContent,
  writePlaybookSyncBaselines,
} from "./playbook-content-store";
import { type PlaybookDrift, readPlaybookDrift } from "./playbook-drift";
import {
  diffPlaybookContent,
  type PlaybookDiffResult,
  type PlaybookPullConflict,
  type PlaybookPullResult,
  pullPlaybookContent,
} from "./playbook-pull";
import {
  getPlaybookSnapshotStore,
  type PlaybookSnapshotSourceRevision,
} from "./playbook-snapshot-store";

export type PlaybookActionSource = "admin" | "mcp";

/**
 * Records the draft state a write replaced. Draft rows are written on the same
 * connection, so the revision insert joins the open transaction.
 */
function recordDraftRevision(
  tx: RevisionTx,
  input: {
    kind: PlaybookObjectKind;
    slug: string;
    files: Map<string, Uint8Array>;
    changeKind: ContentRevisionChangeKind;
    revision: ContentRevisionContext;
    createdAt: number;
  }
): void {
  const path = playbookObjectPaths(input.kind, input.slug).document;
  const document = input.files.get(path);
  recordPlaybookRevision(tx, {
    domain: `playbook_${input.kind}` as ContentRevisionDomain,
    object: {
      kind: input.kind,
      slug: input.slug,
      path,
      contentHash: document ? sha256Hex(document) : "",
      revision: 0,
    },
    files: encodePlaybookRevisionFilesSync(
      [...input.files].map(([path, bytes]) => ({ path, bytes }))
    ),
    changeKind: input.changeKind,
    actor: input.revision,
    createdAt: input.createdAt,
  });
}

export interface PlaybookActor {
  id: string;
  source: PlaybookActionSource;
}

export type PlaybookActionErrorCode =
  | "validation"
  | "not-found"
  | "base-conflict"
  | "upstream"
  | "unconfigured"
  | "unavailable";

/** The adopted Playbook version that admin browsing must share with public reads. */
export interface PlaybookEditionView {
  sourceRevision: PlaybookSnapshotSourceRevision;
  contentHash: string;
  catalog: PlaybookNormalizedSnapshot["catalog"];
  /** Administrator projection persisted with the same version; null for seed rows. */
  admin: PlaybookAdministratorProjection | null;
  /** Complete source library snapshot; null for seed rows. */
  sourceSnapshot: PlaybookSourceSnapshot | null;
  adoptedAt: number;
  checkedAt: number;
}

export type PlaybookEditionReader = () => Promise<PlaybookEditionView | null>;

async function readAdoptedEdition(): Promise<PlaybookEditionView | null> {
  const current = getPlaybookSnapshotStore().getCurrent();
  if (!current) return null;
  return {
    sourceRevision: current.sourceRevision,
    contentHash: current.contentHash,
    catalog: current.catalog,
    admin: current.admin,
    sourceSnapshot: current.sourceSnapshot,
    adoptedAt: current.adoptedAt,
    checkedAt: current.checkedAt,
  };
}

export interface PlaybookActionError {
  code: PlaybookActionErrorCode;
  message: string;
  path?: string;
  blockers?: string[];
  conflicts?: PlaybookMergeConflict[];
}

export type PlaybookActionResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: PlaybookActionError };

export interface PlaybookWriteTransport {
  resolveHead?(): Promise<{ commit: string; tree: string }>;
  createBlob(bytes: Uint8Array): Promise<string>;
  createTree(baseTree: string, entries: ContentRepoTreeEntry[]): Promise<string>;
  createCommit(input: { message: string; tree: string; parents: string[] }): Promise<string>;
  updateRef(commit: string): Promise<string>;
}

export interface PlaybookActionServiceOptions {
  config: PlaybookSourceSnapshotConfig;
  sourceTransport: PlaybookSourceSnapshotTransport | null;
  writeTransport: PlaybookWriteTransport | null;
  /** Mirror after publish without blocking the response. */
  asyncMirror?: boolean;
  store?: PlaybookActionStore;
  clock?: { now(): Date };
  generateId?: () => string;
  /** Adopted-version reader; defaults to the persisted Playbook version store. */
  edition?: PlaybookEditionReader;
}

export interface PlaybookFileView {
  path: string;
  size: number;
  sha256: string;
  text: string | null;
  base64: string | null;
}

export interface PlaybookDraftView {
  key: string;
  kind: string;
  slug: string;
  effectiveSlug: string;
  operation: PlaybookDraftOperation;
  targetSlug: string | null;
  baseHash: string | null;
  baseCommit: string | null;
  status: PlaybookDraftStatus;
  commit: string | null;
  pushedHash: string | null;
  error: string | null;
  actor: string;
  source: string;
  updatedAt: number;
}

export interface PlaybookObjectSummary {
  key: string;
  kind: PlaybookObjectKind;
  slug: string;
  path: string;
  visibility: "public" | "private" | "unknown";
  baseHash: string | null;
  baseCommit: string | null;
  draft: PlaybookDraftView | null;
}

export interface PlaybookObjectDetail extends PlaybookObjectSummary {
  source: {
    commit: string;
    frontmatter: Record<string, unknown>;
    body: string;
    record: Record<string, unknown> | null;
    files: PlaybookFileView[];
    resources: PlaybookResourceView[];
  } | null;
  draftFiles: PlaybookFileView[] | null;
  /** Source document text, or draft document text when a draft exists. */
  documentText: string | null;
  sourceDocumentText: string | null;
  draftDocumentText: string | null;
}

export interface PlaybookPreviewSection {
  id: string;
  title: string;
  markdown: string;
}

export interface PlaybookPreviewDocument {
  title: string;
  description: string | null;
  preamble: string;
  sections: PlaybookPreviewSection[];
  resources: Array<{ path: string; text: string | null }>;
}

export interface PlaybookDraftPreview {
  title: string;
  markdown: string;
  visibility: "public" | "private" | "unknown";
  updatedAt: number;
}

export interface PlaybookPreviewView {
  key: string;
  kind: PlaybookObjectKind;
  slug: string;
  visibility: "public" | "private" | "unknown";
  baseHash: string | null;
  baseCommit: string | null;
  /** Object as visitors see it through the current public projection. */
  public: PlaybookPreviewDocument | null;
  /** Object as administrators see it through the current full snapshot. */
  full: PlaybookPreviewDocument | null;
  publicError: string | null;
  draft: PlaybookDraftPreview | null;
}

export interface PlaybookResourceView {
  path: string;
  relativePath: string;
  mime: string;
  kind: PlaybookResourceKind;
  size: number;
  sha256: string;
  text: string | null;
  base64: string | null;
}

export interface PlaybookPublishObjectResult {
  key: string;
  kind: PlaybookObjectKind;
  slug: string;
  operation: PlaybookDraftOperation;
  status: PlaybookBatchItemStatus;
  baseHash: string | null;
  baseCommit: string | null;
  commit: string | null;
  hash: string | null;
  error: PlaybookActionError | null;
}

export interface PlaybookPublishResult {
  batchId: string;
  status: "published" | "invalid" | "conflict" | "failed";
  commit: string | null;
  objects: PlaybookPublishObjectResult[];
  error: PlaybookActionError | null;
}

export interface PlaybookPullActionResult {
  batchId: string;
  status: "unchanged" | "merged" | "conflict" | "failed";
  revision?: number;
  conflicts: PlaybookPullConflict[];
  error?: PlaybookActionError;
}

export interface PlaybookMirrorRetryResult {
  status: "mirrored" | "failed" | "unchanged" | "busy";
  mirrored: number;
  results: Array<{
    batchId: string;
    status: "mirrored" | "failed";
    commit: string | null;
    error?: string;
    errorCode?: PlaybookActionErrorCode;
  }>;
  message?: string;
}

export interface PlaybookPullInput {
  actor: PlaybookActor;
  objects?: Array<{
    kind: PlaybookObjectKind;
    slug: string;
    resolutions?: PlaybookMergeResolution[];
  }>;
  taskId?: string | null;
}

export interface PlaybookCommitPlan {
  upserts: Array<{ path: string; bytes: Uint8Array }>;
  deletes: string[];
  hashes: Map<string, string>;
  candidate: PlaybookSourceSnapshot;
}

export interface PlaybookStatusResult {
  drafts: PlaybookDraftView[];
  batches: PlaybookBatchDetail[];
  audits: PlaybookAuditRecord[];
  /** Pending or failed batches that still have a persisted mirror plan to retry. */
  mirrorRetryable: number;
  /** Error reported by the last persisted Playbook sync check. */
  sourceError: string | null;
  /** Adopted version identity; null when no version has been adopted. */
  adopted: {
    provider: string;
    repository: string;
    ref: string;
    commit: string;
    contentHash: string;
    adoptedAt: number;
    checkedAt: number;
  } | null;
  /** Upstream drift recorded by the last explicit check; never re-read on status. */
  drift: PlaybookDrift;
}

export interface PlaybookCreateInput {
  actor: PlaybookActor;
  kind: PlaybookObjectKind;
  slug: string;
  frontmatter?: Record<string, unknown>;
  body: string;
  record?: Record<string, unknown>;
  resources?: Array<{ path: string; text?: string; base64?: string }>;
}

export interface PlaybookObjectRef {
  actor: PlaybookActor;
  kind: PlaybookObjectKind;
  slug: string;
  baseHash?: string | null;
  baseCommit?: string | null;
}

export interface PlaybookUpdateInput extends PlaybookObjectRef {
  frontmatter?: Record<string, unknown>;
  body?: string;
  record?: Record<string, unknown>;
  /** Refuse to mutate an existing draft; used by cross-object operations that only create drafts. */
  requireNoDraft?: boolean;
}

export interface PlaybookMoveInput extends PlaybookObjectRef {
  toSlug: string;
}

export interface PlaybookResourceInput extends PlaybookObjectRef {
  path: string;
}

export interface PlaybookWriteResourceInput extends PlaybookResourceInput {
  text?: string;
  base64?: string;
}

export interface PlaybookPublishInput {
  actor: PlaybookActor;
  objects: Array<{
    kind: PlaybookObjectKind;
    slug: string;
    resolutions?: PlaybookMergeResolution[];
  }>;
  taskId?: string | null;
}

export interface PlaybookStatusInput {
  batchId?: string;
  kind?: string;
  slug?: string;
  limit?: number;
}

class ActionResultFailure extends Error {
  constructor(
    readonly code: PlaybookActionErrorCode,
    message: string,
    readonly path?: string,
    readonly blockers?: string[]
  ) {
    super(message);
    this.name = "ActionResultFailure";
  }
}

function invalid(message: string, path?: string, blockers?: string[]): never {
  throw new ActionResultFailure("validation", message, path, blockers);
}

function conflict(message: string): never {
  throw new ActionResultFailure("base-conflict", message);
}

function notFound(message: string): never {
  throw new ActionResultFailure("not-found", message);
}

function filesFromObject(object: PlaybookSourceObject): Map<string, Uint8Array> {
  return new Map(object.files.map((file) => [file.path, file.bytes]));
}

function filesFromDraft(draft: PlaybookDraftRecord): Map<string, Uint8Array> {
  return new Map(draft.files.map((file) => [file.path, decodeBase64(file.data)]));
}

function filesFromStored(files: readonly PlaybookStoredFile[]): Map<string, Uint8Array> {
  return new Map(files.map((file) => [file.path, decodeBase64(file.data)]));
}

function draftStoredFiles(files: ReadonlyMap<string, Uint8Array>): PlaybookDraftRecord["files"] {
  return [...files].map(([path, bytes]) => ({ path, data: encodeBase64(bytes) }));
}

function baselineFromObject(object: PlaybookSourceObject): PlaybookStoredFile[] {
  return draftStoredFiles(filesFromObject(object));
}

function effectiveDraftSlug(draft: Pick<PlaybookDraftRecord, "slug" | "targetSlug">): string {
  return draft.targetSlug ?? draft.slug;
}

function objectVisibility(object: PlaybookSourceObject): "public" | "private" | "unknown" {
  return object.visibility ?? "unknown";
}

function textBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function readDocumentText(files: ReadonlyMap<string, Uint8Array>, path: string): string {
  const bytes = files.get(path);
  if (!bytes) invalid(`Playbook document is missing: ${path}`, path);
  return new TextDecoder().decode(bytes);
}

function readJsonFile(
  files: ReadonlyMap<string, Uint8Array>,
  path: string
): Record<string, unknown> {
  const bytes = files.get(path);
  if (!bytes) invalid(`Playbook JSON file is missing: ${path}`, path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    invalid(`Playbook JSON file is not valid JSON: ${path}`, path);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    invalid(`Playbook JSON file must be an object: ${path}`, path);
  return parsed as Record<string, unknown>;
}

function writeJsonFile(files: Map<string, Uint8Array>, path: string, value: unknown) {
  files.set(path, textBytes(`${JSON.stringify(value, null, 2)}\n`));
}

function fileView(path: string, bytes: Uint8Array): PlaybookFileView {
  const text = decodeOptionalText(bytes);
  return {
    path,
    size: bytes.byteLength,
    sha256: sha256Hex(bytes),
    text,
    base64: text === null ? encodeBase64(bytes) : null,
  };
}

function resourceView(path: string, relativePath: string, bytes: Uint8Array): PlaybookResourceView {
  const descriptor = describePlaybookResource(relativePath, bytes);
  const text = descriptor.kind === "text" ? decodeOptionalText(bytes) : null;
  return {
    path,
    relativePath,
    mime: descriptor.mime,
    kind: descriptor.kind,
    size: descriptor.size,
    sha256: descriptor.sha256,
    text,
    base64: text === null ? encodeBase64(bytes) : null,
  };
}

function documentTextFrom(files: ReadonlyMap<string, Uint8Array>, path: string): string | null {
  const bytes = files.get(path);
  return bytes ? decodeOptionalText(bytes) : null;
}

function sourceObject(
  snapshot: PlaybookSourceSnapshot,
  kind: PlaybookObjectKind,
  slug: string
): PlaybookSourceObject | undefined {
  if (kind === "topic") return snapshot.topics.find((topic) => topic.slug === slug);
  if (kind === "project") return snapshot.projects.find((project) => project.slug === slug);
  return snapshot.policies.find((policy) => policy.slug === slug);
}

function routingHasGroupMatch(value: unknown): boolean {
  const matchValue = (match: unknown) =>
    typeof match === "string"
      ? match.trim().length > 0
      : Array.isArray(match) &&
        match.some((item) => typeof item === "string" && item.trim().length > 0);
  if (Array.isArray(value)) return value.some((entry) => routingHasGroupMatch(entry));
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.match !== undefined)
    return (
      typeof record.group === "string" && record.group.trim().length > 0 && matchValue(record.match)
    );
  if (record.group !== undefined) return false;
  return Object.values(record).some((entry) => matchValue(entry));
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return null;
  return value.map((item) => (item as string).trim());
}

function topicBlockers(snapshot: PlaybookSourceSnapshot, topic: PlaybookSourceTopic): string[] {
  const blockers = new Set<string>();
  for (const policy of snapshot.policies) {
    if (policy.frontmatter.primary_topic === topic.slug)
      blockers.add(playbookObjectKey("policy", policy.slug));
  }
  return [...blockers].sort();
}

function deleteBlockers(
  snapshot: PlaybookSourceSnapshot,
  kind: PlaybookObjectKind,
  slug: string
): string[] {
  if (kind === "topic") {
    const topic = snapshot.topics.find((entry) => entry.slug === slug);
    return topic ? topicBlockers(snapshot, topic) : [];
  }
  if (kind === "project")
    return snapshot.topics
      .filter((topic) => Array.isArray(topic.frontmatter.related_projects))
      .filter((topic) =>
        (topic.frontmatter.related_projects as unknown[]).some((value) => value === slug)
      )
      .map((topic) => playbookObjectKey("topic", topic.slug))
      .sort();
  return snapshot.policies
    .filter(
      (policy) =>
        Array.isArray(policy.frontmatter.policy_dependencies) &&
        (policy.frontmatter.policy_dependencies as unknown[]).some((value) => value === slug)
    )
    .map((policy) => playbookObjectKey("policy", policy.slug))
    .sort();
}

function checkBaseHash(
  actual: string | null | undefined,
  expected: string | null,
  key: string
): void {
  if (actual === undefined || actual === null) return;
  if (actual !== expected) conflict(`Playbook object base changed: ${key}`);
}

function checkBaseRef(
  input: { baseHash?: string | null; baseCommit?: string | null },
  expected: { hash: string | null; commit: string | null },
  key: string
) {
  checkBaseHash(input.baseHash, expected.hash, key);
  if (input.baseCommit === undefined || input.baseCommit === null) return;
  if (input.baseCommit !== expected.commit) conflict(`Playbook object base commit changed: ${key}`);
}

function validateCreateFrontmatter(
  kind: PlaybookObjectKind,
  slug: string,
  frontmatter: Record<string, unknown>,
  body: string,
  snapshot: PlaybookSourceSnapshot
) {
  if (!body.trim()) invalid(`Playbook ${kind} body is required: ${slug}`);
  if (kind === "topic") {
    const visibility = frontmatter.catalog_visibility;
    if (visibility !== "public" && visibility !== "private")
      invalid(`Playbook topic catalog_visibility must be public or private: ${slug}`);
    const categories = Array.isArray(frontmatter.catalog_categories)
      ? frontmatter.catalog_categories
      : typeof frontmatter.catalog_categories === "string"
        ? frontmatter.catalog_categories.split(",")
        : null;
    if (
      !categories ||
      categories.length === 0 ||
      categories.some((entry) => typeof entry !== "string" || !entry.trim())
    )
      invalid(`Playbook topic catalog_categories is required: ${slug}`);
    const related = frontmatter.related_projects;
    if (!Array.isArray(related) || related.some((entry) => typeof entry !== "string"))
      invalid(`Playbook topic related_projects must be a list: ${slug}`);
    for (const relatedSlug of related) {
      if (!isPlaybookSlug(relatedSlug))
        invalid(`Playbook topic related project is invalid: ${slug}`);
      if (!snapshot.projects.some((project) => project.slug === relatedSlug))
        invalid(`Playbook topic references unknown project ${relatedSlug}: ${slug}`);
    }
    if (!routingHasGroupMatch(frontmatter.routing))
      invalid(`Playbook topic routing requires at least one group and match: ${slug}`);
    return;
  }
  if (kind === "policy") {
    if (typeof frontmatter.name !== "string" || !frontmatter.name.trim())
      invalid(`Playbook policy name is required: ${slug}`);
    if (typeof frontmatter.description !== "string" || !frontmatter.description.trim())
      invalid(`Playbook policy description is required: ${slug}`);
    const visibility = frontmatter.visibility;
    if (visibility !== "public" && visibility !== "private")
      invalid(`Playbook policy visibility must be public or private: ${slug}`);
    const primary = frontmatter.primary_topic;
    if (!isPlaybookSlug(primary)) invalid(`Playbook policy primary_topic is required: ${slug}`);
    if (!snapshot.topics.some((topic) => topic.slug === primary))
      invalid(`Playbook policy references unknown primary topic ${primary}: ${slug}`);
    const dependencies = frontmatter.policy_dependencies;
    if (dependencies !== undefined) {
      const list = stringArray(dependencies);
      if (!list) invalid(`Playbook policy policy_dependencies must be a list: ${slug}`);
      for (const dependency of list) {
        if (dependency === slug) invalid(`Playbook policy cannot depend on itself: ${slug}`);
        const target = snapshot.policies.find((policy) => policy.slug === dependency);
        if (!target)
          invalid(`Playbook policy references unknown dependency ${dependency}: ${slug}`);
        if (visibility === "public" && target.visibility !== "public")
          invalid(`Public Playbook policy depends on non-public policy ${dependency}: ${slug}`);
      }
    }
  }
}

function validateProjectCreate(slug: string, record: Record<string, unknown>, body: string) {
  if (!body.trim()) invalid(`Playbook project body is required: ${slug}`);
  if (typeof record.project !== "string" || !record.project.trim())
    invalid(`Playbook project name is required: ${slug}`);
  if (typeof record.source !== "string" || !record.source.trim())
    invalid(`Playbook project source is required: ${slug}`);
  if (record.catalog_visibility !== "public" && record.catalog_visibility !== "private")
    invalid(`Playbook project catalog_visibility must be public or private: ${slug}`);
  if (record.source_visibility !== "public" && record.source_visibility !== "private")
    invalid(`Playbook project source_visibility must be public or private: ${slug}`);
}

function commitMessage(input: {
  batchId: string;
  drafts: PlaybookDraftRecord[];
  source: PlaybookActionSource;
  actor: string;
  taskId: string | null;
}): string {
  const lines = [
    `playbook: publish ${input.batchId}`,
    "",
    ...input.drafts.map(
      (draft) =>
        `${playbookObjectKey(
          draft.kind as PlaybookObjectKind,
          draft.slug
        )} base=${draft.baseHash ?? "new"}${draft.targetSlug ? ` target=${draft.targetSlug}` : ""}`
    ),
    "",
    `source: ${input.source}`,
    `actor: ${input.actor}`,
  ];
  if (input.taskId) lines.push(`task: ${input.taskId}`);
  return `${lines.join("\n")}\n`;
}

function buildDetailFiles(files: ReadonlyMap<string, Uint8Array>): PlaybookFileView[] {
  return [...files]
    .map(([path, bytes]) => fileView(path, bytes))
    .sort((left, right) => (left.path < right.path ? -1 : 1));
}

function mergeConflictsFailure(
  key: string,
  conflicts: PlaybookMergeConflict[]
): PlaybookActionError {
  const details = conflicts.map((conflict) => {
    if (conflict.target === "frontmatter") return conflict.field ?? "frontmatter";
    if (conflict.target === "body")
      return conflict.section ? `body §${conflict.section}` : `body L${conflict.localLine ?? "?"}`;
    return conflict.path;
  });
  return {
    code: "base-conflict",
    message: `Playbook merge conflict: ${key}: ${details.join(", ")}`,
    conflicts,
  };
}

export class PlaybookActionService {
  private readonly store: PlaybookActionStore;
  private readonly clock: { now(): Date };
  private readonly generateId: () => string;
  private readonly readEdition: PlaybookEditionReader;
  private readonly maxBatchObjects = 50;
  private readonly mirrorInFlight = new Set<string>();

  constructor(private readonly options: PlaybookActionServiceOptions) {
    this.store = options.store ?? new PlaybookActionStore();
    this.clock = options.clock ?? { now: () => new Date() };
    this.generateId = options.generateId ?? (() => randomUUID());
    this.readEdition = options.edition ?? readAdoptedEdition;
  }

  async list(
    input: { kind?: PlaybookObjectKind } = {},
    _control?: PlaybookSourceControl
  ): Promise<PlaybookObjectSummary[]> {
    const snapshot = await this.adoptedSource();
    const drafts = this.store.listDrafts();
    const summaries: PlaybookObjectSummary[] = [];
    const objects = [
      ...snapshot.topics.map((object) => ({ kind: "topic" as const, object })),
      ...snapshot.projects.map((object) => ({ kind: "project" as const, object })),
      ...snapshot.policies.map((object) => ({ kind: "policy" as const, object })),
    ];
    for (const entry of objects) {
      if (input.kind && entry.kind !== input.kind) continue;
      const draft =
        drafts.find(
          (candidate) =>
            candidate.kind === entry.kind &&
            (candidate.slug === entry.object.slug || candidate.targetSlug === entry.object.slug)
        ) ?? null;
      summaries.push({
        key: playbookObjectKey(entry.kind, entry.object.slug),
        kind: entry.kind,
        slug: entry.object.slug,
        path: entry.object.path,
        visibility: objectVisibility(entry.object),
        baseHash: entry.object.sourceHash,
        baseCommit: snapshot.sourceRevision.commit,
        draft: draft ? this.draftView(draft) : null,
      });
    }
    for (const draft of drafts) {
      if (draft.operation !== "create") continue;
      if (input.kind && draft.kind !== input.kind) continue;
      const slug = effectiveDraftSlug(draft);
      const files = filesFromDraft(draft);
      const paths = playbookObjectPaths(draft.kind as PlaybookObjectKind, slug);
      const document = files.get(paths.document);
      let visibility: "public" | "private" | "unknown" = "unknown";
      if (document) {
        const frontmatter = parsePlaybookDocumentText(
          new TextDecoder().decode(document)
        ).frontmatter;
        const value = frontmatter.catalog_visibility ?? frontmatter.visibility;
        if (value === "public" || value === "private") visibility = value;
      }
      summaries.push({
        key: draft.key,
        kind: draft.kind as PlaybookObjectKind,
        slug,
        path: paths.document,
        visibility,
        baseHash: null,
        baseCommit: draft.baseCommit,
        draft: this.draftView(draft),
      });
    }
    return summaries.sort((left, right) => (left.key < right.key ? -1 : 1));
  }

  async get(
    input: {
      kind: PlaybookObjectKind;
      slug: string;
    },
    _control?: PlaybookSourceControl
  ): Promise<PlaybookActionResult<PlaybookObjectDetail>> {
    try {
      const snapshot = await this.adoptedSource();
      const draft = this.store.findDraft(input.kind, input.slug);
      const object = sourceObject(snapshot, input.kind, input.slug);
      if (!object && !draft) notFound(`Playbook object not found: ${input.kind}:${input.slug}`);
      const slug = draft ? effectiveDraftSlug(draft) : input.slug;
      const paths = playbookObjectPaths(input.kind, slug);
      const visibility = object
        ? objectVisibility(object)
        : (() => {
            const files = draft ? filesFromDraft(draft) : new Map();
            const document = files.get(paths.document);
            const fm = document
              ? parsePlaybookDocumentText(new TextDecoder().decode(document)).frontmatter
              : {};
            const value = fm.catalog_visibility ?? fm.visibility;
            return value === "public" || value === "private" ? value : "unknown";
          })();
      const resources: PlaybookResourceView[] = [];
      const draftResourcePaths = draft ? filesFromDraft(draft) : null;
      for (const resource of object?.resources ?? []) {
        if (draftResourcePaths && !draftResourcePaths.has(resource.path)) continue;
        resources.push(resourceView(resource.path, resource.relativePath, resource.file.bytes));
      }
      if (draft && draft.operation !== "delete") {
        const files = filesFromDraft(draft);
        const prefix = `${paths.directory}assets/`;
        for (const [path, bytes] of files) {
          if (!path.startsWith(prefix)) continue;
          const relativePath = path.slice(paths.directory.length);
          const existing = resources.findIndex((entry) => entry.relativePath === relativePath);
          const view = resourceView(path, relativePath, bytes);
          if (existing >= 0) resources[existing] = view;
          else resources.push(view);
        }
      }
      resources.sort((left, right) => (left.relativePath < right.relativePath ? -1 : 1));
      const sourceFiles = object ? filesFromObject(object) : null;
      const draftFiles = draft ? filesFromDraft(draft) : null;
      const sourceDocumentText = object
        ? documentTextFrom(sourceFiles as Map<string, Uint8Array>, object.path)
        : null;
      const draftDocumentText =
        draft && draft.operation !== "delete"
          ? documentTextFrom(draftFiles as Map<string, Uint8Array>, paths.document)
          : null;
      return {
        ok: true,
        value: {
          key: draft?.key ?? playbookObjectKey(input.kind, input.slug),
          kind: input.kind,
          slug,
          path: paths.document,
          visibility,
          baseHash: draft?.baseHash ?? object?.sourceHash ?? null,
          baseCommit: draft?.baseCommit ?? (object ? snapshot.sourceRevision.commit : null),
          draft: draft ? this.draftView(draft) : null,
          source: object
            ? {
                commit: snapshot.sourceRevision.commit,
                frontmatter: object.frontmatter,
                body: object.body,
                record: object.kind === "project" ? object.recordMetadata : null,
                files: sourceFiles ? buildDetailFiles(sourceFiles) : [],
                resources,
              }
            : null,
          draftFiles: draftFiles ? buildDetailFiles(draftFiles) : null,
          documentText: draftDocumentText ?? sourceDocumentText,
          sourceDocumentText,
          draftDocumentText,
        },
      };
    } catch (error) {
      if (isPlaybookSourceAbort(error)) throw error;
      return { ok: false, error: this.toActionError(error) };
    }
  }

  async preview(
    input: {
      kind: PlaybookObjectKind;
      slug: string;
    },
    _control?: PlaybookSourceControl
  ): Promise<PlaybookActionResult<PlaybookPreviewView>> {
    try {
      const edition = await this.adoptedEdition();
      const snapshot = edition.sourceSnapshot;
      const draft = this.store.findDraft(input.kind, input.slug);
      const object = snapshot ? sourceObject(snapshot, input.kind, input.slug) : undefined;
      if (!object && !draft) notFound(`Playbook object not found: ${input.kind}:${input.slug}`);
      const slug = draft ? effectiveDraftSlug(draft) : input.slug;
      const paths = playbookObjectPaths(input.kind, slug);
      const visibility = object ? objectVisibility(object) : "unknown";
      // Both documents come from the projections persisted with the adopted version,
      // so the public preview is exactly what the public API serves for it.
      const publicDocument = previewFromCatalog(edition.catalog, input.kind, slug);
      const fullDocument = edition.admin
        ? previewFromCatalog(edition.admin.catalog, input.kind, slug)
        : null;
      const draftDocumentText =
        draft && draft.operation !== "delete"
          ? documentTextFrom(filesFromDraft(draft), paths.document)
          : null;
      return {
        ok: true,
        value: {
          key: draft?.key ?? playbookObjectKey(input.kind, input.slug),
          kind: input.kind,
          slug,
          visibility,
          baseHash: object?.sourceHash ?? null,
          baseCommit: object ? edition.sourceRevision.commit : null,
          public: publicDocument,
          full: fullDocument,
          publicError: null,
          draft: draftDocumentText
            ? draftPreview(slug, draftDocumentText, draft?.updatedAt ?? 0)
            : null,
        },
      };
    } catch (error) {
      if (isPlaybookSourceAbort(error)) throw error;
      return { ok: false, error: toPlaybookActionError(error) };
    }
  }

  async create(
    input: PlaybookCreateInput,
    _control?: PlaybookSourceControl,
    revision?: ContentRevisionContext
  ): Promise<PlaybookActionResult<PlaybookObjectSummary>> {
    return this.runAction(
      {
        action: "create",
        actor: input.actor,
        kind: input.kind,
        slug: input.slug,
      },
      async () => {
        if (!isPlaybookObjectKind(input.kind))
          invalid(`Unknown Playbook object kind: ${input.kind}`);
        if (!isPlaybookSlug(input.slug)) invalid(`Playbook slug is invalid: ${input.slug}`);
        const snapshot = await this.adoptedSource();
        const key = playbookObjectKey(input.kind, input.slug);
        if (this.store.getDraft(key)) invalid(`Playbook draft already exists: ${key}`);
        if (sourceObject(snapshot, input.kind, input.slug))
          invalid(`Playbook object already exists: ${key}`);
        const paths = playbookObjectPaths(input.kind, input.slug);
        const files = new Map<string, Uint8Array>();
        if (input.kind === "project") {
          const record = { ...(input.record ?? {}) };
          record.slug = input.slug;
          validateProjectCreate(input.slug, record, input.body);
          const frontmatter: Record<string, unknown> = {
            slug: input.slug,
            project: record.project,
            catalog_visibility: record.catalog_visibility,
            source_visibility: record.source_visibility,
          };
          files.set(paths.document, textBytes(formatPlaybookDocument(frontmatter, input.body)));
          if (!paths.record) invalid("Playbook project record path is missing");
          writeJsonFile(files, paths.record, record);
        } else {
          const frontmatter = { ...(input.frontmatter ?? {}), slug: input.slug };
          if (input.kind === "topic")
            validateCreateFrontmatter("topic", input.slug, frontmatter, input.body, snapshot);
          else validateCreateFrontmatter("policy", input.slug, frontmatter, input.body, snapshot);
          files.set(paths.document, textBytes(formatPlaybookDocument(frontmatter, input.body)));
        }
        if (input.kind === "project" && (input.resources?.length ?? 0) > 0)
          invalid(`Playbook project resources are not supported: ${input.slug}`);
        for (const resource of input.resources ?? []) {
          const bytes = resourceBytes(resource);
          const descriptor = describePlaybookResource(resource.path, bytes);
          const path = `${paths.directory}${descriptor.relativePath}`;
          if (files.has(path)) invalid(`Playbook resource path is duplicated: ${path}`);
          files.set(path, bytes);
        }
        this.assertResourceLimits(files, paths.directory);
        const now = this.clock.now().getTime();
        const draft: PlaybookDraftRecord = {
          key,
          kind: input.kind,
          slug: input.slug,
          operation: "create",
          targetSlug: null,
          baseHash: null,
          baseCommit: snapshot.sourceRevision.commit,
          status: "draft",
          files: draftStoredFiles(files),
          baseFiles: [],
          pushedHash: null,
          actor: input.actor.id,
          source: input.actor.source,
          commit: null,
          error: null,
          createdAt: now,
          updatedAt: now,
        };
        if (revision)
          runContentWriteTransaction((tx) => {
            this.store.saveDraft(draft);
            recordDraftRevision(tx, {
              kind: input.kind,
              slug: input.slug,
              files,
              changeKind: "create_draft",
              revision,
              createdAt: now,
            });
          });
        else this.store.saveDraft(draft);
        return { value: this.summary(snapshot, input.kind, input.slug, draft) };
      }
    );
  }

  async update(
    input: PlaybookUpdateInput,
    _control?: PlaybookSourceControl,
    revision?: ContentRevisionContext
  ): Promise<PlaybookActionResult<PlaybookObjectSummary>> {
    return this.runAction(
      {
        action: "update",
        actor: input.actor,
        kind: input.kind,
        slug: input.slug,
        baseHash: input.baseHash ?? null,
      },
      async () => {
        const snapshot = await this.adoptedSource();
        const draft = this.store.findDraft(input.kind, input.slug);
        if (draft && input.requireNoDraft)
          throw new ActionResultFailure(
            "base-conflict",
            `Playbook draft already exists: ${input.kind}:${input.slug}`
          );
        const object = sourceObject(snapshot, input.kind, input.slug);
        if (!draft && !object) notFound(`Playbook object not found: ${input.kind}:${input.slug}`);
        if (draft?.operation === "delete")
          invalid(`Playbook object is marked for deletion: ${input.kind}:${input.slug}`);
        checkBaseRef(
          input,
          {
            hash: draft?.baseHash ?? object?.sourceHash ?? null,
            commit: draft?.baseCommit ?? snapshot.sourceRevision.commit,
          },
          `${input.kind}:${input.slug}`
        );
        const effectiveSlug = draft ? effectiveDraftSlug(draft) : input.slug;
        const paths = playbookObjectPaths(input.kind, effectiveSlug);
        const files = draft
          ? filesFromDraft(draft)
          : filesFromObject(object as PlaybookSourceObject);
        const current = parsePlaybookDocumentText(readDocumentText(files, paths.document));
        let frontmatter = current.frontmatter;
        if (input.frontmatter) {
          const patch = { ...input.frontmatter };
          if (patch.slug !== undefined && patch.slug !== effectiveSlug)
            invalid(`Playbook slug changes require move: ${effectiveSlug}`);
          patch.slug = effectiveSlug;
          if (
            patch.catalog_visibility !== undefined &&
            patch.catalog_visibility !== "public" &&
            patch.catalog_visibility !== "private"
          )
            invalid(`Playbook catalog_visibility must be public or private: ${effectiveSlug}`);
          if (
            patch.visibility !== undefined &&
            patch.visibility !== "public" &&
            patch.visibility !== "private"
          )
            invalid(`Playbook visibility must be public or private: ${effectiveSlug}`);
          if (patch.catalog_categories !== undefined) {
            const categories = Array.isArray(patch.catalog_categories)
              ? patch.catalog_categories
              : typeof patch.catalog_categories === "string"
                ? patch.catalog_categories.split(",")
                : null;
            if (
              !categories ||
              categories.some((entry) => typeof entry !== "string" || !entry.trim())
            )
              invalid(`Playbook catalog_categories must be a list: ${effectiveSlug}`);
          }
          frontmatter = { ...frontmatter, ...patch };
          const text = readDocumentText(files, paths.document);
          files.set(
            paths.document,
            textBytes(
              input.body === undefined
                ? replacePlaybookFrontmatter(text, frontmatter)
                : formatPlaybookDocument(frontmatter, input.body)
            )
          );
        } else if (input.body !== undefined) {
          const text = readDocumentText(files, paths.document);
          files.set(paths.document, textBytes(replacePlaybookBody(text, input.body)));
        }
        if (input.kind === "project" && (input.record || input.frontmatter)) {
          if (!paths.record) invalid("Playbook project record path is missing");
          for (const field of ["snapshot_doc", "fingerprint_doc"])
            if (input.record && Object.hasOwn(input.record, field))
              invalid(`Playbook ${field} is system-maintained: ${effectiveSlug}`);
          const record = { ...readJsonFile(files, paths.record), ...(input.record ?? {}) };
          if (input.frontmatter?.catalog_visibility !== undefined)
            record.catalog_visibility = input.frontmatter.catalog_visibility;
          if (input.frontmatter?.source_visibility !== undefined)
            record.source_visibility = input.frontmatter.source_visibility;
          if (record.slug !== undefined && record.slug !== effectiveSlug)
            invalid(`Playbook record slug changes require move: ${effectiveSlug}`);
          record.slug = effectiveSlug;
          writeJsonFile(files, paths.record, record);
        }
        if (input.record && input.kind !== "project")
          invalid(`Playbook ${input.kind} has no project record`);
        const saved = this.saveDraftMutation({
          draft,
          kind: input.kind,
          slug: draft?.slug ?? input.slug,
          targetSlug: draft?.targetSlug ?? null,
          operation: draft?.operation ?? "update",
          baseHash: draft?.baseHash ?? object?.sourceHash ?? null,
          baseCommit: draft?.baseCommit ?? snapshot.sourceRevision.commit,
          files,
          baseFiles: draft?.baseFiles ?? baselineFromObject(object as PlaybookSourceObject),
          actor: input.actor,
          revision,
        });
        return { value: this.summary(snapshot, input.kind, effectiveSlug, saved) };
      }
    );
  }

  async delete(
    input: PlaybookObjectRef,
    _control?: PlaybookSourceControl,
    revision?: ContentRevisionContext
  ): Promise<PlaybookActionResult<PlaybookObjectSummary>> {
    return this.runAction(
      {
        action: "delete",
        actor: input.actor,
        kind: input.kind,
        slug: input.slug,
        baseHash: input.baseHash ?? null,
      },
      async () => {
        const snapshot = await this.adoptedSource();
        const draft = this.store.findDraft(input.kind, input.slug);
        const object = sourceObject(snapshot, input.kind, input.slug);
        if (!object && !draft) notFound(`Playbook object not found: ${input.kind}:${input.slug}`);
        checkBaseRef(
          input,
          {
            hash: draft?.baseHash ?? object?.sourceHash ?? null,
            commit: draft?.baseCommit ?? snapshot.sourceRevision.commit,
          },
          `${input.kind}:${input.slug}`
        );
        if (draft?.operation === "create") {
          if (revision)
            runContentWriteTransaction((tx) => {
              recordDraftRevision(tx, {
                kind: input.kind,
                slug: draft.slug,
                files: filesFromDraft(draft),
                changeKind: "withdraw",
                revision,
                createdAt: this.clock.now().getTime(),
              });
              this.store.deleteDraft(draft.key);
            });
          else this.store.deleteDraft(draft.key);
          return {
            value: this.summary(snapshot, input.kind, effectiveDraftSlug(draft), null),
          };
        }
        if (!object) notFound(`Playbook object not found: ${input.kind}:${input.slug}`);
        const blockers = deleteBlockers(snapshot, input.kind, input.slug);
        if (blockers.length > 0)
          invalid(
            `Playbook ${input.kind} is referenced by ${blockers.join(", ")}`,
            undefined,
            blockers
          );
        const saved = this.saveDraftMutation({
          draft,
          kind: input.kind,
          slug: draft?.slug ?? input.slug,
          targetSlug: null,
          operation: "delete",
          baseHash: draft?.baseHash ?? object.sourceHash,
          baseCommit: draft?.baseCommit ?? snapshot.sourceRevision.commit,
          files: new Map(),
          baseFiles: draft?.baseFiles ?? baselineFromObject(object),
          actor: input.actor,
          revision,
        });
        return { value: this.summary(snapshot, input.kind, input.slug, saved) };
      }
    );
  }

  /**
   * Withdraw an unpublished draft. The published object (if any) is untouched;
   * this discards pending changes and keeps the existing audit trail.
   */
  async withdraw(
    input: PlaybookObjectRef,
    revision?: ContentRevisionContext
  ): Promise<PlaybookActionResult<{ key: string; kind: PlaybookObjectKind; slug: string }>> {
    return this.runAction(
      {
        action: "withdraw",
        actor: input.actor,
        kind: input.kind,
        slug: input.slug,
        baseHash: input.baseHash ?? null,
      },
      async () => {
        const draft = this.store.findDraft(input.kind, input.slug);
        if (!draft) notFound(`Playbook object has no draft: ${input.kind}:${input.slug}`);
        checkBaseRef(
          input,
          { hash: draft.baseHash, commit: draft.baseCommit },
          `${input.kind}:${input.slug}`
        );
        const slug = effectiveDraftSlug(draft);
        if (revision)
          runContentWriteTransaction((tx) => {
            recordDraftRevision(tx, {
              kind: input.kind,
              slug: draft.slug,
              files: filesFromDraft(draft),
              changeKind: "withdraw",
              revision,
              createdAt: this.clock.now().getTime(),
            });
            this.store.deleteDraft(draft.key);
          });
        else this.store.deleteDraft(draft.key);
        return { value: { key: draft.key, kind: input.kind, slug } };
      }
    );
  }

  async move(
    input: PlaybookMoveInput,
    _control?: PlaybookSourceControl,
    revision?: ContentRevisionContext
  ): Promise<PlaybookActionResult<PlaybookObjectSummary>> {
    return this.runAction(
      {
        action: "move",
        actor: input.actor,
        kind: input.kind,
        slug: input.slug,
        baseHash: input.baseHash ?? null,
      },
      async () => {
        if (!isPlaybookSlug(input.toSlug)) invalid(`Playbook slug is invalid: ${input.toSlug}`);
        if (input.toSlug === input.slug) invalid("Playbook move target equals the current slug");
        const snapshot = await this.adoptedSource();
        const draft = this.store.findDraft(input.kind, input.slug);
        const object = sourceObject(snapshot, input.kind, input.slug);
        if (!draft && !object) notFound(`Playbook object not found: ${input.kind}:${input.slug}`);
        if (draft?.operation === "delete")
          invalid(`Playbook object is marked for deletion: ${input.kind}:${input.slug}`);
        checkBaseRef(
          input,
          {
            hash: draft?.baseHash ?? object?.sourceHash ?? null,
            commit: draft?.baseCommit ?? snapshot.sourceRevision.commit,
          },
          `${input.kind}:${input.slug}`
        );
        if (sourceObject(snapshot, input.kind, input.toSlug))
          invalid(`Playbook object already exists: ${input.kind}:${input.toSlug}`);
        const oldSlug = draft ? effectiveDraftSlug(draft) : input.slug;
        const oldPaths = playbookObjectPaths(input.kind, oldSlug);
        const newPaths = playbookObjectPaths(input.kind, input.toSlug);
        const files = draft
          ? filesFromDraft(draft)
          : filesFromObject(object as PlaybookSourceObject);
        const moved = new Map<string, Uint8Array>();
        for (const [path, bytes] of files) {
          if (path === oldPaths.document) {
            moved.set(newPaths.document, bytes);
            continue;
          }
          if (oldPaths.record && path === oldPaths.record && newPaths.record) {
            moved.set(newPaths.record, bytes);
            continue;
          }
          if (path.startsWith(`${oldPaths.directory}assets/`)) {
            moved.set(
              `${newPaths.directory}assets/${path.slice(`${oldPaths.directory}assets/`.length)}`,
              bytes
            );
            continue;
          }
          invalid(`Playbook file is outside the moved object: ${path}`, path);
        }
        const documentText = readDocumentText(moved, newPaths.document);
        const parsed = parsePlaybookDocumentText(documentText);
        const frontmatter = { ...parsed.frontmatter, slug: input.toSlug };
        moved.set(
          newPaths.document,
          textBytes(replacePlaybookFrontmatter(documentText, frontmatter))
        );
        if (input.kind === "project" && newPaths.record) {
          const record = readJsonFile(moved, newPaths.record);
          record.slug = input.toSlug;
          for (const field of ["snapshot_doc", "fingerprint_doc"]) {
            const value = record[field];
            if (typeof value === "string") record[field] = value.split(oldSlug).join(input.toSlug);
          }
          writeJsonFile(moved, newPaths.record, record);
        }
        const createDraft = draft?.operation === "create";
        const saved = this.saveDraftMutation({
          draft,
          kind: input.kind,
          slug: createDraft ? input.toSlug : (draft?.slug ?? input.slug),
          targetSlug: draft?.operation === "create" ? null : input.toSlug,
          operation: createDraft ? "create" : "move",
          baseHash: draft?.baseHash ?? object?.sourceHash ?? null,
          baseCommit: draft?.baseCommit ?? snapshot.sourceRevision.commit,
          files: moved,
          baseFiles: draft?.baseFiles ?? baselineFromObject(object as PlaybookSourceObject),
          actor: input.actor,
          revision,
        });
        return { value: this.summary(snapshot, input.kind, input.toSlug, saved) };
      }
    );
  }

  async listResources(
    input: {
      actor?: PlaybookActor;
      kind: PlaybookObjectKind;
      slug: string;
    },
    _control?: PlaybookSourceControl
  ): Promise<PlaybookActionResult<{ key: string; resources: PlaybookResourceView[] }>> {
    try {
      const snapshot = await this.adoptedSource();
      const draft = this.store.findDraft(input.kind, input.slug);
      const object = sourceObject(snapshot, input.kind, input.slug);
      if (!object && !draft) notFound(`Playbook object not found: ${input.kind}:${input.slug}`);
      const resources = this.resourceMap(input.kind, input.slug, draft, object);
      return {
        ok: true,
        value: {
          key: draft?.key ?? playbookObjectKey(input.kind, input.slug),
          resources: [...resources.values()].sort((left, right) =>
            left.relativePath < right.relativePath ? -1 : 1
          ),
        },
      };
    } catch (error) {
      if (isPlaybookSourceAbort(error)) throw error;
      return { ok: false, error: this.toActionError(error) };
    }
  }

  async readResource(
    input: PlaybookResourceInput,
    _control?: PlaybookSourceControl
  ): Promise<PlaybookActionResult<PlaybookResourceView>> {
    try {
      const snapshot = await this.adoptedSource();
      const draft = this.store.findDraft(input.kind, input.slug);
      const object = sourceObject(snapshot, input.kind, input.slug);
      if (!object && !draft) notFound(`Playbook object not found: ${input.kind}:${input.slug}`);
      const relativePath = normalizeRelativeResource(input.path);
      const resources = this.resourceMap(input.kind, input.slug, draft, object);
      const resource = resources.get(relativePath);
      if (!resource)
        notFound(`Playbook resource not found: ${input.kind}:${input.slug}/${relativePath}`);
      return { ok: true, value: resource };
    } catch (error) {
      if (isPlaybookSourceAbort(error)) throw error;
      return { ok: false, error: this.toActionError(error) };
    }
  }

  async writeResource(
    input: PlaybookWriteResourceInput,
    _control?: PlaybookSourceControl,
    revision?: ContentRevisionContext
  ): Promise<PlaybookActionResult<PlaybookResourceView>> {
    return this.runAction(
      {
        action: "write_resource",
        actor: input.actor,
        kind: input.kind,
        slug: input.slug,
        baseHash: input.baseHash ?? null,
      },
      async () => {
        const snapshot = await this.adoptedSource();
        const draft = this.store.findDraft(input.kind, input.slug);
        const object = sourceObject(snapshot, input.kind, input.slug);
        if (!draft && !object) notFound(`Playbook object not found: ${input.kind}:${input.slug}`);
        if (input.kind === "project")
          invalid(`Playbook project resources are not supported: ${input.slug}`);
        checkBaseRef(
          input,
          {
            hash: draft?.baseHash ?? object?.sourceHash ?? null,
            commit: draft?.baseCommit ?? snapshot.sourceRevision.commit,
          },
          `${input.kind}:${input.slug}`
        );
        if (draft?.operation === "delete")
          invalid(`Playbook object is marked for deletion: ${input.kind}:${input.slug}`);
        const effectiveSlug = draft ? effectiveDraftSlug(draft) : input.slug;
        const paths = playbookObjectPaths(input.kind, effectiveSlug);
        const bytes = resourceBytes(input);
        const descriptor = describePlaybookResource(input.path, bytes);
        const path = `${paths.directory}${descriptor.relativePath}`;
        const files = draft
          ? filesFromDraft(draft)
          : filesFromObject(object as PlaybookSourceObject);
        files.set(path, bytes);
        this.assertResourceLimits(files, paths.directory);
        const saved = this.saveDraftMutation({
          draft,
          kind: input.kind,
          slug: draft?.slug ?? input.slug,
          targetSlug: draft?.targetSlug ?? null,
          operation: draft?.operation ?? "update",
          baseHash: draft?.baseHash ?? object?.sourceHash ?? null,
          baseCommit: draft?.baseCommit ?? snapshot.sourceRevision.commit,
          files,
          baseFiles: draft?.baseFiles ?? baselineFromObject(object as PlaybookSourceObject),
          actor: input.actor,
          revision,
        });
        return {
          value: resourceView(path, descriptor.relativePath, bytes),
          summary: this.summary(snapshot, input.kind, effectiveSlug, saved),
        };
      }
    );
  }

  async deleteResource(
    input: PlaybookResourceInput,
    _control?: PlaybookSourceControl,
    revision?: ContentRevisionContext
  ): Promise<PlaybookActionResult<{ key: string; path: string }>> {
    return this.runAction(
      {
        action: "delete_resource",
        actor: input.actor,
        kind: input.kind,
        slug: input.slug,
        baseHash: input.baseHash ?? null,
      },
      async () => {
        const snapshot = await this.adoptedSource();
        const draft = this.store.findDraft(input.kind, input.slug);
        const object = sourceObject(snapshot, input.kind, input.slug);
        if (!draft && !object) notFound(`Playbook object not found: ${input.kind}:${input.slug}`);
        checkBaseRef(
          input,
          {
            hash: draft?.baseHash ?? object?.sourceHash ?? null,
            commit: draft?.baseCommit ?? snapshot.sourceRevision.commit,
          },
          `${input.kind}:${input.slug}`
        );
        if (draft?.operation === "delete")
          invalid(`Playbook object is marked for deletion: ${input.kind}:${input.slug}`);
        const effectiveSlug = draft ? effectiveDraftSlug(draft) : input.slug;
        const paths = playbookObjectPaths(input.kind, effectiveSlug);
        const relativePath = normalizeRelativeResource(input.path);
        const path = `${paths.directory}${relativePath}`;
        const files = draft
          ? filesFromDraft(draft)
          : filesFromObject(object as PlaybookSourceObject);
        if (!files.has(path))
          notFound(`Playbook resource not found: ${input.kind}:${input.slug}/${relativePath}`);
        files.delete(path);
        const saved = this.saveDraftMutation({
          draft,
          kind: input.kind,
          slug: draft?.slug ?? input.slug,
          targetSlug: draft?.targetSlug ?? null,
          operation: draft?.operation ?? "update",
          baseHash: draft?.baseHash ?? object?.sourceHash ?? null,
          baseCommit: draft?.baseCommit ?? snapshot.sourceRevision.commit,
          files,
          baseFiles: draft?.baseFiles ?? baselineFromObject(object as PlaybookSourceObject),
          actor: input.actor,
          revision,
        });
        return {
          value: { key: saved.key, path },
          summary: this.summary(snapshot, input.kind, effectiveSlug, saved),
        };
      }
    );
  }

  async publish(
    input: PlaybookPublishInput,
    control?: PlaybookSourceControl,
    revision?: ContentRevisionContext
  ): Promise<PlaybookPublishResult> {
    const startedAt = this.clock.now().getTime();
    const batchId = this.generateId();
    const objects = input.objects.map((entry) => ({
      kind: entry.kind,
      slug: entry.slug,
      key: playbookObjectKey(entry.kind, entry.slug),
    }));
    this.store.createBatch({
      id: batchId,
      actor: input.actor.id,
      source: input.actor.source,
      status: "publishing",
      commit: null,
      errorCode: null,
      error: null,
      createdAt: startedAt,
      completedAt: null,
      durationMs: null,
    });
    const collected: PlaybookDraftRecord[] = [];
    try {
      if (objects.length === 0) invalid("Playbook publish requires at least one object");
      if (objects.length > this.maxBatchObjects)
        invalid(`Playbook publish accepts at most ${this.maxBatchObjects} objects`);
      if (new Set(objects.map((entry) => entry.key)).size !== objects.length)
        invalid("Playbook publish contains duplicate objects");
      for (const entry of objects) {
        if (!isPlaybookObjectKind(entry.kind))
          invalid(`Unknown Playbook object kind: ${entry.kind}`);
        if (!isPlaybookSlug(entry.slug)) invalid(`Playbook slug is invalid: ${entry.slug}`);
      }
      for (const entry of objects) {
        const draft = this.store.findDraft(entry.kind, entry.slug);
        if (!draft) invalid(`Playbook object has no draft: ${entry.key}`);
        collected.push(draft);
      }
      if (new Set(collected.map((draft) => draft.key)).size !== collected.length)
        invalid("Playbook publish contains the same draft twice");
      const resolutions = new Map<string, PlaybookMergeResolution[]>();
      for (const [index, entry] of input.objects.entries()) {
        const draft = collected[index];
        if (draft && entry.resolutions?.length) resolutions.set(draft.key, entry.resolutions);
      }
      return await this.publishDrafts({
        batchId,
        drafts: collected,
        actor: input.actor,
        taskId: input.taskId ?? null,
        resolutions,
        startedAt,
        control,
        revisionContext: revision,
      });
    } catch (error) {
      const failure = this.toActionError(error);
      const items = this.errorItems(batchId, objects, collected, failure, startedAt);
      this.finishBatch(batchId, "invalid", null, failure, items, startedAt);
      return {
        batchId,
        status: "invalid",
        commit: null,
        objects: items.map((item) => this.itemResult(item)),
        error: failure,
      };
    }
  }

  /** Restores the previous projection generation as a new revision. */
  async rollback(
    input: { actor: PlaybookActor },
    _control?: PlaybookSourceControl,
    revision?: ContentRevisionContext
  ): Promise<PlaybookPublishResult> {
    const startedAt = this.clock.now().getTime();
    const batchId = this.generateId();
    const previous = getPlaybookSnapshotStore().getPrevious();
    if (!previous?.sourceSnapshot)
      throw new ActionResultFailure("unavailable", "No previous Playbook generation");
    this.store.createBatch({
      id: batchId,
      actor: input.actor.id,
      source: input.actor.source,
      status: "publishing",
      commit: null,
      errorCode: null,
      error: null,
      createdAt: startedAt,
      completedAt: null,
      durationMs: null,
    });
    try {
      const current = getPlaybookSnapshotStore().getCurrent();
      const result = publishPlaybookContent({
        snapshot: previous.sourceSnapshot,
        sourceRevision: previous.sourceRevision,
        tree: previous.sourceIdentity.tree ?? previous.sourceSnapshot.tree,
        batchId,
        actor: input.actor,
        now: startedAt,
        revision: revision ? { changeKind: "rollback", actor: revision } : undefined,
        expectedCurrent: current
          ? { sourceRevision: current.sourceRevision, contentHash: current.contentHash }
          : undefined,
      });
      this.finishBatch(batchId, "published", null, null, [], startedAt, undefined, result.revision);
      return { batchId, status: "published", commit: null, objects: [], error: null };
    } catch (error) {
      const failure = this.toActionError(error);
      this.finishBatch(batchId, "failed", null, failure, [], startedAt);
      return { batchId, status: "failed", commit: null, objects: [], error: failure };
    }
  }

  /** Merges the configured source library into the content library per object. */
  async pull(
    input: PlaybookPullInput,
    control?: PlaybookSourceControl,
    revision?: ContentRevisionContext
  ): Promise<PlaybookPullActionResult> {
    if (!this.options.sourceTransport)
      throw new ActionResultFailure(
        "unconfigured",
        "STYLE_PLAYBOOK_GITHUB_TOKEN is not configured"
      );
    const startedAt = this.clock.now().getTime();
    const batchId = this.generateId();
    const adopted = getPlaybookSnapshotStore().getCurrent();
    const expectedCurrent = adopted
      ? { sourceRevision: adopted.sourceRevision, contentHash: adopted.contentHash }
      : undefined;
    const loaded = await loadPlaybookSourceSnapshot(this.options.config, {
      transport: this.options.sourceTransport,
      cache: createPlaybookSourceSnapshotCache(),
      clock: this.clock,
      signal: control?.signal,
      onProgress: control?.onProgress,
    });
    if (loaded.status === "unconfigured")
      throw new ActionResultFailure(
        "unconfigured",
        "STYLE_PLAYBOOK_GITHUB_TOKEN is not configured"
      );
    if (loaded.status !== "ready") throw new ActionResultFailure("upstream", loaded.message);
    this.store.createBatch({
      id: batchId,
      actor: input.actor.id,
      source: input.actor.source,
      status: "publishing",
      commit: null,
      errorCode: null,
      error: null,
      createdAt: startedAt,
      completedAt: null,
      durationMs: null,
    });
    let result: PlaybookPullResult;
    try {
      const objects = input.objects ?? [];
      const scopeKeys =
        objects.length > 0
          ? new Set(objects.map((entry) => playbookObjectKey(entry.kind, entry.slug)))
          : undefined;
      result = await pullPlaybookContent({
        remote: loaded.snapshot,
        actor: input.actor,
        batchId,
        now: startedAt,
        expectedCurrent,
        revision,
        scopeKeys,
        resolutions: new Map(
          objects
            .filter((entry) => entry.resolutions && entry.resolutions.length > 0)
            .map((entry) => [playbookObjectKey(entry.kind, entry.slug), entry.resolutions ?? []])
        ),
      });
    } catch (error) {
      const failure = this.toActionError(error);
      this.finishBatch(batchId, "failed", null, failure, [], startedAt);
      return { batchId, status: "failed", conflicts: [], error: failure };
    }
    if (result.status === "unchanged") {
      this.store.deleteBatch(batchId);
      return { batchId, status: "unchanged", conflicts: [] };
    }
    if (result.status === "conflict") {
      const failure: PlaybookActionError = {
        code: "base-conflict",
        message: result.error,
        conflicts: result.conflicts.flatMap((entry) => entry.conflicts),
      };
      this.finishBatch(batchId, "conflict", null, failure, [], startedAt);
      return { batchId, status: "conflict", conflicts: result.conflicts, error: failure };
    }
    this.finishBatch(batchId, "published", null, null, [], startedAt, undefined, result.revision);
    return {
      batchId,
      status: "merged",
      revision: result.revision,
      conflicts: result.conflicts,
    };
  }

  /** Pushes a persisted mirror plan again after a failure. */
  private syncMirrorBaselines() {
    const current = getPlaybookSnapshotStore().getCurrent();
    if (current?.sourceSnapshot)
      writePlaybookSyncBaselines(current.sourceSnapshot, this.clock.now().getTime());
  }

  private reconcileCoalescedMirrorBatches(
    ids: readonly string[] | undefined,
    patch: {
      status: "mirrored" | "failed";
      commit?: string | null;
      error?: string | null;
    }
  ) {
    for (const id of new Set(ids ?? [])) {
      if (!id) continue;
      if (this.mirrorInFlight.has(id)) continue;
      this.store.updateBatchMirror(id, patch);
      this.store.clearMirrorPlan(id);
    }
  }

  async retryMirror(batchId: string): Promise<{
    status: "mirrored" | "failed";
    commit: string | null;
    error?: string;
    errorCode?: PlaybookActionErrorCode;
  }> {
    if (this.mirrorInFlight.has(batchId)) {
      return {
        status: "failed",
        commit: null,
        error: "Mirror retry already in flight",
        errorCode: "unavailable",
      };
    }
    const raw = this.store.getMirrorPlan(batchId);
    if (!raw) throw new ActionResultFailure("not-found", `No mirror plan for batch ${batchId}`);
    const batch = this.store.getBatch(batchId)?.batch;
    if (!batch || (batch.mirrorStatus !== "pending" && batch.mirrorStatus !== "failed")) {
      throw new ActionResultFailure(
        "validation",
        `Mirror retry requires a pending or failed batch: ${batchId}`
      );
    }
    if (!this.options.writeTransport)
      throw new ActionResultFailure(
        "unconfigured",
        "STYLE_PLAYBOOK_GITHUB_WRITE_TOKEN is not configured"
      );
    const plan = JSON.parse(raw) as {
      baseTree: string;
      baseCommit: string;
      message: string;
      contentHash?: string;
      sourceContentHash?: string;
      upserts: Array<{ path: string; data: string }>;
      deletes: string[];
      coalescedBatchIds?: string[];
    };
    const coalescedBatchIds = Array.isArray(plan.coalescedBatchIds)
      ? plan.coalescedBatchIds.filter((id): id is string => typeof id === "string")
      : [];
    const sourceContentHash = plan.sourceContentHash;
    const current = getPlaybookSnapshotStore().getCurrent();
    if (
      !plan.contentHash ||
      !sourceContentHash ||
      !current?.sourceSnapshot ||
      current.sourceRevision.provider !== "github" ||
      current.sourceRevision.commit !== plan.baseCommit ||
      current.contentHash !== plan.contentHash ||
      current.sourceIdentity.contentHash !== sourceContentHash ||
      current.sourceIdentity.tree !== plan.baseTree
    ) {
      const message = sourceContentHash
        ? "Playbook provenance changed before mirror retry"
        : "Playbook mirror plan is missing source identity";
      this.store.updateBatchMirror(batchId, { status: "failed", error: message });
      this.store.clearMirrorPlan(batchId);
      this.reconcileCoalescedMirrorBatches(coalescedBatchIds, {
        status: "failed",
        error: message,
      });
      return { status: "failed", commit: null, error: message, errorCode: "base-conflict" };
    }
    this.mirrorInFlight.add(batchId);
    try {
      const head = this.options.writeTransport.resolveHead
        ? await this.options.writeTransport.resolveHead()
        : { commit: plan.baseCommit, tree: plan.baseTree };
      const blobShas = new Map<string, string>();
      for (const upsert of plan.upserts)
        blobShas.set(
          upsert.path,
          await this.options.writeTransport.createBlob(Buffer.from(upsert.data, "base64"))
        );
      const entries: ContentRepoTreeEntry[] = [
        ...plan.upserts.map((upsert) => ({
          path: upsert.path,
          sha: blobShas.get(upsert.path) ?? "",
        })),
        ...plan.deletes.map((path) => ({ path, sha: null })),
      ];
      const tree = await this.options.writeTransport.createTree(head.tree, entries);
      const commit = await this.options.writeTransport.createCommit({
        message: plan.message,
        tree,
        parents: [head.commit],
      });
      await this.options.writeTransport.updateRef(commit);
      const updated = getPlaybookSnapshotStore().updateCurrentProvenance(
        plan.baseCommit,
        plan.contentHash,
        sourceContentHash,
        plan.baseTree,
        commit,
        tree
      );
      if (!updated) {
        const message = "Playbook provenance changed before mirror retry completed";
        this.store.updateBatchMirror(batchId, { status: "failed", error: message });
        this.store.clearMirrorPlan(batchId);
        this.reconcileCoalescedMirrorBatches(coalescedBatchIds, {
          status: "failed",
          error: message,
        });
        return { status: "failed", commit: null, error: message, errorCode: "base-conflict" };
      }
      this.store.updateBatchMirror(batchId, { status: "mirrored", commit });
      this.store.clearMirrorPlan(batchId);
      this.reconcileCoalescedMirrorBatches(coalescedBatchIds, {
        status: "mirrored",
        commit,
      });
      this.syncMirrorBaselines();
      return { status: "mirrored", commit };
    } catch (error) {
      const failure =
        error instanceof ContentRepoError || error instanceof ActionResultFailure
          ? this.toActionError(error)
          : {
              code: "upstream" as const,
              message: error instanceof Error ? error.message : String(error),
            };
      this.store.updateBatchMirror(batchId, { status: "failed", error: failure.message });
      this.reconcileCoalescedMirrorBatches(coalescedBatchIds, {
        status: "failed",
        error: failure.message,
      });
      return {
        status: "failed",
        commit: null,
        error: failure.message,
        errorCode: failure.code,
      };
    } finally {
      this.mirrorInFlight.delete(batchId);
    }
  }

  async retryPendingMirrors(limit = 3): Promise<number> {
    let mirrored = 0;
    for (const candidate of this.store.listMirrorRetryCandidates(limit)) {
      if (this.mirrorInFlight.has(candidate.id)) continue;
      try {
        const result = await this.retryMirror(candidate.id);
        if (result.status === "mirrored") mirrored += 1;
      } catch {
        // A concurrent completion or state change makes the candidate ineligible.
      }
    }
    return mirrored;
  }

  /** Explicit administrator retry for failed or pending repository mirrors. */
  async retryMirrors(
    input: { batchId?: string; limit?: number; actor?: PlaybookActor; reason?: string | null } = {}
  ): Promise<PlaybookMirrorRetryResult> {
    if (!this.options.writeTransport)
      throw new ActionResultFailure(
        "unconfigured",
        "STYLE_PLAYBOOK_GITHUB_WRITE_TOKEN is not configured"
      );
    const actor = input.actor ?? { id: "system", source: "admin" };
    if (input.batchId) {
      if (this.mirrorInFlight.has(input.batchId)) {
        return {
          status: "busy",
          mirrored: 0,
          results: [],
          message: "Mirror retry already in flight",
        };
      }
      const startedAt = this.clock.now().getTime();
      try {
        const result = await this.retryMirror(input.batchId);
        this.recordMirrorRetryAudit(
          actor,
          input.batchId,
          startedAt,
          result.status,
          result.errorCode ?? null,
          result.error ?? null,
          result.commit,
          input.reason ?? null
        );
        return {
          status: result.status,
          mirrored: result.status === "mirrored" ? 1 : 0,
          results: [{ batchId: input.batchId, ...result }],
        };
      } catch (error) {
        const failure = this.toActionError(error);
        this.recordMirrorRetryAudit(
          actor,
          input.batchId,
          startedAt,
          "failed",
          failure.code,
          failure.message,
          null,
          input.reason ?? null
        );
        throw error;
      }
    }
    const candidates = this.store.listMirrorRetryCandidates(input.limit ?? 3);
    if (candidates.length === 0)
      return {
        status: "unchanged",
        mirrored: 0,
        results: [],
        message: "No pending mirror batches",
      };
    const results: PlaybookMirrorRetryResult["results"] = [];
    let skipped = 0;
    for (const candidate of candidates) {
      if (this.mirrorInFlight.has(candidate.id)) {
        skipped += 1;
        continue;
      }
      const startedAt = this.clock.now().getTime();
      try {
        const result = await this.retryMirror(candidate.id);
        this.recordMirrorRetryAudit(
          actor,
          candidate.id,
          startedAt,
          result.status,
          result.errorCode ?? null,
          result.error ?? null,
          result.commit,
          input.reason ?? null
        );
        results.push({ batchId: candidate.id, ...result });
      } catch (error) {
        const failure = this.toActionError(error);
        this.recordMirrorRetryAudit(
          actor,
          candidate.id,
          startedAt,
          "failed",
          failure.code,
          failure.message,
          null,
          input.reason ?? null
        );
        results.push({
          batchId: candidate.id,
          status: "failed",
          commit: null,
          error: failure.message,
          errorCode: failure.code,
        });
      }
    }
    if (results.length === 0) {
      return {
        status: "busy",
        mirrored: 0,
        results: [],
        message: "Mirror retry already in flight",
      };
    }
    const mirrored = results.filter((entry) => entry.status === "mirrored").length;
    return {
      status: mirrored === results.length ? "mirrored" : "failed",
      mirrored,
      results,
      ...(skipped > 0 ? { message: `${skipped} mirror retries already in flight` } : {}),
    };
  }

  /** Read-only diff between the content library and the configured remote source. */
  async diff(control?: PlaybookSourceControl): Promise<PlaybookDiffResult> {
    if (!this.options.sourceTransport)
      throw new ActionResultFailure(
        "unconfigured",
        "STYLE_PLAYBOOK_GITHUB_TOKEN is not configured"
      );
    const loaded = await loadPlaybookSourceSnapshot(this.options.config, {
      transport: this.options.sourceTransport,
      cache: createPlaybookSourceSnapshotCache(),
      clock: this.clock,
      signal: control?.signal,
      onProgress: control?.onProgress,
    });
    if (loaded.status === "unconfigured")
      throw new ActionResultFailure(
        "unconfigured",
        "STYLE_PLAYBOOK_GITHUB_TOKEN is not configured"
      );
    if (loaded.status !== "ready") throw new ActionResultFailure("upstream", loaded.message);
    return diffPlaybookContent({
      remote: loaded.snapshot,
      repository: this.options.config.repository,
      ref: this.options.config.ref,
      localCommit: getPlaybookSnapshotStore().getCurrent()?.sourceRevision.commit ?? null,
    });
  }

  async status(
    input: PlaybookStatusInput = {},
    _control?: PlaybookSourceControl
  ): Promise<PlaybookStatusResult> {
    const edition = await this.readEdition();
    // Drafts reconcile against the adopted version, like every other admin read.
    if (edition?.sourceSnapshot) this.reconcileDrafts(edition.sourceSnapshot);
    const drift = readPlaybookDrift(edition?.sourceRevision.commit ?? null);
    const drafts = this.store
      .listDrafts()
      .filter((draft) => (input.kind ? draft.kind === input.kind : true))
      .filter((draft) =>
        input.slug ? draft.slug === input.slug || draft.targetSlug === input.slug : true
      );
    const batches = input.batchId
      ? [this.store.getBatch(input.batchId)].filter(
          (entry): entry is PlaybookBatchDetail => entry !== null
        )
      : this.store.listBatches(input.limit ?? 20);
    const audits = this.store.listAudits({
      batchId: input.batchId,
      kind: input.kind,
      slug: input.slug,
      limit: input.limit ?? 50,
    });
    return {
      drafts: drafts.map((draft) => this.draftView(draft)),
      batches,
      audits,
      mirrorRetryable: this.store.countMirrorRetryCandidates(),
      sourceError: drift.message,
      adopted: edition
        ? {
            provider: edition.sourceRevision.provider,
            repository: edition.sourceRevision.repository,
            ref: edition.sourceRevision.ref,
            commit: edition.sourceRevision.commit,
            contentHash: edition.contentHash,
            adoptedAt: edition.adoptedAt,
            checkedAt: edition.checkedAt,
          }
        : null,
      drift,
    };
  }

  private async publishDrafts(input: {
    batchId: string;
    drafts: PlaybookDraftRecord[];
    actor: PlaybookActor;
    taskId: string | null;
    resolutions: Map<string, PlaybookMergeResolution[]>;
    startedAt: number;
    control?: PlaybookSourceControl;
    revisionContext?: ContentRevisionContext;
  }): Promise<PlaybookPublishResult> {
    const { batchId, drafts, actor, startedAt, resolutions, control, revisionContext } = input;
    let snapshot: PlaybookSourceSnapshot;
    let expectedCurrent: PlaybookSnapshotIdentity | null | undefined;
    try {
      snapshot = await this.adoptedSource();
      const adopted = getPlaybookSnapshotStore().getCurrent();
      expectedCurrent = adopted
        ? { sourceRevision: adopted.sourceRevision, contentHash: adopted.contentHash }
        : undefined;
    } catch (error) {
      const failure = this.toActionError(error);
      const items = drafts.map((draft) =>
        this.item(draft, batchId, "failed", {
          errorCode: failure.code,
          error: failure.message,
          startedAt,
        })
      );
      this.finishBatch(batchId, "failed", null, failure, items, startedAt);
      return {
        batchId,
        status: "failed",
        commit: null,
        objects: items.map((item) => this.itemResult(item)),
        error: failure,
      };
    }
    const problems = new Map<string, PlaybookActionError>();
    for (const draft of drafts) {
      const object = sourceObject(snapshot, draft.kind as PlaybookObjectKind, draft.slug);
      const key = draft.key;
      if (draft.status === "pushed") {
        problems.set(key, {
          code: "base-conflict",
          message: `Playbook object publish is already in flight: ${key}`,
        });
        continue;
      }
      if (draft.operation === "create") {
        if (object)
          problems.set(key, {
            code: "base-conflict",
            message: `Playbook object already exists: ${key}`,
          });
        continue;
      }
      if (
        draft.targetSlug &&
        sourceObject(snapshot, draft.kind as PlaybookObjectKind, draft.targetSlug)
      )
        problems.set(key, {
          code: "base-conflict",
          message: `Playbook move target already exists: ${draft.kind}:${draft.targetSlug}`,
        });
    }
    if (problems.size > 0) {
      const items = drafts.map((draft) =>
        this.item(draft, batchId, "conflict", {
          errorCode: problems.get(draft.key)?.code ?? null,
          error: problems.get(draft.key)?.message ?? null,
          startedAt,
        })
      );
      const failure: PlaybookActionError = {
        code: "base-conflict",
        message: [...problems.values()].map((entry) => entry.message).join("; "),
      };
      this.finishBatch(batchId, "conflict", null, failure, items, startedAt, drafts);
      return {
        batchId,
        status: "conflict",
        commit: null,
        objects: items.map((item) => this.itemResult(item)),
        error: failure,
      };
    }

    const mergeProblems = new Map<string, PlaybookActionError>();
    const pendingMerges = new Map<
      string,
      {
        files: Map<string, Uint8Array>;
        operation: PlaybookDraftOperation;
        adopted: boolean;
        baseHash: string | null;
      }
    >();
    for (const draft of drafts) {
      const kind = draft.kind as PlaybookObjectKind;
      const object = sourceObject(snapshot, kind, draft.slug);
      const remoteChanged =
        draft.operation === "create"
          ? false
          : object
            ? draft.baseHash !== object.sourceHash
            : draft.baseHash !== null;
      if (!remoteChanged) continue;
      if (!object) {
        if (draft.operation === "delete") {
          pendingMerges.set(draft.key, {
            files: new Map(),
            operation: "delete",
            adopted: true,
            baseHash: null,
          });
          this.recordMergeAudit(draft, batchId, "merged", null, startedAt);
          continue;
        }
        const localPaths = playbookObjectPaths(kind, effectiveDraftSlug(draft));
        const base = this.draftBaseFiles(draft);
        const local = filesFromDraft(draft);
        const changed = [...new Set([...base.keys(), ...local.keys()])].some((path) => {
          const baseBytes = base.get(path);
          const localBytes = local.get(path);
          return !baseBytes || !localBytes || !sameBytes(baseBytes, localBytes);
        });
        if (!changed) {
          pendingMerges.set(draft.key, {
            files: new Map(),
            operation: draft.operation,
            adopted: true,
            baseHash: null,
          });
          this.recordMergeAudit(draft, batchId, "merged", null, startedAt);
          continue;
        }
        const conflictId = `${draft.key}|deleted`;
        const choice = (resolutions.get(draft.key) ?? []).find(
          (entry) => entry.conflictId === conflictId
        )?.choice;
        if (choice === "local" || choice === "remote") {
          pendingMerges.set(draft.key, {
            files: choice === "local" ? local : new Map(),
            operation: draft.operation,
            adopted: choice === "remote",
            baseHash: null,
          });
          this.recordMergeAudit(draft, batchId, "merged", null, startedAt);
          continue;
        }
        const baseDocument = base.get(localPaths.document);
        const localDocument = local.get(localPaths.document);
        const conflict: PlaybookMergeConflict = {
          id: conflictId,
          key: draft.key,
          kind: draft.kind,
          slug: effectiveDraftSlug(draft),
          path: localPaths.document,
          target: "file",
          field: null,
          section: null,
          base: baseDocument ? decodeOptionalText(baseDocument) : null,
          remote: null,
          local: localDocument ? decodeOptionalText(localDocument) : null,
          baseLine: null,
          remoteLine: null,
          localLine: null,
        };
        const failure = mergeConflictsFailure(draft.key, [conflict]);
        mergeProblems.set(draft.key, failure);
        this.recordMergeAudit(draft, batchId, "conflict", failure, startedAt);
        continue;
      }
      if (draft.operation === "delete" && object) {
        const effectiveSlug = effectiveDraftSlug(draft);
        const paths = playbookObjectPaths(kind, effectiveSlug);
        const conflictId = `${draft.key}|delete`;
        const choice = (resolutions.get(draft.key) ?? []).find(
          (entry) => entry.conflictId === conflictId
        )?.choice;
        const baseDocument = draft.baseFiles.find(
          (file) => file.path === playbookObjectPaths(kind, draft.slug).document
        );
        const localDocument = filesFromDraft(draft).get(paths.document);
        const remoteDocument = filesFromObject(object).get(object.path);
        if (choice === "local" || choice === "remote") {
          pendingMerges.set(draft.key, {
            files: choice === "remote" ? filesFromObject(object) : new Map(),
            operation: choice === "remote" ? "update" : "delete",
            adopted: false,
            baseHash: object.sourceHash,
          });
          this.recordMergeAudit(draft, batchId, "merged", null, startedAt);
          continue;
        }
        const conflict: PlaybookMergeConflict = {
          id: conflictId,
          key: draft.key,
          kind: draft.kind,
          slug: effectiveDraftSlug(draft),
          path: paths.document,
          target: "file",
          field: null,
          section: null,
          base: baseDocument ? decodeOptionalText(decodeBase64(baseDocument.data)) : null,
          remote: remoteDocument ? decodeOptionalText(remoteDocument) : null,
          local: localDocument ? decodeOptionalText(localDocument) : null,
          baseLine: null,
          remoteLine: null,
          localLine: null,
        };
        const failure = mergeConflictsFailure(draft.key, [conflict]);
        mergeProblems.set(draft.key, failure);
        this.recordMergeAudit(draft, batchId, "conflict", failure, startedAt);
        continue;
      }
      const outcome = this.mergeDraft(draft, object, resolutions.get(draft.key) ?? []);
      if (outcome.conflicts.length > 0) {
        const failure = mergeConflictsFailure(draft.key, outcome.conflicts);
        mergeProblems.set(draft.key, failure);
        this.recordMergeAudit(draft, batchId, "conflict", failure, startedAt);
        continue;
      }
      pendingMerges.set(draft.key, {
        files: outcome.files,
        operation: draft.operation,
        adopted: !object && outcome.files.size === 0,
        baseHash: object?.sourceHash ?? null,
      });
      this.recordMergeAudit(draft, batchId, "merged", null, startedAt);
    }

    if (mergeProblems.size > 0) {
      const items = drafts.map((draft) =>
        this.item(draft, batchId, "conflict", {
          errorCode: mergeProblems.get(draft.key)?.code ?? null,
          error: mergeProblems.get(draft.key)?.message ?? null,
          startedAt,
        })
      );
      const failure: PlaybookActionError = {
        code: "base-conflict",
        message: [...mergeProblems.values()].map((entry) => entry.message).join("; "),
        conflicts: [...mergeProblems.values()].flatMap((entry) => entry.conflicts ?? []),
      };
      this.finishBatch(batchId, "conflict", null, failure, items, startedAt, drafts);
      return {
        batchId,
        status: "conflict",
        commit: null,
        objects: items.map((item) => this.itemResult(item, mergeProblems.get(item.key)?.conflicts)),
        error: failure,
      };
    }

    const adoptedKeys = new Set<string>();
    const activeDrafts = drafts.map((draft) => {
      const pending = pendingMerges.get(draft.key);
      if (!pending) return draft;
      if (pending.adopted) {
        adoptedKeys.add(draft.key);
        return draft;
      }
      const updated: PlaybookDraftRecord = {
        ...draft,
        operation: pending.operation,
        files: draftStoredFiles(pending.files),
        baseHash: pending.baseHash,
        baseCommit: snapshot.sourceRevision.commit,
        status: "draft",
        error: null,
        updatedAt: this.clock.now().getTime(),
      };
      this.store.saveDraft(updated);
      return updated;
    });
    const plannedDrafts = activeDrafts.filter((draft) => !adoptedKeys.has(draft.key));

    let plan: PlaybookCommitPlan;
    try {
      control?.onProgress?.({ phase: "validate" });
      plan = await this.buildCommitPlan(snapshot, plannedDrafts);
    } catch (error) {
      const failure = this.toActionError(error);
      const items = activeDrafts.map((draft) =>
        this.item(draft, batchId, "invalid", {
          errorCode: failure.code,
          error: failure.message,
          path: this.errorPath(draft, failure),
          startedAt,
        })
      );
      this.finishBatch(batchId, "invalid", null, failure, items, startedAt, activeDrafts);
      return {
        batchId,
        status: "invalid",
        commit: null,
        objects: items.map((item) => this.itemResult(item)),
        error: failure,
      };
    }

    if (plan.upserts.length === 0 && plan.deletes.length === 0) {
      const items = activeDrafts.map((draft) =>
        this.item(draft, batchId, "unchanged", {
          hash: plan.hashes.get(draft.key) ?? null,
          startedAt,
        })
      );
      this.finishBatch(batchId, "published", null, null, items, startedAt, activeDrafts);
      for (const draft of activeDrafts) this.store.deleteDraft(draft.key);
      return {
        batchId,
        status: "published",
        commit: null,
        objects: items.map((item) => this.itemResult(item)),
        error: null,
      };
    }

    let revision: number;
    let publishedContentHash: string;
    try {
      control?.onProgress?.({ phase: "project" });
      control?.onProgress?.({ phase: "switch" });
      const published = publishPlaybookContent({
        snapshot: plan.candidate,
        sourceRevision: snapshot.sourceRevision,
        tree: snapshot.tree,
        batchId,
        actor,
        now: startedAt,
        revision: revisionContext
          ? { changeKind: "publish_batch", actor: revisionContext }
          : undefined,
        expectedCurrent,
      });
      revision = published.revision;
      publishedContentHash = published.contentHash;
    } catch (error) {
      const failure = this.toActionError(error);
      const items = activeDrafts.map((draft) =>
        this.item(draft, batchId, "failed", {
          errorCode: failure.code,
          error: failure.message,
          startedAt,
        })
      );
      this.finishBatch(batchId, "failed", null, failure, items, startedAt, activeDrafts);
      return {
        batchId,
        status: "failed",
        commit: null,
        objects: items.map((item) => this.itemResult(item)),
        error: failure,
      };
    }

    let commit: string | null = null;
    const sourceContentHash = computePlaybookSourceSnapshotIdentity({
      ...plan.candidate,
      sourceRevision: snapshot.sourceRevision,
      tree: snapshot.tree,
    }).contentHash;
    if (this.options.writeTransport) {
      const writeTransport = this.options.writeTransport;
      const message = commitMessage({
        batchId,
        drafts: plannedDrafts,
        source: actor.source,
        actor: actor.id,
        taskId: input.taskId,
      });
      const mirrorUpserts = new Map<string, Uint8Array>();
      const mirrorDeletes = new Set<string>();
      const coalescedPlanIds: string[] = [];
      const coalescedBatchIds = new Set<string>();
      const baseSourceContentHash = computePlaybookSourceSnapshotIdentity(snapshot).contentHash;
      for (const prior of this.store.listMirrorPlans()) {
        if (this.mirrorInFlight.has(prior.id)) continue;
        try {
          const parsed = JSON.parse(prior.plan) as {
            baseTree?: string;
            baseCommit?: string;
            sourceContentHash?: string;
            upserts?: Array<{ path: string; data: string }>;
            deletes?: string[];
            coalescedBatchIds?: string[];
          };
          if (
            parsed.baseTree !== snapshot.tree ||
            parsed.baseCommit !== snapshot.sourceRevision.commit ||
            parsed.sourceContentHash !== baseSourceContentHash
          )
            continue;
          coalescedPlanIds.push(prior.id);
          coalescedBatchIds.add(prior.id);
          for (const id of parsed.coalescedBatchIds ?? []) {
            if (typeof id === "string" && id && !this.mirrorInFlight.has(id))
              coalescedBatchIds.add(id);
          }
          for (const upsert of parsed.upserts ?? []) {
            if (typeof upsert.path !== "string" || typeof upsert.data !== "string") continue;
            mirrorUpserts.set(upsert.path, Buffer.from(upsert.data, "base64"));
            mirrorDeletes.delete(upsert.path);
          }
          for (const path of parsed.deletes ?? []) {
            if (typeof path !== "string") continue;
            mirrorUpserts.delete(path);
            mirrorDeletes.add(path);
          }
        } catch {
          // Ignore malformed stale plans; provenance validation handles them on retry.
        }
      }
      for (const upsert of plan.upserts) {
        mirrorUpserts.set(upsert.path, upsert.bytes);
        mirrorDeletes.delete(upsert.path);
      }
      for (const path of plan.deletes) {
        mirrorUpserts.delete(path);
        mirrorDeletes.add(path);
      }
      const mirrorUpsertList = [...mirrorUpserts.entries()]
        .map(([path, bytes]) => ({ path, bytes }))
        .sort((left, right) => (left.path < right.path ? -1 : 1));
      const mirrorDeleteList = [...mirrorDeletes].sort();
      this.store.saveMirrorPlan(
        batchId,
        JSON.stringify({
          baseTree: snapshot.tree,
          baseCommit: snapshot.sourceRevision.commit,
          message,
          contentHash: publishedContentHash,
          sourceContentHash,
          upserts: mirrorUpsertList.map((upsert) => ({
            path: upsert.path,
            data: Buffer.from(upsert.bytes).toString("base64"),
          })),
          deletes: mirrorDeleteList,
          coalescedBatchIds: [...coalescedBatchIds],
        })
      );
      for (const priorId of coalescedPlanIds) this.store.clearMirrorPlan(priorId);
      const mirror = async () => {
        const head = writeTransport.resolveHead
          ? await writeTransport.resolveHead()
          : { commit: snapshot.sourceRevision.commit, tree: snapshot.tree };
        const blobShas = new Map<string, string>();
        for (const upsert of mirrorUpsertList)
          blobShas.set(upsert.path, await writeTransport.createBlob(upsert.bytes));
        const entries: ContentRepoTreeEntry[] = [
          ...mirrorUpsertList.map((upsert) => ({
            path: upsert.path,
            sha: blobShas.get(upsert.path) ?? "",
          })),
          ...mirrorDeleteList.map((path) => ({ path, sha: null })),
        ];
        const tree = await writeTransport.createTree(head.tree, entries);
        const next = await writeTransport.createCommit({
          message,
          tree,
          parents: [head.commit],
        });
        await writeTransport.updateRef(next);
        return { commit: next, tree };
      };
      this.store.updateBatchMirror(batchId, { status: "pending" });
      if (this.options.asyncMirror) {
        this.mirrorInFlight.add(batchId);
        void mirror()
          .then((next) => {
            const updated = getPlaybookSnapshotStore().updateCurrentProvenance(
              snapshot.sourceRevision.commit,
              publishedContentHash,
              sourceContentHash,
              snapshot.tree,
              next.commit,
              next.tree
            );
            if (!updated) {
              const message = "Playbook provenance changed before mirror completed";
              this.store.updateBatchMirror(batchId, {
                status: "failed",
                error: message,
              });
              this.store.clearMirrorPlan(batchId);
              this.reconcileCoalescedMirrorBatches([...coalescedBatchIds], {
                status: "failed",
                error: message,
              });
              return;
            }
            this.store.updateBatchMirror(batchId, { status: "mirrored", commit: next.commit });
            this.store.clearMirrorPlan(batchId);
            this.reconcileCoalescedMirrorBatches([...coalescedBatchIds], {
              status: "mirrored",
              commit: next.commit,
            });
            this.syncMirrorBaselines();
          })
          .catch((error) => {
            const message = error instanceof Error ? error.message : String(error);
            this.store.updateBatchMirror(batchId, {
              status: "failed",
              error: message,
            });
            this.reconcileCoalescedMirrorBatches([...coalescedBatchIds], {
              status: "failed",
              error: message,
            });
          })
          .finally(() => this.mirrorInFlight.delete(batchId));
      } else {
        try {
          const mirrored = await mirror();
          commit = mirrored.commit;
          const updated = getPlaybookSnapshotStore().updateCurrentProvenance(
            snapshot.sourceRevision.commit,
            publishedContentHash,
            sourceContentHash,
            snapshot.tree,
            mirrored.commit,
            mirrored.tree
          );
          if (!updated) {
            const message = "Playbook provenance changed before mirror completed";
            this.store.updateBatchMirror(batchId, {
              status: "failed",
              error: message,
            });
            this.store.clearMirrorPlan(batchId);
            this.reconcileCoalescedMirrorBatches([...coalescedBatchIds], {
              status: "failed",
              error: message,
            });
          } else {
            this.store.updateBatchMirror(batchId, { status: "mirrored", commit });
            this.store.clearMirrorPlan(batchId);
            this.reconcileCoalescedMirrorBatches([...coalescedBatchIds], {
              status: "mirrored",
              commit,
            });
            this.syncMirrorBaselines();
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.store.updateBatchMirror(batchId, {
            status: "failed",
            error: message,
          });
          this.reconcileCoalescedMirrorBatches([...coalescedBatchIds], {
            status: "failed",
            error: message,
          });
        }
      }
    }

    const finishedAt = this.clock.now().getTime();
    const items = activeDrafts.map((draft) =>
      this.item(draft, batchId, adoptedKeys.has(draft.key) ? "unchanged" : "pushed", {
        hash: plan.hashes.get(draft.key) ?? null,
        commit,
        startedAt,
        finishedAt,
      })
    );
    this.finishBatch(batchId, "published", commit, null, items, startedAt, activeDrafts, revision);
    for (const draft of activeDrafts) this.store.deleteDraft(draft.key);
    return {
      batchId,
      status: "published",
      commit,
      objects: items.map((item) => this.itemResult(item)),
      error: null,
    };
  }

  /** Three-way merge one draft against the current remote using its edit baseline. */
  private draftPathMapper(draft: PlaybookDraftRecord): (path: string) => string {
    const kind = draft.kind as PlaybookObjectKind;
    const effectiveSlug = effectiveDraftSlug(draft);
    const localPaths = playbookObjectPaths(kind, effectiveSlug);
    const basePaths = playbookObjectPaths(kind, draft.slug);
    return (path) => {
      if (draft.operation !== "move" || draft.slug === effectiveSlug) return path;
      if (path === basePaths.document) return localPaths.document;
      if (basePaths.record && path === basePaths.record && localPaths.record)
        return localPaths.record;
      const prefix = `${basePaths.directory}assets/`;
      if (path.startsWith(prefix))
        return `${localPaths.directory}assets/${path.slice(prefix.length)}`;
      return path;
    };
  }

  private draftBaseFiles(draft: PlaybookDraftRecord): Map<string, Uint8Array> {
    const mapPath = this.draftPathMapper(draft);
    return new Map(draft.baseFiles.map((file) => [mapPath(file.path), decodeBase64(file.data)]));
  }

  /** Three-way merge one draft against the current remote using its edit baseline. */
  private mergeDraft(
    draft: PlaybookDraftRecord,
    object: PlaybookSourceObject | undefined,
    resolutions: PlaybookMergeResolution[]
  ) {
    const kind = draft.kind as PlaybookObjectKind;
    const localPaths = playbookObjectPaths(kind, effectiveDraftSlug(draft));
    const mapPath = this.draftPathMapper(draft);
    const base = this.draftBaseFiles(draft);
    const remote = new Map((object?.files ?? []).map((file) => [mapPath(file.path), file.bytes]));
    const local =
      draft.operation === "delete" ? new Map<string, Uint8Array>() : filesFromDraft(draft);
    return mergePlaybookFiles({
      prefix: draft.key,
      identity: {
        key: draft.key,
        kind: draft.kind,
        slug: effectiveDraftSlug(draft),
      },
      documentPath: localPaths.document,
      recordPath: localPaths.record,
      base,
      local,
      remote,
      resolutions,
    });
  }

  private recordMergeAudit(
    draft: PlaybookDraftRecord,
    batchId: string,
    result: "merged" | "conflict",
    failure: PlaybookActionError | null,
    startedAt: number
  ) {
    this.recordAudit(
      {
        action: "merge",
        actor: { id: draft.actor, source: draft.source as PlaybookActionSource },
        kind: draft.kind as PlaybookObjectKind,
        slug: effectiveDraftSlug(draft),
        baseHash: draft.baseHash,
        batchId,
      },
      startedAt,
      result,
      failure,
      null
    );
  }

  private async buildCommitPlan(
    snapshot: PlaybookSourceSnapshot,
    drafts: PlaybookDraftRecord[]
  ): Promise<PlaybookCommitPlan> {
    const current = new Map<string, Uint8Array>();
    for (const file of snapshot.files) current.set(file.path, file.bytes);
    for (const file of snapshot.artifacts) current.set(file.path, file.bytes);
    const target = new Map(current);
    const claimed = new Map<string, string>();
    for (const draft of drafts) {
      const kind = draft.kind as PlaybookObjectKind;
      const baseObject = sourceObject(snapshot, kind, draft.slug);
      const basePaths = baseObject ? baseObject.files.map((file) => file.path) : [];
      const baseArtifacts = baseObject?.generatedArtifacts.map((artifact) => artifact.path) ?? [];
      const effectiveSlug = effectiveDraftSlug(draft);
      const paths = playbookObjectPaths(kind, effectiveSlug);
      const files = filesFromDraft(draft);
      if (draft.operation !== "delete") {
        this.assertDraftPaths(kind, effectiveSlug, files);
        this.assertResourceLimits(files, paths.directory);
      }
      const owned = new Set([...basePaths, ...baseArtifacts]);
      for (const path of files.keys()) {
        const owner = claimed.get(path);
        if (owner && owner !== draft.key)
          invalid(`Playbook path is written by multiple objects: ${path}`, path);
        claimed.set(path, draft.key);
        if (!owned.has(path) && current.has(path))
          invalid(`Playbook path is already used by another object: ${path}`, path);
      }
      for (const path of basePaths) target.delete(path);
      if (draft.operation === "delete" || draft.operation === "move")
        for (const path of baseArtifacts) target.delete(path);
      if (draft.operation === "delete") continue;
      for (const [path, bytes] of files) target.set(path, bytes);
      if (draft.operation === "move" && paths.artifact) {
        const artifact = baseObject?.generatedArtifacts.find(
          (entry) => entry.kind === "topic-report" || entry.kind === "project-fingerprint"
        );
        if (artifact) target.set(paths.artifact, artifact.file.bytes);
      }
    }
    this.applyMoveReferences(snapshot, drafts, target);
    const validation = await validatePlaybookCandidateFiles(target, {
      generatedAt: this.clock.now().toISOString(),
    });
    const candidate = validation.snapshot;
    const hashes = new Map<string, string>();
    for (const draft of drafts) {
      if (draft.operation === "delete") continue;
      const effectiveSlug = effectiveDraftSlug(draft);
      const object = sourceObject(candidate, draft.kind as PlaybookObjectKind, effectiveSlug);
      if (!object) invalid(`Playbook candidate is missing object: ${draft.kind}:${effectiveSlug}`);
      hashes.set(draft.key, object.sourceHash);
    }
    const upserts: Array<{ path: string; bytes: Uint8Array }> = [];
    const deletes: string[] = [];
    for (const [path, bytes] of target) {
      const existing = current.get(path);
      if (!existing || !sameBytes(existing, bytes)) upserts.push({ path, bytes });
    }
    for (const path of current.keys()) if (!target.has(path)) deletes.push(path);
    upserts.sort((left, right) => (left.path < right.path ? -1 : 1));
    deletes.sort();
    return { upserts, deletes, hashes, candidate };
  }

  private applyMoveReferences(
    snapshot: PlaybookSourceSnapshot,
    drafts: PlaybookDraftRecord[],
    target: Map<string, Uint8Array>
  ) {
    for (const draft of drafts) {
      if (draft.operation !== "move" || !draft.targetSlug) continue;
      const kind = draft.kind as PlaybookObjectKind;
      const oldSlug = effectiveDraftSlug({ slug: draft.slug, targetSlug: null });
      const newSlug = draft.targetSlug;
      if (kind === "topic") {
        for (const policy of snapshot.policies) {
          if (policy.frontmatter.primary_topic !== oldSlug) continue;
          this.mutateDocument(target, policy.path, (frontmatter) => ({
            ...frontmatter,
            primary_topic: newSlug,
          }));
        }
      }
      if (kind === "project") {
        for (const topic of snapshot.topics) {
          const related = topic.frontmatter.related_projects;
          if (!Array.isArray(related) || !related.includes(oldSlug)) continue;
          this.mutateDocument(target, topic.path, (frontmatter) => ({
            ...frontmatter,
            related_projects: (frontmatter.related_projects as unknown[]).map((value) =>
              value === oldSlug ? newSlug : value
            ),
          }));
        }
      }
      if (kind === "policy") {
        for (const policy of snapshot.policies) {
          const dependencies = policy.frontmatter.policy_dependencies;
          if (!Array.isArray(dependencies) || !dependencies.includes(oldSlug)) continue;
          this.mutateDocument(target, policy.path, (frontmatter) => ({
            ...frontmatter,
            policy_dependencies: (frontmatter.policy_dependencies as unknown[]).map((value) =>
              value === oldSlug ? newSlug : value
            ),
          }));
        }
      }
    }
  }

  private mutateDocument(
    target: Map<string, Uint8Array>,
    path: string,
    mutate: (frontmatter: Record<string, unknown>) => Record<string, unknown>
  ) {
    const bytes = target.get(path);
    if (!bytes) return;
    const text = new TextDecoder().decode(bytes);
    target.set(path, textBytes(updatePlaybookFrontmatter(text, mutate)));
  }

  private assertDraftPaths(
    kind: PlaybookObjectKind,
    slug: string,
    files: ReadonlyMap<string, Uint8Array>
  ) {
    const paths = playbookObjectPaths(kind, slug);
    if (!files.has(paths.document))
      invalid(`Playbook ${kind} draft is missing its document: ${paths.document}`, paths.document);
    if (kind === "project" && !files.has(paths.record ?? ""))
      invalid(`Playbook project draft is missing its record`, paths.record ?? undefined);
    for (const path of files.keys()) {
      if (path === paths.document) continue;
      if (paths.record && path === paths.record) continue;
      if ((kind === "topic" || kind === "policy") && path.startsWith(`${paths.directory}assets/`))
        continue;
      invalid(`Playbook draft file is outside the object: ${path}`, path);
    }
    if (kind === "topic" || kind === "policy") {
      const document = files.get(paths.document);
      if (document) {
        const frontmatter = parsePlaybookDocumentText(
          new TextDecoder().decode(document)
        ).frontmatter;
        if (frontmatter.slug !== slug)
          invalid(`Playbook draft slug does not match its path: ${paths.document}`, paths.document);
      }
    }
  }

  private assertResourceLimits(files: ReadonlyMap<string, Uint8Array>, directory: string) {
    const prefix = `${directory}assets/`;
    const resources = [...files].filter(([path]) => path.startsWith(prefix));
    if (resources.length > PLAYBOOK_MAX_RESOURCE_COUNT)
      invalid(`Playbook object has more than ${PLAYBOOK_MAX_RESOURCE_COUNT} resources`);
    for (const [path, bytes] of resources) {
      if (bytes.byteLength > PLAYBOOK_MAX_RESOURCE_BYTES)
        invalid(
          `Playbook resource exceeds ${PLAYBOOK_MAX_RESOURCE_BYTES} bytes: ${path} (${bytes.byteLength})`,
          path
        );
      describePlaybookResource(path.slice(directory.length), bytes);
    }
  }

  private saveDraftMutation(input: {
    draft: PlaybookDraftRecord | null;
    kind: PlaybookObjectKind;
    slug: string;
    targetSlug: string | null;
    operation: PlaybookDraftOperation;
    baseHash: string | null;
    baseCommit: string | null;
    files: Map<string, Uint8Array>;
    baseFiles: PlaybookStoredFile[];
    actor: PlaybookActor;
    revision?: ContentRevisionContext;
  }): PlaybookDraftRecord {
    const now = this.clock.now().getTime();
    const saved: PlaybookDraftRecord = {
      key: playbookObjectKey(input.kind, input.slug),
      kind: input.kind,
      slug: input.slug,
      operation: input.operation,
      targetSlug: input.targetSlug,
      baseHash: input.baseHash,
      baseCommit: input.baseCommit,
      status: "draft",
      files: draftStoredFiles(input.files),
      baseFiles: input.baseFiles,
      pushedHash: null,
      actor: input.actor.id,
      source: input.actor.source,
      commit: null,
      error: null,
      createdAt: input.draft?.createdAt ?? now,
      updatedAt: now,
    };
    const write = () => {
      if (input.draft && input.draft.key !== saved.key) this.store.deleteDraft(input.draft.key);
      this.store.saveDraft(saved);
    };
    if (!input.revision) {
      write();
      return saved;
    }
    // A draft write replaces the draft; an object write replaces the stored files.
    // There is no third case: a write with neither has no pre-state to record.
    const replaced = input.draft ? filesFromDraft(input.draft) : filesFromStored(input.baseFiles);
    runContentWriteTransaction((tx) => {
      write();
      recordDraftRevision(tx, {
        kind: input.kind,
        // The saved key is where the draft lives after this write; a moved
        // pending create changes it, and the after-state lookup reads that key.
        slug: saved.slug,
        files: replaced,
        changeKind: "update_draft",
        revision: input.revision as ContentRevisionContext,
        createdAt: now,
      });
    });
    return saved;
  }

  private resourceMap(
    kind: PlaybookObjectKind,
    slug: string,
    draft: PlaybookDraftRecord | null,
    object: PlaybookSourceObject | undefined
  ): Map<string, PlaybookResourceView> {
    if (kind === "project") return new Map();
    if (draft?.operation === "delete") return new Map();
    const effectiveSlug = draft ? effectiveDraftSlug(draft) : slug;
    const paths = playbookObjectPaths(kind, effectiveSlug);
    const resources = new Map<string, PlaybookResourceView>();
    const draftFiles = draft ? filesFromDraft(draft) : null;
    for (const resource of object?.resources ?? []) {
      if (draftFiles && !draftFiles.has(resource.path)) continue;
      resources.set(
        resource.relativePath,
        resourceView(resource.path, resource.relativePath, resource.file.bytes)
      );
    }
    if (draft) {
      const prefix = `${paths.directory}assets/`;
      for (const [path, bytes] of filesFromDraft(draft)) {
        if (!path.startsWith(prefix)) continue;
        const relativePath = path.slice(paths.directory.length);
        resources.set(relativePath, resourceView(path, relativePath, bytes));
      }
    }
    return resources;
  }

  private summary(
    snapshot: PlaybookSourceSnapshot,
    kind: PlaybookObjectKind,
    slug: string,
    draft: PlaybookDraftRecord | null
  ): PlaybookObjectSummary {
    const object = sourceObject(snapshot, kind, draft?.slug ?? slug);
    const paths = playbookObjectPaths(kind, slug);
    return {
      key: draft?.key ?? playbookObjectKey(kind, slug),
      kind,
      slug,
      path: paths.document,
      visibility: object ? objectVisibility(object) : "unknown",
      baseHash: object?.sourceHash ?? null,
      baseCommit: object ? snapshot.sourceRevision.commit : null,
      draft: draft ? this.draftView(draft) : null,
    };
  }

  private draftView(draft: PlaybookDraftRecord): PlaybookDraftView {
    return {
      key: draft.key,
      kind: draft.kind,
      slug: draft.slug,
      effectiveSlug: effectiveDraftSlug(draft),
      operation: draft.operation,
      targetSlug: draft.targetSlug,
      baseHash: draft.baseHash,
      baseCommit: draft.baseCommit,
      status: draft.status,
      commit: draft.commit,
      pushedHash: draft.pushedHash,
      error: draft.error,
      actor: draft.actor,
      source: draft.source,
      updatedAt: draft.updatedAt,
    };
  }

  /** The adopted version every admin read must share with public reads. */
  private async adoptedEdition(): Promise<PlaybookEditionView> {
    const edition = await this.readEdition();
    if (!edition)
      throw new ActionResultFailure("unavailable", "No Playbook version has been adopted");
    return edition;
  }

  /** Browsing needs the complete source library snapshot persisted with the version. */
  private async adoptedSource(): Promise<PlaybookSourceSnapshot> {
    const edition = await this.adoptedEdition();
    if (process.env.STYLE_PLAYBOOK_LEGACY_READS === "1" && edition.sourceSnapshot)
      return edition.sourceSnapshot;
    const content = edition.sourceSnapshot
      ? buildPlaybookSourceSnapshotFromContent(edition.sourceRevision, edition.sourceSnapshot.tree)
      : null;
    if (content) return content;
    if (!edition.sourceSnapshot)
      throw new ActionResultFailure(
        "unavailable",
        "The adopted Playbook version has no source snapshot"
      );
    return edition.sourceSnapshot;
  }

  private async runAction<T>(
    meta: {
      action: string;
      actor: PlaybookActor;
      kind: PlaybookObjectKind;
      slug: string;
      baseHash?: string | null;
    },
    work: () => Promise<{ value: T; commit?: string | null }>
  ): Promise<PlaybookActionResult<T>> {
    const startedAt = this.clock.now().getTime();
    try {
      const result = await work();
      const draft = this.store.findDraft(meta.kind, meta.slug);
      this.recordAudit(
        { ...meta, baseHash: draft?.baseHash ?? meta.baseHash },
        startedAt,
        "ok",
        null,
        result.commit ?? null
      );
      return { ok: true, value: result.value };
    } catch (error) {
      if (isPlaybookSourceAbort(error)) throw error;
      const failure = this.toActionError(error);
      this.recordAudit(meta, startedAt, "failed", failure, null);
      return { ok: false, error: failure };
    }
  }

  private recordAudit(
    meta: {
      action: string;
      actor: PlaybookActor;
      kind: PlaybookObjectKind;
      slug: string;
      baseHash?: string | null;
      batchId?: string;
    },
    startedAt: number,
    result: string,
    failure: PlaybookActionError | null,
    commit: string | null
  ) {
    const finishedAt = this.clock.now().getTime();
    this.store.recordAudit({
      id: this.generateId(),
      batchId: meta.batchId ?? null,
      actor: meta.actor.id,
      source: meta.actor.source,
      action: meta.action,
      kind: meta.kind,
      slug: meta.slug,
      result,
      baseHash: meta.baseHash ?? null,
      commit,
      errorCode: failure?.code ?? null,
      error: failure?.message ?? null,
      reason: null,
      startedAt,
      finishedAt,
      durationMs: Math.max(0, finishedAt - startedAt),
    });
  }

  private recordMirrorRetryAudit(
    actor: PlaybookActor,
    batchId: string,
    startedAt: number,
    result: "mirrored" | "failed",
    errorCode: PlaybookActionErrorCode | null,
    error: string | null,
    commit: string | null,
    reason: string | null
  ) {
    const finishedAt = this.clock.now().getTime();
    this.store.recordAudit({
      id: this.generateId(),
      batchId,
      actor: actor.id,
      source: actor.source,
      action: "mirror_retry",
      kind: null,
      slug: null,
      result,
      baseHash: null,
      commit,
      errorCode,
      error,
      reason,
      startedAt,
      finishedAt,
      durationMs: Math.max(0, finishedAt - startedAt),
    });
  }

  private finishBatch(
    batchId: string,
    status: PlaybookBatchStatus,
    commit: string | null,
    failure: PlaybookActionError | null,
    items: PlaybookBatchItemRecord[],
    startedAt: number,
    drafts?: PlaybookDraftRecord[],
    revision: number | null = null
  ) {
    const finishedAt = this.clock.now().getTime();
    this.store.saveItems(items);
    this.store.finishBatch(batchId, {
      status,
      commit,
      revision,
      errorCode: failure?.code ?? null,
      error: failure?.message ?? null,
      completedAt: finishedAt,
      durationMs: Math.max(0, finishedAt - startedAt),
    });
    for (const draft of drafts ?? []) {
      const item = items.find((entry) => entry.key === draft.key);
      if (!item) continue;
      const nextStatus: PlaybookDraftStatus =
        status === "published"
          ? "pushed"
          : status === "conflict"
            ? "conflict"
            : status === "failed"
              ? "upstream-failed"
              : draft.status;
      this.store.saveDraft({
        ...draft,
        status: nextStatus,
        commit: status === "published" ? commit : draft.commit,
        pushedHash: status === "published" ? (item.hash ?? draft.pushedHash) : draft.pushedHash,
        error: item.error,
        updatedAt: finishedAt,
      });
      this.recordAudit(
        {
          action: "publish",
          actor: { id: draft.actor, source: draft.source as PlaybookActionSource },
          kind: draft.kind as PlaybookObjectKind,
          slug: draft.slug,
          baseHash: draft.baseHash,
          batchId,
        },
        startedAt,
        item.status,
        item.errorCode
          ? { code: item.errorCode as PlaybookActionErrorCode, message: item.error ?? "" }
          : null,
        commit
      );
    }
  }

  private item(
    draft: PlaybookDraftRecord,
    batchId: string,
    status: PlaybookBatchItemStatus,
    extra: {
      hash?: string | null;
      commit?: string | null;
      errorCode?: string | null;
      error?: string | null;
      path?: string | null;
      startedAt: number;
      finishedAt?: number;
    }
  ): PlaybookBatchItemRecord {
    return {
      batchId,
      key: draft.key,
      kind: draft.kind,
      slug: effectiveDraftSlug(draft),
      action: draft.operation,
      status,
      baseHash: draft.baseHash,
      baseCommit: draft.baseCommit,
      commit: extra.commit ?? null,
      hash: extra.hash ?? null,
      errorCode: extra.errorCode ?? null,
      error: extra.error ?? null,
      path: extra.path ?? null,
      startedAt: extra.startedAt,
      finishedAt: extra.finishedAt ?? this.clock.now().getTime(),
    };
  }

  private itemResult(
    item: PlaybookBatchItemRecord,
    conflicts?: PlaybookMergeConflict[]
  ): PlaybookPublishObjectResult {
    return {
      key: item.key,
      kind: item.kind as PlaybookObjectKind,
      slug: item.slug,
      operation: item.action,
      status: item.status,
      baseHash: item.baseHash,
      baseCommit: item.baseCommit,
      commit: item.commit,
      hash: item.hash,
      error: item.errorCode
        ? {
            code: item.errorCode as PlaybookActionErrorCode,
            message: item.error ?? "",
            path: item.path ?? undefined,
            ...(conflicts?.length ? { conflicts } : {}),
          }
        : null,
    };
  }

  private errorItems(
    batchId: string,
    objects: Array<{ kind: PlaybookObjectKind; slug: string; key: string }>,
    drafts: PlaybookDraftRecord[],
    failure: PlaybookActionError,
    startedAt: number
  ): PlaybookBatchItemRecord[] {
    return objects.map((entry) => {
      const draft = drafts.find((candidate) => candidate.key === entry.key);
      if (draft)
        return this.item(draft, batchId, "invalid", {
          errorCode: failure.code,
          error: failure.message,
          path: this.errorPath(draft, failure),
          startedAt,
        });
      return {
        batchId,
        key: entry.key,
        kind: entry.kind,
        slug: entry.slug,
        action: "update",
        status: "invalid" as PlaybookBatchItemStatus,
        baseHash: null,
        baseCommit: null,
        commit: null,
        hash: null,
        errorCode: failure.code,
        error: failure.message,
        path: null,
        startedAt,
        finishedAt: this.clock.now().getTime(),
      };
    });
  }

  private errorPath(draft: PlaybookDraftRecord, failure: PlaybookActionError): string | null {
    if (!failure.message) return null;
    for (const file of draft.files) if (failure.message.includes(file.path)) return file.path;
    return null;
  }

  private reconcileDrafts(snapshot: PlaybookSourceSnapshot) {
    const commit = snapshot.sourceRevision.commit;
    for (const draft of this.store.listDrafts()) {
      if (draft.status !== "pushed") continue;
      const object = sourceObject(
        snapshot,
        draft.kind as PlaybookObjectKind,
        effectiveDraftSlug(draft)
      );
      const adopted =
        commit === draft.commit ||
        (object !== undefined &&
          draft.pushedHash !== null &&
          object.sourceHash === draft.pushedHash);
      if (adopted) {
        this.store.deleteDraft(draft.key);
        continue;
      }
      if (!object) continue;
      if (draft.operation === "move" || object.sourceHash !== draft.baseHash)
        this.store.saveDraft({
          ...draft,
          status: "superseded",
          updatedAt: this.clock.now().getTime(),
        });
    }
  }

  private toActionError(error: unknown): PlaybookActionError {
    return toPlaybookActionError(error);
  }
}

/** Maps a raw service failure (for example a source read error) to the API error shape. */
export function toPlaybookActionError(error: unknown): PlaybookActionError {
  if (error instanceof ActionResultFailure) {
    return {
      code: error.code,
      message: error.message,
      path: error.path,
      blockers: error.blockers,
    };
  }
  if (error instanceof ContentRepoError) {
    return {
      code: error.kind === "conflict" ? "base-conflict" : "upstream",
      message: error.message,
    };
  }
  return {
    code: "validation",
    message: error instanceof Error ? error.message : String(error),
  };
}

interface PreviewCatalog {
  project_details: Array<{
    item: { slug: string; description?: string | null };
    title: string;
    preamble: string;
    sections: PlaybookPreviewSection[];
  }>;
  topic_details: Array<{
    item: { slug: string; token: string; description?: string | null };
    preamble: string;
    sections: PlaybookPreviewSection[];
    policy_skills: PlaybookPolicySkillDetail[];
  }>;
}

function previewFromCatalog(
  catalog: PreviewCatalog,
  kind: PlaybookObjectKind,
  slug: string
): PlaybookPreviewDocument | null {
  if (kind === "project") {
    const detail = catalog.project_details.find((entry) => entry.item.slug === slug);
    if (!detail) return null;
    return {
      title: detail.title,
      description: detail.item.description ?? null,
      preamble: detail.preamble,
      sections: detail.sections,
      resources: [],
    };
  }
  if (kind === "topic") {
    const detail = catalog.topic_details.find((entry) => entry.item.slug === slug);
    if (!detail) return null;
    return {
      title: detail.item.token,
      description: detail.item.description ?? null,
      preamble: detail.preamble,
      sections: detail.sections,
      resources: [],
    };
  }
  for (const topic of catalog.topic_details) {
    const policy = topic.policy_skills.find((entry) => entry.summary.slug === slug);
    if (!policy) continue;
    return {
      title: policy.summary.name,
      description: policy.summary.description,
      preamble: policy.instruction_markdown,
      sections: [],
      resources: policy.resources.map((resource) => ({
        path: resource.path,
        text: resource.content,
      })),
    };
  }
  return null;
}

function draftPreview(slug: string, text: string, updatedAt: number): PlaybookDraftPreview {
  const parsed = parsePlaybookDocumentText(text);
  const frontmatter = parsed.frontmatter;
  const titleValue = frontmatter.name ?? frontmatter.project;
  const title = typeof titleValue === "string" && titleValue.trim() ? titleValue : slug;
  const visibilityValue = frontmatter.catalog_visibility ?? frontmatter.visibility;
  return {
    title,
    markdown: parsed.body,
    visibility:
      visibilityValue === "public" || visibilityValue === "private" ? visibilityValue : "unknown",
    updatedAt,
  };
}

function resourceBytes(input: { text?: string; base64?: string }): Uint8Array {
  if (input.text !== undefined && input.base64 !== undefined)
    invalid("Playbook resource accepts either text or base64, not both");
  if (input.text !== undefined) return textBytes(input.text);
  if (input.base64 !== undefined) return decodeBase64(input.base64);
  return new Uint8Array();
}

function normalizeRelativeResource(path: string): string {
  const normalized = path.startsWith("assets/") ? path : `assets/${path}`;
  describePlaybookResource(normalized, new Uint8Array());
  return normalized;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1)
    if (left[index] !== right[index]) return false;
  return true;
}

let sharedService: PlaybookActionService | null = null;

/** Process-wide administrator service so the GitHub source cache survives requests. */
export function getPlaybookActionService(): PlaybookActionService {
  sharedService ??= createPlaybookActionServiceFromEnv();
  return sharedService;
}

export function createPlaybookActionServiceFromEnv(
  env: Record<string, string | undefined> = process.env
): PlaybookActionService {
  const config = readPlaybookGitHubSourceConfig(env);
  const readToken = config.token;
  const writeToken = env.STYLE_PLAYBOOK_GITHUB_WRITE_TOKEN?.trim() || null;
  const sourceTransport = readToken ? createPlaybookSourceSnapshotTransport(readToken) : null;
  const writeTransport: ContentRepoTransport | null = writeToken
    ? createContentRepoTransport({
        repository: config.repository,
        ref: config.ref,
        token: writeToken,
      })
    : null;
  return new PlaybookActionService({
    config,
    sourceTransport,
    writeTransport,
    asyncMirror: true,
  });
}
