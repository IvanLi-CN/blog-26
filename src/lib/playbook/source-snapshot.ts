import { load as loadYaml } from "js-yaml";
import { z } from "zod";
import type { PlaybookGitHubSourceConfig } from "./github-source";
import { encodeJson, sha256 } from "./manifest";
import { githubRefSchema, githubRepositorySchema, slugSchema } from "./schema";
import {
  PlaybookSourceSnapshotInvalidError,
  PlaybookSourceSnapshotReadError,
  type PlaybookSourceSnapshotTransport,
  type PlaybookSourceTreeEntry,
} from "./source-snapshot-transport";
import type { PlaybookGitHubSourceRevision } from "./types";

export const PLAYBOOK_SOURCE_PREFIXES = {
  topics: "skills/style-playbook/references/topics/",
  projects: "skills/style-playbook/references/projects/",
  projectRecords: "skills/style-playbook/references/data/projects/",
  policies: "skills/policies/",
} as const;

export const PLAYBOOK_SOURCE_ARTIFACT_PREFIXES = {
  topicReports: "skills/style-playbook/references/data/topics/",
  projectFingerprints: "skills/style-playbook/references/data/fingerprints/",
} as const;

const MAX_SLUG_LENGTH = 128;
const COMMIT_PATTERN = /^[a-f0-9]{40}$/u;
const mappingSchema = z.record(z.string(), z.unknown());

export type PlaybookSourceObjectKind = "topic" | "project" | "policy";
export type PlaybookSourceVisibility = "public" | "private" | null;
export type PlaybookSourceArtifactKind = "topic-report" | "project-fingerprint";

export interface PlaybookSourceFile {
  path: string;
  blobSha: string;
  sha256: string;
  bytes: Uint8Array;
  text: string | null;
}

export interface PlaybookSourceResource {
  path: string;
  relativePath: string;
  file: PlaybookSourceFile;
}

export interface PlaybookSourceGeneratedArtifact {
  kind: PlaybookSourceArtifactKind;
  path: string;
  file: PlaybookSourceFile;
  metadata: unknown;
}

interface PlaybookSourceObjectBase {
  slug: string;
  path: string;
  frontmatter: Record<string, unknown>;
  body: string;
  sourceHash: string;
  files: PlaybookSourceFile[];
  resources: PlaybookSourceResource[];
  generatedArtifacts: PlaybookSourceGeneratedArtifact[];
  visibility: PlaybookSourceVisibility;
}

export interface PlaybookSourceTopic extends PlaybookSourceObjectBase {
  kind: "topic";
}

export interface PlaybookSourceProject extends PlaybookSourceObjectBase {
  kind: "project";
  record: PlaybookSourceFile;
  recordMetadata: Record<string, unknown>;
  sourceVisibility: PlaybookSourceVisibility;
}

export interface PlaybookSourcePolicy extends PlaybookSourceObjectBase {
  kind: "policy";
}

export type PlaybookSourceObject =
  | PlaybookSourceTopic
  | PlaybookSourceProject
  | PlaybookSourcePolicy;

export interface PlaybookSourceSnapshot {
  sourceRevision: PlaybookGitHubSourceRevision;
  /** GitHub tree SHA of the resolved commit; part of the source identity. */
  tree: string;
  contentHash: string;
  files: PlaybookSourceFile[];
  artifacts: PlaybookSourceFile[];
  topics: PlaybookSourceTopic[];
  projects: PlaybookSourceProject[];
  policies: PlaybookSourcePolicy[];
}

export type PlaybookSourceSnapshotStatus = "ready" | "unconfigured" | "failed" | "invalid";

export type PlaybookSourceSnapshotResult =
  | { status: "ready"; snapshot: PlaybookSourceSnapshot; checkedAt: string }
  | { status: "unconfigured"; repository: string; ref: string; checkedAt: string }
  | {
      status: "failed" | "invalid";
      repository: string;
      ref: string;
      message: string;
      checkedAt: string;
    };

export interface PlaybookSourceSnapshotClock {
  now(): Date;
}

export interface PlaybookSourceSnapshotCache {
  get(input: { repository: string; commit: string }): PlaybookSourceSnapshot | undefined;
  set(snapshot: PlaybookSourceSnapshot): void;
  findLatest(input: { repository: string; ref: string }): PlaybookSourceSnapshot | undefined;
}

export type PlaybookSourceProgress =
  | { phase: "revision" }
  | { phase: "tree" }
  | { phase: "files"; done: number; total: number }
  | { phase: "parse"; done: number; total: number }
  | { phase: "validate" }
  | { phase: "project" }
  | { phase: "switch" };

