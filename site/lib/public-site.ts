import {
  appendPublicAssetVersion,
  getCanonicalUrl,
  getPublicSiteCardFallbackUrl,
  getSiteOrigin,
  getSiteUrl,
  pickTagIconSvg,
  toAbsoluteSiteUrl,
} from "./public-site-client";

export {
  appendPublicAssetVersion,
  getCanonicalUrl,
  getPublicSiteCardFallbackUrl,
  getSiteOrigin,
  getSiteUrl,
  pickTagIconSvg,
  toAbsoluteSiteUrl,
};

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import matter from "gray-matter";
import { SITE } from "@/config/site";
import { renderClippingFeed } from "@/lib/clipping-feed";
import { extractMemoTitle, isGeneratedMemoTitle } from "@/lib/content-sources/utils";
import { extractPostCoverCandidate, isExternalImageUrl } from "@/lib/post-cover";
import {
  createEmptyPublicMediaCollection,
  getPublicMediaWatermarkVersion,
  isUnwatermarkedPublicMediaVariant,
  migratePublicMediaV4ToV5,
  type PublicMediaCollection,
  type PublicMediaItem,
  type PublicMediaVariant,
  rewritePublicContentMediaUrls,
  stripPublicMediaRenderId,
} from "@/lib/public-media";
import { rebuildSnapshotTags } from "@/lib/snapshot-tags";
import { isIndexedTag } from "@/lib/tag-directory";
import type {
  PublicPostRecord,
  PublicSnapshot,
  PublicTagSummary,
  PublicTagTimelineItem,
} from "@/public-site/snapshot";
import { formatAbsoluteDate } from "./format";
import { getProjectDetailPath, projectCatalog } from "./projects";

let snapshotPromise: Promise<PublicSnapshot> | undefined;

type SnapshotRecordWithPath = {
  id?: string | null;
  slug: string;
  filePath?: string | null;
};

function getSnapshotRecordPath(record: SnapshotRecordWithPath) {
  const filePath = record.filePath?.trim() || record.id?.trim();
  if (!filePath) {
    throw new Error(`Public snapshot record ${record.slug} is missing a canonical file path`);
  }
  return filePath;
}

export function getMemoMetadataTitle(
  title: string | null | undefined,
  date: string | number | Date | null | undefined,
  typeLabel = "闪念"
) {
  const normalizedTitle = title?.trim();
  if (normalizedTitle) return normalizedTitle;
  return `无标题${typeLabel} · ${formatAbsoluteDate(date)}`;
}

function normalizeLegacyMemoTitle(
  title: string | null | undefined,
  filePath: string,
  content?: string | null,
  slug?: string
) {
  const normalizedTitle = title?.trim() || "";
  if (!normalizedTitle) return null;
  const isSlugFallback = Boolean(slug && normalizedTitle === slug);
  if (!isSlugFallback && !isGeneratedMemoTitle(normalizedTitle, filePath)) {
    return normalizedTitle;
  }
  if (typeof content !== "string") return normalizedTitle;

  try {
    const parsed = matter(content);
    return extractMemoTitle(parsed.data, parsed.content) || null;
  } catch {
    return normalizedTitle;
  }
}

