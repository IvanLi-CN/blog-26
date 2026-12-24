import { db } from "@/lib/db";
import {
  decodeOptionalText,
  encodeBase64,
  playbookObjectKey,
  validatePlaybookCandidateFiles,
} from "@/lib/playbook/authoring";
import {
  mergePlaybookFiles,
  type PlaybookMergeConflict,
  type PlaybookMergeResolution,
} from "@/lib/playbook/merge";
import { buildPlaybookMergeRegions, type PlaybookMergeRegion } from "@/lib/playbook/merge-regions";
import type { PlaybookSourceObject, PlaybookSourceSnapshot } from "@/lib/playbook/source-snapshot";
import { playbookSyncBaselines } from "@/lib/schema";
import type { ContentRevisionContext } from "./content-revision-service";
import { publishPlaybookContent } from "./playbook-content-publish";
import {
  buildPlaybookSourceSnapshotFromContent,
  decodePlaybookObjectPayload,
  writePlaybookSyncBaselinesTx,
} from "./playbook-content-store";
import type { PlaybookSnapshotIdentity } from "./playbook-snapshot-store";

export interface PlaybookPullConflict {
  key: string;
  conflicts: PlaybookMergeConflict[];
}

export type PlaybookDiffState =
  | "synced"
  | "to-push"
  | "to-pull"
  | "remote-new"
  | "remote-deleted"
  | "merge-conflict";

export interface PlaybookDiffItem {
  key: string;
  kind: PlaybookSourceObject["kind"];
  slug: string;
  path: string;
  state: PlaybookDiffState;
  localHash: string | null;
  baselineHash: string | null;
  remoteHash: string | null;
  conflicts: PlaybookMergeConflict[];
  /** Full text of each conflicted file for the diff editor. */
  files: PlaybookDiffFileText[];
}

export interface PlaybookDiffFileText {
  path: string;
  local: string | null;
  remote: string | null;
  base: string | null;
  regions: PlaybookMergeRegion[];
}

export interface PlaybookDiffResult {
  status: "ready";
  repository: string | null;
  ref: string | null;
  commit: string;
  localCommit: string | null;
  items: PlaybookDiffItem[];
  counts: Record<PlaybookDiffState, number>;
}

export type PlaybookPullResult =
  | { status: "unchanged"; conflicts: [] }
  | { status: "merged"; revision: number; conflicts: PlaybookPullConflict[] }
  | { status: "conflict"; conflicts: PlaybookPullConflict[]; error: string };

function objectFiles(object: PlaybookSourceObject) {
  const files = new Map<string, Uint8Array>();
  for (const file of object.files) files.set(file.path, file.bytes);
  if (object.kind === "project") files.set(object.record.path, object.record.bytes);
  return files;
}

function sameBytes(left: Uint8Array | undefined, right: Uint8Array | undefined) {
  if (!left || !right) return left === right;
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1)
    if (left[index] !== right[index]) return false;
  return true;
}

function sameFiles(left: ReadonlyMap<string, Uint8Array>, right: ReadonlyMap<string, Uint8Array>) {
  if (left.size !== right.size) return false;
  for (const [path, bytes] of left) {
    if (!sameBytes(bytes, right.get(path))) return false;
  }
  return true;
}

function changedPaths(
  local: ReadonlyMap<string, Uint8Array> | null,
  remote: ReadonlyMap<string, Uint8Array> | null,
  base: ReadonlyMap<string, Uint8Array> | null,
  conflicts: PlaybookMergeConflict[] = []
) {
  const paths = new Set<string>([...conflicts.map((conflict) => conflict.path)]);
  const all = new Set([
    ...(local?.keys() ?? []),
    ...(remote?.keys() ?? []),
    ...(base?.keys() ?? []),
  ]);
  for (const path of all) {
    const localBytes = local?.get(path);
    const remoteBytes = remote?.get(path);
    const baseBytes = base?.get(path);
    if (!sameBytes(localBytes, remoteBytes) || !sameBytes(localBytes, baseBytes)) paths.add(path);
  }
  return [...paths].sort();
}

function decodeDiffText(bytes: Uint8Array | undefined) {
  if (!bytes) return null;
  const text = decodeOptionalText(bytes);
  return text === null ? `base64:${encodeBase64(bytes)}` : text;
}

