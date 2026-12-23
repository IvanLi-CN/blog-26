import { mergeBodyDetailed, mergeFrontmatter } from "@/lib/content-repo/merge";
import {
  decodeOptionalText,
  encodeBase64,
  formatPlaybookDocument,
  type PlaybookDocumentText,
  parsePlaybookDocumentText,
} from "./authoring";

export type PlaybookMergeConflictTarget = "frontmatter" | "body" | "file";

type MergeConflictDetails = Omit<PlaybookMergeConflict, "key" | "kind" | "slug">;
export type PlaybookMergeChoice = "local" | "remote";

/**
 * One conflict an administrator must adjudicate before the batch can publish.
 * `base`, `remote` and `local` are display values; lines are 1-based positions
 * in the corresponding side, when the conflict has a document location.
 */
export interface PlaybookMergeConflict {
  id: string;
  key: string;
  kind: string;
  slug: string;
  path: string;
  target: PlaybookMergeConflictTarget;
  field: string | null;
  section: string | null;
  base: string | null;
  remote: string | null;
  local: string | null;
  baseLine: number | null;
  remoteLine: number | null;
  localLine: number | null;
  baseLineCount?: number;
  remoteLineCount?: number;
  localLineCount?: number;
}

export interface PlaybookMergeResolution {
  conflictId: string;
  choice: PlaybookMergeChoice;
}

export interface PlaybookMergeInput {
  /** Object identity prefix so conflict ids are unique across a batch. */
  prefix: string;
  identity: { key: string; kind: string; slug: string };
  documentPath: string;
  recordPath: string | null;
  /** Edit baseline (the draft ancestor), keyed by the draft path space. */
  base: ReadonlyMap<string, Uint8Array>;
  local: ReadonlyMap<string, Uint8Array>;
  remote: ReadonlyMap<string, Uint8Array>;
  resolutions?: readonly PlaybookMergeResolution[];
}

export interface PlaybookMergeOutcome {
  /** Merged files; unresolved conflicts keep the local side. */
  files: Map<string, Uint8Array>;
  conflicts: PlaybookMergeConflict[];
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1)
    if (left[index] !== right[index]) return false;
  return true;
}

function textOf(bytes: Uint8Array | undefined): string | null {
  if (!bytes) return null;
  const text = decodeOptionalText(bytes);
  return text === null ? `base64:${encodeBase64(bytes)}` : text;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function fieldLine(text: string, field: string): number | null {
  const normalized = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(normalized);
  if (!match) return null;
  const pattern = new RegExp(`^\\s*${escapeRegExp(field)}\\s*:`, "u");
  const lines = (match[1] ?? "").split("\n");
  for (let index = 0; index < lines.length; index += 1)
    if (pattern.test(lines[index] ?? "")) return index + 2;
  return null;
}

function jsonFieldLine(text: string, field: string): number | null {
  const pattern = new RegExp(`^\\s*"${escapeRegExp(field)}"\\s*:`, "u");
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1)
    if (pattern.test(lines[index] ?? "")) return index + 1;
  return null;
}

