import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { validatePlaybookEdition } from "@/lib/playbook/cache";
import { comparePlaybookSnapshots } from "@/lib/playbook/github-source";
import { computePlaybookContentHash, encodeJson, parseJson } from "@/lib/playbook/manifest";
import type { PlaybookAdministratorProjection } from "@/lib/playbook/projection";
import {
  assertPlaybookAdministratorProjection,
  assertPublicCatalog,
  commitSchema,
  digestSchema,
  githubRefSchema,
  githubRepositorySchema,
  githubSourceRevisionSchema,
  searchSchema,
} from "@/lib/playbook/schema";
import type { PlaybookSourceSnapshot } from "@/lib/playbook/source-snapshot";
import {
  computePlaybookSourceSnapshotIdentity,
  decodePlaybookSourceSnapshot,
  decodePlaybookSourceSnapshotIdentity,
  encodePlaybookSourceSnapshot,
  encodePlaybookSourceSnapshotIdentity,
  type PlaybookSourceFileIdentity,
} from "@/lib/playbook/source-snapshot-codec";
import type {
  PlaybookGitHubSnapshot,
  PlaybookNormalizedSnapshot,
  PlaybookSnapshotComparison,
} from "@/lib/playbook/types";
import { playbookSnapshots } from "@/lib/schema";
import {
  compactPlaybookContentPayloads,
  countPlaybookContentObjects,
  writePlaybookContentImport,
} from "./playbook-content-store";

export type {
  PlaybookSourceFileIdentity,
  PlaybookSourceSnapshotIdentity,
} from "@/lib/playbook/source-snapshot-codec";

export type PlaybookSnapshotSlot = "current" | "previous";
export type PlaybookSnapshotProvider = "github" | "seed";

export interface PlaybookSnapshotSourceRevision {
  provider: PlaybookSnapshotProvider;
  repository: string;
  ref: string;
  commit: string;
}

export interface PlaybookStoredSnapshot extends PlaybookNormalizedSnapshot {
  sourceRevision: PlaybookSnapshotSourceRevision;
  contentHash: string;
  slot: PlaybookSnapshotSlot;
  checkedAt: number;
  adoptedAt: number;
  taskId: string | null;
}

/** Source identity persisted for a version, including the full file set identity. */
export interface PlaybookStoredSourceIdentity {
  sourceRevision: PlaybookSnapshotSourceRevision;
  tree: string | null;
  contentHash: string;
  files: PlaybookSourceFileIdentity[];
}

/** A stored version with its public, administrator and source projections. */
export interface PlaybookStoredVersion extends PlaybookStoredSnapshot {
  /** Digest of the public projection; unlike a source-only change it stays stable. */
  publicProjectionHash: string;
  sourceIdentity: PlaybookStoredSourceIdentity;
  sourceSnapshot: PlaybookSourceSnapshot | null;
  admin: PlaybookAdministratorProjection | null;
}

export interface PlaybookSnapshotCandidate extends PlaybookNormalizedSnapshot {
  sourceRevision: PlaybookSnapshotSourceRevision;
  /** Digest of the public projection; it must match `catalog` and `search`. */
  contentHash: string;
  sourceSnapshot?: PlaybookSourceSnapshot | null;
  admin?: PlaybookAdministratorProjection | null;
}

export interface PlaybookSnapshotIdentity {
  sourceRevision: PlaybookSnapshotSourceRevision;
  contentHash: string;
}

export class PlaybookSnapshotConflictError extends Error {
  constructor(message = "Playbook snapshot adoption base changed") {
    super(message);
    this.name = "PlaybookSnapshotConflictError";
  }
}

type SnapshotRow = typeof playbookSnapshots.$inferSelect;
export type PlaybookSnapshotTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface VersionIdentity {
  sourceRevision: PlaybookSnapshotSourceRevision;
  tree: string | null;
  sourceContentHash: string;
  publicProjectionHash: string;
}

function sourceIdentity(snapshot: PlaybookSnapshotIdentity): PlaybookSnapshotIdentity {
  return {
    sourceRevision: { ...snapshot.sourceRevision },
    contentHash: snapshot.contentHash,
  };
}

