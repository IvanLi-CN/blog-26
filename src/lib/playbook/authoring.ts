import { createHash } from "node:crypto";
import { dump as dumpYaml, load as loadYaml } from "js-yaml";
import { type PlaybookProjection, projectPlaybookSourceSnapshot } from "./projection";
import {
  createPlaybookSourceSnapshotCache,
  loadPlaybookSourceSnapshot,
  type PlaybookSourceSnapshot,
} from "./source-snapshot";
import type {
  PlaybookSourceSnapshotTransport,
  PlaybookSourceTreeEntry,
} from "./source-snapshot-transport";

export type PlaybookObjectKind = "topic" | "project" | "policy";

export const PLAYBOOK_OBJECT_KINDS: readonly PlaybookObjectKind[] = ["topic", "project", "policy"];

export const PLAYBOOK_TOPIC_ROOT = "skills/style-playbook/references/topics/";
export const PLAYBOOK_PROJECT_ROOT = "skills/style-playbook/references/projects/";
export const PLAYBOOK_PROJECT_RECORD_ROOT = "skills/style-playbook/references/data/projects/";
export const PLAYBOOK_POLICY_ROOT = "skills/policies/";
export const PLAYBOOK_TOPIC_REPORT_ROOT = "skills/style-playbook/references/data/topics/";
export const PLAYBOOK_PROJECT_FINGERPRINT_ROOT =
  "skills/style-playbook/references/data/fingerprints/";

export const PLAYBOOK_MAX_RESOURCE_BYTES = 2 * 1024 * 1024;
export const PLAYBOOK_MAX_RESOURCE_COUNT = 200;
export const PLAYBOOK_MAX_RESOURCE_PATH_LENGTH = 512;
export const PLAYBOOK_MAX_SLUG_LENGTH = 128;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]*$/u;
const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const CANDIDATE_REPOSITORY = "playbook-candidate/repository";
const CANDIDATE_REF = "candidate";
const CANDIDATE_TOKEN = "candidate";
const CANDIDATE_CLOCK = { now: () => new Date(0) };

export class PlaybookAuthoringInvalidError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PlaybookAuthoringInvalidError";
  }
}

function invalid(message: string, options?: ErrorOptions): never {
  throw new PlaybookAuthoringInvalidError(message, options);
}

export function isPlaybookObjectKind(value: unknown): value is PlaybookObjectKind {
  return value === "topic" || value === "project" || value === "policy";
}

export function isPlaybookSlug(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= PLAYBOOK_MAX_SLUG_LENGTH &&
    SLUG_PATTERN.test(value)
  );
}

export function assertPlaybookSlug(value: unknown, label: string): string {
  if (!isPlaybookSlug(value)) invalid(`${label} must be a lowercase slug`);
  return value;
}

export function playbookObjectKey(kind: PlaybookObjectKind, slug: string): string {
  return `${kind}:${slug}`;
}

export interface PlaybookObjectPaths {
  directory: string;
  document: string;
  record: string | null;
  artifact: string | null;
}

export function playbookObjectPaths(kind: PlaybookObjectKind, slug: string): PlaybookObjectPaths {
  assertPlaybookSlug(slug, `Playbook ${kind} slug`);
  switch (kind) {
    case "topic": {
      const directory = `${PLAYBOOK_TOPIC_ROOT}${slug}/`;
      return {
        directory,
        document: `${directory}TOPIC.md`,
        record: null,
        artifact: `${PLAYBOOK_TOPIC_REPORT_ROOT}${slug}.json`,
      };
    }
    case "project":
      return {
        directory: PLAYBOOK_PROJECT_ROOT,
        document: `${PLAYBOOK_PROJECT_ROOT}${slug}.md`,
        record: `${PLAYBOOK_PROJECT_RECORD_ROOT}${slug}.json`,
        artifact: `${PLAYBOOK_PROJECT_FINGERPRINT_ROOT}${slug}.json`,
      };
    case "policy": {
      const directory = `${PLAYBOOK_POLICY_ROOT}${slug}/`;
      return { directory, document: `${directory}SKILL.md`, record: null, artifact: null };
    }
  }
}

export type PlaybookResourceKind = "text" | "binary";

export interface PlaybookResourceType {
  mime: string;
  kind: PlaybookResourceKind;
}

