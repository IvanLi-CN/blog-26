/**
 * Media tool service.
 *
 * v1 only supports upload and list (ADR 0050, REQ-ITL-008). Uploads reuse the
 * administrator image validation and land in the public uploads directory; the
 * tool result never exposes an absolute host path.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { type ContentFileRecord, ensureContentFile } from "./content-files";

export const MEDIA_ALLOWED_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/webp",
] as const;

export const MEDIA_MAX_BYTES = 5 * 1024 * 1024;

type MediaAllowedType = (typeof MEDIA_ALLOWED_TYPES)[number];

/** The only extensions an upload may persist, keyed to the type they represent. */
const MEDIA_EXTENSION_TYPES: Readonly<Record<string, MediaAllowedType>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

const MEDIA_TYPE_EXTENSIONS: Readonly<Record<MediaAllowedType, string>> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};

function isAllowedMediaType(value: string): value is MediaAllowedType {
  return (MEDIA_ALLOWED_TYPES as readonly string[]).includes(value);
}

export type MediaUploadResult = {
  filename: string;
  url: string;
  size: number;
  type: string;
  sha256: string;
};

export type MediaListItem = {
  filename: string;
  url: string;
  size: number;
  type: string;
  modifiedAt: string;
};

export class MediaToolError extends Error {
  constructor(
    readonly code: "VALIDATION" | "NOT_FOUND" | "INTERNAL",
    message: string
  ) {
    super(message);
    this.name = "MediaToolError";
  }
}

function uploadDirectory(): string {
  return process.env.MEDIA_UPLOAD_DIR?.trim() || join(process.cwd(), "public", "uploads", "images");
}

function filenameMediaType(filename: string): MediaAllowedType | null {
  return MEDIA_EXTENSION_TYPES[extname(filename).slice(1).toLowerCase()] ?? null;
}

/**
 * The stored extension always follows the validated media type, never the
 * caller's filename: a `cover.svg` upload must not persist an SVG on an image
 * host. A filename extension that is not an allowed image extension, or that
 * contradicts the declared type, is rejected instead of being trusted.
 */
function mediaTypeFor(filename: string, declared: string | undefined): MediaAllowedType {
  const extension = extname(filename).slice(1).toLowerCase();
  const fromFilename = MEDIA_EXTENSION_TYPES[extension] ?? null;
  if (extension && !fromFilename)
    throw new MediaToolError(
      "VALIDATION",
      "Filename extension must be one of png, jpg, jpeg, gif, or webp"
    );
  if (declared) {
    if (!isAllowedMediaType(declared))
      throw new MediaToolError("VALIDATION", "Unsupported media type");
    if (fromFilename && MEDIA_TYPE_EXTENSIONS[declared] !== MEDIA_TYPE_EXTENSIONS[fromFilename])
      throw new MediaToolError(
        "VALIDATION",
        "Filename extension does not match the declared media type"
      );
    // `image/jpg` is accepted as an alias, but stored media always reports the
    // canonical `image/jpeg` so upload and list round-trips stay comparable.
    return declared === "image/jpg" ? "image/jpeg" : declared;
  }
  if (!fromFilename)
    throw new MediaToolError(
      "VALIDATION",
      "Declare a supported media type or use a supported image extension"
    );
  return fromFilename;
}

function decodeBase64(content: string): Buffer {
  const compact = content.replace(/\s+/gu, "");
  if (!compact || !/^[A-Za-z0-9+/]+={0,2}$/u.test(compact))
    throw new MediaToolError("VALIDATION", "Media content must be valid base64");
  const buffer = Buffer.from(compact, "base64");
  if (buffer.length === 0) throw new MediaToolError("VALIDATION", "Media content is empty");
  return buffer;
}

export async function uploadMedia(input: {
  filename: string;
  content: string;
  contentType?: string;
}): Promise<MediaUploadResult> {
  const filename = input.filename.trim();
  if (!filename) throw new MediaToolError("VALIDATION", "Filename is required");
  const declared = input.contentType?.trim();
  const type = mediaTypeFor(filename, declared || undefined);
  const buffer = decodeBase64(input.content);
  if (buffer.length > MEDIA_MAX_BYTES)
    throw new MediaToolError("VALIDATION", "Media exceeds the 5MB limit");

  const directory = uploadDirectory();
  await mkdir(directory, { recursive: true });
  const safeFilename = `${Date.now()}-${randomUUID()}.${MEDIA_TYPE_EXTENSIONS[type]}`;
  const target = join(directory, safeFilename);
  await writeFile(target, buffer, { flag: "wx" });
  let record: ContentFileRecord;
  try {
    record = await ensureContentFile({
      bytes: buffer,
      mime: type,
      retentionClass: "upload-library",
    });
  } catch (error) {
    await rm(target, { force: true }).catch(() => undefined);
    throw error;
  }
  return {
    filename: safeFilename,
    url: `/uploads/images/${safeFilename}`,
    size: buffer.length,
    type,
    sha256: record.sha256,
  };
}

export async function listMedia(input: {
  page: number;
  limit: number;
}): Promise<{ items: MediaListItem[]; page: number; limit: number; hasMore: boolean }> {
  const directory = uploadDirectory();
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return { items: [], page: input.page, limit: input.limit, hasMore: false };
  }

  const entries: MediaListItem[] = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const type = filenameMediaType(name);
    if (!type) continue;
    const info = await stat(join(directory, name)).catch(() => null);
    if (!info?.isFile()) continue;
    entries.push({
      filename: name,
      url: `/uploads/images/${name}`,
      size: info.size,
      type,
      modifiedAt: info.mtime.toISOString(),
    });
  }
  entries.sort((left, right) => (left.modifiedAt < right.modifiedAt ? 1 : -1));
  const offset = (input.page - 1) * input.limit;
  const items = entries.slice(offset, offset + input.limit);
  return {
    items,
    page: input.page,
    limit: input.limit,
    hasMore: offset + items.length < entries.length,
  };
}
