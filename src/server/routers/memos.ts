import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, gt, isNull, like, sql } from "drizzle-orm";
import matter from "gray-matter";
import { z } from "zod";
import { buildEmbeddingInput, hashEmbeddingInput } from "@/lib/ai/embeddings";
import { EmbeddingsRepository } from "@/lib/ai/embeddings-repo";
import { clearSearchCache } from "@/lib/ai/search-cache";
import {
  buildMemoExcerpt,
  buildStoredMemoExcerpt,
  MEMO_EXCERPT_MAX_LENGTH,
  toMemoTitleText,
} from "@/lib/markdown-utils";
import { recognizeMemoClipping } from "@/lib/memo-clipping";
import { buildMemoAssetPath, buildMemoRelativePath, getMemoRootPath } from "@/lib/memo-paths";
import {
  hasApiFilesReference,
  normalizePersistedLink,
  rewriteApiFilesUrlsToRelative,
} from "@/lib/persisted-paths";
import {
  buildLegacyPublicMediaUrl,
  inferPublicMediaMimeType,
  rewritePublicContentMediaUrls,
} from "@/lib/public-media";
import { mergeAuthoredTags } from "@/lib/tag-parser";
import { resolvePublicMemoTitle } from "@/public-site/snapshot";
import {
  clippingProjectionForRow,
  isClippingRowPublic,
  withClippingVisibilityLock,
} from "@/server/clipping/projection";
import { notifyClippingChange } from "@/server/clipping/runtime";
import {
  attachClippingReference,
  projectClippingMemo,
  readAuthoredMemo,
  storedAuthoredBody,
} from "@/server/clipping/store";
import {
  buildPublicMediaCollection,
  pickLegacyPublicImage,
  publicMediaPinMap,
  rewritePublicMemoAttachments,
} from "@/server/public-media";
import {
  deleteAuthoredContent,
  saveAuthoredContent,
} from "@/server/services/content-authority-writer";
import { syncContentFileRefsForContent } from "@/server/services/content-file-index";
import { type ContentFileRecord, ensureContentFile } from "@/server/services/content-files";
import {
  adminRevisionContext,
  recordContentRevision,
  runContentWriteTransaction,
} from "@/server/services/content-revision-service";
import { getResolvedLlmConfig } from "@/server/services/llm-settings";
import { isLocalContentEnabled, LOCAL_PATHS } from "../../config/paths";
import { isDatabaseContentAuthority } from "../../lib/content-authority";
import { claimSlug } from "../../lib/content-slug";
import { getContentSourceManager } from "../../lib/content-sources";
import { ensureContentSourcesRegistered } from "../../lib/content-sources/register";
import { generateMemoFilename, generateSlugFromPath } from "../../lib/content-sources/utils";
import { db } from "../../lib/db";
import { contentFileRefs, postEmbeddings, posts, systemShareSubmissions } from "../../lib/schema";
import { buildContentSearchCondition } from "../../lib/search/content-search";
import { isSearchQueryWithinBudget } from "../../lib/search/query";
import { toMsTimestamp } from "../../lib/utils";
import { adminProcedure, publicProcedure, router } from "../trpc";

// ============================================================================
// 辅助函数
// ============================================================================

/**
 * 从 posts.metadata 中解析附件数组
 */
function parseAttachments(metadata: string | null | undefined): any[] {
  try {
    if (!metadata) return [];
    const meta = JSON.parse(metadata);
    return Array.isArray(meta.attachments) ? meta.attachments : [];
  } catch {
    return [];
  }
}

/**
 * 规范化附件路径（持久化语义）：
 * - persisted metadata 必须是相对路径（no /api/files/）
 * - 这里作为 API 输出的 best-effort 兜底，也用于兼容历史数据形态
 */
function normalizeAttachmentsToPersistedSemantics(
  attachments: Array<{ path: string; [k: string]: any }>,
  markdownFilePath: string
) {
  return attachments.map((att) => {
    if (!att?.path || typeof att.path !== "string") return att;
    try {
      const normalized = normalizePersistedLink(att.path, markdownFilePath);
      return normalized === att.path ? att : { ...att, path: normalized };
    } catch {
      // Keep original when normalization fails to avoid breaking legacy data unexpectedly.
      return att;
    }
  });
}

export type MemoRow = typeof posts.$inferSelect;

async function restoreMemoIndexRow(row: MemoRow): Promise<void> {
  await db.transaction(async (tx) => {
    // Deleting the post cascades its vectors away, so carry them across the rewrite.
    const vectors = await tx.select().from(postEmbeddings).where(eq(postEmbeddings.postId, row.id));
    // revision-exempt: index restore replays the row a failed write just replaced
    await tx.delete(posts).where(eq(posts.id, row.id));
    // revision-exempt: the restored row is the pre-change state, not a new edit
    await tx.insert(posts).values(row);
    if (vectors.length) await tx.insert(postEmbeddings).values(vectors);
  });
  clearSearchCache();
}

const timeDisplaySources = ["publishDate", "updateDate", "lastModified", "unknown"] as const;
type TimeDisplaySource = (typeof timeDisplaySources)[number];

function toIsoString(value?: number | bigint | null): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }

  try {
    const normalized = typeof value === "bigint" ? Number(value) : value;
    if (!Number.isFinite(normalized)) {
      return undefined;
    }

    const timestamp = toMsTimestamp(normalized as number);
    if (!Number.isFinite(timestamp)) {
      return undefined;
    }

    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  } catch {
    return undefined;
  }
}

function resolveMemoTimestamps(memo: MemoRow): {
  publishedAt?: string;
  displayTime: string;
  updatedAt: string;
  source: TimeDisplaySource;
} {
  const publishIso = toIsoString(memo.publishDate);
  const updateIso = toIsoString(memo.updateDate ?? undefined);
  const lastModifiedIso = toIsoString(memo.lastModified ?? undefined);

  if (publishIso) {
    return {
      publishedAt: publishIso,
      displayTime: publishIso,
      updatedAt: updateIso ?? publishIso,
      source: "publishDate",
    };
  }

  if (updateIso) {
    return {
      publishedAt: undefined,
      displayTime: updateIso,
      updatedAt: updateIso,
      source: "updateDate",
    };
  }

  if (lastModifiedIso) {
    return {
      publishedAt: undefined,
      displayTime: lastModifiedIso,
      updatedAt: lastModifiedIso,
      source: "lastModified",
    };
  }

  const fallback = new Date().toISOString();
  return {
    publishedAt: undefined,
    displayTime: fallback,
    updatedAt: fallback,
    source: "unknown",
  };
}

function normalizeFaultInjectionMarkers(content: string) {
  return content.replace(/\\(?=[[\]])/g, "");
}

type SystemShareCommit = {
  submissionId: string;
  leaseToken: string;
};

type AuthoredMemo = Awaited<ReturnType<typeof readAuthoredMemo>>;

function isFileExistsError(error: unknown) {
  return error && typeof error === "object" && "code" in error && error.code === "EEXIST";
}

function isMissingFileError(error: unknown) {
  return error && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

function isExistingFileError(error: unknown) {
  return error && typeof error === "object" && "code" in error && error.code === "EEXIST";
}

function isYamlParseError(error: unknown) {
  return error instanceof Error && error.name === "YAMLException";
}

function invalidSystemShareFrontmatterError() {
  const error = new Error("Invalid system-share Memo frontmatter");
  error.name = "YAMLException";
  return error;
}

function ensureSafeSystemShareDirectorySync(directory: string) {
  const basePath = getLocalBasePathOrThrow();
  const rootPath = resolve(basePath);
  const targetPath = resolve(directory);
  const targetRelativePath = relative(rootPath, targetPath);
  if (targetRelativePath.startsWith("..") || isAbsolute(targetRelativePath)) {
    throw new Error("Invalid system-share path");
  }

  const canonicalRoot = realpathSync(basePath);
  let currentPath = canonicalRoot;
  for (const segment of targetRelativePath.split(/[\\/]+/u).filter(Boolean)) {
    currentPath = join(currentPath, segment);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(currentPath);
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
      try {
        mkdirSync(currentPath);
      } catch (mkdirError) {
        if (!isExistingFileError(mkdirError)) throw mkdirError;
      }
      stat = lstatSync(currentPath);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error("Invalid system-share directory");
    }
  }
}

