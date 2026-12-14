import { createHmac } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { getLocalPath, isLocalContentEnabled } from "@/config/paths";
import { extractAuthFromRequest } from "@/lib/auth-utils";
import { db, initializeDB } from "@/lib/db";
import { resolveImagePath } from "@/lib/image-utils";
import { normalizePersistedLink } from "@/lib/persisted-paths";
import { extractPostDraftFields } from "@/lib/post-body-contract";
import { getPostCoverCandidates, normalizeWikiImageTarget } from "@/lib/post-cover";
import {
  buildInternalAssetSourcePath,
  buildPublicAssetPath,
  buildPublicMediaHash,
  buildPublicMediaPresentations,
  createEmptyPublicMediaCollection,
  detectPublicMediaKind,
  getDefaultPublicMediaRenderId,
  inferPublicMediaMimeType,
  isExternalMediaUrl,
  isPublicContentKind,
  isPublicMediaRenderId,
  isPublicMediaVariant,
  isPublishedPublicAssetUrl,
  isUnwatermarkedPublicMediaVariant,
  normalizePublicMediaExt,
  type PublicContentKind,
  type PublicMediaAssetScope,
  type PublicMediaCollection,
  type PublicMediaContext,
  type PublicMediaItem,
  type PublicMediaKind,
  type PublicMediaRenderId,
  type PublicMediaRole,
  type PublicMediaSourceDescriptor,
  type PublicMediaVariant,
  pickPublicMediaExt,
  resolveContentMediaPath,
} from "@/lib/public-media";
import { toPublicAssetUrl } from "@/lib/public-runtime-url";
import { posts } from "@/lib/schema";
import { readContentFileRefMap } from "@/server/services/content-file-index";
import {
  ContentFileError,
  contentStoragePath,
  readContentFileRecord,
} from "@/server/services/content-files";
import {
  accumulateWatermarkInkScore,
  chooseWatermarkInkFromScores,
  createWatermarkInkScores,
  createWatermarkPlan,
  getCachedWatermarkInk,
  renderWatermarkMask,
  type WatermarkInk,
  type WatermarkInkScores,
  type WatermarkMask,
  type WatermarkPlan,
  watermarkAssetName,
  watermarkCacheKey,
} from "./public-media-watermark";

type ContentRow = typeof posts.$inferSelect;

type MediaReference = {
  hash: string;
  kind: PublicMediaKind;
  role: PublicMediaRole;
  alt: string | null;
  sourcePath: string;
  mimeType: string;
  sha256: string | null;
};

type MediaVariantRecipe = {
  width: number;
  height: number;
};

const IMAGE_VARIANT_RECIPES: Record<
  "card" | "cover" | "content" | "full" | "social" | "poster",
  MediaVariantRecipe
> = {
  card: { width: 960, height: 640 },
  cover: { width: 1600, height: 900 },
  content: { width: 1440, height: 0 },
  full: { width: 1920, height: 0 },
  social: { width: 1200, height: 630 },
  poster: { width: 1280, height: 720 },
};

const VARIANT_RECIPES = {
  ...IMAGE_VARIANT_RECIPES,
  play: { width: 0, height: 0 },
} as const;

const IMAGE_DISPLAY_VARIANTS = ["card", "cover", "content", "full", "social"] as const;
const VIDEO_DISPLAY_VARIANTS = ["card", "cover", "content", "full", "social", "poster"] as const;
const INLINE_MARKDOWN_LINK_RE =
  /(!?\[[^\]\n]*\]\()(\s*)(<[^>\n]+>|(?:[^\s()\\]+|\\.|\([^()\n]*\))+)([^)]*)(\))/gu;

function shouldUsePublicMediaFacadeForRow(_row: Pick<ContentRow, "dataSource">) {
  return true;
}

function getCanonicalFilePath(row: ContentRow) {
  const filePath = row.filePath?.trim() || row.id.trim();
  if (!filePath) {
    throw new Error(`Content row ${row.slug || row.id} is missing a canonical file path`);
  }
  return filePath;
}

function parseMetadataObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function normalizeAdminPreviewRow(kind: PublicContentKind, row: ContentRow, scope?: string | null) {
  if (scope !== "admin-preview" || kind !== "post") return row;

  const extracted = extractPostDraftFields(row.body, {
    title: row.title,
    slug: row.slug,
    excerpt: row.excerpt,
    draft: row.draft,
    public: row.public,
    category: row.category,
    author: row.author,
    image: row.image,
    publishDate: row.publishDate,
    updateDate: row.updateDate,
    tags: row.tags,
  });

  return {
    ...row,
    title: extracted.title,
    slug: extracted.slug,
    excerpt: extracted.excerpt,
    body: extracted.body,
    draft: extracted.draft,
    public: extracted.public,
    category: extracted.category,
    author: extracted.author,
    image: extracted.image,
    publishDate: extracted.publishDate ?? row.publishDate,
    updateDate: extracted.updateDate ?? row.updateDate,
    tags: JSON.stringify(extracted.tags),
  } satisfies ContentRow;
}

function parseAttachments(
  row: ContentRow
): Array<{ filename?: string; path: string; isImage?: boolean; contentType?: string }> {
  const metadata = parseMetadataObject(row.metadata);
  const attachments = Array.isArray(metadata.attachments) ? metadata.attachments : [];
  const markdownFilePath = getCanonicalFilePath(row);

  return attachments
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const candidate = item as Record<string, unknown>;
      if (typeof candidate.path !== "string" || !candidate.path.trim()) return null;
      const normalizedPath = normalizePersistedLink(candidate.path, markdownFilePath);
      return {
        filename: typeof candidate.filename === "string" ? candidate.filename : undefined,
        path: normalizedPath,
        isImage: candidate.isImage === true,
        contentType: typeof candidate.contentType === "string" ? candidate.contentType : undefined,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

function normalizeMarkdownTarget(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("<")) {
    const match = /^<([^>]+)>/u.exec(trimmed);
    if (match) return match[1].trim();
  }
  return trimmed
    .replace(/\s+"[^"]*"\s*$/u, "")
    .replace(/\s+'[^']*'\s*$/u, "")
    .replace(/\s+\([^)]*\)\s*$/u, "")
    .trim();
}

function collectMarkdownMediaRefs(content: string) {
  const refs: Array<{ path: string; alt: string | null; role: PublicMediaRole }> = [];

  for (const match of content.matchAll(INLINE_MARKDOWN_LINK_RE)) {
    const prefix = match[1] || "";
    const path = normalizeMarkdownTarget(`${match[2] || ""}${match[3] || ""}${match[4] || ""}`);
    const kind = detectPublicMediaKind(path);
    if (!path || !kind) continue;
    const labelMatch = /^!?\[([^\]]*)\]\($/u.exec(prefix);
    refs.push({
      path,
      alt: labelMatch?.[1]?.trim() || null,
      role: prefix.startsWith("![") || kind !== "video" ? "content" : "playback",
    });
  }

  const wikiImage = /!\[\[([^\]]+)\]\]/gu;
  for (const match of content.matchAll(wikiImage)) {
    const path = normalizeWikiImageTarget(match[1] || "");
    if (!path) continue;
    refs.push({ path, alt: null, role: "content" });
  }

  return refs;
}

