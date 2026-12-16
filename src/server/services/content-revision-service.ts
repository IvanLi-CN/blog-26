/**
 * Content revision history.
 *
 * One row per content mutation, immutable, retained thirty days. Rows carry the
 * state *before* the write (the state after it for `create`) plus the media
 * manifest at that moment, so a bad write can always be compared against what it
 * replaced. Rows never reference live content with a foreign key and never store
 * file bytes: media entries keep `(path, role, sha256, originalName, mime)`, and
 * the sha256 set is mirrored into `content_revision_files` as the file GC root.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { and, desc, eq, gt, inArray, lt, notInArray, or, sql } from "drizzle-orm";
import matter from "gray-matter";
import { db, initializeDB } from "@/lib/db";
import {
  decodeBase64,
  type PlaybookObjectKind,
  playbookObjectPaths,
} from "@/lib/playbook/authoring";
import { computePostContentHash } from "@/lib/post-body-contract-server";
import {
  type ContentRevisionActorKind,
  type ContentRevisionChangeKind,
  type ContentRevisionDomain,
  contentFiles,
  contentRevisionFiles,
  contentRevisions,
  type Post,
  posts,
} from "@/lib/schema";
import { type ContentMediaEntry, readContentMediaManifest } from "./content-file-index";
import {
  type ContentFileRecord,
  contentStoragePath,
  ensureContentFile,
  readContentFileBytes,
  readContentFileRecord,
  sha256Hex,
} from "./content-files";
import { PlaybookActionStore } from "./playbook-action-store";

export const CONTENT_REVISION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const CONTENT_REVISION_REASON_MAX = 500;
export const CONTENT_REVISION_PAYLOAD_BLOB_LIMIT = 256 * 1024;
// The column types own these unions; the service and its consumers reuse them.
export type {
  ContentRevisionActorKind,
  ContentRevisionChangeKind,
  ContentRevisionDomain,
} from "@/lib/schema";

export interface ContentRevisionContext {
  actorKind: ContentRevisionActorKind;
  actorId?: string | null;
  surface: string;
  tool?: string | null;
  requestId?: string | null;
  approvalId?: string | null;
  reason?: string | null;
}

export interface ContentRevisionSnapshot {
  slug: string;
  title: string;
  excerpt: string | null;
  body: string;
  publishDate: number;
  updateDate: number | null;
  draft: boolean;
  public: boolean;
  archivedAt: number | null;
  category: string | null;
  tags: string[];
  author: string | null;
  image: string | null;
  metadata: string | null;
}

export interface ContentRevisionPayload {
  version: 1;
  kind: "content";
  content: ContentRevisionSnapshot;
  media: ContentMediaEntry[];
}

export interface PlaybookRevisionFile {
  path: string;
  sha256: string;
  /** Present when the bytes are valid UTF-8. */
  text?: string;
}

export interface PlaybookRevisionPayload {
  version: 1;
  kind: "playbook";
  object: {
    kind: string;
    slug: string;
    path: string;
    contentHash: string;
    revision: number;
  };
  files: PlaybookRevisionFile[];
}

export type ContentRevisionPayloadBody =
  | ContentRevisionPayload
  | PlaybookRevisionPayload
  | { version: 1; kind: "blob"; sha256: string; files?: string[] };

export interface ContentRevisionListItem {
  id: string;
  domain: ContentRevisionDomain;
  contentKey: string;
  revision: number;
  slug: string;
  changeKind: ContentRevisionChangeKind;
  batchId: string | null;
  createdAt: number;
  actorKind: ContentRevisionActorKind;
  actorId: string | null;
  surface: string;
  tool: string | null;
  requestId: string | null;
  approvalId: string | null;
  reason: string | null;
  contentHash: string;
  payloadVersion: number;
}

export interface ContentRevisionMediaResolution extends ContentMediaEntry {
  available: boolean;
}

export interface ContentRevisionDetail extends ContentRevisionListItem {
  before: unknown;
  after: unknown;
  /** One entry per file; each entry is compared on its own. */
  documents: ContentRevisionDocument[];
  media: ContentRevisionMediaResolution[];
  /** The payload blob is gone: metadata reads, the state itself does not. */
  payloadUnavailable: boolean;
  /** The next revision's payload blob is gone, so no after state is shown. */
  afterUnavailable: boolean;
}

/** One file of a revision; the unit of comparison for the detail view. */
export interface ContentRevisionDocument {
  path: string;
  before: string | null;
  after: string | null;
  /** A side has no text representation, so no text diff is possible. */
  binary: boolean;
  changed: boolean;
}

export interface ContentRevisionListInput {
  domain?: ContentRevisionDomain;
  changeKind?: ContentRevisionChangeKind;
  slug?: string;
  actorKind?: ContentRevisionActorKind;
  /** Revision actor identity, for "what did this token/agent change". */
  actorId?: string;
  /** Content row id, for "this content's history". */
  contentKey?: string;
  from?: number;
  to?: number;
  limit?: number;
  cursor?: string | null;
}

export interface ContentRevisionListResult {
  items: ContentRevisionListItem[];
  nextCursor: string | null;
}

export type RevisionTx = Pick<typeof db, "select" | "insert" | "delete">;

/** Deterministic JSON so equal states always produce the same fingerprint. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
}

function parseMetadata(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * Fingerprint of the authored document, computed from the snapshot fields rather
 * than read back from `posts.contentHash`. The media manifest and every fixed
 * `sha256` stay out of it, so swapping an attachment or a cover is compared as a
 * media change instead of silently matching an unchanged document.
 */
