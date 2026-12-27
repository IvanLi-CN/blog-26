/**
 * Markdown 标签解析工具
 *
 * 提供针对闪念内容的标签提取、位置标记与正文清理能力，
 * 支持层级标签（`#parent/child`），跳过 URL hash 片段、代码区域，
 * 并排除纯数字与十六进制色值这类正文误识别的 `#` 片段。
 */

import { normalizeTags } from "@/lib/tag-directory";

export interface TagPosition {
  /** 标签在原始内容中的起始字符索引（0-based） */
  start: number;
  /** 标签在原始内容中的结束字符索引（0-based，exclusive） */
  end: number;
  /** 标签所在的行号（1-based） */
  line: number;
  /** 标签在所在行的列号（1-based） */
  column: number;
  /** 标签原始长度（包含 `#` 前缀与层级分隔符） */
  length: number;
}

export interface ParsedTag {
  /** 包含层级信息的标签名称（不含 `#` 前缀） */
  name: string;
  /** 完整的原始匹配（包含 `#` 前缀） */
  raw: string;
  /** 按 `/` 分割的层级数组，便于上层做层级展示 */
  segments: string[];
  /** 位置描述信息 */
  position: TagPosition;
}

export interface ParseTagsResult {
  /** 解析得到的标签列表（去重，按首次出现顺序） */
  tags: ParsedTag[];
  /** 移除标签并清理空行后的正文 */
  cleanedContent: string;
}

// 匹配内联标签，支持层级结构（#parent/child/sub-child）。
// 源码单独导出：需要按位置逐个匹配的调用方（如回填脚本的同义改写）不能共享带 /g 的
// RegExp 状态，但必须与解析器同形。
const INLINE_TAG_NAME_SOURCE = "[\\w\\u4e00-\\u9fff-]+(?:\\/[\\w\\u4e00-\\u9fff-]+)*";
export const INLINE_TAG_SOURCE = `#(${INLINE_TAG_NAME_SOURCE})`;
const INLINE_TAG_NAME_PATTERN = new RegExp(`^${INLINE_TAG_NAME_SOURCE}$`, "u");

const TAG_PATTERN = new RegExp(INLINE_TAG_SOURCE, "g");

