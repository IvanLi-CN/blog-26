import type { PlaybookMergeChoice, PlaybookMergeConflict } from "./merge";

export type PlaybookMergeRegion =
  | { kind: "stable"; text: string }
  | {
      kind: "conflict";
      conflictId: string;
      base: string;
      local: string;
      remote: string;
    };

interface LineSpan {
  start: number;
  end: number;
}

function normalizeText(text: string | null | undefined) {
  return (text ?? "").replace(/^\uFEFF/u, "").replace(/\r\n?/g, "\n");
}

/** Line count for a merge value; CRLF merge values keep a trailing CR on each line. */
function conflictValueLines(value: string | null | undefined) {
  const normalized = (value ?? "").replace(/^\uFEFF/u, "").replace(/\r\n/g, "\n");
  return normalized.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

function frontmatterLineCount(text: string) {
  const lines = text.split("\n");
  if (lines[0] !== "---") return 0;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index] === "---") return index + 1;
  }
  return 0;
}

function frontmatterClosingLine(text: string) {
  const count = frontmatterLineCount(text);
  return count > 0 ? count - 1 : null;
}

function frontmatterFieldSpan(lines: string[], start: number): LineSpan {
  const first = lines[start] ?? "";
  const colon = first.indexOf(":");
  const valuePart = colon >= 0 ? first.slice(colon + 1).trim() : "";
  const blockScalar = /^[|>][0-9+-]*$/u.test(valuePart);
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end] ?? "";
    if (/^\s+/u.test(line)) {
      end += 1;
      continue;
    }
    if (blockScalar) {
      if (line.trim() === "") {
        let next = end + 1;
        while (next < lines.length && (lines[next] ?? "").trim() === "") next += 1;
        if (next < lines.length && /^\s+/u.test(lines[next] ?? "")) {
          end += 1;
          continue;
        }
      }
      break;
    }
    if (/^-\s|^-$/u.test(line)) {
      end += 1;
      continue;
    }
    if (line.trim() === "") {
      let next = end + 1;
      while (next < lines.length && (lines[next] ?? "").trim() === "") next += 1;
      const nextLine = lines[next] ?? "";
      if (/^\s+/u.test(nextLine) || /^-\s|^-$/u.test(nextLine)) {
        end += 1;
        continue;
      }
    }
    break;
  }
  return { start, end };
}

function conflictSpan(input: {
  conflict: PlaybookMergeConflict;
  side: "local" | "remote" | "base";
  text: string | null;
}): LineSpan | null {
  const { conflict, side, text } = input;
  if (text === null) return null;
  const normalized = normalizeText(text);
  const lines = normalized.split("\n");
  if (conflict.target === "file") return { start: 0, end: lines.length };
  const line =
    side === "local"
      ? conflict.localLine
      : side === "remote"
        ? conflict.remoteLine
        : conflict.baseLine;
  if (conflict.target === "frontmatter") {
    if (line === null) {
      const index = frontmatterClosingLine(normalized) ?? lines.length;
      return { start: index, end: index };
    }
    const start = line - 1;
    if (start < 0 || start >= lines.length) {
      const index = frontmatterClosingLine(normalized) ?? lines.length;
      return { start: index, end: index };
    }
    return frontmatterFieldSpan(lines, start);
  }
  const offset = frontmatterLineCount(normalized);
  const valueLines = conflictValueLines(conflict[side]);
  const value = valueLines.join("\n");
  if (line === null) {
    const index = Math.max(offset, lines.length);
    return { start: index, end: index };
  }
  const start = Math.max(offset, Math.min(offset + line - 1, lines.length));
  if (value === "") return { start, end: start };
  const count = valueLines.length;
  return { start, end: Math.min(lines.length, start + count) };
}

function sliceLines(lines: string[], span: LineSpan | null) {
  if (!span) return "";
  return lines.slice(span.start, span.end).join("\n");
}

function lineStarts(lines: string[]) {
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  return starts;
}

function lineEndOffset(text: string, lines: string[], starts: number[], index: number) {
  if (index < 0 || index >= lines.length) return text.length;
  const start = starts[index];
  const line = lines[index];
  if (start === undefined || line === undefined) return text.length;
  return start + line.length;
}

function lineStartOffset(text: string, starts: number[], index: number) {
  if (index < 0) return 0;
  if (index >= starts.length) return text.length;
  return starts[index] ?? text.length;
}

/**
 * Build the same three-way region shape used by the content repository diff
 * surface, keeping Playbook conflict ids attached to each conflict region.
 */