export interface PlaybookSourceControl {
  /** Aborts the read. An aborted read rejects instead of returning a failure result. */
  signal?: AbortSignal;
  /** Reports read stages; concurrent readers of the same commit all observe the progress. */
  onProgress?: (progress: PlaybookSourceProgress) => void;
}

export interface PlaybookSourceSnapshotReaderOptions extends PlaybookSourceControl {
  transport: PlaybookSourceSnapshotTransport;
  cache?: PlaybookSourceSnapshotCache;
  clock?: PlaybookSourceSnapshotClock;
}

/** True for AbortSignal cancellation surfaces (DOMException or reason object). */
export function isPlaybookSourceAbort(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && "name" in error && error.name === "AbortError"
  );
}

export type PlaybookSourceSnapshotConfig = PlaybookGitHubSourceConfig;

const systemClock: PlaybookSourceSnapshotClock = { now: () => new Date() };
const defaultCache = createPlaybookSourceSnapshotCache();

export function createPlaybookSourceSnapshotCache(): PlaybookSourceSnapshotCache {
  const byCommit = new Map<string, PlaybookSourceSnapshot>();
  const latestByRef = new Map<string, PlaybookSourceSnapshot>();
  const key = (repository: string, value: string) => `${repository}\u0000${value}`;
  return {
    get: ({ repository, commit }) => byCommit.get(key(repository, commit)),
    set: (snapshot) => {
      const revision = snapshot.sourceRevision;
      byCommit.set(key(revision.repository, revision.commit), snapshot);
      latestByRef.set(key(revision.repository, revision.ref), snapshot);
    },
    findLatest: ({ repository, ref }) => latestByRef.get(key(repository, ref)),
  };
}

interface DocumentEntry {
  path: string;
  slug: string;
  kind: PlaybookSourceObjectKind;
}

interface ResourceEntry {
  path: string;
  slug: string;
  kind: "topic" | "policy";
  relativePath: string;
}

interface RecordEntry {
  path: string;
  slug: string;
}

interface ArtifactEntry {
  path: string;
  slug: string;
  kind: PlaybookSourceArtifactKind;
}

interface ClassifiedTree {
  documents: DocumentEntry[];
  resources: ResourceEntry[];
  records: RecordEntry[];
  artifacts: ArtifactEntry[];
}

interface TopicGroup {
  slug: string;
  document: DocumentEntry | null;
  resources: ResourceEntry[];
}

interface PolicyGroup {
  slug: string;
  document: DocumentEntry | null;
  resources: ResourceEntry[];
}

function invalid(message: string, options?: ErrorOptions): never {
  throw new PlaybookSourceSnapshotInvalidError(message, options);
}

/** Keep the underlying transport cause in the persisted read error. */
function readErrorDetail(error: unknown): string {
  if (!(error instanceof Error)) return `: ${String(error)}`;
  const cause =
    error.cause instanceof Error && error.cause.message ? ` (${error.cause.message})` : "";
  return `: ${error.message}${cause}`;
}

function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertSafePath(path: string) {
  const segments = path.split("/");
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.endsWith("/") ||
    path.includes("\\") ||
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        [...segment].some((char) => {
          const code = char.codePointAt(0) ?? 0;
          return code < 32 || code === 127;
        })
    )
  )
    invalid(`Playbook source path is not a safe repository-relative path: ${path}`);
}

function assertSlug(slug: string, path: string) {
  if (slug.length > MAX_SLUG_LENGTH || !slugSchema.safeParse(slug).success)
    invalid(`Playbook source slug is invalid: ${path}`);
}

function isUnderPrefix(path: string) {
  return [
    ...Object.values(PLAYBOOK_SOURCE_PREFIXES),
    ...Object.values(PLAYBOOK_SOURCE_ARTIFACT_PREFIXES),
  ].some((prefix) => path.startsWith(prefix));
}

/**
 * VCS placeholders keep an otherwise empty directory tracked. They carry no content and
 * must never fail classification: upstream checks in `.gitkeep` for empty topic, project,
 * record and fingerprint roots.
 */
const VCS_PLACEHOLDER_PATTERN = /(^|\/)(\.gitkeep|\.keep|\.gitignore|\.DS_Store)$/u;

/**
 * Directory-level index files are documentation for the source library, not content
 * objects: upstream emits `topics/index.md` alongside the per-topic directories.
 */
const PREFIX_INDEX_PATTERN = /(^|\/)index\.md$/u;

