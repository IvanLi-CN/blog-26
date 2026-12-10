/**
 * Markdown 内容处理工具函数
 */

function normalizeHeadingLabel(value: string): string {
  return value
    .trim()
    .replace(/\[(.*?)\]\([^)]+\)/g, "$1")
    .replace(/[*_~`]/g, "")
    .replace(/\\(\\|`|\\*|_|\\{|\\}|\\[|\\]|\\(|\\)|\\+|#|\\.|!|-)/g, "$1")
    .replace(/\s+/g, " ");
}

/**
 * 当正文首个一级标题与详情页外层标题一致时，移除正文里的重复标题。
 */
export function stripMatchingLeadingTitleHeading(
  content: string,
  title: string | null | undefined
): string {
  if (!content?.trim() || !title?.trim()) return content ?? "";

  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  const normalizedTitle = normalizeHeadingLabel(title);

  let cursor = 0;
  while (cursor < lines.length && lines[cursor]?.trim() === "") {
    cursor += 1;
  }

  if (cursor >= lines.length) {
    return content;
  }

  const currentLine = lines[cursor] ?? "";
  const atxHeading = currentLine.match(/^#{1,3}\s+(.+?)\s*#*\s*$/u);
  if (atxHeading?.[1]) {
    if (normalizeHeadingLabel(atxHeading[1]) !== normalizedTitle) {
      return content;
    }

    let start = cursor + 1;
    while (start < lines.length && lines[start]?.trim() === "") {
      start += 1;
    }
    return lines.slice(start).join(newline);
  }

  const underline = lines[cursor + 1]?.trim() ?? "";
  if (underline && /^=+\s*$/u.test(underline)) {
    if (normalizeHeadingLabel(currentLine) !== normalizedTitle) {
      return content;
    }

    let start = cursor + 2;
    while (start < lines.length && lines[start]?.trim() === "") {
      start += 1;
    }
    return lines.slice(start).join(newline);
  }

  // 旧数据可能只留下标题文本而没有 Markdown 标记；
  // 首行与卡片标题一致时同样视为重复标题。
  if (normalizeHeadingLabel(currentLine) === normalizedTitle) {
    let start = cursor + 1;
    while (start < lines.length && lines[start]?.trim() === "") {
      start += 1;
    }
    return lines.slice(start).join(newline);
  }

  return content;
}

/**
 * 智能截断 Markdown 内容，保持语法完整性
 * @param content - 原始 Markdown 内容
 * @param maxLength - 最大字符长度（大致）
 * @param maxParagraphs - 最大段落数
 * @returns 截断后的 Markdown 内容
 */
export function smartTruncateMarkdown(
  content: string,
  maxLength: number = 200,
  maxParagraphs: number = 3
): string {
  if (!content?.trim()) return "";

  // 按段落分割内容
  const paragraphs = content
    .split(/\n\s*\n/) // 按空行分割段落
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  if (paragraphs.length === 0) return "";

  let result = "";
  let currentLength = 0;
  let paragraphCount = 0;

  for (const paragraph of paragraphs) {
    // 检查是否超过段落数限制
    if (paragraphCount >= maxParagraphs) break;

    // 检查添加这个段落是否会超过长度限制
    const potentialLength = currentLength + paragraph.length + (result ? 2 : 0); // +2 for \n\n

    if (potentialLength > maxLength && result) {
      // 如果已经有内容且会超长，就停止
      break;
    }

    // 添加段落
    if (result) {
      result += "\n\n";
      currentLength += 2;
    }
    result += paragraph;
    currentLength += paragraph.length;
    paragraphCount++;
  }

  // 如果截断了内容，添加省略号
  const wasTruncated =
    paragraphCount < paragraphs.length || currentLength < content.replace(/\s+/g, " ").length;

  if (wasTruncated) {
    result += "\n\n...";
  }

  return result;
}

function cleanMarkdownText(content: string, preserveCode = false): string {
  const codeBlocks: string[] = [];
  const inlineCode: string[] = [];
  const withCodePlaceholders = content
    .replace(/\r\n?/g, "\n")
    // 保留代码块时先替换为占位符，避免后续行内规则改写代码内容
    .replace(/```[^\n]*\n([\s\S]*?)```/g, (_match, code: string) => {
      if (!preserveCode) return "\n\n";
      const index = codeBlocks.push(code.trim()) - 1;
      return `\n\n@@CODE${index}@@\n\n`;
    })
    .replace(/~~~[^\n]*\n([\s\S]*?)~~~/g, (_match, code: string) => {
      if (!preserveCode) return "\n\n";
      const index = codeBlocks.push(code.trim()) - 1;
      return `\n\n@@CODE${index}@@\n\n`;
    })
    // 行内代码先占位，避免 HTML 标签和链接规则删除代码里的尖括号
    .replace(/`([^`]+)`/g, (_match, code: string) => {
      const index = inlineCode.push(code) - 1;
      return `@@INLINE${index}@@`;
    });

  const text = withCodePlaceholders
    // 移除 HTML 注释
    .replace(/<!--[\s\S]*?-->/g, "")
    // 移除脚注与链接引用定义
    .replace(/^ {0,3}\[\^[^\]]+\]:.*$/gm, "")
    .replace(/^ {0,3}\[[^\]]+\]:\s*\S+.*$/gm, "")
    // 移除分隔线
    .replace(/^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/gm, "")
    // 移除图片（必须先于链接）
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "")
    // 自动链接保留 URL / 邮箱 / 其它 scheme 文本
    .replace(/<((?:[a-zA-Z][a-zA-Z0-9+.-]*:)[^>\s]+|[^<>\s@]+@[^<>\s@]+)>?/g, "$1")
    // 行内链接与引用式链接保留文本
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    // 移除脚注引用与剩余 HTML 标签
    .replace(/\[\^[^\]]+\]/g, "")
    // 保留 HTML 换行
    .replace(/<br\s*\/?>/gi, "\n")
    // 只移除真正的标签，且不跨行匹配，避免把 “< 2.0” 之类的正文当成标签
    .replace(/<\/?[a-zA-Z][^>\n]*>/g, " ")
    // 移除标题标记
    .replace(/^ {0,3}#{1,6}\s+/gm, "")
    // 移除引用标记
    .replace(/^ {0,3}>\s?/gm, "")
    // 移除列表标记与任务复选框
    .replace(/^ {0,3}[-*+]\s+(?:\[[ xX]\]\s*)?/gm, "")
    .replace(/^ {0,3}\d+[.)]\s+/gm, "")
    // 移除强调与删除线；行内代码已占位
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    // 只处理词边界上的下划线强调，避免改写 snake_case 和 URL
    .replace(/(^|[^\p{L}\p{N}_])_([^_\n]+)_(?=$|[^\p{L}\p{N}_])/gmu, "$1$2")
    // 还原 Markdown 转义字符
    .replace(/\\([\\`*_{}[\]()#+\-.!>])/g, "$1")
    // 移除多余的空白
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const withInlineCode = text.replace(
    /@@INLINE(\d+)@@/g,
    (_match, index: string) => inlineCode[Number(index)] ?? ""
  );
  return withInlineCode.replace(
    /@@CODE(\d+)@@/g,
    (_match, index: string) => codeBlocks[Number(index)] ?? ""
  );
}

function truncateExcerpt(text: string, maxLength: number, preserveLineBreaks: boolean): string {
  if (text.length <= maxLength) return text;
  if (maxLength <= 3) return text.slice(0, maxLength);
  const slice = text.slice(0, maxLength - 3);
  if (!preserveLineBreaks) {
    return `${slice.replace(/\s+\S*$/, "")}...`;
  }
  const lastBreak = slice.lastIndexOf("\n");
  if (lastBreak >= slice.length * 0.5) return `${slice.slice(0, lastBreak).trimEnd()}...`;
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= slice.length * 0.8) return `${slice.slice(0, lastSpace).trimEnd()}...`;
  return `${slice.trimEnd()}...`;
}

