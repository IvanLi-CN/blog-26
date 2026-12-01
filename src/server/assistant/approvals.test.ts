import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { AssistantToolApproval, FrontendPrincipal } from "@/lib/assistant-contracts";
import { createAssistantStorage } from "@/lib/assistant-storage";
import { db, initializeDB } from "@/lib/db";
import { frontendSessions, frontendUsers, toolApprovals } from "@/lib/schema";
import { getSiteFeatureSettings, updateSiteFeatureSettings } from "@/server/services/site-features";
import {
  claimToolApproval,
  completeToolApproval,
  createToolApproval,
} from "@/server/tools/approval-store";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";
import { digestToolInput } from "@/server/tools/digest";
import { executeTool } from "@/server/tools/registry";
import type { ToolApprovalChallenge } from "@/server/tools/types";
import "@/server/tools/register";
import { handleAssistantRequest } from "./api";
import { createAssistantRuntimeForTest } from "./runtime";
import { createAssistantServiceForTest } from "./service";

const oldDb = process.env.DB_PATH;
let root: string;
let owner = "";
let other = "";

const updateInput = {
  expectedRevision: 0,
  assistant: { serviceEnabled: false, launcherEnabled: false },
};

function principalFor(id: string, isAdmin = true): FrontendPrincipal {
  return {
    id,
    kind: isAdmin ? "admin" : "reader",
    isAdmin,
    displayName: id,
    email: null,
    avatarUrl: "/site-assets/default-avatar.svg",
    profileUrl: null,
    adminUserId: null,
    readerId: null,
    github: null,
  };
}

function approvalRecord(
  challenge: ToolApprovalChallenge,
  tool = "config.site_features.update"
): AssistantToolApproval {
  return {
    id: challenge.id,
    tool,
    title: "Update site feature settings",
    summary: challenge.summary,
    preview: challenge.preview,
    status: "pending",
    expiresAt: Date.parse(challenge.expiresAt),
  };
}

async function addUser(id: string, isAdmin: boolean) {
  await db.insert(frontendUsers).values({
    id,
    isAdmin,
    displayName: id,
    avatarUrl: "/site-assets/default-avatar.svg",
    createdAt: 1,
    updatedAt: 1,
  });
}

async function waitFor(check: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return;
    await Bun.sleep(5);
  }
  throw new Error("Timed out waiting for assistant runtime");
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "assistant-approvals-"));
  process.env.DB_PATH = join(root, "app.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
  owner = crypto.randomUUID();
  other = crypto.randomUUID();
  await addUser(owner, true);
  await addUser(other, true);
});

afterAll(async () => {
  if (oldDb === undefined) delete process.env.DB_PATH;
  else process.env.DB_PATH = oldDb;
  await initializeDB(true);
  await rm(root, { recursive: true, force: true });
});

