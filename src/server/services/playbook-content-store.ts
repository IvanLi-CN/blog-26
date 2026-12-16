import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { type PlaybookObjectKind, playbookObjectKey } from "@/lib/playbook/authoring";
import { sha256 } from "@/lib/playbook/manifest";
import type { PlaybookSourceObject, PlaybookSourceSnapshot } from "@/lib/playbook/source-snapshot";
import { computePlaybookSourceContentHash } from "@/lib/playbook/source-snapshot";
import { decodePlaybookSourceSnapshot } from "@/lib/playbook/source-snapshot-codec";
import type { PlaybookGitHubSourceRevision } from "@/lib/playbook/types";
import {
  contentFileRefs,
  playbookContentObjects,
  playbookContentRevisions,
  playbookSnapshots,
  playbookSyncBaselines,
} from "@/lib/schema";
import { replacePlaybookFileRefs } from "./content-file-index";
import { recordExistingContentFileSync } from "./content-files";
import {
  type ContentRevisionContext,
  type ContentRevisionDomain,
  type PlaybookRevisionFile,
  playbookRevisionFiles,
  recordPlaybookRevision,
  runContentWriteTransaction,
} from "./content-revision-service";
import { recordMediaIdentity } from "./media-identity";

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

interface EncodedPlaybookFileV3 {
  path: string;
  blobSha: string;
  sha256: string;
  text?: string;
  media?: string;
}

interface EncodedPlaybookObjectRefV3 {
  slug: string;
  path: string;
  frontmatter: Record<string, unknown>;
  body: string;
  sourceHash: string;
  files: string[];
  resources: Array<{ path: string; relativePath: string }>;
  generatedArtifacts: Array<{ kind: string; path: string; metadata: unknown }>;
  visibility: string | null;
  record?: string;
  recordMetadata?: Record<string, unknown>;
  sourceVisibility?: string | null;
}

interface EncodedPlaybookObjectPayloadV3 {
  version: 3;
  sourceRevision: PlaybookGitHubSourceRevision;
  tree: string;
  contentHash: string;
  files: EncodedPlaybookFileV3[];
  artifacts: EncodedPlaybookFileV3[];
  objects: Array<{ kind: PlaybookObjectKind; ref: EncodedPlaybookObjectRefV3 }>;
}

function playbookMediaRoot() {
  return join(dirname(resolve(process.env.DB_PATH || "./sqlite.db")), "playbook-media");
}

function encodeFileV3(
  file: PlaybookSourceSnapshot["files"][number],
  kind: PlaybookObjectKind,
  slug: string,
  registerFile: boolean
): EncodedPlaybookFileV3 {
  const identity = { path: file.path, blobSha: file.blobSha, sha256: file.sha256 };
  const bytes = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
  if (file.text !== null && Buffer.from(file.text, "utf8").equals(bytes))
    return { ...identity, text: file.text };
  const media = `${kind}/${slug}/${file.sha256}`;
  const absolute = join(playbookMediaRoot(), media);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, file.bytes);
  recordMediaIdentity(media, file.bytes);
  if (db && registerFile) {
    recordExistingContentFileSync({
      bytes: file.bytes,
      storageKey: media,
      storageClass: "playbook-legacy",
      mime: null,
    });
  }
  return { ...identity, media };
}

function decodeFileV3(file: EncodedPlaybookFileV3): PlaybookSourceSnapshot["files"][number] {
  let bytes: Uint8Array;
  if (file.text !== undefined) bytes = new TextEncoder().encode(file.text);
  else if (file.media) bytes = Uint8Array.from(readFileSync(join(playbookMediaRoot(), file.media)));
  else throw new Error(`Playbook content file has no body: ${file.path}`);
  if (sha256(bytes) !== file.sha256)
    throw new Error(`Playbook content file digest mismatch: ${file.path}`);
  let text: string | null = null;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = null;
  }
  return { path: file.path, blobSha: file.blobSha, sha256: file.sha256, bytes, text };
}

function encodeObjectRefV3(
  object: PlaybookSourceObject,
  files: Map<string, EncodedPlaybookFileV3>
): EncodedPlaybookObjectRefV3 {
  const ref: EncodedPlaybookObjectRefV3 = {
    slug: object.slug,
    path: object.path,
    frontmatter: object.frontmatter,
    body: object.body,
    sourceHash: object.sourceHash,
    files: object.files.map((file) => file.path),
    resources: object.resources.map((resource) => ({
      path: resource.path,
      relativePath: resource.relativePath,
    })),
    generatedArtifacts: object.generatedArtifacts.map((artifact) => ({
      kind: artifact.kind,
      path: artifact.path,
      metadata: artifact.metadata,
    })),
    visibility: object.visibility,
  };
  if (object.kind === "project") {
    ref.record = object.record.path;
    ref.recordMetadata = object.recordMetadata;
    ref.sourceVisibility = object.sourceVisibility;
  }
  for (const file of files.values()) void file;
  return ref;
}