/**
 * 提取 Markdown 内容的单行纯文本摘要，适合 meta description、RSS 等场景。
 */
export function extractTextSummary(content: string, maxLength: number = 150): string {
  if (!content?.trim()) return "";
  const text = cleanMarkdownText(content).replace(/\s+/g, " ").trim();
  return truncateExcerpt(text, maxLength, false);
}

/**
 * 提取保留段落换行的纯文本摘要，适合 Memo 卡片等阅读面。
 */
export function extractTextExcerpt(content: string, maxLength: number = 150): string {
  if (!content?.trim()) return "";
  const text = cleanMarkdownText(content, true);
  return truncateExcerpt(text, maxLength, true);
}

export const MEMO_EXCERPT_MAX_LENGTH = 200;

/**
 * Memo 卡片摘要：保留段落换行，并去掉与卡片标题重复的首个标题。
 */
export function buildMemoExcerpt(
  content: string,
  title?: string | null,
  maxLength: number = MEMO_EXCERPT_MAX_LENGTH
): string {
  return extractTextExcerpt(stripMatchingLeadingTitleHeading(content, title), maxLength);
}

/**
 * 已经清洗过的 Memo 摘要：只做首行标题去重和纯文本截断，不重新解析 Markdown。
 */
export function buildStoredMemoExcerpt(
  excerpt: string,
  title?: string | null,
  maxLength: number = MEMO_EXCERPT_MAX_LENGTH
): string {
  if (!excerpt?.trim()) return "";
  return truncateExcerpt(stripMatchingLeadingTitleHeading(excerpt, title), maxLength, true);
}

/**
 * 标题回退：优先单行摘要，纯代码内容再退回保留代码的单行文本。
 */
export function deriveContentTitle(content: string, maxLength = 80): string {
  return (
    extractTextSummary(content, maxLength) ||
    extractTextExcerpt(content, maxLength).replace(/\s+/g, " ").trim()
  )
    .replace(/\.{3}$/u, "")
    .trim();
}