function collectHtmlMediaRefs(content: string) {
  const refs: Array<{ path: string; alt: string | null; role: PublicMediaRole }> = [];

  const imgTag = /<img\b[^>]*\bsrc=(["'])([^"']+)\1[^>]*>/giu;
  for (const match of content.matchAll(imgTag)) {
    const path = match[2]?.trim();
    if (!path) continue;
    const altMatch = /\balt=(["'])([^"']*)\1/iu.exec(match[0] || "");
    refs.push({ path, alt: altMatch?.[2]?.trim() || null, role: "content" });
  }

  const videoTag = /<video\b[^>]*>/giu;
  for (const match of content.matchAll(videoTag)) {
    const srcMatch = /\bsrc=(["'])([^"']+)\1/iu.exec(match[0] || "");
    if (srcMatch?.[2]?.trim()) {
      refs.push({ path: srcMatch[2].trim(), alt: null, role: "playback" });
    }
    const posterMatch = /\bposter=(["'])([^"']+)\1/iu.exec(match[0] || "");
    if (posterMatch?.[2]?.trim()) {
      refs.push({ path: posterMatch[2].trim(), alt: null, role: "content" });
    }
  }

  const sourceTag = /<source\b[^>]*\bsrc=(["'])([^"']+)\1[^>]*>/giu;
  for (const match of content.matchAll(sourceTag)) {
    const path = match[2]?.trim();
    if (!path) continue;
    refs.push({ path, alt: null, role: "playback" });
  }

  const anchorTag = /<a\b[^>]*\bhref=(["'])([^"']+)\1[^>]*>/giu;
  for (const match of content.matchAll(anchorTag)) {
    const path = match[2]?.trim();
    const kind = path ? detectPublicMediaKind(path) : null;
    if (!path || !kind) continue;
    refs.push({
      path,
      alt: null,
      role: kind === "video" ? "playback" : "content",
    });
  }

  return refs;
}

function buildMediaReference(params: {
  mediaPath: string;
  markdownFilePath: string;
  role: PublicMediaRole;
  alt?: string | null;
}): MediaReference | null {
  const sourcePath = resolveContentMediaPath(params.mediaPath, params.markdownFilePath);
  if (!sourcePath) return null;

  const kind = detectPublicMediaKind(sourcePath);
  if (!kind) return null;

  return {
    hash: buildPublicMediaHash(sourcePath, params.role),
    kind,
    role: params.role,
    alt: params.alt?.trim() || null,
    sourcePath,
    mimeType: inferPublicMediaMimeType(sourcePath),
    sha256: null,
  };
}

function dedupeMediaReferences(refs: MediaReference[]) {
  const seen = new Set<string>();
  const result: MediaReference[] = [];
  for (const ref of refs) {
    if (seen.has(ref.hash)) continue;
    seen.add(ref.hash);
    result.push(ref);
  }
  return result;
}

function buildContentMediaReferences(kind: PublicContentKind, row: ContentRow) {
  const markdownFilePath = getCanonicalFilePath(row);
  const refs: MediaReference[] = [];

  if (kind === "post") {
    const coverCandidates = getPostCoverCandidates({
      image: row.image,
      metadata: parseMetadataObject(row.metadata),
      body: row.body,
    });
    for (const candidate of coverCandidates) {
      if (!candidate || isExternalMediaUrl(candidate)) continue;
      const ref = buildMediaReference({
        mediaPath: candidate,
        markdownFilePath,
        role: "cover",
        alt: row.title,
      });
      if (ref) refs.push(ref);
    }
  } else if (row.image && !isExternalMediaUrl(row.image)) {
    const coverRef = buildMediaReference({
      mediaPath: row.image,
      markdownFilePath,
      role: "cover",
      alt: row.title,
    });
    if (coverRef) refs.push(coverRef);
  }

  for (const item of collectMarkdownMediaRefs(row.body || "")) {
    if (isExternalMediaUrl(item.path)) continue;
    const ref = buildMediaReference({
      mediaPath: item.path,
      markdownFilePath,
      role: item.role,
      alt: item.alt,
    });
    if (ref) refs.push(ref);
  }

  for (const item of collectHtmlMediaRefs(row.body || "")) {
    if (isExternalMediaUrl(item.path)) continue;
    const ref = buildMediaReference({
      mediaPath: item.path,
      markdownFilePath,
      role: item.role,
      alt: item.alt,
    });
    if (ref) refs.push(ref);
  }

  if (kind === "memo") {
    for (const attachment of parseAttachments(row)) {
      if (isExternalMediaUrl(attachment.path)) continue;
      const role: PublicMediaRole =
        detectPublicMediaKind(attachment.path) === "video" ? "playback" : "attachment";
      const ref = buildMediaReference({
        mediaPath: attachment.path,
        markdownFilePath,
        role,
        alt: attachment.filename ?? row.title,
      });
      if (ref) refs.push(ref);
    }
  }

  const pinned = readContentFileRefMap(kind, row.id);
  return dedupeMediaReferences(refs).map((ref) => ({
    ...ref,
    sha256: pinned.get(ref.sourcePath) ?? null,
  }));
}

function pickRasterFallbackExt(ref: MediaReference) {
  const sourceExt = normalizePublicMediaExt(ref.sourcePath);
  if (ref.kind === "gif") {
    return "gif";
  }
  if (sourceExt === "png" || sourceExt === "svg") {
    return "png";
  }
  return "jpg";
}

function getPublicMediaRenderId(
  context: PublicMediaContext,
  variant: Exclude<PublicMediaVariant, "play">,
  role: PublicMediaRole
): PublicMediaRenderId | undefined {
  return isUnwatermarkedPublicMediaVariant(role, variant, context.assetScope)
    ? undefined
    : getDefaultPublicMediaRenderId(variant, context.watermarkRenderVersion ?? "v5");
}

function getPublicMediaSourceRenderId(
  context: PublicMediaContext,
  variant: Exclude<PublicMediaVariant, "play">
): PublicMediaRenderId {
  return getDefaultPublicMediaRenderId(variant, context.watermarkRenderVersion ?? "v5");
}

function refAssetPath(
  context: PublicMediaContext,
  ref: MediaReference,
  params: Omit<
    Parameters<typeof buildPublicAssetPath>[0],
    "scope" | "kind" | "slug" | "mediaHash" | "sha256"
  >
) {
  return buildPublicAssetPath({
    scope: context.assetScope,
    kind: context.kind,
    slug: context.slug,
    mediaHash: ref.hash,
    sha256: ref.sha256,
    ...params,
  });
}

function buildSourceDescriptors(context: PublicMediaContext, ref: MediaReference) {
  const descriptors: PublicMediaSourceDescriptor[] = [];

  if (ref.kind === "video") {
    for (const variant of VIDEO_DISPLAY_VARIANTS) {
      for (const format of ["avif", "webp", "jpg"]) {
        const url = refAssetPath(context, ref, {
          renderId: getPublicMediaSourceRenderId(context, variant),
          variant,
          ext: format,
        });
        descriptors.push({
          variant,
          format,
          url,
          mimeType: inferPublicMediaMimeType(format),
        });
      }
    }
    return descriptors;
  }

  const rasterFormats =
    ref.kind === "gif"
      ? (["webp", "gif"] as const)
      : (["avif", "webp", pickRasterFallbackExt(ref)] as const);

  for (const variant of IMAGE_DISPLAY_VARIANTS) {
    for (const format of rasterFormats) {
      const url = refAssetPath(context, ref, {
        renderId: getPublicMediaSourceRenderId(context, variant),
        variant,
        ext: format,
      });
      descriptors.push({
        variant,
        format,
        url,
        mimeType: inferPublicMediaMimeType(format),
      });
    }
  }

  return descriptors;
}

function buildPublicMediaItem(context: PublicMediaContext, ref: MediaReference): PublicMediaItem {
  const variants: Partial<
    Record<"card" | "cover" | "content" | "full" | "social" | "poster", string>
  > = {};
  const presentations: NonNullable<PublicMediaItem["presentations"]> = {};
  if (ref.kind === "video") {
    for (const variant of VIDEO_DISPLAY_VARIANTS) {
      variants[variant] = refAssetPath(context, ref, {
        renderId: getPublicMediaRenderId(context, variant, ref.role),
        variant,
        ext: variant === "social" ? "jpg" : pickPublicMediaExt("video", ref.sourcePath, variant),
      });
      const candidate = buildPublicMediaPresentations({
        context,
        mediaPath: ref.sourcePath,
        sourcePath: ref.sourcePath,
        role: ref.role,
        variant,
        sha256: ref.sha256,
      });
      if (candidate) presentations[variant] = candidate;
    }
  } else {
    for (const variant of IMAGE_DISPLAY_VARIANTS) {
      variants[variant] = refAssetPath(context, ref, {
        renderId: getPublicMediaRenderId(context, variant, ref.role),
        variant,
        ext: pickPublicMediaExt(ref.kind, ref.sourcePath, variant),
      });
      const candidate = buildPublicMediaPresentations({
        context,
        mediaPath: ref.sourcePath,
        sourcePath: ref.sourcePath,
        role: ref.role,
        variant,
        sha256: ref.sha256,
      });
      if (candidate) presentations[variant] = candidate;
    }
  }

  const playback =
    ref.kind === "video"
      ? refAssetPath(context, ref, {
          variant: "play",
          ext: normalizePublicMediaExt(ref.sourcePath) || "mp4",
        })
      : null;

  const poster =
    ref.kind === "video"
      ? refAssetPath(context, ref, {
          renderId: getPublicMediaRenderId(context, "poster", ref.role),
          variant: "poster",
          ext: "jpg",
        })
      : null;

  return {
    hash: ref.hash,
    sha256: ref.sha256,
    kind: ref.kind,
    role: ref.role,
    alt: ref.alt,
    sourcePath: ref.sourcePath,
    variants,
    presentations: Object.keys(presentations).length > 0 ? presentations : undefined,
    poster,
    playback,
    sources: buildSourceDescriptors(context, ref),
  };
}

export function buildPublicMediaCollection(
  kind: PublicContentKind,
  row: ContentRow,
  assetScope: PublicMediaAssetScope = "public"
): PublicMediaCollection {
  if (!shouldUsePublicMediaFacadeForRow(row)) {
    return createEmptyPublicMediaCollection();
  }
  const context: PublicMediaContext = {
    kind,
    slug: row.slug,
    filePath: getCanonicalFilePath(row),
    assetScope,
  };
  const refs = buildContentMediaReferences(kind, row);
  const items = refs.map((ref) => buildPublicMediaItem(context, ref));
  const cover = items.find((item) => item.role === "cover") ?? null;
  const primary =
    cover ??
    items.find((item) => item.kind === "image" || item.kind === "gif") ??
    items.find((item) => item.kind === "video") ??
    null;

  return {
    primary,
    cover,
    content: items.filter((item) => item.role === "content" || item.role === "playback"),
    attachments: items.filter((item) => item.role === "attachment"),
  };
}

/** Pinned sha256 by source path for a built media collection, used by URL rewriting. */
export function publicMediaPinMap(media: PublicMediaCollection) {
  const pins = new Map<string, string | null>();
  const pin = (item: PublicMediaItem | null) => {
    if (item) pins.set(item.sourcePath, item.sha256 ?? null);
  };
  pin(media.primary);
  pin(media.cover);
  for (const item of media.content) pin(item);
  for (const item of media.attachments) pin(item);
  return pins;
}

export function rewritePublicMemoAttachments(row: ContentRow, media: PublicMediaCollection) {
  if (!shouldUsePublicMediaFacadeForRow(row)) {
    return parseAttachments(row).map((attachment) => ({
      ...attachment,
      path:
        toPublicAssetUrl(
          resolveImagePath(attachment.path, "local", getCanonicalFilePath(row)) ?? attachment.path
        ) ?? attachment.path,
    }));
  }

  const attachmentMap = new Map(
    media.attachments.map((item) => [
      item.sourcePath,
      item.playback ?? item.variants.content ?? item.variants.cover ?? item.poster,
    ])
  );
  const playbackMap = new Map(
    media.content
      .filter((item) => item.kind === "video" && item.playback)
      .map((item) => [item.sourcePath, item.playback as string])
  );

  return parseAttachments(row).flatMap((attachment) => {
    const sourcePath = resolveContentMediaPath(attachment.path, getCanonicalFilePath(row));
    if (!sourcePath) {
      return isExternalMediaUrl(attachment.path) || isPublishedPublicAssetUrl(attachment.path)
        ? [attachment]
        : [];
    }
    const resolvedPath = attachmentMap.get(sourcePath) ?? playbackMap.get(sourcePath);
    if (!resolvedPath) return [];
    return {
      ...attachment,
      path: resolvedPath,
    };
  });
}

export function pickLegacyPublicImage(
  media: PublicMediaCollection,
  preferredVariant: "card" | "cover" | "content" = "cover",
  _assetScope?: PublicMediaAssetScope
) {
  return (
    media.cover?.variants[preferredVariant] ??
    media.primary?.variants[preferredVariant] ??
    media.primary?.poster ??
    media.primary?.playback ??
    null
  );
}

interface ResolvedMediaSource {
  path: string;
  size: number;
  mtime: Date;
}

async function resolveMediaSource(ref: MediaReference): Promise<ResolvedMediaSource> {
  if (ref.sha256) {
    const record = readContentFileRecord(ref.sha256);
    if (!record)
      throw new ContentFileError("NOT_FOUND", `Content file record is missing: ${ref.sha256}`);
    const absolute = contentStoragePath(record.storageKey, record.storageClass);
    const info = await stat(absolute).catch(() => null);
    if (!info?.isFile())
      throw new ContentFileError("NOT_FOUND", `Content blob is unavailable: ${ref.sha256}`);
    return { path: absolute, size: info.size, mtime: new Date(record.createdAt) };
  }
  if (!isLocalContentEnabled()) throw new Error("Local content source is disabled");
  const path = getLocalPath(ref.sourcePath);
  const info = await stat(path);
  return { path, size: info.size, mtime: info.mtime };
}

async function mediaSourceStat(ref: MediaReference) {
  if (ref.sha256) {
    const record = readContentFileRecord(ref.sha256);
    if (!record)
      throw new ContentFileError("NOT_FOUND", `Content file record is missing: ${ref.sha256}`);
    return {
      size: record.bytes,
      mtime: new Date(record.createdAt),
      ctime: new Date(record.createdAt),
    };
  }
  const info = await stat(getLocalPath(ref.sourcePath));
  return { size: info.size, mtime: info.mtime, ctime: info.ctime };
}

async function readImageDimensions(ref: MediaReference) {
  try {
    const source = await resolveMediaSource(ref);
    const input = source.path;
    const metadata = await sharp(input, { animated: true }).metadata();
    return {
      width: metadata.width ?? 0,
      height: metadata.height ?? 0,
    };
  } catch {
    return null;
  }
}

async function shouldApplyLegacyWatermark(
  ref: MediaReference,
  variant: keyof typeof IMAGE_VARIANT_RECIPES
) {
  if (ref.kind === "video") {
    const recipe = IMAGE_VARIANT_RECIPES[variant];
    return (
      recipe.width >= 240 &&
      recipe.height >= 160 &&
      recipe.width * Math.max(recipe.height, 1) >= 80000
    );
  }

  const dimensions = await readImageDimensions(ref);
  if (!dimensions) return true;
  const width = dimensions.width || IMAGE_VARIANT_RECIPES[variant].width;
  const height =
    dimensions.height || IMAGE_VARIANT_RECIPES[variant].height || Math.floor(width * 0.75);
  return width >= 240 && height >= 160 && width * height >= 80000;
}

type DerivedDimensions = { width: number; height: number };

type DerivedDimensionsRequest = {
  request: Request;
  context: PublicMediaContext;
};

function isQuarterTurn(orientation: number | undefined) {
  return orientation === 5 || orientation === 6 || orientation === 7 || orientation === 8;
}

async function readDerivedDimensions(
  ref: MediaReference,
  variant: keyof typeof IMAGE_VARIANT_RECIPES,
  params?: DerivedDimensionsRequest
): Promise<DerivedDimensions | null> {
  const recipe = IMAGE_VARIANT_RECIPES[variant];
  if (ref.kind === "video") {
    return params ? readImagorDerivedDimensions({ ...params, ref, variant }) : null;
  }

  try {
    const source = await resolveMediaSource(ref);
    const input = source.path;
    const metadata = await sharp(input, {
      animated: ref.kind === "gif",
      limitInputPixels: false,
    }).metadata();
    let width = metadata.width ?? 0;
    let height = metadata.pageHeight ?? metadata.height ?? 0;
    if (isQuarterTurn(metadata.orientation)) [width, height] = [height, width];
    if (!width || !height) return null;

    const scales = [1];
    if (recipe.width > 0) scales.push(recipe.width / width);
    if (recipe.height > 0) scales.push(recipe.height / height);
    const scale = Math.min(...scales);
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    };
  } catch {
    return null;
  }
}

async function shouldApplyVersionedWatermark(
  ref: MediaReference,
  variant: keyof typeof IMAGE_VARIANT_RECIPES
) {
  const dimensions = await readDerivedDimensions(ref, variant);
  if (!dimensions) {
    throw new Error(`Unable to determine derived media dimensions: ${ref.sourcePath}`);
  }
  return (
    dimensions.width >= 240 &&
    dimensions.height >= 160 &&
    dimensions.width * dimensions.height >= 80000
  );
}

function meetsVersionedWatermarkThreshold(dimensions: DerivedDimensions) {
  return (
    dimensions.width >= 240 &&
    dimensions.height >= 160 &&
    dimensions.width * dimensions.height >= 80000
  );
}

function getImagorBaseUrl() {
  return (process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL || "http://imagorvideo:8000").replace(
    /\/+$/u,
    ""
  );
}

function getInternalSourceBaseUrl(request: Request) {
  const configured = process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/u, "");
  }
  return new URL(request.url).origin.replace(/\/+$/u, "");
}

function getConfiguredInternalSourceHost() {
  const configured = process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL?.trim();
  if (!configured) return null;
  try {
    return new URL(configured).host.toLowerCase();
  } catch {
    return null;
  }
}

const INTERNAL_SOURCE_TOKEN_PARAM = "source-token";

function getInternalSourceSecret() {
  return process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_SECRET?.trim() || null;
}

function appendInternalSourceSecret(url: string) {
  const secret = getInternalSourceSecret();
  if (!secret) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}${INTERNAL_SOURCE_TOKEN_PARAM}=${encodeURIComponent(secret)}`;
}

function encodeImagorSourceUrl(url: string) {
  return url.includes("?") ? `b64:${Buffer.from(url).toString("base64url")}` : url;
}

function redactInternalSourceSecret(value: string) {
  const redactQuery = (input: string) =>
    input.replace(/([?&]source-token=)[^&/]+/gu, "$1[redacted]");
  const redacted = redactQuery(value);
  return redacted.replace(/b64:([A-Za-z0-9_-]+)/gu, (segment, encoded: string) => {
    try {
      const decoded = Buffer.from(encoded, "base64url").toString("utf8");
      const redactedDecoded = redactQuery(decoded);
      return redactedDecoded === decoded
        ? segment
        : `b64:${Buffer.from(redactedDecoded).toString("base64url")}`;
    } catch {
      return segment;
    }
  });
}

function isAllowedInternalSourceRequest(request: Request) {
  const requestUrl = new URL(request.url);
  const configuredHost = getConfiguredInternalSourceHost();
  if (!configuredHost) {
    return false;
  }
  if (requestUrl.host.toLowerCase() !== configuredHost) {
    return false;
  }

  const secret = getInternalSourceSecret();
  if (secret) {
    return requestUrl.searchParams.get(INTERNAL_SOURCE_TOKEN_PARAM) === secret;
  }

  return process.env.NODE_ENV !== "production";
}

function getImagorSignerType() {
  const raw = (
    process.env.PUBLIC_MEDIA_IMAGOR_SIGNER_TYPE ||
    process.env.IMAGOR_SIGNER_TYPE ||
    "sha1"
  )
    .trim()
    .toLowerCase();
  return raw === "sha256" || raw === "sha512" ? raw : "sha1";
}

function getImagorSignerTruncate() {
  const raw = Number(
    process.env.PUBLIC_MEDIA_IMAGOR_SIGNER_TRUNCATE || process.env.IMAGOR_SIGNER_TRUNCATE || ""
  );
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : null;
}

function signImagorPath(path: string) {
  const secret =
    process.env.PUBLIC_MEDIA_IMAGOR_SECRET?.trim() || process.env.IMAGOR_SECRET?.trim();
  if (!secret) {
    return `unsafe/${path}`;
  }

  const algorithm = getImagorSignerType();
  let digest = createHmac(algorithm, secret)
    .update(path)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  const truncate = getImagorSignerTruncate();
  if (truncate) {
    digest = digest.slice(0, truncate);
  }
  return `${digest}/${path}`;
}

function encodeImagorFilterString(value: string) {
  return `b64:${Buffer.from(value).toString("base64url")}`;
}

function buildImagorSourceUrl(request: Request, context: PublicMediaContext, ref: MediaReference) {
  return encodeImagorSourceUrl(
    appendInternalSourceSecret(
      `${getInternalSourceBaseUrl(request)}${buildInternalAssetSourcePath({
        kind: context.kind,
        slug: context.slug,
        mediaHash: ref.hash,
        scope: context.assetScope,
        sha256: ref.sha256,
      })}`
    )
  );
}

function getImagorFrameFilters(
  ref: MediaReference,
  variant: Exclude<keyof typeof VARIANT_RECIPES, "play">
) {
  if (ref.kind === "video") return ["frame(0)"];
  if (ref.kind === "gif" && variant !== "content" && variant !== "full") {
    return ["frame(0)"];
  }
  return [];
}

function getWatermarkComposition(renderId: PublicMediaRenderId) {
  return renderId.startsWith("wm-a-") ? ("a" as const) : ("b" as const);
}

function getWatermarkVersion(renderId: PublicMediaRenderId) {
  return renderId.endsWith("-v5")
    ? ("v5" as const)
    : renderId.endsWith("-v4")
      ? ("v4" as const)
      : renderId.endsWith("-v3")
        ? ("v3" as const)
        : renderId.endsWith("-v2")
          ? ("v2" as const)
          : ("v1" as const);
}

function getWatermarkMargin(dimensions: DerivedDimensions) {
  return Math.max(1, Math.round(dimensions.width * 0.02));
}

function getWatermarkWidth(dimensions: DerivedDimensions, composition: "a" | "b") {
  return Math.max(1, Math.round(dimensions.width * (composition === "a" ? 0.07 : 0.18)));
}

async function readWatermarkSvg(asset: string) {
  return readFile(`${process.cwd()}/public/${asset}`, "utf8");
}

async function scoreLocalWatermarkFrames(params: {
  ref: MediaReference;
  variant: keyof typeof IMAGE_VARIANT_RECIPES;
  dimensions: DerivedDimensions;
  mask: WatermarkMask;
  signal: AbortSignal;
}) {
  const source = await resolveMediaSource(params.ref);
  const input = source.path;
  const animated =
    params.ref.kind === "gif" && (params.variant === "content" || params.variant === "full");
  const metadata = await sharp(input, {
    animated,
    limitInputPixels: false,
  }).metadata();
  const pageCount = animated ? Math.max(1, metadata.pages ?? 1) : 1;
  const margin = getWatermarkMargin(params.dimensions);
  const left = Math.max(0, params.dimensions.width - margin - params.mask.width);
  const top = Math.max(0, params.dimensions.height - margin - params.mask.height);
  const scores = createWatermarkInkScores();

  for (let page = 0; page < pageCount; page += 1) {
    if (params.signal.aborted) throw new Error("watermark analysis aborted");
    const result = await sharp(input, {
      animated,
      page,
      pages: 1,
      limitInputPixels: false,
    })
      .rotate()
      .resize({
        width: params.dimensions.width,
        height: params.dimensions.height,
        fit: "inside",
        withoutEnlargement: true,
      })
      .extract({ left, top, width: params.mask.width, height: params.mask.height })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    accumulateWatermarkInkScore(
      scores,
      {
        data: result.data,
        width: result.info.width,
        height: result.info.height,
        delayMs: animated ? Math.max(1, metadata.delay?.[page] ?? 100) : 100,
      },
      params.mask
    );
  }
  return scores;
}

const MAX_VIDEO_ANALYSIS_BYTES = 20 * 1024 * 1024;

async function readResponseBodyWithinLimit(response: Response, signal: AbortSignal) {
  const contentLength = Number(response.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_VIDEO_ANALYSIS_BYTES) {
    throw new Error("video watermark analysis response is too large");
  }

  if (!response.body) {
    const body = Buffer.from(await response.arrayBuffer());
    if (body.byteLength > MAX_VIDEO_ANALYSIS_BYTES) {
      throw new Error("video watermark analysis response is too large");
    }
    return body;
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal.aborted) throw new Error("watermark analysis aborted");
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_VIDEO_ANALYSIS_BYTES) {
        await reader
          .cancel("video watermark analysis response is too large")
          .catch(() => undefined);
        throw new Error("video watermark analysis response is too large");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

async function scoreVideoWatermarkFrame(params: {
  request: Request;
  context: PublicMediaContext;
  ref: MediaReference;
  variant: keyof typeof IMAGE_VARIANT_RECIPES;
  dimensions: DerivedDimensions;
  mask: WatermarkMask;
  signal: AbortSignal;
}) {
  const recipe = IMAGE_VARIANT_RECIPES[params.variant];
  const sourceUrl = buildImagorSourceUrl(params.request, params.context, params.ref);
  const path = `fit-in/${recipe.width}x${recipe.height}/filters:frame(0):format(png)/${sourceUrl}`;
  const response = await fetch(`${getImagorBaseUrl()}/${signImagorPath(path)}`, {
    headers: { accept: "image/png" },
    signal: params.signal,
  });
  if (!response.ok) throw new Error(`video watermark analysis returned HTTP ${response.status}`);
  const body = await readResponseBodyWithinLimit(response, params.signal);
  const margin = getWatermarkMargin(params.dimensions);
  const result = await sharp(body)
    .resize({ width: params.dimensions.width, height: params.dimensions.height, fit: "inside" })
    .extract({
      left: Math.max(0, params.dimensions.width - margin - params.mask.width),
      top: Math.max(0, params.dimensions.height - margin - params.mask.height),
      width: params.mask.width,
      height: params.mask.height,
    })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const scores = createWatermarkInkScores();
  accumulateWatermarkInkScore(
    scores,
    {
      data: result.data,
      width: result.info.width,
      height: result.info.height,
      delayMs: 100,
    },
    params.mask
  );
  return scores;
}

async function chooseAdaptiveWatermarkInk(params: {
  request: Request;
  context: PublicMediaContext;
  ref: MediaReference;
  variant: keyof typeof IMAGE_VARIANT_RECIPES;
  dimensions: DerivedDimensions;
  renderId: PublicMediaRenderId;
}) {
  const composition = getWatermarkComposition(params.renderId);
  const version = getWatermarkVersion(params.renderId);
  const info = await mediaSourceStat(params.ref);
  const key = watermarkCacheKey({
    sourcePath: params.ref.sourcePath,
    size: info.size,
    mtimeMs: info.mtime.getTime(),
    ctimeMs: info.ctime.getTime(),
    variant: params.variant,
    composition,
    version,
  });
  return getCachedWatermarkInk(key, async (signal) => {
    const lightAsset = watermarkAssetName(composition, version, "light");
    const svg = await readWatermarkSvg(lightAsset);
    const mask = await renderWatermarkMask(svg, getWatermarkWidth(params.dimensions, composition));
    const scores: WatermarkInkScores =
      params.ref.kind === "video"
        ? await scoreVideoWatermarkFrame({ ...params, mask, signal })
        : await scoreLocalWatermarkFrames({ ...params, mask, signal });
    return chooseWatermarkInkFromScores(scores);
  });
}

async function getWatermarkPlan(params: {
  request: Request;
  context: PublicMediaContext;
  ref: MediaReference;
  variant: keyof typeof IMAGE_VARIANT_RECIPES;
  dimensions: DerivedDimensions;
  renderId: PublicMediaRenderId;
}): Promise<WatermarkPlan> {
  const composition = getWatermarkComposition(params.renderId);
  const version = getWatermarkVersion(params.renderId);
  const ink: WatermarkInk =
    version === "v3" || version === "v4" || version === "v5"
      ? await chooseAdaptiveWatermarkInk(params)
      : "light";
  return createWatermarkPlan({ composition, version, ink, dimensions: params.dimensions });
}

async function readImagorDerivedDimensions(params: {
  request: Request;
  context: PublicMediaContext;
  ref: MediaReference;
  variant: Exclude<keyof typeof VARIANT_RECIPES, "play">;
}): Promise<DerivedDimensions | null> {
  const recipe = IMAGE_VARIANT_RECIPES[params.variant];
  if (recipe.width <= 0) return null;
  const frameFilters = getImagorFrameFilters(params.ref, params.variant);
  const filterSegment = frameFilters.length > 0 ? `/filters:${frameFilters.join(":")}` : "";
  const path = `meta/fit-in/${recipe.width}x${recipe.height}${filterSegment}/${buildImagorSourceUrl(
    params.request,
    params.context,
    params.ref
  )}`;
  const response = await fetch(`${getImagorBaseUrl()}/${signImagorPath(path)}`, {
    method: "GET",
    headers: { accept: "application/json" },
  });
  if (!response.ok) return null;
  const payload = (await response.json().catch(() => null)) as {
    width?: number;
    height?: number;
  } | null;
  const width = Number(payload?.width);
  const height = Number(payload?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { width: Math.round(width), height: Math.round(height) };
}

async function getWatermarkFilter(
  request: Request,
  context: PublicMediaContext,
  ref: MediaReference,
  variant: keyof typeof IMAGE_VARIANT_RECIPES,
  renderId?: PublicMediaRenderId,
  dimensions?: DerivedDimensions
) {
  if (!renderId) {
    const watermarkUrl = `${getInternalSourceBaseUrl(request)}/watermark-ivanli.svg`;
    return `watermark(${encodeImagorFilterString(watermarkUrl)},-24,-24,18,22,22)`;
  }

  if (!dimensions) {
    throw new Error(`Missing derived dimensions for versioned watermark: ${renderId}`);
  }
  const plan = await getWatermarkPlan({ request, context, ref, variant, dimensions, renderId });
  const watermarkUrl = `${getInternalSourceBaseUrl(request)}/${plan.asset}`;
  // Versioned filters keep the historical v1 expression and use explicit bounds
  // Versioned filters keep the historical v1 expression and use explicit bounds
  // for v2+; v5 uses a compact A canvas so deployed Imagor renderers cannot
  // interpret the SVG's intrinsic canvas as a full-size watermark.
  return plan.heightRatio === null
    ? `watermark(${encodeImagorFilterString(watermarkUrl)},-${plan.margin},-${plan.margin},36,${plan.widthRatio * 100})`
    : `watermark(${encodeImagorFilterString(watermarkUrl)},-${plan.margin},-${plan.margin},36,${plan.widthRatio * 100},${plan.heightRatio})`;
}

async function buildImagorPath(params: {
  request: Request;
  context: PublicMediaContext;
  ref: MediaReference;
  variant: Exclude<keyof typeof VARIANT_RECIPES, "play">;
  ext: string;
  renderId?: PublicMediaRenderId;
}) {
  const recipe = IMAGE_VARIANT_RECIPES[params.variant];
  const format =
    normalizePublicMediaExt(params.ext) ||
    pickPublicMediaExt(params.ref.kind, params.ref.sourcePath, params.variant);
  const sourceUrl = buildImagorSourceUrl(params.request, params.context, params.ref);

  const filters: string[] = getImagorFrameFilters(params.ref, params.variant);
  filters.push(`format(${format})`);
  if (params.renderId) {
    // Explicit render IDs are source/presentation candidates. List cards stay clean by omitting
    // the render ID; an explicit watermark candidate must keep its requested watermark.
    const dimensions = await readDerivedDimensions(params.ref, params.variant, {
      request: params.request,
      context: params.context,
    });
    if (!dimensions) {
      throw new Error(`Unable to determine derived media dimensions: ${params.ref.sourcePath}`);
    }
    if (meetsVersionedWatermarkThreshold(dimensions)) {
      filters.push(
        await getWatermarkFilter(
          params.request,
          params.context,
          params.ref,
          params.variant,
          params.renderId,
          dimensions
        )
      );
    }
  } else if (
    !isUnwatermarkedPublicMediaVariant(
      params.ref.role,
      params.variant,
      params.context.assetScope
    ) &&
    (await shouldApplyLegacyWatermark(params.ref, params.variant))
  ) {
    filters.push(
      await getWatermarkFilter(params.request, params.context, params.ref, params.variant)
    );
  }
  filters.push("strip_exif()");

  const resizeSegment = `fit-in/${recipe.width}x${recipe.height}`;
  const filterSegment = filters.length > 0 ? `/filters:${filters.join(":")}` : "";
  return `${resizeSegment}${filterSegment}/${sourceUrl}`;
}

function forwardProxyHeaders(upstream: Response, cacheControl: string) {
  const headers = new Headers();
  const allow = [
    "cache-control",
    "content-type",
    "content-length",
    "etag",
    "last-modified",
    "accept-ranges",
    "content-range",
  ];
  for (const key of allow) {
    const value = upstream.headers.get(key);
    if (value) headers.set(key, value);
  }
  headers.set("cache-control", cacheControl);
  return headers;
}

function createRangeResponseHeaders(params: {
  mimeType: string;
  size: number;
  lastModified: Date;
  start?: number;
  end?: number;
  partial: boolean;
  etag?: string;
  cacheControl?: string;
}) {
  const headers = new Headers({
    "content-type": params.mimeType,
    "accept-ranges": "bytes",
    "last-modified": params.lastModified.toUTCString(),
    "cache-control": params.cacheControl ?? "public, max-age=31536000, immutable",
  });

  const contentLength =
    params.partial && params.start !== undefined && params.end !== undefined
      ? params.end - params.start + 1
      : params.size;
  headers.set("content-length", String(contentLength));
  if (params.partial && params.start !== undefined && params.end !== undefined) {
    headers.set("content-range", `bytes ${params.start}-${params.end}/${params.size}`);
  }
  if (params.etag) headers.set("etag", params.etag);
  return headers;
}

function parseRangeHeader(rangeHeader: string | null, size: number) {
  if (!rangeHeader?.startsWith("bytes=")) return null;
  const [startRaw, endRaw] = rangeHeader.replace(/^bytes=/u, "").split("-", 2);
  const start = startRaw ? Number(startRaw) : 0;
  const end = endRaw ? Number(endRaw) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || end >= size) {
    return null;
  }
  return { start, end };
}

function matchesEtag(header: string | null, etag: string) {
  if (!header) return false;
  return header
    .split(",")
    .map((value) => value.trim().replace(/^W\//u, ""))
    .some((value) => value === etag || value === "*");
}

async function streamLocalMediaFile(request: Request, ref: MediaReference) {
  const requestedVersion = new URL(request.url).searchParams.get("v");
  const versioned = Boolean(ref.sha256 && requestedVersion === ref.sha256.slice(0, 12));
  if (ref.sha256) {
    const record = readContentFileRecord(ref.sha256);
    if (!record) return new Response("Not Found", { status: 404 });
    let absolute: string;
    try {
      absolute = contentStoragePath(record.storageKey, record.storageClass);
    } catch {
      return new Response("Not Found", { status: 404 });
    }
    const info = await stat(absolute).catch(() => null);
    if (!info?.isFile()) return new Response("Not Found", { status: 404 });
    const size = record.bytes > 0 ? record.bytes : info.size;
    const range = parseRangeHeader(request.headers.get("range"), size);
    const etag = `"${record.sha256}"`;
    const cacheControl = versioned
      ? "public, max-age=31536000, immutable"
      : "public, max-age=0, must-revalidate";
    if (!range && matchesEtag(request.headers.get("if-none-match"), etag))
      return new Response(null, {
        status: 304,
        headers: {
          etag,
          "cache-control": cacheControl,
          "last-modified": new Date(record.createdAt).toUTCString(),
        },
      });
    const headers = createRangeResponseHeaders({
      mimeType: record.mime ?? ref.mimeType,
      size,
      lastModified: new Date(record.createdAt),
      start: range?.start,
      end: range?.end,
      partial: Boolean(range),
      etag,
      cacheControl,
    });
    if (request.method === "HEAD")
      return new Response(null, { status: range ? 206 : 200, headers });
    const file = Bun.file(absolute);
    const body = range ? file.slice(range.start, range.end + 1) : file;
    return new Response(body, { status: range ? 206 : 200, headers });
  }

  if (!isLocalContentEnabled()) {
    return Response.json({ error: "Local content source is disabled" }, { status: 503 });
  }

  const absolutePath = getLocalPath(ref.sourcePath);
  const info = await stat(absolutePath);
  const file = Bun.file(absolutePath);
  const range = parseRangeHeader(request.headers.get("range"), info.size);
  const cacheControl = "public, max-age=0, must-revalidate";

  if (request.method === "HEAD") {
    return new Response(null, {
      status: range ? 206 : 200,
      headers: createRangeResponseHeaders({
        mimeType: ref.mimeType,
        size: info.size,
        lastModified: info.mtime,
        start: range?.start,
        end: range?.end,
        partial: Boolean(range),
        cacheControl,
      }),
    });
  }

  const body =
    range && range.start !== undefined && range.end !== undefined
      ? file.slice(range.start, range.end + 1)
      : file;

  return new Response(body, {
    status: range ? 206 : 200,
    headers: createRangeResponseHeaders({
      mimeType: ref.mimeType,
      size: info.size,
      lastModified: info.mtime,
      start: range?.start,
      end: range?.end,
      partial: Boolean(range),
      cacheControl,
    }),
  });
}

async function renderLocalMediaVariant(
  request: Request,
  resolved: NonNullable<Awaited<ReturnType<typeof resolveMediaReferenceFromRequest>>>,
  params: {
    variant: Exclude<keyof typeof VARIANT_RECIPES, "play">;
    ext: string;
    renderId?: PublicMediaRenderId;
    cacheControl: string;
  }
) {
  if (resolved.ref.kind === "video") return null;
  let source: ResolvedMediaSource;
  try {
    source = await resolveMediaSource(resolved.ref);
  } catch {
    return null;
  }
  const input = source.path;

  const recipe = IMAGE_VARIANT_RECIPES[params.variant];
  const format = normalizePublicMediaExt(params.ext) || "webp";
  const animated =
    resolved.ref.kind === "gif" && (params.variant === "content" || params.variant === "full");
  const sourceMetadata = animated
    ? await sharp(input, {
        animated: true,
        limitInputPixels: false,
      }).metadata()
    : null;
  const animationOptions = animated
    ? {
        loop: sourceMetadata?.loop ?? 0,
        delay: sourceMetadata?.delay?.length ? sourceMetadata.delay : 100,
      }
    : undefined;
  let pipeline = sharp(input, {
    animated,
    limitInputPixels: false,
  })
    .rotate()
    .resize({
      width: recipe.width || undefined,
      height: recipe.height || undefined,
      fit: "inside",
      withoutEnlargement: true,
    });

  if (params.renderId && (await shouldApplyVersionedWatermark(resolved.ref, params.variant))) {
    const dimensions = await readDerivedDimensions(resolved.ref, params.variant);
    if (!dimensions) throw new Error("Unable to determine local derivative dimensions");
    const plan = await getWatermarkPlan({
      request,
      context: resolved.context,
      ref: resolved.ref,
      variant: params.variant,
      dimensions,
      renderId: params.renderId,
    });
    const watermarkSvg = await readWatermarkSvg(plan.asset);
    const overlayResult = await sharp(
      Buffer.from(watermarkSvg.replace("<svg ", `<svg opacity="${plan.opacity}" `))
    )
      .resize({ width: plan.width, fit: "inside" })
      .png()
      .toBuffer({ resolveWithObject: true });
    const overlayFrame = await sharp({
      create: {
        width: dimensions.width,
        height: dimensions.height,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: overlayResult.data,
          left: Math.max(0, dimensions.width - plan.width - plan.margin),
          top: Math.max(0, dimensions.height - plan.margin - overlayResult.info.height),
          blend: "over",
        },
      ])
      .png()
      .toBuffer();
    // Sharp composites a one-page overlay onto only the first animation frame, so repeat the
    // transparent frame canvas through the stacked animation before compositing.
    const overlayFramePixels = await sharp(overlayFrame).ensureAlpha().raw().toBuffer();
    const frameCount = animated ? Math.max(1, sourceMetadata?.pages ?? 1) : 1;
    const overlayPixels = Buffer.alloc(overlayFramePixels.byteLength * frameCount);
    for (let page = 0; page < frameCount; page += 1) {
      overlayFramePixels.copy(overlayPixels, page * overlayFramePixels.byteLength);
    }
    const overlayInput = await sharp(overlayPixels, {
      raw: {
        width: dimensions.width,
        height: dimensions.height * frameCount,
        channels: 4,
        pageHeight: dimensions.height,
      },
    })
      .png()
      .toBuffer();
    pipeline = pipeline.composite([
      {
        input: overlayInput,
        left: 0,
        top: 0,
        blend: "over",
      },
    ]);
  }

  switch (format) {
    case "avif":
      pipeline = pipeline.avif();
      break;
    case "jpg":
    case "jpeg":
      pipeline = pipeline.jpeg();
      break;
    case "png":
      pipeline = pipeline.png();
      break;
    case "gif":
      pipeline = pipeline.gif({ ...animationOptions, progressive: false });
      break;
    default:
      pipeline = pipeline.webp(animated ? { ...animationOptions, effort: 4 } : undefined);
      break;
  }

  const body = await pipeline.toBuffer();
  return new Response(request.method === "HEAD" ? null : body, {
    status: 200,
    headers: {
      "cache-control": params.cacheControl,
      "content-length": String(body.byteLength),
      "content-type": inferPublicMediaMimeType(`asset.${format}`),
    },
  });
}

function createMediaProcessorUnavailableResponse(request: Request) {
  const headers = new Headers({
    "cache-control": "no-store",
  });
  if (request.method === "HEAD") {
    return new Response(null, {
      status: 502,
      statusText: "Bad Gateway",
      headers,
    });
  }
  return Response.json(
    { error: "Public media processor unavailable" },
    {
      status: 502,
      headers,
    }
  );
}

async function loadContentRows(
  kind: PublicContentKind,
  slug: string,
  internalOnly = false,
  includePrivate = false
) {
  await initializeDB();
  const rows = await db
    .select()
    .from(posts)
    .where(and(eq(posts.slug, slug), eq(posts.type, kind)));

  if (internalOnly || includePrivate) return rows;
  if (!rows.length) return [];

  return rows.filter((row) => row.public && !row.draft);
}

async function resolveMediaReferenceFromRequest(
  request: Request,
  params: { kind: PublicContentKind; slug: string; mediaHash: string },
  internalOnly = false,
  assetScope?: PublicMediaAssetScope,
  includePrivate = false
) {
  const scope =
    assetScope ??
    (new URL(request.url).searchParams.get("scope") === "admin-preview"
      ? "admin-preview"
      : "public");
  const rows = await loadContentRows(params.kind, params.slug, internalOnly, includePrivate);
  for (const row of rows) {
    const normalizedRow = normalizeAdminPreviewRow(params.kind, row, scope);
    const ref = buildContentMediaReferences(params.kind, normalizedRow).find(
      (item) => item.hash === params.mediaHash
    );
    if (!ref) continue;
    return {
      row: normalizedRow,
      ref,
      context: {
        kind: params.kind,
        slug: normalizedRow.slug,
        filePath: getCanonicalFilePath(normalizedRow),
        assetScope: scope,
      } satisfies PublicMediaContext,
    };
  }
  return null;
}

async function proxyResolvedMediaVariant(
  request: Request,
  resolved: Awaited<ReturnType<typeof resolveMediaReferenceFromRequest>>,
  params: {
    variant: PublicMediaVariant;
    ext: string;
    renderId?: PublicMediaRenderId;
    allowOriginalFallback?: boolean;
  }
) {
  if (!resolved) {
    return new Response("Not Found", { status: 404 });
  }

  const requestedVersion = new URL(request.url).searchParams.get("v");
  const versioned = Boolean(
    resolved.ref.sha256 && requestedVersion === resolved.ref.sha256.slice(0, 12)
  );
  const cacheControl = versioned
    ? "public, max-age=31536000, immutable"
    : "public, max-age=0, must-revalidate";

  if (params.variant === "play") {
    if (resolved.ref.kind !== "video") {
      return new Response("Not Found", { status: 404 });
    }
    return streamLocalMediaFile(request, resolved.ref);
  }

  if (process.env.WEB_DEMO_BUILD === "true") {
    const localFallback = await renderLocalMediaVariant(request, resolved, {
      variant: params.variant as Exclude<keyof typeof VARIANT_RECIPES, "play">,
      ext: params.ext,
      renderId: params.renderId,
      cacheControl,
    });
    if (localFallback) return localFallback;
  }

  let imagorPath: string;
  try {
    imagorPath = await buildImagorPath({
      request,
      context: resolved.context,
      ref: resolved.ref,
      variant: params.variant,
      ext: params.ext,
      renderId: params.renderId,
    });
  } catch (error) {
    console.error("[public-media] unable to determine derived media dimensions:", {
      sourcePath: resolved.ref.sourcePath,
      error,
    });
    return createMediaProcessorUnavailableResponse(request);
  }
  const imagorUrl = `${getImagorBaseUrl()}/${signImagorPath(imagorPath)}`;
  let upstream: Response;
  try {
    upstream = await fetch(imagorUrl, {
      method: request.method,
      headers: new Headers({
        accept: request.headers.get("accept") || "*/*",
        ...(request.headers.get("if-none-match")
          ? { "if-none-match": request.headers.get("if-none-match") as string }
          : {}),
        ...(request.headers.get("if-modified-since")
          ? { "if-modified-since": request.headers.get("if-modified-since") as string }
          : {}),
      }),
      redirect: "manual",
    });
  } catch (error) {
    console.error("[public-media] imagor fetch failed:", {
      imagorUrl: redactInternalSourceSecret(imagorUrl),
      error,
    });
    if (params.allowOriginalFallback) {
      return streamLocalMediaFile(request, resolved.ref);
    }
    return createMediaProcessorUnavailableResponse(request);
  }

  if (upstream.status >= 500 && params.allowOriginalFallback) {
    return streamLocalMediaFile(request, resolved.ref);
  }

  if (upstream.status === 422) {
    const errorBody = await upstream
      .clone()
      .text()
      .catch(() => "");
    if (errorBody.includes("maximum resolution exceeded")) {
      try {
        const fallback = await renderLocalMediaVariant(request, resolved, {
          variant: params.variant as Exclude<keyof typeof VARIANT_RECIPES, "play">,
          ext: params.ext,
          renderId: params.renderId,
          cacheControl,
        });
        if (fallback) return fallback;
      } catch (error) {
        console.error("[public-media] local derivative fallback failed:", {
          sourcePath: resolved.ref.sourcePath,
          error,
        });
      }
    }
  }

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: forwardProxyHeaders(
      upstream,
      upstream.ok || upstream.status === 304 ? cacheControl : "no-store"
    ),
  });
}

export async function handlePublicAssetFacadeRequest(
  request: Request,
  params: {
    kind: string;
    slug: string;
    mediaHash: string;
    renderId?: string;
    variant: string;
    ext: string;
  }
) {
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    !isPublicContentKind(params.kind)
  ) {
    return new Response("Not Found", { status: 404 });
  }
  if (!isPublicMediaVariant(params.variant)) {
    return new Response("Not Found", { status: 404 });
  }
  if (params.variant === "play" && params.renderId) {
    return new Response("Not Found", { status: 404 });
  }
  if (params.renderId && !isPublicMediaRenderId(params.renderId)) {
    return new Response("Not Found", { status: 404 });
  }

  const resolved = await resolveMediaReferenceFromRequest(request, {
    kind: params.kind,
    slug: params.slug,
    mediaHash: params.mediaHash,
  });
  return proxyResolvedMediaVariant(request, resolved, {
    ...params,
    variant: params.variant as PublicMediaVariant,
    renderId: params.renderId as PublicMediaRenderId | undefined,
  });
}

export async function handleAdminPreviewAssetRequest(
  request: Request,
  params: {
    kind: string;
    slug: string;
    mediaHash: string;
    renderId?: string;
    variant: string;
    ext: string;
  }
) {
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    !isPublicContentKind(params.kind)
  ) {
    return new Response("Not Found", { status: 404 });
  }
  if (!isPublicMediaVariant(params.variant)) {
    return new Response("Not Found", { status: 404 });
  }
  if (params.variant === "play" && params.renderId) {
    return new Response("Not Found", { status: 404 });
  }
  if (params.renderId && !isPublicMediaRenderId(params.renderId)) {
    return new Response("Not Found", { status: 404 });
  }

  const auth = await extractAuthFromRequest(request);
  if (!auth.user) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (!auth.isAdmin) {
    return new Response("Forbidden", { status: 403 });
  }

  const resolved = await resolveMediaReferenceFromRequest(
    request,
    {
      kind: params.kind,
      slug: params.slug,
      mediaHash: params.mediaHash,
    },
    false,
    "admin-preview",
    true
  );
  return proxyResolvedMediaVariant(request, resolved, {
    ...params,
    variant: params.variant as PublicMediaVariant,
    renderId: params.renderId as PublicMediaRenderId | undefined,
    allowOriginalFallback: true,
  });
}

export async function handleInternalAssetSourceRequest(
  request: Request,
  params: { kind: string; slug: string; mediaHash: string }
) {
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    !isPublicContentKind(params.kind) ||
    !isAllowedInternalSourceRequest(request)
  ) {
    return new Response("Not Found", { status: 404 });
  }

  const resolved = await resolveMediaReferenceFromRequest(
    request,
    {
      kind: params.kind,
      slug: params.slug,
      mediaHash: params.mediaHash,
    },
    true
  );
  if (!resolved) {
    return new Response("Not Found", { status: 404 });
  }

  return streamLocalMediaFile(request, resolved.ref);
}
