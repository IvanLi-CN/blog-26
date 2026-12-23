import type { PlaybookMergeChoice, PlaybookMergeConflict } from "./merge";

export type PlaybookMergeRegion =
  | { kind: "stable"; text: string }
  | {
      kind: "conflict";
      conflictId: string;
      base: string;
      local: string;
      remote: string;
      field?: string | null;
      format?: "json";
    };

interface LineSpan {
  start: number;
  end: number;
}

function normalizeText(text: string | null | undefined) {
  return (text ?? "").replace(/^\uFEFF/u, "").replace(/\r\n?/g, "\n");
}

interface RawTextMap {
  raw: string;
  normalized: string;
  /** Maps each normalized boundary index to its raw offset. */
  offsets: number[];
}

/** Normalize line endings while keeping a map back to the original raw string. */
function mapText(text: string | null | undefined): RawTextMap {
  const raw = text ?? "";
  let normalized = "";
  const offsets = [0];
  let index = raw.startsWith("\uFEFF") ? 1 : 0;
  while (index < raw.length) {
    const char = raw[index];
    if (char === "\r") {
      normalized += "\n";
      index += raw[index + 1] === "\n" ? 2 : 1;
    } else {
      normalized += char;
      index += 1;
    }
    offsets.push(index);
  }
  return { raw, normalized, offsets };
}

function sliceRawText(map: RawTextMap, start: number, end: number) {
  const safeStart = Math.max(0, Math.min(start, map.normalized.length));
  const safeEnd = Math.max(safeStart, Math.min(end, map.normalized.length));
  const rawStart = map.offsets[safeStart] ?? 0;
  const rawEnd = map.offsets[safeEnd] ?? map.raw.length;
  return map.raw.slice(rawStart, rawEnd);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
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

function frontmatterFieldOrder(text: string) {
  const normalized = normalizeText(text);
  const lines = normalized.split("\n");
  const count = frontmatterLineCount(normalized);
  if (count === 0) return [];
  const fields: string[] = [];
  for (let index = 1; index < count - 1; index += 1) {
    const match = /^([^\s:#][^:]*?)\s*:/u.exec(lines[index] ?? "");
    if (match?.[1]) fields.push(match[1].trim());
  }
  return fields;
}

function frontmatterFieldLineIndex(text: string, field: string) {
  const normalized = normalizeText(text);
  const lines = normalized.split("\n");
  const count = frontmatterLineCount(normalized);
  if (count === 0) return null;
  const pattern = new RegExp(`^\\s*${escapeRegExp(field)}\\s*:`, "u");
  for (let index = 1; index < count - 1; index += 1) {
    if (pattern.test(lines[index] ?? "")) return index;
  }
  return null;
}

/** Place a deleted frontmatter field where its next surviving field sits. */
function deletedFrontmatterAnchor(input: {
  field: string | null;
  localText: string;
  remoteText: string | null;
  baseText: string | null;
}) {
  if (!input.field) return null;
  const reference = input.remoteText ?? input.baseText;
  if (reference === null) return null;
  const order = frontmatterFieldOrder(reference);
  const position = order.indexOf(input.field);
  if (position === -1) return null;
  for (let index = position + 1; index < order.length; index += 1) {
    const next = order[index];
    if (!next) continue;
    const line = frontmatterFieldLineIndex(input.localText, next);
    if (line !== null) return line;
  }
  return frontmatterClosingLine(normalizeText(input.localText));
}

function jsonClosingLine(text: string) {
  const lines = normalizeText(text).split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const trimmed = (lines[index] ?? "").trim();
    if (trimmed === "}" || trimmed === "]") return index;
  }
  return lines.length;
}

function jsonFieldOrder(text: string) {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return Object.keys(parsed as Record<string, unknown>);
  } catch {
    return [];
  }
  return [];
}

function jsonFieldLineIndex(text: string, field: string) {
  const normalized = normalizeText(text);
  const lines = normalized.split("\n");
  const pattern = new RegExp(`^\\s*"${escapeRegExp(field)}"\\s*:`, "u");
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (depth === 1 && pattern.test(line)) return index;
    for (const char of line) {
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
        continue;
      }
      if (char === "{" || char === "[") depth += 1;
      else if (char === "}" || char === "]") depth = Math.max(0, depth - 1);
    }
    // Valid JSON strings never span lines; reset so malformed input cannot leak state.
    inString = false;
    escaped = false;
  }
  return null;
}

