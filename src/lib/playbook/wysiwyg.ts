import type { Node, Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const ALLOWED_NODES: Record<string, true> = {
  root: true,
  heading: true,
  paragraph: true,
  text: true,
  emphasis: true,
  strong: true,
  delete: true,
  inlineCode: true,
  link: true,
  image: true,
  list: true,
  listItem: true,
  blockquote: true,
  code: true,
  thematicBreak: true,
  table: true,
  tableRow: true,
  tableCell: true,
  break: true,
};

const processor = unified().use(remarkParse).use(remarkGfm);

export type WysiwygSupport =
  | { supported: true }
  | { supported: false; reason: string; nodeTypes: string[] };

export type WysiwygSpliceResult =
  | { ok: true; body: string; changedBlocks: number }
  | { ok: false; reason: string; changedBlocks: number };

function parseBody(body: string): Root {
  return processor.parse(body);
}

function unsupportedNodes(root: Node): string[] {
  const found = new Set<string>();
  const walk = (node: Node) => {
    if (!ALLOWED_NODES[node.type]) found.add(node.type);
    for (const child of "children" in node && Array.isArray(node.children) ? node.children : []) {
      walk(child as Node);
    }
  };
  walk(root);
  return [...found].sort();
}

export function detectWysiwygSupport(body: string): WysiwygSupport {
  const nodeTypes = unsupportedNodes(parseBody(body));
  if (nodeTypes.length === 0) return { supported: true };
  return {
    supported: false,
    reason: `Markdown 包含 WYSIWYG 不支持的结构：${nodeTypes.join(", ")}`,
    nodeTypes,
  };
}

function blockSlices(body: string): Array<{ text: string; start: number; end: number }> | null {
  const root = parseBody(body);
  const blocks: Array<{ text: string; start: number; end: number }> = [];
  for (const node of root.children as RootContent[]) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return null;
    blocks.push({ text: body.slice(start, end), start, end });
  }
  return blocks;
}

function normalizeBlock(text: string) {
  return text.trim();
}

/**
 * Replaces only changed top-level blocks in the original body with their edited
 * serialization. Unchanged blocks keep their original bytes. Returns unsafe when
 * the block count changes, positions are unavailable, or the edited body leaves
 * the supported subset.
 */
export function spliceMarkdownBlocks(
  originalBody: string,
  editedBody: string
): WysiwygSpliceResult {
  const support = detectWysiwygSupport(editedBody);
  if (!support.supported) return { ok: false, reason: support.reason, changedBlocks: 0 };

  const original = blockSlices(originalBody);
  const edited = blockSlices(editedBody);
  if (!original || !edited)
    return { ok: false, reason: "Markdown 块缺少位置信息，无法安全拼接", changedBlocks: 0 };
  if (original.length !== edited.length)
    return {
      ok: false,
      reason: "顶层块数量发生变化，无法保证未修改区域",
      changedBlocks: Math.abs(original.length - edited.length),
    };

  const changed: number[] = [];
  for (let index = 0; index < original.length; index += 1) {
    if (normalizeBlock(original[index]?.text ?? "") !== normalizeBlock(edited[index]?.text ?? ""))
      changed.push(index);
  }
  if (changed.length === 0) return { ok: true, body: originalBody, changedBlocks: 0 };

  let body = originalBody;
  for (const index of changed.reverse()) {
    const block = original[index];
    const replacement = edited[index];
    if (!block || !replacement) continue;
    body = `${body.slice(0, block.start)}${replacement.text}${body.slice(block.end)}`;
  }
  const reparsed = blockSlices(body);
  if (
    !reparsed ||
    reparsed.length !== edited.length ||
    reparsed.some(
      (block, index) => normalizeBlock(block.text) !== normalizeBlock(edited[index]?.text ?? "")
    )
  )
    return {
      ok: false,
      reason: "拼接结果改变了顶层块结构，无法保证未修改区域",
      changedBlocks: changed.length,
    };

  return { ok: true, body, changedBlocks: changed.length };
}
