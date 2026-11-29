/**
 * 内容 slug 权威（ADR 0046 / docs/specs/content-slug-authority）。
 *
 * slug 只在内容创建时被「提议」一次，之后属于内容库行。文件名、内容 id 与远程
 * frontmatter 都只能提议首个值，永远不构成阅读 URL 的来源。
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import limax from "limax";
import type { DB } from "./db";
import { posts } from "./schema";

/** `claimSlug` 必须在调用方的事务内运行，因此接受连接或事务。 */
export type SlugDatabase = DB | Parameters<Parameters<DB["transaction"]>[0]>[0];

/** Memo 的不可读标识：8 位字母数字、`-` 或 `_`。 */
const MEMO_OPAQUE_SLUG = /^[a-zA-Z0-9_-]{8}$/u;
/** 无标题内容规范化后为空时的兜底。 */
const FALLBACK_SLUG = "untitled";
const FIRST_SUFFIX_LENGTH = 6;
const MAX_SUFFIX_LENGTH = 12;

export class SlugConflictError extends Error {
  readonly code = "SLUG_CONFLICT";
  constructor(
    readonly type: string,
    readonly slug: string,
    readonly ownerId: string | null
  ) {
    super(`Slug "${slug}" is already owned by ${ownerId ?? "another content"} (${type}).`);
    this.name = "SlugConflictError";
  }
}

/**
 * 持久化形态。Memo 的不可读标识逐字节保留（只做小写），其余值走标题规范化。
 */
export function canonicalizeSlug(slug: string, type?: string): string {
  const trimmed = slug.trim();
  if (!trimmed) return "";
  if (type === "memo" && MEMO_OPAQUE_SLUG.test(trimmed)) {
    // 大小写归一不得裁剪尾随 `-`/`_`：那是标识的一部分，不是分隔符。
    return trimmed.toLowerCase();
  }
  return limax(trimmed);
}

/** 冲突后缀：只由内容 id 决定，因此同一内容重复认领得到同一结果。 */
export function slugSuffix(contentId: string, length = FIRST_SUFFIX_LENGTH): string {
  return createHash("sha256").update(contentId).digest("hex").slice(0, length);
}

function slugOwnerId(db: SlugDatabase, type: string, slug: string): string | null {
  const row = db
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.type, type), eq(posts.slug, slug)))
    .get();
  return row?.id ?? null;
}

export interface ClaimSlugInput {
  type: string;
  /** 提议值：文件名、标题或远程 frontmatter。它只用于取首个可用 slug。 */
  base: string;
  /** 内容 id（`posts.id`）。同一 id 重复认领必然得到同一 slug。 */
  contentId: string;
  /**
   * `reject` 表示调用方要的是一个显式 slug（例如管理员改名）：被他人占用时必须
   * 失败，而不是静默改名。
   */
  onConflict?: "reject";
  /**
   * 冲突后缀策略。`hash`（默认）由内容 id 决定，因此幂等；`ordinal` 用于内容 id
   * 本身由 slug 决定的场合（文章 id 就是 `blog/<slug>.md`），此时只能递增。
   */
  suffix?: "hash" | "ordinal";
}

function ordinalCandidate(db: SlugDatabase, type: string, base: string, contentId: string): string {
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${base}-${index}`;
    const holder = slugOwnerId(db, type, candidate);
    if (!holder || holder === contentId) return candidate;
  }
  throw new SlugConflictError(type, base, slugOwnerId(db, type, base));
}

/**
 * 为一个内容取得 slug。唯一性只在此入口建立；读取路径不参与认领。
 */
export function claimSlug(db: SlugDatabase, input: ClaimSlugInput): string {
  const { type, contentId, onConflict } = input;
  const proposed =
    canonicalizeSlug(input.base, type) || canonicalizeSlug(contentId, type) || FALLBACK_SLUG;

  const owner = slugOwnerId(db, type, proposed);
  if (!owner || owner === contentId) return proposed;
  if (onConflict === "reject") throw new SlugConflictError(type, proposed, owner);
  if (input.suffix === "ordinal") return ordinalCandidate(db, type, proposed, contentId);

  for (let length = FIRST_SUFFIX_LENGTH; length <= MAX_SUFFIX_LENGTH; length += 2) {
    const candidate = `${proposed}-${slugSuffix(contentId, length)}`;
    const holder = slugOwnerId(db, type, candidate);
    if (!holder || holder === contentId) return candidate;
  }
  throw new SlugConflictError(type, proposed, owner);
}

/** 某个 slug 是否可以被这份内容占用（远程同步用于判定冲突，不改任何一侧）。 */
export function slugAvailableTo(
  db: SlugDatabase,
  type: string,
  slug: string,
  contentId: string
): boolean {
  const owner = slugOwnerId(db, type, canonicalizeSlug(slug, type));
  return !owner || owner === contentId;
}
