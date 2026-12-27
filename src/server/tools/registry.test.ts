import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { z } from "zod";
import { db, initializeDB } from "@/lib/db";
import { toolApprovals, toolAudit, toolIdempotency } from "@/lib/schema";
import "@/server/tools/register";
import { createToolApproval, TOOL_APPROVAL_TTL_MS } from "./approval-store";
import { ALL_TOOL_CAPABILITIES } from "./capabilities";
import { digestToolInput } from "./digest";
import {
  claimToolIdempotency,
  releaseToolIdempotency,
  TOOL_IDEMPOTENCY_TTL_MS,
} from "./idempotency-store";
import { createToolRegistry, defineTool, getTool, listTools } from "./registry";
import { ok } from "./result";
import type { ToolCapability, ToolExecutionContext, ToolPrincipal, ToolSurface } from "./types";

const environment = { ...process.env };
let root: string;

const admin: ToolPrincipal = {
  kind: "admin",
  userId: "admin-1",
  scopes: [...ALL_TOOL_CAPABILITIES],
};
const reader: ToolPrincipal = {
  kind: "reader",
  userId: "reader-1",
  scopes: ["content.read_public", "comment.create", "ai.invoke"],
};

function context(
  principal: ToolPrincipal,
  surface: ToolSurface,
  extra: Partial<ToolExecutionContext> = {}
): ToolExecutionContext {
  return { principal, surface, requestId: "req-test", ...extra };
}

function mutationTool(
  name: string,
  options: {
    approval?: "none" | "required";
    capabilities?: ToolCapability[];
    surfaces?: ToolSurface[];
  } = {}
) {
  let executions = 0;
  const tool = defineTool<{ value: string }, { value: string; executions: number }>({
    name,
    title: name,
    description: name,
    input: z.object({ value: z.string().min(1) }),
    capabilities: options.capabilities ?? ["content.write"],
    approval: options.approval ?? "none",
    readOnly: false,
    surfaces: options.surfaces ?? ["mcp", "assistant", "command"],
    async execute(_ctx, input) {
      executions += 1;
      return ok({ value: input.value, executions });
    },
  });
  return { tool, executions: () => executions };
}

function readOnlyTool(name: string) {
  let executions = 0;
  const tool = defineTool<Record<string, never>, { executions: number }>({
    name,
    title: name,
    description: name,
    input: z.object({}),
    capabilities: ["content.read_public"],
    approval: "none",
    readOnly: true,
    surfaces: ["mcp", "assistant", "command"],
    async execute() {
      executions += 1;
      return ok({ executions });
    },
  });
  return { tool, executions: () => executions };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "tool-registry-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(toolAudit);
  await db.delete(toolApprovals);
  await db.delete(toolIdempotency);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(process.env, environment);
});

describe("catalog registration", () => {
  test("filters by surface and principal capabilities", () => {
    const registry = createToolRegistry();
    const read = readOnlyTool("file.read");
    const write = mutationTool("file.write");
    const mcpOnly = mutationTool("file.mcp", { surfaces: ["mcp"] });
    registry.registerTools(read.tool, write.tool, mcpOnly.tool);

    expect(registry.listTools(reader, "command").map((tool) => tool.name)).toEqual(["file.read"]);
    expect(registry.listTools(admin, "command").map((tool) => tool.name)).toEqual([
      "file.read",
      "file.write",
    ]);
    expect(registry.listTools(admin, "mcp").map((tool) => tool.name)).toEqual([
      "file.mcp",
      "file.read",
      "file.write",
    ]);
    expect(registry.getTool("file.write")?.title).toBe("file.write");
  });

  test("rejects a second descriptor with the same name", () => {
    const registry = createToolRegistry();
    registry.registerTools(readOnlyTool("file.read").tool);
    expect(() => registry.registerTools(readOnlyTool("file.read").tool)).toThrow(
      "Duplicate tool name"
    );
  });

  test("registers the shared catalog for the command surface", () => {
    expect(listTools(admin, "command").map((tool) => tool.name)).toEqual([
      "ai.ask",
      "ai.rewrite",
      "ai.summarize",
      "ai.tag_suggest",
      "ai.translate",
      "comment.archive",
      "comment.create",
      "comment.list",
      "comment.moderate",
      "comment.update",
      "config.assistant_quota.get",
      "config.assistant_quota.update",
      "config.llm.get",
      "config.llm.update",
      "config.search.get",
      "config.search.update",
      "config.site_features.get",
      "config.site_features.update",
      "config.tag_groups.get",
      "config.tag_groups.update",
      "media.list",
      "media.upload",
      "memo.archive",
      "memo.create",
      "memo.get",
      "memo.list",
      "memo.publish",
      "memo.restore",
      "memo.unpublish",
      "memo.update",
      "playbook.create_draft",
      "playbook.diff",
      "playbook.get",
      "playbook.list",
      "playbook.mirror_retry",
      "playbook.publish_batch",
      "playbook.pull",
      "playbook.rollback",
      "playbook.update_draft",
      "playbook.withdraw",
      "post.archive",
      "post.create",
      "post.get",
      "post.list",
      "post.publish",
      "post.restore",
      "post.unpublish",
      "post.update",
      "project.archive",
      "project.create",
      "project.get",
      "project.list",
      "project.publish",
      "project.restore",
      "project.unpublish",
      "project.update",
      "search.query",
      "tag.list",
      "tag.rename",
      "tag.set_group",
    ]);
    expect(listTools(reader, "command").map((tool) => tool.name)).toEqual([
      "ai.ask",
      "ai.rewrite",
      "ai.summarize",
      "ai.tag_suggest",
      "ai.translate",
      "comment.create",
      "comment.list",
      "media.list",
      "memo.get",
      "memo.list",
      "playbook.get",
      "playbook.list",
      "post.get",
      "post.list",
      "project.get",
      "project.list",
      "search.query",
      "tag.list",
    ]);
    expect(listTools({ kind: "pat", userId: "pat-1", scopes: [] }, "command")).toEqual([]);
    expect(getTool("ai.web_search")).toBeUndefined();
    expect(getTool("search.query")?.capabilities).toEqual(["content.read_public"]);
  });
});