export function samePlaybookSnapshotIdentity(
  left: PlaybookSnapshotIdentity | null | undefined,
  right: PlaybookSnapshotIdentity | null | undefined
) {
  if (!left || !right) return left === right;
  return (
    left.contentHash === right.contentHash &&
    left.sourceRevision.provider === right.sourceRevision.provider &&
    left.sourceRevision.repository === right.sourceRevision.repository &&
    left.sourceRevision.ref === right.sourceRevision.ref &&
    left.sourceRevision.commit === right.sourceRevision.commit
  );
}

function sameSourceRevision(
  left: PlaybookSnapshotSourceRevision,
  right: PlaybookSnapshotSourceRevision
) {
  return (
    left.provider === right.provider &&
    left.repository === right.repository &&
    left.ref === right.ref &&
    left.commit === right.commit
  );
}

function readSource(row: SnapshotRow): PlaybookSnapshotSourceRevision {
  if (row.provider === "github")
    return githubSourceRevisionSchema.parse({
      provider: row.provider,
      repository: row.repository,
      ref: row.ref,
      commit: row.commit,
    });
  if (row.provider !== "seed") throw new Error("Unknown Playbook snapshot provider");
  return {
    provider: "seed",
    repository: githubRepositorySchema.parse(row.repository),
    ref: githubRefSchema.parse(row.ref),
    commit: commitSchema.parse(row.commit),
  };
}

function readAdmin(row: SnapshotRow): PlaybookAdministratorProjection | null {
  if (!row.adminCatalog && !row.adminSearch) return null;
  if (!row.adminCatalog || !row.adminSearch)
    throw new Error("Playbook snapshot administrator projection is incomplete");
  return assertPlaybookAdministratorProjection({
    catalog: parseJson(row.adminCatalog),
    search: parseJson(row.adminSearch),
  }) as PlaybookAdministratorProjection;
}

function readSourceIdentity(
  row: SnapshotRow,
  sourceRevision: PlaybookSnapshotSourceRevision,
  contentHash: string,
  sourceSnapshot: PlaybookSourceSnapshot | null
): PlaybookStoredSourceIdentity {
  if (!row.sourceIdentity) {
    if (sourceSnapshot) return computePlaybookSourceSnapshotIdentity(sourceSnapshot);
    return { sourceRevision, tree: null, contentHash, files: [] };
  }
  const identity = decodePlaybookSourceSnapshotIdentity(row.sourceIdentity);
  if (!sameSourceRevision(identity.sourceRevision, sourceRevision))
    throw new Error("Playbook snapshot source identity does not match its provenance");
  if (sourceSnapshot) {
    const computed = computePlaybookSourceSnapshotIdentity(sourceSnapshot);
    if (!samePlaybookSourceIdentity(identity, computed))
      throw new Error("Playbook snapshot source identity does not match its source snapshot");
  }
  return identity;
}

function samePlaybookSourceIdentity(
  left: PlaybookStoredSourceIdentity,
  right: PlaybookStoredSourceIdentity
) {
  return (
    sameSourceRevision(left.sourceRevision, right.sourceRevision) &&
    left.tree === right.tree &&
    left.contentHash === right.contentHash
  );
}

function readRow(row: SnapshotRow | undefined): PlaybookStoredVersion | null {
  if (!row || (row.slot !== "current" && row.slot !== "previous")) return null;
  try {
    const normalized = {
      catalog: assertPublicCatalog(parseJson(row.catalog), { stripInternalMetadata: true }),
      search: searchSchema.parse(parseJson(row.search)),
    };
    const contentHash = digestSchema.parse(row.contentHash);
    if (computePlaybookContentHash(normalized) !== contentHash)
      throw new Error("Snapshot hash mismatch");
    const publicProjectionHash = row.publicProjectionHash
      ? digestSchema.parse(row.publicProjectionHash)
      : contentHash;
    if (publicProjectionHash !== contentHash) throw new Error("Public projection hash mismatch");
    const sourceRevision = readSource(row);
    const sourceSnapshot = row.sourceSnapshot
      ? decodePlaybookSourceSnapshot(row.sourceSnapshot)
      : null;
    if (sourceSnapshot && !sameSourceRevision(sourceSnapshot.sourceRevision, sourceRevision))
      throw new Error("Source snapshot revision does not match its provenance");
    return {
      ...normalized,
      sourceRevision,
      contentHash,
      slot: row.slot,
      checkedAt: row.checkedAt,
      adoptedAt: row.adoptedAt,
      taskId: row.taskId,
      publicProjectionHash,
      sourceIdentity: readSourceIdentity(row, sourceRevision, contentHash, sourceSnapshot),
      sourceSnapshot,
      admin: readAdmin(row),
    };
  } catch {
    return null;
  }
}