export function encodePlaybookObjectPayload(
  object: PlaybookSourceObject,
  sourceRevision: PlaybookGitHubSourceRevision,
  tree: string,
  options: { syncRefs?: boolean; registerFiles?: boolean } = {}
) {
  const registerFiles = options.registerFiles ?? true;
  const fileMap = new Map<string, PlaybookSourceSnapshot["files"][number]>();
  for (const file of object.files) fileMap.set(file.path, file);
  for (const resource of object.resources) fileMap.set(resource.file.path, resource.file);
  if (object.kind === "project") fileMap.set(object.record.path, object.record);
  const sorted = [...fileMap.values()].sort((left, right) => (left.path < right.path ? -1 : 1));
  const encodedFiles = new Map<string, EncodedPlaybookFileV3>();
  for (const file of sorted)
    encodedFiles.set(file.path, encodeFileV3(file, object.kind, object.slug, registerFiles));
  const payload: EncodedPlaybookObjectPayloadV3 = {
    version: 3,
    sourceRevision,
    tree,
    contentHash: computePlaybookSourceContentHash(sorted),
    files: [...encodedFiles.values()],
    artifacts: object.generatedArtifacts.map((artifact) =>
      encodeFileV3(artifact.file, object.kind, object.slug, registerFiles)
    ),
    objects: [{ kind: object.kind, ref: encodeObjectRefV3(object, encodedFiles) }],
  };
  if (db && options.syncRefs !== false) {
    const entries = new Map<string, { path: string; sha256: string; originalName: string }>();
    for (const file of [...payload.files, ...payload.artifacts]) {
      if (!file.media) continue;
      entries.set(file.media, {
        path: file.media,
        sha256: file.sha256,
        originalName: file.path.split("/").pop() ?? file.path,
      });
    }
    replacePlaybookFileRefs({
      contentKind: `playbook_${object.kind}`,
      contentId: playbookObjectKey(object.kind, object.slug),
      entries: [...entries.values()],
    });
  }
  return JSON.stringify(payload);
}

