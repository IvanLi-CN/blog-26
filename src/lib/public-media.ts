import { resolveImagePath } from "@/lib/image-utils";
import { toPublicAssetUrl } from "@/lib/public-runtime-url";

export const PUBLIC_CONTENT_KINDS = ["post", "memo"] as const;
export const PUBLIC_MEDIA_ASSET_SCOPES = ["public", "admin-preview"] as const;
export const PUBLIC_MEDIA_VARIANTS = [
  "card",
  "cover",
  "content",
  "full",
  "social",
  "poster",
  "play",
] as const;
export const PUBLIC_MEDIA_RENDER_IDS = [
  "wm-a-v1",
  "wm-b-v1",
  "wm-a-v2",
  "wm-b-v2",
  "wm-a-v3",
  "wm-b-v3",
  "wm-a-v4",
  "wm-b-v4",
  "wm-a-v5",
  "wm-b-v5",
] as const;
export const PUBLIC_MEDIA_ROLES = ["cover", "content", "attachment", "playback"] as const;

export type PublicContentKind = (typeof PUBLIC_CONTENT_KINDS)[number];
export type PublicMediaAssetScope = (typeof PUBLIC_MEDIA_ASSET_SCOPES)[number];
export type PublicMediaVariant = (typeof PUBLIC_MEDIA_VARIANTS)[number];
export type PublicMediaRenderId = (typeof PUBLIC_MEDIA_RENDER_IDS)[number];
export type PublicMediaRole = (typeof PUBLIC_MEDIA_ROLES)[number];
export type PublicMediaKind = "image" | "gif" | "video";
export type PublicMediaWatermarkVersion = "v2" | "v3" | "v4" | "v5";

export interface PublicMediaContext {
  kind: PublicContentKind;
  slug: string;
  filePath: string;
  assetScope?: PublicMediaAssetScope;
  /** Pinned sha256 by normalized source path, when the caller has the manifest index. */
  pinnedShaByPath?: ReadonlyMap<string, string | null>;
  /** Whether the bound snapshot provides complete responsive watermark candidates. */
  supportsResponsiveWatermark?: boolean;
  /** The candidate version carried by a complete bound snapshot. */
  watermarkRenderVersion?: PublicMediaWatermarkVersion;
}

export interface PublicMediaSourceDescriptor {
  variant: PublicMediaVariant;
  format: string;
  url: string;
  mimeType: string;
}

export interface PublicMediaPresentations {
  a: string;
  b: string;
}

export interface PublicMediaItem {
  hash: string;
  sha256?: string | null;
  kind: PublicMediaKind;
  role: PublicMediaRole;
  alt: string | null;
  sourcePath: string;
  variants: Partial<Record<PublicMediaVariant, string>>;
  presentations?: Partial<Record<Exclude<PublicMediaVariant, "play">, PublicMediaPresentations>>;
  poster: string | null;
  playback: string | null;
  sources: PublicMediaSourceDescriptor[];
}

export interface PublicMediaCollection {
  primary: PublicMediaItem | null;
  cover: PublicMediaItem | null;
  content: PublicMediaItem[];
  attachments: PublicMediaItem[];
}

export function createEmptyPublicMediaCollection(): PublicMediaCollection {
  return {
    primary: null,
    cover: null,
    content: [],
    attachments: [],
  };
}