describe("execution authorization and validation", () => {
  test("denies missing capability before running the tool and audits the attempt", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.write");
    registry.registerTools(write.tool);

    const result = await registry.executeTool({
      name: "demo.write",
      input: { value: "hello" },
      ctx: context(reader, "command"),
    });

    expect(result).toMatchObject({ status: "error", error: { code: "FORBIDDEN" } });
    expect(write.executions()).toBe(0);
    const audits = await db.select().from(toolAudit);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      principalKind: "reader",
      principalId: "reader-1",
      surface: "command",
      tool: "demo.write",
      status: "error",
      errorCode: "FORBIDDEN",
      requestId: "req-test",
    });
  });

  test("denies a surface the tool does not serve", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.mcp", { surfaces: ["mcp"] });
    registry.registerTools(write.tool);

    const result = await registry.executeTool({
      name: "demo.mcp",
      input: { value: "hello" },
      ctx: context(admin, "command"),
    });

    expect(result).toMatchObject({ status: "error", error: { code: "FORBIDDEN" } });
  });

  test("reports validation details without executing", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.write");
    registry.registerTools(write.tool);

    const result = await registry.executeTool({
      name: "demo.write",
      input: {},
      ctx: context(admin, "command"),
    });

    expect(result.status).toBe("error");
    if (result.status !== "error") throw new Error("expected an error result");
    expect(result.error.code).toBe("VALIDATION");
    expect(result.error.details).toEqual([{ path: "value", message: expect.any(String) }]);
    expect(write.executions()).toBe(0);
  });

  test("unknown tool names do not write audit rows", async () => {
    const registry = createToolRegistry();
    const result = await registry.executeTool({
      name: "missing.tool",
      input: {},
      ctx: context(admin, "command"),
    });
    expect(result).toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });
    expect(await db.select().from(toolAudit)).toHaveLength(0);
  });
});

describe("interactive approval", () => {
  test("returns a challenge, executes once, and replays the recorded result", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.publish", { approval: "required" });
    registry.registerTools(write.tool);

    const first = await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(admin, "assistant"),
    });
    expect(first.status).toBe("approval_required");
    if (first.status !== "approval_required") throw new Error("expected approval_required");
    expect(first.approval.summary).toContain("demo.publish");
    expect(first.approval.preview).toEqual({ value: "release" });
    expect(Date.parse(first.approval.expiresAt)).toBeGreaterThan(Date.now());
    expect(Date.parse(first.approval.expiresAt)).toBeLessThanOrEqual(
      Date.now() + TOOL_APPROVAL_TTL_MS + 1000
    );

    const executed = await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(admin, "assistant"),
      approvalId: first.approval.id,
    });
    expect(executed).toMatchObject({ status: "ok", data: { value: "release", executions: 1 } });

    const replayed = await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(admin, "assistant"),
      approvalId: first.approval.id,
    });
    expect(replayed).toEqual(executed);
    expect(write.executions()).toBe(1);
  });

  test("input changes and expired challenges are rejected", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.publish", { approval: "required" });
    registry.registerTools(write.tool);

    const first = await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(admin, "command"),
    });
    if (first.status !== "approval_required") throw new Error("expected approval_required");

    const changed = await registry.executeTool({
      name: "demo.publish",
      input: { value: "other" },
      ctx: context(admin, "command"),
      approvalId: first.approval.id,
    });
    expect(changed).toMatchObject({ status: "error", error: { code: "APPROVAL_EXPIRED" } });

    const expired = await createToolApproval({
      principal: admin,
      surface: "command",
      tool: "demo.publish",
      inputHash: digestToolInput({ value: "release" }),
      summary: "expired",
      preview: { value: "release" },
      ttlMs: -1,
    });
    const expiredResult = await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(admin, "command"),
      approvalId: expired.id,
    });
    expect(expiredResult).toMatchObject({
      status: "error",
      error: { code: "APPROVAL_EXPIRED" },
    });
    expect(write.executions()).toBe(0);
  });

  test("MCP writes are pre-authorized by scopes and never return a challenge", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.publish", { approval: "required" });
    registry.registerTools(write.tool);
    const mcpWriter: ToolPrincipal = {
      kind: "pat",
      userId: "pat-1",
      scopes: ["content.read_public", "content.read_private", "content.write"],
    };

    const result = await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(mcpWriter, "mcp"),
    });

    expect(result).toMatchObject({ status: "ok", data: { executions: 1 } });
    expect(write.executions()).toBe(1);
    expect(await db.select().from(toolApprovals)).toHaveLength(0);
  });
});

