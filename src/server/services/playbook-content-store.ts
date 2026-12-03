import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { type PlaybookObjectKind, playbookObjectKey } from "@/lib/playbook/authoring";
import { sha256 } from "@/lib/playbook/manifest";
import type { PlaybookSourceObject, PlaybookSourceSnapshot } from "@/lib/playbook/source-snapshot";
import { computePlaybookSourceContentHash } from "@/lib/playbook/source-snapshot";
import {
  decodePlaybookSourceSnapshot,
  encodePlaybookSourceSnapshot,
} from "@/lib/playbook/source-snapshot-codec";
import type { PlaybookGitHubSourceRevision } from "@/lib/playbook/types";
import {
  playbookContentObjects,
  playbookContentRevisions,
  playbookSnapshots,
  playbookSyncBaselines,
} from "@/lib/schema";

export interface PlaybookContentObjectRecord {
  key: string;
  kind: PlaybookObjectKind;
  slug: string;
  path: string;
  contentHash: string;
  revision: number;
  object: PlaybookSourceObject;
  updatedAt: number;
}

export interface PlaybookContentRevisionRecord {
  revision: number;
  batchId: string | null;
  actor: string;
  source: string;
  snapshotFingerprint: string;
  publicProjectionHash: string | null;
  createdAt: number;
}

export interface PlaybookContentImportResult {
  revision: number;
  snapshotFingerprint: string;
  imported: number;
  removed: number;
  /** True when the same snapshot fingerprint already exists. */
  unchanged: boolean;
}

export type PlaybookContentTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function encodePlaybookObjectPayload(
  object: PlaybookSourceObject,
  sourceRevision: PlaybookGitHubSourceRevision,
  tree: string
) {
  const files = new Map<string, PlaybookSourceSnapshot["files"][number]>();
  for (const file of object.files) files.set(file.path, file);
  for (const resource of object.resources) files.set(resource.file.path, resource.file);
  if (object.kind === "project") files.set(object.record.path, object.record);

  const sorted = [...files.values()].sort((left, right) => (left.path < right.path ? -1 : 1));
  const single: PlaybookSourceSnapshot = {
    sourceRevision,
    tree,
    contentHash: computePlaybookSourceContentHash(sorted),
    files: sorted,
    artifacts: object.generatedArtifacts.map((artifact) => artifact.file),
    topics: object.kind === "topic" ? [object] : [],
    projects: object.kind === "project" ? [object] : [],
    policies: object.kind === "policy" ? [object] : [],
  };
  return encodePlaybookSourceSnapshot(single);
}

export function decodePlaybookObjectPayload(payload: string): PlaybookSourceObject {
  const snapshot = decodePlaybookSourceSnapshot(payload);
  const object = snapshot.topics[0] ?? snapshot.projects[0] ?? snapshot.policies[0];
  if (!object) throw new Error("Playbook content object payload has no object");
  return object;
}

export function playbookSnapshotFingerprint(snapshot: PlaybookSourceSnapshot) {
  const objects = [...snapshot.topics, ...snapshot.projects, ...snapshot.policies]
    .map((object) => `${playbookObjectKey(object.kind, object.slug)}\u0000${object.sourceHash}`)
    .sort();
  return sha256(objects.join("\n"));
}

export function countPlaybookContentObjects(): number {
  const row = db.select({ count: sql<number>`count(*)` }).from(playbookContentObjects).get();
  return row?.count ?? 0;
}

export function listPlaybookContentObjects(): PlaybookContentObjectRecord[] {
  return db
    .select()
    .from(playbookContentObjects)
    .orderBy(playbookContentObjects.kind, playbookContentObjects.slug)
    .all()
    .map(mapObjectRow);
}

export function getPlaybookContentObject(
  kind: PlaybookObjectKind,
  slug: string
): PlaybookContentObjectRecord | null {
  const row = db
    .select()
    .from(playbookContentObjects)
    .where(eq(playbookContentObjects.key, playbookObjectKey(kind, slug)))
    .get();
  return row ? mapObjectRow(row) : null;
}

export function getPlaybookContentRevision(): PlaybookContentRevisionRecord | null {
  const row = db
    .select()
    .from(playbookContentRevisions)
    .orderBy(desc(playbookContentRevisions.revision))
    .limit(1)
    .get();
  return row ?? null;
}

export function buildPlaybookSourceSnapshotFromContent(
  sourceRevision: PlaybookGitHubSourceRevision,
  tree: string
): PlaybookSourceSnapshot | null {
  const rows = listPlaybookContentObjects();
  if (rows.length === 0) return null;

  const files = new Map<string, PlaybookSourceSnapshot["files"][number]>();
  const artifacts = new Map<string, PlaybookSourceSnapshot["artifacts"][number]>();
  const topics: PlaybookSourceSnapshot["topics"] = [];
  const projects: PlaybookSourceSnapshot["projects"] = [];
  const policies: PlaybookSourceSnapshot["policies"] = [];

  for (const row of rows) {
    const object = row.object;
    for (const file of object.files) files.set(file.path, file);
    for (const resource of object.resources) files.set(resource.file.path, resource.file);
    for (const artifact of object.generatedArtifacts)
      artifacts.set(artifact.file.path, artifact.file);
    if (object.kind === "project") files.set(object.record.path, object.record);
    if (object.kind === "topic") topics.push(object);
    else if (object.kind === "project") projects.push(object);
    else policies.push(object);
  }

  const sortedFiles = [...files.values()].sort((left, right) => (left.path < right.path ? -1 : 1));
  const sortedArtifacts = [...artifacts.values()].sort((left, right) =>
    left.path < right.path ? -1 : 1
  );
  return {
    sourceRevision,
    tree,
    contentHash: computePlaybookSourceContentHash(sortedFiles),
    files: sortedFiles,
    artifacts: sortedArtifacts,
    topics,
    projects,
    policies,
  };
}

