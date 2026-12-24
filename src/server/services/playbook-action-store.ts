import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  playbookActionAudits,
  playbookDrafts,
  playbookPublishBatches,
  playbookPublishBatchItems,
} from "@/lib/schema";

export type PlaybookDraftOperation = "create" | "update" | "delete" | "move";
export type PlaybookDraftStatus =
  | "draft"
  | "pushed"
  | "adopted"
  | "conflict"
  | "upstream-failed"
  | "superseded"
  | "deleted";
export type PlaybookBatchStatus = "publishing" | "published" | "invalid" | "conflict" | "failed";
export type PlaybookBatchItemStatus = "pushed" | "unchanged" | "invalid" | "conflict" | "failed";

/** Draft file bytes encoded as base64 so binary resources survive SQLite. */
export interface PlaybookStoredFile {
  path: string;
  data: string;
}

export interface PlaybookDraftRecord {
  key: string;
  kind: string;
  slug: string;
  operation: PlaybookDraftOperation;
  targetSlug: string | null;
  baseHash: string | null;
  baseCommit: string | null;
  status: PlaybookDraftStatus;
  files: PlaybookStoredFile[];
  /** Edit baseline captured when the draft was opened, ancestor of a three-way merge. */
  baseFiles: PlaybookStoredFile[];
  pushedHash: string | null;
  actor: string;
  source: string;
  commit: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PlaybookBatchRecord {
  id: string;
  actor: string;
  source: string;
  status: PlaybookBatchStatus;
  commit: string | null;
  revision: number | null;
  mirrorStatus: "pending" | "mirrored" | "failed" | null;
  mirrorCommit: string | null;
  mirrorError: string | null;
  errorCode: string | null;
  error: string | null;
  createdAt: number;
  completedAt: number | null;
  durationMs: number | null;
}

export interface PlaybookBatchItemRecord {
  batchId: string;
  key: string;
  kind: string;
  slug: string;
  action: PlaybookDraftOperation;
  status: PlaybookBatchItemStatus;
  baseHash: string | null;
  baseCommit: string | null;
  commit: string | null;
  hash: string | null;
  errorCode: string | null;
  error: string | null;
  path: string | null;
  startedAt: number;
  finishedAt: number;
}

export interface PlaybookAuditRecord {
  id: string;
  batchId: string | null;
  actor: string;
  source: string;
  action: string;
  kind: string | null;
  slug: string | null;
  result: string;
  baseHash: string | null;
  commit: string | null;
  errorCode: string | null;
  error: string | null;
  reason: string | null;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
}

export interface PlaybookBatchDetail {
  batch: PlaybookBatchRecord;
  items: PlaybookBatchItemRecord[];
}

function decodeDraftFiles(value: string): PlaybookStoredFile[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed)) throw new Error("Playbook draft files are malformed");
  return parsed.map((entry) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as PlaybookStoredFile).path !== "string" ||
      typeof (entry as PlaybookStoredFile).data !== "string"
    )
      throw new Error("Playbook draft file entries are malformed");
    return { path: (entry as PlaybookStoredFile).path, data: (entry as PlaybookStoredFile).data };
  });
}

type DraftRow = typeof playbookDrafts.$inferSelect;
type BatchRow = typeof playbookPublishBatches.$inferSelect;
type BatchItemRow = typeof playbookPublishBatchItems.$inferSelect;
type AuditRow = typeof playbookActionAudits.$inferSelect;

