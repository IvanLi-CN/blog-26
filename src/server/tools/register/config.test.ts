import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { toolApprovals, toolAudit } from "@/lib/schema";
import { updateAdminLlmSettings } from "@/server/services/llm-settings";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";
import { executeTool } from "@/server/tools/registry";
import type { ToolExecutionContext, ToolPrincipal, ToolResult } from "@/server/tools/types";
import "@/server/tools/register";

const environment = { ...process.env };
let root: string;

const admin: ToolPrincipal = {
  kind: "admin",
  userId: "admin-1",
  email: "admin@example.com",
  scopes: [...ALL_TOOL_CAPABILITIES],
};
const readOnlyPat: ToolPrincipal = {
  kind: "pat",
  userId: "pat-1",
  scopes: ["content.read_public"],
};

function context(
  principal: ToolPrincipal,
  surface: "mcp" | "assistant" | "command"
): ToolExecutionContext {
  return { principal, surface, requestId: `req-${Math.random().toString(36).slice(2)}` };
}

async function run(
  principal: ToolPrincipal,
  surface: "mcp" | "assistant" | "command",
  name: string,
  input: unknown,
  approvalId?: string
): Promise<ToolResult<unknown>> {
  return executeTool({
    name,
    input,
    ctx: { ...context(principal, surface), ...(approvalId ? { approvalId } : {}) },
    approvalId,
  });
}

function expectOk<T>(result: ToolResult<unknown>): T {
  if (result.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result.data as T;
}

const LLM_SETTINGS_INPUT = {
  chat: {
    model: "gpt-test",
    baseUrl: "https://llm.example/v1",
  },
  embedding: {
    model: "bge-m3",
    useCustomProvider: false,
    baseUrlMode: "inherit",
    baseUrl: "",
    apiKeyMode: "inherit",
  },
  rerank: {
    model: "bge-reranker",
    useCustomProvider: false,
    baseUrlMode: "inherit",
    baseUrl: "",
    apiKeyMode: "inherit",
  },
} as const;

const LLM_SECRET_INPUT = {
  ...LLM_SETTINGS_INPUT,
  chat: { ...LLM_SETTINGS_INPUT.chat, apiKeyInput: "sk-config-secret" },
};

const LLM_CLEAR_INPUT = {
  ...LLM_SETTINGS_INPUT,
  chat: { ...LLM_SETTINGS_INPUT.chat, clearApiKey: true },
};

/** The Console is the only place an LLM key can be written. */
async function storeConsoleChatKey() {
  await updateAdminLlmSettings({
    ...LLM_SETTINGS_INPUT,
    chat: { ...LLM_SETTINGS_INPUT.chat, apiKeyInput: "sk-config-secret" },
  });
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "config-tools-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.LLM_SETTINGS_MASTER_KEY = "config-test-master-key";
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  if (!db) throw new Error("database not initialized");
  await db.delete(toolApprovals);
  await db.delete(toolAudit);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(process.env, environment);
});

describe("configuration tool scopes", () => {
  test("reads require config.read while a content-only token is denied", async () => {
    await expect(run(readOnlyPat, "mcp", "config.site_features.get", {})).resolves.toMatchObject({
      status: "error",
      error: { code: "FORBIDDEN" },
    });
    await expect(run(admin, "mcp", "config.site_features.get", {})).resolves.toMatchObject({
      status: "ok",
    });
  });

  test("updates require config.write", async () => {
    await expect(
      run(readOnlyPat, "mcp", "config.assistant_quota.update", { maxConversations: 4 })
    ).resolves.toMatchObject({ status: "error", error: { code: "FORBIDDEN" } });
  });
});

