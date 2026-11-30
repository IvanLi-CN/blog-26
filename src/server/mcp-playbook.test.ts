import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { dump as dumpYaml } from "js-yaml";
import { db, initializeDB } from "@/lib/db";
import {
  playbookActionAudits,
  playbookDrafts,
  playbookPublishBatches,
  playbookPublishBatchItems,
} from "@/lib/schema";
import { runWithMcpAuth } from "@/server/mcp-auth-context";
import { registerPlaybookTools } from "@/server/mcp-playbook";
import type { PlaybookActionService } from "@/server/services/playbook-actions";
import {
  bytesAt,
  createPlaybookActionsHarness,
  topicPath,
} from "../../tests/lib/playbook-actions-harness";

let root: string;
const environment = { ...process.env };

async function createClient(service: PlaybookActionService) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new McpServer(
    { name: "playbook-tools-test", version: "0.0.0" },
    { capabilities: { tools: {} } }
  );
  registerPlaybookTools(server, { service });
  const client = new Client({ name: "playbook-tools-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

interface ToolDraft {
  operation: string;
  status: string;
}

interface ToolPayload {
  objects?: Array<{
    key: string;
    slug?: string;
    status?: string;
    error?: { conflicts?: Array<{ id?: string; target?: string }> };
  }>;
  key?: string;
  draft?: ToolDraft | null;
  draftDocumentText?: string | null;
  status?: string;
  batchId?: string;
  error?: { code: string; message: string };
  batches?: Array<{ batch: { id: string } }>;
  audits?: Array<{ action: string }>;
}

function toolContentText(result: unknown): string | null {
  if (typeof result !== "object" || result === null || !("content" in result)) return null;
  const content = result.content;
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    if (!("type" in block) || block.type !== "text") continue;
    if ("text" in block && typeof block.text === "string") return block.text;
  }
  return null;
}

// MCP tool payloads are a stable test contract: parse once and consume typed fields.
function toolText(result: unknown): ToolPayload {
  const text = toolContentText(result);
  if (!text) throw new Error("MCP tool returned no text content");
  return JSON.parse(text) as ToolPayload;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "playbook-mcp-tools-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

afterEach(async () => {
  await db.delete(playbookActionAudits);
  await db.delete(playbookPublishBatchItems);
  await db.delete(playbookPublishBatches);
  await db.delete(playbookDrafts);
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

describe("Playbook MCP tools", () => {
  test("registers every authoring tool", async () => {
    const { service } = createPlaybookActionsHarness();
    const client = await createClient(service);
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual(
      [
        "playbook_create",
        "playbook_delete",
        "playbook_delete_resource",
        "playbook_get",
        "playbook_list",
        "playbook_list_resources",
        "playbook_move",
        "playbook_publish",
        "playbook_read_resource",
        "playbook_status",
        "playbook_update",
        "playbook_write_resource",
      ].sort()
    );
  });

  test("creates, updates, and publishes a one-element batch", async () => {
    const { service, writer } = createPlaybookActionsHarness();
    const client = await createClient(service);
    const call = (name: string, args: Record<string, unknown>) =>
      runWithMcpAuth({ isAdmin: true, userId: "admin-1" }, () =>
        client.callTool({ name, arguments: args })
      );

    const listed = toolText(await call("playbook_list", { kind: "topic" }));
    expect(listed.objects?.map((object: { key: string }) => object.key)).toEqual([
      "topic:delivery",
    ]);

    const created = await call("playbook_create", {
      kind: "topic",
      slug: "mcp-topic",
      body: "# MCP Topic\n\nInitial.",
      frontmatter: {
        token: "MCP 主题",
        catalog_visibility: "public",
        catalog_categories: ["工程"],
        related_projects: ["blog-platform"],
        routing: [{ group: "general", match: ["mcp-topic"] }],
      },
    });
    expect(toolText(created)).toMatchObject({
      key: "topic:mcp-topic",
      draft: { operation: "create" },
    });

    const detail = toolText(await call("playbook_get", { kind: "topic", slug: "mcp-topic" }));
    expect(detail.draftDocumentText).toContain("Initial");

    const updated = await call("playbook_update", {
      kind: "topic",
      slug: "mcp-topic",
      body: "# MCP Topic\n\nUpdated.",
    });
    expect(toolText(updated).draft?.operation).toBe("create");

    const publishInput = { objects: [{ kind: "topic", slug: "mcp-topic" }] };
    const published = toolText(await call("playbook_publish", publishInput));
    expect(published.status).toBe("published");
    expect(published.objects).toHaveLength(1);
    expect(published.objects?.[0]).toMatchObject({
      key: "topic:mcp-topic",
      status: "pushed",
    });
    expect(writer.refUpdates).toEqual([writer.commit]);
    expect(bytesAt(writer.files, `${topicPath.replace("delivery", "mcp-topic")}`)).toContain(
      "Updated."
    );

    const status = toolText(await call("playbook_status", { limit: 5 }));
    expect(status.batches?.[0]?.batch.id).toBe(published.batchId);
    expect(status.audits?.some((audit: { action: string }) => audit.action === "publish")).toBe(
      true
    );
  });

  test("accepts explicit conflict resolutions on republish", async () => {
    const { service, source, writer } = createPlaybookActionsHarness();
    const client = await createClient(service);
    const call = (name: string, args: Record<string, unknown>) =>
      runWithMcpAuth({ isAdmin: true, userId: "admin-1" }, () =>
        client.callTool({ name, arguments: args })
      );

    const current = toolText(await call("playbook_get", { kind: "topic", slug: "delivery" }));
    await call("playbook_update", {
      kind: "topic",
      slug: "delivery",
      baseHash: current.baseHash,
      body: "# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n本地定义。",
    });
    const remote = new Map(writer.files);
    remote.set(
      topicPath,
      new TextEncoder().encode(
        `---\n${dumpYaml({
          slug: "delivery",
          token: "可靠交付",
          catalog_visibility: "public",
          catalog_categories: ["工程"],
          related_projects: ["blog-platform"],
          routing: [{ group: "engineering", match: ["delivery"] }],
        })}---\n\n# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n远端定义。"\n`
      )
    );
    source.adopt(remote, "b".repeat(40), "2".repeat(40));

    const conflicted = toolText(
      await call("playbook_publish", { objects: [{ kind: "topic", slug: "delivery" }] })
    );
    expect(conflicted.status).toBe("conflict");
    const conflict = conflicted.objects?.[0]?.error?.conflicts?.[0];
    expect(conflict?.id).toBeString();

    const published = toolText(
      await call("playbook_publish", {
        objects: [
          {
            kind: "topic",
            slug: "delivery",
            resolutions: [{ conflictId: conflict?.id, choice: "local" }],
          },
        ],
      })
    );
    expect(published.status).toBe("published");
    expect(bytesAt(writer.files, topicPath)).toContain("本地定义。");
  });

  test("reports validation failures and requires an admin caller", async () => {
    const { service } = createPlaybookActionsHarness();
    const client = await createClient(service);

    const invalid = await runWithMcpAuth({ isAdmin: true, userId: "admin-1" }, () =>
      client.callTool({
        name: "playbook_create",
        arguments: { kind: "topic", slug: "bad slug", body: "" },
      })
    );
    expect(invalid.isError).toBe(true);
    expect(toolText(invalid).error?.code).toBe("validation");

    const invalidBatch = await runWithMcpAuth({ isAdmin: true, userId: "admin-1" }, () =>
      client.callTool({
        name: "playbook_publish",
        arguments: { objects: [{ kind: "project", slug: "blog-platform" }] },
      })
    );
    expect(toolText(invalidBatch).status).toBe("invalid");

    const member = await runWithMcpAuth({ isAdmin: false }, () =>
      client.callTool({ name: "playbook_list", arguments: {} })
    );
    expect(member.isError).toBe(true);
    expect(toolContentText(member)).toContain("Admin privileges required");
  });
});