function deletedJsonAnchor(input: {
  field: string | null;
  localText: string;
  remoteText: string | null;
  baseText: string | null;
}) {
  if (!input.field) return null;
  const reference = input.remoteText ?? input.baseText;
  if (reference === null) return null;
  const order = jsonFieldOrder(reference);
  const position = order.indexOf(input.field);
  if (position === -1) return null;
  for (let index = position + 1; index < order.length; index += 1) {
    const next = order[index];
    if (!next) continue;
    const line = jsonFieldLineIndex(input.localText, next);
    if (line !== null) return line;
  }
  return jsonClosingLine(input.localText);
}

function lineIndexAt(starts: number[], offset: number) {
  let low = 0;
  let high = starts.length - 1;
  let answer = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if ((starts[middle] ?? 0) <= offset) {
      answer = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return answer;
}

function jsonValueEnd(text: string, start: number) {
  let index = start;
  while (index < text.length && /\s/u.test(text[index] ?? "")) index += 1;
  const first = text[index];
  if (first === '"') {
    index += 1;
    let escaped = false;
    for (; index < text.length; index += 1) {
      const char = text[index];
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        return index + 1;
      }
    }
    return text.length;
  }
  if (first === "{" || first === "[") {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
        continue;
      }
      if (char === "{" || char === "[") depth += 1;
      else if (char === "}" || char === "]") {
        depth -= 1;
        if (depth === 0) return index + 1;
      }
    }
    return text.length;
  }
  while (index < text.length && !/[\s,}\]]/u.test(text[index] ?? "")) index += 1;
  return index;
}

function jsonFieldSpan(text: string, lines: string[], starts: number[], start: number): LineSpan {
  const lineStart = starts[start] ?? 0;
  const line = lines[start] ?? "";
  const match = /^\s*"[^"]*"\s*:/u.exec(line);
  const colon = match ? (match.index ?? 0) + match[0].length - 1 : -1;
  if (colon < 0) return { start, end: start + 1 };
  let index = lineStart + colon + 1;
  while (index < text.length && /\s/u.test(text[index] ?? "")) index += 1;
  const end = jsonValueEnd(text, index);
  return { start, end: lineIndexAt(starts, Math.max(lineStart, end - 1)) + 1 };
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
  anchorLine?: number | null;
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
  const jsonRecord = conflict.path.endsWith(".json");
  if (jsonRecord) {
    if (line === null) {
      const index = input.anchorLine ?? jsonClosingLine(normalized);
      return { start: index, end: index };
    }
    const start = line - 1;
    if (start < 0 || start >= lines.length) {
      const index = input.anchorLine ?? jsonClosingLine(normalized);
      return { start: index, end: index };
    }
    return jsonFieldSpan(normalized, lines, lineStarts(lines), start);
  }
  if (conflict.target === "frontmatter") {
    if (line === null) {
      const index = input.anchorLine ?? frontmatterClosingLine(normalized) ?? lines.length;
      return { start: index, end: index };
    }
    const start = line - 1;
    if (start < 0 || start >= lines.length) {
      const index = input.anchorLine ?? frontmatterClosingLine(normalized) ?? lines.length;
      return { start: index, end: index };
    }
    return frontmatterFieldSpan(lines, start);
  }
  const offset = frontmatterLineCount(normalized);
  const valueLines = conflictValueLines(conflict[side]);
  const value = valueLines.join("\n");
  const lineCount =
    side === "local"
      ? conflict.localLineCount
      : side === "remote"
        ? conflict.remoteLineCount
        : conflict.baseLineCount;
  if (line === null) {
    const index = Math.max(offset, lines.length);
    return { start: index, end: index };
  }
  const start = Math.max(offset, Math.min(offset + line - 1, lines.length));
  if (value === "" && (lineCount ?? 0) === 0) return { start, end: start };
  const count = lineCount ?? valueLines.length;
  if (count === 0) return { start, end: start };
  return { start, end: Math.min(lines.length, start + count) };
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

function rawLineSeparator(map: RawTextMap, lines: string[], starts: number[], lineIndex: number) {
  if (lineIndex < 0 || lineIndex >= lines.length - 1) return "";
  const end = lineEndOffset(map.normalized, lines, starts, lineIndex);
  const nextStart = lineStartOffset(map.normalized, starts, lineIndex + 1);
  return sliceRawText(map, end, nextStart);
}

