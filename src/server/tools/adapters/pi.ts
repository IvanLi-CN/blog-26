import { randomUUID } from "node:crypto";
import { defineTool } from "@earendil-works/pi-durable";
import { z } from "zod";
import type { AiUsageContext } from "@/lib/ai-usage";
import "@/server/tools/register";
import { executeTool, listTools, type ToolRegistry } from "../registry";
import type { ToolApprovalChallenge, ToolPrincipal, ToolResult } from "../types";
import { toolResultContent } from "./envelope";

type PiParameters = Parameters<typeof defineTool>[0]["parameters"];

export interface PiToolOptions {
  signal?: AbortSignal;
  approvalId?: string;
  metering?: AiUsageContext;
  /** Called once for every approval challenge the catalog creates for this turn. */
  onApprovalRequired?: (challenge: ToolApprovalChallenge, toolName: string) => void | Promise<void>;
  /** Receives the exact catalog envelope before it is shown to the model. */
  /** Receives the catalog envelope and may return the model-facing replacement. */
  onToolResult?: (toolName: string, result: ToolResult<unknown>) => ToolResult<unknown> | undefined;
  registry?: Pick<ToolRegistry, "listTools" | "executeTool">;
}

function awaitingConfirmation(toolName: string, challenge: ToolApprovalChallenge) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          status: "approval_required",
          tool: toolName,
          approvalId: challenge.id,
          summary: challenge.summary,
          expiresAt: challenge.expiresAt,
          message:
            "The action awaits user confirmation in the conversation. Do not retry it, do not claim it ran, and continue only after the user confirms or cancels.",
        }),
      },
    ],
  };
}

/**
 * Assistant toolset for one turn. The Pi harness validates `parameters`; the
 * registry still revalidates and owns capability, approval, and audit rules.
 */
export function createPiTools(principal: ToolPrincipal, options: PiToolOptions = {}) {
  const catalog = options.registry ?? { listTools, executeTool };
  let toolCalls = 0;
  return catalog.listTools(principal, "assistant").map((tool) =>
    defineTool({
      name: tool.name,
      description: tool.description,
      replay: tool.readOnly ? "safe" : "unsafe",
      executionMode: "sequential",
      parameters: z.toJSONSchema(tool.input) as unknown as PiParameters,
      execute: async (args) => {
        const logicalRequestId = options.metering
          ? `${options.metering.logicalRequestId?.trim() || options.metering.feature}:tool:${++toolCalls}`
          : undefined;
        const result = await catalog.executeTool({
          name: tool.name,
          input: args,
          ctx: {
            principal,
            surface: "assistant",
            requestId: randomUUID(),
            signal: options.signal,
            approvalId: options.approvalId,
            metering: options.metering ? { ...options.metering, logicalRequestId } : undefined,
          },
          approvalId: options.approvalId,
        });
        options.onToolResult?.(tool.name, result);
        const presented = options.onToolResult?.(tool.name, result) ?? result;
        if (result.status === "approval_required") {
          await options.onApprovalRequired?.(result.approval, tool.name);
          return awaitingConfirmation(tool.name, result.approval);
        }
        return toolResultContent(presented);
      },
    })
  );
}