describe("idempotency", () => {
  test("replays a recorded client request id instead of executing twice", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.write");
    registry.registerTools(write.tool);

    const first = await registry.executeTool({
      name: "demo.write",
      input: { value: "alpha" },
      ctx: context(admin, "command"),
      clientRequestId: "request-1",
    });
    const second = await registry.executeTool({
      name: "demo.write",
      input: { value: "beta" },
      ctx: context(admin, "command"),
      clientRequestId: "request-1",
    });

    expect(second).toEqual(first);
    expect(write.executions()).toBe(1);
    const rows = await db.select().from(toolIdempotency);
    expect(rows).toHaveLength(1);
    expect(rows[0].expiresAt).toBeGreaterThan(rows[0].createdAt);
    expect(rows[0].expiresAt - rows[0].createdAt).toBe(TOOL_IDEMPOTENCY_TTL_MS);
  });

  test("reports an in-flight duplicate as a conflict", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.write");
    registry.registerTools(write.tool);

    const claim = await claimToolIdempotency({
      principal: admin,
      tool: "demo.write",
      clientRequestId: "request-2",
    });
    if (claim.status !== "claimed") throw new Error("expected a claim");

    const duplicate = await registry.executeTool({
      name: "demo.write",
      input: { value: "alpha" },
      ctx: context(admin, "command"),
      clientRequestId: "request-2",
    });
    expect(duplicate).toMatchObject({ status: "error", error: { code: "CONFLICT" } });
    await releaseToolIdempotency(claim.id);
  });

  test("replays an approved mutation by client request id without executing twice", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.publish", { approval: "required" });
    registry.registerTools(write.tool);

    const challenge = await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(admin, "command"),
    });
    if (challenge.status !== "approval_required") throw new Error("expected approval_required");
    const first = await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(admin, "command"),
      approvalId: challenge.approval.id,
      clientRequestId: "approved-request-1",
    });
    const retry = await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(admin, "command"),
      approvalId: challenge.approval.id,
      clientRequestId: "approved-request-1",
    });

    expect(retry).toEqual(first);
    expect(write.executions()).toBe(1);
  });

  test("read-only calls ignore client request ids and are not audited", async () => {
    const registry = createToolRegistry();
    const read = readOnlyTool("demo.read");
    registry.registerTools(read.tool);

    await registry.executeTool({
      name: "demo.read",
      input: {},
      ctx: context(reader, "command"),
      clientRequestId: "request-3",
    });
    await registry.executeTool({
      name: "demo.read",
      input: {},
      ctx: context(reader, "command"),
      clientRequestId: "request-3",
    });

    expect(read.executions()).toBe(2);
    expect(await db.select().from(toolIdempotency)).toHaveLength(0);
    expect(await db.select().from(toolAudit)).toHaveLength(0);
  });
});

describe("audit records", () => {
  test("stores a digest and identifiers without the raw input", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.write");
    registry.registerTools(write.tool);
    const secret = "private-body-that-must-not-leak";

    await registry.executeTool({
      name: "demo.write",
      input: { value: secret },
      ctx: context(admin, "command", { requestId: "req-audit" }),
    });

    const rows = await db.select().from(toolAudit);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      principalKind: "admin",
      principalId: "admin-1",
      surface: "command",
      tool: "demo.write",
      status: "ok",
      errorCode: null,
      requestId: "req-audit",
      approvalId: null,
    });
    expect(rows[0].inputDigest).toHaveLength(64);
    expect(rows[0].inputDigest).toBe(digestToolInput({ value: secret }));
    expect(JSON.stringify(rows[0])).not.toContain(secret);
    expect(rows[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  test("records approval ids for approved executions", async () => {
    const registry = createToolRegistry();
    const write = mutationTool("demo.publish", { approval: "required" });
    registry.registerTools(write.tool);

    const challenge = await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(admin, "command"),
    });
    if (challenge.status !== "approval_required") throw new Error("expected approval_required");
    await registry.executeTool({
      name: "demo.publish",
      input: { value: "release" },
      ctx: context(admin, "command"),
      approvalId: challenge.approval.id,
    });

    const rows = await db.select().from(toolAudit);
    expect(rows.map((row) => row.status).sort()).toEqual(["approval_required", "ok"]);
    expect(rows.find((row) => row.status === "ok")?.approvalId).toBe(challenge.approval.id);
  });
});