function diffFileTexts(
  conflicts: PlaybookMergeConflict[],
  local: ReadonlyMap<string, Uint8Array> | null,
  remote: ReadonlyMap<string, Uint8Array> | null,
  base: ReadonlyMap<string, Uint8Array> | null,
  paths = [...new Set(conflicts.map((conflict) => conflict.path))]
): PlaybookDiffFileText[] {
  return paths.map((path) => {
    const localText = decodeDiffText(local?.get(path));
    const remoteText = decodeDiffText(remote?.get(path));
    const baseText = decodeDiffText(base?.get(path));
    const fileConflicts = conflicts.filter((conflict) => conflict.path === path);
    return {
      path,
      local: localText,
      remote: remoteText,
      base: baseText,
      regions: buildPlaybookMergeRegions({
        localText,
        remoteText,
        baseText,
        conflicts: fileConflicts,
      }),
    };
  });
}

function snapshotFiles(snapshot: PlaybookSourceSnapshot) {
  const files = new Map<string, Uint8Array>();
  for (const file of snapshot.files) files.set(file.path, file.bytes);
  for (const file of snapshot.artifacts) files.set(file.path, file.bytes);
  return files;
}

function removeObjectFiles(target: Map<string, Uint8Array>, object: PlaybookSourceObject) {
  for (const file of object.files) target.delete(file.path);
  if (object.kind === "project") target.delete(object.record.path);
  for (const artifact of object.generatedArtifacts) target.delete(artifact.file.path);
}

function addObjectFiles(target: Map<string, Uint8Array>, files: Map<string, Uint8Array>) {
  for (const [path, bytes] of files) target.set(path, bytes);
}

function objectArtifactFiles(object: PlaybookSourceObject) {
  const files = new Map<string, Uint8Array>();
  for (const artifact of object.generatedArtifacts)
    files.set(artifact.file.path, artifact.file.bytes);
  return files;
}

function objectFilesWithArtifacts(object: PlaybookSourceObject) {
  const files = objectFiles(object);
  addObjectArtifacts(files, object);
  return files;
}

function addObjectArtifacts(target: Map<string, Uint8Array>, object: PlaybookSourceObject) {
  for (const artifact of object.generatedArtifacts)
    target.set(artifact.file.path, artifact.file.bytes);
}

function removeObjectArtifacts(target: Map<string, Uint8Array>, object: PlaybookSourceObject) {
  for (const artifact of object.generatedArtifacts) target.delete(artifact.file.path);
}

function addRemoteObjectFiles(target: Map<string, Uint8Array>, object: PlaybookSourceObject) {
  addObjectFiles(target, objectFiles(object));
  addObjectArtifacts(target, object);
}

function baselineObjects() {
  const map = new Map<string, PlaybookSourceObject>();
  for (const row of db.select().from(playbookSyncBaselines).all()) {
    const [kind, ...slugParts] = row.objectKey.split(":");
    const slug = slugParts.join(":");
    if ((kind !== "topic" && kind !== "project" && kind !== "policy") || !slug) continue;
    map.set(row.objectKey, decodePlaybookObjectPayload(row.files, { kind, slug }));
  }
  return map;
}

