import { randomUUID } from "node:crypto";
import type {
  AssistantConversation,
  AssistantMessage,
  AssistantMessageStorage,
  AssistantToolApproval,
  AssistantToolApprovalResult,
  FrontendPrincipal,
} from "@/lib/assistant-contracts";
import type { ToolApprovalRow } from "@/lib/schema";
import "@/server/tools/register";
import {
  claimToolApproval,
  completeToolApproval,
  getToolApproval,
} from "@/server/tools/approval-store";
import { principalFromFrontend, principalKey } from "@/server/tools/capabilities";
import { executeTool } from "@/server/tools/registry";
import type { ToolPrincipal, ToolResult } from "@/server/tools/types";

export type AssistantApprovalDecision = "confirm" | "cancel";

export type AssistantApprovalErrorCode =
  | "approval-not-found"
  | "approval-expired"
  | "approval-used";

/** Stable rejection for approvals that are gone, expired, used, or not the caller's. */
export class AssistantApprovalError extends Error {
  constructor(
    readonly code: AssistantApprovalErrorCode,
    message: string
  ) {
    super(message);
    this.name = "AssistantApprovalError";
  }
}

export type AssistantApprovalResolution = {
  messageId: string;
  approval: AssistantToolApproval;
  result: AssistantToolApprovalResult | null;
};

type ResolveInput = {
  storage: AssistantMessageStorage;
  principal: FrontendPrincipal;
  conversation: AssistantConversation;
  approvalId: string;
  decision: AssistantApprovalDecision;
  now?: number;
};

/** One in-process claim per approval keeps concurrent confirms from racing the store. */
const inFlight = new Map<string, Promise<AssistantApprovalResolution>>();

function notFound(): AssistantApprovalError {
  return new AssistantApprovalError("approval-not-found", "Assistant approval not found");
}

function expired(): AssistantApprovalError {
  return new AssistantApprovalError("approval-expired", "This approval is invalid or has expired");
}

function used(): AssistantApprovalError {
  return new AssistantApprovalError("approval-used", "This approval has already been used");
}

function toApprovalResult(result: ToolResult<unknown>): AssistantToolApprovalResult | null {
  if (result.status === "ok") return { status: "ok", data: result.data };
  if (result.status === "error")
    return { status: "error", error: { code: result.error.code, message: result.error.message } };
  return null;
}

function cancelled(): ToolResult<never> {
  return {
    status: "error",
    error: { code: "APPROVAL_EXPIRED", message: "Approval cancelled" },
  };
}

function isBound(row: ToolApprovalRow, principal: ToolPrincipal, record: AssistantToolApproval) {
  const key = principalKey(principal);
  return (
    row.principalKind === principal.kind &&
    row.principalId === key.slice(principal.kind.length + 1) &&
    row.surface === "assistant" &&
    row.tool === record.tool
  );
}

