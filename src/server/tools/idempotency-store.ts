import { randomUUID } from "node:crypto";
import { and, eq, isNull, lt } from "drizzle-orm";
import { db, initializeDB } from "@/lib/db";
import { toolIdempotency } from "@/lib/schema";
import type { ToolPrincipal, ToolResult } from "./types";

/** Duplicate `clientRequestId` submissions replay within five minutes. */
export const TOOL_IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;

export type ToolIdempotencyKey = {
  principal: ToolPrincipal;
  tool: string;
  clientRequestId: string;
};

export type ClaimToolIdempotencyResult =
  | { status: "claimed"; id: string }
  | { status: "replay"; result: ToolResult<unknown> }
  | { status: "in_flight" };

function parseRecordedResult(raw: string | null): ToolResult<unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ToolResult<unknown>;
    if (parsed && typeof parsed === "object" && typeof parsed.status === "string") return parsed;
  } catch {
    // Fall through: a corrupt row must not be replayed.
  }
  return null;
}

function keyParts(key: ToolIdempotencyKey) {
  return {
    principalKind: key.principal.kind,
    principalId: key.principal.userId ?? key.principal.email ?? "",
    tool: key.tool,
    clientRequestId: key.clientRequestId,
  };
}

/**
 * Reserve the right to execute a mutation once. The unique key makes a
 * concurrent duplicate report `in_flight` instead of executing twice.
 */
export async function claimToolIdempotency(
  input: ToolIdempotencyKey & { now?: number; ttlMs?: number }
): Promise<ClaimToolIdempotencyResult> {
  if (!db) await initializeDB();
  const now = input.now ?? Date.now();
  const parts = keyParts(input);

  await db.delete(toolIdempotency).where(lt(toolIdempotency.expiresAt, now));

  const id = randomUUID();
  try {
    await db.insert(toolIdempotency).values({
      id,
      ...parts,
      result: null,
      createdAt: now,
      expiresAt: now + (input.ttlMs ?? TOOL_IDEMPOTENCY_TTL_MS),
    });
    return { status: "claimed", id };
  } catch (error) {
    if (!(error instanceof Error) || !/UNIQUE constraint failed/.test(error.message)) throw error;
    const existing = await db
      .select()
      .from(toolIdempotency)
      .where(
        and(
          eq(toolIdempotency.principalKind, parts.principalKind),
          eq(toolIdempotency.principalId, parts.principalId),
          eq(toolIdempotency.tool, parts.tool),
          eq(toolIdempotency.clientRequestId, parts.clientRequestId)
        )
      )
      .get();
    if (!existing) return { status: "in_flight" };
    const recorded = parseRecordedResult(existing.result);
    return recorded ? { status: "replay", result: recorded } : { status: "in_flight" };
  }
}

export async function completeToolIdempotency(
  id: string,
  result: ToolResult<unknown>
): Promise<void> {
  if (!db) await initializeDB();
  await db
    .update(toolIdempotency)
    .set({ result: JSON.stringify(result) })
    .where(eq(toolIdempotency.id, id));
}

/** Drop an unfinished reservation after a recoverable failure so the caller may retry. */
export async function releaseToolIdempotency(id: string): Promise<void> {
  if (!db) await initializeDB();
  await db
    .delete(toolIdempotency)
    .where(and(eq(toolIdempotency.id, id), isNull(toolIdempotency.result)));
}