export function contentRevisionFingerprint(snapshot: ContentRevisionSnapshot): string {
  return computePostContentHash({
    title: snapshot.title,
    excerpt: snapshot.excerpt,
    body: snapshot.body,
  });
}

/**
 * Playbook fingerprint is the object document's digest; the file set is compared
 * through the payload's file list, so a replaced binary never changes it.
 */
function playbookRevisionFingerprint(input: {
  files: readonly PlaybookRevisionFile[];
  kind: string;
  slug: string;
  documentPath: string;
}): string {
  const document = input.files.find((file) => file.path === input.documentPath);
  if (document?.text !== undefined) return sha256Hex(new TextEncoder().encode(document.text));
  // No readable document: identify the object without folding its file digests in.
  return sha256Hex(
    new TextEncoder().encode(
      stableStringify({ kind: input.kind, slug: input.slug, path: input.documentPath })
    )
  );
}

export function contentRevisionSnapshot(row: Post): ContentRevisionSnapshot {
  return {
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    body: row.body,
    publishDate: row.publishDate,
    updateDate: row.updateDate,
    draft: row.draft,
    public: row.public,
    archivedAt: row.archivedAt,
    category: row.category,
    tags: parseTags(row.tags),
    author: row.author,
    image: row.image,
    metadata: row.metadata,
  };
}

/**
 * Reasons are untrusted plain text. Control characters are dropped, the value is
 * trimmed, and MCP callers must supply one.
 */
export function normalizeContentRevisionReason(
  actorKind: ContentRevisionActorKind,
  raw: string | null | undefined
): string | null {
  let cleaned = "";
  for (const character of raw ?? "") {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue;
    if (code === 0x7f) continue;
    cleaned += character;
  }
  cleaned = cleaned.trim();
  if (cleaned.length > CONTENT_REVISION_REASON_MAX)
    throw new ContentRevisionError(
      "VALIDATION",
      `reason must be at most ${CONTENT_REVISION_REASON_MAX} characters`
    );
  if (!cleaned) {
    if (actorKind === "mcp")
      throw new ContentRevisionError("VALIDATION", "reason is required for MCP content changes");
    return null;
  }
  return cleaned;
}

export class ContentRevisionError extends Error {
  constructor(
    readonly code: "VALIDATION" | "NOT_FOUND" | "INTEGRITY" | "UNAVAILABLE",
    message: string
  ) {
    super(message);
    this.name = "ContentRevisionError";
  }
}

/** Attribution for an administrator tRPC mutation. */
export function adminRevisionContext(tool?: string | null): ContentRevisionContext {
  return {
    actorKind: "admin",
    surface: "admin",
    tool: tool ?? null,
    requestId: null,
    approvalId: null,
    reason: null,
  };
}

/** Attribution for repository sync and other system-driven writes. */
export function systemRevisionContext(
  surface: string,
  tool?: string | null,
  reason?: string | null
): ContentRevisionContext {
  return {
    actorKind: "system",
    surface,
    tool: tool ?? null,
    requestId: null,
    approvalId: null,
    reason: reason ?? null,
  };
}

function nextRevision(tx: RevisionTx, domain: ContentRevisionDomain, contentKey: string): number {
  const row = tx
    .select({ value: sql<number>`coalesce(max(${contentRevisions.revision}), 0)` })
    .from(contentRevisions)
    .where(and(eq(contentRevisions.domain, domain), eq(contentRevisions.contentKey, contentKey)))
    .get();
  return (row?.value ?? 0) + 1;
}

function insertRevision(
  tx: RevisionTx,
  input: {
    domain: ContentRevisionDomain;
    contentKey: string;
    slug: string;
    changeKind: ContentRevisionChangeKind;
    actor: ContentRevisionContext;
    /** Already validated; the write path validates before any file I/O. */
    reason: string | null;
    snapshot: ContentRevisionSnapshot;
    payload: string;
    contentHash: string;
    batchId?: string | null;
    createdAt?: number;
  }
): string {
  const id = randomUUID();
  const createdAt = input.createdAt ?? Date.now();
  tx.insert(contentRevisions)
    .values({
      id,
      domain: input.domain,
      contentKey: input.contentKey,
      revision: nextRevision(tx, input.domain, input.contentKey),
      slug: input.slug,
      changeKind: input.changeKind,
      batchId: input.batchId ?? null,
      createdAt,
      actorKind: input.actor.actorKind,
      actorId: input.actor.actorId ?? null,
      surface: input.actor.surface,
      tool: input.actor.tool ?? null,
      requestId: input.actor.requestId ?? null,
      approvalId: input.actor.approvalId ?? null,
      reason: input.reason,
      contentHash: input.contentHash,
      payloadVersion: 1,
      payload: input.payload,
    })
    .run();
  return id;
}

function insertRevisionRoots(tx: RevisionTx, revisionId: string, shas: Iterable<string>) {
  const unique = [...new Set([...shas].filter((sha) => typeof sha === "string" && sha.length > 0))];
  if (unique.length === 0) return;
  tx.insert(contentRevisionFiles)
    .values(unique.map((sha256) => ({ revisionId, sha256 })))
    .onConflictDoNothing()
    .run();
}

/** Attempts allowed when another writer already allocated the revision number. */
const CONTENT_REVISION_WRITE_ATTEMPTS = 5;

/** The transaction handle every recording write path receives. */
export type ContentWriteTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** True when the error means a concurrent writer took this slot or holds the write lock. */
function isRevisionNumberContention(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /SQLITE_BUSY|SQLITE_LOCKED|database (?:table )?is locked/i.test(message) ||
    /UNIQUE constraint failed: content_revisions\.[^,\n]*,[^\n]*revision/i.test(message)
  );
}

