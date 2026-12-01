import { randomUUID } from "node:crypto";
import { db, initializeDB } from "@/lib/db";
import { toolAudit } from "@/lib/schema";
import type { ToolErrorCode, ToolPrincipal, ToolSurface } from "./types";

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
  await db.insert(toolAudit).values({
    id: randomUUID(),
    createdAt: entry.createdAt ?? Date.now(),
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
}
