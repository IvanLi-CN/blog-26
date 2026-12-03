export const MEMO_CARD_PREVIEW_MAX_CHARS = 4000;

function splitTopLevelBlocks(content: string) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let buffer: string[] = [];
  let fence: string | null = null;

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (line.trim().startsWith(fence)) fence = null;
    }

    buffer.push(line);
    if (!fence && line.trim() === "") {
      const block = buffer.join("\n").trim();
      if (block) blocks.push(block);
      buffer = [];
    }
  }

  const last = buffer.join("\n").trim();
  if (last) blocks.push(last);
  return blocks;
}

/**
 * Keeps a card preview to whole top-level Markdown blocks. A single block that
 * exceeds the budget yields an empty preview so the card falls back to its
 * server-produced excerpt instead of mounting an unbounded renderer.
 */
export function buildMemoCardPreview(
  content: string | null | undefined,
  maxChars = MEMO_CARD_PREVIEW_MAX_CHARS
) {
  if (!content?.trim()) return "";
  let preview = "";

  for (const block of splitTopLevelBlocks(content)) {
    const next = preview ? `${preview}\n\n${block}` : block;
    if (next.length > maxChars) return preview;
    preview = next;
  }

  return preview;
}
