/**
 * Immutable file records and content-addressed blob storage.
 *
 * A file record describes bytes, not a path. Content pins a sha256 in
 * `content_file_refs`; the same bytes can be referenced by many paths. Blobs are
 * written once, verified on read, and never truncated in place.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { getLocalPath, isLocalContentEnabled } from "@/config/paths";
import { db, initializeDB } from "@/lib/db";
import { contentFiles } from "@/lib/schema";

export type ContentFileStorageClass = "blob" | "playbook-legacy" | "local-legacy";
export type ContentFileRetentionClass = "content" | "upload-library";

export interface ContentFileRecord {
  sha256: string;
  hashAlgo: string;
  bytes: number;
  mime: string | null;
  storageKey: string;
  storageClass: ContentFileStorageClass;
  retentionClass: ContentFileRetentionClass;
  createdAt: number;
}

export class ContentFileError extends Error {
  constructor(
    readonly code: "VALIDATION" | "NOT_FOUND" | "INTEGRITY" | "IO",
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "ContentFileError";
  }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function contentBlobRoot(): string {
  const configured = process.env.CONTENT_BLOB_ROOT?.trim();
  if (configured) return resolve(configured);
  return join(dirname(resolve(process.env.DB_PATH || "./sqlite.db")), "content-blobs");
}

function assertSafeStorageKey(storageKey: string): string {
  const clean = storageKey.replace(/\\/gu, "/").replace(/^\/+/u, "");
  const segments = clean.split("/").filter(Boolean);
  if (!segments.length || segments.some((segment) => segment === ".." || segment === "."))
    throw new ContentFileError("VALIDATION", `Unsafe content file storage key: ${storageKey}`);
  return segments.join("/");
}

/** Resolve a storage key for a record without exposing the host path to callers. */
export function contentStoragePath(
  storageKey: string,
  storageClass: ContentFileStorageClass = "blob"
): string {
  const key = assertSafeStorageKey(storageKey);
  if (storageClass === "playbook-legacy") {
    const root = join(dirname(resolve(process.env.DB_PATH || "./sqlite.db")), "playbook-media");
    const target = resolve(root, key);
    if (!target.startsWith(root + sep))
      throw new ContentFileError("VALIDATION", "Unsafe Playbook media key");
    return target;
  }
  if (storageClass === "local-legacy") {
    if (!isLocalContentEnabled())
      throw new ContentFileError("IO", "Local content source is disabled");
    return getLocalPath(key);
  }
  const root = contentBlobRoot();
  const target = resolve(root, key);
  if (target !== root && !target.startsWith(root + sep))
    throw new ContentFileError("VALIDATION", "Unsafe content blob key");
  return target;
}

/**
 * Compatibility reader for a content path. Uploads live under `public/`, while
 * authored content and Playbook media live under their configured roots.
 */
