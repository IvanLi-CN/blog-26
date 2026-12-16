import { db } from "@/lib/db";
import { playbookObjectKey, validatePlaybookCandidateFiles } from "@/lib/playbook/authoring";
import {
  mergePlaybookFiles,
  type PlaybookMergeConflict,
  type PlaybookMergeResolution,
} from "@/lib/playbook/merge";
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

function snapshotFiles(snapshot: PlaybookSourceSnapshot) {
  const files = new Map<string, Uint8Array>();
  for (const file of snapshot.files) files.set(file.path, file.bytes);
  for (const file of snapshot.artifacts) files.set(file.path, file.bytes);
  return files;
}

function removeObjectFiles(target: Map<string, Uint8Array>, object: PlaybookSourceObject) {
  for (const file of object.files) target.delete(file.path);
  if (object.kind === "project") target.delete(object.record.path);
}

function addObjectFiles(target: Map<string, Uint8Array>, files: Map<string, Uint8Array>) {
  for (const [path, bytes] of files) target.set(path, bytes);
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
  expectedCurrent?: PlaybookSnapshotIdentity | null;
  revision?: ContentRevisionContext;
}): Promise<PlaybookPullResult> {
  const now = input.now ?? Date.now();
  const local = buildPlaybookSourceSnapshotFromContent(
    input.remote.sourceRevision,
    input.remote.tree
  );
  if (!local) {
    const published = publishPlaybookContent({
      snapshot: input.remote,
      sourceRevision: input.remote.sourceRevision,
      tree: input.remote.tree,
      batchId: input.batchId,
      actor: input.actor,
      now,
      expectedCurrent: input.expectedCurrent,
      baseline: { snapshot: input.remote },
      revision: input.revision ? { changeKind: "pull", actor: input.revision } : undefined,
    });
    return { status: "merged", revision: published.revision, conflicts: [] };
  }

  const localByKey = new Map(
    [...local.topics, ...local.projects, ...local.policies].map((object) => [
      playbookObjectKey(object.kind, object.slug),
      object,
    ])
  );
  const remoteByKey = new Map(
    [...input.remote.topics, ...input.remote.projects, ...input.remote.policies].map((object) => [
      playbookObjectKey(object.kind, object.slug),
      object,
    ])
  );
  const baselines = baselineObjects();
  const target = snapshotFiles(local);
  const conflicts: PlaybookPullConflict[] = [];
  const preserveBaselineKeys = new Set<string>();
  let changes = 0;

  for (const key of new Set([...localByKey.keys(), ...remoteByKey.keys()])) {
    const localObject = localByKey.get(key);
    const remoteObject = remoteByKey.get(key);
    const baseline = baselines.get(key);

    if (!localObject && remoteObject) {
      addObjectFiles(target, objectFiles(remoteObject));
      changes += 1;
      continue;
    }
    if (localObject && !remoteObject) {
      if (baseline && baseline.sourceHash === localObject.sourceHash) {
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
          preserveBaselineKeys.add(key);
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
              base: baseline ? baseline.body : null,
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
    if (localObject.sourceHash === remoteObject.sourceHash) continue;
    if (!baseline) {
      const choice = input.resolutions
        ?.get(key)
        ?.find((entry) => entry.conflictId === `${key}|baseline`)?.choice;
      if (choice === "remote") {
        removeObjectFiles(target, localObject);
        addObjectFiles(target, objectFiles(remoteObject));
        changes += 1;
        continue;
      }
      if (choice === "local") {
        preserveBaselineKeys.add(key);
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
    removeObjectFiles(target, localObject);
    addObjectFiles(target, merged.files);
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