function normalizeSnapshotMedia(
  media: PublicMediaCollection | null | undefined,
  preserveSourceDescriptors: boolean
): PublicMediaCollection {
  if (!media || typeof media !== "object") {
    return createEmptyPublicMediaCollection();
  }

  const migrateItem = (item: PublicMediaItem | null | undefined, roleOverride?: "cover") => {
    if (!item) return null;
    const role = roleOverride ?? item.role;
    const migrateUrl = (value: string, variant?: PublicMediaVariant) =>
      variant && isUnwatermarkedPublicMediaVariant(role, variant)
        ? (getPublicSiteCardFallbackUrl(value) ?? stripPublicMediaRenderId(value))
        : migratePublicMediaV4ToV5(value);
    return {
      ...item,
      role,
      variants: Object.fromEntries(
        Object.entries(item.variants).map(([variant, value]) => [
          variant,
          typeof value === "string" ? migrateUrl(value, variant as PublicMediaVariant) : value,
        ])
      ) as PublicMediaItem["variants"],
      presentations: item.presentations
        ? (Object.fromEntries(
            Object.entries(item.presentations)
              .filter(
                ([variant]) =>
                  !isUnwatermarkedPublicMediaVariant(role, variant as PublicMediaVariant)
              )
              .map(([variant, candidates]) => [
                variant,
                candidates
                  ? {
                      a: migratePublicMediaV4ToV5(candidates.a),
                      b: migratePublicMediaV4ToV5(candidates.b),
                    }
                  : candidates,
              ])
          ) as PublicMediaItem["presentations"])
        : item.presentations,
      poster: item.poster ? migratePublicMediaV4ToV5(item.poster) : item.poster,
      playback: item.playback ? migratePublicMediaV4ToV5(item.playback) : item.playback,
      sources: Array.isArray(item.sources)
        ? item.sources.map((source) => ({
            ...source,
            url: migratePublicMediaV4ToV5(source.url),
          }))
        : [],
    } satisfies PublicMediaItem;
  };
  const normalizeItem = (item: PublicMediaItem | null | undefined, roleOverride?: "cover") => {
    const migrated = migrateItem(item, roleOverride);
    if (!migrated || preserveSourceDescriptors) return migrated;
    return { ...migrated, sources: [] };
  };
  const normalizeItems = (items: PublicMediaItem[] | undefined) =>
    Array.isArray(items) ? items.map((item) => normalizeItem(item) as PublicMediaItem) : [];

  const primaryIsCover = Boolean(
    media.primary &&
      (media.primary.role === "cover" ||
        (media.cover &&
          (media.primary.hash === media.cover.hash ||
            media.primary.sourcePath === media.cover.sourcePath)))
  );

  return {
    primary: normalizeItem(media.primary, primaryIsCover ? "cover" : undefined),
    cover: normalizeItem(media.cover, "cover"),
    content: normalizeItems(media.content),
    attachments: normalizeItems(media.attachments),
  };
}

function normalizeSnapshotPaths(
  snapshot: PublicSnapshot,
  preserveSourceDescriptors: boolean
): PublicSnapshot {
  const pinnedMediaMap = (media: PublicMediaCollection) => {
    const pins = new Map<string, string | null>();
    const items = [media.primary, media.cover, ...media.content, ...media.attachments];
    for (const item of items) {
      if (item?.sourcePath && item.sha256) pins.set(item.sourcePath, item.sha256);
    }
    return pins;
  };
  const posts = snapshot.posts.map((post) => {
    const media = normalizeSnapshotMedia(post.media, preserveSourceDescriptors);
    const watermarkRenderVersion = getPublicMediaWatermarkVersion(media);
    return {
      ...post,
      image: post.image ? migratePublicMediaV4ToV5(post.image) : post.image,
      media,
      filePath: getSnapshotRecordPath(post),
      body: migratePublicMediaV4ToV5(
        rewritePublicContentMediaUrls(post.body, {
          kind: "post",
          slug: post.slug,
          filePath: getSnapshotRecordPath(post),
          pinnedShaByPath: pinnedMediaMap(media),
          supportsResponsiveWatermark: watermarkRenderVersion !== null,
          watermarkRenderVersion: watermarkRenderVersion ?? undefined,
        })
      ),
    };
  });
  const memos = snapshot.memos.map((memo) => {
    const media = normalizeSnapshotMedia(memo.media, preserveSourceDescriptors);
    const watermarkRenderVersion = getPublicMediaWatermarkVersion(media);
    return {
      ...memo,
      image: memo.image ? migratePublicMediaV4ToV5(memo.image) : memo.image,
      title: normalizeLegacyMemoTitle(
        memo.title,
        getSnapshotRecordPath(memo),
        memo.content,
        memo.slug
      ),
      media,
      filePath: getSnapshotRecordPath(memo),
      content: migratePublicMediaV4ToV5(
        rewritePublicContentMediaUrls(memo.content, {
          kind: "memo",
          slug: memo.slug,
          filePath: getSnapshotRecordPath(memo),
          pinnedShaByPath: pinnedMediaMap(media),
          supportsResponsiveWatermark: watermarkRenderVersion !== null,
          watermarkRenderVersion: watermarkRenderVersion ?? undefined,
        })
      ),
    };
  });
  return rebuildSnapshotTags({ ...snapshot, posts, memos });
}