function readSlot(query: PlaybookSnapshotTransaction | typeof db, slot: PlaybookSnapshotSlot) {
  return readRow(
    query.select().from(playbookSnapshots).where(eq(playbookSnapshots.slot, slot)).get()
  );
}

/** True when a stored snapshot uses the compact single-copy format. */
function isCompactSourceSnapshot(text: string) {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && "version" in parsed;
  } catch {
    return false;
  }
}

function rowFor(
  snapshot: PlaybookSnapshotCandidate & {
    sourceRevision: PlaybookSnapshotSourceRevision;
    contentHash: string;
  },
  slot: PlaybookSnapshotSlot,
  options: { checkedAt: number; adoptedAt: number; taskId?: string | null }
): typeof playbookSnapshots.$inferInsert {
  const source = snapshot.sourceRevision;
  if (source.provider === "github") githubSourceRevisionSchema.parse(source);
  else {
    githubRepositorySchema.parse(source.repository);
    githubRefSchema.parse(source.ref);
    commitSchema.parse(source.commit);
  }
  digestSchema.parse(snapshot.contentHash);
  if (computePlaybookContentHash(snapshot) !== snapshot.contentHash)
    throw new Error("Playbook snapshot content hash mismatch");

  const encodedSourceSnapshot = snapshot.sourceSnapshot
    ? encodePlaybookSourceSnapshot(snapshot.sourceSnapshot)
    : null;
  const sourceSnapshot = encodedSourceSnapshot
    ? decodePlaybookSourceSnapshot(encodedSourceSnapshot)
    : null;
  if (
    sourceSnapshot &&
    (sourceSnapshot.sourceRevision.provider !== source.provider ||
      sourceSnapshot.sourceRevision.repository !== source.repository ||
      sourceSnapshot.sourceRevision.commit !== source.commit)
  )
    throw new Error("Playbook source snapshot revision does not match the adopted revision");
  const sourceIdentity: PlaybookStoredSourceIdentity = sourceSnapshot
    ? computePlaybookSourceSnapshotIdentity(sourceSnapshot)
    : {
        sourceRevision: { ...source },
        tree: null,
        contentHash: snapshot.contentHash,
        files: [],
      };
  if (sourceSnapshot && source.provider !== "github")
    throw new Error("Playbook source snapshots require a GitHub provider");

  const admin = snapshot.admin ? assertPlaybookAdministratorProjection(snapshot.admin) : null;
  return {
    slot,
    provider: source.provider,
    repository: source.repository,
    ref: source.ref,
    commit: source.commit,
    contentHash: snapshot.contentHash,
    catalog: encodeJson(snapshot.catalog),
    search: encodeJson(snapshot.search),
    sourceSnapshot: encodedSourceSnapshot,
    sourceIdentity: sourceSnapshot ? encodePlaybookSourceSnapshotIdentity(sourceIdentity) : null,
    publicProjectionHash: snapshot.contentHash,
    adminCatalog: admin ? encodeJson(admin.catalog) : null,
    adminSearch: admin ? encodeJson(admin.search) : null,
    checkedAt: options.checkedAt,
    adoptedAt: options.adoptedAt,
    taskId: options.taskId ?? null,
  };
}

function asIdentity(snapshot: PlaybookStoredSnapshot | null): PlaybookSnapshotIdentity | null {
  return snapshot ? sourceIdentity(snapshot) : null;
}

function versionIdentity(
  sourceRevision: PlaybookSnapshotSourceRevision,
  sourceIdentity: PlaybookStoredSourceIdentity,
  publicProjectionHash: string
): VersionIdentity {
  return {
    sourceRevision: { ...sourceRevision },
    tree: sourceIdentity.tree,
    sourceContentHash: sourceIdentity.contentHash,
    publicProjectionHash,
  };
}