/**
 * Run one content write transaction, replaying it when a concurrent writer
 * already allocated its revision number.
 *
 * Numbers come from `max(revision) + 1` inside the transaction, so two writers must
 * not read that maximum at the same time. `immediate` takes the write lock before the
 * first read, and a losing writer queues on `busy_timeout` until the winner commits,
 * so it allocates against committed state. A writer that still loses the race is
 * replayed on a fresh snapshot instead of failing the write; the attempt cap keeps a
 * genuine conflict visible.
 */
export function runContentWriteTransaction<T>(write: (tx: ContentWriteTransaction) => T): T {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // `immediate` takes the write lock before the first read, so the number is
      // allocated from a snapshot no other writer can commit past. A waiting writer
      // queues on `busy_timeout` instead of reading a stale maximum.
      return db.transaction(write, { behavior: "immediate" });
    } catch (error) {
      if (attempt >= CONTENT_REVISION_WRITE_ATTEMPTS || !isRevisionNumberContention(error)) {
        throw error;
      }
      // The rollback already released this writer's lock, so the winner commits first.
      Bun.sleepSync(attempt * 2);
    }
  }
}

/**
 * Record the pre-change state of a post, memo, or project row. Must run in the
 * same transaction as the write it describes; a failure rolls the write back.
 */
export function recordContentRevision(
  tx: RevisionTx,
  input: {
    row: Post;
    changeKind: ContentRevisionChangeKind;
    actor: ContentRevisionContext;
    batchId?: string | null;
  }
): string {
  const reason = normalizeContentRevisionReason(input.actor.actorKind, input.actor.reason);
  const snapshot = contentRevisionSnapshot(input.row);
  const media = readContentMediaManifest(input.row.metadata);
  const payload: ContentRevisionPayload = { version: 1, kind: "content", content: snapshot, media };
  const files = media
    .map((entry) => entry.sha256)
    .filter((sha): sha is string => typeof sha === "string" && sha.length > 0);
  let storedPayload = JSON.stringify(payload);
  let blobSha: string | null = null;
  // An oversized body is spilled like a Playbook payload, so the retention
  // window cannot multiply whole articles. The digest list keeps the roots
  // rebuildable without reading the blob back.
  if (Buffer.byteLength(storedPayload, "utf8") > CONTENT_REVISION_PAYLOAD_BLOB_LIMIT) {
    blobSha = spillRevisionPayloadSync(storedPayload);
    storedPayload = JSON.stringify({ version: 1, kind: "blob", sha256: blobSha, files });
  }
  const id = insertRevision(tx, {
    domain: input.row.type as ContentRevisionDomain,
    contentKey: input.row.id,
    slug: input.row.slug,
    changeKind: input.changeKind,
    actor: input.actor,
    reason,
    snapshot,
    payload: storedPayload,
    contentHash: contentRevisionFingerprint(snapshot),
    batchId: input.batchId,
  });
  insertRevisionRoots(tx, id, blobSha ? [...files, blobSha] : files);
  return id;
}

/** Record a pre-change Playbook object state; payload and roots are precomputed. */
export function recordPlaybookRevision(
  tx: RevisionTx,
  input: {
    domain: ContentRevisionDomain;
    object: { kind: string; slug: string; path: string; contentHash: string; revision: number };
    files: PlaybookRevisionFile[];
    changeKind: ContentRevisionChangeKind;
    actor: ContentRevisionContext;
    batchId?: string | null;
    createdAt?: number;
  }
): string {
  // Validate before any file I/O: a rejected reason must not leave a blob behind.
  const reason = normalizeContentRevisionReason(input.actor.actorKind, input.actor.reason);
  const payload: PlaybookRevisionPayload = {
    version: 1,
    kind: "playbook",
    object: input.object,
    files: input.files,
  };
  const serialized = JSON.stringify(payload);
  const contentHash = playbookRevisionFingerprint({
    files: input.files,
    kind: input.object.kind,
    slug: input.object.slug,
    documentPath: input.object.path,
  });
  let storedPayload = serialized;
  let blobSha: string | null = null;
  if (Buffer.byteLength(serialized, "utf8") > CONTENT_REVISION_PAYLOAD_BLOB_LIMIT) {
    blobSha = spillRevisionPayloadSync(serialized);
    // The digest list keeps roots rebuildable without re-reading the blob.
    storedPayload = JSON.stringify({
      version: 1,
      kind: "blob",
      sha256: blobSha,
      files: [...new Set(input.files.map((file) => file.sha256))],
    });
  }
  const snapshot: ContentRevisionSnapshot = {
    slug: input.object.slug,
    title: input.object.slug,
    excerpt: null,
    body: "",
    publishDate: 0,
    updateDate: null,
    draft: input.changeKind === "create_draft" || input.changeKind === "update_draft",
    public: false,
    archivedAt: null,
    category: null,
    tags: [],
    author: null,
    image: null,
    metadata: null,
  };
  const id = insertRevision(tx, {
    domain: input.domain,
    contentKey: `${input.object.kind}:${input.object.slug}`,
    slug: input.object.slug,
    changeKind: input.changeKind,
    actor: input.actor,
    reason,
    snapshot,
    payload: storedPayload,
    contentHash,
    batchId: input.batchId,
    createdAt: input.createdAt,
  });
  insertRevisionRoots(tx, id, [
    ...input.files.map((file) => file.sha256),
    ...(blobSha ? [blobSha] : []),
  ]);
  return id;
}