function getSnapshotPath() {
  return resolve(
    process.cwd(),
    process.env.PUBLIC_SNAPSHOT_PATH || "site/generated/public-snapshot.json"
  );
}

export async function getSnapshot() {
  // Console Web Demo runs through Astro's Node SSR loader. Keep it on the
  // generated fixture snapshot so detail routes do not import the Bun-only
  // database runtime used by the real console server.
  if (
    process.env.BLOG_BUILD_TARGET === "console" &&
    process.env.CONSOLE_WEB_DEMO_BUILD !== "true"
  ) {
    const { buildPublicSnapshot } = await import("@/public-site/snapshot");
    return normalizeSnapshotPaths(await buildPublicSnapshot(), true);
  }

  if (!snapshotPromise) {
    snapshotPromise = readFile(getSnapshotPath(), "utf8").then((raw) =>
      normalizeSnapshotPaths(JSON.parse(raw) as PublicSnapshot, false)
    );
  }
  return snapshotPromise;
}

export function __resetSnapshotForTests() {
  snapshotPromise = undefined;
}

export function getPostBySlug(snapshot: PublicSnapshot, slug: string) {
  return snapshot.posts.find((post) => post.slug === slug);
}

export function getMemoBySlug(snapshot: PublicSnapshot, slug: string) {
  return snapshot.memos.find((memo) => memo.slug === slug);
}

function getTopLevelContentRoot(filePath: string | null | undefined) {
  const normalized = filePath?.trim().replace(/^\/+/, "") ?? "";
  if (!normalized) return null;
  return normalized.split("/")[0] || null;
}

function normalizeTagSet(tags: string[]) {
  return new Set(tags.map((tag) => tag.trim()).filter(Boolean));
}

function countSharedTags(left: string[], right: string[]) {
  const rightSet = normalizeTagSet(right);
  return left.reduce((count, tag) => count + (rightSet.has(tag.trim()) ? 1 : 0), 0);
}

function getMeaningfulTags(tags: string[]) {
  const genericRoots = new Set(["Hardware", "HomeLab", "Ops", "Project", "Memos"]);
  return tags.map((tag) => tag.trim()).filter((tag) => tag && !genericRoots.has(tag));
}

function hasDisplayCover(post: PublicPostRecord) {
  const coverCandidate = extractPostCoverCandidate(post);
  return Boolean(coverCandidate && !isExternalImageUrl(coverCandidate));
}

function scoreRelatedPost(current: PublicPostRecord, candidate: PublicPostRecord) {
  const currentRoot = getTopLevelContentRoot(current.filePath);
  const candidateRoot = getTopLevelContentRoot(candidate.filePath);
  const sharedAllTags = countSharedTags(current.tags, candidate.tags);
  const sharedMeaningfulTags = countSharedTags(
    getMeaningfulTags(current.tags),
    getMeaningfulTags(candidate.tags)
  );

  let score = 0;
  if (currentRoot && candidateRoot && currentRoot === candidateRoot) {
    score += 100;
  }
  score += sharedMeaningfulTags * 20;
  score += sharedAllTags * 5;
  if (hasDisplayCover(candidate)) {
    score += 60;
  }

  if (candidate.publishDate <= current.publishDate) {
    score += 3;
  }

  return score;
}