function sameVersionIdentity(left: VersionIdentity, right: VersionIdentity) {
  return (
    left.sourceRevision.provider === right.sourceRevision.provider &&
    left.sourceRevision.repository === right.sourceRevision.repository &&
    left.sourceContentHash === right.sourceContentHash &&
    left.publicProjectionHash === right.publicProjectionHash
  );
}

function seedSnapshot(value: unknown): PlaybookStoredSnapshot {
  const edition = validatePlaybookEdition(value, undefined, { stripInternalMetadata: true });
  const normalized = { catalog: edition.catalog, search: edition.search };
  const sourceRevision: PlaybookSnapshotSourceRevision = {
    provider: "seed",
    repository: edition.edition.source.repository,
    ref: edition.edition.source.tag,
    commit: edition.edition.source.commit,
  };
  return {
    ...normalized,
    sourceRevision,
    contentHash: computePlaybookContentHash(normalized),
    slot: "current",
    checkedAt: 0,
    adoptedAt: 0,
    taskId: null,
  };
}

export class PlaybookSnapshotStore {
  /** Decoded versions by slot, invalidated by the row's provenance columns. */
  private readonly versions = new Map<
    PlaybookSnapshotSlot,
    { key: string; version: PlaybookStoredVersion | null }
  >();

  getCurrent(): PlaybookStoredVersion | null {
    return this.slotVersion("current");
  }

  /** Imports the adopted snapshot into the content library once, after migration. */
  ensureContentLibrary() {
    if (countPlaybookContentObjects() > 0) {
      compactPlaybookContentPayloads();
      return;
    }
    const current = this.getCurrent();
    if (!current?.sourceSnapshot) return;
    db.transaction((tx) => {
      const previous = rowFor(current, "previous", {
        checkedAt: current.checkedAt,
        adoptedAt: current.adoptedAt,
        taskId: current.taskId,
      });
      tx.insert(playbookSnapshots)
        .values(previous)
        .onConflictDoUpdate({ target: playbookSnapshots.slot, set: previous })
        .run();
      writePlaybookContentImport(tx, current.sourceSnapshot as PlaybookSourceSnapshot, {
        actor: "migration",
        source: "system",
        recordBaseline: true,
      });
    });
    this.versions.clear();
  }

  /**
   * Advances the current row's repository provenance after a successful mirror.
   * Content and projections stay unchanged; only the commit/tree identity moves.
   */
  updateCurrentProvenance(
    expectedCommit: string,
    expectedContentHash: string,
    expectedSourceContentHash: string,
    expectedTree: string,
    commit: string,
    tree: string
  ): boolean {
    const current = this.getCurrent();
    if (
      !current?.sourceSnapshot ||
      current.sourceRevision.provider !== "github" ||
      current.sourceRevision.commit !== expectedCommit ||
      current.contentHash !== expectedContentHash ||
      current.sourceIdentity.contentHash !== expectedSourceContentHash ||
      current.sourceIdentity.tree !== expectedTree
    )
      return false;
    const sourceSnapshot: PlaybookSourceSnapshot = {
      ...current.sourceSnapshot,
      sourceRevision: { ...current.sourceRevision, commit },
      tree,
    };
    const encoded = encodePlaybookSourceSnapshot(sourceSnapshot);
    const decoded = decodePlaybookSourceSnapshot(encoded);
    const sourceIdentity = encodePlaybookSourceSnapshotIdentity(
      computePlaybookSourceSnapshotIdentity(decoded)
    );
    const updated = db
      .update(playbookSnapshots)
      .set({ commit, sourceSnapshot: encoded, sourceIdentity })
      .where(
        and(eq(playbookSnapshots.slot, "current"), eq(playbookSnapshots.commit, expectedCommit))
      )
      .run();
    if (updated.changes > 0) this.versions.clear();
    return updated.changes > 0;
  }

  getPrevious(): PlaybookStoredVersion | null {
    return this.slotVersion("previous");
  }

  get current() {
    return this.getCurrent();
  }

  get previous() {
    return this.getPrevious();
  }