function sliceRawLines(map: RawTextMap, lines: string[], starts: number[], span: LineSpan | null) {
  if (!span) return "";
  const start = lineStartOffset(map.normalized, starts, span.start);
  const end =
    span.end > span.start ? lineEndOffset(map.normalized, lines, starts, span.end - 1) : start;
  return sliceRawText(map, start, end);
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
  const fileConflicts = input.conflicts.filter((conflict) => conflict.target === "file");
  if (fileConflicts.length > 0) {
    return fileConflicts.map((conflict) => ({
      kind: "conflict" as const,
      conflictId: conflict.id,
      base: input.baseText ?? conflict.base ?? "",
      local: input.localText ?? conflict.local ?? "",
      remote: input.remoteText ?? conflict.remote ?? "",
    }));
  }

  const localMap = mapText(input.localText);
  const remoteMap = mapText(input.remoteText);
  const baseMap = mapText(input.baseText);
  const localText = localMap.normalized;
  const remoteText = remoteMap.normalized;
  const baseText = baseMap.normalized;
  const localLines = localText.split("\n");
  const remoteLines = remoteText.split("\n");
  const baseLines = baseText.split("\n");
  const localStarts = lineStarts(localLines);
  const remoteStarts = lineStarts(remoteLines);
  const baseStarts = lineStarts(baseLines);
  const localDeletedAnchor = (conflict: PlaybookMergeConflict) => {
    if (conflict.target !== "frontmatter" || conflict.localLine !== null) return null;
    if (conflict.path.endsWith(".json")) {
      return deletedJsonAnchor({
        field: conflict.field,
        localText: input.localText ?? "",
        remoteText: input.remoteText,
        baseText: input.baseText,
      });
    }
    return deletedFrontmatterAnchor({
      field: conflict.field,
      localText: input.localText ?? "",
      remoteText: input.remoteText,
      baseText: input.baseText,
    });
  };
  const entries = input.conflicts
    .map((conflict, order) => {
      const local = conflictSpan({
        conflict,
        side: "local",
        text: input.localText,
        anchorLine: localDeletedAnchor(conflict),
      });
      const remote = conflictSpan({ conflict, side: "remote", text: input.remoteText });
      const base = conflictSpan({ conflict, side: "base", text: input.baseText });
      return {
        conflict,
        order,
        local,
        remote,
        base,
        json: conflict.path.endsWith(".json"),
      };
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
      regions.push({ kind: "stable", text: sliceRawText(localMap, cursor, safeStart) });
    }
    let localValue = sliceRawText(localMap, safeStart, safeEnd);
    let remoteValue = sliceRawLines(remoteMap, remoteLines, remoteStarts, entry.remote);
    let baseValue = sliceRawLines(baseMap, baseLines, baseStarts, entry.base);
    let nextCursor = safeEnd;
    const localLineCount = entry.conflict.localLineCount;
    const remoteLineCount = entry.conflict.remoteLineCount;
    const localHasLine = localLineCount === undefined ? localValue !== "" : localLineCount > 0;
    const remoteHasLine = remoteLineCount === undefined ? remoteValue !== "" : remoteLineCount > 0;
    const localBlank = localHasLine && localValue === "";
    const remoteBlank = remoteHasLine && remoteValue === "";
    if (localBlank || remoteBlank) {
      const appendSeparator = (
        map: RawTextMap,
        lines: string[],
        starts: number[],
        span: LineSpan | null,
        value: string,
        hasLine: boolean
      ) => {
        if (!span || !hasLine || value.endsWith("\n")) return value;
        const separator = rawLineSeparator(map, lines, starts, span.end - 1);
        return separator ? `${value}${separator}` : value;
      };
      localValue = appendSeparator(
        localMap,
        localLines,
        localStarts,
        localSpan,
        localValue,
        localHasLine
      );
      remoteValue = appendSeparator(
        remoteMap,
        remoteLines,
        remoteStarts,
        entry.remote,
        remoteValue,
        remoteHasLine
      );
      baseValue = appendSeparator(
        baseMap,
        baseLines,
        baseStarts,
        entry.base,
        baseValue,
        Boolean(entry.base && entry.base.end > entry.base.start)
      );
      if (
        localHasLine &&
        localSpan.end > localSpan.start &&
        localSpan.end - 1 < localLines.length - 1
      ) {
        nextCursor = Math.min(localText.length, safeEnd + 1);
      }
    } else {
      if (
        localValue === "" &&
        remoteValue !== "" &&
        entry.remote &&
        entry.remote.end < remoteLines.length
      ) {
        const separator = rawLineSeparator(
          remoteMap,
          remoteLines,
          remoteStarts,
          entry.remote.end - 1
        );
        remoteValue = `${remoteValue}${separator || "\n"}`;
      }
      if (
        remoteValue === "" &&
        localValue !== "" &&
        nextCursor < localText.length &&
        localText[nextCursor] === "\n"
      ) {
        localValue = `${localValue}${sliceRawText(localMap, nextCursor, nextCursor + 1)}`;
        nextCursor += 1;
      }
    }
    regions.push({
      kind: "conflict",
      conflictId: entry.conflict.id,
      base: baseValue,
      local: localValue,
      remote: remoteValue,
      ...(entry.json ? { field: entry.conflict.field, format: "json" as const } : {}),
    });
    cursor = Math.max(cursor, nextCursor);
  }
  if (cursor < localText.length) {
    regions.push({ kind: "stable", text: sliceRawText(localMap, cursor, localText.length) });
  }
  return regions;
}