// `#` 前紧邻标识符、路径或 URL 字符时不是标签起始（`vost#0:0`、`Tools#CLI`）。
const TAG_BOUNDARY_BLOCKER = /[A-Za-z0-9_\-./+&%#]/;

// 纯数字与十六进制色值不是标签：`Issue #2219`、`vost#0:0`、`"#00ff00"`。
const NUMERIC_TAG = /^\d+$/;
const HEX_COLOR_TAG = /^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{4}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/;
// 围栏的完整标记：闭合时必须同字符且不短于开启长度。
const FENCE_PATTERN = /^(`{3,}|~{3,})/;

/**
 * 围栏可能挂在引用或列表容器里（`> ```sh`、`- ```sh`），判定前先剥掉容器前缀。
 * 只影响判定视图，遮蔽仍按原始行宽进行，字符索引不变。
 */
function containerFenceView(line: string): string {
  return line
    .trimStart()
    .replace(/^(?:>[ \t]*)+/, "")
    .replace(/^(?:[-*+]|\d+[.)])[ \t]+/, "")
    .trimStart();
}

/**
 * 开围栏用哪种视图，闭合就必须用同一种：纯文本围栏里的 `> ``` ` 是正文示例，
 * 不能拿它闭合遮蔽，否则示例里的 `#install` 会被当成正文标签。
 */
function plainFenceView(line: string): string {
  return line.trimStart();
}

/**
 * 用等长空白遮蔽代码区域，使字符索引与原文一致。
 *
 * - 成对的围栏代码块整块遮蔽；未闭合的围栏按正文处理，避免吞掉其后内容。
 * - 围栏之外按 CommonMark 配对行内代码片段，等长反引号串才互为开闭。
 */
export function maskCodeRegions(content: string): string {
  if (!content.includes("`") && !content.includes("~~~")) return content;

  const lines = content.split("\n");
  const fenced = new Set<number>();
  let openLine = -1;
  let marker = "";
  let container = false;
  for (let index = 0; index < lines.length; index += 1) {
    if (openLine === -1) {
      for (const [useContainer, view] of [
        [false, plainFenceView(lines[index])],
        [true, containerFenceView(lines[index])],
      ] as const) {
        const fence = FENCE_PATTERN.exec(view);
        if (!fence) continue;
        openLine = index;
        marker = fence[1];
        container = useContainer;
        break;
      }
      continue;
    }

    const view = container ? containerFenceView(lines[index]) : plainFenceView(lines[index]);
    const fence = FENCE_PATTERN.exec(view);
    // 闭合围栏必须同字符、不短于开启围栏，且其后只有空白：否则 ```` 包着的 ``` 示例
    // 会提前结束遮蔽，把示例里的 `#install` 当成标签。
    if (
      fence &&
      fence[1][0] === marker[0] &&
      fence[1].length >= marker.length &&
      view.slice(fence[1].length).trim() === ""
    ) {
      for (let line = openLine; line <= index; line += 1) fenced.add(line);
      openLine = -1;
    }
  }

  const masked = lines.map((line, index) => (fenced.has(index) ? " ".repeat(line.length) : line));
  return maskInlineCode(masked.join("\n"));
}

/**
 * 按 CommonMark 配对行内代码：闭合串必须与开启串等长，中间出现过的等长串即为闭合点。
 * 换行本身不遮蔽，行结构对下游保持原样。
 */
function maskInlineCode(content: string): string {
  if (!content.includes("`")) return content;
  const chars = content.split("");
  let index = 0;
  while (index < content.length) {
    if (content[index] !== "`") {
      index += 1;
      continue;
    }
    let openEnd = index;
    while (content[openEnd] === "`") openEnd += 1;
    const length = openEnd - index;
    let spanEnd = -1;
    let scan = openEnd;
    while (scan < content.length) {
      if (content[scan] !== "`") {
        scan += 1;
        continue;
      }
      let runEnd = scan;
      while (content[runEnd] === "`") runEnd += 1;
      if (runEnd - scan === length) {
        spanEnd = runEnd;
        break;
      }
      scan = runEnd;
    }
    if (spanEnd === -1) {
      index = openEnd;
      continue;
    }
    for (let cursor = index; cursor < spanEnd; cursor += 1) {
      if (chars[cursor] !== "\n") chars[cursor] = " ";
    }
    index = spanEnd;
  }
  return chars.join("");
}

/**
 * 判断 `#` 是否是标签起始位置。
 */
function isTagStart(content: string, hashIndex: number): boolean {
  if (hashIndex === 0) return true;
  return !TAG_BOUNDARY_BLOCKER.test(content[hashIndex - 1]);
}

/**
 * 判断标签名是否可能是正文误识别出的值（纯数字、十六进制色值）。
 */
function isTagName(name: string): boolean {
  if (NUMERIC_TAG.test(name)) return false;
  return !(HEX_COLOR_TAG.test(name) && /\d/.test(name));
}

/** True when `name` can be written as a single inline `#tag` and parsed back unchanged. */
export function isInlineTagName(name: string): boolean {
  return INLINE_TAG_NAME_PATTERN.test(name) && isTagName(name);
}

/**
 * 按解析器自己的判定位置改写正文里的 `#标签`。
 *
 * 只动真正算标签的位置：代码区域、URL hash 片段、更长标签的前缀一律不碰；
 * `rewrite` 返回新名字，返回 `null` 表示该处保持原样。
 */
export function rewriteInlineTags(
  content: string,
  rewrite: (name: string) => string | null
): string {
  if (!content.includes("#")) return content;
  const masked = maskCodeRegions(content);
  const pattern = new RegExp(INLINE_TAG_SOURCE, "g");
  const edits: Array<{ start: number; end: number; target: string }> = [];
  for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
    const name = match[1].trim();
    if (!name || !isTagStart(masked, match.index) || isPartOfUrlHash(masked, match.index)) continue;
    if (!isTagName(name)) continue;
    const target = rewrite(name);
    if (!target || target === name) continue;
    edits.push({ start: match.index, end: match.index + match[0].length, target });
  }
  let next = content;
  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index];
    next = `${next.slice(0, edit.start)}#${edit.target}${next.slice(edit.end)}`;
  }
  return next;
}

/**
 * 判断当前 `#` 是否位于 URL 的 hash 片段内。
 */
export function isPartOfUrlHash(content: string, hashIndex: number): boolean {
  const preview = content.substring(Math.max(0, hashIndex - 200), hashIndex);
  const urlPatterns = [
    /https?:\/\/[^\s<>()]*$/i,
    /(?:^|\s)www\.[^\s<>()]*$/i,
    /(?:^|\s)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}[^\s<>()]*$/i,
    /\]\([^\s<>()]*$/,
  ];
  return urlPatterns.some((pattern) => pattern.test(preview));
}

/**
 * 预计算换行符索引，便于快速换算行列。
 */
function collectNewlineIndices(content: string): number[] {
  const indices: number[] = [];
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === "\n") {
      indices.push(i);
    }
  }
  return indices;
}

/**
 * 基于预计算的换行信息，将字符索引转换为行列号。
 */