export function importPlaybookSourceSnapshot(
  snapshot: PlaybookSourceSnapshot,
  options: {
    actor: string;
    source: string;
    batchId?: string | null;
    now?: number;
    recordBaseline?: boolean;
  }
): PlaybookContentImportResult {
  return db.transaction((tx) => writePlaybookContentImport(tx, snapshot, options));
}

export function writePlaybookContentImport(
  tx: PlaybookContentTransaction,
  snapshot: PlaybookSourceSnapshot,
  options: {
    actor: string;
    source: string;
    batchId?: string | null;
    now?: number;
    recordBaseline?: boolean;
  }
): PlaybookContentImportResult {
  const now = options.now ?? Date.now();
  const snapshotFingerprint = playbookSnapshotFingerprint(snapshot);
  const objects = [...snapshot.topics, ...snapshot.projects, ...snapshot.policies];
  const keys = new Set(objects.map((object) => playbookObjectKey(object.kind, object.slug)));

  const existing = tx
    .select()
    .from(playbookContentRevisions)
    .where(eq(playbookContentRevisions.snapshotFingerprint, snapshotFingerprint))
    .orderBy(desc(playbookContentRevisions.revision))
    .limit(1)
    .get();
  let revision = existing?.revision;
  if (revision === undefined) {
    const revisionRow = tx
      .insert(playbookContentRevisions)
      .values({
        batchId: options.batchId ?? null,
        actor: options.actor,
        source: options.source,
        snapshotFingerprint,
        createdAt: now,
      })
      .returning({ revision: playbookContentRevisions.revision })
      .get();
    if (!revisionRow) throw new Error("Playbook content revision could not be created");
    revision = revisionRow.revision;
  }

  for (const object of objects) {
    const key = playbookObjectKey(object.kind, object.slug);
    const values = {
      key,
      kind: object.kind,
      slug: object.slug,
      path: object.path,
      contentHash: object.sourceHash,
      revision,
      payload: encodePlaybookObjectPayload(object, snapshot.sourceRevision, snapshot.tree),
      updatedAt: now,
    };
    tx.insert(playbookContentObjects)
      .values(values)
      .onConflictDoUpdate({ target: playbookContentObjects.key, set: values })
      .run();
  }

  const removed = tx
    .delete(playbookContentObjects)
    .where(
      keys.size === 0
        ? sql`1 = 1`
        : sql`${playbookContentObjects.key} not in (${sql.join(
            [...keys].map((key) => sql`${key}`),
            sql`, `
          )})`
    )
    .returning({ key: playbookContentObjects.key })
    .all().length;

  if (options.recordBaseline) {
    writePlaybookSyncBaselinesTx(tx, snapshot, now);
  }

  tx.update(playbookSnapshots).set({ revision }).where(eq(playbookSnapshots.slot, "current")).run();

  return {
    revision,
    snapshotFingerprint,
    imported: objects.length,
    removed,
    unchanged: Boolean(existing),
  };
}

function writePlaybookSyncBaselinesTx(
  tx: PlaybookContentTransaction,
  snapshot: PlaybookSourceSnapshot,
  now: number
) {
  const objects = [...snapshot.topics, ...snapshot.projects, ...snapshot.policies];
  const keys = new Set(objects.map((object) => playbookObjectKey(object.kind, object.slug)));
  for (const object of objects) {
    const key = playbookObjectKey(object.kind, object.slug);
    const baseline = {
      objectKey: key,
      files: encodePlaybookObjectPayload(object, snapshot.sourceRevision, snapshot.tree),
      remoteCommit: snapshot.sourceRevision.commit,
      updatedAt: now,
    };
    tx.insert(playbookSyncBaselines)
      .values(baseline)
      .onConflictDoUpdate({ target: playbookSyncBaselines.objectKey, set: baseline })
      .run();
  }
  tx.delete(playbookSyncBaselines)
    .where(
      keys.size === 0
        ? sql`1 = 1`
        : sql`${playbookSyncBaselines.objectKey} not in (${sql.join(
            [...keys].map((key) => sql`${key}`),
            sql`, `
          )})`
    )
    .run();
}

export function writePlaybookSyncBaselines(snapshot: PlaybookSourceSnapshot, now = Date.now()) {
  db.transaction((tx) => writePlaybookSyncBaselinesTx(tx, snapshot, now));
}

function mapObjectRow(
  row: typeof playbookContentObjects.$inferSelect
): PlaybookContentObjectRecord {
  return {
    key: row.key,
    kind: row.kind,
    slug: row.slug,
    path: row.path,
    contentHash: row.contentHash,
    revision: row.revision,
    object: decodePlaybookObjectPayload(row.payload),
    updatedAt: row.updatedAt,
  };
}
