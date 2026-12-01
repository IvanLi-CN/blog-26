"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { AssistantToolApproval } from "@/lib/assistant-contracts";
import { publicErrorMessage } from "@/lib/public-error-presets";
import { AssistantClientError, confirmAssistantApproval } from "../lib/assistant-client";

type Props = {
  conversationId: string;
  approval: AssistantToolApproval;
  onResolved?: (approval: AssistantToolApproval) => void;
};

function formatValue(value: unknown) {
  const text =
    typeof value === "string"
      ? value
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : (JSON.stringify(value) ?? String(value));
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

function previewRows(preview: unknown) {
  if (preview === null || preview === undefined) return [];
  if (typeof preview === "object" && !Array.isArray(preview)) {
    return Object.entries(preview)
      .filter(([, value]) => value !== undefined)
      .slice(0, 12)
      .map(([label, value]) => ({ label, value: formatValue(value) }));
  }
  return [{ label: "内容", value: formatValue(preview) }];
}

function failureMessage(error: unknown) {
  if (error instanceof AssistantClientError) {
    if (error.status === 410) return "审批已过期，未执行。";
    if (error.status === 409) return "审批已被使用，未重复执行。";
    if (error.status === 404) return "审批不存在或不属于当前对话。";
  }
  return publicErrorMessage("SERVICE_UNAVAILABLE");
}

function statusNote(approval: AssistantToolApproval) {
  if (approval.status === "confirmed") return "已执行完成。";
  if (approval.status === "failed")
    return `执行失败：${approval.result?.status === "error" ? approval.result.error.message : "请稍后重试。"}`;
  if (approval.status === "expired") return "审批已失效或已取消，未执行。";
  return null;
}

function kickerLabel(status: AssistantToolApproval["status"]) {
  if (status === "confirmed") return "已执行";
  if (status === "failed") return "执行失败";
  if (status === "expired") return "已失效";
  return "需要确认";
}

export function AssistantApprovalCard({ conversationId, approval, onResolved }: Props) {
  const headingId = useId();
  const [busy, setBusy] = useState<"confirm" | "cancel" | null>(null);
  const [local, setLocal] = useState<AssistantToolApproval | null>(null);
  const [error, setError] = useState<string | null>(null);
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  const focusStatus = useRef(false);
  const current = approval.status === "pending" && local ? local : approval;
  const rows = previewRows(current.preview);
  const note = statusNote(current);

  // After a decision settles, the buttons disappear; move focus to the outcome.
  useEffect(() => {
    if (!focusStatus.current || current.status === "pending") return;
    focusStatus.current = false;
    statusRef.current?.focus();
  }, [current.status]);

  const decide = async (decision: "confirm" | "cancel") => {
    if (busy) return;
    focusStatus.current = true;
    setBusy(decision);
    setError(null);
    try {
      const resolution = await confirmAssistantApproval(conversationId, current.id, decision);
      setLocal(resolution.approval);
      onResolved?.(resolution.approval);
    } catch (cause) {
      const settled =
        cause instanceof AssistantClientError &&
        (cause.status === 404 || cause.status === 409 || cause.status === 410);
      if (settled) {
        setLocal({
          ...current,
          status: cause.status === 410 ? "expired" : "failed",
          result: {
            status: "error",
            error: { code: cause.code ?? "APPROVAL_REJECTED", message: failureMessage(cause) },
          },
        });
      } else {
        setError(failureMessage(cause));
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      className={`knowledge-assistant-approval is-${current.status}`}
      aria-labelledby={headingId}
      aria-busy={busy ? "true" : undefined}
      data-testid="assistant-approval-card"
      data-status={current.status}
    >
      <div className="knowledge-assistant-approval-heading">
        <span className="knowledge-assistant-approval-mark" aria-hidden="true">
          {current.status === "pending" ? "盾" : current.status === "confirmed" ? "✓" : "!"}
        </span>
        <div className="knowledge-assistant-approval-title">
          <p id={headingId} className="knowledge-assistant-approval-kicker">
            {kickerLabel(current.status)} · {current.title}
          </p>
          <p className="knowledge-assistant-approval-summary">{current.summary}</p>
        </div>
      </div>
      {rows.length ? (
        <dl className="knowledge-assistant-approval-preview" aria-label="变更预览">
          {rows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {current.status === "pending" ? (
        <div className="knowledge-assistant-approval-actions">
          <button
            type="button"
            className="knowledge-assistant-approval-confirm"
            disabled={busy !== null}
            onClick={() => void decide("confirm")}
            data-testid="assistant-approval-confirm"
          >
            {busy === "confirm" ? "执行中…" : "确认执行"}
          </button>
          <button
            type="button"
            className="knowledge-assistant-approval-cancel"
            disabled={busy !== null}
            onClick={() => void decide("cancel")}
            data-testid="assistant-approval-cancel"
          >
            {busy === "cancel" ? "取消中…" : "取消"}
          </button>
        </div>
      ) : null}
      {note ? (
        <p
          ref={statusRef}
          className="knowledge-assistant-approval-status"
          role={current.status === "failed" ? "alert" : "status"}
          tabIndex={-1}
          data-testid="assistant-approval-status"
        >
          {note}
        </p>
      ) : null}
      {error ? (
        <p className="knowledge-assistant-approval-status" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