function parseDocumentPath(
  path: string,
  prefix: string,
  documentName: string,
  kind: "topic" | "policy",
  slots: ClassifiedTree
) {
  const rest = path.slice(prefix.length);
  const separator = rest.indexOf("/");
  if (separator <= 0) invalid(`Playbook source ${kind} path is invalid: ${path}`);
  const slug = rest.slice(0, separator);
  assertSlug(slug, path);
  const tail = rest.slice(separator + 1);
  if (tail === documentName) {
    slots.documents.push({ kind, slug, path });
    return;
  }
  if (tail.startsWith("assets/") && tail.length > "assets/".length) {
    slots.resources.push({ kind, slug, path, relativePath: tail });
    return;
  }
  invalid(`Playbook source ${kind} path is unexpected: ${path}`);
}

function parseProjectPath(path: string, prefix: string, extension: string, slots: ClassifiedTree) {
  const rest = path.slice(prefix.length);
  if (rest.includes("/") || !rest.endsWith(extension) || rest.length === extension.length)
    invalid(`Playbook source project path is unexpected: ${path}`);
  const slug = rest.slice(0, -extension.length);
  assertSlug(slug, path);
  if (extension === ".json") slots.records.push({ path, slug });
  else slots.documents.push({ kind: "project", slug, path });
}

function parseArtifactPath(path: string, prefix: string, kind: PlaybookSourceArtifactKind) {
  const rest = path.slice(prefix.length);
  if (rest.includes("/") || !rest.endsWith(".json") || rest.length === ".json".length)
    invalid(`Playbook source artifact path is unexpected: ${path}`);
  const slug = rest.slice(0, -".json".length);
  assertSlug(slug, path);
  return { path, slug, kind };
}

function classifyTree(entries: PlaybookSourceTreeEntry[]): ClassifiedTree {
  const slots: ClassifiedTree = { documents: [], resources: [], records: [], artifacts: [] };
  const seenPaths = new Set<string>();
  for (const entry of entries) {
    if (!isUnderPrefix(entry.path)) continue;
    assertSafePath(entry.path);
    if (seenPaths.has(entry.path))
      invalid(`Playbook source tree contains a duplicate path: ${entry.path}`);
    seenPaths.add(entry.path);
    if (entry.type === "tree") continue;
    if (VCS_PLACEHOLDER_PATTERN.test(entry.path)) continue;
    if (PREFIX_INDEX_PATTERN.test(entry.path)) continue;
    if (entry.type === "commit")
      invalid(`Playbook source path must be a file, not a submodule: ${entry.path}`);
    if (!COMMIT_PATTERN.test(entry.sha))
      invalid(`Playbook source blob SHA is invalid: ${entry.path}`);

    if (entry.path.startsWith(PLAYBOOK_SOURCE_PREFIXES.topics)) {
      parseDocumentPath(entry.path, PLAYBOOK_SOURCE_PREFIXES.topics, "TOPIC.md", "topic", slots);
      continue;
    }
    if (
      entry.path.startsWith(PLAYBOOK_SOURCE_PREFIXES.projects) &&
      !entry.path.startsWith(PLAYBOOK_SOURCE_PREFIXES.projectRecords)
    ) {
      parseProjectPath(entry.path, PLAYBOOK_SOURCE_PREFIXES.projects, ".md", slots);
      continue;
    }
    if (entry.path.startsWith(PLAYBOOK_SOURCE_PREFIXES.projectRecords)) {
      parseProjectPath(entry.path, PLAYBOOK_SOURCE_PREFIXES.projectRecords, ".json", slots);
      continue;
    }
    if (entry.path.startsWith(PLAYBOOK_SOURCE_PREFIXES.policies)) {
      parseDocumentPath(entry.path, PLAYBOOK_SOURCE_PREFIXES.policies, "SKILL.md", "policy", slots);
      continue;
    }
    if (entry.path.startsWith(PLAYBOOK_SOURCE_ARTIFACT_PREFIXES.topicReports)) {
      slots.artifacts.push(
        parseArtifactPath(
          entry.path,
          PLAYBOOK_SOURCE_ARTIFACT_PREFIXES.topicReports,
          "topic-report"
        )
      );
      continue;
    }
    if (entry.path.startsWith(PLAYBOOK_SOURCE_ARTIFACT_PREFIXES.projectFingerprints)) {
      slots.artifacts.push(
        parseArtifactPath(
          entry.path,
          PLAYBOOK_SOURCE_ARTIFACT_PREFIXES.projectFingerprints,
          "project-fingerprint"
        )
      );
    }
  }
  return slots;
}