export function getRelatedPosts(snapshot: PublicSnapshot, slug: string) {
  const currentPost = getPostBySlug(snapshot, slug);
  if (!currentPost) {
    return [];
  }

  const seenTitles = new Set<string>([currentPost.title.trim()]);

  return snapshot.posts
    .filter((candidate) => candidate.slug !== currentPost.slug)
    .filter((candidate) => !(candidate.filePath ?? "").includes(".sync-conflict-"))
    .filter((candidate) => candidate.title.trim() !== currentPost.title.trim())
    .sort((left, right) => {
      const scoreDiff = scoreRelatedPost(currentPost, right) - scoreRelatedPost(currentPost, left);
      if (scoreDiff !== 0) return scoreDiff;

      const dateDiff = right.publishDate.localeCompare(left.publishDate);
      if (dateDiff !== 0) return dateDiff;

      return left.title.localeCompare(right.title, "zh-Hans");
    })
    .filter((candidate) => {
      const normalizedTitle = candidate.title.trim();
      if (seenTitles.has(normalizedTitle)) {
        return false;
      }
      seenTitles.add(normalizedTitle);
      return true;
    })
    .slice(0, 4);
}

export function getGroupedTags(snapshot: PublicSnapshot) {
  const groupMeta = snapshot.tags.groups ?? [];
  const tagToGroup = new Map<string, { key: string; title: string }>();
  for (const group of groupMeta) {
    for (const tag of group.tags) {
      tagToGroup.set(tag, { key: group.key, title: group.title });
    }
  }

  // 显式分组只覆盖手工/AI 编排过的少数标签。层级标签的第一段本身就是作者写下的
  // 分类（Develop/Rust/Cargo 的 Develop），不加新配置也不该全落进 Other。
  const indexed = snapshot.tags.summaries.filter(isIndexedTag);
  const segments = new Set<string>();
  for (const tag of indexed) {
    const slash = tag.name.indexOf("/");
    if (slash > 0) segments.add(tag.name.slice(0, slash));
  }
  const configuredKeyByTitle = new Map(
    groupMeta.map((group) => [group.title.toLocaleLowerCase("en"), group.key])
  );
  const autoGroup = (name: string) => {
    const slash = name.indexOf("/");
    const segment = slash > 0 ? name.slice(0, slash) : name;
    if (!segments.has(segment)) return null;
    // 自动分组的标题可能和已有配置分组同名，那样两个分区会读起来一模一样，并进配置的那个。
    const sameTitle = configuredKeyByTitle.get(segment.toLocaleLowerCase("en"));
    if (sameTitle) return { key: sameTitle, title: segment };
    return { key: `auto:${segment}`, title: segment };
  };

  const grouped = new Map<string, { title: string; items: PublicTagSummary[] }>();
  const ensureGroup = (key: string, title: string) => {
    const existing = grouped.get(key);
    if (existing) return existing;

    const created = { title, items: [] as PublicTagSummary[] };
    grouped.set(key, created);
    return created;
  };

  for (const summary of indexed) {
    // 项目分类不出现在公共索引，但仍可经项目页进入其标签详情。
    const meta = tagToGroup.get(summary.name) ?? autoGroup(summary.name);
    if (meta) {
      ensureGroup(meta.key, meta.title).items.push(summary);
    } else {
      ensureGroup("other", "Other").items.push(summary);
    }
  }

  const collator = new Intl.Collator("zh-Hans", { numeric: true, sensitivity: "base" });
  const sortItems = (items: PublicTagSummary[]) =>
    [...items].sort((a, b) => collator.compare(a.lastSegment, b.lastSegment));
  const ordered = groupMeta
    .map((group) => ({
      key: group.key,
      title: group.title,
      items: sortItems(grouped.get(group.key)?.items ?? []),
    }))
    .filter((group) => group.items.length > 0);

  // 自动分组排在配置分组之后、Other 之前，配置过的标签永远留在配置分组里。
  const configuredKeys = new Set(groupMeta.map((group) => group.key));
  const autoGroups = [...grouped.entries()]
    .filter(([key]) => key.startsWith("auto:") && !configuredKeys.has(key))
    .map(([key, group]) => ({ key, title: group.title, items: sortItems(group.items) }))
    .sort((a, b) => collator.compare(a.title, b.title));
  ordered.push(...autoGroups);

  const other = grouped.get("other");
  if (other && other.items.length > 0) {
    ordered.push({
      key: "other",
      title: other.title,
      items: sortItems(other.items),
    });
  }

  return ordered;
}