export function resolveLegacyContentPath(relativePath: string): string {
  const clean = assertSafeStorageKey(relativePath);
  if (clean.startsWith("uploads/")) {
    const configured = process.env.MEDIA_UPLOAD_DIR?.trim();
    if (configured) return join(configured, clean.replace(/^uploads\/images\//u, ""));
    return join(process.cwd(), "public", clean);
  }
  if (clean.startsWith("playbook-media/"))
    return join(dirname(resolve(process.env.DB_PATH || "./sqlite.db")), clean);
  if (!isLocalContentEnabled())
    throw new ContentFileError("IO", "Local content source is disabled");
  return getLocalPath(clean);
}

export function readContentFileRecord(sha256: string): ContentFileRecord | null {
  if (!db) return null;
  const row = db.select().from(contentFiles).where(eq(contentFiles.sha256, sha256)).get();
  return row ? (row as ContentFileRecord) : null;
}

async function writeBlob(storageKey: string, bytes: Uint8Array, sha256: string) {
  const target = contentStoragePath(storageKey, "blob");
  const existing = await stat(target).catch(() => null);
  if (existing?.isFile()) {
    if (existing.size !== bytes.byteLength)
      throw new ContentFileError("INTEGRITY", `Blob size mismatch: ${sha256}`);
    const current = await readFile(target);
    if (sha256Hex(current) !== sha256)
      throw new ContentFileError("INTEGRITY", `Blob digest mismatch: ${sha256}`);
    return;
  }
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random()
    .toString(16)
    .slice(2)}`;
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function ensureContentFile(input: {
  bytes: Uint8Array;
  mime?: string | null;
  retentionClass?: ContentFileRetentionClass;
}): Promise<ContentFileRecord> {
  if (!db) await initializeDB();
  const sha256 = sha256Hex(input.bytes);
  const existing = readContentFileRecord(sha256);
  if (existing) {
    const retentionClass =
      input.retentionClass === "upload-library" ? "upload-library" : existing.retentionClass;
    if (existing.storageClass === "blob") {
      await writeBlob(existing.storageKey, input.bytes, sha256);
      if (retentionClass !== existing.retentionClass) {
        db.update(contentFiles)
          .set({ retentionClass })
          .where(eq(contentFiles.sha256, sha256))
          .run();
      }
      return readContentFileRecord(sha256) ?? existing;
    }
    // A record may first appear through a Playbook or legacy path. Content
    // readers must not depend on that path staying alive, so promote the bytes
    // to the canonical blob store before returning the shared record.
    const storageKey = `${sha256.slice(0, 2)}/${sha256}`;
    await writeBlob(storageKey, input.bytes, sha256);
    db.update(contentFiles)
      .set({
        storageKey,
        storageClass: "blob",
        bytes: input.bytes.byteLength,
        mime: existing.mime ?? input.mime ?? null,
        retentionClass,
      })
      .where(eq(contentFiles.sha256, sha256))
      .run();
    return readContentFileRecord(sha256) ?? existing;
  }

  const storageKey = `${sha256.slice(0, 2)}/${sha256}`;
  await writeBlob(storageKey, input.bytes, sha256);
  const values: ContentFileRecord = {
    sha256,
    hashAlgo: "sha256",
    bytes: input.bytes.byteLength,
    mime: input.mime ?? null,
    storageKey,
    storageClass: "blob",
    retentionClass: input.retentionClass ?? "content",
    createdAt: Date.now(),
  };
  db.insert(contentFiles).values(values).onConflictDoNothing().run();
  return readContentFileRecord(sha256) ?? values;
}

/**
 * Register bytes that already live at a non-blob storage key (Playbook media or
 * a migrated local path). The existing file is verified before the record is
 * created; a mismatch never produces a record.
 */
export async function recordExistingContentFile(input: {
  bytes: Uint8Array;
  storageKey: string;
  storageClass: Exclude<ContentFileStorageClass, "blob">;
  mime?: string | null;
  retentionClass?: ContentFileRetentionClass;
}): Promise<ContentFileRecord> {
  if (!db) await initializeDB();
  const sha256 = sha256Hex(input.bytes);
  const existing = readContentFileRecord(sha256);
  if (existing) return existing;
  const absolute = contentStoragePath(input.storageKey, input.storageClass);
  const onDisk = await readFile(absolute).catch(() => null);
  if (!onDisk)
    throw new ContentFileError("NOT_FOUND", `Content file is unavailable: ${input.storageKey}`);
  if (sha256Hex(onDisk) !== sha256)
    throw new ContentFileError("INTEGRITY", `Content file digest mismatch: ${input.storageKey}`);
  const values: ContentFileRecord = {
    sha256,
    hashAlgo: "sha256",
    bytes: input.bytes.byteLength,
    mime: input.mime ?? null,
    storageKey: assertSafeStorageKey(input.storageKey),
    storageClass: input.storageClass,
    retentionClass: input.retentionClass ?? "content",
    createdAt: Date.now(),
  };
  db.insert(contentFiles).values(values).onConflictDoNothing().run();
  return readContentFileRecord(sha256) ?? values;
}

/** Synchronous variant for the Playbook codec, which encodes payloads in place. */
export function recordExistingContentFileSync(input: {
  bytes: Uint8Array;
  storageKey: string;
  storageClass: Exclude<ContentFileStorageClass, "blob">;
  mime?: string | null;
  retentionClass?: ContentFileRetentionClass;
}): ContentFileRecord {
  if (!db) throw new ContentFileError("IO", "Database is not initialized");
  const sha256 = sha256Hex(input.bytes);
  const existing = readContentFileRecord(sha256);
  if (existing) return existing;
  const absolute = contentStoragePath(input.storageKey, input.storageClass);
  let onDisk: Uint8Array;
  try {
    onDisk = readFileSync(absolute);
  } catch {
    throw new ContentFileError("NOT_FOUND", "Content file is unavailable");
  }
  if (sha256Hex(onDisk) !== sha256)
    throw new ContentFileError("INTEGRITY", `Content file digest mismatch: ${input.storageKey}`);
  const values: ContentFileRecord = {
    sha256,
    hashAlgo: "sha256",
    bytes: input.bytes.byteLength,
    mime: input.mime ?? null,
    storageKey: assertSafeStorageKey(input.storageKey),
    storageClass: input.storageClass,
    retentionClass: input.retentionClass ?? "content",
    createdAt: Date.now(),
  };
  db.insert(contentFiles).values(values).onConflictDoNothing().run();
  return readContentFileRecord(sha256) ?? values;
}

export async function readContentFileBytes(sha256: string): Promise<Uint8Array> {
  const record = readContentFileRecord(sha256);
  if (!record) throw new ContentFileError("NOT_FOUND", `Content file not found: ${sha256}`);
  const absolute = contentStoragePath(record.storageKey, record.storageClass);
  const bytes = await readFile(absolute).catch(() => null);
  if (!bytes) throw new ContentFileError("NOT_FOUND", `Content blob is unavailable: ${sha256}`);
  if (sha256Hex(bytes) !== sha256)
    throw new ContentFileError("INTEGRITY", `Content blob digest mismatch: ${sha256}`);
  return bytes;
}

export async function deleteContentFile(sha256: string): Promise<void> {
  if (!db) await initializeDB();
  const record = readContentFileRecord(sha256);
  if (!record) return;
  const deleted = db
    .delete(contentFiles)
    .where(
      and(
        eq(contentFiles.sha256, sha256),
        sql`not exists (select 1 from content_file_refs where sha256 = ${sha256})`
      )
    )
    .returning({ sha256: contentFiles.sha256 })
    .get();
  if (!deleted)
    throw new ContentFileError("VALIDATION", `Content file is still referenced: ${sha256}`);
  const absolute = contentStoragePath(record.storageKey, record.storageClass);
  try {
    await rm(absolute, { force: true });
  } catch (error) {
    db.insert(contentFiles).values(record).onConflictDoNothing().run();
    throw new ContentFileError("IO", `Failed to remove content file: ${sha256}`, { cause: error });
  }
}

export function listContentFileRecords(): ContentFileRecord[] {
  if (!db) return [];
  return db.select().from(contentFiles).all() as ContentFileRecord[];
}
