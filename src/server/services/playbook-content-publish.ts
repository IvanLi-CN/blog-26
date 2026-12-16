import { computePlaybookContentHash } from "@/lib/playbook/manifest";
import { projectPlaybookSourceSnapshot } from "@/lib/playbook/projection";
import type { PlaybookSourceSnapshot } from "@/lib/playbook/source-snapshot";
import {
  type ContentRevisionContext,
  runContentWriteTransaction,
} from "./content-revision-service";
import { writePlaybookContentImport, writePlaybookSyncBaselinesTx } from "./playbook-content-store";
import {
  getPlaybookSnapshotStore,
  type PlaybookSnapshotCandidate,
  type PlaybookSnapshotIdentity,
} from "./playbook-snapshot-store";

export interface PublishPlaybookContentInput {
  snapshot: PlaybookSourceSnapshot;
  batchId: string;
  actor: { id: string; source: string };
  now?: number;
  expectedCurrent?: PlaybookSnapshotIdentity | null;
  /** Real repository identity; defaults to the snapshot's own provenance. */
  sourceRevision?: PlaybookSourceSnapshot["sourceRevision"];
  tree?: string;
  /** Remote-side ancestor to persist for a pull; conflicted keys keep their previous baseline. */
  baseline?: {
    snapshot: PlaybookSourceSnapshot;
    preserveKeys?: ReadonlySet<string>;
  };
  /** Set by the action layer so each changed object records a revision. */
  revision?: { changeKind: "publish_batch" | "pull" | "rollback"; actor: ContentRevisionContext };
}

export interface PublishPlaybookContentResult {
  revision: number;
  contentHash: string;
  status: "adopted" | "unchanged";
}

/**
 * Publishes one validated candidate atomically: object rows, content revision,
 * and the current projection generation switch share a single transaction.
 */
export function publishPlaybookContent(
  input: PublishPlaybookContentInput
): PublishPlaybookContentResult {
  const now = input.now ?? Date.now();
  const snapshot: PlaybookSourceSnapshot = {
    ...input.snapshot,
    sourceRevision: input.sourceRevision ?? input.snapshot.sourceRevision,
    tree: input.tree ?? input.snapshot.tree,
  };
  const projection = projectPlaybookSourceSnapshot(snapshot, {
    generatedAt: new Date(now).toISOString(),
  });
  const contentHash = computePlaybookContentHash(projection.public);
  const candidate: PlaybookSnapshotCandidate = {
    ...projection.public,
    sourceRevision: snapshot.sourceRevision,
    contentHash,
    sourceSnapshot: snapshot,
    admin: projection.admin,
  };

  const store = getPlaybookSnapshotStore();
  // Publish is the dominant producer of Playbook revisions, so it allocates the
  // revision number under the same write lock and replay as every other recorder.
  return runContentWriteTransaction((tx) => {
    const adoption = store.writeAdoption(tx, candidate, {
      checkedAt: now,
      adoptedAt: now,
      expectedCurrent: input.expectedCurrent,
    });
    const imported = writePlaybookContentImport(tx, snapshot, {
      actor: input.actor.id,
      source: input.actor.source,
      batchId: input.batchId,
      now,
      forceNewRevision: true,
      revision: input.revision,
    });
    if (input.baseline) {
      writePlaybookSyncBaselinesTx(tx, input.baseline.snapshot, now, input.baseline.preserveKeys);
    }
    return {
      revision: imported.revision,
      contentHash,
      status: adoption.status,
    };
  });
}