  async load(seedPath = process.env.PLAYBOOK_SEED_PATH || "site/generated/playbook-edition.json") {
    await this.seedIfEmpty(seedPath);
    this.ensureContentLibrary();
    return this.getCurrent();
  }

  /**
   * Rewrites `source_snapshot` rows stored in the legacy duplicated format.
   * Both slots share one compact encoder, so this only runs until each row is re-encoded.
   */
  compact(): number {
    let compacted = 0;
    for (const slot of ["current", "previous"] as const) {
      const row = db.select().from(playbookSnapshots).where(eq(playbookSnapshots.slot, slot)).get();
      if (!row?.sourceSnapshot || isCompactSourceSnapshot(row.sourceSnapshot)) continue;
      const version = readRow(row);
      if (!version?.sourceSnapshot) continue;
      const encoded = encodePlaybookSourceSnapshot(version.sourceSnapshot);
      try {
        decodePlaybookSourceSnapshot(encoded);
      } catch {
        continue;
      }
      db.update(playbookSnapshots)
        .set({ sourceSnapshot: encoded })
        .where(
          and(
            eq(playbookSnapshots.slot, slot),
            eq(playbookSnapshots.sourceSnapshot, row.sourceSnapshot)
          )
        )
        .run();
      compacted += 1;
    }
    if (compacted > 0) this.versions.clear();
    return compacted;
  }

  /** One small row read decides whether the decoded version can be reused. */
  private slotVersion(slot: PlaybookSnapshotSlot): PlaybookStoredVersion | null {
    const meta = db
      .select({
        commit: playbookSnapshots.commit,
        contentHash: playbookSnapshots.contentHash,
        publicProjectionHash: playbookSnapshots.publicProjectionHash,
        sourceIdentity: playbookSnapshots.sourceIdentity,
        checkedAt: playbookSnapshots.checkedAt,
        adoptedAt: playbookSnapshots.adoptedAt,
      })
      .from(playbookSnapshots)
      .where(eq(playbookSnapshots.slot, slot))
      .get();
    const key = meta
      ? `${meta.commit}\u0000${meta.contentHash}\u0000${meta.publicProjectionHash ?? ""}\u0000${meta.sourceIdentity ?? ""}\u0000${meta.checkedAt}\u0000${meta.adoptedAt}`
      : "";
    const cached = this.versions.get(slot);
    if (cached && cached.key === key) return cached.version;
    const version = meta ? readSlot(db, slot) : null;
    this.versions.set(slot, { key, version });
    return version;
  }

  async seedIfEmpty(
    seedPath = process.env.PLAYBOOK_SEED_PATH || "site/generated/playbook-edition.json"
  ) {
    let seed: PlaybookStoredSnapshot;
    try {
      seed = seedSnapshot(parseJson(await readFile(resolve(seedPath), "utf8")));
    } catch {
      return this.getCurrent();
    }
    const now = Date.now();
    const seeded = db.transaction((tx) => {
      const current = readSlot(tx, "current");
      if (current) return current;
      const row = rowFor(seed, "current", { checkedAt: now, adoptedAt: now });
      tx.insert(playbookSnapshots)
        .values(row)
        .onConflictDoUpdate({
          target: playbookSnapshots.slot,
          set: row,
        })
        .run();
      return readSlot(tx, "current");
    });
    this.versions.clear();
    return seeded;
  }

  compare(
    candidate: PlaybookGitHubSnapshot,
    adopted = this.getCurrent()
  ): PlaybookSnapshotComparison {
    if (adopted?.sourceRevision.provider !== "github")
      return {
        status: "stale",
        sourceChanged: true,
        contentChanged: true,
        updateProvenance: true,
        rebuildContent: true,
        rebuildKeywordProjection: true,
      };
    return comparePlaybookSnapshots(candidate, adopted as PlaybookGitHubSnapshot);
  }