function computeLineColumn(
  index: number,
  newlineIndices: number[]
): { line: number; column: number } {
  if (newlineIndices.length === 0) {
    return { line: 1, column: index + 1 };
  }

  let left = 0;
  let right = newlineIndices.length - 1;
  let lastBreakIndex = -1;

  while (left <= right) {
    const mid = Math.floor((left + right) / 2);
    const value = newlineIndices[mid];
    if (value < index) {
      lastBreakIndex = value;
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }

  const line = left + 1; // 行号 = 小于当前位置的换行数量 + 1
  const column = index - lastBreakIndex;

  return { line, column };
}

/**
 * 提取 Markdown 内容中的标签详情。
 *
 * @param content 原始 Markdown 正文
 * @returns 标签详情列表（去重）
 */
export function extractInlineTagDetails(content: string): ParsedTag[] {
  if (!content) return [];

  const searchable = maskCodeRegions(content);
  TAG_PATTERN.lastIndex = 0;
  const newlineIndices = collectNewlineIndices(content);
  const seen = new Map<string, ParsedTag>();

  let match: RegExpExecArray | null = TAG_PATTERN.exec(searchable);
  while (match) {
    const raw = match[0];
    const name = match[1].trim();
    const start = match.index;

    if (
      !name ||
      !isTagStart(searchable, start) ||
      isPartOfUrlHash(searchable, start) ||
      !isTagName(name)
    ) {
      match = TAG_PATTERN.exec(searchable);
      continue;
    }

    if (!seen.has(name)) {
      const end = start + raw.length;
      const { line, column } = computeLineColumn(start, newlineIndices);
      seen.set(name, {
        name,
        raw,
        segments: name.split("/"),
        position: {
          start,
          end,
          line,
          column,
          length: raw.length,
        },
      });
    }

    match = TAG_PATTERN.exec(searchable);
  }

  return Array.from(seen.values()).sort((a, b) => a.position.start - b.position.start);
}

/**
 * 移除标签并清理多余空行、空白字符。
 */
function buildCleanContent(content: string, tagDetails: ParsedTag[]): string {
  if (!content || tagDetails.length === 0) {
    return content?.trim() ?? "";
  }

  const segments: string[] = [];
  let cursor = 0;

  for (const tag of tagDetails) {
    // 默认从标签起始位置开始移除
    let removeStart = tag.position.start;

    // 特殊处理形如 "\#Tag" 的情况：
    // 当标签前紧挨着一个反斜杠时，这个反斜杠通常是为了在原文里“转义” #，
    // 对于我们这种“把标签从正文中剥离”的场景，应当把这个反斜杠一并移除，
    // 否则在标签被清理掉后，会残留一行孤立的 "\"。
    if (removeStart > 0 && content[removeStart - 1] === "\\") {
      removeStart -= 1;
    }

    if (cursor < removeStart) {
      segments.push(content.slice(cursor, removeStart));
    }
    cursor = Math.max(cursor, tag.position.end);
  }

  if (cursor < content.length) {
    segments.push(content.slice(cursor));
  }

  let cleaned = segments.join("");

  // 将多余空白压缩，移除行尾空格与冗余空行
  cleaned = cleaned
    .replace(/[ \t]+/g, " ")
    .replace(/ +$/gm, "")
    .replace(/\r\n/g, "\n");

  const lines = cleaned.split("\n");
  const normalized: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      // 避免连续空行
      if (normalized.length === 0 || normalized[normalized.length - 1] === "") {
        continue;
      }
      normalized.push("");
    } else {
      normalized.push(line);
    }
  }

  return normalized.join("\n").trim();
}

/**
 * 解析 Markdown 内容，返回标签信息与清理后的正文。
 */
export function parseContentTags(content: string): ParseTagsResult {
  const tagDetails = extractInlineTagDetails(content);
  const cleanedContent = buildCleanContent(content, tagDetails);

  return {
    tags: tagDetails,
    cleanedContent,
  };
}

/**
 * 合并显式标签与正文内联标签，作为写入 `posts.tags` 的唯一入口。
 *
 * 保存即解析：正文新增的 `#标签` 随保存落库；读取侧只信存储值，不再用正文二次叠加。
 *
 * 正文拥有自己解析出的标签：`previousContent` 里出现、而新正文不再出现的值会被移除，
 * 因此删掉正文中的 `#标签` 即等于解除标签。正文从未提及的值视为人工指派，始终保留。
 */
export function mergeAuthoredTags(
  explicit: unknown,
  content: string | null | undefined,
  previousContent?: string | null
): string[] {
  const inline = content ? parseContentTags(content).tags.map((tag) => tag.name) : [];
  const next = new Set(normalizeTags(inline));
  const previous = new Set(
    previousContent
      ? normalizeTags(parseContentTags(previousContent).tags.map((tag) => tag.name))
      : []
  );
  const retained = normalizeTags(explicit).filter((tag) => !previous.has(tag) || next.has(tag));
  return [...new Set([...retained, ...normalizeTags(inline)])];
}

/**
 * 简化工具：仅返回清理后的内容。
 */
export function removeInlineTags(content: string): string {
  return parseContentTags(content).cleanedContent;
}
