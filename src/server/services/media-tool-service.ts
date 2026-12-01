/**
 * Media tool service.
 *
 * v1 only supports upload and list (ADR 0050, REQ-ITL-008). Uploads reuse the
 * administrator image validation and land in the public uploads directory; the
 * tool result never exposes an absolute host path.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";

export const MEDIA_ALLOWED_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/webp",
] as const;

export const MEDIA_MAX_BYTES = 5 * 1024 * 1024;

export type MediaUploadResult = {
  filename: string;
  url: string;
  size: number;
  type: string;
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

function mediaTypeFor(filename: string, declared: string | undefined): string {
  if (declared) {
    if (!(MEDIA_ALLOWED_TYPES as readonly string[]).includes(declared))
      throw new MediaToolError("VALIDATION", "Unsupported media type");
    return declared;
  }
  const extension = extname(filename).toLowerCase();
  const inferred =
    extension === ".png"
      ? "image/png"
      : extension === ".gif"
        ? "image/gif"
        : extension === ".webp"
          ? "image/webp"
          : "image/jpeg";
  return inferred;
}

function safeExtension(filename: string): string {
  const extension = extname(filename).slice(1).toLowerCase();
  return /^[a-z0-9]{1,8}$/u.test(extension) ? extension : "jpg";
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
  const type = mediaTypeFor(filename, input.contentType);
  const buffer = decodeBase64(input.content);
  if (buffer.length > MEDIA_MAX_BYTES)
    throw new MediaToolError("VALIDATION", "Media exceeds the 5MB limit");

  const directory = uploadDirectory();
  await mkdir(directory, { recursive: true });
  const safeFilename = `${Date.now()}-${randomUUID()}.${safeExtension(filename)}`;
  await writeFile(join(directory, safeFilename), buffer, { flag: "wx" });
  return {
    filename: safeFilename,
    url: `/uploads/images/${safeFilename}`,
    size: buffer.length,
    type,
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
    const info = await stat(join(directory, name)).catch(() => null);
    if (!info?.isFile()) continue;
    entries.push({
      filename: name,
      url: `/uploads/images/${name}`,
      size: info.size,
      type: mediaTypeFor(name, undefined),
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