/**
 * Spill an oversized Playbook payload into a file record. The revision keeps a
 * blob reference and the record becomes a GC root for as long as the row lives.
 * Synchronous so it can run inside the content-write transaction.
 */
export function spillRevisionPayloadSync(payload: string): string {
  return writeContentBlobSync(new TextEncoder().encode(payload), "application/json");
}

/** Write bytes to the content blob root and register the immutable file record. */
export function writeContentBlobSync(bytes: Uint8Array, mime: string | null): string {
  const sha256 = sha256Hex(bytes);
  const record = readContentFileRecord(sha256);
  // A record does not prove its bytes survived. Reusing one whose file is gone
  // writes a revision that is unreadable the moment it lands, so repair the bytes
  // in hand and point the record at where they now live.
  if (record && storedBytesExist(record)) return sha256;
  const storageKey = `${sha256.slice(0, 2)}/${sha256}`;
  const target = contentStoragePath(storageKey, "blob");
  mkdirSync(dirname(target), { recursive: true });
  if (!existsSync(target)) {
    const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(temporary, bytes, { flag: "wx" });
    renameSync(temporary, target);
  }
  if (record) {
    // The bytes are back at the canonical location; a record pointing anywhere
    // else would still miss them.
    db.update(contentFiles)
      .set({ storageKey, storageClass: "blob", bytes: bytes.byteLength })
      .where(eq(contentFiles.sha256, sha256))
      .run();
    return sha256;
  }
  db.insert(contentFiles)
    .values({
      sha256,
      hashAlgo: "sha256",
      bytes: bytes.byteLength,
      mime,
      storageKey,
      storageClass: "blob",
      retentionClass: "content",
      createdAt: Date.now(),
    })
    .onConflictDoNothing()
    .run();
  return sha256;
}

/** True when the location this record names still holds its bytes. */
function storedBytesExist(record: ContentFileRecord): boolean {
  try {
    return existsSync(contentStoragePath(record.storageKey, record.storageClass));
  } catch {
    // A storage class this process cannot resolve is unreachable, not present.
    return false;
  }
}

/** Stored Playbook objects already carry text and sha256; no bytes are re-read. */
export function playbookRevisionFiles(
  files: Iterable<{ path: string; sha256: string; text: string | null }>
): PlaybookRevisionFile[] {
  return [...files].map((file) =>
    file.text === null
      ? { path: file.path, sha256: file.sha256 }
      : { path: file.path, sha256: file.sha256, text: file.text }
  );
}

/** Encode draft files: text inline, binary bytes as a content-addressed blob. */
export async function encodePlaybookRevisionFiles(
  files: Iterable<{ path: string; bytes: Uint8Array }>
): Promise<PlaybookRevisionFile[]> {
  const encoded: PlaybookRevisionFile[] = [];
  for (const file of files) {
    const bytes = file.bytes;
    const text = decodeTextOrNull(bytes);
    if (text !== null) {
      encoded.push({ path: file.path, sha256: sha256Hex(bytes), text });
      continue;
    }
    const record = await ensureContentFile({ bytes, mime: null, retentionClass: "content" });
    encoded.push({ path: file.path, sha256: record.sha256 });
  }
  return encoded;
}

/**
 * Synchronous draft encoding for paths that must stay inside one transaction.
 * Draft rows are written with better-sqlite3, so history recording cannot await.
 */
export function encodePlaybookRevisionFilesSync(
  files: Iterable<{ path: string; bytes: Uint8Array }>
): PlaybookRevisionFile[] {
  const encoded: PlaybookRevisionFile[] = [];
  for (const file of files) {
    const text = decodeTextOrNull(file.bytes);
    if (text !== null) {
      encoded.push({ path: file.path, sha256: sha256Hex(file.bytes), text });
      continue;
    }
    encoded.push({ path: file.path, sha256: writeContentBlobSync(file.bytes, null) });
  }
  return encoded;
}

/**
 * Read-path encoding: a detail read must never write storage, so unknown bytes
 * keep only their digest and render as binary.
 */
function playbookRevisionFilesFromBytes(
  files: Iterable<{ path: string; bytes: Uint8Array }>
): PlaybookRevisionFile[] {
  return [...files].map((file) => {
    const text = decodeTextOrNull(file.bytes);
    return text === null
      ? { path: file.path, sha256: sha256Hex(file.bytes) }
      : { path: file.path, sha256: sha256Hex(file.bytes), text };
  });
}

/** Decode UTF-8 only when the bytes round-trip exactly; binary stays binary. */
function decodeTextOrNull(bytes: Uint8Array): string | null {
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return Buffer.from(decoded, "utf8").equals(Buffer.from(bytes)) ? decoded : null;
  } catch {
    return null;
  }
}

/** Every sha256 a live revision names, used as the file GC root. */
export function contentRevisionRootShas(): Set<string> {
  if (!db) return new Set();
  return new Set(
    db
      .select({ sha256: contentRevisionFiles.sha256 })
      .from(contentRevisionFiles)
      .all()
      .map((row) => row.sha256)
  );
}

export function isContentRevisionRoot(sha256: string): boolean {
  if (!db) return false;
  return Boolean(
    db
      .select({ sha256: contentRevisionFiles.sha256 })
      .from(contentRevisionFiles)
      .where(eq(contentRevisionFiles.sha256, sha256))
      .limit(1)
      .get()
  );
}

