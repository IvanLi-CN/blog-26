import { normalizeTagPath } from "@/lib/tag-directory";
import {
  extractInlineTagDetails,
  isPartOfUrlHash,
  maskCodeRegions,
  rewriteInlineTags,
} from "@/lib/tag-parser";

/** 回填只读取需要的列，形状与 `posts` 行一致。 */
export type ContentRow = {
  id: string;
  slug: string;
  type: string;
  title: string | null;
  excerpt: string | null;
  body: string | null;
  tags: string | null;
  metadata: string | null;
  public: number;
  draft: number;
  archived_at: number | null;
  content_hash: string;
  last_modified: number | null;
};

export type DropReason =
  | "shape"
  | "numeric"
  | "hex-color"
  | "url-fragment"
  | "code-fence"
  | "boundary";

export type DroppedTag = { tag: string; reason: DropReason };

export type OrphanGroup = {
  id: string;
  categoryKey: string | null;
  categoryTitle: string | null;
};

/** 同义合并：旧身份元数据搬到目标 id；`deleted` 为假表示仍有归档内容或项目引用它。 */
export type TagMigration = { from: string; to: string; deleted: boolean };

export type RowPlan = {
  row: ContentRow;
  previousTags: string[];
  nextTags: string[];
  previousBody: string | null;
  nextBody: string;
  /** 作者原稿：普通闪念就是 `body`，剪藏行取自 `metadata.content`。 */
  previousAuthored: string;
  nextAuthored: string;
  /** 原稿写在 `metadata.content` 时，改写不能落到 `body`（那里是阅读投影）。 */
  authoredInMetadata: boolean;
  nextMetadata: string | null;
  dropped: DroppedTag[];
  filled: string[];
  renamed: Array<{ from: string; to: string }>;
};

const SYNONYMS: Record<string, string> = {
  "Open-Source": "OpenSource",
  "tools/CLI": "Tools/CLI",
  // 身份保留大小写（REQ-TAGS-002），所以 `tools` 与 `Tools` 是两个真不同的标签，
  // 写入路径不会自己合并。大小写变体只能在这里逐条声明，再由回填改写存值与正文。
  tools: "Tools",
  "tools/develop": "Tools/develop",
  "Devtools/FE": "DevTools/FE",
};

const NUMERIC = /^\d+$/;
const HEX_COLOR = /^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{4}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/;
// 合法标签路径的形状：只排除标点残片（`)。` 这类夹带物），保留 `Café/Roast`、
// `Node.js`、`USB-C PD + PPS`、`I²C` 这些人工指派里真实存在的写法。
const TAG_SHAPE = /^[\p{L}\p{N}\p{Zs}._+-]+(?:\/[\p{L}\p{N}\p{Zs}._+-]+)*$/u;

// 与 `src/lib/tag-parser.ts` 同一套起始/结束边界：`#` 紧邻标识符、路径或 URL 字符时不是标签，
// 更长标签的前缀（`#Tools/CLI` 里的 `Tools`）也不算该值的出现。
const TAG_START_BLOCKER = /[A-Za-z0-9_\-./+&%#]/;
const TAG_NAME_CHAR = /[\w\u4e00-\u9fff-]/;

export function parseStoredTags(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => (typeof item === "string" ? normalizeTagPath(item) : ""))
        .filter(Boolean);
    }
  } catch {
    return value
      .split(",")
      .map((item) => normalizeTagPath(item))
      .filter(Boolean);
  }
  return [];
}

function occurrences(haystack: string, needle: string): number[] {
  const offsets: number[] = [];
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    offsets.push(index);
    index = haystack.indexOf(needle, index + needle.length);
  }
  return offsets;
}

export function isEligible(row: ContentRow): boolean {
  return row.public === 1 && row.draft === 0 && row.archived_at === null;
}

function isTagStartAt(body: string, index: number): boolean {
  if (index === 0) return true;
  return !TAG_START_BLOCKER.test(body[index - 1]);
}

function isCompleteOccurrence(body: string, index: number, tag: string): boolean {
  if (!isTagStartAt(body, index)) return false;
  const after = body.slice(index + 1 + tag.length);
  if (TAG_NAME_CHAR.test(after[0] ?? "")) return false;
  return !(after[0] === "/" && TAG_NAME_CHAR.test(after[1] ?? ""));
}

/**
 * 存储值只在解析器会拒绝的位置出现时才脏；正文完全没提到的值属于人工指派，必须保留。
 */