function splitFrontmatter(text: string) {
  const normalized = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(normalized);
  if (!match) invalid("Playbook source document has no frontmatter");
  let parsed: unknown;
  try {
    parsed = loadYaml(match[1]);
  } catch (error) {
    invalid("Playbook source document frontmatter is not valid YAML", { cause: error });
  }
  const mapping = mappingSchema.safeParse(parsed);
  if (!mapping.success) invalid("Playbook source document frontmatter must be a mapping");
  return { frontmatter: mapping.data, body: normalized.slice(match[0].length) };
}

function readDocument(file: PlaybookSourceFile, kind: PlaybookSourceObjectKind, slug: string) {
  if (file.text === null)
    invalid(`Playbook source ${kind} document is not valid UTF-8: ${file.path}`);
  const { frontmatter, body } = splitFrontmatter(file.text);
  const declaredSlug = frontmatter.slug;
  if (typeof declaredSlug !== "string")
    invalid(`Playbook source ${kind} frontmatter has no slug: ${file.path}`);
  if (declaredSlug !== slug)
    invalid(
      `Playbook source ${kind} frontmatter slug "${declaredSlug}" does not match path slug "${slug}": ${file.path}`
    );
  return { frontmatter, body };
}

function readTextValue(file: PlaybookSourceFile, label: string): unknown {
  if (file.text === null) invalid(`${label} is not valid UTF-8: ${file.path}`);
  try {
    return JSON.parse(file.text);
  } catch (error) {
    invalid(`${label} is not valid JSON: ${file.path}`, { cause: error });
  }
}

function readRecord(file: PlaybookSourceFile): Record<string, unknown> {
  const value = readTextValue(file, "Playbook source project record");
  const record = mappingSchema.safeParse(value);
  if (!record.success) invalid(`Playbook source project record must be an object: ${file.path}`);
  return record.data;
}

function readVisibility(value: unknown): PlaybookSourceVisibility {
  return value === "public" || value === "private" ? value : null;
}

/** Stable digest of the canonical file set: path, Git blob SHA and SHA-256 per file. */
export function computePlaybookSourceContentHash(
  files: Pick<PlaybookSourceFile, "path" | "blobSha" | "sha256">[]
) {
  return sha256(
    encodeJson(
      files.map((file) => ({
        path: file.path,
        blobSha: file.blobSha,
        sha256: file.sha256,
      }))
    )
  );
}