  adopt(
    candidate: PlaybookSnapshotCandidate,
    options: {
      taskId?: string | null;
      checkedAt?: number;
      adoptedAt?: number;
      expectedCurrent?: PlaybookSnapshotIdentity | null;
      beforeCommit?: (tx: PlaybookSnapshotTransaction) => void;
    } = {}
  ) {
    const adoption = db.transaction((tx) => {
      const result = this.writeAdoption(tx, candidate, options);
      if (candidate.sourceSnapshot) {
        writePlaybookContentImport(tx, candidate.sourceSnapshot, {
          actor: "system",
          source: "adopt",
          recordBaseline: true,
        });
      }
      return result;
    });
    this.versions.clear();
    return adoption;
  }

  /** Adoption body for callers that already own a database transaction. */
  writeAdoption(
    tx: PlaybookSnapshotTransaction,
    candidate: PlaybookSnapshotCandidate,
    options: {
      taskId?: string | null;
      checkedAt?: number;
      adoptedAt?: number;
      expectedCurrent?: PlaybookSnapshotIdentity | null;
      beforeCommit?: (tx: PlaybookSnapshotTransaction) => void;
    } = {}
  ) {
    githubSourceRevisionSchema.parse(candidate.sourceRevision);
    digestSchema.parse(candidate.contentHash);
    const checkedAt = options.checkedAt ?? Date.now();
    const adoptedAt = options.adoptedAt ?? checkedAt;
    const next = rowFor(candidate, "current", {
      checkedAt,
      adoptedAt,
      taskId: options.taskId,
    });
    const current = readSlot(tx, "current");
    if (
      options.expectedCurrent !== undefined &&
      !samePlaybookSnapshotIdentity(asIdentity(current), options.expectedCurrent)
    )
      throw new PlaybookSnapshotConflictError();
    if (current) {
      const currentIdentity = versionIdentity(
        current.sourceRevision,
        current.sourceIdentity,
        current.publicProjectionHash
      );
      const candidateIdentity = versionIdentity(
        candidate.sourceRevision,
        next.sourceIdentity
          ? decodePlaybookSourceSnapshotIdentity(next.sourceIdentity as string)
          : {
              sourceRevision: candidate.sourceRevision,
              tree: null,
              contentHash: candidate.contentHash,
              files: [],
            },
        candidate.contentHash
      );
      if (sameVersionIdentity(candidateIdentity, currentIdentity)) {
        options.beforeCommit?.(tx);
        tx.update(playbookSnapshots)
          .set({
            provider: candidate.sourceRevision.provider,
            repository: candidate.sourceRevision.repository,
            ref: candidate.sourceRevision.ref,
            commit: candidate.sourceRevision.commit,
            sourceSnapshot: next.sourceSnapshot ?? null,
            sourceIdentity: next.sourceIdentity ?? null,
            adminCatalog: next.adminCatalog ?? null,
            adminSearch: next.adminSearch ?? null,
            checkedAt,
            taskId: options.taskId === undefined ? current.taskId : options.taskId,
          })
          .where(eq(playbookSnapshots.slot, "current"))
          .run();
        const updated = readSlot(tx, "current");
        if (!updated) throw new Error("Updated Playbook snapshot could not be read back");
        return { status: "unchanged" as const, current: updated };
      }
    }
    options.beforeCommit?.(tx);
    if (current)
      tx.insert(playbookSnapshots)
        .values(
          rowFor(current, "previous", {
            checkedAt: current.checkedAt,
            adoptedAt: current.adoptedAt,
            taskId: current.taskId,
          })
        )
        .onConflictDoUpdate({
          target: playbookSnapshots.slot,
          set: rowFor(current, "previous", {
            checkedAt: current.checkedAt,
            adoptedAt: current.adoptedAt,
            taskId: current.taskId,
          }),
        })
        .run();
    tx.insert(playbookSnapshots)
      .values(next)
      .onConflictDoUpdate({ target: playbookSnapshots.slot, set: next })
      .run();
    const adopted = readSlot(tx, "current");
    if (!adopted) throw new Error("Adopted Playbook snapshot could not be read back");
    return { status: "adopted" as const, current: adopted };
  }
}

const stores = new Map<string, PlaybookSnapshotStore>();
export function getPlaybookSnapshotStore() {
  const key = resolve(process.env.DB_PATH || "./sqlite.db");
  let store = stores.get(key);
  if (!store) {
    store = new PlaybookSnapshotStore();
    store.ensureContentLibrary();
    stores.set(key, store);
  }
  return store;
}