function assertSafeSystemShareFileSync(fullPath: string) {
  const basePath = getLocalBasePathOrThrow();
  const rootPath = realpathSync(basePath);
  const expectedPath = resolve(fullPath);
  const actualPath = realpathSync(fullPath);
  const relativePath = relative(rootPath, actualPath);
  if (
    actualPath !== expectedPath ||
    relativePath.startsWith("..") ||
    isAbsolute(relativePath) ||
    !lstatSync(actualPath).isFile()
  ) {
    throw new Error("Invalid system-share file path");
  }
}

function openSafeSystemShareDirectorySync(basePath: string, directory: string) {
  if (process.platform !== "linux") return null;
  const rootPath = resolve(basePath);
  const targetPath = resolve(directory);
  const targetRelativePath = relative(rootPath, targetPath);
  if (targetRelativePath.startsWith("..") || isAbsolute(targetRelativePath)) {
    throw new Error("Invalid system-share path");
  }

  const flags = fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW;
  let fileDescriptor = openSync(realpathSync(basePath), flags);
  try {
    for (const segment of targetRelativePath.split(/[\\/]+/u).filter(Boolean)) {
      const next = openSync(`/proc/self/fd/${fileDescriptor}/${segment}`, flags);
      closeSync(fileDescriptor);
      fileDescriptor = next;
    }
    return fileDescriptor;
  } catch (error) {
    closeSync(fileDescriptor);
    throw error;
  }
}

function readSystemShareMemoSync(fullPath: string): AuthoredMemo {
  const root = realpathSync(getLocalBasePathOrThrow());
  const actualPath = realpathSync(fullPath);
  const relativePath = relative(root, actualPath);
  if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
    throw new Error("Invalid memo content symlink");
  }
  const raw = readFileSync(actualPath, "utf8");
  const parsed = matter(raw);
  if (raw.startsWith("---") && Object.keys(parsed.data).length === 0 && parsed.content === raw) {
    throw invalidSystemShareFrontmatterError();
  }
  return {
    path: actualPath,
    raw,
    body: parsed.content,
    frontmatter: parsed.data as Record<string, unknown>,
  };
}

function rawSystemShareMarkerMatches(fullPath: string, submissionId: string) {
  const raw = readFileSync(fullPath, "utf8");
  const lines = raw.split(/\r?\n/u);
  if (lines[0]?.trim() !== "---") return false;
  const frontmatterEnd = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (frontmatterEnd < 0) return false;
  const markerLines = lines
    .slice(1, frontmatterEnd)
    .filter((line) => /^systemShare:\s*(.+)$/u.test(line))
    .map((line) => line.replace(/^systemShare:\s*/u, "").trim());
  if (markerLines.length !== 1) return false;
  return markerLines[0] === JSON.stringify({ source: "system-share", submissionId });
}

function belongsToSystemShare(memo: AuthoredMemo, submissionId: string) {
  const marker = memo.frontmatter.systemShare;
  return (
    marker &&
    typeof marker === "object" &&
    "source" in marker &&
    marker.source === "system-share" &&
    "submissionId" in marker &&
    marker.submissionId === submissionId
  );
}

/** The submission id a stored `metadata.systemShare` marker names, if any. */
function systemShareSubmissionId(metadata: string | null | undefined): string | null {
  if (!metadata) return null;
  try {
    const parsed: unknown = JSON.parse(metadata);
    if (!parsed || typeof parsed !== "object" || !("systemShare" in parsed)) return null;
    const marker = parsed.systemShare;
    if (!marker || typeof marker !== "object" || !("submissionId" in marker)) return null;
    return typeof marker.submissionId === "string" ? marker.submissionId : null;
  } catch {
    return null;
  }
}

function writeSystemShareMemoAtomicallySync(
  fullPath: string,
  markdownContent: string,
  leaseToken: string
) {
  ensureSafeSystemShareDirectorySync(dirname(fullPath));
  const temporaryPath = `${fullPath}.${leaseToken}.${randomUUID()}.tmp`;
  const directory = dirname(fullPath);
  const directoryFd = openSafeSystemShareDirectorySync(getLocalBasePathOrThrow(), directory);
  const temporaryWritePath = directoryFd
    ? `/proc/self/fd/${directoryFd}/${basename(temporaryPath)}`
    : temporaryPath;
  const publishedPath = directoryFd
    ? `/proc/self/fd/${directoryFd}/${basename(fullPath)}`
    : fullPath;
  let linked = false;
  try {
    writeFileSync(temporaryWritePath, markdownContent, { encoding: "utf-8", flag: "wx" });
    assertSafeSystemShareFileSync(temporaryPath);
    if (
      process.env.NODE_ENV === "test" &&
      process.env.SYSTEM_SHARE_TEST_FAIL_AFTER_MEMO_TEMP_WRITE === "1"
    ) {
      throw new Error("system-share memo temporary write failure (test injection)");
    }
    linkSync(temporaryWritePath, publishedPath);
    linked = true;
    assertSafeSystemShareFileSync(fullPath);
  } catch (error) {
    if (linked) {
      try {
        unlinkSync(fullPath);
      } catch {
        // The path may have been replaced by another owner after publication.
      }
    }
    throw error;
  } finally {
    try {
      unlinkSync(temporaryPath);
    } catch {
      // The temporary path may not have been created or may already be gone.
    }
    if (directoryFd !== null) closeSync(directoryFd);
  }
}

function withSystemShareFileCommit<T>(
  commit: SystemShareCommit,
  fullPath: string,
  operation: () => T
) {
  // Bun's SQLite transactions are synchronous. Keep every filesystem mutation
  // in this short callback so another process cannot take over the lease while
  // this owner repairs or publishes the deterministic path.
  return db.transaction((tx) => {
    const lease = tx
      .update(systemShareSubmissions)
      .set({ updatedAt: Date.now() })
      .where(
        and(
          eq(systemShareSubmissions.submissionId, commit.submissionId),
          eq(systemShareSubmissions.state, "committing"),
          eq(systemShareSubmissions.leaseToken, commit.leaseToken),
          gt(systemShareSubmissions.leaseExpiresAt, Date.now())
        )
      )
      .returning({ submissionId: systemShareSubmissions.submissionId })
      .get();
    if (!lease) {
      throw new TRPCError({ code: "CONFLICT", message: "该分享正在处理中，请稍后重试。" });
    }

    ensureSafeSystemShareDirectorySync(dirname(fullPath));
    const directory = dirname(fullPath);
    const filePrefix = `${basename(fullPath)}.`;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.startsWith(filePrefix) && entry.name.endsWith(".tmp")) {
        try {
          unlinkSync(join(directory, entry.name));
        } catch {
          // A stale temporary file is best effort; the current commit remains fenced.
        }
      }
    }
    return operation();
  });
}

/**
 * Database-authority counterpart of the file commit fence: publication is a row
 * upsert, so the lease is revalidated in SQLite alone and no content file is
 * created or removed.
 */
function assertSystemShareLeaseOwned(commit: SystemShareCommit) {
  const owned = db.transaction((tx) => {
    const lease = tx
      .select({ leaseToken: systemShareSubmissions.leaseToken })
      .from(systemShareSubmissions)
      .where(
        and(
          eq(systemShareSubmissions.submissionId, commit.submissionId),
          eq(systemShareSubmissions.state, "committing"),
          eq(systemShareSubmissions.leaseToken, commit.leaseToken),
          gt(systemShareSubmissions.leaseExpiresAt, Date.now())
        )
      )
      .get();
    if (!lease) return false;
    tx.update(systemShareSubmissions)
      .set({ updatedAt: Date.now() })
      .where(
        and(
          eq(systemShareSubmissions.submissionId, commit.submissionId),
          eq(systemShareSubmissions.state, "committing"),
          eq(systemShareSubmissions.leaseToken, commit.leaseToken)
        )
      )
      .run();
    return true;
  });
  if (!owned) {
    throw new TRPCError({ code: "CONFLICT", message: "该分享正在处理中，请稍后重试。" });
  }
}

/**
 * 触发增量数据同步并等待完成
 *
 * 数据库权威下没有可扫描的本地内容源，写入者直接落库，因此这里不触发扫描。
 */