export function decodePlaybookObjectPayload(
  payload: string,
  expected?: { kind: PlaybookObjectKind; slug: string }
): PlaybookSourceObject {
  const parsed = JSON.parse(payload) as { version?: unknown };
  if (parsed.version !== 3) {
    const snapshot = decodePlaybookSourceSnapshot(payload);
    const object = expected
      ? [...snapshot.topics, ...snapshot.projects, ...snapshot.policies].find(
          (candidate) => candidate.kind === expected.kind && candidate.slug === expected.slug
        )
      : (snapshot.topics[0] ?? snapshot.projects[0] ?? snapshot.policies[0]);
    if (!object) throw new Error("Playbook content object payload has no object");
    return object;
  }
  const data = parsed as EncodedPlaybookObjectPayloadV3;
  const byPath = new Map(data.files.map((file) => [file.path, decodeFileV3(file)]));
  const artifactByPath = new Map(data.artifacts.map((file) => [file.path, decodeFileV3(file)]));
  const entry = data.objects[0];
  if (!entry) throw new Error("Playbook content object payload has no object");
  const ref = entry.ref;
  const files = ref.files.map((path) => {
    const file = byPath.get(path);
    if (!file) throw new Error(`Playbook content object file is missing: ${path}`);
    return file;
  });
  const base = {
    slug: ref.slug,
    path: ref.path,
    frontmatter: ref.frontmatter,
    body: ref.body,
    sourceHash: ref.sourceHash,
    files,
    resources: ref.resources.map((resource) => {
      const file = byPath.get(resource.path);
      if (!file) throw new Error(`Playbook content resource is missing: ${resource.path}`);
      return { path: resource.path, relativePath: resource.relativePath, file };
    }),
    generatedArtifacts: ref.generatedArtifacts.map((artifact) => {
      const file = artifactByPath.get(artifact.path);
      if (!file) throw new Error(`Playbook content artifact is missing: ${artifact.path}`);
      return {
        kind: artifact.kind as "topic-report" | "project-fingerprint",
        path: artifact.path,
        file,
        metadata: artifact.metadata,
      };
    }),
    visibility: ref.visibility as PlaybookSourceObject["visibility"],
  };
  if (entry.kind === "project") {
    const recordPath = ref.record;
    if (!recordPath) throw new Error("Playbook project payload has no record");
    const record = byPath.get(recordPath);
    if (!record) throw new Error(`Playbook project record is missing: ${recordPath}`);
    return {
      kind: "project",
      ...base,
      record,
      recordMetadata: ref.recordMetadata ?? {},
      sourceVisibility: (ref.sourceVisibility ?? null) as PlaybookSourceObject["visibility"],
    };
  }
  return { kind: entry.kind, ...base } as PlaybookSourceObject;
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

/** Rewrites legacy v2 payloads so binary resources move into media storage. */
export function compactPlaybookContentPayloads(): number {
  let compacted = 0;
  for (const row of db.select().from(playbookContentObjects).all()) {
    const parsed = JSON.parse(row.payload) as { version?: unknown };
    if (parsed.version === 3) continue;
    const snapshot = decodePlaybookSourceSnapshot(row.payload);
    const object = [...snapshot.topics, ...snapshot.projects, ...snapshot.policies].find(
      (candidate) => candidate.kind === row.kind && candidate.slug === row.slug
    );
    if (!object) continue;
    // revision-exempt: payload compaction rewrites the encoding, not the content
    db.update(playbookContentObjects)
      .set({ payload: encodePlaybookObjectPayload(object, snapshot.sourceRevision, snapshot.tree) })
      .where(eq(playbookContentObjects.key, row.key))
      .run();
    compacted += 1;
  }
  return compacted;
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
    forceNewRevision?: boolean;
    revision?: { changeKind: "publish_batch" | "pull" | "rollback"; actor: ContentRevisionContext };
  }
): PlaybookContentImportResult {
  return runContentWriteTransaction((tx) => writePlaybookContentImport(tx, snapshot, options));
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
    forceNewRevision?: boolean;
    revision?: { changeKind: "publish_batch" | "pull" | "rollback"; actor: ContentRevisionContext };
  }
): PlaybookContentImportResult {
  const now = options.now ?? Date.now();
  const snapshotFingerprint = playbookSnapshotFingerprint(snapshot);
  const objects = [...snapshot.topics, ...snapshot.projects, ...snapshot.policies];
  const keys = new Set(objects.map((object) => playbookObjectKey(object.kind, object.slug)));

  const existing = options.forceNewRevision
    ? undefined
    : tx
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

  // One read for every object: the pre-state lookup and the unchanged check share it.
  const existingByKey = new Map(
    keys.size === 0
      ? []
      : tx
          .select()
          .from(playbookContentObjects)
          .where(inArray(playbookContentObjects.key, [...keys]))
          .all()
          .map((row) => [row.key, row] as const)
  );

  const replacedRows = new Map<string, PlaybookContentObjectRecord>();
  const createdObjects = new Map<string, PlaybookSourceObject>();
  if (options.revision) {
    for (const object of objects) {
      const key = playbookObjectKey(object.kind, object.slug);
      const row = existingByKey.get(key);
      if (!row) {
        createdObjects.set(key, object);
        continue;
      }
      if (row.contentHash === object.sourceHash) continue;
      replacedRows.set(key, mapObjectRow(row));
    }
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
    // Record beside the write so the pre-state captured above and this object's
    // history stay in one scope; the maps were filled before any write ran.
    if (options.revision) {
      const { changeKind, actor } = options.revision;
      const created = createdObjects.get(key);
      if (created)
        recordPlaybookRevision(tx, {
          domain: `playbook_${created.kind}` as ContentRevisionDomain,
          object: {
            kind: created.kind,
            slug: created.slug,
            path: created.path,
            contentHash: created.sourceHash,
            revision,
          },
          files: objectRevisionFiles(created),
          changeKind: "create",
          actor,
          batchId: options.batchId ?? null,
          createdAt: now,
        });
      else {
        const replaced = replacedRows.get(key);
        if (replaced)
          recordPlaybookRevision(tx, {
            domain: `playbook_${replaced.kind}` as ContentRevisionDomain,
            object: {
              kind: replaced.kind,
              slug: replaced.slug,
              path: replaced.path,
              contentHash: replaced.contentHash,
              revision: replaced.revision,
            },
            files: objectRevisionFiles(replaced.object),
            changeKind,
            actor,
            batchId: options.batchId ?? null,
            createdAt: now,
          });
      }
    }
  }

  const removedRows = tx
    .delete(playbookContentObjects)
    .where(
      keys.size === 0
        ? sql`1 = 1`
        : sql`${playbookContentObjects.key} not in (${sql.join(
            [...keys].map((key) => sql`${key}`),
            sql`, `
          )})`
    )
    .returning()
    .all();
  for (const row of removedRows)
    tx.delete(contentFileRefs)
      .where(
        and(
          eq(contentFileRefs.contentKind, `playbook_${row.kind}`),
          eq(contentFileRefs.contentId, row.key)
        )
      )
      .run();

  if (options.revision) {
    const { actor } = options.revision;
    for (const row of removedRows)
      recordPlaybookRevision(tx, {
        domain: `playbook_${row.kind}` as ContentRevisionDomain,
        object: {
          kind: row.kind,
          slug: row.slug,
          path: row.path,
          contentHash: row.contentHash,
          revision: row.revision,
        },
        files: objectRevisionFiles(mapObjectRow(row).object),
        changeKind: "delete",
        actor,
        batchId: options.batchId ?? null,
        createdAt: now,
      });
  }

  if (options.recordBaseline) {
    writePlaybookSyncBaselinesTx(tx, snapshot, now);
  }

  tx.update(playbookSnapshots).set({ revision }).where(eq(playbookSnapshots.slot, "current")).run();

  return {
    revision,
    snapshotFingerprint,
    imported: objects.length,
    removed: removedRows.length,
    unchanged: Boolean(existing),
  };
}