const RESOURCE_TYPES: Record<string, PlaybookResourceType> = {
  ".md": { mime: "text/markdown", kind: "text" },
  ".mdx": { mime: "text/markdown", kind: "text" },
  ".txt": { mime: "text/plain", kind: "text" },
  ".csv": { mime: "text/csv", kind: "text" },
  ".json": { mime: "application/json", kind: "text" },
  ".yaml": { mime: "application/yaml", kind: "text" },
  ".yml": { mime: "application/yaml", kind: "text" },
  ".toml": { mime: "application/toml", kind: "text" },
  ".ini": { mime: "text/plain", kind: "text" },
  ".sh": { mime: "text/x-shellscript", kind: "text" },
  ".bash": { mime: "text/x-shellscript", kind: "text" },
  ".py": { mime: "text/x-python", kind: "text" },
  ".ts": { mime: "text/typescript", kind: "text" },
  ".js": { mime: "text/javascript", kind: "text" },
  ".mjs": { mime: "text/javascript", kind: "text" },
  ".css": { mime: "text/css", kind: "text" },
  ".html": { mime: "text/html", kind: "text" },
  ".xml": { mime: "application/xml", kind: "text" },
  ".png": { mime: "image/png", kind: "binary" },
  ".jpg": { mime: "image/jpeg", kind: "binary" },
  ".jpeg": { mime: "image/jpeg", kind: "binary" },
  ".gif": { mime: "image/gif", kind: "binary" },
  ".webp": { mime: "image/webp", kind: "binary" },
  ".svg": { mime: "image/svg+xml", kind: "text" },
  ".pdf": { mime: "application/pdf", kind: "binary" },
  ".zip": { mime: "application/zip", kind: "binary" },
  ".bin": { mime: "application/octet-stream", kind: "binary" },
};

function hasControlCharacter(value: string) {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) return true;
  }
  return false;
}

export function normalizePlaybookResourcePath(relativePath: string): string {
  if (typeof relativePath !== "string" || relativePath.length === 0)
    invalid("Playbook resource path is required");
  if (relativePath.length > PLAYBOOK_MAX_RESOURCE_PATH_LENGTH)
    invalid(`Playbook resource path is too long: ${relativePath}`);
  if (relativePath.includes("\\"))
    invalid(`Playbook resource path must use forward slashes: ${relativePath}`);
  const segments = relativePath.split("/");
  if (
    relativePath.startsWith("/") ||
    relativePath.endsWith("/") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
    hasControlCharacter(relativePath)
  )
    invalid(`Playbook resource path is not a safe relative path: ${relativePath}`);
  if (segments[0] !== "assets" || segments.length < 2)
    invalid(`Playbook resource path must live under assets/: ${relativePath}`);
  return relativePath;
}

export function playbookResourceType(relativePath: string): PlaybookResourceType {
  const normalized = normalizePlaybookResourcePath(relativePath);
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  const extension = dot > 0 ? base.slice(dot).toLowerCase() : "";
  const type = extension ? RESOURCE_TYPES[extension] : undefined;
  if (!type) invalid(`Playbook resource type is not supported: ${relativePath}`);
  return type;
}

export function decodePlaybookText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    invalid("Playbook text file is not valid UTF-8", { cause: error });
  }
}