/** Rebuild the root index from live revision payloads; payloads stay the truth. */
export function rebuildContentRevisionFiles(): { revisions: number; files: number } {
  if (!db) throw new Error("Database is not initialized");
  return db.transaction((tx) => {
    const rows = tx
      .select({ id: contentRevisions.id, payload: contentRevisions.payload })
      .from(contentRevisions)
      .all();
    // Roots are replaced only once every payload still parses; a corrupt row must
    // fail the rebuild instead of silently dropping bytes the GC could collect.
    for (const row of rows) {
      try {
        JSON.parse(row.payload);
      } catch {
        throw new ContentRevisionError("INTEGRITY", "Revision payload is not valid JSON");
      }
    }
    tx.delete(contentRevisionFiles).run();
    let files = 0;
    for (const row of rows) {
      const shas = revisionPayloadShas(row.payload);
      if (shas.length === 0) continue;
      files += shas.length;
      tx.insert(contentRevisionFiles)
        .values(shas.map((sha256) => ({ revisionId: row.id, sha256 })))
        .onConflictDoNothing()
        .run();
    }
    return { revisions: rows.length, files };
  });
}

function revisionPayloadShas(raw: string, depth = 0): string[] {
  if (depth > 3) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const payload = parsed as Record<string, unknown>;
  if (payload.kind === "blob") {
    const shas = typeof payload.sha256 === "string" ? [payload.sha256] : [];
    if (Array.isArray(payload.files))
      for (const sha of payload.files) if (typeof sha === "string" && sha) shas.push(sha);
    return shas;
  }
  const shas: string[] = [];
  if (Array.isArray(payload.media)) {
    for (const entry of payload.media) {
      if (entry && typeof entry === "object") {
        const sha = (entry as Record<string, unknown>).sha256;
        if (typeof sha === "string" && sha) shas.push(sha);
      }
    }
  }
  if (Array.isArray(payload.files)) {
    for (const entry of payload.files) {
      if (entry && typeof entry === "object") {
        const sha = (entry as Record<string, unknown>).sha256;
        if (typeof sha === "string" && sha) shas.push(sha);
      }
    }
  }
  return shas;
}

function decodeCursor(cursor: string | null | undefined): { createdAt: number; id: string } | null {
  if (!cursor) return null;
  const separator = cursor.indexOf(":");
  if (separator <= 0) return null;
  const createdAt = Number(cursor.slice(0, separator));
  const id = cursor.slice(separator + 1);
  if (!Number.isFinite(createdAt) || !id) return null;
  return { createdAt, id };
}

const LIST_COLUMNS = {
  id: contentRevisions.id,
  domain: contentRevisions.domain,
  contentKey: contentRevisions.contentKey,
  revision: contentRevisions.revision,
  slug: contentRevisions.slug,
  changeKind: contentRevisions.changeKind,
  batchId: contentRevisions.batchId,
  createdAt: contentRevisions.createdAt,
  actorKind: contentRevisions.actorKind,
  actorId: contentRevisions.actorId,
  surface: contentRevisions.surface,
  tool: contentRevisions.tool,
  requestId: contentRevisions.requestId,
  approvalId: contentRevisions.approvalId,
  reason: contentRevisions.reason,
  contentHash: contentRevisions.contentHash,
  payloadVersion: contentRevisions.payloadVersion,
};

export async function listContentRevisions(
  input: ContentRevisionListInput = {}
): Promise<ContentRevisionListResult> {
  if (!db) await initializeDB();
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const conditions = [];
  if (input.domain) conditions.push(eq(contentRevisions.domain, input.domain));
  if (input.changeKind) conditions.push(eq(contentRevisions.changeKind, input.changeKind));
  if (input.slug) conditions.push(eq(contentRevisions.slug, input.slug));
  if (input.actorKind) conditions.push(eq(contentRevisions.actorKind, input.actorKind));
  if (input.actorId) conditions.push(eq(contentRevisions.actorId, input.actorId));
  if (input.contentKey) conditions.push(eq(contentRevisions.contentKey, input.contentKey));
  if (input.from !== undefined) conditions.push(gt(contentRevisions.createdAt, input.from - 1));
  if (input.to !== undefined) conditions.push(lt(contentRevisions.createdAt, input.to + 1));
  const cursor = decodeCursor(input.cursor);
  if (cursor) {
    conditions.push(
      or(
        lt(contentRevisions.createdAt, cursor.createdAt),
        and(eq(contentRevisions.createdAt, cursor.createdAt), lt(contentRevisions.id, cursor.id))
      )
    );
  }
  const rows = await db
    .select(LIST_COLUMNS)
    .from(contentRevisions)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(contentRevisions.createdAt), desc(contentRevisions.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page as ContentRevisionListItem[],
    nextCursor: rows.length > limit && last ? `${last.createdAt}:${last.id}` : null,
  };
}

export interface ContentRevisionDayActivity {
  /** Local calendar day as `YYYY-MM-DD`. */
  date: string;
  count: number;
}

/**
 * Calendar day key for one instant, cut at `offsetMinutes` east of UTC. The
 * reader's zone owns which day an instant belongs to, so bucketing cannot use
 * the server's zone: a revision at 18:00Z is the 11th in UTC+8 and the 10th in UTC.
 */
