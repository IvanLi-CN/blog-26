import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { AssistantToolApproval, AssistantToolApprovalStatus } from "@/lib/assistant-contracts";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });

// The component must load after the Happy DOM globals exist, so a static import cannot work here.
const { AssistantApprovalCard } = await import("../../site/components/AssistantApprovalCard");

const originalFetch = globalThis.fetch;

function approval(status: AssistantToolApprovalStatus): AssistantToolApproval {
  return {
    id: "approval-1",
    tool: "post.publish",
    title: "Publish post",
    summary: "Publish post requires confirmation",
    preview: { slug: "release-notes" },
    status,
    expiresAt: Date.now() + 60_000,
    ...(status === "confirmed"
      ? { result: { status: "ok" as const, data: { published: true } } }
      : {}),
    ...(status === "failed"
      ? {
          result: {
            status: "error" as const,
            error: { code: "INTERNAL", message: "Publish failed" },
          },
        }
      : {}),
  };
}

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

describe("AssistantApprovalCard", () => {
  test("labels the kicker for every settlement state", () => {
    const states: Array<[AssistantToolApprovalStatus, string]> = [
      ["pending", "需要确认"],
      ["confirmed", "已执行"],
      ["failed", "执行失败"],
      ["expired", "已失效"],
    ];
    for (const [status, label] of states) {
      const view = render(
        <AssistantApprovalCard conversationId="conversation-1" approval={approval(status)} />
      );
      const card = view.getByTestId("assistant-approval-card");
      expect(card.textContent).toContain(`${label} · Publish post`);
      view.unmount();
    }
  });

  test("moves focus to the status note once a decision settles", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (
        url.pathname !==
        "/api/public/chat/conversations/conversation-1/approvals/approval-1/confirm"
      ) {
        throw new Error(`unexpected request: ${url.pathname}`);
      }
      return Response.json({
        messageId: "message-1",
        approval: approval("confirmed"),
        result: { status: "ok", data: { published: true } },
      });
    }) as typeof fetch;

    const view = render(
      <AssistantApprovalCard conversationId="conversation-1" approval={approval("pending")} />
    );
    fireEvent.click(view.getByTestId("assistant-approval-confirm"));

    const status = await waitFor(() => view.getByTestId("assistant-approval-status"));
    await waitFor(() => expect(document.activeElement).toBe(status));
    expect(status.getAttribute("tabindex")).toBe("-1");
    expect(status.textContent).toContain("已执行完成");
  });
});