function decodeOptionalText(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function validateConfig(config: PlaybookSourceSnapshotConfig) {
  try {
    githubRepositorySchema.parse(config.repository);
    githubRefSchema.parse(config.ref);
  } catch (error) {
    invalid("Playbook source configuration is invalid", { cause: error });
  }
}

function structureGroups(slots: ClassifiedTree) {
  const topics = new Map<string, TopicGroup>();
  for (const document of slots.documents) {
    if (document.kind !== "topic") continue;
    const group = topics.get(document.slug) ?? {
      slug: document.slug,
      document: null,
      resources: [],
    };
    if (group.document) invalid(`Playbook source topic slug is duplicated: ${document.slug}`);
    group.document = document;
    topics.set(document.slug, group);
  }
  const policies = new Map<string, PolicyGroup>();
  for (const document of slots.documents) {
    if (document.kind !== "policy") continue;
    const group = policies.get(document.slug) ?? {
      slug: document.slug,
      document: null,
      resources: [],
    };
    if (group.document) invalid(`Playbook source policy slug is duplicated: ${document.slug}`);
    group.document = document;
    policies.set(document.slug, group);
  }
  for (const resource of slots.resources) {
    const group =
      resource.kind === "topic" ? topics.get(resource.slug) : policies.get(resource.slug);
    if (!group)
      invalid(
        `Playbook source ${resource.kind} resource has no canonical document: ${resource.path}`
      );
    group.resources.push(resource);
  }
  for (const [slug, group] of topics)
    if (!group.document) invalid(`Playbook topic has resources but no TOPIC.md: ${slug}`);
  for (const [slug, group] of policies)
    if (!group.document) invalid(`Playbook policy has resources but no SKILL.md: ${slug}`);

  const projects = new Map<string, { slug: string; document: DocumentEntry | null }>();
  for (const document of slots.documents) {
    if (document.kind !== "project") continue;
    if (projects.has(document.slug))
      invalid(`Playbook source project slug is duplicated: ${document.slug}`);
    projects.set(document.slug, { slug: document.slug, document });
  }
  const records = new Map<string, RecordEntry>();
  for (const record of slots.records) {
    if (records.has(record.slug))
      invalid(`Playbook source project record is duplicated: ${record.slug}`);
    records.set(record.slug, record);
    if (!projects.has(record.slug))
      invalid(`Playbook source project record has no project document: ${record.path}`);
  }
  for (const [slug, project] of projects) {
    if (!project.document) invalid(`Playbook source project has no document: ${slug}`);
    if (!records.has(slug)) invalid(`Playbook source project has no record: ${slug}`);
  }
  return { topics, policies, projects, records };
}

export async function loadPlaybookSourceSnapshot(
  config: PlaybookSourceSnapshotConfig,
  options: PlaybookSourceSnapshotReaderOptions
): Promise<PlaybookSourceSnapshotResult> {
  const transport = options.transport;
  const cache = options.cache ?? defaultCache;
  const clock = options.clock ?? systemClock;
  const repository = config.repository;
  const ref = config.ref;
  const checkedAt = () => clock.now().toISOString();
  try {
    validateConfig(config);
  } catch (error) {
    return {
      status: "invalid",
      repository,
      ref,
      message: error instanceof Error ? error.message : "Playbook source configuration is invalid",
      checkedAt: checkedAt(),
    };
  }
  if (!config.token?.trim())
    return { status: "unconfigured", repository, ref, checkedAt: checkedAt() };

  try {
    const snapshot = await readSourceSnapshot({
      transport,
      cache,
      repository,
      ref,
      control: options,
    });
    return { status: "ready", snapshot, checkedAt: checkedAt() };
  } catch (error) {
    if (options.signal?.aborted || isPlaybookSourceAbort(error)) throw error;
    const message =
      error instanceof Error ? error.message : "Playbook source snapshot could not be read";
    const status = error instanceof PlaybookSourceSnapshotInvalidError ? "invalid" : "failed";
    return { status, repository, ref, message, checkedAt: checkedAt() };
  }
}

async function readSourceSnapshot(input: {
  transport: PlaybookSourceSnapshotTransport;
  cache: PlaybookSourceSnapshotCache;
  repository: string;
  ref: string;
  control?: PlaybookSourceControl;
}): Promise<PlaybookSourceSnapshot> {
  const { transport, cache, repository, ref, control } = input;
  const signal = control?.signal;
  try {
    control?.onProgress?.({ phase: "revision" });
  } catch {
    // A progress sink must never fail the source read.
  }
  signal?.throwIfAborted();

  let revision: { commit: string; tree: string };
  try {
    revision = await transport.resolveRevision({ repository, ref, signal });
  } catch (error) {
    if (signal?.aborted || isPlaybookSourceAbort(error)) throw error;
    if (error instanceof PlaybookSourceSnapshotInvalidError) throw error;
    throw new PlaybookSourceSnapshotReadError(
      `GitHub ref resolution failed${readErrorDetail(error)}`,
      {
        cause: error,
      }
    );
  }
  if (!COMMIT_PATTERN.test(revision.commit)) invalid("GitHub ref did not resolve to a commit SHA");
  if (!COMMIT_PATTERN.test(revision.tree)) invalid("GitHub commit has no valid tree SHA");

  const cached = cache.get({ repository, commit: revision.commit });
  if (cached)
    return cached.sourceRevision.ref === ref
      ? cached
      : { ...cached, sourceRevision: { ...cached.sourceRevision, ref } };

  const snapshot = await shareSnapshotLoad({
    cache,
    key: `${repository}\u0000${revision.commit}`,
    control,
    run: (flightSignal, report) =>
      readCommitSnapshot({
        transport,
        cache,
        repository,
        ref,
        revision,
        signal: flightSignal,
        report,
      }),
  });
  return snapshot.sourceRevision.ref === ref
    ? snapshot
    : { ...snapshot, sourceRevision: { ...snapshot.sourceRevision, ref } };
}

interface SnapshotFlightSubscriber {
  onProgress?: (progress: PlaybookSourceProgress) => void;
}

interface SnapshotFlight {
  controller: AbortController;
  subscribers: Set<SnapshotFlightSubscriber>;
  promise: Promise<PlaybookSourceSnapshot>;
  settled: boolean;
}

const flightsByCache = new WeakMap<PlaybookSourceSnapshotCache, Map<string, SnapshotFlight>>();

/**
 * One canonical read per commit, shared by concurrent callers. Every subscriber observes the same
 * progress; the read stops only after the last subscriber detaches.
 */
function shareSnapshotLoad(input: {
  cache: PlaybookSourceSnapshotCache;
  key: string;
  control?: PlaybookSourceControl;
  run: (
    signal: AbortSignal,
    report: (progress: PlaybookSourceProgress) => void
  ) => Promise<PlaybookSourceSnapshot>;
}): Promise<PlaybookSourceSnapshot> {
  let flights = flightsByCache.get(input.cache);
  if (!flights) {
    flights = new Map<string, SnapshotFlight>();
    flightsByCache.set(input.cache, flights);
  }
  const signal = input.control?.signal;
  if (signal?.aborted)
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("Playbook source load cancelled", "AbortError")
    );
  const existing = flights.get(input.key);
  if (existing && !existing.controller.signal.aborted)
    return subscribeToFlight(existing, input.control);

  const controller = new AbortController();
  const created: SnapshotFlight = {
    controller,
    subscribers: new Set(),
    promise: Promise.resolve(),
    settled: false,
  }; // replaced immediately below; the placeholder keeps the object graph acyclic
  const report = (progress: PlaybookSourceProgress) => {
    for (const subscriber of [...created.subscribers]) {
      try {
        subscriber.onProgress?.(progress);
      } catch {
        // A progress sink must never fail the shared read.
      }
    }
  };
  created.promise = Promise.resolve()
    .then(() => input.run(controller.signal, report))
    .finally(() => {
      created.settled = true;
      if (flights.get(input.key) === created) flights.delete(input.key);
    });
  created.promise.catch(() => undefined);
  flights.set(input.key, created);
  return subscribeToFlight(created, input.control);
}