export function getTagTimeline(snapshot: PublicSnapshot, tagPath: string) {
  return snapshot.tags.timelines[tagPath] ?? [];
}

export function buildHomeTimeline(snapshot: PublicSnapshot) {
  const postItems = snapshot.posts.slice(0, 10).map((post) => ({
    type: "post" as const,
    slug: post.slug,
    title: post.title,
    excerpt: post.excerpt,
    content: null,
    publishDate: post.publishDate,
    tags: post.tags,
    image: post.image,
    media: post.media,
    dataSource: post.dataSource,
    filePath: post.filePath,
  }));

  const memoItems = snapshot.memos.slice(0, 5).map((memo) => ({
    type: "memo" as const,
    slug: memo.slug,
    title: memo.title,
    excerpt: memo.excerpt,
    content: memo.content,
    publishDate: memo.publishedAt ?? memo.createdAt,
    tags: memo.tags,
    image: memo.image,
    media: memo.media,
    dataSource: memo.dataSource,
    filePath: memo.filePath,
  }));

  return [...postItems, ...memoItems]
    .sort((a, b) => b.publishDate.localeCompare(a.publishDate))
    .slice(0, 15);
}

export function getStaticPageEntries(snapshot: PublicSnapshot) {
  const pages = [
    "/",
    "/about",
    "/posts",
    "/memos",
    "/tags",
    "/projects",
    "/search",
    "/feed.xml",
    "/rss.xml",
    "/atom.xml",
    "/feed.json",
  ];

  for (const project of projectCatalog) {
    pages.push(getProjectDetailPath(project.slug));
  }

  for (const post of snapshot.posts) {
    pages.push(`/posts/${post.slug}`);
  }
  for (const memo of snapshot.memos) {
    pages.push(`/memos/${memo.slug}`);
  }
  for (const tag of snapshot.tags.summaries) {
    pages.push(`/tags/${tag.segments.map((segment) => encodeURIComponent(segment)).join("/")}`);
  }
  return pages;
}

export function buildTagFeedItems(
  _tagPath: string,
  items: PublicTagTimelineItem[],
  snapshot: PublicSnapshot
) {
  return items.map((item) => {
    const path = item.type === "memo" ? `/memos/${item.slug}` : `/posts/${item.slug}`;
    const image =
      item.media?.cover?.variants.cover ?? item.media?.primary?.variants.content ?? item.image;
    const source =
      item.type === "memo"
        ? (snapshot.memos.find((memo) => memo.slug === item.slug)?.content ?? item.content ?? "")
        : (snapshot.posts.find((post) => post.slug === item.slug)?.body ?? item.excerpt ?? "");
    return {
      id: getCanonicalUrl(path),
      title: item.type === "memo" ? getMemoMetadataTitle(item.title, item.publishDate) : item.title,
      link: getCanonicalUrl(path),
      description: item.excerpt ?? undefined,
      content:
        item.type === "memo" && item.clipping
          ? renderClippingFeed(source, item.clipping.targetUrl)
          : source,
      authorName: SITE.author.name,
      authorEmail: SITE.author.email,
      categories: item.tags,
      image: image ?? undefined,
      updatedAt: new Date(item.publishDate),
      publishedAt: new Date(item.publishDate),
    };
  });
}
