import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { contentTasks } from "@/lib/schema";

export type PlaybookDriftState = "none" | "stale" | "unknown";

/** Upstream drift as observed by the last persisted Playbook sync check. */
export interface PlaybookDrift {
  state: PlaybookDriftState;
  /** Upstream commit observed by that check; null when the check never resolved a revision. */
  candidateCommit: string | null;
  checkedAt: number | null;
  message: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function decode(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    return asRecord(JSON.parse(value) as unknown);
  } catch {
    return null;
  }
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/**
 * Read upstream drift without contacting GitHub.
 *
 * `content_tasks` is the only persisted record of what upstream looked like at
 * the last explicit check; a check that adopts leaves candidate === adopted.
 */
export function readPlaybookDrift(adoptedCommit: string | null): PlaybookDrift {
  const task = db
    .select()
    .from(contentTasks)
    .where(and(eq(contentTasks.kind, "sync"), eq(contentTasks.source, "playbook")))
    .orderBy(desc(contentTasks.startedAt))
    .get();
  if (!task) return { state: "unknown", candidateCommit: null, checkedAt: null, message: null };

  const result = decode(task.result);
  const target = decode(task.target);
  const candidate = asRecord(target?.candidate);
  const revision = asRecord(candidate?.sourceRevision);
  const candidateCommit = nonEmpty(revision?.commit) ?? nonEmpty(result?.commit);
  const message =
    nonEmpty(result?.error) ??
    nonEmpty(task.error) ??
    (result?.sourceStatus === "unconfigured"
      ? "STYLE_PLAYBOOK_GITHUB_TOKEN is not configured"
      : null);
  const checkedAt = task.finishedAt ?? task.startedAt;

  if (!adoptedCommit || !candidateCommit)
    return { state: "unknown", candidateCommit, checkedAt, message };
  if (candidateCommit === adoptedCommit)
    return { state: "none", candidateCommit, checkedAt, message };
  return { state: "stale", candidateCommit, checkedAt, message };
}