function draftFromRow(row: DraftRow): PlaybookDraftRecord {
  return {
    key: row.key,
    kind: row.kind,
    slug: row.slug,
    operation: row.operation as PlaybookDraftOperation,
    targetSlug: row.targetSlug,
    baseHash: row.baseHash,
    baseCommit: row.baseCommit,
    status: row.status as PlaybookDraftStatus,
    files: decodeDraftFiles(row.files),
    baseFiles: row.baseFiles ? decodeDraftFiles(row.baseFiles) : [],
    pushedHash: row.pushedHash,
    actor: row.actor,
    source: row.source,
    commit: row.commit,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function batchFromRow(row: BatchRow): PlaybookBatchRecord {
  return {
    id: row.id,
    actor: row.actor,
    source: row.source,
    status: row.status as PlaybookBatchStatus,
    commit: row.commit,
    revision: row.revision ?? null,
    mirrorStatus: row.mirrorStatus as "pending" | "mirrored" | "failed" | null,
    mirrorCommit: row.mirrorCommit ?? null,
    mirrorError: row.mirrorError ?? null,
    errorCode: row.errorCode,
    error: row.error,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
    durationMs: row.durationMs,
  };
}

function batchItemFromRow(row: BatchItemRow): PlaybookBatchItemRecord {
  return {
    ...row,
    action: row.action as PlaybookDraftOperation,
    status: row.status as PlaybookBatchItemStatus,
  };
}

function auditFromRow(row: AuditRow): PlaybookAuditRecord {
  return { ...row };
}

export class PlaybookActionStore {
  getDraft(key: string): PlaybookDraftRecord | null {
    const row = db.select().from(playbookDrafts).where(eq(playbookDrafts.key, key)).get();
    return row ? draftFromRow(row) : null;
  }

  findDraft(kind: string, slug: string): PlaybookDraftRecord | null {
    const row = db
      .select()
      .from(playbookDrafts)
      .where(
        and(
          eq(playbookDrafts.kind, kind),
          or(eq(playbookDrafts.slug, slug), eq(playbookDrafts.targetSlug, slug))
        )
      )
      .get();
    return row ? draftFromRow(row) : null;
  }

  listDrafts(): PlaybookDraftRecord[] {
    return db
      .select()
      .from(playbookDrafts)
      .orderBy(desc(playbookDrafts.updatedAt))
      .all()
      .map(draftFromRow);
  }

  saveDraft(draft: PlaybookDraftRecord): void {
    const values: typeof playbookDrafts.$inferInsert = {
      key: draft.key,
      kind: draft.kind,
      slug: draft.slug,
      operation: draft.operation,
      targetSlug: draft.targetSlug,
      baseHash: draft.baseHash,
      baseCommit: draft.baseCommit,
      status: draft.status,
      files: JSON.stringify(draft.files),
      baseFiles: JSON.stringify(draft.baseFiles),
      pushedHash: draft.pushedHash,
      actor: draft.actor,
      source: draft.source,
      commit: draft.commit,
      error: draft.error,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
    };
    db.insert(playbookDrafts)
      .values(values)
      .onConflictDoUpdate({
        target: playbookDrafts.key,
        set: {
          kind: values.kind,
          slug: values.slug,
          operation: values.operation,
          targetSlug: values.targetSlug,
          baseHash: values.baseHash,
          baseCommit: values.baseCommit,
          status: values.status,
          files: values.files,
          baseFiles: values.baseFiles,
          pushedHash: values.pushedHash,
          actor: values.actor,
          source: values.source,
          commit: values.commit,
          error: values.error,
          updatedAt: values.updatedAt,
        },
      })
      .run();
  }

  deleteDraft(key: string): void {
    db.delete(playbookDrafts).where(eq(playbookDrafts.key, key)).run();
  }

  createBatch(batch: PlaybookBatchRecord): void {
    db.insert(playbookPublishBatches)
      .values({
        id: batch.id,
        actor: batch.actor,
        source: batch.source,
        status: batch.status,
        commit: batch.commit,
        errorCode: batch.errorCode,
        error: batch.error,
        createdAt: batch.createdAt,
        completedAt: batch.completedAt,
        durationMs: batch.durationMs,
      })
      .run();
  }

  finishBatch(
    id: string,
    patch: {
      status: PlaybookBatchStatus;
      commit: string | null;
      revision?: number | null;
      errorCode?: string | null;
      error?: string | null;
      completedAt: number;
      durationMs: number;
    }
  ): void {
    db.update(playbookPublishBatches)
      .set({
        status: patch.status,
        commit: patch.commit,
        revision: patch.revision ?? null,
        errorCode: patch.errorCode ?? null,
        error: patch.error ?? null,
        completedAt: patch.completedAt,
        durationMs: patch.durationMs,
      })
      .where(eq(playbookPublishBatches.id, id))
      .run();
  }

  deleteBatch(id: string): void {
    db.delete(playbookPublishBatches).where(eq(playbookPublishBatches.id, id)).run();
  }

  updateBatchMirror(
    id: string,
    patch: {
      status: "pending" | "mirrored" | "failed";
      commit?: string | null;
      error?: string | null;
    }
  ): void {
    db.update(playbookPublishBatches)
      .set({
        mirrorStatus: patch.status,
        mirrorCommit: patch.commit ?? null,
        mirrorError: patch.error ?? null,
      })
      .where(eq(playbookPublishBatches.id, id))
      .run();
  }

  saveMirrorPlan(id: string, plan: string): void {
    db.update(playbookPublishBatches)
      .set({ mirrorPlan: plan })
      .where(eq(playbookPublishBatches.id, id))
      .run();
  }

  getMirrorPlan(id: string): string | null {
    return (
      db
        .select({ plan: playbookPublishBatches.mirrorPlan })
        .from(playbookPublishBatches)
        .where(eq(playbookPublishBatches.id, id))
        .get()?.plan ?? null
    );
  }

  clearMirrorPlan(id: string): void {
    db.update(playbookPublishBatches)
      .set({ mirrorPlan: null })
      .where(eq(playbookPublishBatches.id, id))
      .run();
  }

  listMirrorRetryCandidates(limit = 3): Array<{ id: string; plan: string }> {
    return db
      .select({ id: playbookPublishBatches.id, plan: playbookPublishBatches.mirrorPlan })
      .from(playbookPublishBatches)
      .where(
        and(
          inArray(playbookPublishBatches.mirrorStatus, ["pending", "failed"]),
          sql`${playbookPublishBatches.mirrorPlan} is not null`
        )
      )
      .orderBy(playbookPublishBatches.createdAt)
      .limit(limit)
      .all()
      .filter((row): row is { id: string; plan: string } => row.plan !== null);
  }

  listMirrorPlans(): Array<{ id: string; plan: string }> {
    return db
      .select({ id: playbookPublishBatches.id, plan: playbookPublishBatches.mirrorPlan })
      .from(playbookPublishBatches)
      .where(
        and(
          inArray(playbookPublishBatches.mirrorStatus, ["pending", "failed"]),
          sql`${playbookPublishBatches.mirrorPlan} is not null`
        )
      )
      .orderBy(playbookPublishBatches.createdAt)
      .all()
      .filter((row): row is { id: string; plan: string } => row.plan !== null);
  }

  countMirrorRetryCandidates(): number {
    const row = db
      .select({ count: sql<number>`count(*)` })
      .from(playbookPublishBatches)
      .where(
        and(
          inArray(playbookPublishBatches.mirrorStatus, ["pending", "failed"]),
          sql`${playbookPublishBatches.mirrorPlan} is not null`
        )
      )
      .get();
    return row?.count ?? 0;
  }

  saveItems(items: PlaybookBatchItemRecord[]): void {
    if (items.length === 0) return;
    for (const item of items) {
      db.insert(playbookPublishBatchItems)
        .values(item)
        .onConflictDoUpdate({
          target: [playbookPublishBatchItems.batchId, playbookPublishBatchItems.key],
          set: {
            kind: item.kind,
            slug: item.slug,
            action: item.action,
            status: item.status,
            baseHash: item.baseHash,
            baseCommit: item.baseCommit,
            commit: item.commit,
            hash: item.hash,
            errorCode: item.errorCode,
            error: item.error,
            path: item.path,
            startedAt: item.startedAt,
            finishedAt: item.finishedAt,
          },
        })
        .run();
    }
  }

  getBatch(id: string): PlaybookBatchDetail | null {
    const row = db
      .select()
      .from(playbookPublishBatches)
      .where(eq(playbookPublishBatches.id, id))
      .get();
    if (!row) return null;
    return { batch: batchFromRow(row), items: this.listBatchItems([id]) };
  }

  listBatches(limit = 20): PlaybookBatchDetail[] {
    const rows = db
      .select()
      .from(playbookPublishBatches)
      .orderBy(desc(playbookPublishBatches.createdAt))
      .limit(limit)
      .all();
    const items = this.listBatchItems(rows.map((row) => row.id));
    const byBatch = new Map<string, PlaybookBatchItemRecord[]>();
    for (const item of items) {
      const list = byBatch.get(item.batchId) ?? [];
      list.push(item);
      byBatch.set(item.batchId, list);
    }
    return rows.map((row) => ({
      batch: batchFromRow(row),
      items: byBatch.get(row.id) ?? [],
    }));
  }

  private listBatchItems(batchIds: string[]): PlaybookBatchItemRecord[] {
    if (batchIds.length === 0) return [];
    return db
      .select()
      .from(playbookPublishBatchItems)
      .where(inArray(playbookPublishBatchItems.batchId, batchIds))
      .orderBy(playbookPublishBatchItems.key)
      .all()
      .map(batchItemFromRow);
  }

  recordAudit(audit: PlaybookAuditRecord): void {
    db.insert(playbookActionAudits).values(audit).run();
  }

  listAudits(
    filter: { batchId?: string; kind?: string; slug?: string; limit?: number } = {}
  ): PlaybookAuditRecord[] {
    const conditions = [];
    if (filter.batchId) conditions.push(eq(playbookActionAudits.batchId, filter.batchId));
    if (filter.kind) conditions.push(eq(playbookActionAudits.kind, filter.kind));
    if (filter.slug) conditions.push(eq(playbookActionAudits.slug, filter.slug));
    return db
      .select()
      .from(playbookActionAudits)
      .where(conditions.length === 0 ? undefined : and(...conditions))
      .orderBy(desc(playbookActionAudits.startedAt))
      .limit(filter.limit ?? 50)
      .all()
      .map(auditFromRow);
  }
}
