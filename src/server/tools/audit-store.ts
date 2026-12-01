import { randomUUID } from "node:crypto";
import { lt } from "drizzle-orm";
import { db, initializeDB } from "@/lib/db";
import { toolAudit } from "@/lib/schema";
import type { ToolErrorCode, ToolPrincipal, ToolSurface } from "./types";

/** Audit details keep ninety days, matching the AI usage record retention. */
export const TOOL_AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** Retention sweeps run at most once per hour on audit writes. */
export const TOOL_AUDIT_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

let lastSweepAt = 0;

/** Delete audit rows older than the retention window. */
export async function pruneToolAudit(now = Date.now()): Promise<void> {
  if (!db) await initializeDB();
  await db.delete(toolAudit).where(lt(toolAudit.createdAt, now - TOOL_AUDIT_RETENTION_MS));
}

/** Test hook: force the next audit write to run the lazy retention sweep. */
export function resetAuditRetentionSweepForTests(): void {
  lastSweepAt = 0;
}

async function sweepExpiredAuditRows(now: number): Promise<void> {
  if (now - lastSweepAt < TOOL_AUDIT_SWEEP_INTERVAL_MS) return;
  lastSweepAt = now;
  try {
    await pruneToolAudit(now);
  } catch (error) {
    // Retention must never fail the write that triggered it.
    console.warn("[tools] audit retention sweep failed:", error);
  }
}

export interface ToolAuditEntry {
  principal: ToolPrincipal;
  surface: ToolSurface;
  tool: string;
  inputDigest: string;
  status: "ok" | "approval_required" | "error";
  errorCode?: ToolErrorCode;
  requestId: string;
  approvalId?: string;
  durationMs: number;
  createdAt?: number;
}

/**
 * Append one audit row. Never pass raw input here: only the digest, the tool
 * name, and non-sensitive identifiers may be stored.
 */
export async function appendToolAudit(entry: ToolAuditEntry): Promise<void> {
  if (!db) await initializeDB();
  const createdAt = entry.createdAt ?? Date.now();
  await db.insert(toolAudit).values({
    id: randomUUID(),
    createdAt,
    principalKind: entry.principal.kind,
    principalId: entry.principal.userId ?? entry.principal.email ?? "",
    surface: entry.surface,
    tool: entry.tool,
    inputDigest: entry.inputDigest,
    status: entry.status,
    errorCode: entry.errorCode ?? null,
    requestId: entry.requestId,
    approvalId: entry.approvalId ?? null,
    durationMs: entry.durationMs,
  });
  await sweepExpiredAuditRows(createdAt);
}