function dayKeyAtOffset(value: number, offsetMinutes: number): string {
  const shifted = new Date(value + offsetMinutes * 60_000);
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${shifted.getUTCFullYear()}-${month}-${day}`;
}

/**
 * Revisions per local day in an inclusive window, so the range picker can mark
 * the days that actually changed. Only the timestamp column is read.
 */
export async function contentRevisionDayCounts(input: {
  from: number;
  to: number;
  domain?: ContentRevisionDomain;
  actorKind?: ContentRevisionActorKind;
  /** Reader's offset east of UTC; omitted means the server's own zone. */
  offsetMinutes?: number;
}): Promise<ContentRevisionDayActivity[]> {
  if (!db) await initializeDB();
  const offsetMinutes = input.offsetMinutes ?? -new Date().getTimezoneOffset();
  const conditions = [
    gt(contentRevisions.createdAt, input.from - 1),
    lt(contentRevisions.createdAt, input.to + 1),
  ];
  if (input.domain) conditions.push(eq(contentRevisions.domain, input.domain));
  if (input.actorKind) conditions.push(eq(contentRevisions.actorKind, input.actorKind));
  const rows = await db
    .select({ createdAt: contentRevisions.createdAt })
    .from(contentRevisions)
    .where(and(...conditions));
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = dayKeyAtOffset(row.createdAt, offsetMinutes);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts]
    .map(([date, count]) => ({ date, count }))
    .sort((left, right) => left.date.localeCompare(right.date));
}

function resolvePayload(raw: string): { payload: ContentRevisionPayloadBody; shas: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ContentRevisionError("INTEGRITY", "Revision payload is not valid JSON");
  }
  const payload = parsed as ContentRevisionPayloadBody;
  if (!payload || typeof payload !== "object")
    throw new ContentRevisionError("INTEGRITY", "Revision payload is not an object");
  if (payload.version !== 1)
    throw new ContentRevisionError("INTEGRITY", "Unsupported revision payload version");
  return { payload, shas: revisionPayloadShas(raw) };
}

/** Presence check that never reads the bytes, unlike a full content-file read. */
function isStoredBlob(sha256: string): boolean {
  const record = readContentFileRecord(sha256);
  if (!record) return false;
  try {
    return existsSync(contentStoragePath(record.storageKey, record.storageClass));
  } catch {
    return false;
  }
}

async function resolveMedia(
  entries: readonly ContentMediaEntry[]
): Promise<ContentRevisionMediaResolution[]> {
  const resolved: ContentRevisionMediaResolution[] = [];
  for (const entry of entries) {
    resolved.push({ ...entry, available: entry.sha256 ? isStoredBlob(entry.sha256) : false });
  }
  return resolved;
}

function isoDay(value: number | null): string | null {
  if (!value || !Number.isFinite(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

/** Metadata keys already carried by a snapshot column or the media manifest. */
const DOCUMENT_METADATA_DUPLICATES = new Set([
  "title",
  "slug",
  "excerpt",
  "publishDate",
  "updateDate",
  "draft",
  "public",
  "archivedAt",
  "category",
  "tags",
  "author",
  "image",
  "content",
  "body",
  "media",
  "mediaVersion",
]);

/**
 * One canonical Markdown document for a revision side: the authored body under
 * the frontmatter it was stored with. Metadata extras such as attachments and
 * clipping are frontmatter, so they appear once instead of as a second field.
 */
function contentRevisionDocument(snapshot: ContentRevisionSnapshot): string {
  const frontmatter: Record<string, unknown> = {
    title: snapshot.title,
    slug: snapshot.slug,
    excerpt: snapshot.excerpt,
    date: isoDay(snapshot.publishDate),
    updateDate: isoDay(snapshot.updateDate),
    draft: snapshot.draft,
    public: snapshot.public,
    archivedAt: isoDay(snapshot.archivedAt),
    category: snapshot.category,
    tags: snapshot.tags,
    author: snapshot.author,
    image: snapshot.image,
  };
  for (const [key, value] of Object.entries(parseMetadata(snapshot.metadata))) {
    if (DOCUMENT_METADATA_DUPLICATES.has(key) || Object.hasOwn(frontmatter, key)) continue;
    frontmatter[key] = value;
  }
  for (const [key, value] of Object.entries(frontmatter)) {
    if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) {
      delete frontmatter[key];
    }
  }
  const body = snapshot.body.replace(/\r\n?/gu, "\n").replace(/\s+$/u, "");
  return matter.stringify(body ? `${body}\n` : "\n", frontmatter);
}

function contentDocumentPath(domain: ContentRevisionDomain, slug: string): string {
  return domain === "memo" ? `Memos/${slug}.md` : `blog/${slug}.md`;
}

/** Content rows are one document; the two revision sides share its path. */
function contentRevisionDocuments(
  domain: ContentRevisionDomain,
  before: ContentRevisionSnapshot | null,
  after: ContentRevisionSnapshot | null
): ContentRevisionDocument[] {
  const source = after ?? before;
  if (!source) return [];
  const beforeText = before ? contentRevisionDocument(before) : null;
  const afterText = after ? contentRevisionDocument(after) : null;
  return [
    {
      path: contentDocumentPath(domain, source.slug),
      before: beforeText,
      after: afterText,
      binary: false,
      changed: beforeText !== afterText,
    },
  ];
}

/**
 * Playbook objects are file sets. Every file becomes its own document so the
 * detail view never concatenates files into one synthetic text.
 */
function playbookRevisionDocuments(
  before: PlaybookRevisionFile[] | null,
  after: PlaybookRevisionFile[] | null
): ContentRevisionDocument[] {
  const paths = new Set<string>();
  for (const file of before ?? []) paths.add(file.path);
  for (const file of after ?? []) paths.add(file.path);
  return [...paths].map((path) => {
    const left = before?.find((file) => file.path === path) ?? null;
    const right = after?.find((file) => file.path === path) ?? null;
    return {
      path,
      before: left?.text ?? null,
      after: right?.text ?? null,
      binary:
        (left !== null && left.text === undefined) || (right !== null && right.text === undefined),
      changed: left === null || right === null || left.sha256 !== right.sha256,
    };
  });
}

function isPlaybookRevisionDomain(domain: ContentRevisionDomain): boolean {
  return (
    domain === "playbook_topic" || domain === "playbook_project" || domain === "playbook_policy"
  );
}

/** Draft-side revisions describe `playbook_drafts`; the rest describe the library. */
const DRAFT_CHANGE_KINDS = [
  "create_draft",
  "update_draft",
  "withdraw",
] as const satisfies readonly ContentRevisionChangeKind[];

/**
 * A draft and its published copy share one content key but are different states,
 * so an after-state only comes from the same chain: the next published write
 * cannot say what a draft save produced, or the reverse.
 */
function revisionChain(changeKind: ContentRevisionChangeKind): "draft" | "library" {
  return (DRAFT_CHANGE_KINDS as readonly ContentRevisionChangeKind[]).includes(changeKind)
    ? "draft"
    : "library";
}

/**
 * These kinds leave no visible state behind: a deletion's key belongs to a
 * different object afterwards, and a withdrawn draft ceases to exist.
 */
function hasNoAfterState(changeKind: ContentRevisionChangeKind): boolean {
  return (
    changeKind === "delete" || changeKind === "repo_remote_delete" || changeKind === "withdraw"
  );
}

/** Current stored Playbook object, used as the after side of its latest revision. */
async function currentPlaybookRevisionPayload(
  current: ContentRevisionListItem
): Promise<PlaybookRevisionPayload | null> {
  // Each chain reads only its own store: a pending draft is the draft chain's
  // current state, never the outcome of a published revision.
  const draft =
    revisionChain(current.changeKind) === "draft"
      ? new PlaybookActionStore().getDraft(current.contentKey)
      : null;
  if (draft) {
    const kind = draft.kind as PlaybookObjectKind;
    const slug = draft.targetSlug ?? draft.slug;
    const path = playbookObjectPaths(kind, slug).document;
    const files = playbookRevisionFilesFromBytes(
      draft.files.map((file) => ({ path: file.path, bytes: decodeBase64(file.data) }))
    );
    const document = files.find((file) => file.path === path);
    return {
      version: 1,
      kind: "playbook",
      object: {
        kind,
        slug,
        path,
        contentHash: document?.sha256 ?? "",
        revision: current.revision + 1,
      },
      files,
    };
  }
  // A draft that is gone was consumed by the publish that took it, so the object's
  // current state is not this revision's result: later pulls and publishes move it
  // on. Read the outcome of the revision that consumed the draft instead.
  if (revisionChain(current.changeKind) === "draft") {
    const consumer = db
      .select(LIST_COLUMNS)
      .from(contentRevisions)
      .where(
        and(
          eq(contentRevisions.domain, current.domain),
          eq(contentRevisions.contentKey, current.contentKey),
          gt(contentRevisions.revision, current.revision),
          notInArray(contentRevisions.changeKind, [...DRAFT_CHANGE_KINDS])
        )
      )
      .orderBy(contentRevisions.revision)
      .limit(1)
      .get();
    if (!consumer) return null;
    const produced = nextRevisionPayload(consumer as ContentRevisionListItem);
    if (produced) return await hydrateRevisionPayload(produced);
  }
  // Static import would cycle: playbook-content-store imports recordPlaybookRevision here.
  const { readPlaybookObjectRevision } = await import("./playbook-content-store");
  const record = readPlaybookObjectRevision(current.contentKey);
  if (!record) return null;
  return { version: 1, kind: "playbook", object: record.object, files: record.files };
}

function nextRevisionPayload(current: ContentRevisionListItem): ContentRevisionPayloadBody | null {
  if (hasNoAfterState(current.changeKind)) return null;
  const sameChain =
    revisionChain(current.changeKind) === "draft"
      ? inArray(contentRevisions.changeKind, [...DRAFT_CHANGE_KINDS])
      : notInArray(contentRevisions.changeKind, [...DRAFT_CHANGE_KINDS]);
  const next = db
    .select({ payload: contentRevisions.payload })
    .from(contentRevisions)
    .where(
      and(
        eq(contentRevisions.domain, current.domain),
        eq(contentRevisions.contentKey, current.contentKey),
        gt(contentRevisions.revision, current.revision),
        sameChain
      )
    )
    .orderBy(contentRevisions.revision)
    .limit(1)
    .get();
  if (next) {
    const decoded = resolvePayload(next.payload).payload;
    return decoded;
  }
  if (current.domain !== "post" && current.domain !== "memo" && current.domain !== "project")
    return null;
  const row = db
    .select()
    .from(posts)
    .where(and(eq(posts.id, current.contentKey), eq(posts.type, current.domain)))
    .get();
  if (!row) return null;
  return {
    version: 1,
    kind: "content",
    content: contentRevisionSnapshot(row),
    media: readContentMediaManifest(row.metadata),
  };
}

async function hydrateRevisionPayload(
  payload: ContentRevisionPayloadBody
): Promise<ContentRevisionPayloadBody> {
  if (payload.kind !== "blob" || !payload.sha256) return payload;
  let bytes: Uint8Array;
  try {
    bytes = await readContentFileBytes(payload.sha256);
  } catch {
    // A missing or mismatched blob is a readable revision with an unreadable
    // body, never a failed read and never another file's bytes.
    throw new ContentRevisionError("UNAVAILABLE", "Revision payload blob is unavailable");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ContentRevisionError("INTEGRITY", "Revision payload is not valid UTF-8");
  }
  // Validate the spilled body exactly like an inline one: a decoder that trusts
  // an unknown version reads a newer payload as if it were version 1.
  return resolvePayload(text).payload;
}

function revisionState(payload: ContentRevisionPayloadBody | null): unknown {
  if (!payload) return null;
  if (payload.kind === "content") return payload.content;
  if (payload.kind === "playbook") return payload.object;
  return null;
}

export async function getContentRevision(id: string): Promise<ContentRevisionDetail> {
  if (!db) await initializeDB();
  const row = db.select().from(contentRevisions).where(eq(contentRevisions.id, id)).get();
  if (!row) throw new ContentRevisionError("NOT_FOUND", "Revision not found");
  const item: ContentRevisionListItem = {
    id: row.id,
    domain: row.domain as ContentRevisionDomain,
    contentKey: row.contentKey,
    revision: row.revision,
    slug: row.slug,
    changeKind: row.changeKind as ContentRevisionChangeKind,
    batchId: row.batchId,
    createdAt: row.createdAt,
    actorKind: row.actorKind as ContentRevisionActorKind,
    actorId: row.actorId,
    surface: row.surface,
    tool: row.tool,
    requestId: row.requestId,
    approvalId: row.approvalId,
    reason: row.reason,
    contentHash: row.contentHash,
    payloadVersion: row.payloadVersion,
  };
  let payload: ContentRevisionPayloadBody | null = null;
  try {
    payload = await hydrateRevisionPayload(resolvePayload(row.payload).payload);
  } catch (error) {
    // A missing payload blob does not hide the revision: its metadata still reads.
    if (!(error instanceof ContentRevisionError && error.code === "UNAVAILABLE")) {
      if (error instanceof ContentRevisionError) throw error;
      throw new ContentRevisionError("INTEGRITY", "Revision payload is unreadable");
    }
  }
  if (!payload) {
    return {
      ...item,
      before: null,
      after: null,
      documents: [],
      media: [],
      payloadUnavailable: true,
      afterUnavailable: false,
    };
  }
  const next = nextRevisionPayload(item);
  let afterPayload: ContentRevisionPayloadBody | null = null;
  let afterUnavailable = false;
  if (next) {
    try {
      afterPayload = await hydrateRevisionPayload(next);
    } catch (error) {
      if (error instanceof ContentRevisionError && error.code === "UNAVAILABLE") {
        // Never substitute the live object for a deleted or unreadable neighbour.
        afterUnavailable = true;
      } else if (error instanceof ContentRevisionError) {
        throw error;
      } else {
        throw new ContentRevisionError("INTEGRITY", "Revision payload is unreadable");
      }
    }
  }
  // The live table may already hold a different object under the same key.
  if (
    !afterPayload &&
    !afterUnavailable &&
    isPlaybookRevisionDomain(item.domain) &&
    !hasNoAfterState(item.changeKind)
  ) {
    try {
      afterPayload = await currentPlaybookRevisionPayload(item);
    } catch (error) {
      if (error instanceof ContentRevisionError && error.code === "UNAVAILABLE") {
        afterUnavailable = true;
      } else if (error instanceof ContentRevisionError) {
        throw error;
      } else {
        throw new ContentRevisionError("INTEGRITY", "Revision payload is unreadable");
      }
    }
  }
  const media =
    payload.kind === "content"
      ? await resolveMedia(payload.media)
      : ([] as ContentRevisionMediaResolution[]);
  let documents: ContentRevisionDocument[] = [];
  // A creation revision has no previous state, so every file reads as added.
  const isCreation = item.changeKind === "create" || item.changeKind === "create_draft";
  if (payload.kind === "content") {
    documents = contentRevisionDocuments(
      item.domain,
      isCreation ? null : payload.content,
      afterPayload?.kind === "content" ? afterPayload.content : null
    );
  } else if (payload.kind === "playbook") {
    documents = playbookRevisionDocuments(
      isCreation ? null : payload.files,
      afterPayload?.kind === "playbook" ? afterPayload.files : null
    );
  }
  return {
    ...item,
    before: isCreation ? null : revisionState(payload),
    after: revisionState(afterPayload),
    documents,
    media,
    payloadUnavailable: false,
    afterUnavailable,
  };
}

/**
 * Delete revisions older than the retention window. Each batch removes a
 * revision and its roots in one transaction; a dead root row can never outlive
 * its revision. Returns the number of deleted rows.
 */
export async function pruneContentRevisions(
  options: { now?: number; retentionMs?: number; batchSize?: number } = {}
): Promise<{ deleted: number; cutoff: number }> {
  if (!db) await initializeDB();
  const now = options.now ?? Date.now();
  const cutoff = now - (options.retentionMs ?? CONTENT_REVISION_RETENTION_MS);
  const batchSize = Math.max(1, Math.min(options.batchSize ?? 500, 5000));
  let deleted = 0;
  for (;;) {
    const ids = db
      .select({ id: contentRevisions.id })
      .from(contentRevisions)
      .where(lt(contentRevisions.createdAt, cutoff))
      .limit(batchSize)
      .all()
      .map((row) => row.id);
    if (ids.length === 0) break;
    db.transaction((tx) => {
      tx.delete(contentRevisionFiles).where(inArray(contentRevisionFiles.revisionId, ids)).run();
      tx.delete(contentRevisions).where(inArray(contentRevisions.id, ids)).run();
    });
    deleted += ids.length;
    if (ids.length < batchSize) break;
    // Yield between batches: the loop is synchronous sqlite, so a large backlog
    // would otherwise hold the event loop for the whole prune.
    await Bun.sleep(0);
  }
  return { deleted, cutoff };
}
