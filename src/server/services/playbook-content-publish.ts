import { db } from "@/lib/db";
import { computePlaybookContentHash } from "@/lib/playbook/manifest";
import { projectPlaybookSourceSnapshot } from "@/lib/playbook/projection";
import type { PlaybookSourceSnapshot } from "@/lib/playbook/source-snapshot";
import { writePlaybookContentImport } from "./playbook-content-store";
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
  const projection = projectPlaybookSourceSnapshot(input.snapshot, {
    generatedAt: new Date(now).toISOString(),
  });
  const contentHash = computePlaybookContentHash(projection.public);
  const candidate: PlaybookSnapshotCandidate = {
    ...projection.public,
    sourceRevision: input.snapshot.sourceRevision,
    contentHash,
    sourceSnapshot: input.snapshot,
    admin: projection.admin,
  };

  const store = getPlaybookSnapshotStore();
  return db.transaction((tx) => {
    const adoption = store.writeAdoption(tx, candidate, {
      checkedAt: now,
      adoptedAt: now,
      expectedCurrent: input.expectedCurrent,
    });
    const imported = writePlaybookContentImport(tx, input.snapshot, {
      actor: input.actor.id,
      source: input.actor.source,
      batchId: input.batchId,
      now,
    });
    return {
      revision: imported.revision,
      contentHash,
      status: adoption.status,
    };
  });
}