describe("configuration writes and secrets", () => {
  test("LLM updates reject apiKeyInput on every surface and store no secret", async () => {
    for (const surface of ["command", "assistant", "mcp"] as const) {
      await expect(
        run(admin, surface, "config.llm.update", LLM_SECRET_INPUT)
      ).resolves.toMatchObject({ status: "error", error: { code: "VALIDATION" } });
    }
    if (!db) throw new Error("database not initialized");
    const approvals = await db.select().from(toolApprovals);
    expect(approvals).toHaveLength(0);
    expect(JSON.stringify(approvals)).not.toContain("sk-config-secret");
    const audits = await db.select().from(toolAudit);
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain("sk-config-secret");
  });

  test("LLM updates reject Console-managed key deletion on every surface", async () => {
    for (const surface of ["command", "assistant", "mcp"] as const) {
      await expect(
        run(admin, surface, "config.llm.update", LLM_CLEAR_INPUT)
      ).resolves.toMatchObject({ status: "error", error: { code: "VALIDATION" } });
    }
  });

  test("LLM update approval preview, stored input, and audit never contain the secret", async () => {
    await storeConsoleChatKey();
    const challenge = await run(admin, "command", "config.llm.update", LLM_SETTINGS_INPUT);
    expect(challenge.status).toBe("approval_required");
    if (challenge.status !== "approval_required") throw new Error("expected approval");
    expect(JSON.stringify(challenge)).not.toContain("sk-config-secret");
    expect(challenge.approval.preview).toMatchObject({
      chat: { model: "gpt-test", baseUrl: "https://llm.example/v1" },
    });
    if (!db) throw new Error("database not initialized");
    const approvals = await db.select().from(toolApprovals);
    expect(approvals).toHaveLength(1);
    expect(approvals[0].input ?? "").not.toContain("sk-config-secret");
    expect(approvals[0].preview).not.toContain("sk-config-secret");

    const executed = await run(
      admin,
      "command",
      "config.llm.update",
      LLM_SETTINGS_INPUT,
      challenge.approval.id
    );
    const payload = expectOk<{ settings: { chat: { apiKey: { maskedValue: string | null } } } }>(
      executed
    );
    expect(payload.settings.chat.apiKey.maskedValue).toBeTruthy();
    expect(JSON.stringify(executed)).not.toContain("sk-config-secret");

    const audits = await db.select().from(toolAudit);
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain("sk-config-secret");
  });

  test("LLM reads mask the stored key and never echo it", async () => {
    await storeConsoleChatKey();
    const read = await run(admin, "mcp", "config.llm.get", {});
    const payload = expectOk<{
      settings: { chat: { apiKey: { hasValue: boolean; maskedValue: string | null } } };
      resolved: { chat: { apiKeyAvailable: boolean } };
    }>(read);
    expect(payload.settings.chat.apiKey.hasValue).toBe(true);
    expect(payload.settings.chat.apiKey.maskedValue).not.toBe("sk-config-secret");
    expect(payload.resolved.chat.apiKeyAvailable).toBe(true);
    expect(JSON.stringify(read)).not.toContain("sk-config-secret");
  });

  test("assistant quota remains a single global policy", async () => {
    const updated = await run(admin, "mcp", "config.assistant_quota.update", {
      maxConversations: 7,
      timezone: "Asia/Shanghai",
    });
    const policy = expectOk<{ scope: string; maxConversations: number }>(updated);
    expect(policy).toMatchObject({ scope: "global", maxConversations: 7 });
    const read = expectOk<{ scope: string; maxConversations: number }>(
      await run(admin, "mcp", "config.assistant_quota.get", {})
    );
    expect(read).toMatchObject({ scope: "global", maxConversations: 7 });
  });

  test("site feature updates use an approval and report the next revision", async () => {
    const challenge = await run(admin, "command", "config.site_features.update", {
      expectedRevision: 0,
      assistant: { serviceEnabled: false, launcherEnabled: false },
    });
    expect(challenge.status).toBe("approval_required");
    if (challenge.status !== "approval_required") throw new Error("expected approval");
    const executed = expectOk<{
      revision: number;
      resolved: { assistant: { serviceEnabled: boolean } };
    }>(
      await run(
        admin,
        "command",
        "config.site_features.update",
        { expectedRevision: 0, assistant: { serviceEnabled: false, launcherEnabled: false } },
        challenge.approval.id
      )
    );
    expect(executed.revision).toBe(1);
    expect(executed.resolved.assistant.serviceEnabled).toBe(false);
  });
});