export function buildPlaybookMergeRegions(input: {
  localText: string | null;
  remoteText: string | null;
  baseText: string | null;
  conflicts: PlaybookMergeConflict[];
}): PlaybookMergeRegion[] {
  const localText = normalizeText(input.localText);
  const remoteText = normalizeText(input.remoteText);
  const baseText = normalizeText(input.baseText);
  const fileConflicts = input.conflicts.filter((conflict) => conflict.target === "file");
  if (fileConflicts.length > 0) {
    return fileConflicts.map((conflict) => ({
      kind: "conflict" as const,
      conflictId: conflict.id,
      base: normalizeText(input.baseText ?? conflict.base),
      local: normalizeText(input.localText ?? conflict.local),
      remote: normalizeText(input.remoteText ?? conflict.remote),
    }));
  }

  const localLines = localText.split("\n");
  const remoteLines = remoteText.split("\n");
  const baseLines = baseText.split("\n");
  const localStarts = lineStarts(localLines);
  const entries = input.conflicts
    .map((conflict, order) => {
      const local = conflictSpan({ conflict, side: "local", text: input.localText });
      const remote = conflictSpan({ conflict, side: "remote", text: input.remoteText });
      const base = conflictSpan({ conflict, side: "base", text: input.baseText });
      return { conflict, order, local, remote, base };
    })
    .sort((left, right) => {
      const leftStart = left.local?.start ?? 0;
      const rightStart = right.local?.start ?? 0;
      return leftStart - rightStart || left.order - right.order;
    });

  const regions: PlaybookMergeRegion[] = [];
  let cursor = 0;
  for (const entry of entries) {
    const localSpan = entry.local;
    if (!localSpan) continue;
    const conflictStart = lineStartOffset(localText, localStarts, localSpan.start);
    const conflictEnd =
      localSpan.end > localSpan.start
        ? lineEndOffset(localText, localLines, localStarts, localSpan.end - 1)
        : conflictStart;
    const safeStart = Math.max(cursor, Math.min(conflictStart, localText.length));
    const safeEnd = Math.max(safeStart, Math.min(conflictEnd, localText.length));
    if (safeStart > cursor) {
      regions.push({ kind: "stable", text: localText.slice(cursor, safeStart) });
    }
    regions.push({
      kind: "conflict",
      conflictId: entry.conflict.id,
      base: sliceLines(baseLines, entry.base),
      local: localText.slice(safeStart, safeEnd),
      remote: sliceLines(remoteLines, entry.remote),
    });
    cursor = Math.max(cursor, safeEnd);
  }
  if (cursor < localText.length) {
    regions.push({ kind: "stable", text: localText.slice(cursor) });
  }
  return regions;
}

/**
 * Recover per-conflict choices from the text currently held by the active diff
 * editor. Inline and split modes only expose an editable local buffer, while
 * three-way mode stores decisions alongside its result buffer.
 */
export function derivePlaybookResolutions(
  regions: PlaybookMergeRegion[],
  input: string
): Map<string, PlaybookMergeChoice> {
  const text = normalizeText(input);
  const choices = new Map<string, PlaybookMergeChoice>();
  let cursor = 0;
  let previousConflictConsumed = false;
  for (let index = 0; index < regions.length; index += 1) {
    const region = regions[index];
    if (region.kind === "stable") {
      previousConflictConsumed = false;
      if (!region.text) continue;
      const found = text.indexOf(region.text, cursor);
      if (found !== -1) cursor = found + region.text.length;
      continue;
    }
    const local = normalizeText(region.local);
    const remote = normalizeText(region.remote);
    let choice: PlaybookMergeChoice = "local";
    let end = cursor;
    const localAt = text.startsWith(local, cursor);
    const remoteAt = text.startsWith(remote, cursor);
    if (local === remote) {
      choice = "local";
      end = localAt ? cursor + local.length : cursor;
    } else if (local.length === 0) {
      const remoteMatch = matchValueAt(text, remote, cursor, previousConflictConsumed);
      if (
        remoteMatch !== -1 &&
        followingStableMatches(regions, index, text, remoteMatch + remote.length)
      ) {
        choice = "remote";
        end = remoteMatch + remote.length;
      }
    } else if (remote.length === 0) {
      const localMatch = matchValueAt(text, local, cursor, previousConflictConsumed);
      if (
        localMatch !== -1 &&
        followingStableMatches(regions, index, text, localMatch + local.length)
      ) {
        choice = "local";
        end = localMatch + local.length;
      } else {
        choice = "remote";
        end = cursor;
      }
    } else if (localAt && remoteAt) {
      if (remote.length > local.length) {
        choice = "remote";
        end = cursor + remote.length;
      } else {
        choice = "local";
        end = cursor + local.length;
      }
    } else if (localAt) {
      choice = "local";
      end = cursor + local.length;
    } else if (remoteAt) {
      choice = "remote";
      end = cursor + remote.length;
    } else {
      const localIndex = text.indexOf(local, cursor);
      const remoteIndex = text.indexOf(remote, cursor);
      if (
        localIndex !== -1 &&
        (remoteIndex === -1 ||
          localIndex < remoteIndex ||
          (localIndex === remoteIndex && local.length >= remote.length))
      ) {
        choice = "local";
        end = localIndex + local.length;
      } else if (remoteIndex !== -1) {
        choice = "remote";
        end = remoteIndex + remote.length;
      }
    }
    choices.set(region.conflictId, choice);
    previousConflictConsumed = end > cursor;
    if (end >= cursor) cursor = end;
  }
  return choices;
}

/** Match a value at the cursor, allowing a line break only after a consumed adjacent conflict. */
function matchValueAt(text: string, value: string, cursor: number, allowNewlineSkip: boolean) {
  if (text.startsWith(value, cursor)) return cursor;
  if (allowNewlineSkip && text[cursor] === "\n" && text.startsWith(value, cursor + 1))
    return cursor + 1;
  return -1;
}

/** An empty-side conflict only chose the non-empty side if the following stable text aligns. */
function followingStableMatches(
  regions: PlaybookMergeRegion[],
  index: number,
  text: string,
  end: number
) {
  let next = index + 1;
  while (next < regions.length) {
    const region = regions[next];
    if (!region) return true;
    if (region.kind === "conflict") return true;
    if (!region.text) {
      next += 1;
      continue;
    }
    if (text.startsWith(region.text, end)) return true;
    return text[end] === "\n" && text.startsWith(region.text, end + 1);
  }
  return true;
}
