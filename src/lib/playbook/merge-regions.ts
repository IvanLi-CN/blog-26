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

function frontmatterLineCount(text: string) {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return 0;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.trim() === "---") return index + 1;
  }
  return 0;
}

function frontmatterFieldSpan(lines: string[], start: number): LineSpan {
  let end = start + 1;
  while (end < lines.length && /^\s+/u.test(lines[end] ?? "")) end += 1;
  return { start, end };
}

function conflictSpan(input: {
  conflict: PlaybookMergeConflict;
  side: "local" | "remote" | "base";
  text: string | null;
}): LineSpan | null {
  const { conflict, side, text } = input;
  if (text === null) return null;
  if (conflict.target === "file") return { start: 0, end: text.split("\n").length };
  const line =
    side === "local"
      ? conflict.localLine
      : side === "remote"
        ? conflict.remoteLine
        : conflict.baseLine;
  if (line === null) return null;
  const lines = text.split("\n");
  const offset = conflict.target === "body" ? frontmatterLineCount(text) : 0;
  const start = offset + line - 1;
  if (start < 0 || start >= lines.length) return null;
  if (conflict.target === "frontmatter") return frontmatterFieldSpan(lines, start);
  const value = conflict[side] ?? "";
  const count = Math.max(1, value.split("\n").length);
  return { start, end: Math.min(lines.length, start + count) };
}

function sliceLines(lines: string[], span: LineSpan | null) {
  if (!span) return "";
  return lines.slice(span.start, span.end).join("\n");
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
  const localText = input.localText ?? "";
  const remoteText = input.remoteText ?? "";
  const baseText = input.baseText ?? "";
  const fileConflicts = input.conflicts.filter((conflict) => conflict.target === "file");
  if (fileConflicts.length > 0) {
    return fileConflicts.map((conflict) => ({
      kind: "conflict" as const,
      conflictId: conflict.id,
      base: baseText,
      local: localText,
      remote: remoteText,
    }));
  }

  const localLines = localText.split("\n");
  const remoteLines = remoteText.split("\n");
  const baseLines = baseText.split("\n");
  const entries = input.conflicts
    .map((conflict, order) => {
      const local = conflictSpan({ conflict, side: "local", text: input.localText });
      const remote = conflictSpan({ conflict, side: "remote", text: input.remoteText });
      const base = conflictSpan({ conflict, side: "base", text: input.baseText });
      return { conflict, order, local, remote, base };
    })
    .filter((entry) => entry.local !== null)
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
    if (localSpan.start > cursor) {
      regions.push({
        kind: "stable",
        text: localLines.slice(cursor, localSpan.start).join("\n"),
      });
    }
    regions.push({
      kind: "conflict",
      conflictId: entry.conflict.id,
      base: sliceLines(baseLines, entry.base) || entry.conflict.base || "",
      local: sliceLines(localLines, localSpan) || entry.conflict.local || "",
      remote: sliceLines(remoteLines, entry.remote) || entry.conflict.remote || "",
    });
    cursor = Math.max(cursor, localSpan.end);
  }
  if (cursor < localLines.length) {
    regions.push({ kind: "stable", text: localLines.slice(cursor).join("\n") });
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
  text: string
): Map<string, PlaybookMergeChoice> {
  const choices = new Map<string, PlaybookMergeChoice>();
  let cursor = 0;
  for (const region of regions) {
    if (region.kind === "stable") {
      if (!region.text) continue;
      const found = text.indexOf(region.text, cursor);
      if (found !== -1) cursor = found + region.text.length;
      continue;
    }
    const { local, remote } = region;
    let choice: PlaybookMergeChoice = "local";
    let end = cursor;
    if (local === remote) {
      choice = "local";
      end = cursor + local.length;
    } else if (local.length === 0 && remote.length > 0) {
      if (text.startsWith(remote, cursor)) {
        choice = "remote";
        end = cursor + remote.length;
      }
    } else if (remote.length === 0 && local.length > 0) {
      if (text.startsWith(local, cursor)) {
        choice = "local";
        end = cursor + local.length;
      } else {
        choice = "remote";
        end = cursor;
      }
    } else {
      const localAt = text.startsWith(local, cursor);
      const remoteAt = text.startsWith(remote, cursor);
      if (localAt && !remoteAt) {
        choice = "local";
        end = cursor + local.length;
      } else if (remoteAt && !localAt) {
        choice = "remote";
        end = cursor + remote.length;
      } else {
        const localIndex = text.indexOf(local, cursor);
        const remoteIndex = text.indexOf(remote, cursor);
        if (localIndex !== -1 && (remoteIndex === -1 || localIndex <= remoteIndex)) {
          choice = "local";
          end = localIndex + local.length;
        } else if (remoteIndex !== -1) {
          choice = "remote";
          end = remoteIndex + remote.length;
        }
      }
    }
    choices.set(region.conflictId, choice);
    if (end >= cursor) cursor = end;
  }
  return choices;
}