function subscribeToFlight(
  flight: SnapshotFlight,
  control: PlaybookSourceControl | undefined
): Promise<PlaybookSourceSnapshot> {
  const subscriber: SnapshotFlightSubscriber = { onProgress: control?.onProgress };
  flight.subscribers.add(subscriber);
  const detach = () => {
    flight.subscribers.delete(subscriber);
    if (flight.subscribers.size === 0 && !flight.settled)
      flight.controller.abort(new DOMException("Playbook source load cancelled", "AbortError"));
  };
  const signal = control?.signal;
  if (!signal) return flight.promise;
  const { promise, resolve, reject } = Promise.withResolvers<PlaybookSourceSnapshot>();
  const onAbort = () => {
    signal.removeEventListener("abort", onAbort);
    detach();
    reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("Playbook source load cancelled", "AbortError")
    );
  };
  signal.addEventListener("abort", onAbort, { once: true });
  flight.promise.then(
    (snapshot) => {
      signal.removeEventListener("abort", onAbort);
      detach();
      resolve(snapshot);
    },
    (error: unknown) => {
      signal.removeEventListener("abort", onAbort);
      detach();
      reject(error);
    }
  );
  return promise;
}

async function readCommitSnapshot(input: {
  transport: PlaybookSourceSnapshotTransport;
  cache: PlaybookSourceSnapshotCache;
  repository: string;
  ref: string;
  revision: { commit: string; tree: string };
  signal: AbortSignal;
  report: (progress: PlaybookSourceProgress) => void;
}): Promise<PlaybookSourceSnapshot> {
  const { transport, cache, repository, ref, revision, signal, report } = input;
  report({ phase: "tree" });
  signal.throwIfAborted();

  let tree: { truncated: boolean; entries: PlaybookSourceTreeEntry[] };
  try {
    tree = await transport.readTree({ repository, tree: revision.tree, signal });
  } catch (error) {
    if (signal.aborted || isPlaybookSourceAbort(error)) throw error;
    if (error instanceof PlaybookSourceSnapshotInvalidError) throw error;
    throw new PlaybookSourceSnapshotReadError(`GitHub tree read failed${readErrorDetail(error)}`, {
      cause: error,
    });
  }
  if (tree.truncated) invalid("GitHub Playbook source tree is truncated");

  const slots = classifyTree(tree.entries);
  if (slots.documents.length === 0) invalid("Playbook source tree contains no canonical documents");
  const blobEntries = new Map<string, PlaybookSourceTreeEntry>();
  for (const entry of tree.entries) if (entry.type === "blob") blobEntries.set(entry.path, entry);
  const blobShaFor = (path: string) => {
    const entry = blobEntries.get(path);
    if (!entry) invalid(`Playbook source tree entry is missing: ${path}`);
    return entry.sha;
  };
  const groups = structureGroups(slots);
  const previous = cache.findLatest({ repository, ref });
  const fileByPath = new Map<string, PlaybookSourceFile>();
  const bytesBySha = new Map<string, { sha256: string; bytes: Uint8Array; text: string | null }>();
  if (previous)
    for (const file of [...previous.files, ...previous.artifacts]) {
      if (!bytesBySha.has(file.blobSha))
        bytesBySha.set(file.blobSha, {
          sha256: file.sha256,
          bytes: file.bytes,
          text: file.text,
        });
    }

  async function readFile(entry: { path: string; sha?: string }): Promise<PlaybookSourceFile> {
    const blobSha = entry.sha;
    if (!blobSha) invalid(`Playbook source tree entry has no blob SHA: ${entry.path}`);
    const cachedBytes = bytesBySha.get(blobSha);
    if (cachedBytes)
      return {
        path: entry.path,
        blobSha,
        sha256: cachedBytes.sha256,
        bytes: cachedBytes.bytes,
        text: cachedBytes.text,
      };
    let bytes: Uint8Array;
    try {
      bytes = await transport.readBlob({ repository, blobSha, signal });
    } catch (error) {
      if (signal.aborted || isPlaybookSourceAbort(error)) throw error;
      if (error instanceof PlaybookSourceSnapshotInvalidError) throw error;
      throw new PlaybookSourceSnapshotReadError(
        `GitHub blob read failed: ${entry.path}${readErrorDetail(error)}`,
        { cause: error }
      );
    }
    const contentHash = sha256(bytes);
    const text = decodeOptionalText(bytes);
    bytesBySha.set(blobSha, { sha256: contentHash, bytes, text });
    return { path: entry.path, blobSha, sha256: contentHash, bytes, text };
  }

  const canonicalEntries = [
    ...slots.documents.map((entry) => ({
      path: entry.path,
      sha: blobShaFor(entry.path),
    })),
    ...slots.resources.map((entry) => ({
      path: entry.path,
      sha: blobShaFor(entry.path),
    })),
    ...slots.records.map((entry) => ({
      path: entry.path,
      sha: blobShaFor(entry.path),
    })),
  ].sort((left, right) => compareText(left.path, right.path));
  const topicArtifacts = new Map<string, ArtifactEntry>();
  const projectArtifacts = new Map<string, ArtifactEntry>();
  for (const artifact of slots.artifacts) {
    const target = artifact.kind === "topic-report" ? topicArtifacts : projectArtifacts;
    if (target.has(artifact.slug))
      invalid(`Playbook source generated artifact is duplicated: ${artifact.path}`);
    target.set(artifact.slug, artifact);
  }
  const artifactEntries = slots.artifacts.filter((artifact) =>
    artifact.kind === "topic-report"
      ? groups.topics.has(artifact.slug)
      : groups.projects.has(artifact.slug)
  );
  const fileTotal = canonicalEntries.length + artifactEntries.length;
  let filesDone = 0;
  const reportFiles = () => report({ phase: "files", done: filesDone, total: fileTotal });
  reportFiles();
  for (const entry of canonicalEntries) {
    signal.throwIfAborted();
    fileByPath.set(entry.path, await readFile(entry));
    filesDone += 1;
    reportFiles();
  }
  const artifactFileByPath = new Map<string, PlaybookSourceFile>();
  for (const artifact of artifactEntries) {
    signal.throwIfAborted();
    artifactFileByPath.set(
      artifact.path,
      await readFile({ path: artifact.path, sha: blobShaFor(artifact.path) })
    );
    filesDone += 1;
    reportFiles();
  }

  const topics: PlaybookSourceTopic[] = [];
  const parseTotal = groups.topics.size + groups.projects.size + groups.policies.size;
  let parseDone = 0;
  const reportParse = () => report({ phase: "parse", done: parseDone, total: parseTotal });
  for (const slug of [...groups.topics.keys()].sort(compareText)) {
    const group = groups.topics.get(slug);
    if (!group?.document) invalid(`Playbook topic is incomplete: ${slug}`);
    const document = fileByPath.get(group.document.path);
    if (!document) invalid(`Playbook topic document was not read: ${group.document.path}`);
    const parsed = readDocument(document, "topic", slug);
    const resources = group.resources
      .sort((left, right) => compareText(left.path, right.path))
      .map((resource) => {
        const file = fileByPath.get(resource.path);
        if (!file) invalid(`Playbook topic resource was not read: ${resource.path}`);
        return { path: resource.path, relativePath: resource.relativePath, file };
      });
    const files = [document, ...resources.map((resource) => resource.file)];
    const topicArtifact = topicArtifacts.get(slug);
    const topicArtifactFile = topicArtifact
      ? artifactFileByPath.get(topicArtifact.path)
      : undefined;
    const generatedArtifacts =
      topicArtifact && topicArtifactFile
        ? [readGeneratedArtifact(topicArtifact, topicArtifactFile)]
        : [];
    topics.push({
      kind: "topic",
      slug,
      path: group.document.path,
      frontmatter: parsed.frontmatter,
      body: parsed.body,
      sourceHash: computePlaybookSourceContentHash(files),
      files,
      resources,
      generatedArtifacts,
      visibility: readVisibility(parsed.frontmatter.catalog_visibility),
    });
    parseDone += 1;
    reportParse();
  }

  const projects: PlaybookSourceProject[] = [];
  for (const slug of [...groups.projects.keys()].sort(compareText)) {
    const project = groups.projects.get(slug);
    const record = groups.records.get(slug);
    if (!project?.document || !record) invalid(`Playbook project is incomplete: ${slug}`);
    const document = fileByPath.get(project.document.path);
    const recordFile = fileByPath.get(record.path);
    if (!document) invalid(`Playbook project document was not read: ${project.document.path}`);
    if (!recordFile) invalid(`Playbook project record was not read: ${record.path}`);
    const parsed = readDocument(document, "project", slug);
    const recordMetadata = readRecord(recordFile);
    const files = [document, recordFile];
    const projectArtifact = projectArtifacts.get(slug);
    const projectArtifactFile = projectArtifact
      ? artifactFileByPath.get(projectArtifact.path)
      : undefined;
    const generatedArtifacts =
      projectArtifact && projectArtifactFile
        ? [readGeneratedArtifact(projectArtifact, projectArtifactFile)]
        : [];
    projects.push({
      kind: "project",
      slug,
      path: project.document.path,
      frontmatter: parsed.frontmatter,
      body: parsed.body,
      sourceHash: computePlaybookSourceContentHash(files),
      files,
      resources: [],
      generatedArtifacts,
      visibility:
        readVisibility(recordMetadata.catalog_visibility) ??
        readVisibility(parsed.frontmatter.catalog_visibility),
      record: recordFile,
      recordMetadata,
      sourceVisibility:
        readVisibility(recordMetadata.source_visibility) ??
        readVisibility(parsed.frontmatter.source_visibility),
    });
    parseDone += 1;
    reportParse();
  }

  const policies: PlaybookSourcePolicy[] = [];
  for (const slug of [...groups.policies.keys()].sort(compareText)) {
    const group = groups.policies.get(slug);
    if (!group?.document) invalid(`Playbook policy is incomplete: ${slug}`);
    const document = fileByPath.get(group.document.path);
    if (!document) invalid(`Playbook policy document was not read: ${group.document.path}`);
    const parsed = readDocument(document, "policy", slug);
    const resources = group.resources
      .sort((left, right) => compareText(left.path, right.path))
      .map((resource) => {
        const file = fileByPath.get(resource.path);
        if (!file) invalid(`Playbook policy resource was not read: ${resource.path}`);
        return { path: resource.path, relativePath: resource.relativePath, file };
      });
    const files = [document, ...resources.map((resource) => resource.file)];
    policies.push({
      kind: "policy",
      slug,
      path: group.document.path,
      frontmatter: parsed.frontmatter,
      body: parsed.body,
      sourceHash: computePlaybookSourceContentHash(files),
      files,
      resources,
      generatedArtifacts: [],
      visibility: readVisibility(parsed.frontmatter.visibility),
    });
    parseDone += 1;
    reportParse();
  }

  const files = [...fileByPath.values()].sort((left, right) => compareText(left.path, right.path));
  const artifacts = [
    ...topics.flatMap((topic) => topic.generatedArtifacts),
    ...projects.flatMap((project) => project.generatedArtifacts),
  ]
    .map((artifact) => artifact.file)
    .sort((left, right) => compareText(left.path, right.path));
  const snapshot: PlaybookSourceSnapshot = {
    sourceRevision: {
      provider: "github",
      repository,
      ref,
      commit: revision.commit,
    },
    tree: revision.tree,
    contentHash: computePlaybookSourceContentHash(files),
    files,
    artifacts,
    topics,
    projects,
    policies,
  };
  cache.set(snapshot);
  return snapshot;
}

function readGeneratedArtifact(
  artifact: ArtifactEntry,
  file: PlaybookSourceFile
): PlaybookSourceGeneratedArtifact {
  return {
    kind: artifact.kind,
    path: artifact.path,
    file,
    metadata: (() => {
      try {
        return readTextValue(file, "Playbook source generated artifact");
      } catch {
        return null;
      }
    })(),
  };
}