/**
 * Keep a JSON field insertion valid for its local container context: a field
 * that is no longer last needs a separator comma, while a last field must not
 * leave one before the closing brace.
 */
export function adjustPlaybookJsonInsert(input: {
  text: string;
  from: number;
  to: number;
  value: string;
  region: PlaybookMergeRegion;
}): string {
  if (input.region.kind !== "conflict" || input.region.format !== "json") return input.value;
  const before = input.text.slice(0, input.from);
  const after = input.text.slice(input.to);
  const afterTrim = after.replace(/^\s+/u, "");
  const hasFollowing =
    afterTrim.length > 0 && !afterTrim.startsWith("}") && !afterTrim.startsWith("]");
  let insert = input.value.replace(/,(\s*)$/u, "$1");
  if (hasFollowing) insert = insert.replace(/(\s*)$/u, ",$1");
  if (input.from === input.to && !hasFollowing && afterTrim.startsWith("}")) {
    const beforeTrim = before.replace(/\s+$/u, "");
    if (
      beforeTrim.length > 0 &&
      !beforeTrim.endsWith("{") &&
      !beforeTrim.endsWith("[") &&
      !beforeTrim.endsWith(",")
    ) {
      insert = `,${insert}`;
    }
  }
  return insert;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseJsonPropertyValue(text: string, field: string) {
  const trimmed = text.trim().replace(/,$/u, "");
  if (!trimmed) return { found: false as const, value: undefined };
  try {
    const parsed = JSON.parse(`{${trimmed}}`) as Record<string, unknown>;
    if (Object.hasOwn(parsed, field)) return { found: true as const, value: parsed[field] };
  } catch {
    return { found: false as const, value: undefined };
  }
  return { found: false as const, value: undefined };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left.localeCompare(right)
    );
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function jsonValuesEqual(left: unknown, right: unknown) {
  return canonicalJson(left) === canonicalJson(right);
}

function deriveJsonResolutions(
  regions: PlaybookMergeRegion[],
  text: string
): Map<string, PlaybookMergeChoice> {
  const choices = new Map<string, PlaybookMergeChoice>();
  const parsed = parseJsonObject(text);
  if (!parsed) return choices;
  for (const region of regions) {
    if (region.kind !== "conflict" || region.format !== "json" || !region.field) continue;
    const local = parseJsonPropertyValue(region.local, region.field);
    const remote = parseJsonPropertyValue(region.remote, region.field);
    const inputHas = Object.hasOwn(parsed, region.field);
    const inputValue = parsed[region.field];
    if (local.found && remote.found && jsonValuesEqual(local.value, remote.value)) {
      choices.set(region.conflictId, "local");
      continue;
    }
    if (inputHas) {
      if (local.found && jsonValuesEqual(inputValue, local.value)) {
        choices.set(region.conflictId, "local");
        continue;
      }
      if (remote.found && jsonValuesEqual(inputValue, remote.value)) {
        choices.set(region.conflictId, "remote");
        continue;
      }
      continue;
    }
    if (!local.found) choices.set(region.conflictId, "local");
    else if (!remote.found) choices.set(region.conflictId, "remote");
  }
  return choices;
}

function deriveTextResolutions(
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
  const choices = deriveTextResolutions(regions, text);
  for (const [conflictId, choice] of deriveJsonResolutions(regions, text)) {
    choices.set(conflictId, choice);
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