function parseInput(raw: string | null): unknown {
  if (typeof raw !== "string") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

async function persist(
  storage: AssistantMessageStorage,
  principal: FrontendPrincipal,
  message: AssistantMessage,
  next: AssistantToolApproval
) {
  // Only the decision's own record is sent: storage merges by id, so a stale
  // snapshot of the other approvals cannot overwrite a concurrent decision.
  await storage.updateMessageApprovals(message.id, message.conversationId, principal.id, [next]);
}

function replay(
  message: AssistantMessage,
  approval: AssistantToolApproval
): AssistantApprovalResolution {
  return {
    messageId: message.id,
    approval,
    result: approval.result ?? null,
  };
}

async function resolve(input: ResolveInput): Promise<AssistantApprovalResolution> {
  const now = input.now ?? Date.now();
  const messages = await input.storage.getConversationMessages(
    input.conversation.id,
    input.principal.id
  );
  if (!messages) throw notFound();

  let message: AssistantMessage | undefined;
  let record: AssistantToolApproval | undefined;
  for (const candidate of messages) {
    const approval = candidate.approvals?.find((item) => item.id === input.approvalId);
    if (!approval) continue;
    message = candidate;
    record = approval;
    break;
  }
  if (!message || !record) throw notFound();
  if (record.status === "confirmed" || record.status === "failed") return replay(message, record);
  if (record.status === "expired") throw expired();

  const toolPrincipal = principalFromFrontend(input.principal);
  if (!toolPrincipal) throw notFound();

  const row = await getToolApproval(input.approvalId);
  if (!row) {
    // The challenge was pruned or lost; keep the message snapshot terminal.
    await persist(input.storage, input.principal, message, { ...record, status: "expired" });
    throw expired();
  }
  if (!isBound(row, toolPrincipal, record)) throw notFound();

  // A completed execution nulls the raw input. Replay its recorded result before
  // treating the missing input as corruption; otherwise a retry after a failed
  // message persist would report a completed mutation as unexecuted.
  if (row.consumedAt !== null) {
    const claim = await claimToolApproval({
      id: input.approvalId,
      principal: toolPrincipal,
      surface: "assistant",
      tool: record.tool,
      inputHash: row.inputHash,
    });
    if (claim.status === "replay") {
      const result = toApprovalResult(claim.result);
      const next: AssistantToolApproval = {
        ...record,
        status: result?.status === "ok" ? "confirmed" : "failed",
        result: result ?? undefined,
      };
      await persist(input.storage, input.principal, message, next);
      return replay(message, next);
    }
    if (claim.status === "used") throw used();
    await persist(input.storage, input.principal, message, { ...record, status: "expired" });
    throw expired();
  }

  const storedInput = parseInput(row.input);
  if (storedInput === undefined || storedInput === null || row.expiresAt <= now) {
    await persist(input.storage, input.principal, message, { ...record, status: "expired" });
    throw expired();
  }

  if (input.decision === "cancel") {
    const claim = await claimToolApproval({
      id: input.approvalId,
      principal: toolPrincipal,
      surface: "assistant",
      tool: record.tool,
      inputHash: row.inputHash,
    });
    if (claim.status === "replay") {
      const result = toApprovalResult(claim.result);
      const next: AssistantToolApproval = {
        ...record,
        status: result?.status === "ok" ? "confirmed" : "failed",
        result: result ?? undefined,
      };
      await persist(input.storage, input.principal, message, next);
      return replay(message, next);
    }
    if (claim.status === "used") throw used();
    if (claim.status !== "claimed") {
      await persist(input.storage, input.principal, message, { ...record, status: "expired" });
      throw expired();
    }
    await completeToolApproval(input.approvalId, cancelled());
    const next: AssistantToolApproval = { ...record, status: "expired" };
    await persist(input.storage, input.principal, message, next);
    return { messageId: message.id, approval: next, result: null };
  }

  const result = await executeTool({
    name: record.tool,
    input: storedInput,
    ctx: {
      principal: toolPrincipal,
      surface: "assistant",
      requestId: randomUUID(),
    },
    approvalId: input.approvalId,
  });
  const approvalResult = toApprovalResult(result);
  const status =
    result.status === "ok"
      ? "confirmed"
      : result.status === "error" && result.error.code === "APPROVAL_EXPIRED"
        ? "expired"
        : "failed";
  const next: AssistantToolApproval = {
    ...record,
    status,
    result: approvalResult ?? undefined,
  };
  await persist(input.storage, input.principal, message, next);

  if (result.status === "error" && result.error.code === "APPROVAL_EXPIRED") throw expired();
  if (result.status === "error" && result.error.code === "APPROVAL_USED") throw used();
  return { messageId: message.id, approval: next, result: approvalResult };
}

/**
 * Confirm or cancel one assistant approval. The stored server-side input is
 * replayed through the catalog so the write executes at most once.
 */
export async function resolveAssistantApproval(
  input: ResolveInput
): Promise<AssistantApprovalResolution> {
  const key = `${input.principal.id}:${input.conversation.id}:${input.approvalId}`;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const task = resolve(input).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, task);
  return task;
}