function classifyTag(
  row: ContentRow,
  body: string,
  masked: string,
  tag: string
): DropReason | null {
  const mentions = occurrences(body, `#${tag}`);
  if (mentions.length === 0) return null;
  // 只有 `#` 所在位置的边界本身非法（标识符、路径或 URL 字符紧邻）才算脏值。
  // 命中位置属于更长的标签（正文写的是 `#foobar`，存的是 `foo`）说明正文没独立提过该值，
  // 按人工指派保留，否则会把 `foo`、`Tools` 这类前缀标签误删。
  if (!mentions.some((index) => isTagStartAt(body, index))) return "boundary";
  const offsets = mentions.filter((index) => isCompleteOccurrence(body, index, tag));
  if (offsets.length === 0) return null;
  if (NUMERIC.test(tag)) return "numeric";
  if (HEX_COLOR.test(tag) && /\d/.test(tag)) return "hex-color";
  if (offsets.every((index) => isPartOfUrlHash(masked, index))) return "url-fragment";
  // 围栏代码里的值只在公开内容上清理：草稿/私密行可能把它当人工标签，发布后再跑一次回填。
  if (!isEligible(row)) return null;
  const insideFence = offsets.every((index) => masked[index] === " " && body[index] !== " ");
  return insideFence ? "code-fence" : null;
}
/** 同义合并：正文里的旧值就地改写。 */
function renameSynonym(name: string): string | null {
  return SYNONYMS[normalizeTagPath(name)] ?? null;
}

export function isChanged(plan: RowPlan): boolean {
  return (
    (plan.previousBody ?? "") !== plan.nextBody ||
    plan.row.metadata !== plan.nextMetadata ||
    plan.previousAuthored !== plan.nextAuthored ||
    plan.previousTags.join("\u0000") !== plan.nextTags.join("\u0000")
  );
}

export function collectAncestors(tags: Iterable<string>, into: Set<string>): void {
  for (const tag of tags) {
    const segments = tag.split("/");
    for (let length = 1; length <= segments.length; length += 1) {
      into.add(segments.slice(0, length).join("/"));
    }
  }
}

/**
 * 作者原稿：剪藏行的 `posts.body` 是阅读投影（备注 + 摘要），原稿在 `metadata.content`。
 * 拿投影当正文会把摘要里的 `#xxx` 当成标签证据，改写也会被下一次投影重建覆盖。
 */
function authoredOf(row: ContentRow): { authored: string; inMetadata: boolean } {
  const body = row.body ?? "";
  if (!row.metadata) return { authored: body, inMetadata: false };
  try {
    const content = (JSON.parse(row.metadata) as { content?: unknown }).content;
    if (typeof content === "string") return { authored: content, inMetadata: true };
  } catch {
    /* metadata 损坏时按正文处理。 */
  }
  return { authored: body, inMetadata: false };
}

export function planRow(row: ContentRow): RowPlan {
  const body = row.body ?? "";
  const { authored, inMetadata: authoredInMetadata } = authoredOf(row);
  const masked = maskCodeRegions(authored);
  // 正文内联标签只属于闪念；文章标签来自 frontmatter。
  const accepted =
    row.type === "memo"
      ? new Set(extractInlineTagDetails(authored).map((tag) => normalizeTagPath(tag.name)))
      : new Set<string>();
  const previousTags = parseStoredTags(row.tags);
  const dropped: DroppedTag[] = [];
  const renamed: Array<{ from: string; to: string }> = [];
  const kept: string[] = [];

  for (const tag of previousTags) {
    if (accepted.has(tag)) {
      kept.push(tag);
      continue;
    }
    // 形状不合法的值既不是解析产物也不是人工标签，任何内容类型都可以回收。
    if (!TAG_SHAPE.test(tag)) {
      dropped.push({ tag, reason: "shape" });
      continue;
    }
    // 文章标签只来自 frontmatter，正文里的 `#` 不是证据（ADR 0060）：不按正文判定文章存值。
    const reason = row.type === "memo" ? classifyTag(row, authored, masked, tag) : null;
    if (reason) {
      dropped.push({ tag, reason });
      continue;
    }
    kept.push(tag);
  }

  // 正文解析结果随写入落库：库里缺的值在这里补上（此前只在读取时临时叠加）。
  const filled = [...accepted].filter((tag) => !previousTags.includes(tag));
  const nextTags = [
    ...new Set(
      [...new Set([...kept, ...accepted])].map((tag) => {
        const target = SYNONYMS[tag];
        if (!target) return tag;
        renamed.push({ from: tag, to: target });
        return target;
      })
    ),
  ];

  // 同义合并只作用于闪念正文；文章里的 `#` 按普通文本处理。
  const nextAuthored = row.type === "memo" ? rewriteInlineTags(authored, renameSynonym) : authored;
  // `body` 只在它就是作者原稿时才跟随改写（普通闪念、旧行）。剪藏行的 `body` 是阅读投影，
  // 原稿写在 `metadata.content`，改写落回那里，投影保持不动。两者相等时一起写，
  // 否则下一次运行会把旧投影当成作者原稿，脚本就不再幂等。
  const nextBody = row.body === authored ? nextAuthored : body;
  const nextMetadata = row.metadata
    ? (() => {
        try {
          const metadata = JSON.parse(row.metadata) as Record<string, unknown>;
          if (typeof metadata.content !== "string") return row.metadata;
          return JSON.stringify({ ...metadata, content: nextAuthored });
        } catch {
          return row.metadata;
        }
      })()
    : row.metadata;

  return {
    row,
    previousTags,
    nextTags,
    previousBody: row.body,
    nextBody,
    previousAuthored: authored,
    nextAuthored,
    authoredInMetadata,
    nextMetadata,
    dropped,
    renamed,
    filled,
  };
}