export async function triggerIncrementalSync(
  options: { throwOnError?: boolean } = {}
): Promise<void> {
  if (isDatabaseContentAuthority()) {
    if (process.env.DEBUG_MEMOS === "1") {
      console.debug("⏭️ [memo-sync] 内容库已是权威，跳过本地增量同步");
    }
    return;
  }
  try {
    if (process.env.DEBUG_MEMOS === "1") {
      console.debug("🔄 [memo-sync] 开始触发增量数据同步...");
    }

    const manager = getContentSourceManager({
      maxConcurrentSyncs: 2,
      syncTimeout: 30000, // 30秒超时
      enableTransactions: true,
      conflictResolution: "priority",
    });

    // 确保内容源已注册
    await ensureContentSourcesRegistered(manager);

    // 执行增量同步
    const result = await manager.syncAll();

    if (result.success) {
      if (process.env.DEBUG_MEMOS === "1") {
        console.debug(`✅ [memo-sync] 增量同步完成，处理了 ${result.stats.totalProcessed} 个项目`);
      }
    } else {
      const errorMessages = result.errors.map((e) => e.message).join(", ");
      throw new Error(`增量同步失败: ${errorMessages}`);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error("❌ [memo-sync] 增量同步失败:", errorMessage);
    if (options.throwOnError) throw error;
    // 同步失败不应该影响memo操作的成功响应，但需要记录错误
    // 注意：这里我们选择不抛出错误，因为memo操作已经成功完成
  }
}

function getLocalMemoRootPath(): string {
  return getMemoRootPath(LOCAL_PATHS.memos[0]);
}

function getLocalBasePathOrThrow(): string {
  const base = process.env.LOCAL_CONTENT_BASE_PATH?.trim() || LOCAL_PATHS.basePath;
  if (!base || base.length === 0) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "本地内容源未启用：请设置 LOCAL_CONTENT_BASE_PATH",
    });
  }
  return base;
}

function buildMemoMarkdownDocument(content: string, frontmatter: Record<string, unknown>): string {
  const frontmatterYaml = Object.entries(frontmatter)
    .filter(([, v]) => v !== undefined)
    .map(([key, value]) => {
      if (Array.isArray(value)) {
        return `${key}:\n${value.map((v) => `  - ${JSON.stringify(v)}`).join("\n")}`;
      }
      return `${key}: ${JSON.stringify(value)}`;
    })
    .join("\n");

  return `---\n${frontmatterYaml}\n---\n\n${content}`;
}

export function normalizeEscapedMilkdownMarkdown(content: string): string {
  return content
    .split("\n")
    .map((line) => line.replace(/^(\s*)\\(?=(?:#{1,6}|[-*+]|\d+\.|>)\s+)/, "$1"))
    .join("\n");
}

function normalizePersistedMemoInput(opts: {
  content: string;
  attachments: Array<{ path: string; [k: string]: any }>;
  markdownFilePath: string;
}): { content: string; attachments: Array<{ path: string; [k: string]: any }> } {
  const normalizedContent = normalizeEscapedMilkdownMarkdown(opts.content);
  const rewritten = rewriteApiFilesUrlsToRelative(normalizedContent, opts.markdownFilePath).content;
  const normalizedAttachments = normalizeAttachmentsToPersistedSemantics(
    opts.attachments,
    opts.markdownFilePath
  );

  // Optional strict mode: reject any persisted content still containing /api/files/
  const strict = process.env.PERSISTED_PATHS_STRICT === "1" || process.env.NODE_ENV === "test";
  if (strict) {
    if (hasApiFilesReference(rewritten)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "持久化内容不允许包含 /api/files/ 链接，请先转换为相对路径。",
      });
    }
    if (normalizedAttachments.some((att) => hasApiFilesReference(att.path))) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "attachments.path 不允许包含 /api/files/ 链接，请先转换为相对路径。",
      });
    }
  }

  return { content: rewritten, attachments: normalizedAttachments };
}

// ============================================================================
// 安全构造响应（可测试）
// ============================================================================

export interface BuildSafeMemoResponseOptions {
  inputAttachments: any[];
  inputTags: string[];
  fallbackContent: string;
  fallbackTitle?: string;
  faultDegrade?: boolean;
  now?: Date;
}

export function buildSafeMemoResponse(
  memo: MemoRow,
  {
    inputAttachments,
    inputTags,
    fallbackContent,
    fallbackTitle,
    faultDegrade = false,
    now,
  }: BuildSafeMemoResponseOptions
) {
  const fallbackIso = (now ?? new Date()).toISOString();
  const markdownFilePath = memo.filePath || memo.id;

  let safeAttachments: any[] = inputAttachments;
  try {
    const metaForParse = faultDegrade ? "{" : memo.metadata;
    const parsed = parseAttachments(metaForParse);
    if (faultDegrade) {
      throw new Error("forced attachment parsing failure for test");
    }
    const normalized = normalizeAttachmentsToPersistedSemantics(parsed as any, markdownFilePath);
    safeAttachments = Array.isArray(normalized) ? normalized : inputAttachments;
  } catch (error) {
    console.error("[memos.create] 解析附件失败，使用入参降级:", error);
    safeAttachments = inputAttachments;
  }
  if (!Array.isArray(safeAttachments)) {
    safeAttachments = inputAttachments;
  }
  if (safeAttachments.length === 0 && inputAttachments.length > 0) {
    safeAttachments = inputAttachments;
  }

  let memoTags = Array.isArray(inputTags) ? inputTags : [];
  try {
    const parsedTags = memo.tags ? JSON.parse(memo.tags) : inputTags;
    memoTags = Array.isArray(parsedTags) ? parsedTags : Array.isArray(inputTags) ? inputTags : [];
  } catch (error) {
    console.error("[memos.create] 解析 tags 失败，使用入参降级:", error);
    memoTags = Array.isArray(inputTags) ? inputTags : [];
  }

  let publishedAt = fallbackIso;
  let displayTime = fallbackIso;
  let updatedAt = fallbackIso;
  let source: TimeDisplaySource = "unknown";
  try {
    const resolved = faultDegrade
      ? (() => {
          throw new Error("forced time parsing failure for test");
        })()
      : resolveMemoTimestamps(memo);
    publishedAt = resolved.publishedAt ?? fallbackIso;
    displayTime = resolved.displayTime ?? fallbackIso;
    updatedAt = resolved.updatedAt ?? fallbackIso;
    source = resolved.source ?? "unknown";
  } catch (error) {
    console.error("[memos.create] 解析时间戳失败，使用当前时间降级:", error);
  }

  const clipping = recognizeMemoClipping(fallbackContent, {
    title: fallbackTitle,
    tags: inputTags,
  });
  const safeTitle = clipping.enabled
    ? memo.title || clipping.authorTitle || clipping.linkLabel || null
    : memo.title || fallbackTitle || extractTitleFromContent(fallbackContent);
  const safeContent = (memo as any).body ?? fallbackContent;

  return {
    id: memo.id,
    slug: memo.slug,
    title: safeTitle,
    content: safeContent,
    isPublic: memo.public,
    tags: memoTags,
    attachments: safeAttachments,
    createdAt: displayTime,
    publishedAt,
    updatedAt,
    timeDisplaySource: source,
  };
}

// ============================================================================
// 输入验证 Schema
// ============================================================================

const listMemosSchema = z.object({
  limit: z.number().min(1).max(50).default(10),
  cursor: z.string().optional(), // cursor format: "publishDate_id"
  direction: z.enum(["older", "newer"]).default("older"),
  search: z.string().refine(isSearchQueryWithinBudget).optional(),
  tag: z.string().optional(),
  publicOnly: z.boolean().default(true),
  // Only a trusted administrator context may widen the default set; a public
  // caller's input cannot expose archived content.
  includeArchived: z.boolean().default(false),
});

const getMemoSchema = z.object({
  slug: z.string(),
});

const createMemoSchema = z
  .object({
    content: z.string(),
    title: z.string().optional(),
    isPublic: z.boolean().default(true),
    tags: z.array(z.string()).default([]),
    attachments: z
      .array(
        z.object({
          filename: z.string(),
          path: z.string(),
          contentType: z.string().optional(),
          size: z.number().optional(),
          isImage: z.boolean(),
        })
      )
      .default([]),
    systemShare: z
      .object({
        source: z.literal("system-share"),
        targetUrl: z.string().url().optional(),
        submissionId: z.string().uuid(),
        leaseToken: z.string().uuid(),
      })
      .optional(),
  })
  .superRefine((value, context) => {
    if (!value.systemShare && value.content.trim().length === 0) {
      context.addIssue({ code: "custom", path: ["content"], message: "内容不能为空" });
    }
  });