function displayValue(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

function sectionAt(lines: string[], line: number): string | null {
  const start = Math.min(Math.max(line - 1, 0), Math.max(lines.length - 1, 0));
  for (let index = start; index >= 0; index -= 1) {
    const match = /^#{1,6}\s+(.+)$/u.exec(lines[index] ?? "");
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function conflictId(
  prefix: string,
  path: string,
  target: PlaybookMergeConflictTarget,
  field: string | null,
  line: number | null
): string {
  return [prefix, path, target, field ?? "", line === null ? "" : String(line)].join("|");
}

function fileConflict(input: {
  prefix: string;
  path: string;
  base?: Uint8Array;
  local?: Uint8Array;
  remote?: Uint8Array;
}): MergeConflictDetails {
  return {
    id: conflictId(input.prefix, input.path, "file", null, null),
    path: input.path,
    target: "file",
    field: null,
    section: null,
    base: textOf(input.base),
    remote: textOf(input.remote),
    local: textOf(input.local),
    baseLine: null,
    remoteLine: null,
    localLine: null,
  };
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mergeRecord(input: {
  prefix: string;
  path: string;
  baseText: string;
  localText: string;
  remoteText: string;
  choices: ReadonlyMap<string, PlaybookMergeChoice>;
}): { bytes: Uint8Array | null; conflicts: MergeConflictDetails[] } {
  const base = parseJsonObject(input.baseText);
  const local = parseJsonObject(input.localText);
  const remote = parseJsonObject(input.remoteText);
  if (!base || !local || !remote)
    return {
      bytes: null,
      conflicts: [
        fileConflict({
          prefix: input.prefix,
          path: input.path,
          base: new TextEncoder().encode(input.baseText),
          local: new TextEncoder().encode(input.localText),
          remote: new TextEncoder().encode(input.remoteText),
        }),
      ],
    };
  const merged = mergeFrontmatter(base, local, remote);
  const value: Record<string, unknown> = { ...merged.value };
  const conflicts: MergeConflictDetails[] = [];
  for (const field of merged.conflicts) {
    const id = conflictId(input.prefix, input.path, "frontmatter", field, null);
    const choice = input.choices.get(id);
    if (choice === "local") {
      if (field in local) value[field] = local[field];
      else delete value[field];
      continue;
    }
    if (choice === "remote") {
      if (field in remote) value[field] = remote[field];
      else delete value[field];
      continue;
    }
    conflicts.push({
      id,
      path: input.path,
      target: "frontmatter",
      field,
      section: null,
      base: displayValue(base[field]),
      remote: displayValue(remote[field]),
      local: displayValue(local[field]),
      baseLine: jsonFieldLine(input.baseText, field),
      remoteLine: jsonFieldLine(input.remoteText, field),
      localLine: jsonFieldLine(input.localText, field),
    });
  }
  if (conflicts.length > 0) return { bytes: null, conflicts };
  return {
    bytes: new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`),
    conflicts: [],
  };
}

function mergeDocument(input: {
  prefix: string;
  path: string;
  baseText: string;
  localText: string;
  remoteText: string;
  choices: ReadonlyMap<string, PlaybookMergeChoice>;
}): { bytes: Uint8Array | null; conflicts: MergeConflictDetails[] } {
  let baseDoc: PlaybookDocumentText;
  let localDoc: PlaybookDocumentText;
  let remoteDoc: PlaybookDocumentText;
  try {
    baseDoc = parsePlaybookDocumentText(input.baseText);
    localDoc = parsePlaybookDocumentText(input.localText);
    remoteDoc = parsePlaybookDocumentText(input.remoteText);
  } catch {
    return {
      bytes: null,
      conflicts: [
        fileConflict({
          prefix: input.prefix,
          path: input.path,
          base: new TextEncoder().encode(input.baseText),
          local: new TextEncoder().encode(input.localText),
          remote: new TextEncoder().encode(input.remoteText),
        }),
      ],
    };
  }
  const conflicts: MergeConflictDetails[] = [];
  const merged = mergeFrontmatter(baseDoc.frontmatter, localDoc.frontmatter, remoteDoc.frontmatter);
  const frontmatter: Record<string, unknown> = { ...merged.value };
  for (const field of merged.conflicts) {
    const id = conflictId(input.prefix, input.path, "frontmatter", field, null);
    const choice = input.choices.get(id);
    if (choice === "local") {
      if (field in localDoc.frontmatter) frontmatter[field] = localDoc.frontmatter[field];
      else delete frontmatter[field];
      continue;
    }
    if (choice === "remote") {
      if (field in remoteDoc.frontmatter) frontmatter[field] = remoteDoc.frontmatter[field];
      else delete frontmatter[field];
      continue;
    }
    conflicts.push({
      id,
      path: input.path,
      target: "frontmatter",
      field,
      section: null,
      base: displayValue(baseDoc.frontmatter[field]),
      remote: displayValue(remoteDoc.frontmatter[field]),
      local: displayValue(localDoc.frontmatter[field]),
      baseLine: fieldLine(input.baseText, field),
      remoteLine: fieldLine(input.remoteText, field),
      localLine: fieldLine(input.localText, field),
    });
  }

  const baseLines = baseDoc.body.split("\n");
  const localLines = localDoc.body.split("\n");
  const remoteLines = remoteDoc.body.split("\n");
  const detail = mergeBodyDetailed(baseLines, localLines, remoteLines);
  const bodyRegions = detail.regions;
  const choices = new Map<number, PlaybookMergeChoice>();
  const bodyConflicts: MergeConflictDetails[] = [];
  for (const region of bodyRegions) {
    const section = sectionAt(baseLines, region.baseStart);
    const id = conflictId(input.prefix, input.path, "body", null, region.localStart);
    const choice = input.choices.get(id);
    if (choice === "local" || choice === "remote") {
      choices.set(region.index, choice);
      continue;
    }
    bodyConflicts.push({
      id,
      path: input.path,
      target: "body",
      field: null,
      section,
      base: region.base.join("\n"),
      remote: region.remote.join("\n"),
      local: region.local.join("\n"),
      baseLine: region.baseStart,
      remoteLine: region.remoteStart,
      localLine: region.localStart,
      baseLineCount: region.base.length,
      remoteLineCount: region.remote.length,
      localLineCount: region.local.length,
    });
  }
  conflicts.push(...bodyConflicts);
  if (conflicts.length > 0) return { bytes: null, conflicts };

  const body =
    choices.size === 0
      ? detail.lines
      : mergeBodyDetailed(baseLines, localLines, remoteLines, ({ index }) => {
          return choices.get(index) ?? null;
        }).lines;
  return {
    bytes: new TextEncoder().encode(formatPlaybookDocument(frontmatter, body.join("\n"))),
    conflicts: [],
  };
}

/**
 * Three-way merge for one Playbook object.
 *
 * The ancestor is the draft baseline. Documents merge frontmatter by field and
 * body by line; project records merge field by field; other files are chosen as
 * a whole. Only the same location changed on both sides becomes a conflict.
 */
export function mergePlaybookFiles(input: PlaybookMergeInput): PlaybookMergeOutcome {
  const choices = new Map<string, PlaybookMergeChoice>();
  for (const resolution of input.resolutions ?? [])
    choices.set(resolution.conflictId, resolution.choice);
  const files = new Map<string, Uint8Array>();
  const conflicts: MergeConflictDetails[] = [];
  const paths = [...new Set([...input.base.keys(), ...input.local.keys(), ...input.remote.keys()])]
    .sort()
    .filter((path) => path.length > 0);
  for (const path of paths) {
    const base = input.base.get(path);
    const local = input.local.get(path);
    const remote = input.remote.get(path);
    if (local && remote && sameBytes(local, remote)) {
      files.set(path, local);
      continue;
    }
    if (local && base && sameBytes(local, base)) {
      if (remote) files.set(path, remote);
      continue;
    }
    if (remote && base && sameBytes(remote, base)) {
      if (local) files.set(path, local);
      continue;
    }
    if (!local && !remote) continue;
    if (!base && (!local || !remote)) {
      files.set(path, (local ?? remote) as Uint8Array);
      continue;
    }
    if (!base || !local || !remote) {
      const id = conflictId(input.prefix, path, "file", null, null);
      const choice = choices.get(id);
      if (choice === "local") {
        if (local) files.set(path, local);
        continue;
      }
      if (choice === "remote") {
        if (remote) files.set(path, remote);
        continue;
      }
      conflicts.push(fileConflict({ prefix: input.prefix, path, base, local, remote }));
      if (local) files.set(path, local);
      continue;
    }

    const baseText = decodeOptionalText(base);
    const localText = decodeOptionalText(local);
    const remoteText = decodeOptionalText(remote);
    if (baseText === null || localText === null || remoteText === null) {
      const id = conflictId(input.prefix, path, "file", null, null);
      const choice = choices.get(id);
      if (choice === "local") files.set(path, local);
      else if (choice === "remote") files.set(path, remote);
      else {
        conflicts.push(fileConflict({ prefix: input.prefix, path, base, local, remote }));
        files.set(path, local);
      }
      continue;
    }
    const merged =
      path === input.documentPath
        ? mergeDocument({
            prefix: input.prefix,
            path,
            baseText,
            localText,
            remoteText,
            choices,
          })
        : path === input.recordPath
          ? mergeRecord({ prefix: input.prefix, path, baseText, localText, remoteText, choices })
          : {
              bytes: null,
              conflicts: [
                fileConflict({
                  prefix: input.prefix,
                  path,
                  base,
                  local,
                  remote,
                }),
              ],
            };
    if (merged.conflicts.length > 0) {
      conflicts.push(...merged.conflicts);
      files.set(path, local);
      continue;
    }
    if (merged.bytes) files.set(path, merged.bytes);
  }
  return { files, conflicts: conflicts.map((conflict) => ({ ...conflict, ...input.identity })) };
}