export async function pullPlaybookContent(input: {
  remote: PlaybookSourceSnapshot;
  actor: { id: string; source: string };
  batchId: string;
  now?: number;
  resolutions?: Map<string, PlaybookMergeResolution[]>;
  /** When present, only these object keys may change; others keep their baseline. */
  scopeKeys?: ReadonlySet<string>;
  expectedCurrent?: PlaybookSnapshotIdentity | null;
  revision?: ContentRevisionContext;
}): Promise<PlaybookPullResult> {
  const now = input.now ?? Date.now();
  const local = buildPlaybookSourceSnapshotFromContent(
    input.remote.sourceRevision,
    input.remote.tree
  );
  const localByKey = new Map(
    [...(local?.topics ?? []), ...(local?.projects ?? []), ...(local?.policies ?? [])].map(
      (object) => [playbookObjectKey(object.kind, object.slug), object]
    )
  );
  const remoteByKey = new Map(
    [...input.remote.topics, ...input.remote.projects, ...input.remote.policies].map((object) => [
      playbookObjectKey(object.kind, object.slug),
      object,
    ])
  );
  const baselines = baselineObjects();
  const target = local ? snapshotFiles(local) : new Map<string, Uint8Array>();
  const conflicts: PlaybookPullConflict[] = [];
  const preserveBaselineKeys = new Set<string>();
  const scopeKeys = input.scopeKeys;
  if (scopeKeys) {
    for (const key of new Set([...localByKey.keys(), ...remoteByKey.keys(), ...baselines.keys()])) {
      if (!scopeKeys.has(key)) preserveBaselineKeys.add(key);
    }
  }
  let changes = 0;

  for (const key of new Set([...localByKey.keys(), ...remoteByKey.keys()])) {
    if (scopeKeys && !scopeKeys.has(key)) continue;
    const localObject = localByKey.get(key);
    const remoteObject = remoteByKey.get(key);
    const baseline = baselines.get(key);

    if (!localObject && remoteObject) {
      if (baseline) {
        if (baseline.sourceHash === remoteObject.sourceHash) {
          preserveBaselineKeys.add(key);
          continue;
        }
        const choice = input.resolutions
          ?.get(key)
          ?.find((entry) => entry.conflictId === `${key}|deleted`)?.choice;
        if (choice === "remote") {
          addRemoteObjectFiles(target, remoteObject);
          changes += 1;
          continue;
        }
        if (choice === "local") {
          // Keeping the local deletion advances the baseline to the remote object,
          // so the next diff reports it as a local change to push instead of a conflict.
          continue;
        }
        conflicts.push({
          key,
          conflicts: [
            {
              id: `${key}|deleted`,
              key,
              kind: remoteObject.kind,
              slug: remoteObject.slug,
              path: remoteObject.path,
              target: "file",
              field: null,
              section: null,
              base: baseline.body,
              remote: remoteObject.body,
              local: null,
              baseLine: null,
              remoteLine: null,
              localLine: null,
            },
          ],
        });
        continue;
      }
      addRemoteObjectFiles(target, remoteObject);
      changes += 1;
      continue;
    }
    if (localObject && !remoteObject) {
      if (!baseline) {
        preserveBaselineKeys.add(key);
        continue;
      }
      if (baseline.sourceHash === localObject.sourceHash) {
        removeObjectFiles(target, localObject);
        changes += 1;
      } else {
        const choice = input.resolutions
          ?.get(key)
          ?.find((entry) => entry.conflictId === `${key}|deleted`)?.choice;
        if (choice === "remote") {
          removeObjectFiles(target, localObject);
          changes += 1;
          continue;
        }
        if (choice === "local") {
          // Rejecting the remote deletion drops the stale baseline so the kept
          // local object becomes a local change to push.
          continue;
        }
        conflicts.push({
          key,
          conflicts: [
            {
              id: `${key}|deleted`,
              key,
              kind: localObject.kind,
              slug: localObject.slug,
              path: localObject.path,
              target: "file",
              field: null,
              section: null,
              base: baseline.body,
              remote: null,
              local: localObject.body,
              baseLine: null,
              remoteLine: null,
              localLine: null,
            },
          ],
        });
      }
      continue;
    }
    if (!localObject || !remoteObject) continue;
    if (localObject.sourceHash === remoteObject.sourceHash) {
      const localArtifacts = objectArtifactFiles(localObject);
      const remoteArtifacts = objectArtifactFiles(remoteObject);
      if (!sameFiles(localArtifacts, remoteArtifacts)) {
        removeObjectArtifacts(target, localObject);
        addObjectArtifacts(target, remoteObject);
        changes += 1;
      }
      continue;
    }
    if (!baseline) {
      const choice = input.resolutions
        ?.get(key)
        ?.find((entry) => entry.conflictId === `${key}|baseline`)?.choice;
      if (choice === "remote") {
        removeObjectFiles(target, localObject);
        addRemoteObjectFiles(target, remoteObject);
        changes += 1;
        continue;
      }
      if (choice === "local") {
        // Keeping local content advances the baseline to the remote object.
        continue;
      }
      conflicts.push({
        key,
        conflicts: [
          {
            id: `${key}|baseline`,
            key,
            kind: localObject.kind,
            slug: localObject.slug,
            path: localObject.path,
            target: "file",
            field: null,
            section: null,
            base: null,
            remote: remoteObject.body,
            local: localObject.body,
            baseLine: null,
            remoteLine: null,
            localLine: null,
          },
        ],
      });
      continue;
    }
    if (remoteObject.sourceHash === baseline.sourceHash) {
      const localArtifacts = objectArtifactFiles(localObject);
      const remoteArtifacts = objectArtifactFiles(remoteObject);
      if (!sameFiles(localArtifacts, remoteArtifacts)) {
        removeObjectArtifacts(target, localObject);
        addObjectArtifacts(target, remoteObject);
        changes += 1;
      } else {
        preserveBaselineKeys.add(key);
      }
      continue;
    }

    const merged = mergePlaybookFiles({
      prefix: key,
      identity: { key, kind: localObject.kind, slug: localObject.slug },
      documentPath: localObject.path,
      recordPath: localObject.kind === "project" ? localObject.record.path : null,
      base: objectFiles(baseline),
      local: objectFiles(localObject),
      remote: objectFiles(remoteObject),
      resolutions: input.resolutions?.get(key) ?? [],
    });
    if (merged.conflicts.length > 0) {
      conflicts.push({ key, conflicts: merged.conflicts });
      continue;
    }
    if (sameFiles(merged.files, objectFiles(localObject))) {
      // A clean merge that already matches local content still advances the baseline;
      // keeping the old baseline would turn later remote edits into false conflicts.
      const localArtifacts = objectArtifactFiles(localObject);
      const remoteArtifacts = objectArtifactFiles(remoteObject);
      if (!sameFiles(localArtifacts, remoteArtifacts)) {
        removeObjectArtifacts(target, localObject);
        addObjectArtifacts(target, remoteObject);
        changes += 1;
      }
      continue;
    }
    removeObjectFiles(target, localObject);
    addObjectFiles(target, merged.files);
    addObjectArtifacts(target, remoteObject);
    changes += 1;
  }

  if (changes === 0) {
    const preserveKeys = new Set([...conflicts.map((entry) => entry.key), ...preserveBaselineKeys]);
    db.transaction((tx) => writePlaybookSyncBaselinesTx(tx, input.remote, now, preserveKeys));
    if (conflicts.length === 0) return { status: "unchanged", conflicts: [] };
    return {
      status: "conflict",
      conflicts,
      error: "Playbook pull has unresolved conflicts",
    };
  }

  let candidate: PlaybookSourceSnapshot;
  try {
    candidate = (
      await validatePlaybookCandidateFiles(target, {
        generatedAt: new Date(now).toISOString(),
      })
    ).snapshot;
  } catch (error) {
    return {
      status: "conflict",
      conflicts,
      error: error instanceof Error ? error.message : "Playbook candidate is invalid",
    };
  }

  const published = publishPlaybookContent({
    snapshot: candidate,
    sourceRevision: input.remote.sourceRevision,
    tree: input.remote.tree,
    batchId: input.batchId,
    actor: input.actor,
    now,
    expectedCurrent: input.expectedCurrent,
    baseline: {
      snapshot: input.remote,
      preserveKeys: new Set([...conflicts.map((entry) => entry.key), ...preserveBaselineKeys]),
    },
    revision: input.revision ? { changeKind: "pull", actor: input.revision } : undefined,
  });
  return { status: "merged", revision: published.revision, conflicts };
}

