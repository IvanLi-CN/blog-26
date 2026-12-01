import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { z } from "zod";
import { initializeDB } from "@/lib/db";
import { createToolRegistry, defineTool } from "../registry";
import { ok } from "../result";
import type { ToolApprovalChallenge, ToolPrincipal } from "../types";
import { createPiTools } from "./pi";

const oldDb = process.env.DB_PATH;
let root: string;

const admin: ToolPrincipal = {
  kind: "admin",
  userId: "admin-1",
  scopes: ["content.write"],
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-tools-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

afterAll(async () => {
  if (oldDb === undefined) delete process.env.DB_PATH;
  else process.env.DB_PATH = oldDb;
  await initializeDB(true);
  await rm(root, { recursive: true, force: true });
});

describe("Pi assistant tool adapter", () => {
  test("delivers the catalog envelope to onToolResult exactly once", async () => {
    const registry = createToolRegistry();
    registry.registerTools(
      defineTool({
        name: "test.echo",
        title: "Echo",
        description: "Test-only read",
        input: z.object({ value: z.string().min(1) }).strict(),
        capabilities: ["content.write"],
        approval: "none",
        readOnly: true,
        surfaces: ["assistant"],
        async execute(_ctx, input) {
          return ok({ value: input.value });
        },
      })
    );
    const seen: Array<{ tool: string; status: string }> = [];
    const tools = createPiTools(admin, {
      registry,
      onToolResult: (tool, result) => {
        seen.push({ tool, status: result.status });
        return result;
      },
    });
    const tool = tools.find((candidate) => candidate.name === "test.echo");
    if (!tool) throw new Error("echo tool missing");

    const response = await tool.execute({ value: "hello" }, null as never, null as never);

    expect(seen).toEqual([{ tool: "test.echo", status: "ok" }]);
    const block = response.content?.[0];
    if (block?.type !== "text") throw new Error("missing text response");
    expect(JSON.parse(block.text)).toEqual({ status: "ok", data: { value: "hello" } });
  });

  test("a fake write tool is not executed before confirmation", async () => {
    let executions = 0;
    const registry = createToolRegistry();
    registry.registerTools(
      defineTool({
        name: "test.fake_write",
        title: "Fake write",
        description: "Test-only mutation",
        input: z.object({ value: z.string().min(1) }).strict(),
        capabilities: ["content.write"],
        approval: "required",
        readOnly: false,
        surfaces: ["assistant"],
        async execute(_ctx, input) {
          executions += 1;
          if (!input || typeof input !== "object" || !("value" in input))
            throw new Error("missing value");
          if (typeof input.value !== "string") throw new Error("invalid value");
          return ok({ value: input.value });
        },
      })
    );
    const challenges: Array<{ challenge: ToolApprovalChallenge; tool: string }> = [];
    const tools = createPiTools(admin, {
      registry,
      onApprovalRequired: (challenge, tool) => {
        challenges.push({ challenge, tool });
      },
    });
    const tool = tools.find((candidate) => candidate.name === "test.fake_write");
    if (!tool) throw new Error("fake write tool missing");

    const response = await tool.execute({ value: "release" }, null as never, null as never);
    const block = response.content?.[0];
    if (block?.type !== "text") throw new Error("missing text response");
    const payload = JSON.parse(block.text);
    expect(payload).toMatchObject({
      status: "approval_required",
      tool: "test.fake_write",
      approvalId: challenges[0]?.challenge.id,
    });
    expect(challenges).toHaveLength(1);
    expect(challenges[0].tool).toBe("test.fake_write");
    expect(executions).toBe(0);

    const confirmed = await registry.executeTool({
      name: "test.fake_write",
      input: { value: "release" },
      ctx: { principal: admin, surface: "assistant", requestId: "confirm" },
      approvalId: challenges[0].challenge.id,
    });
    expect(confirmed).toMatchObject({ status: "ok", data: { value: "release" } });
    expect(executions).toBe(1);

    const replay = await registry.executeTool({
      name: "test.fake_write",
      input: { value: "release" },
      ctx: { principal: admin, surface: "assistant", requestId: "confirm-again" },
      approvalId: challenges[0].challenge.id,
    });
    expect(replay).toEqual(confirmed);
    expect(executions).toBe(1);
  });
});