/**
 * Memo 标题展示文本。标题字段按纯文本展示，自动标题可能仍带有 Markdown
 * 链接或强调语法；这里只去掉标记，保留可读文本。
 */
export function toMemoTitleText(title?: string | null): string {
  if (!title?.trim()) return "";
  return cleanMarkdownText(title, false).replace(/\s+/g, " ").trim();
}

/**
 * 检查 Markdown 内容是否包含特定元素
 * @param content - Markdown 内容
 * @returns 包含的元素类型
 */
export function analyzeMarkdownContent(content: string) {
  if (!content?.trim()) {
    return {
      hasHeadings: false,
      hasLists: false,
      hasLinks: false,
      hasImages: false,
      hasCode: false,
      hasBlockquotes: false,
      hasTables: false,
      wordCount: 0,
      estimatedReadingTime: 0,
    };
  }

  const hasHeadings = /^#{1,6}\s+/m.test(content);
  const hasLists = /^[-*+]\s+|^\d+\.\s+/m.test(content);
  const hasLinks = /\[([^\]]+)\]\([^)]+\)/.test(content);
  const hasImages = /!\[([^\]]*)\]\([^)]+\)/.test(content);
  const hasCode = /```[\s\S]*?```|`[^`]+`/.test(content);
  const hasBlockquotes = /^>\s+/m.test(content);
  const hasTables = /\|.*\|/.test(content);

  // 计算字数（中文字符和英文单词）
  const chineseChars = (content.match(/[\u4e00-\u9fff]/g) || []).length;
  const englishWords = (content.match(/[a-zA-Z]+/g) || []).length;
  const wordCount = chineseChars + englishWords;

  // 估算阅读时间（中文200字/分钟，英文200词/分钟）
  const estimatedReadingTime = Math.ceil(wordCount / 200);

  return {
    hasHeadings,
    hasLists,
    hasLinks,
    hasImages,
    hasCode,
    hasBlockquotes,
    hasTables,
    wordCount,
    estimatedReadingTime,
  };
}

/**
 * 为预览优化 Markdown 内容
 * @param content - 原始内容
 * @param options - 优化选项
 * @returns 优化后的内容
 */
export function optimizeForPreview(
  content: string,
  options: {
    maxLength?: number;
    maxParagraphs?: number;
    removeImages?: boolean;
    simplifyHeadings?: boolean;
  } = {}
): string {
  const {
    maxLength = 200,
    maxParagraphs = 3,
    removeImages = false,
    simplifyHeadings = true,
  } = options;

  if (!content?.trim()) return "";

  let optimized = content;

  // 移除图片（可选）
  if (removeImages) {
    optimized = optimized.replace(/!\[([^\]]*)\]\([^)]+\)/g, "");
  }

  // 简化标题层级（可选）
  if (simplifyHeadings) {
    // 将所有标题降级，最高为 h2
    optimized = optimized.replace(/^#{4,6}\s+/gm, "### ");
    optimized = optimized.replace(/^#{3}\s+/gm, "### ");
    optimized = optimized.replace(/^#{2}\s+/gm, "## ");
    optimized = optimized.replace(/^#{1}\s+/gm, "# ");
  }

  // 智能截断
  return smartTruncateMarkdown(optimized, maxLength, maxParagraphs);
}

/**
 * 智能截断 Markdown，但保留 data:image;base64 图片不被截断破坏
 *
 * 实现思路：
 * 1. 先用占位符替换所有 data:image;base64 的 URL，显著缩短字符串长度，避免被粗暴截断
 * 2. 使用 smartTruncateMarkdown 对替换后的内容进行段落级截断（保持 Markdown 结构）
 * 3. 将占位符还原为原始的 base64 URL，确保图片能够正常渲染
 */
export function truncateMarkdownPreserveDataImages(
  content: string,
  maxLength: number = 300,
  maxParagraphs: number = 2
): string {
  if (!content?.trim()) return "";

  // 1) 提取并替换 data:image;base64 段为占位符，保留原始的 Markdown 图片语法
  const placeholders: string[] = [];
  let replaced = content;

  // 匹配 ![alt](data:image/...base64,...) 形式，alt 可为空
  const dataImgRegex =
    /(!\[[^\]]*\]\()\s*(data:image\/[a-zA-Z.+-]+;base64,[A-Za-z0-9+/=]+)\s*(\))/g;
  replaced = replaced.replace(dataImgRegex, (_m, p1, url, p3) => {
    const idx = placeholders.push(url) - 1;
    return `${p1}__DATAIMG_${idx}__${p3}`;
  });

  // 2) 对替换后的内容做段落级安全截断
  const truncated = smartTruncateMarkdown(replaced, maxLength, maxParagraphs);

  // 3) 还原占位符
  const restored = truncated.replace(/__DATAIMG_(\d+)__/g, (_m, n) => {
    const i = Number(n);
    return placeholders[i] || "";
  });

  return restored;
}