export function decodeOptionalText(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export interface PlaybookResourceDescriptor extends PlaybookResourceType {
  relativePath: string;
  size: number;
  sha256: string;
}

export function describePlaybookResource(
  relativePath: string,
  bytes: Uint8Array
): PlaybookResourceDescriptor {
  const normalized = normalizePlaybookResourcePath(relativePath);
  const type = playbookResourceType(normalized);
  if (bytes.byteLength > PLAYBOOK_MAX_RESOURCE_BYTES)
    invalid(
      `Playbook resource exceeds ${PLAYBOOK_MAX_RESOURCE_BYTES} bytes: ${normalized} (${bytes.byteLength})`
    );
  if (type.kind === "text") {
    const text = decodePlaybookText(bytes);
    if (hasControlCharacter(text))
      invalid(`Playbook text resource contains control characters: ${normalized}`);
  }
  return {
    relativePath: normalized,
    mime: type.mime,
    kind: type.kind,
    size: bytes.byteLength,
    sha256: sha256Hex(bytes),
  };
}

export function gitBlobSha(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.byteLength}\u0000`).update(bytes).digest("hex");
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function decodeBase64(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, "base64"));
}

export interface PlaybookDocumentText {
  frontmatter: Record<string, unknown>;
  body: string;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parsePlaybookDocumentText(text: string): PlaybookDocumentText {
  const normalized = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const match = FRONTMATTER_PATTERN.exec(normalized);
  if (!match) invalid("Playbook document has no frontmatter");
  let parsed: unknown;
  try {
    parsed = loadYaml(match[1] ?? "");
  } catch (error) {
    invalid("Playbook document frontmatter is not valid YAML", { cause: error });
  }
  if (!isMapping(parsed)) invalid("Playbook document frontmatter must be a mapping");
  return { frontmatter: parsed, body: normalized.slice(match[0].length) };
}

export function dumpPlaybookFrontmatter(frontmatter: Record<string, unknown>): string {
  return dumpYaml(frontmatter, { noRefs: true, lineWidth: 0 });
}

export function formatPlaybookDocument(frontmatter: Record<string, unknown>, body: string): string {
  const normalizedBody = body.startsWith("\n") ? body : `\n${body}`;
  return `---\n${dumpPlaybookFrontmatter(frontmatter)}---${normalizedBody}`;
}

export function replacePlaybookFrontmatter(
  text: string,
  frontmatter: Record<string, unknown>
): string {
  const normalized = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const match = FRONTMATTER_PATTERN.exec(normalized);
  if (!match) invalid("Playbook document has no frontmatter");
  const body = normalized.slice(match[0].length);
  const separator = body.startsWith("\n") || body.length === 0 ? "" : "\n";
  return `---\n${dumpPlaybookFrontmatter(frontmatter)}---${separator}${body}`;
}

export function replacePlaybookBody(text: string, body: string): string {
  const normalized = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const match = FRONTMATTER_PATTERN.exec(normalized);
  if (!match) invalid("Playbook document has no frontmatter");
  const normalizedBody = body.startsWith("\n") ? body : `\n${body}`;
  return `---\n${match[1] ?? ""}\n---${normalizedBody}`;
}

export function updatePlaybookFrontmatter(
  text: string,
  mutate: (frontmatter: Record<string, unknown>) => Record<string, unknown>
): string {
  const { frontmatter } = parsePlaybookDocumentText(text);
  return replacePlaybookFrontmatter(text, mutate(frontmatter));
}

export async function loadPlaybookCandidateSnapshot(
  files: ReadonlyMap<string, Uint8Array>
): Promise<PlaybookSourceSnapshot> {
  const result = await loadPlaybookSourceSnapshot(
    { repository: CANDIDATE_REPOSITORY, ref: CANDIDATE_REF, token: CANDIDATE_TOKEN },
    {
      transport: createPlaybookCandidateTransport(files),
      cache: createPlaybookSourceSnapshotCache(),
      clock: CANDIDATE_CLOCK,
    }
  );
  if (result.status !== "ready")
    invalid(
      `Playbook candidate source is invalid: ${"message" in result ? result.message : result.status}`
    );
  return result.snapshot;
}

export function createPlaybookCandidateTransport(
  files: ReadonlyMap<string, Uint8Array>
): PlaybookSourceSnapshotTransport {
  const entries: PlaybookSourceTreeEntry[] = [];
  const blobs = new Map<string, Uint8Array>();
  for (const [path, bytes] of files) {
    const sha = gitBlobSha(bytes);
    entries.push({ path, sha, type: "blob" });
    if (!blobs.has(sha)) blobs.set(sha, bytes);
  }
  entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const manifest = entries.map((entry) => `${entry.path}\u0000${entry.sha}`).join("\n");
  const digest = (label: string) => createHash("sha1").update(label).update(manifest).digest("hex");
  const tree = digest("playbook-candidate-tree\n");
  const commit = digest("playbook-candidate-commit\n");
  return {
    async resolveRevision() {
      return { commit, tree };
    },
    async readTree() {
      return { truncated: false, entries: entries.map((entry) => ({ ...entry })) };
    },
    async readBlob({ blobSha }) {
      const bytes = blobs.get(blobSha);
      if (!bytes) throw new Error(`Playbook candidate blob is missing: ${blobSha}`);
      return bytes;
    },
  };
}

export interface PlaybookCandidateValidation {
  snapshot: PlaybookSourceSnapshot;
  projection: PlaybookProjection;
}

export async function validatePlaybookCandidateFiles(
  files: ReadonlyMap<string, Uint8Array>,
  options: { generatedAt?: string } = {}
): Promise<PlaybookCandidateValidation> {
  const snapshot = await loadPlaybookCandidateSnapshot(files);
  try {
    const projection = projectPlaybookSourceSnapshot(snapshot, {
      generatedAt: options.generatedAt ?? new Date().toISOString(),
    });
    return { snapshot, projection };
  } catch (error) {
    if (error instanceof PlaybookAuthoringInvalidError) throw error;
    invalid(error instanceof Error ? error.message : "Playbook candidate projection is invalid", {
      cause: error,
    });
  }
}
