import { randomUUID } from "node:crypto";
import { defineTool } from "@earendil-works/pi-durable";
import { z } from "zod";
import "@/server/tools/register";
import { executeTool, listTools } from "../registry";
import type { ToolPrincipal } from "../types";
import { toolResultContent } from "./envelope";

type PiParameters = Parameters<typeof defineTool>[0]["parameters"];

export interface PiToolOptions {
  signal?: AbortSignal;
  approvalId?: string;
}

/**
 * Assistant toolset for one turn. The Pi harness validates `parameters`; the
 * registry still revalidates and owns capability, approval, and audit rules.
 */
export function createPiTools(principal: ToolPrincipal, options: PiToolOptions = {}) {
  return listTools(principal, "assistant").map((tool) =>
    defineTool({
      name: tool.name,
      description: tool.description,
      replay: tool.readOnly ? "safe" : "unsafe",
      executionMode: "sequential",
      parameters: z.toJSONSchema(tool.input) as unknown as PiParameters,
      execute: async (args) => {
        const result = await executeTool({
          name: tool.name,
          input: args,
          ctx: {
            principal,
            surface: "assistant",
            requestId: randomUUID(),
            signal: options.signal,
            approvalId: options.approvalId,
          },
          approvalId: options.approvalId,
        });
        return toolResultContent(result);
      },
    })
  );
}
