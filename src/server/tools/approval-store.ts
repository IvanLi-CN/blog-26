import { randomUUID } from "node:crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { db, initializeDB } from "@/lib/db";
import { type ToolApprovalRow, toolApprovals } from "@/lib/schema";
import { principalKey } from "./capabilities";
import type { ToolApprovalChallenge, ToolPrincipal, ToolResult, ToolSurface } from "./types";

/** Interactive approvals expire five minutes after creation. */
export const TOOL_APPROVAL_TTL_MS = 5 * 60 * 1000;

/** Retention sweeps run at most once per hour on approval writes. */
export const TOOL_APPROVAL_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/** Consumed approvals stay readable for this long so command/MCP retries can replay. */
export const TOOL_APPROVAL_REPLAY_RETENTION_MS = 24 * 60 * 60 * 1000;

let lastSweepAt = 0;

/** Drop expired approvals while retaining consumed rows long enough to replay. */
export async function pruneToolApprovals(now = Date.now()): Promise<void> {
  await ensureDatabase();
  await db
    .delete(toolApprovals)
    .where(
      and(
        lt(toolApprovals.expiresAt, now),
        or(
          isNull(toolApprovals.consumedAt),
          lt(toolApprovals.consumedAt, now - TOOL_APPROVAL_REPLAY_RETENTION_MS)
        )
      )
    );
}

/** Test hook: force the next approval write to run the lazy retention sweep. */
export function resetApprovalRetentionSweepForTests(): void {
  lastSweepAt = 0;
}

async function sweepExpiredApprovals(now: number): Promise<void> {
  if (now - lastSweepAt < TOOL_APPROVAL_SWEEP_INTERVAL_MS) return;
  lastSweepAt = now;
  try {
    await pruneToolApprovals(now);
  } catch (error) {
    // Retention must never fail the write that triggered it.
    console.warn("[tools] approval retention sweep failed:", error);
  }
}

export interface CreateToolApprovalInput {
  principal: ToolPrincipal;
  surface: ToolSurface;
  tool: string;
  inputHash: string;
  /** Raw validated request input, kept server-side for the single confirmed execution. */
  input?: unknown;
  summary: string;
  preview: unknown;
  now?: number;
  ttlMs?: number;
}

export type ClaimToolApprovalInput = {
  id: string;
  principal: ToolPrincipal;
  surface: ToolSurface;
  tool: string;
  inputHash: string;
  now?: number;
};

export type ClaimToolApprovalResult =
  | { status: "claimed"; approval: ToolApprovalRow }
  | { status: "replay"; result: ToolResult<unknown> }
  | { status: "expired" }
  | { status: "used" };

function serializeJson(value: unknown): string {
  return value === undefined ? "null" : JSON.stringify(value);
}

function parseRecordedResult(raw: string | null): ToolResult<unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ToolResult<unknown>;
    if (parsed && typeof parsed === "object" && typeof parsed.status === "string") return parsed;
  } catch {
    // A corrupt recorded result must not be replayed as success.
  }
  return null;
}

async function ensureDatabase(): Promise<void> {
  if (!db) await initializeDB();
}

export async function createToolApproval(
  input: CreateToolApprovalInput
): Promise<ToolApprovalChallenge> {
  await ensureDatabase();
  const now = input.now ?? Date.now();
  const expiresAt = now + (input.ttlMs ?? TOOL_APPROVAL_TTL_MS);
  const id = randomUUID();
  const preview = serializeJson(input.preview);

  await db.insert(toolApprovals).values({
    id,
    principalKind: input.principal.kind,
    principalId: principalKey(input.principal).slice(input.principal.kind.length + 1),
    surface: input.surface,
    tool: input.tool,
    inputHash: input.inputHash,
    input: serializeJson(input.input),
    summary: input.summary,
    preview,
    createdAt: now,
    expiresAt,
    consumedAt: null,
    result: null,
  });

  await sweepExpiredApprovals(now);

  return {
    id,
    expiresAt: new Date(expiresAt).toISOString(),
    summary: input.summary,
    preview: input.preview,
  };
}

/**
 * Claim an approval for single execution. Every failure that does not reveal a
 * challenge's contents (unknown id, binding mismatch, expiry) maps to `expired`.
 */
export async function claimToolApproval(
  input: ClaimToolApprovalInput
): Promise<ClaimToolApprovalResult> {
  await ensureDatabase();
  const now = input.now ?? Date.now();
  const row = await db.select().from(toolApprovals).where(eq(toolApprovals.id, input.id)).get();

  if (!row) return { status: "expired" };
  if (
    row.principalKind !== input.principal.kind ||
    row.principalId !== principalKey(input.principal).slice(input.principal.kind.length + 1) ||
    row.surface !== input.surface ||
    row.tool !== input.tool ||
    row.inputHash !== input.inputHash
  ) {
    return { status: "expired" };
  }
  if (row.consumedAt !== null) {
    const recorded = parseRecordedResult(row.result);
    return recorded ? { status: "replay", result: recorded } : { status: "used" };
  }
  if (row.expiresAt <= now) return { status: "expired" };

  const claimed = await db
    .update(toolApprovals)
    .set({ consumedAt: now })
    .where(and(eq(toolApprovals.id, row.id), isNull(toolApprovals.consumedAt)))
    .returning({ id: toolApprovals.id });

  if (claimed.length === 0) return { status: "used" };
  return { status: "claimed", approval: { ...row, consumedAt: now } };
}

/** Record the execution outcome so a repeated approval id returns the same result. */
export async function completeToolApproval(id: string, result: ToolResult<unknown>): Promise<void> {
  await ensureDatabase();
  await db
    .update(toolApprovals)
    // The raw input and preview are only needed until confirmation executes; the
    // recorded result remains for later replays.
    .set({ result: JSON.stringify(result), input: null, preview: "null" })
    .where(eq(toolApprovals.id, id));
}

/** Read one challenge without claiming it; callers still verify its binding. */
export async function getToolApproval(id: string): Promise<ToolApprovalRow | null> {
  await ensureDatabase();
  return (await db.select().from(toolApprovals).where(eq(toolApprovals.id, id)).get()) ?? null;
}