describe("assistant tool approvals", () => {
  it("persists the pending challenge in the snapshot and executes once after confirmation", async () => {
    const storage = createAssistantStorage();
    const principal = principalFor(owner);
    const submission = await storage.submitTurn({
      frontendUserId: owner,
      requestId: crypto.randomUUID(),
      content: "更新站点功能开关",
      now: Date.now(),
    });
    const runtime = createAssistantRuntimeForTest({
      storage,
      leaseMs: 2_000,
      generate: async ({ principal: toolPrincipal, onApprovalRequired }) => {
        if (!toolPrincipal) throw new Error("missing tool principal");
        const result = await executeTool({
          name: "config.site_features.update",
          input: updateInput,
          ctx: {
            principal: toolPrincipal,
            surface: "assistant",
            requestId: "approval-generation",
          },
        });
        if (result.status !== "approval_required") throw new Error("expected approval challenge");
        if (!onApprovalRequired) throw new Error("missing approval callback");
        await onApprovalRequired(result.approval, "config.site_features.update");
        return { content: "请在卡片中确认。", citations: [] };
      },
    });
    await runtime.start();
    await waitFor(
      async () =>
        (await storage.getGenerationJob(submission.generationJob.id, owner))?.status === "completed"
    );
    const service = createAssistantServiceForTest({ storage, runtime });
    const snapshot = await service.snapshot(principal, submission.conversation.id);
    const approval = snapshot.messages.at(-1)?.approvals?.[0];
    expect(approval).toMatchObject({
      tool: "config.site_features.update",
      status: "pending",
      title: "Update site feature settings",
    });
    expect(approval?.preview).toMatchObject({ expectedRevision: 0 });

    const resolution = await service.confirmApproval(
      principal,
      submission.conversation.id,
      approval?.id ?? ""
    );
    expect(resolution.result).toMatchObject({ status: "ok" });
    expect(resolution.approval.status).toBe("confirmed");
    expect((await getSiteFeatureSettings()).revision).toBe(1);

    const replay = await service.confirmApproval(
      principal,
      submission.conversation.id,
      approval?.id ?? ""
    );
    expect(replay.approval.status).toBe("confirmed");
    expect(replay.result).toEqual(resolution.result);
    expect((await getSiteFeatureSettings()).revision).toBe(1);

    const after = await service.snapshot(principal, submission.conversation.id);
    expect(after.messages.at(-1)?.approvals?.[0]).toMatchObject({ status: "confirmed" });
    await runtime.stop();
  });

  it("rejects approvals bound to another principal or a non-assistant surface", async () => {
    const storage = createAssistantStorage();
    const principal = principalFor(owner);
    const conversation = await storage.createConversation({ frontendUserId: owner });
    const message = await storage.appendMessage({
      conversationId: conversation.id,
      frontendUserId: owner,
      role: "assistant",
      content: "等待确认",
      status: "completed",
    });
    const service = createAssistantServiceForTest({
      storage,
      runtime: createAssistantRuntimeForTest({
        storage,
        generate: async () => ({ content: "", citations: [] }),
      }),
    });

    const foreign = await createToolApproval({
      principal: {
        kind: "admin",
        userId: other,
        scopes: [...ALL_TOOL_CAPABILITIES],
      },
      surface: "assistant",
      tool: "config.site_features.update",
      inputHash: digestToolInput(updateInput),
      input: updateInput,
      summary: "foreign",
      preview: updateInput,
    });
    await storage.updateMessageApprovals(message.id, conversation.id, owner, [
      approvalRecord(foreign),
    ]);
    await expect(
      service.confirmApproval(principal, conversation.id, foreign.id)
    ).rejects.toMatchObject({ code: "approval-not-found" });

    const command = await createToolApproval({
      principal: { kind: "admin", userId: owner, scopes: [...ALL_TOOL_CAPABILITIES] },
      surface: "command",
      tool: "config.site_features.update",
      inputHash: digestToolInput(updateInput),
      input: updateInput,
      summary: "command",
      preview: updateInput,
    });
    await storage.updateMessageApprovals(message.id, conversation.id, owner, [
      approvalRecord(command),
    ]);
    await expect(
      service.confirmApproval(principal, conversation.id, command.id)
    ).rejects.toMatchObject({ code: "approval-not-found" });
  });

  it("replays a completed execution after the stored input has been scrubbed", async () => {
    const storage = createAssistantStorage();
    const principal = principalFor(owner);
    const conversation = await storage.createConversation({ frontendUserId: owner });
    const message = await storage.appendMessage({
      conversationId: conversation.id,
      frontendUserId: owner,
      role: "assistant",
      content: "等待确认",
      status: "completed",
    });
    const service = createAssistantServiceForTest({
      storage,
      runtime: createAssistantRuntimeForTest({
        storage,
        generate: async () => ({ content: "", citations: [] }),
      }),
    });
    const challenge = await createToolApproval({
      principal: { kind: "admin", userId: owner, scopes: [...ALL_TOOL_CAPABILITIES] },
      surface: "assistant",
      tool: "config.site_features.update",
      inputHash: digestToolInput(updateInput),
      input: updateInput,
      summary: "completed before persist",
      preview: updateInput,
    });
    await storage.updateMessageApprovals(message.id, conversation.id, owner, [
      approvalRecord(challenge),
    ]);

    expect(
      await claimToolApproval({
        id: challenge.id,
        principal: { kind: "admin", userId: owner, scopes: [...ALL_TOOL_CAPABILITIES] },
        surface: "assistant",
        tool: "config.site_features.update",
        inputHash: digestToolInput(updateInput),
      })
    ).toMatchObject({ status: "claimed" });
    const recorded = { status: "ok" as const, data: { revision: 7 } };
    await completeToolApproval(challenge.id, recorded);
    const resolution = await service.confirmApproval(principal, conversation.id, challenge.id);

    expect(resolution.approval.status).toBe("confirmed");
    expect(resolution.result).toEqual(recorded);
    const messages = await storage.listMessages(conversation.id, owner);
    expect(messages[0]?.approvals?.[0]?.status).toBe("confirmed");
  });

  it("marks expired challenges as expired and refuses to execute them", async () => {
    const storage = createAssistantStorage();
    const principal = principalFor(owner);
    const conversation = await storage.createConversation({ frontendUserId: owner });
    const message = await storage.appendMessage({
      conversationId: conversation.id,
      frontendUserId: owner,
      role: "assistant",
      content: "等待确认",
      status: "completed",
    });
    const service = createAssistantServiceForTest({
      storage,
      runtime: createAssistantRuntimeForTest({
        storage,
        generate: async () => ({ content: "", citations: [] }),
      }),
    });
    const expired = await createToolApproval({
      principal: { kind: "admin", userId: owner, scopes: [...ALL_TOOL_CAPABILITIES] },
      surface: "assistant",
      tool: "config.site_features.update",
      inputHash: digestToolInput(updateInput),
      input: updateInput,
      summary: "expired",
      preview: updateInput,
      now: Date.now() - 10_000,
      ttlMs: 1,
    });
    await storage.updateMessageApprovals(message.id, conversation.id, owner, [
      approvalRecord(expired),
    ]);
    await expect(
      service.confirmApproval(principal, conversation.id, expired.id)
    ).rejects.toMatchObject({ code: "approval-expired" });
    const messages = await storage.listMessages(conversation.id, owner);
    expect(messages[0]?.approvals?.[0]?.status).toBe("expired");
  });

  it("marks a pending message expired when its challenge row is gone", async () => {
    const storage = createAssistantStorage();
    const principal = principalFor(owner);
    const conversation = await storage.createConversation({ frontendUserId: owner });
    const message = await storage.appendMessage({
      conversationId: conversation.id,
      frontendUserId: owner,
      role: "assistant",
      content: "等待确认",
      status: "completed",
    });
    const service = createAssistantServiceForTest({
      storage,
      runtime: createAssistantRuntimeForTest({
        storage,
        generate: async () => ({ content: "", citations: [] }),
      }),
    });
    const challenge = await createToolApproval({
      principal: { kind: "admin", userId: owner, scopes: [...ALL_TOOL_CAPABILITIES] },
      surface: "assistant",
      tool: "config.site_features.update",
      inputHash: digestToolInput(updateInput),
      input: updateInput,
      summary: "row removed",
      preview: updateInput,
    });
    await storage.updateMessageApprovals(message.id, conversation.id, owner, [
      approvalRecord(challenge),
    ]);
    await db.delete(toolApprovals).where(eq(toolApprovals.id, challenge.id));

    await expect(
      service.confirmApproval(principal, conversation.id, challenge.id)
    ).rejects.toMatchObject({ code: "approval-expired" });
    const messages = await storage.listMessages(conversation.id, owner);
    expect(messages[0]?.approvals?.[0]?.status).toBe("expired");
  });

  it("cancels a pending approval without executing it", async () => {
    const storage = createAssistantStorage();
    const principal = principalFor(owner);
    const conversation = await storage.createConversation({ frontendUserId: owner });
    const message = await storage.appendMessage({
      conversationId: conversation.id,
      frontendUserId: owner,
      role: "assistant",
      content: "等待确认",
      status: "completed",
    });
    const service = createAssistantServiceForTest({
      storage,
      runtime: createAssistantRuntimeForTest({
        storage,
        generate: async () => ({ content: "", citations: [] }),
      }),
    });
    const challenge = await createToolApproval({
      principal: { kind: "admin", userId: owner, scopes: [...ALL_TOOL_CAPABILITIES] },
      surface: "assistant",
      tool: "config.site_features.update",
      inputHash: digestToolInput(updateInput),
      input: updateInput,
      summary: "cancel",
      preview: updateInput,
    });
    await storage.updateMessageApprovals(message.id, conversation.id, owner, [
      approvalRecord(challenge),
    ]);
    const before = (await getSiteFeatureSettings()).revision;
    const cancelled = await service.confirmApproval(
      principal,
      conversation.id,
      challenge.id,
      "cancel"
    );
    expect(cancelled.approval.status).toBe("expired");
    expect((await getSiteFeatureSettings()).revision).toBe(before);
    await expect(
      service.confirmApproval(principal, conversation.id, challenge.id)
    ).rejects.toMatchObject({ code: "approval-expired" });
  });

  it("merges approval updates by id instead of replacing the message array", async () => {
    const storage = createAssistantStorage();
    const conversation = await storage.createConversation({ frontendUserId: owner });
    const message = await storage.appendMessage({
      conversationId: conversation.id,
      frontendUserId: owner,
      role: "assistant",
      content: "等待确认",
      status: "completed",
    });
    const first: AssistantToolApproval = {
      id: "approval-a",
      tool: "config.assistant_quota.update",
      title: "A",
      summary: "A",
      preview: {},
      status: "pending",
      expiresAt: Date.now() + 60_000,
    };
    const second: AssistantToolApproval = { ...first, id: "approval-b", title: "B" };

    await storage.updateMessageApprovals(message.id, conversation.id, owner, [first, second]);
    await storage.updateMessageApprovals(message.id, conversation.id, owner, [
      { ...first, status: "confirmed" },
    ]);
    await storage.updateMessageApprovals(message.id, conversation.id, owner, [
      { ...second, status: "expired" },
    ]);

    const messages = await storage.listMessages(conversation.id, owner);
    expect(messages[0]?.approvals).toMatchObject([
      { id: "approval-a", status: "confirmed" },
      { id: "approval-b", status: "expired" },
    ]);
  });

  it("keeps two approvals on one message when they settle concurrently", async () => {
    const storage = createAssistantStorage();
    const principal = principalFor(owner);
    const conversation = await storage.createConversation({ frontendUserId: owner });
    const message = await storage.appendMessage({
      conversationId: conversation.id,
      frontendUserId: owner,
      role: "assistant",
      content: "等待确认",
      status: "completed",
    });
    const service = createAssistantServiceForTest({
      storage,
      runtime: createAssistantRuntimeForTest({
        storage,
        generate: async () => ({ content: "", citations: [] }),
      }),
    });
    const tool = "config.assistant_quota.update";
    const firstInput = { tokenHourlyLimit: 101 };
    const secondInput = { tokenHourlyLimit: 102 };
    const first = await createToolApproval({
      principal: { kind: "admin", userId: owner, scopes: [...ALL_TOOL_CAPABILITIES] },
      surface: "assistant",
      tool,
      inputHash: digestToolInput(firstInput),
      input: firstInput,
      summary: "first",
      preview: firstInput,
    });
    const second = await createToolApproval({
      principal: { kind: "admin", userId: owner, scopes: [...ALL_TOOL_CAPABILITIES] },
      surface: "assistant",
      tool,
      inputHash: digestToolInput(secondInput),
      input: secondInput,
      summary: "second",
      preview: secondInput,
    });
    await storage.updateMessageApprovals(message.id, conversation.id, owner, [
      approvalRecord(first, tool),
      approvalRecord(second, tool),
    ]);

    const [firstResolution, secondResolution] = await Promise.all([
      service.confirmApproval(principal, conversation.id, first.id),
      service.confirmApproval(principal, conversation.id, second.id),
    ]);
    expect(firstResolution.approval.status).toBe("confirmed");
    expect(secondResolution.approval.status).toBe("confirmed");

    const messages = await storage.listMessages(conversation.id, owner);
    const statuses = Object.fromEntries(
      (messages[0]?.approvals ?? []).map((approval) => [approval.id, approval.status])
    );
    expect(statuses[first.id]).toBe("confirmed");
    expect(statuses[second.id]).toBe("confirmed");
  });

  it("confirms through the authenticated assistant API", async () => {
    const storage = createAssistantStorage();
    const conversation = await storage.createConversation({ frontendUserId: owner });
    const message = await storage.appendMessage({
      conversationId: conversation.id,
      frontendUserId: owner,
      role: "assistant",
      content: "等待确认",
      status: "completed",
    });
    const initial = await getSiteFeatureSettings();
    if (!initial.settings.assistant.serviceEnabled)
      await updateSiteFeatureSettings({
        expectedRevision: initial.revision,
        assistant: { serviceEnabled: true, launcherEnabled: true },
      });
    const current = await getSiteFeatureSettings();
    const input = {
      expectedRevision: current.revision,
      assistant: { serviceEnabled: true, launcherEnabled: true },
    };
    const challenge = await createToolApproval({
      principal: { kind: "admin", userId: owner, scopes: [...ALL_TOOL_CAPABILITIES] },
      surface: "assistant",
      tool: "config.site_features.update",
      inputHash: digestToolInput(input),
      input,
      summary: "api confirm",
      preview: input,
    });
    await storage.updateMessageApprovals(message.id, conversation.id, owner, [
      approvalRecord(challenge),
    ]);
    const token = crypto.randomUUID();
    await db.insert(frontendSessions).values({
      id: crypto.randomUUID(),
      frontendUserId: owner,
      authSource: "admin",
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: Date.now() + 3_600_000,
      createdAt: Date.now(),
      revokedAt: null,
    });
    const runtime = createAssistantRuntimeForTest({
      storage,
      generate: async () => ({ content: "", citations: [] }),
    });
    const service = createAssistantServiceForTest({ storage, runtime });
    const request = new Request(
      `http://localhost/chat/conversations/${conversation.id}/approvals/${challenge.id}/confirm`,
      {
        method: "POST",
        headers: {
          cookie: `frontend_session_id=${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ decision: "confirm" }),
      }
    );
    const response = await handleAssistantRequest(
      request,
      `/chat/conversations/${conversation.id}/approvals/${challenge.id}/confirm`,
      new Headers(),
      service
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store, private");
    const body = await response.json();
    expect(body).toMatchObject({ approval: { status: "confirmed" }, result: { status: "ok" } });

    const anonymous = new Request(
      `http://localhost/chat/conversations/${conversation.id}/approvals/${challenge.id}/confirm`,
      { method: "POST", body: JSON.stringify({ decision: "confirm" }) }
    );
    const denied = await handleAssistantRequest(
      anonymous,
      `/chat/conversations/${conversation.id}/approvals/${challenge.id}/confirm`,
      new Headers(),
      service
    );
    expect(denied.status).toBe(401);
  });
});