const updateMemoSchema = z.object({
  id: z.string(),
  content: z.string(),
  title: z.string().optional(),
  isPublic: z.boolean().default(true),
  tags: z.array(z.string()).default([]),
  attachments: z
    .array(
      z.object({
        filename: z.string(),
        path: z.string(),
        contentType: z.string().optional(),
        size: z.number().optional(),
        isImage: z.boolean(),
      })
    )
    .default([]),
});

const deleteMemoSchema = z.object({
  id: z.string(),
});

const uploadAttachmentSchema = z.object({
  filename: z.string(),
  content: z.string(), // Base64 编码的文件内容
  contentType: z.string().optional(),
});

// ============================================================================
// Memo 路由器
// ============================================================================

export const memosRouter = router({
  // 获取 memo 列表（无限滚动）
  list: publicProcedure.input(listMemosSchema).query(async ({ input, ctx }) => {
    const { cursor, direction, limit, search, tag } = input;

    try {
      // 构建查询条件
      const conditions = [eq(posts.type, "memo")];

      // This public procedure is also used by authenticated admin contexts.
      // Only the trusted request context may widen visibility; input flags cannot do so.
      if (!ctx.isAdmin) {
        conditions.push(eq(posts.draft, false), eq(posts.public, true), isNull(posts.archivedAt));
      } else if (!input.includeArchived) {
        conditions.push(isNull(posts.archivedAt));
      }

      // 搜索条件
      if (search) {
        const searchCondition = buildContentSearchCondition(search);
        if (searchCondition) conditions.push(searchCondition);
      }

      // 标签过滤
      if (tag) {
        conditions.push(like(posts.tags, `%${tag}%`));
      }

      // Cursor 分页条件 - 使用 (publishDate, id) 组合游标，避免同一时间戳的记录被跳过
      if (cursor) {
        try {
          // 解码 URL 编码的 cursor
          const decodedCursor = decodeURIComponent(cursor);
          const separatorIndex = decodedCursor.indexOf("_");
          const cursorDate = decodedCursor.slice(0, separatorIndex);
          const cursorId = decodedCursor.slice(separatorIndex + 1);

          if (separatorIndex > 0 && cursorDate && cursorId) {
            // 将日期字符串转换为时间戳进行比较
            const cursorTimestamp = new Date(cursorDate).getTime();
            if (!Number.isNaN(cursorTimestamp)) {
              conditions.push(
                direction === "older"
                  ? sql`(${posts.publishDate} < ${cursorTimestamp} OR (${posts.publishDate} = ${cursorTimestamp} AND ${posts.id} < ${cursorId}))`
                  : sql`(${posts.publishDate} > ${cursorTimestamp} OR (${posts.publishDate} = ${cursorTimestamp} AND ${posts.id} > ${cursorId}))`
              );
            }
          }
        } catch (error) {
          console.error("解析 cursor 失败:", error);
          // 如果 cursor 解析失败，忽略分页条件，从头开始
        }
      }

      const result = await withClippingVisibilityLock(async () => {
        // 查询数据 - 多取一条用于判断是否有下一页
        const memoList = await db
          .select()
          .from(posts)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          // 重要：严格按发布/创建时间倒序排序，而非更新时间
          .orderBy(
            direction === "older" ? desc(posts.publishDate) : asc(posts.publishDate),
            direction === "older" ? desc(posts.id) : asc(posts.id)
          )
          .limit(limit + 1); // 多取一条用于判断 hasMore

        // 判断是否有更多数据
        const hasMore = memoList.length > limit;
        const selectedMemos = hasMore ? memoList.slice(0, limit) : memoList;
        const actualMemos = direction === "newer" ? selectedMemos.reverse() : selectedMemos;

        // 计算向量化状态（与 /posts 相同口径：当前模型名 + 输入拼接哈希一致且存在向量）
        const resolved = await getResolvedLlmConfig();
        const modelName = resolved.embedding.model || "BAAI/bge-m3";
        const memosWithVectorStatus = await Promise.all(
          actualMemos.map(async (m) => {
            try {
              const embeddingInput = buildEmbeddingInput({
                title: m.title || "",
                excerpt: m.excerpt || "",
                body: m.body || "",
              });
              const embeddingHash = hashEmbeddingInput(embeddingInput);
              const status = await EmbeddingsRepository.getVectorizationStatus(
                m.id,
                modelName,
                embeddingHash
              );
              return {
                ...m,
                isVectorized: status === "indexed",
              } as typeof m & { isVectorized: boolean };
            } catch {
              return { ...m, isVectorized: false } as typeof m & { isVectorized: boolean };
            }
          })
        );

        // 转换为 API 响应格式
        const memoResults = await Promise.all(
          memosWithVectorStatus.map(async (memo) => {
            if (!ctx.isAdmin && !(await isClippingRowPublic(memo))) return null;
            const media = buildPublicMediaCollection("memo", memo as MemoRow);
            const attachments = rewritePublicMemoAttachments(memo as MemoRow, media);
            const { publishedAt, displayTime, updatedAt, source } = resolveMemoTimestamps(memo);
            const clipping = await clippingProjectionForRow(memo);
            const title = clipping ? clipping.title : await resolvePublicMemoTitle(memo as MemoRow);
            const publicMediaContext = {
              kind: "memo" as const,
              slug: memo.slug,
              filePath: memo.filePath || memo.id,
              pinnedShaByPath: publicMediaPinMap(media),
            };
            const excerpt = clipping
              ? buildMemoExcerpt(clipping.content, title, MEMO_EXCERPT_MAX_LENGTH)
              : memo.source === "local" && memo.dataSource !== "database" && memo.excerpt
                ? buildStoredMemoExcerpt(memo.excerpt, title, MEMO_EXCERPT_MAX_LENGTH)
                : buildMemoExcerpt(memo.body, title, MEMO_EXCERPT_MAX_LENGTH);

            return {
              id: memo.id,
              slug: memo.slug,
              title,
              excerpt: excerpt || null,
              content: rewritePublicContentMediaUrls(
                clipping?.content ?? memo.body,
                publicMediaContext
              ),
              ...(clipping ? { clipping: clipping.reading } : {}),
              isPublic: memo.public,
              tags: memo.tags ? JSON.parse(memo.tags) : [],
              attachments,
              image:
                pickLegacyPublicImage(media, "content") ??
                buildLegacyPublicMediaUrl({
                  mediaPath: memo.image,
                  dataSource: memo.dataSource,
                  filePath: memo.filePath,
                }),
              media,
              author: memo.author || undefined,
              filePath: memo.filePath,
              source: memo.source,
              dataSource: memo.dataSource || "local",
              createdAt: displayTime,
              publishedAt,
              updatedAt,
              timeDisplaySource: source,
              // 新增：向量化标记
              isVectorized: (memo as any).isVectorized === true,
            };
          })
        );

        const formattedMemos = memoResults.filter((memo) => memo !== null);

        // 为非管理员移除不在界面展示的敏感/内部字段，避免接口信息泄露
        // 对非管理员进行字段最小化（但保留 UI 必需字段：attachments、author、filePath、source）
        const sanitizedMemos = ctx.isAdmin
          ? formattedMemos
          : formattedMemos.map((m) => ({
              id: m.id,
              slug: m.slug,
              title: m.title,
              excerpt: m.excerpt,
              content: m.content,
              ...("clipping" in m ? { clipping: m.clipping } : {}),
              isPublic: m.isPublic,
              tags: m.tags,
              attachments: (m as any).attachments,
              image: (m as any).image,
              media: (m as any).media,
              author: (m as any).author,
              filePath: (m as any).filePath,
              source: (m as any).source,
              createdAt: m.createdAt,
              publishedAt: m.publishedAt,
              updatedAt: m.updatedAt,
              timeDisplaySource: m.timeDisplaySource,
            }));

        // Newer pages are queried in ascending order, then reversed for the display order.
        let nextCursor: string | undefined;
        let previousCursor: string | undefined;
        if (actualMemos.length > 0) {
          if (direction === "older") {
            const firstMemo = actualMemos[0];
            const firstDate = new Date(toMsTimestamp(firstMemo.publishDate)).toISOString();
            if (cursor) previousCursor = `${firstDate}_${firstMemo.id}`;

            if (hasMore) {
              const lastMemo = actualMemos[actualMemos.length - 1];
              const lastDate = new Date(toMsTimestamp(lastMemo.publishDate)).toISOString();
              nextCursor = `${lastDate}_${lastMemo.id}`;
            }
          } else {
            const firstMemo = actualMemos[0];
            const firstDate = new Date(toMsTimestamp(firstMemo.publishDate)).toISOString();
            if (hasMore) previousCursor = `${firstDate}_${firstMemo.id}`;
          }
        }

        return {
          memos: sanitizedMemos,
          nextCursor,
          previousCursor,
          hasPrevious: direction === "newer" ? hasMore : actualMemos.length > 0 && Boolean(cursor),
          hasMore,
        };
      });
      return result;
    } catch (error) {
      console.error("获取 memo 列表失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "获取 memo 列表失败",
      });
    }
  }),

  // 获取单个 memo
  bySlug: publicProcedure.input(getMemoSchema).query(async ({ input, ctx }) => {
    const { slug } = input;
    const isAdminPreview = ctx.isAdmin && ctx.req.headers.get("x-admin-preview") === "1";

    try {
      const result = await withClippingVisibilityLock(async () => {
        const memo = await db
          .select()
          .from(posts)
          .where(and(eq(posts.slug, slug), eq(posts.type, "memo")))
          .limit(1)
          .then((result) => result[0]);

        if (!memo) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Memo 不存在",
          });
        }

        // 权限检查：非管理员只能查看已公开且非草稿的 memo
        if (
          (!memo.public ||
            memo.draft ||
            memo.archivedAt !== null ||
            !(await isClippingRowPublic(memo))) &&
          !ctx.isAdmin
        ) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Memo 不存在",
          });
        }

        const media = buildPublicMediaCollection(
          "memo",
          memo,
          isAdminPreview ? "admin-preview" : "public"
        );
        const publicAttachments = rewritePublicMemoAttachments(memo, media);
        const publicMediaContext = {
          kind: "memo" as const,
          slug: memo.slug,
          filePath: memo.filePath || memo.id,
          assetScope: isAdminPreview ? ("admin-preview" as const) : ("public" as const),
          pinnedShaByPath: publicMediaPinMap(media),
        };

        const { publishedAt, displayTime, updatedAt, source } = resolveMemoTimestamps(memo);
        const clipping = await clippingProjectionForRow(memo);
        const canComment = memo.public && !memo.draft && (await isClippingRowPublic(memo));
        if (
          clipping &&
          (clipping.authored.frontmatter.public === false ||
            clipping.authored.frontmatter.draft === true) &&
          !ctx.isAdmin
        )
          throw new TRPCError({ code: "NOT_FOUND", message: "Memo 不存在" });
        const title = clipping ? clipping.title : await resolvePublicMemoTitle(memo);
        const excerpt = clipping
          ? buildMemoExcerpt(clipping.content, title, MEMO_EXCERPT_MAX_LENGTH)
          : memo.source === "local" && memo.dataSource !== "database" && memo.excerpt
            ? buildStoredMemoExcerpt(memo.excerpt, title, MEMO_EXCERPT_MAX_LENGTH)
            : buildMemoExcerpt(memo.body, title, MEMO_EXCERPT_MAX_LENGTH);

        const base = {
          id: memo.id,
          slug: memo.slug,
          title,
          excerpt: excerpt || null,
          content: rewritePublicContentMediaUrls(
            clipping?.content ?? memo.body,
            publicMediaContext
          ),
          ...(clipping
            ? {
                clipping: clipping.reading,
                canDiscuss:
                  ctx.isAdmin ||
                  Boolean(
                    clipping.manifest?.creatorId && clipping.manifest.creatorId === ctx.user?.id
                  ),
              }
            : {}),
          isPublic: memo.public,
          canComment,
          tags: memo.tags ? JSON.parse(memo.tags) : [],
          image:
            pickLegacyPublicImage(media, "content", publicMediaContext.assetScope) ??
            buildLegacyPublicMediaUrl({
              mediaPath: memo.image,
              dataSource: memo.dataSource,
              filePath: memo.filePath,
            }),
          media,
          createdAt: displayTime,
          publishedAt,
          updatedAt,
          timeDisplaySource: source,
        } as const;

        // 非管理员只返回界面会显示的字段
        if (!ctx.isAdmin) {
          return base;
        }

        // 管理员返回完整信息
        return {
          ...base,
          ...(clipping
            ? {
                authoredContent: clipping.authored.body.trim(),
                authoredTitle:
                  typeof clipping.authored.frontmatter.title === "string"
                    ? clipping.authored.frontmatter.title
                    : "",
              }
            : {}),
          attachments: publicAttachments,
          author: memo.author || undefined,
          filePath: memo.filePath,
          source: memo.source,
          dataSource: (memo as any).dataSource || "local",
          isVectorized: false,
        } as any;
      });
      return result;
    } catch (error) {
      if (error instanceof TRPCError) {
        throw error;
      }
      console.error("获取 memo 失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "获取 memo 失败",
      });
    }
  }),

  // 创建新 memo（仅管理员）
  create: adminProcedure.input(createMemoSchema).mutation(async ({ input, ctx }) => {
    const { content: rawContent, title, isPublic, tags, attachments, systemShare } = input;
    const inputAttachments = Array.isArray(attachments) ? attachments : [];
    const inputTags = Array.isArray(tags) ? tags : [];

    const faultInjectionEnabled = process.env.MEMOS_E2E_FAULTS === "1";
    const faultMarkerContent = normalizeFaultInjectionMarkers(rawContent);
    const forceCoreFail = faultInjectionEnabled && faultMarkerContent.includes("[[force-fail]]");
    const forceDegrade = faultInjectionEnabled && faultMarkerContent.includes("[[force-degrade]]");
    if (forceCoreFail) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "创建 memo 失败（测试注入）",
      });
    }

    const isTestEnv = process.env.NODE_ENV === "test" || process.env.ADMIN_EMAIL?.includes("test");

    const buildFallbackResponse = (idHint?: string | null) => {
      const nowIso = new Date().toISOString();
      const safeId = idHint || `memo-${Date.now()}`;
      return {
        id: safeId,
        slug: claimSlug(db, {
          type: "memo",
          base: generateSlugFromPath(safeId, undefined, "memo"),
          contentId: safeId,
        }),
        title: title || extractTitleFromContent(rawContent),
        content: rawContent,
        isPublic,
        tags: inputTags,
        attachments: inputAttachments,
        createdAt: nowIso,
        publishedAt: nowIso,
        updatedAt: nowIso,
        timeDisplaySource: "unknown" as TimeDisplaySource,
      };
    };

    let normalizedContent = rawContent;
    let normalizedAttachments: Array<{ path: string; [k: string]: any }> = inputAttachments;

    const respondWithMemo = async (row: MemoRow) => {
      try {
        const response = buildSafeMemoResponse(row, {
          inputAttachments,
          inputTags,
          fallbackContent: normalizedContent,
          fallbackTitle: title,
          faultDegrade: forceDegrade,
        });
        const clipping = await clippingProjectionForRow(row);
        return clipping
          ? {
              ...response,
              title: clipping.title,
              content: clipping.content,
              clipping: clipping.reading,
              authoredContent: clipping.authored.body.trim(),
              authoredTitle:
                typeof clipping.authored.frontmatter.title === "string"
                  ? clipping.authored.frontmatter.title
                  : "",
            }
          : response;
      } catch (error) {
        console.error("[memos.create] 构造响应失败，使用降级结构:", error);
        return buildFallbackResponse(row.id);
      }
    };

    // Database authority: the row is the canonical document, so the create
    // writes it directly. Replaying a file scan here would re-read the row this
    // call is about to insert and fail on every clipping memo.
    if (isDatabaseContentAuthority()) {
      const now = Date.now();
      const fileName = systemShare
        ? `system-share/${systemShare.submissionId}.md`
        : generateMemoFilename(rawContent, title, now);
      let memoId = buildMemoRelativePath(fileName, getLocalMemoRootPath()).replace(/\\+/g, "/");
      if (!systemShare) {
        // The file flow opened the memo with "wx" and failed on a same-day name
        // collision. An upsert would silently merge two memos, so suffix instead.
        const baseId = memoId;
        for (
          let suffix = 2;
          db.select({ id: posts.id }).from(posts).where(eq(posts.id, memoId)).get();
          suffix += 1
        ) {
          memoId = baseId.replace(/\.md$/u, `-${suffix}.md`);
        }
      } else if (db.select({ id: posts.id }).from(posts).where(eq(posts.id, memoId)).get()) {
        // The file flow refused to take over a deterministic path owned by
        // another submission. Keep that guard: an upsert here would overwrite a
        // committed Memo with a different share's payload.
        const owned = db
          .select({ metadata: posts.metadata })
          .from(posts)
          .where(eq(posts.id, memoId))
          .get();
        if (systemShareSubmissionId(owned?.metadata) !== systemShare.submissionId) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "该分享对应的 Memo 路径已被其他内容占用。",
          });
        }
      }
      const normalized = normalizePersistedMemoInput({
        content: rawContent,
        attachments: inputAttachments,
        markdownFilePath: memoId,
      });
      normalizedContent = normalized.content;
      normalizedAttachments = normalized.attachments;
      const frontmatter: Record<string, unknown> = {
        title: recognizeMemoClipping(normalizedContent, { title, tags: inputTags }).enabled
          ? (title ?? "")
          : (title ?? extractTitleFromContent(normalizedContent)),
        public: isPublic,
        tags: inputTags,
        attachments: normalizedAttachments,
        authorEmail: ctx.user?.email || "admin@example.com",
        publishDate: new Date(now).toISOString(),
        ...(systemShare ? { systemShare } : {}),
      };
      const saved = await withClippingVisibilityLock(async () => {
        await attachClippingReference(normalizedContent, frontmatter, ctx.user?.id ?? null, memoId);
        if (systemShare) assertSystemShareLeaseOwned(systemShare);
        return saveAuthoredContent({
          kind: "memo",
          id: memoId,
          slug: claimSlug(db, {
            type: "memo",
            base: generateSlugFromPath(memoId, undefined, "memo"),
            contentId: memoId,
          }),
          filePath: memoId,
          frontmatter,
          body: normalizedContent,
          title: typeof frontmatter.title === "string" ? frontmatter.title : undefined,
          publishDate: now,
          public: isPublic,
          tags: inputTags,
          author: ctx.user?.email || "admin@example.com",
          dataSource: "database",
          source: "database",
          revision: { changeKind: "create", actor: adminRevisionContext("memo.create") },
        });
      });
      notifyClippingChange(memoId);
      return respondWithMemo(saved.row);
    }

    const candidates: Array<"local"> = [];
    if (isLocalContentEnabled()) candidates.push("local");
    if (candidates.length === 0) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "未启用本地内容源：请配置 LOCAL_CONTENT_BASE_PATH",
      });
    }

    let createdId: string | null = null;
    let createdSource: "local" | null = null;
    let createdMemo: MemoRow | undefined;
    let lastError: unknown = null;
    let createdFullPath: string | null = null;
    let createdFreshFile = false;

    for (const source of candidates) {
      try {
        const markdownFilePathForNormalization = buildMemoRelativePath(
          "__new__.md",
          getLocalMemoRootPath()
        );

        const normalized = normalizePersistedMemoInput({
          content: rawContent,
          attachments: inputAttachments,
          markdownFilePath: markdownFilePathForNormalization,
        });

        normalizedContent = normalized.content;
        normalizedAttachments = normalized.attachments;

        const now = Date.now();
        const nowIso = new Date(now).toISOString();

        const fileName = systemShare
          ? `system-share/${systemShare.submissionId}.md`
          : generateMemoFilename(normalizedContent, title, now);
        createdId = buildMemoRelativePath(fileName, getLocalMemoRootPath()).replace(/\\+/g, "/");

        const basePath = getLocalBasePathOrThrow();
        const fullPath = join(basePath, createdId);
        createdFullPath = fullPath;
        createdFreshFile = false;
        if (systemShare) {
          ensureSafeSystemShareDirectorySync(dirname(fullPath));
        } else {
          await mkdir(dirname(fullPath), { recursive: true });
        }

        let frontmatter: Record<string, unknown> = {
          title: recognizeMemoClipping(normalizedContent, { title, tags: inputTags }).enabled
            ? title || ""
            : title || extractTitleFromContent(normalizedContent),
          public: isPublic,
          tags: inputTags,
          attachments: normalizedAttachments,
          authorEmail: ctx.user?.email || "admin@example.com",
          publishDate: nowIso,
          ...(systemShare ? { systemShare } : {}),
        };
        await attachClippingReference(
          normalizedContent,
          frontmatter,
          ctx.user?.id ?? null,
          createdId
        );

        await withClippingVisibilityLock(async () => {
          if (systemShare) {
            withSystemShareFileCommit(systemShare, fullPath, () => {
              try {
                const existing = readSystemShareMemoSync(fullPath);
                if (belongsToSystemShare(existing, systemShare.submissionId)) {
                  normalizedContent = existing.body;
                  const existingAttachments = existing.frontmatter.attachments;
                  normalizedAttachments = Array.isArray(existingAttachments)
                    ? existingAttachments
                    : normalizedAttachments;
                  frontmatter = { ...existing.frontmatter };
                  return;
                }
                throw new Error("System-share Memo path is already owned by another submission");
              } catch (error) {
                if (isMissingFileError(error)) {
                  // The first publish has not reached the filesystem commit point.
                } else if (isYamlParseError(error)) {
                  if (!rawSystemShareMarkerMatches(fullPath, systemShare.submissionId)) {
                    throw new Error("System-share Memo path has unverified malformed content");
                  }
                  unlinkSync(fullPath);
                } else {
                  throw error;
                }
              }
              const markdownContent = buildMemoMarkdownDocument(normalizedContent, frontmatter);
              try {
                writeSystemShareMemoAtomicallySync(
                  fullPath,
                  markdownContent,
                  systemShare.leaseToken
                );
                createdFreshFile = true;
              } catch (error) {
                if (!isFileExistsError(error)) throw error;
                const existing = readSystemShareMemoSync(fullPath);
                if (belongsToSystemShare(existing, systemShare.submissionId)) {
                  normalizedContent = existing.body;
                  const existingAttachments = existing.frontmatter.attachments;
                  normalizedAttachments = Array.isArray(existingAttachments)
                    ? existingAttachments
                    : normalizedAttachments;
                  frontmatter = { ...existing.frontmatter };
                  return;
                }
                throw new Error("System-share Memo path is already owned by another submission");
              }
            });
            if (isTestEnv && process.env.SYSTEM_SHARE_TEST_FAIL_AFTER_MEMO_LINK === "1") {
              throw new Error("system-share post-commit failure (test injection)");
            }
          } else {
            const markdownContent = buildMemoMarkdownDocument(normalizedContent, frontmatter);
            await writeFile(fullPath, markdownContent, {
              encoding: "utf-8",
              flag: "wx",
            });
            createdFreshFile = true;
          }
        });

        createdSource = source;

        if (isTestEnv && createdId) {
          const memoData = {
            id: createdId,
            type: "memo" as const,
            slug: claimSlug(db, {
              type: "memo",
              base: generateSlugFromPath(createdId, undefined, "memo"),
              contentId: createdId,
            }),
            title: typeof frontmatter.title === "string" ? frontmatter.title : "",
            excerpt: generateExcerptFromContent(
              normalizedContent,
              typeof frontmatter.title === "string" ? frontmatter.title : null
            ),
            contentHash: calculateSimpleHash(normalizedContent),
            lastModified: now,
            source,
            filePath: createdId,
            draft: false,
            public: isPublic,
            publishDate: now,
            updateDate: now,
            tags: JSON.stringify(mergeAuthoredTags(inputTags, normalizedContent)),
            author: ctx.user?.email || "admin@example.com",
            metadata: JSON.stringify({
              ...frontmatter,
              content: normalizedContent,
              attachments: normalizedAttachments,
            }),
            body: normalizedContent,
            dataSource: source,
          };

          try {
            await runContentWriteTransaction((tx) => {
              tx.insert(posts).values(memoData).run();
              // A create records the state it just wrote, so the row in hand is the
              // snapshot; no second read is needed inside the transaction.
              recordContentRevision(tx, {
                row: memoData as MemoRow,
                changeKind: "create",
                actor: adminRevisionContext("memo.create"),
              });
            });
          } catch (error) {
            // Sync may have inserted this row first. Skip only that duplicate, and only
            // when the row is really there: the transaction also writes the revision,
            // so swallowing anything else would report a memo the rollback removed.
            const duplicate =
              error instanceof Error && /UNIQUE constraint failed: posts\./.test(error.message);
            const memoId = createdId;
            const persisted =
              duplicate && memoId
                ? db.select({ id: posts.id }).from(posts).where(eq(posts.id, memoId)).get()
                : undefined;
            if (!persisted) throw error;
          }
          createdMemo = memoData as MemoRow;
        }

        lastError = null;
        break;
      } catch (error) {
        if (error instanceof TRPCError && error.code === "CONFLICT") throw error;
        lastError = error;
        if (process.env.DEBUG_MEMOS === "1") {
          console.debug(`🔍 [memos.create] ${source} 创建失败，尝试下一个内容源:`, error);
        }
      }
    }

    if (!createdId || !createdSource) {
      console.error("[memos.create] 核心创建失败:", lastError);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "创建 memo 失败",
      });
    }

    clearSearchCache();
    notifyClippingChange(createdId);

    try {
      if (isTestEnv) {
        await triggerIncrementalSync();
      } else {
        await triggerIncrementalSync({ throwOnError: true });
      }
    } catch (error) {
      if (createdFreshFile && createdFullPath) {
        try {
          await withClippingVisibilityLock(async () => {
            await rm(createdFullPath, { force: true });
            // revision-exempt: removes the row this request just created
            await db.delete(posts).where(eq(posts.id, createdId));
            clearSearchCache();
            await triggerIncrementalSync({ throwOnError: true });
          });
        } catch (rollbackError) {
          console.error("创建 memo 同步失败后恢复状态失败:", rollbackError);
        }
      }
      throw error;
    }

    try {
      // 通过 id 反查刚创建的 memo，以返回与列表/bySlug 相同口径的结构
      if (!createdMemo && createdId) {
        createdMemo = await db
          .select()
          .from(posts)
          .where(and(eq(posts.type, "memo"), eq(posts.id, createdId)))
          .limit(1)
          .then((rows) => rows[0]);
      }
    } catch (error) {
      console.error("[memos.create] 通过 id 查询 memo 失败:", error);
      // 不抛错，继续走降级返回
    }

    if (!createdMemo) {
      // 兜底：同步过程中未能立即读到记录时，返回最小可用信息，避免前端报错
      return buildFallbackResponse(createdId);
    }

    return respondWithMemo(createdMemo);
  }),

  // 更新 memo（仅管理员）
  update: adminProcedure.input(updateMemoSchema).mutation(async ({ input, ctx }) => {
    const { id, content: rawContent, title, isPublic, tags, attachments } = input;
    const isTestEnv = process.env.NODE_ENV === "test" || process.env.ADMIN_EMAIL?.includes("test");

    try {
      const updateState = await withClippingVisibilityLock(async () => {
        // Read and write the canonical file under one lock so concurrent admin updates
        // cannot compute frontmatter from the same stale snapshot.
        const existingMemo = await db
          .select()
          .from(posts)
          .where(and(eq(posts.id, id), eq(posts.type, "memo")))
          .limit(1)
          .then((result) => result[0]);

        if (!existingMemo) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Memo 不存在",
          });
        }

        const markdownFilePath = existingMemo.filePath || existingMemo.id;
        const normalized = normalizePersistedMemoInput({
          content: rawContent,
          attachments: Array.isArray(attachments) ? attachments : [],
          markdownFilePath,
        });
        let existingFrontmatter: Record<string, unknown> = {};
        let existingRaw: string | null = null;
        try {
          const authored = await readAuthoredMemo(id);
          existingRaw = authored.raw;
          existingFrontmatter = authored.frontmatter;
        } catch (error) {
          if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
            throw error;
        }
        const clippingInput = recognizeMemoClipping(normalized.content, {
          ...existingFrontmatter,
          title,
          tags,
        });
        const resolvedTitle = clippingInput.enabled
          ? (title ??
            (typeof existingFrontmatter.title === "string" ? existingFrontmatter.title : ""))
          : (title ?? extractTitleFromContent(normalized.content));

        // 行与文件必须同源：文件 frontmatter 写合并后的标签，否则下一次扫描会按
        // 「frontmatter ∪ 正文」把正文里已删除的标签原样写回 posts.tags。
        const mergedTags = mergeAuthoredTags(
          tags,
          normalized.content,
          storedAuthoredBody(existingMemo)
        );
        const nowIso = new Date().toISOString();
        const frontmatter: Record<string, unknown> = {
          ...existingFrontmatter,
          title: resolvedTitle,
          public: isPublic,
          tags: mergedTags,
          attachments: normalized.attachments,
          authorEmail: existingFrontmatter.clipping
            ? existingFrontmatter.authorEmail
            : ctx.user?.email || "admin@example.com",
          updateDate: nowIso,
        };
        await attachClippingReference(normalized.content, frontmatter, ctx.user?.id ?? null, id);
        const existingPublishIso = toIsoString(existingMemo.publishDate ?? null);
        if (existingPublishIso) {
          frontmatter.publishDate = existingPublishIso;
        }

        // Database authority owns the document: persist the row and its
        // projections, never a content file, and never replay a file scan.
        if (isDatabaseContentAuthority()) {
          const saved = await saveAuthoredContent({
            kind: "memo",
            id,
            slug: existingMemo.slug,
            filePath: existingMemo.filePath || existingMemo.id,
            frontmatter,
            body: normalized.content,
            title: resolvedTitle,
            public: isPublic,
            tags,
            // Only a create names the author; an edit must keep the original.
            author: existingMemo.author ?? undefined,
            dataSource: "database",
            source: "database",
            revision: { changeKind: "update", actor: adminRevisionContext("memo.update") },
          });
          return {
            row: saved.row,
            existingMemo,
            normalized,
            clippingInput,
            resolvedTitle,
            tags: mergedTags,
          };
        }

        const markdownContent = buildMemoMarkdownDocument(normalized.content, frontmatter);
        const basePath = getLocalBasePathOrThrow();
        const localFilePath = (existingMemo.filePath || existingMemo.id).replace(/^\/+/, "");
        const fullPath = join(basePath, localFilePath);
        const now = Date.now();
        let meta: any = {};
        try {
          meta = existingMemo.metadata ? JSON.parse(existingMemo.metadata) : {};
        } catch {
          meta = {};
        }
        meta.attachments = normalized.attachments;
        if (frontmatter.clipping) {
          meta.clipping = frontmatter.clipping;
          meta.content = normalized.content;
        }

        const updateData = {
          title: resolvedTitle,
          excerpt: generateExcerptFromContent(normalized.content, resolvedTitle),
          body: normalized.content,
          public: isPublic,
          tags: JSON.stringify(mergedTags),
          metadata: JSON.stringify(meta),
          updateDate: now,
          lastModified: now,
          contentHash: calculateSimpleHash(normalized.content),
        };

        await mkdir(dirname(fullPath), { recursive: true });
        await writeFile(fullPath, markdownContent, "utf-8");
        try {
          // The file source is authoritative here, but the row still changes: record
          // it so a local-mode edit is not invisible to history.
          await runContentWriteTransaction((tx) => {
            const current = tx.select().from(posts).where(eq(posts.id, id)).get();
            if (current)
              recordContentRevision(tx, {
                row: current,
                changeKind: "update",
                actor: adminRevisionContext("memo.update"),
              });
            tx.update(posts).set(updateData).where(eq(posts.id, id)).run();
          });
        } catch (error) {
          try {
            if (existingRaw === null) {
              await rm(fullPath, { force: true });
            } else {
              await writeFile(fullPath, existingRaw, "utf-8");
            }
            await restoreMemoIndexRow(existingMemo);
          } catch (rollbackError) {
            console.error("更新 memo 失败后恢复 canonical 文件失败:", rollbackError);
          }
          throw error;
        }

        try {
          if (!isTestEnv) await triggerIncrementalSync({ throwOnError: true });
        } catch (error) {
          try {
            if (existingRaw === null) {
              await rm(fullPath, { force: true });
            } else {
              await writeFile(fullPath, existingRaw, "utf-8");
            }
            await restoreMemoIndexRow(existingMemo);
            await triggerIncrementalSync({ throwOnError: true });
          } catch (rollbackError) {
            console.error("更新 memo 同步失败后恢复状态失败:", rollbackError);
          }
          throw error;
        }

        return {
          row: { ...existingMemo, ...updateData } as MemoRow,
          existingMemo,
          normalized,
          clippingInput,
          resolvedTitle,
          tags: mergedTags,
        };
      });
      const {
        row: updatedRow,
        existingMemo,
        normalized,
        clippingInput,
        resolvedTitle,
        tags: updatedTags,
      } = updateState;
      clearSearchCache();
      notifyClippingChange(id);

      // 触发增量数据同步
      if (isTestEnv) {
        await triggerIncrementalSync();
      }

      const { publishedAt, displayTime, updatedAt, source } = resolveMemoTimestamps(updatedRow);

      const clipping = clippingInput.enabled ? await projectClippingMemo(id) : null;
      const canComment =
        updatedRow.public && !updatedRow.draft && (await isClippingRowPublic(updatedRow));
      return {
        id,
        slug: existingMemo.slug,
        title: clipping ? clipping.title : updatedRow.title,
        content: clipping?.content ?? updatedRow.body,
        ...(clipping
          ? {
              clipping: clipping.reading,
              authoredContent: clipping.authored.body.trim(),
              authoredTitle: resolvedTitle,
            }
          : {}),
        isPublic: updatedRow.public,
        canComment,
        tags: updatedTags,
        attachments: normalized.attachments,
        createdAt: displayTime,
        publishedAt,
        updatedAt,
        timeDisplaySource: source,
      };
    } catch (error) {
      if (error instanceof TRPCError) {
        throw error;
      }
      console.error("更新 memo 失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "更新 memo 失败",
      });
    }
  }),

  // 删除 memo（仅管理员）
  delete: adminProcedure.input(deleteMemoSchema).mutation(async ({ input }) => {
    const { id } = input;
    const isTestEnv = process.env.NODE_ENV === "test" || process.env.ADMIN_EMAIL?.includes("test");

    try {
      if (isDatabaseContentAuthority()) {
        await withClippingVisibilityLock(async () => {
          const existingMemo = await db
            .select()
            .from(posts)
            .where(and(eq(posts.id, id), eq(posts.type, "memo")))
            .limit(1)
            .then((result) => result[0]);
          if (!existingMemo) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Memo 不存在" });
          }
          await deleteAuthoredContent(id, { actor: adminRevisionContext("memo.delete") });
        });
      } else if (isLocalContentEnabled()) {
        const basePath = getLocalBasePathOrThrow();
        await withClippingVisibilityLock(async () => {
          const existingMemo = await db
            .select()
            .from(posts)
            .where(and(eq(posts.id, id), eq(posts.type, "memo")))
            .limit(1)
            .then((result) => result[0]);
          if (!existingMemo) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Memo 不存在",
            });
          }
          const localFilePath = (existingMemo.filePath || existingMemo.id).replace(/^\/+/, "");
          const fullPath = join(basePath, localFilePath);
          let previousRaw: string | null = null;
          try {
            previousRaw = await readFile(fullPath, "utf8");
          } catch (error) {
            if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
              throw error;
          }
          try {
            await rm(fullPath, { force: true });
          } catch (err) {
            if (process.env.NODE_ENV !== "production") {
              console.warn("[memos.delete] local 删除失败(开发环境忽略)", localFilePath, err);
            } else {
              throw err;
            }
          }

          try {
            await runContentWriteTransaction((tx) => {
              const current = tx.select().from(posts).where(eq(posts.id, id)).get();
              if (current)
                recordContentRevision(tx, {
                  row: current,
                  changeKind: "delete",
                  actor: adminRevisionContext("memo.delete"),
                });
              tx.delete(contentFileRefs)
                .where(
                  and(eq(contentFileRefs.contentKind, "memo"), eq(contentFileRefs.contentId, id))
                )
                .run();
              tx.delete(posts).where(eq(posts.id, id)).run();
            });
            if (!isTestEnv) await triggerIncrementalSync({ throwOnError: true });
          } catch (error) {
            if (previousRaw !== null) {
              try {
                await writeFile(fullPath, previousRaw, "utf8");
                await restoreMemoIndexRow(existingMemo);
              } catch (rollbackError) {
                console.error("删除 memo 失败后恢复 canonical 文件失败:", rollbackError);
              }
            } else {
              try {
                await restoreMemoIndexRow(existingMemo);
              } catch (rollbackError) {
                console.error("删除 memo 失败后恢复索引记录失败:", rollbackError);
              }
            }
            try {
              await syncContentFileRefsForContent(id);
            } catch (rollbackError) {
              console.error("删除 memo 失败后恢复文件引用失败:", rollbackError);
            }
            try {
              if (!isTestEnv) await triggerIncrementalSync({ throwOnError: true });
            } catch (rollbackError) {
              console.error("删除 memo 同步失败后恢复状态失败:", rollbackError);
            }
            throw error;
          }
        });
      } else {
        const existingMemo = await db
          .select()
          .from(posts)
          .where(and(eq(posts.id, id), eq(posts.type, "memo")))
          .limit(1)
          .then((result) => result[0]);
        if (!existingMemo) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Memo 不存在",
          });
        }
        await runContentWriteTransaction((tx) => {
          const current = tx.select().from(posts).where(eq(posts.id, id)).get();
          if (current)
            recordContentRevision(tx, {
              row: current,
              changeKind: "delete",
              actor: adminRevisionContext("memo.delete"),
            });
          tx.delete(contentFileRefs)
            .where(and(eq(contentFileRefs.contentKind, "memo"), eq(contentFileRefs.contentId, id)))
            .run();
          tx.delete(posts).where(eq(posts.id, id)).run();
        });
      }
      notifyClippingChange(id);
      clearSearchCache();

      // 触发增量数据同步
      if (isTestEnv) {
        await triggerIncrementalSync();
      }

      return { success: true, id };
    } catch (error) {
      if (error instanceof TRPCError) {
        throw error;
      }
      console.error("删除 memo 失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "删除 memo 失败",
      });
    }
  }),

  // 上传附件（仅管理员）
  uploadAttachment: adminProcedure.input(uploadAttachmentSchema).mutation(async ({ input }) => {
    const { filename, content } = input;

    try {
      // 将 base64 转换为 ArrayBuffer
      const binaryString = atob(content);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }

      const originalName = basename(filename);
      const extension = originalName.includes(".")
        ? originalName.slice(originalName.lastIndexOf("."))
        : "";
      const storedFilename = `${Date.now()}-${randomUUID()}${extension}`;
      const persistedPath = `./assets/${storedFilename}`;
      const basePath = getLocalBasePathOrThrow();
      const fileRelPath = buildMemoAssetPath(storedFilename, getLocalMemoRootPath());
      const fullPath = join(basePath, fileRelPath);
      await mkdir(dirname(fullPath), { recursive: true });
      await writeFile(fullPath, bytes);
      const mime = inferPublicMediaMimeType(storedFilename);
      let record: ContentFileRecord;
      try {
        record = await ensureContentFile({
          bytes,
          mime,
          retentionClass: "content",
        });
      } catch (error) {
        await rm(fullPath, { force: true });
        throw error;
      }

      return {
        filename: originalName,
        path: persistedPath,
        contentType: mime,
        size: bytes.length,
        isImage: mime.startsWith("image/"),
        sha256: record.sha256,
      };
    } catch (error) {
      console.error("上传附件失败:", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "上传附件失败",
      });
    }
  }),
});

// ============================================================================
// 辅助函数
// ============================================================================

export function extractTitleFromContent(content: string): string {
  const normalizedContent = normalizeEscapedMilkdownMarkdown(content);
  const h1Match = normalizedContent.match(/^#\s+(.+)$/m);
  if (h1Match) {
    const headingTitle = toMemoTitleText(h1Match[1]);
    if (headingTitle) return headingTitle;
  }

  // Fallback: first non-empty line's readable text (no concatenation)
  const lines = normalizedContent.split("\n");
  for (const raw of lines) {
    const line = raw.trim();
    if (line.length > 0) {
      const title = toMemoTitleText(line).substring(0, 50);
      if (title) return title;
    }
  }

  return "无标题 Memo";
}

export function generateExcerptFromContent(content: string, title?: string | null): string {
  return buildMemoExcerpt(normalizeEscapedMilkdownMarkdown(content), title);
}

function calculateSimpleHash(content: string): string {
  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return Math.abs(hash).toString(16);
}
