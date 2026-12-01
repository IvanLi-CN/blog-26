import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { toolApprovals, toolAudit } from "@/lib/schema";
import {
  claimToolApproval,
  completeToolApproval,
  createToolApproval,
  getToolApproval,
  pruneToolApprovals,
  resetApprovalRetentionSweepForTests,
  TOOL_APPROVAL_REPLAY_RETENTION_MS,
} from "./approval-store";
import type { ToolAuditEntry } from "./audit-store";
import {
  appendToolAudit,
  pruneToolAudit,
  resetAuditRetentionSweepForTests,
  TOOL_AUDIT_RETENTION_MS,
} from "./audit-store";
import { ALL_TOOL_CAPABILITIES } from "./capabilities";
import { digestToolInput } from "./digest";
import type { ToolPrincipal } from "./types";

const environment = { ...process.env };
let root: string;

const admin: ToolPrincipal = {
  kind: "admin",
  userId: "admin-1",
  scopes: [...ALL_TOOL_CAPABILITIES],
};

const input = { body: "sensitive draft body" };

function challengeInput(now?: number, ttlMs?: number) {
  return {
    principal: admin,
    surface: "command" as const,
    tool: "demo.publish",
    inputHash: digestToolInput(input),
    input,
    summary: "demo.publish requires confirmation",
    preview: input,
    ...(now === undefined ? {} : { now }),
    ...(ttlMs === undefined ? {} : { ttlMs }),
  };
}

function auditEntry(createdAt?: number): ToolAuditEntry {
  return {
    principal: admin,
    surface: "command",
    tool: "demo.publish",
    inputDigest: digestToolInput(input),
    status: "ok",
    requestId: `req-${Math.random().toString(36).slice(2)}`,
    durationMs: 1,
    ...(createdAt === undefined ? {} : { createdAt }),
  };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "tool-retention-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(toolApprovals);
  await db.delete(toolAudit);
  resetApprovalRetentionSweepForTests();
  resetAuditRetentionSweepForTests();
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(process.env, environment);
});

describe("approval retention", () => {
  test("scrubs the stored input and preview once the approval executes", async () => {
    const challenge = await createToolApproval(challengeInput());
    const claim = await claimToolApproval({
      id: challenge.id,
      principal: admin,
      surface: "command",
      tool: "demo.publish",
      inputHash: digestToolInput(input),
    });
    expect(claim.status).toBe("claimed");

    await completeToolApproval(challenge.id, { status: "ok", data: { published: true } });

    const row = await getToolApproval(challenge.id);
    expect(row?.input).toBeNull();
    expect(row?.preview).not.toContain("sensitive draft body");
    expect(row?.preview).toBe("null");

    const replay = await claimToolApproval({
      id: challenge.id,
      principal: admin,
      surface: "command",
      tool: "demo.publish",
      inputHash: digestToolInput(input),
    });
    expect(replay).toEqual({
      status: "replay",
      result: { status: "ok", data: { published: true } },
    });
  });

  test("deletes expired approvals without touching live ones", async () => {
    const now = Date.now();
    const live = await createToolApproval(challengeInput(now));
    const expired = await createToolApproval(challengeInput(now - 10_000, 1));

    await pruneToolApprovals(now);

    const ids = (await db.select({ id: toolApprovals.id }).from(toolApprovals)).map(
      (row) => row.id
    );
    expect(ids).toEqual([live.id]);
    expect(await getToolApproval(expired.id)).toBeNull();
  });

  test("retains consumed approvals for the replay window", async () => {
    const now = Date.now();
    const challenge = await createToolApproval(challengeInput(now, 1));
    expect(
      await claimToolApproval({
        id: challenge.id,
        principal: admin,
        surface: "command",
        tool: "demo.publish",
        inputHash: digestToolInput(input),
        now,
      })
    ).toMatchObject({ status: "claimed" });
    await completeToolApproval(challenge.id, { status: "ok", data: { published: true } });

    await pruneToolApprovals(now + 60_000);
    expect(await getToolApproval(challenge.id)).not.toBeNull();
    expect(
      await claimToolApproval({
        id: challenge.id,
        principal: admin,
        surface: "command",
        tool: "demo.publish",
        inputHash: digestToolInput(input),
      })
    ).toEqual({ status: "replay", result: { status: "ok", data: { published: true } } });

    await pruneToolApprovals(now + TOOL_APPROVAL_REPLAY_RETENTION_MS + 60_000);
    expect(await getToolApproval(challenge.id)).toBeNull();
  });

  test("sweeps expired approvals on the next approval write", async () => {
    const created = Date.now();
    const expired = await createToolApproval(challengeInput(created, 1));

    // A later write past the sweep interval prunes the now-expired challenge.
    await createToolApproval(challengeInput(created + 2 * 60 * 60 * 1000));

    expect(await getToolApproval(expired.id)).toBeNull();
  });
});

describe("audit retention", () => {
  test("keeps ninety days of audit rows", async () => {
    const now = Date.now();
    await appendToolAudit(auditEntry(now - TOOL_AUDIT_RETENTION_MS - 1));
    await appendToolAudit(auditEntry(now - TOOL_AUDIT_RETENTION_MS + 60_000));

    await pruneToolAudit(now);

    const rows = await db.select({ createdAt: toolAudit.createdAt }).from(toolAudit);
    expect(rows).toHaveLength(1);
    expect(rows[0].createdAt).toBe(now - TOOL_AUDIT_RETENTION_MS + 60_000);
  });

  test("sweeps stale audit rows on the next audit write", async () => {
    const now = Date.now();
    await appendToolAudit(auditEntry(now - TOOL_AUDIT_RETENTION_MS - 1));

    await appendToolAudit(auditEntry(now));

    const rows = await db.select({ createdAt: toolAudit.createdAt }).from(toolAudit);
    expect(rows).toHaveLength(1);
    expect(rows[0].createdAt).toBe(now);
  });
});
