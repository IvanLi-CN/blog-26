import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import {
  playbookActionAudits,
  playbookDrafts,
  playbookPublishBatches,
  playbookPublishBatchItems,
  playbookSnapshots,
} from "@/lib/schema";
import { PlaybookActionService } from "@/server/services/playbook-actions";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";
import type { AnyToolDescriptor, ToolExecutionContext, ToolResult } from "@/server/tools/types";
import { createPlaybookActionsHarness } from "../../../../tests/lib/playbook-actions-harness";
import { createPlaybookTools } from "./playbook";

const environment = { ...process.env };
let root: string;

const ctx: ToolExecutionContext = {
  principal: {
    kind: "admin",
    userId: "admin-1",
    email: "admin@example.com",
    scopes: [...ALL_TOOL_CAPABILITIES],
  },
  surface: "command",
  requestId: "req-playbook",
};

function tool(tools: AnyToolDescriptor[], name: string): AnyToolDescriptor {
  const found = tools.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`Missing tool ${name}`);
  return found;
}

function data<T>(result: ToolResult<unknown>): T {
  if (result.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result.data as T;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "playbook-tools-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(playbookActionAudits);
  await db.delete(playbookPublishBatchItems);
  await db.delete(playbookPublishBatches);
  await db.delete(playbookDrafts);
  await db.delete(playbookSnapshots);
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

describe("playbook tools", () => {
  test("declares approval only for existing-content and publish mutations", () => {
    const harness = createPlaybookActionsHarness();
    const tools = createPlaybookTools(harness.service);
    expect(tool(tools, "playbook.create_draft").approval).toBe("none");
    expect(tool(tools, "playbook.update_draft").approval).toBe("required");
    expect(tool(tools, "playbook.publish_batch").approval).toBe("required");
    expect(tool(tools, "playbook.withdraw").approval).toBe("required");
    expect(tool(tools, "playbook.list").readOnly).toBe(true);
    expect(tool(tools, "playbook.diff").readOnly).toBe(true);
    expect(tool(tools, "playbook.mirror_retry").approval).toBe("required");
  });

  test("requires a reason for MCP mirror retry", async () => {
    const harness = createPlaybookActionsHarness();
    const tools = createPlaybookTools(harness.service);
    const result = await tool(tools, "playbook.mirror_retry").execute(
      { ...ctx, surface: "mcp" },
      {}
    );
    expect(result).toMatchObject({ status: "error", error: { code: "VALIDATION" } });
  });

  test("maps an unavailable read to an upstream failure", async () => {
    const service = new PlaybookActionService({
      config: { repository: "IvanLi-CN/style-playbook-skills", ref: "main", token: "" },
      sourceTransport: null,
      writeTransport: null,
    });
    const tools = createPlaybookTools(service);
    const result = await tool(tools, "playbook.list").execute(ctx, {});
    expect(result).toMatchObject({ status: "error", error: { code: "UPSTREAM_FAILED" } });
  });

  test("update_draft returns a recoverable conflict for a stale base hash", async () => {
    const harness = createPlaybookActionsHarness();
    const tools = createPlaybookTools(harness.service);
    const current = await harness.service.get({ kind: "topic", slug: "delivery" });
    if (!current.ok) throw new Error("fixture topic missing");
    const result = await tool(tools, "playbook.update_draft").execute(ctx, {
      kind: "topic",
      slug: "delivery",
      baseHash: "deadbeef",
      body: "# Topic: 可靠交付\n\n冲突内容。",
    });
    expect(result).toMatchObject({ status: "error", error: { code: "CONFLICT" } });
  });

  test("withdraw discards the draft and enforces the base hash", async () => {
    const harness = createPlaybookActionsHarness();
    const tools = createPlaybookTools(harness.service);
    const current = await harness.service.get({ kind: "topic", slug: "delivery" });
    if (!current.ok) throw new Error("fixture topic missing");

    const updated = await tool(tools, "playbook.update_draft").execute(ctx, {
      kind: "topic",
      slug: "delivery",
      baseHash: current.value.baseHash,
      body: "# Topic: 可靠交付\n\n待撤回内容。",
    });
    expect(updated.status).toBe("ok");

    const rejected = await tool(tools, "playbook.withdraw").execute(ctx, {
      kind: "topic",
      slug: "delivery",
      baseHash: "deadbeef",
    });
    expect(rejected).toMatchObject({ status: "error", error: { code: "CONFLICT" } });

    const withdrawn = await tool(tools, "playbook.withdraw").execute(ctx, {
      kind: "topic",
      slug: "delivery",
    });
    expect(withdrawn.status).toBe("ok");
    expect(data<{ slug: string }>(withdrawn).slug).toBe("delivery");
    expect((await harness.service.status()).drafts.length).toBe(0);

    const missing = await tool(tools, "playbook.withdraw").execute(ctx, {
      kind: "topic",
      slug: "delivery",
    });
    expect(missing).toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });
  });

  test("create_draft then publish_batch publishes through the existing batch semantics", async () => {
    const harness = createPlaybookActionsHarness();
    const tools = createPlaybookTools(harness.service);
    const created = await tool(tools, "playbook.create_draft").execute(ctx, {
      kind: "topic",
      slug: "new-delivery",
      frontmatter: {
        slug: "new-delivery",
        token: "新交付",
        catalog_visibility: "public",
        catalog_categories: ["工程"],
        related_projects: [],
        routing: [{ group: "engineering", match: ["new-delivery"] }],
      },
      body: "# Topic: 新交付\n\n新的交付主题。",
    });
    expect(created.status).toBe("ok");

    const published = await tool(tools, "playbook.publish_batch").execute(ctx, {
      objects: [{ kind: "topic", slug: "new-delivery" }],
    });
    expect(published.status).toBe("ok");
    const result = data<{ status: string; commit: string | null }>(published);
    expect(result.status).toBe("published");
    expect(result.commit).toBeString();
    expect(harness.writer.refUpdates.length).toBeGreaterThan(0);
  });

  test("non-administrators only read the public published catalog", async () => {
    const harness = createPlaybookActionsHarness();
    const tools = createPlaybookTools(harness.service);
    const readerCtx: ToolExecutionContext = {
      ...ctx,
      principal: { kind: "reader", userId: "reader-1", scopes: ["content.read_public"] },
    };
    const listed = await tool(tools, "playbook.list").execute(readerCtx, { kind: "policy" });
    expect(listed.status).toBe("ok");
    expect(data<{ objects: unknown[] }>(listed).objects).toEqual([]);
    const detail = await tool(tools, "playbook.get").execute(readerCtx, {
      kind: "policy",
      slug: "safe-release",
    });
    expect(detail).toMatchObject({ status: "error", error: { code: "NOT_FOUND" } });
  });

  test("content.read_private receives Playbook policies and draft state", async () => {
    const harness = createPlaybookActionsHarness();
    const tools = createPlaybookTools(harness.service);
    const privateCtx: ToolExecutionContext = {
      ...ctx,
      principal: {
        kind: "pat",
        userId: "pat-private",
        scopes: ["content.read_public", "content.read_private"],
      },
    };
    const listed = await tool(tools, "playbook.list").execute(privateCtx, { kind: "policy" });
    expect(listed.status).toBe("ok");
    expect(data<{ objects: unknown[] }>(listed).objects.length).toBeGreaterThan(0);

    const detail = await tool(tools, "playbook.get").execute(privateCtx, {
      kind: "policy",
      slug: "safe-release",
    });
    expect(detail.status).toBe("ok");
  });
});
