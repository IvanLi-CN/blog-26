export const filesApiRuntime = "nodejs";
export const filesApiDynamic = "force-dynamic";

import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { getLocalPath, isLocalContentEnabled } from "@/config/paths";
import { extractAuthFromRequest } from "@/lib/auth-utils";
import {
  appendPublicCorsHeaders,
  createPublicCorsPreflightResponse,
  resolveRequestOrigin,
} from "@/lib/public-cors";
import { sanitizePublicErrorBody } from "@/lib/public-error-presets";
import { inferPublicMediaMimeType } from "@/lib/public-media";
import { type ContentFileRecord, ensureContentFile } from "@/server/services/content-files";
import { recordMediaIdentity } from "@/server/services/media-identity";

const FILES_API_ALLOWED_METHODS = ["GET", "HEAD", "POST", "PUT", "OPTIONS"] as const;

function normalizeOrigin(raw: string | null | undefined) {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function isCrossOriginWriteRequest(request: Request) {
  const callerOrigin = normalizeOrigin(request.headers.get("origin"));
  const requestOrigin = resolveRequestOrigin(request);
  return Boolean(callerOrigin && requestOrigin && callerOrigin !== requestOrigin);
}

function json(request: Request, data: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  appendPublicCorsHeaders(headers, request, FILES_API_ALLOWED_METHODS);
  return new Response(JSON.stringify(sanitizePublicErrorBody(data, init.status ?? 200)), {
    ...init,
    headers,
  });
}

function withCors(headersInit: HeadersInit | undefined, request: Request) {
  const headers = new Headers(headersInit);
  appendPublicCorsHeaders(headers, request, FILES_API_ALLOWED_METHODS);
  return headers;
}

function isImageRequest(filePath: string, request: Request): boolean {
  const accept = request.headers.get("accept") || "";
  if (accept.includes("image/")) return true;
  const ext = filePath.split(".").pop()?.toLowerCase() || "";
  return ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"].includes(ext);
}

function isPrivateSystemShareFilePath(filePath: string) {
  return /(^|\/)(?:assets|Memos)\/system-share(?:\/|$)/u.test(filePath);
}

function getContentType(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase();

  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "svg":
      return "image/svg+xml";
    case "md":
      return "text/markdown";
    case "txt":
      return "text/plain";
    case "json":
      return "application/json";
    default:
      return "application/octet-stream";
  }
}

function createMissingFileError(message = "文件不存在") {
  const error = new Error(message) as Error & { code?: string };
  error.code = "ENOENT";
  return error;
}

async function readLocalFile(filePath: string): Promise<Buffer> {
  if (!isLocalContentEnabled()) {
    throw new Error("本地内容源未启用，请设置 LOCAL_CONTENT_BASE_PATH");
  }

  const fullPath = getLocalPath(filePath);

  if (!existsSync(fullPath)) {
    throw createMissingFileError();
  }

  return readFile(fullPath);
}

async function uploadLocalFile(filePath: string, buffer: Buffer): Promise<void> {
  if (!isLocalContentEnabled()) {
    throw new Error("本地内容源未启用，请设置 LOCAL_CONTENT_BASE_PATH");
  }

  await writeLocalFileAtomic(getLocalPath(filePath), buffer);
}

async function writeLocalFileAtomic(fullPath: string, buffer: Uint8Array): Promise<void> {
  const dirPath = dirname(fullPath);

  if (!existsSync(dirPath)) {
    await mkdir(dirPath, { recursive: true });
  }

  const temporary = `${fullPath}.tmp-${process.pid}-${Date.now()}-${Math.random()
    .toString(16)
    .slice(2)}`;
  try {
    await writeFile(temporary, buffer, { flag: "wx" });
    await rename(temporary, fullPath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Undo a failed upload without clobbering a concurrent write: restore only
 * while the path still holds this request's bytes, and restore atomically.
 */
async function rollbackLocalFile(fullPath: string, previous: Buffer | null, written: Buffer) {
  const current = await readFile(fullPath).catch(() => null);
  if (!current?.equals(written)) return;
  if (previous) {
    await writeLocalFileAtomic(fullPath, previous).catch(() => undefined);
    return;
  }
  await rm(fullPath, { force: true }).catch(() => undefined);
}

function validateFileRequest(source: string, filePath: string) {
  if (source !== "local") {
    return { error: "仅支持 local 内容源", status: 400 } as const;
  }

  if (filePath.includes("..") || filePath.includes("~")) {
    return { error: "不安全的文件路径", status: 400 } as const;
  }

  return null;
}

function isMissingFileError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }

  const maybeCode = (error as Error & { code?: string }).code;
  return error.message.includes("文件不存在") || maybeCode === "ENOENT";
}

function notFoundResponse(request: Request, filePath: string) {
  if (isImageRequest(filePath, request)) {
    return new Response(request.method === "HEAD" ? null : new Uint8Array(), {
      status: 404,
      headers: withCors(
        {
          "Content-Type": getContentType(filePath),
          "Cache-Control": "no-store",
        },
        request
      ),
    });
  }

  return json(request, { error: "文件不存在" }, { status: 404 });
}

export async function handleFilesApiRequest(
  request: Request,
  params: { source: string; path: string[] }
) {
  if (request.method === "OPTIONS") {
    return createPublicCorsPreflightResponse(request, FILES_API_ALLOWED_METHODS);
  }

  const { source, path: pathSegments } = params;
  const filePath = pathSegments?.join("/") || "";
  const validation = validateFileRequest(source, filePath);

  if (validation) {
    return json(request, { error: validation.error }, { status: validation.status });
  }

  try {
    if (request.method === "GET" || request.method === "HEAD") {
      if (isPrivateSystemShareFilePath(filePath)) {
        const auth = await extractAuthFromRequest(request);
        if (!auth.isAdmin) {
          return json(request, { error: "需要管理员身份读取系统分享附件" }, { status: 403 });
        }
      }
      const content = await readLocalFile(filePath);
      const body = request.method === "HEAD" ? null : content;
      return new Response(body, {
        status: 200,
        headers: withCors(
          {
            "Content-Type": getContentType(filePath),
            "Cache-Control": "no-store",
          },
          request
        ),
      });
    }

    if (request.method === "POST" || request.method === "PUT") {
      const auth = await extractAuthFromRequest(request);
      const allowed = auth.isAdmin || !isCrossOriginWriteRequest(request);
      if (!allowed) {
        return json(request, { error: "跨域写入需要管理员身份" }, { status: 403 });
      }

      const body = await request.arrayBuffer();
      const buffer = Buffer.from(body);
      const localPath = getLocalPath(filePath);
      const existed = existsSync(localPath);
      const previous = existed ? await readFile(localPath) : null;
      const mime = inferPublicMediaMimeType(filePath);
      let record: ContentFileRecord;
      try {
        await uploadLocalFile(filePath, buffer);
        record = await ensureContentFile({
          bytes: buffer,
          mime,
          retentionClass: "content",
        });
        recordMediaIdentity(filePath, buffer, mime);
      } catch (error) {
        await rollbackLocalFile(localPath, previous, buffer);
        throw error;
      }
      return json(
        request,
        { ok: true, success: true, source: "local", path: filePath, sha256: record.sha256 },
        { status: 200 }
      );
    }

    return json(request, { error: "不支持的请求方法" }, { status: 405 });
  } catch (error) {
    if (isMissingFileError(error)) {
      return notFoundResponse(request, filePath);
    }

    const message = error instanceof Error ? error.message : "未知错误";
    return json(request, { error: message }, { status: 500 });
  }
}
