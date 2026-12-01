import { diff3Merge } from "node-diff3";

export interface BodyMergeResult {
  clean: boolean;
  lines: string[];
  conflicts: number;
}

export interface FrontmatterMergeResult {
  value: Record<string, unknown>;
  conflicts: string[];
}

/** One unresolved three-way body region with its 1-based start line on every side. */
export interface MergeBodyRegion {
  index: number;
  baseStart: number;
  localStart: number;
  remoteStart: number;
  base: string[];
  local: string[];
  remote: string[];
}

export type MergeBodyChooser = (conflict: {
  index: number;
  base: string[];
  local: string[];
  remote: string[];
}) => "local" | "remote" | null;

export interface BodyMergeDetail extends BodyMergeResult {
  regions: MergeBodyRegion[];
}

/**
 * Three-way merge of the document body.
 *
 * The diff and merge algorithm is `node-diff3` (GNU diff3 port); this module only
 * maps its regions to the shape the content repository contract needs. Conflicting
 * regions keep the local side until a human decides.
 */
export function mergeBody(base: string[], local: string[], remote: string[]): BodyMergeResult {
  const { clean, lines, conflicts } = mergeBodyDetailed(base, local, remote);
  return { clean, lines, conflicts };
}

/**
 * Line-level three-way merge with positions and optional per-conflict choices.
 *
 * Unresolved conflicts keep the local side, matching `mergeBody`. A choice of
 * `remote` takes the remote side for that region only; a choice of `local`
 * resolves it with the local side; `null` leaves the conflict open.
 */
export function mergeBodyDetailed(
  base: string[],
  local: string[],
  remote: string[],
  choose?: MergeBodyChooser
): BodyMergeDetail {
  const regions: MergeBodyRegion[] = [];
  const lines: string[] = [];
  let unresolved = 0;
  let index = 0;
  for (const region of diff3Merge(local, base, remote)) {
    if (!region.conflict) {
      lines.push(...region.ok);
      continue;
    }
    const conflict = region.conflict;
    regions.push({
      index,
      baseStart: conflict.oIndex + 1,
      localStart: conflict.aIndex + 1,
      remoteStart: conflict.bIndex + 1,
      base: conflict.o,
      local: conflict.a,
      remote: conflict.b,
    });
    const choice = choose?.({ index, base: conflict.o, local: conflict.a, remote: conflict.b });
    if (choice !== "local" && choice !== "remote") unresolved += 1;
    lines.push(...(choice === "remote" ? conflict.b : conflict.a));
    index += 1;
  }
  return { clean: unresolved === 0, lines, conflicts: unresolved, regions };
}

export type MergeRegionView =
  | { kind: "stable"; text: string }
  | { kind: "conflict"; base: string; local: string; remote: string };

/** Three-way regions for the conflict surface. */
export function mergeRegions(base: string[], local: string[], remote: string[]): MergeRegionView[] {
  return diff3Merge(local, base, remote).map((region) => {
    if (region.conflict) {
      return {
        kind: "conflict" as const,
        base: region.conflict.o.join("\n"),
        local: region.conflict.a.join("\n"),
        remote: region.conflict.b.join("\n"),
      };
    }
    return { kind: "stable" as const, text: region.ok.join("\n") };
  });
}

function stable(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/**
 * Field-level merge for structured frontmatter: a key taken from one side when the
 * other side matches the ancestor, otherwise reported as a conflict. This compares
 * values, it does not diff text.
 */
export function mergeFrontmatter(
  base: Record<string, unknown>,
  local: Record<string, unknown>,
  remote: Record<string, unknown>
): FrontmatterMergeResult {
  const value: Record<string, unknown> = {};
  const conflicts: string[] = [];
  const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);
  for (const key of keys) {
    const localValue = local[key];
    const remoteValue = remote[key];
    const baseValue = base[key];
    if (stable(localValue) === stable(remoteValue)) value[key] = localValue;
    else if (stable(localValue) === stable(baseValue)) value[key] = remoteValue;
    else if (stable(remoteValue) === stable(baseValue)) value[key] = localValue;
    else conflicts.push(key);
  }
  return { value, conflicts };
}