const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "m4v", "webm", "ogv"]);
const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "avif", "bmp", "svg", "ico"]);
const GIF_EXTENSIONS = new Set(["gif"]);
const FILES_API_PREFIX = "/api/files/";
const PUBLIC_ASSETS_PREFIX = "/api/public/assets/";
const ADMIN_PREVIEW_ASSETS_PREFIX = "/api/admin/preview/assets/";
const STATIC_PUBLIC_ASSETS_PREFIX = "/_content/assets/";
const PUBLIC_MEDIA_V4_PATH_RE =
  /((?:\/api\/public\/assets|\/_content\/assets)\/(?:post|memo)\/[^/?#"'<>]+\/[^/?#"'<>]+\/)wm-([ab])-v4(?=\/)/gu;
const PUBLIC_MEDIA_RENDER_PATH_RE =
  /((?:\/api\/(?:public|admin\/preview)\/assets|\/_content\/assets)\/(?:post|memo)\/[^/?#"'<>]+\/[^/?#"'<>]+)\/wm-[ab]-v[1-5](?=\/)/gu;
const INLINE_MARKDOWN_LINK_RE =
  /(!?\[[^\]\n]*\]\()(\s*)(<[^>\n]+>|(?:[^\s()\\]+|\\.|\([^()\n]*\))+)([^)]*)(\))/g;

function normalizePathSeparators(value: string) {
  return value.replace(/\\/g, "/").replace(/\/+/g, "/");
}

function trimAngleBrackets(value: string) {
  return value.trim().replace(/^<([^>]+)>$/u, "$1");
}

function stripQueryAndHash(value: string) {
  return value.replace(/[?#].*$/u, "");
}

function unwrapFilesApiPath(value: string) {
  if (!value.startsWith(FILES_API_PREFIX)) return value;
  const rest = value.slice(FILES_API_PREFIX.length);
  const slashIndex = rest.indexOf("/");
  if (slashIndex === -1) return null;
  return `/${rest.slice(slashIndex + 1)}`;
}

function decodePathSegments(value: string) {
  const decodedSegments: string[] = [];
  for (const segment of value.split("/")) {
    if (/%2f|%5c/i.test(segment)) {
      return null;
    }
    let decodedSegment = segment;
    try {
      decodedSegment = decodeURIComponent(segment);
    } catch {
      decodedSegment = segment;
    }
    if (
      (decodedSegment === "." || decodedSegment === "..") &&
      segment !== "." &&
      segment !== ".."
    ) {
      return null;
    }
    decodedSegments.push(decodedSegment);
  }
  return decodedSegments.join("/");
}

function resolvePathSegments(baseSegments: string[], pathSegments: string[]) {
  const resolved = [...baseSegments];
  for (const segment of pathSegments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (resolved.length === 0) {
        return null;
      }
      resolved.pop();
      continue;
    }
    resolved.push(segment);
  }
  return resolved.join("/");
}

function splitExtension(value: string) {
  const normalized = stripQueryAndHash(value).toLowerCase();
  const lastSegment = normalized.split("/").pop() || "";
  const dot = lastSegment.lastIndexOf(".");
  return dot >= 0 ? lastSegment.slice(dot + 1) : "";
}

export function isExternalMediaUrl(value: string) {
  const trimmed = value.trim();
  return /^https?:\/\//i.test(trimmed) || trimmed.startsWith("//");
}

export function isDataMediaUrl(value: string) {
  return value.trim().startsWith("data:");
}

function hasMediaUrlScheme(value: string) {
  return /^[a-z][a-z\d+.-]*:/iu.test(value.trim());
}

export function isPublicAssetFacadeUrl(value: string) {
  const normalized = value.trim();
  return (
    normalized.startsWith(PUBLIC_ASSETS_PREFIX) ||
    normalized.startsWith(ADMIN_PREVIEW_ASSETS_PREFIX)
  );
}

export function isStaticPublicAssetUrl(value: string) {
  return value.trim().startsWith(STATIC_PUBLIC_ASSETS_PREFIX);
}

/** v4's A watermark uses a full-card SVG canvas; migrate published paths to the compact v5 pair. */
export function migratePublicMediaV4ToV5(value: string) {
  if (isExternalMediaUrl(value) || isDataMediaUrl(value) || hasMediaUrlScheme(value)) {
    return value;
  }
  return value.replace(PUBLIC_MEDIA_V4_PATH_RE, "$1wm-$2-v5");
}

export function stripPublicMediaRenderId(value: string) {
  if (isExternalMediaUrl(value) || isDataMediaUrl(value) || hasMediaUrlScheme(value)) return value;
  return value.replace(PUBLIC_MEDIA_RENDER_PATH_RE, "$1");
}

export function getPublicMediaCardFallbackUrl(value: string) {
  const stripped = stripPublicMediaRenderId(value);
  if (!isPublishedPublicAssetUrl(stripped)) return stripped;
  return stripped.replace(/\/cover(?=\.[^/?#]+(?:[?#]|$))/u, "/card");
}

export function isPublishedPublicAssetUrl(value: string) {
  return isPublicAssetFacadeUrl(value) || isStaticPublicAssetUrl(value);
}

export function isPublicContentKind(value: string): value is PublicContentKind {
  return (PUBLIC_CONTENT_KINDS as readonly string[]).includes(value);
}

export function isPublicMediaVariant(value: string): value is PublicMediaVariant {
  return (PUBLIC_MEDIA_VARIANTS as readonly string[]).includes(value);
}

export function isPublicMediaRenderId(value: string): value is PublicMediaRenderId {
  return (PUBLIC_MEDIA_RENDER_IDS as readonly string[]).includes(value);
}

export function isUnwatermarkedPublicMediaVariant(
  role: PublicMediaRole,
  variant: PublicMediaVariant,
  assetScope: PublicMediaAssetScope = "public"
) {
  return assetScope !== "admin-preview" && role === "cover" && variant === "card";
}

export function getDefaultPublicMediaRenderId(
  variant: Exclude<PublicMediaVariant, "play">,
  version: PublicMediaWatermarkVersion = "v5"
): PublicMediaRenderId {
  return variant === "card" ? `wm-a-${version}` : `wm-b-${version}`;
}

export function normalizePublicMediaExt(value: string) {
  return splitExtension(value) || value.trim().toLowerCase();
}

export function detectPublicMediaKind(value: string): PublicMediaKind | null {
  const ext = normalizePublicMediaExt(value);
  if (GIF_EXTENSIONS.has(ext)) return "gif";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  return null;
}

export function isLocalPublicMediaDataSource(dataSource: string | null | undefined) {
  return !dataSource || dataSource.includes("local");
}

export function inferPublicMediaMimeType(value: string) {
  const ext = normalizePublicMediaExt(value);
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "svg":
      return "image/svg+xml";
    case "bmp":
      return "image/bmp";
    case "ico":
      return "image/x-icon";
    case "mp4":
      return "video/mp4";
    case "mov":
      return "video/quicktime";
    case "m4v":
      return "video/x-m4v";
    case "webm":
      return "video/webm";
    case "ogv":
      return "video/ogg";
    default:
      return "application/octet-stream";
  }
}

export function resolveContentMediaPath(
  mediaPath: string,
  markdownFilePath: string
): string | null {
  const raw = trimAngleBrackets(mediaPath);
  const rooted = raw.startsWith("/") ? raw : `/${raw}`;
  if (
    !raw ||
    isExternalMediaUrl(raw) ||
    isDataMediaUrl(raw) ||
    isPublishedPublicAssetUrl(raw) ||
    isPublishedPublicAssetUrl(rooted)
  ) {
    return null;
  }

  const fileApiNormalized = unwrapFilesApiPath(raw);
  if (fileApiNormalized == null) return null;

  const decoded = decodePathSegments(stripQueryAndHash(fileApiNormalized));
  if (decoded == null) return null;

  const clean = normalizePathSeparators(decoded);
  if (!clean) return null;

  const normalizedFilePath = normalizePathSeparators(markdownFilePath).replace(/^\/+/u, "");
  const markdownDirSegments = normalizedFilePath
    .split("/")
    .filter(Boolean)
    .slice(0, normalizedFilePath.includes("/") ? -1 : 0);
  const pathSegments = clean.split("/").filter(Boolean);
  const baseSegments = clean.startsWith("/") ? [] : markdownDirSegments;
  const resolved = resolvePathSegments(baseSegments, pathSegments);
  return resolved || null;
}

export function buildLegacyPublicMediaUrl(params: {
  mediaPath: string | null | undefined;
  dataSource: string | null | undefined;
  filePath?: string | null | undefined;
}) {
  if (!params.mediaPath) return params.mediaPath ?? null;
  const resolved =
    resolveImagePath(params.mediaPath, "local", params.filePath ?? undefined) ?? params.mediaPath;
  return toPublicAssetUrl(resolved) ?? resolved;
}

export function buildPublicMediaHash(normalizedPath: string, role: PublicMediaRole) {
  const input = `${role}:${normalizePathSeparators(normalizedPath).replace(/^\/+/u, "")}`;
  let h = 0x811c9dc5;
  for (let index = 0; index < input.length; index++) {
    h ^= input.charCodeAt(index);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function pickPublicMediaExt(
  kind: PublicMediaKind,
  sourcePath: string,
  variant: PublicMediaVariant
) {
  if (variant === "play" && kind === "video") {
    return normalizePublicMediaExt(sourcePath) || "mp4";
  }

  if (variant === "social" || variant === "poster") {
    return "jpg";
  }

  if (kind === "image") {
    return "webp";
  }

  if (kind === "gif") {
    return variant === "content" || variant === "full" ? "webp" : "jpg";
  }

  return "jpg";
}

export function buildPublicAssetPath(params: {
  scope?: PublicMediaAssetScope;
  kind: PublicContentKind;
  slug: string;
  mediaHash: string;
  renderId?: PublicMediaRenderId;
  variant: PublicMediaVariant;
  ext: string;
  sha256?: string | null;
}) {
  const slug = encodeURIComponent(params.slug);
  const ext = normalizePublicMediaExt(params.ext) || "bin";
  const prefix =
    params.scope === "admin-preview" ? ADMIN_PREVIEW_ASSETS_PREFIX : PUBLIC_ASSETS_PREFIX;
  const renderSegment = params.renderId ? `/${params.renderId}` : "";
  const version = params.sha256 ? `?v=${params.sha256.slice(0, 12)}` : "";
  return `${prefix}${params.kind}/${slug}/${params.mediaHash}${renderSegment}/${params.variant}.${ext}${version}`;
}

export function buildInternalAssetSourcePath(params: {
  kind: PublicContentKind;
  slug: string;
  mediaHash: string;
  scope?: PublicMediaAssetScope;
  sha256?: string | null;
}) {
  const path = `/_internal/assets/source/${params.kind}/${encodeURIComponent(params.slug)}/${params.mediaHash}`;
  const query = new URLSearchParams();
  if (params.scope === "admin-preview") query.set("scope", "admin-preview");
  if (params.sha256) query.set("v", params.sha256.slice(0, 12));
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return `${path}${suffix}`;
}

export function buildPublicMediaAssetUrl(params: {
  context: PublicMediaContext;
  mediaPath: string;
  role: PublicMediaRole;
  variant: PublicMediaVariant;
  renderId?: PublicMediaRenderId | null;
  sha256?: string | null;
}) {
  const sourcePath = resolveContentMediaPath(params.mediaPath, params.context.filePath);
  if (!sourcePath) return null;

  const mediaKind = detectPublicMediaKind(sourcePath);
  if (!mediaKind) return null;

  const mediaHash = buildPublicMediaHash(sourcePath, params.role);
  const ext = pickPublicMediaExt(mediaKind, sourcePath, params.variant);
  const renderId =
    params.renderId === null
      ? undefined
      : (params.renderId ??
        (isUnwatermarkedPublicMediaVariant(params.role, params.variant, params.context.assetScope)
          ? undefined
          : params.variant === "play" || params.context.supportsResponsiveWatermark === false
            ? undefined
            : getDefaultPublicMediaRenderId(
                params.variant,
                params.context.watermarkRenderVersion ?? "v5"
              )));
  return buildPublicAssetPath({
    scope: params.context.assetScope,
    kind: params.context.kind,
    slug: params.context.slug,
    mediaHash,
    renderId,
    variant: params.variant,
    ext,
    sha256: params.sha256 ?? params.context.pinnedShaByPath?.get(sourcePath) ?? null,
  });
}

/**
 * A snapshot can only opt into responsive watermark URLs when every inline
 * content item has both content and full A/B candidates. Partial metadata is
 * treated as legacy so a static build never emits a candidate the snapshot
 * cannot serve.
 */
function watermarkPresentationVersion(
  presentations: PublicMediaPresentations | undefined
): PublicMediaWatermarkVersion | null {
  if (!presentations?.a || !presentations.b) return null;

  try {
    const aPath = new URL(presentations.a, "https://public.invalid").pathname;
    const bPath = new URL(presentations.b, "https://public.invalid").pathname;
    const aVersion = /(?:^|\/)wm-a-(v2|v3|v4|v5)\//u.exec(aPath)?.[1];
    const bVersion = /(?:^|\/)wm-b-(v2|v3|v4|v5)\//u.exec(bPath)?.[1];
    return aVersion && aVersion === bVersion ? (aVersion as PublicMediaWatermarkVersion) : null;
  } catch {
    return null;
  }
}

export function getPublicMediaWatermarkVersion(
  media: PublicMediaCollection | null | undefined
): PublicMediaWatermarkVersion | null {
  const contentItems = media?.content ?? [];
  if (contentItems.length === 0) return null;

  let version: PublicMediaWatermarkVersion | null = null;
  for (const item of contentItems) {
    for (const variant of ["content", "full"] as const) {
      const itemVersion = watermarkPresentationVersion(item.presentations?.[variant]);
      if (!itemVersion || (version && version !== itemVersion)) return null;
      version = itemVersion;
    }
  }
  return version;
}

export function supportsPublicMediaPresentations(media: PublicMediaCollection | null | undefined) {
  return getPublicMediaWatermarkVersion(media) !== null;
}

export function buildPublicMediaPresentations(params: {
  context: PublicMediaContext;
  mediaPath: string;
  sourcePath?: string;
  role: PublicMediaRole;
  variant: Exclude<PublicMediaVariant, "play">;
  sha256?: string | null;
}) {
  if (isUnwatermarkedPublicMediaVariant(params.role, params.variant, params.context.assetScope))
    return undefined;

  const buildCandidate = (renderId: PublicMediaRenderId) => {
    if (params.sourcePath) {
      const mediaKind = detectPublicMediaKind(params.sourcePath);
      if (!mediaKind) return null;
      return buildPublicAssetPath({
        scope: params.context.assetScope,
        kind: params.context.kind,
        slug: params.context.slug,
        mediaHash: buildPublicMediaHash(params.sourcePath, params.role),
        renderId,
        variant: params.variant,
        ext: pickPublicMediaExt(mediaKind, params.sourcePath, params.variant),
        sha256: params.sha256 ?? params.context.pinnedShaByPath?.get(params.sourcePath) ?? null,
      });
    }
    return buildPublicMediaAssetUrl({ ...params, renderId });
  };
  const version = params.context.watermarkRenderVersion ?? "v5";
  const renderIds = [`wm-a-${version}`, `wm-b-${version}`] as [
    PublicMediaRenderId,
    PublicMediaRenderId,
  ];
  const a = buildCandidate(renderIds[0]);
  const b = buildCandidate(renderIds[1]);
  if (!a || !b) return null;
  return { a, b } satisfies PublicMediaPresentations;
}

function restoreAngleBrackets(original: string, rewritten: string) {
  const trimmed = original.trim();
  return trimmed.startsWith("<") && trimmed.endsWith(">") ? `<${rewritten}>` : rewritten;
}

function rewritePublicContentTarget(
  target: string,
  context: PublicMediaContext,
  role: PublicMediaRole,
  variant: PublicMediaVariant
) {
  if (isPublishedPublicAssetUrl(target)) {
    return target;
  }
  const rewritten = buildPublicMediaAssetUrl({
    context,
    mediaPath: target,
    role,
    variant,
  });
  if (!rewritten) return null;
  return restoreAngleBrackets(target, rewritten);
}

function rewriteHtmlAttribute(
  tag: string,
  attribute: "href" | "poster" | "src",
  context: PublicMediaContext,
  role: PublicMediaRole,
  variant: PublicMediaVariant,
  shouldRewrite?: (value: string) => boolean
) {
  const pattern = new RegExp(`(\\b${attribute}=)(["'])([^"']+)(\\2)`, "iu");
  return tag.replace(
    pattern,
    (match, prefix: string, quote: string, value: string, suffix: string) => {
      if (shouldRewrite && !shouldRewrite(value)) {
        return match;
      }
      const rewritten = rewritePublicContentTarget(value, context, role, variant);
      if (!rewritten) return match;
      return `${prefix}${quote}${rewritten}${suffix}`;
    }
  );
}

export function rewritePublicContentMediaUrls(content: string, context: PublicMediaContext) {
  if (typeof content !== "string" || content.length === 0) {
    return content;
  }

  let rewritten = content.replace(
    INLINE_MARKDOWN_LINK_RE,
    (
      match: string,
      prefix: string,
      spacing: string,
      target: string,
      suffix: string,
      closing: string
    ) => {
      const mediaKind = detectPublicMediaKind(target);
      const isImage = prefix.startsWith("![");
      const role: PublicMediaRole = isImage || mediaKind !== "video" ? "content" : "playback";
      const variant: PublicMediaVariant = mediaKind === "video" && !isImage ? "play" : "content";
      const nextTarget = rewritePublicContentTarget(target, context, role, variant);
      if (!nextTarget) return match;
      return `${prefix}${spacing}${nextTarget}${suffix}${closing}`;
    }
  );

  rewritten = rewritten.replace(/<img\b[^>]*>/giu, (tag) =>
    rewriteHtmlAttribute(tag, "src", context, "content", "content")
  );

  rewritten = rewritten.replace(/<a\b[^>]*>/giu, (tag) =>
    rewriteHtmlAttribute(tag, "href", context, "content", "content", (value) => {
      const mediaKind = detectPublicMediaKind(value);
      return mediaKind === "image" || mediaKind === "gif";
    })
  );

  rewritten = rewritten.replace(/<a\b[^>]*>/giu, (tag) =>
    rewriteHtmlAttribute(tag, "href", context, "playback", "play", (value) => {
      return detectPublicMediaKind(value) === "video";
    })
  );

  rewritten = rewritten.replace(/<video\b[^>]*>/giu, (tag) => {
    const withSrc = rewriteHtmlAttribute(tag, "src", context, "playback", "play");
    return rewriteHtmlAttribute(withSrc, "poster", context, "content", "content");
  });

  rewritten = rewritten.replace(/<source\b[^>]*>/giu, (tag) =>
    rewriteHtmlAttribute(tag, "src", context, "playback", "play")
  );

  return rewritten;
}

export function pickPrimaryPublicMediaUrl(
  media: PublicMediaCollection | null | undefined,
  variant: PublicMediaVariant = "cover"
) {
  if (!media) return null;
  const preferred = media.cover ?? media.primary;
  return preferred?.variants[variant] ?? preferred?.poster ?? preferred?.playback ?? null;
}