/** Read-only object diff between the content library and a loaded remote snapshot. */
export function diffPlaybookContent(input: {
  remote: PlaybookSourceSnapshot;
  repository?: string | null;
  ref?: string | null;
  localCommit?: string | null;
}): PlaybookDiffResult {
  const remote = input.remote;
  const local = buildPlaybookSourceSnapshotFromContent(remote.sourceRevision, remote.tree);
  const baselines = baselineObjects();
  const localByKey = new Map<string, PlaybookSourceObject>();
  if (local) {
    for (const object of [...local.topics, ...local.projects, ...local.policies])
      localByKey.set(playbookObjectKey(object.kind, object.slug), object);
  }
  const remoteByKey = new Map<string, PlaybookSourceObject>();
  for (const object of [...remote.topics, ...remote.projects, ...remote.policies])
    remoteByKey.set(playbookObjectKey(object.kind, object.slug), object);

  const items: PlaybookDiffItem[] = [];
  for (const key of new Set([...localByKey.keys(), ...remoteByKey.keys()])) {
    const localObject = localByKey.get(key);
    const remoteObject = remoteByKey.get(key);
    const baseline = baselines.get(key);

    if (!localObject && remoteObject) {
      const remoteFiles = objectFilesWithArtifacts(remoteObject);
      const baseFiles = baseline ? objectFilesWithArtifacts(baseline) : null;
      if (baseline && baseline.sourceHash === remoteObject.sourceHash) {
        items.push({
          key,
          kind: remoteObject.kind,
          slug: remoteObject.slug,
          path: remoteObject.path,
          state: "to-push",
          localHash: null,
          baselineHash: baseline.sourceHash,
          remoteHash: remoteObject.sourceHash,
          conflicts: [],
          files: diffFileTexts(
            [],
            null,
            remoteFiles,
            baseFiles,
            changedPaths(null, remoteFiles, baseFiles)
          ),
        });
        continue;
      }
      if (baseline) {
        const conflicts: PlaybookMergeConflict[] = [
          {
            id: `${key}|deleted`,
            key,
            kind: remoteObject.kind,
            slug: remoteObject.slug,
            path: remoteObject.path,
            target: "file",
            field: null,
            section: null,
            base: baseline.body,
            remote: remoteObject.body,
            local: null,
            baseLine: null,
            remoteLine: null,
            localLine: null,
          },
        ];
        items.push({
          key,
          kind: remoteObject.kind,
          slug: remoteObject.slug,
          path: remoteObject.path,
          state: "merge-conflict",
          localHash: null,
          baselineHash: baseline.sourceHash,
          remoteHash: remoteObject.sourceHash,
          conflicts,
          files: diffFileTexts(
            conflicts,
            null,
            remoteFiles,
            baseFiles,
            changedPaths(null, remoteFiles, baseFiles, conflicts)
          ),
        });
        continue;
      }
      items.push({
        key,
        kind: remoteObject.kind,
        slug: remoteObject.slug,
        path: remoteObject.path,
        state: "remote-new",
        localHash: null,
        baselineHash: null,
        remoteHash: remoteObject.sourceHash,
        conflicts: [],
        files: diffFileTexts([], null, remoteFiles, null, changedPaths(null, remoteFiles, null)),
      });
      continue;
    }
    if (localObject && !remoteObject) {
      const localFiles = objectFilesWithArtifacts(localObject);
      const baseFiles = baseline ? objectFilesWithArtifacts(baseline) : null;
      if (!baseline) {
        items.push({
          key,
          kind: localObject.kind,
          slug: localObject.slug,
          path: localObject.path,
          state: "to-push",
          localHash: localObject.sourceHash,
          baselineHash: null,
          remoteHash: null,
          conflicts: [],
          files: diffFileTexts([], localFiles, null, null, [...localFiles.keys()].sort()),
        });
        continue;
      }
      if (baseline.sourceHash === localObject.sourceHash) {
        items.push({
          key,
          kind: localObject.kind,
          slug: localObject.slug,
          path: localObject.path,
          state: "remote-deleted",
          localHash: localObject.sourceHash,
          baselineHash: baseline.sourceHash,
          remoteHash: null,
          conflicts: [],
          files: diffFileTexts(
            [],
            localFiles,
            null,
            baseFiles,
            changedPaths(localFiles, null, baseFiles)
          ),
        });
      } else {
        const conflicts: PlaybookMergeConflict[] = [
          {
            id: `${key}|deleted`,
            key,
            kind: localObject.kind,
            slug: localObject.slug,
            path: localObject.path,
            target: "file",
            field: null,
            section: null,
            base: baseline.body,
            remote: null,
            local: localObject.body,
            baseLine: null,
            remoteLine: null,
            localLine: null,
          },
        ];
        items.push({
          key,
          kind: localObject.kind,
          slug: localObject.slug,
          path: localObject.path,
          state: "merge-conflict",
          localHash: localObject.sourceHash,
          baselineHash: baseline?.sourceHash ?? null,
          remoteHash: null,
          conflicts,
          files: diffFileTexts(
            conflicts,
            localFiles,
            null,
            baseFiles,
            changedPaths(localFiles, null, baseFiles, conflicts)
          ),
        });
      }
      continue;
    }
    if (!localObject || !remoteObject) continue;
    if (localObject.sourceHash === remoteObject.sourceHash) {
      const localFiles = objectFilesWithArtifacts(localObject);
      const remoteFiles = objectFilesWithArtifacts(remoteObject);
      const baseFiles = baseline ? objectFilesWithArtifacts(baseline) : null;
      const artifactChanged = !sameFiles(
        objectArtifactFiles(localObject),
        objectArtifactFiles(remoteObject)
      );
      const baselineCurrent = baseline?.sourceHash === localObject.sourceHash;
      items.push({
        key,
        kind: localObject.kind,
        slug: localObject.slug,
        path: localObject.path,
        state: artifactChanged || !baselineCurrent ? "to-pull" : "synced",
        localHash: localObject.sourceHash,
        baselineHash: baseline?.sourceHash ?? null,
        remoteHash: remoteObject.sourceHash,
        conflicts: [],
        files: artifactChanged
          ? diffFileTexts(
              [],
              localFiles,
              remoteFiles,
              baseFiles,
              changedPaths(localFiles, remoteFiles, baseFiles ?? localFiles)
            )
          : [],
      });
      continue;
    }
    const localSourceFiles = objectFiles(localObject);
    const remoteSourceFiles = objectFiles(remoteObject);
    const baseSourceFiles = baseline ? objectFiles(baseline) : null;
    const localFiles = objectFilesWithArtifacts(localObject);
    const remoteFiles = objectFilesWithArtifacts(remoteObject);
    const baseFiles = baseline ? objectFilesWithArtifacts(baseline) : null;
    if (!baseline) {
      const conflicts: PlaybookMergeConflict[] = [
        {
          id: `${key}|baseline`,
          key,
          kind: localObject.kind,
          slug: localObject.slug,
          path: localObject.path,
          target: "file",
          field: null,
          section: null,
          base: null,
          remote: remoteObject.body,
          local: localObject.body,
          baseLine: null,
          remoteLine: null,
          localLine: null,
        },
      ];
      items.push({
        key,
        kind: localObject.kind,
        slug: localObject.slug,
        path: localObject.path,
        state: "merge-conflict",
        localHash: localObject.sourceHash,
        baselineHash: null,
        remoteHash: remoteObject.sourceHash,
        conflicts,
        files: diffFileTexts(
          conflicts,
          localFiles,
          remoteFiles,
          null,
          changedPaths(localFiles, remoteFiles, null, conflicts)
        ),
      });
      continue;
    }
    if (remoteObject.sourceHash === baseline.sourceHash) {
      const artifactChanged = !sameFiles(
        objectArtifactFiles(localObject),
        objectArtifactFiles(remoteObject)
      );
      items.push({
        key,
        kind: localObject.kind,
        slug: localObject.slug,
        path: localObject.path,
        state: artifactChanged ? "to-pull" : "to-push",
        localHash: localObject.sourceHash,
        baselineHash: baseline.sourceHash,
        remoteHash: remoteObject.sourceHash,
        conflicts: [],
        files: diffFileTexts(
          [],
          localFiles,
          remoteFiles,
          baseFiles,
          changedPaths(localFiles, remoteFiles, baseFiles)
        ),
      });
      continue;
    }
    const merged = mergePlaybookFiles({
      prefix: key,
      identity: { key, kind: localObject.kind, slug: localObject.slug },
      documentPath: localObject.path,
      recordPath: localObject.kind === "project" ? localObject.record.path : null,
      base: baseSourceFiles ?? new Map(),
      local: localSourceFiles,
      remote: remoteSourceFiles,
    });
    const mergedSourceNoop =
      merged.conflicts.length === 0 && sameFiles(merged.files, localSourceFiles);
    const artifactChanged = !sameFiles(
      objectArtifactFiles(localObject),
      objectArtifactFiles(remoteObject)
    );
    const cleanAndNoop = mergedSourceNoop && !artifactChanged;
    items.push({
      key,
      kind: localObject.kind,
      slug: localObject.slug,
      path: localObject.path,
      state:
        merged.conflicts.length > 0
          ? "merge-conflict"
          : artifactChanged
            ? "to-pull"
            : cleanAndNoop
              ? "to-push"
              : "to-pull",
      localHash: localObject.sourceHash,
      baselineHash: baseline.sourceHash,
      remoteHash: remoteObject.sourceHash,
      conflicts: merged.conflicts,
      files: diffFileTexts(
        merged.conflicts,
        localFiles,
        remoteFiles,
        baseFiles,
        changedPaths(localFiles, remoteFiles, baseFiles, merged.conflicts)
      ),
    });
  }
  items.sort((left, right) => left.key.localeCompare(right.key));
  const counts: Record<PlaybookDiffState, number> = {
    synced: 0,
    "to-push": 0,
    "to-pull": 0,
    "remote-new": 0,
    "remote-deleted": 0,
    "merge-conflict": 0,
  };
  for (const item of items) counts[item.state] += 1;
  return {
    status: "ready",
    repository: input.repository ?? remote.sourceRevision.repository,
    ref: input.ref ?? remote.sourceRevision.ref,
    commit: remote.sourceRevision.commit,
    localCommit: input.localCommit ?? null,
    items,
    counts,
  };
}