export function writePlaybookSyncBaselinesTx(
  tx: PlaybookContentTransaction,
  snapshot: PlaybookSourceSnapshot,
  now: number,
  preserveKeys?: ReadonlySet<string>
) {
  const objects = [...snapshot.topics, ...snapshot.projects, ...snapshot.policies];
  const keys = new Set(objects.map((object) => playbookObjectKey(object.kind, object.slug)));
  for (const object of objects) {
    const key = playbookObjectKey(object.kind, object.slug);
    if (preserveKeys?.has(key)) continue;
    const baseline = {
      objectKey: key,
      files: encodePlaybookObjectPayload(object, snapshot.sourceRevision, snapshot.tree, {
        syncRefs: false,
        registerFiles: false,
      }),
      remoteCommit: snapshot.sourceRevision.commit,
      updatedAt: now,
    };
    tx.insert(playbookSyncBaselines)
      .values(baseline)
      .onConflictDoUpdate({ target: playbookSyncBaselines.objectKey, set: baseline })
      .run();
  }
  const retained = new Set([...keys, ...(preserveKeys ?? [])]);
  tx.delete(playbookSyncBaselines)
    .where(
      retained.size === 0
        ? sql`1 = 1`
        : sql`${playbookSyncBaselines.objectKey} not in (${sql.join(
            [...retained].map((key) => sql`${key}`),
            sql`, `
          )})`
    )
    .run();
}

export function writePlaybookSyncBaselines(snapshot: PlaybookSourceSnapshot, now = Date.now()) {
  db.transaction((tx) => writePlaybookSyncBaselinesTx(tx, snapshot, now));
}

/** Every file a stored Playbook object pins, text inline and binary by sha256. */
function objectRevisionFiles(object: PlaybookSourceObject) {
  const files = [...object.files, ...object.resources.map((resource) => resource.file)];
  const record = (object as { record?: { path: string; sha256: string; text: string | null } })
    .record;
  if (record) files.push(record as (typeof files)[number]);
  return playbookRevisionFiles(
    files.map((file) => ({ path: file.path, sha256: file.sha256, text: file.text }))
  );
}

/**
 * Current object and the files it pins, for the after side of its latest
 * revision. Returns null when the object no longer exists.
 */
export function readPlaybookObjectRevision(key: string): {
  object: { kind: string; slug: string; path: string; contentHash: string; revision: number };
  files: PlaybookRevisionFile[];
} | null {
  const row = db
    .select()
    .from(playbookContentObjects)
    .where(eq(playbookContentObjects.key, key))
    .get();
  if (!row) return null;
  return {
    object: {
      kind: row.kind,
      slug: row.slug,
      path: row.path,
      contentHash: row.contentHash,
      revision: row.revision,
    },
    files: objectRevisionFiles(mapObjectRow(row).object),
  };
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
    object: decodePlaybookObjectPayload(row.payload, { kind: row.kind, slug: row.slug }),
    updatedAt: row.updatedAt,
  };
}
