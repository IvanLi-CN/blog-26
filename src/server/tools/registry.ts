import { claimToolApproval, completeToolApproval, createToolApproval } from "./approval-store";
import { appendToolAudit } from "./audit-store";
import { principalHasCapabilities } from "./capabilities";
import { digestToolInput } from "./digest";
import {
  claimToolIdempotency,
  completeToolIdempotency,
  releaseToolIdempotency,
} from "./idempotency-store";
import { approvalRequired, toolError } from "./result";
import type {
  AnyToolDescriptor,
  ToolDescriptor,
  ToolExecutionContext,
  ToolPrincipal,
  ToolResult,
  ToolSurface,
} from "./types";

/** Declare a catalog entry; identity keeps the execute signature inferred. */
export function defineTool<I, O>(descriptor: ToolDescriptor<I, O>): ToolDescriptor<I, O> {
  return descriptor;
}

export interface ExecuteToolInput {
  name: string;
  input: unknown;
  ctx: ToolExecutionContext;
  approvalId?: string;
  clientRequestId?: string;
}

export interface ToolRegistry {
  registerTools(...descriptors: AnyToolDescriptor[]): void;
  getTool(name: string): AnyToolDescriptor | undefined;
  listTools(principal: ToolPrincipal, surface: ToolSurface): AnyToolDescriptor[];
  executeTool(options: ExecuteToolInput): Promise<ToolResult<unknown>>;
}

function validationDetails(error: { issues: Array<{ path: PropertyKey[]; message: string }> }) {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

export function createToolRegistry(): ToolRegistry {
  const catalog = new Map<string, AnyToolDescriptor>();

  function registerTools(...descriptors: AnyToolDescriptor[]): void {
    for (const descriptor of descriptors) {
      const existing = catalog.get(descriptor.name);
      if (existing && existing !== descriptor) {
        throw new Error(`Duplicate tool name: ${descriptor.name}`);
      }
      catalog.set(descriptor.name, descriptor);
    }
  }

  function listTools(principal: ToolPrincipal, surface: ToolSurface): AnyToolDescriptor[] {
    return [...catalog.values()]
      .filter(
        (tool) =>
          tool.surfaces.includes(surface) && principalHasCapabilities(principal, tool.capabilities)
      )
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  async function executeTool(options: ExecuteToolInput): Promise<ToolResult<unknown>> {
    const startedAt = performance.now();
    const tool = catalog.get(options.name);
    if (!tool) return toolError("NOT_FOUND", "Unknown tool");

    const ctx = options.ctx;
    const approvalId = options.approvalId ?? ctx.approvalId;
    const inputHash = digestToolInput(options.input);

    const audit = async (result: ToolResult<unknown>): Promise<ToolResult<unknown>> => {
      if (tool.readOnly) return result;
      try {
        await appendToolAudit({
          principal: ctx.principal,
          surface: ctx.surface,
          tool: tool.name,
          inputDigest: inputHash,
          status: result.status,
          errorCode: result.status === "error" ? result.error.code : undefined,
          requestId: ctx.requestId,
          approvalId,
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        });
      } catch (error) {
        // A mutation already happened; an audit write failure must not turn it into a tool failure.
        console.warn("[tools] audit write failed:", error);
      }
      return result;
    };

    if (!tool.surfaces.includes(ctx.surface)) {
      return audit(toolError("FORBIDDEN", "Tool is not available on this surface"));
    }
    if (!principalHasCapabilities(ctx.principal, tool.capabilities)) {
      return audit(toolError("FORBIDDEN", "Principal lacks a required capability"));
    }

    const parsed = tool.input.safeParse(options.input);
    if (!parsed.success) {
      return audit(toolError("VALIDATION", "Invalid tool input", validationDetails(parsed.error)));
    }
    const input = parsed.data;

    if (tool.readOnly) {
      try {
        return await tool.execute(ctx, input);
      } catch {
        return toolError("INTERNAL", "Tool execution failed");
      }
    }

    // MCP writes are pre-authorized by PAT scopes (ADR 0049); only interactive
    // surfaces create challenges.
    const requiresApproval = tool.approval === "required" && ctx.surface !== "mcp";
    if (requiresApproval && !approvalId) {
      const challenge = await createToolApproval({
        principal: ctx.principal,
        surface: ctx.surface,
        tool: tool.name,
        inputHash,
        input: options.input,
        summary: `${tool.title} requires confirmation`,
        preview: tool.preview ? tool.preview(input) : input,
      });
      return audit(approvalRequired(challenge));
    }

    let idempotencyId: string | undefined;
    if (options.clientRequestId) {
      const claim = await claimToolIdempotency({
        principal: ctx.principal,
        tool: tool.name,
        clientRequestId: options.clientRequestId,
      });
      if (claim.status === "replay") return audit(claim.result);
      if (claim.status === "in_flight") {
        return audit(toolError("CONFLICT", "The same request is already in progress"));
      }
      idempotencyId = claim.id;
    }

    let approved = false;
    if (requiresApproval && approvalId) {
      const claim = await claimToolApproval({
        id: approvalId,
        principal: ctx.principal,
        surface: ctx.surface,
        tool: tool.name,
        inputHash,
      });
      if (claim.status === "replay") {
        if (idempotencyId) await completeToolIdempotency(idempotencyId, claim.result);
        return audit(claim.result);
      }
      if (claim.status !== "claimed") {
        if (idempotencyId) await releaseToolIdempotency(idempotencyId);
        return claim.status === "used"
          ? audit(toolError("APPROVAL_USED", "This approval has already been used"))
          : audit(toolError("APPROVAL_EXPIRED", "This approval is invalid or has expired"));
      }
      approved = true;
    }

    const executionCtx: ToolExecutionContext = approved ? { ...ctx, approvalId } : ctx;
    let result: ToolResult<unknown>;
    try {
      result = await tool.execute(executionCtx, input);
    } catch {
      result = toolError("INTERNAL", "Tool execution failed");
    }

    if (approved && approvalId) await completeToolApproval(approvalId, result);
    if (idempotencyId) await completeToolIdempotency(idempotencyId, result);
    return audit(result);
  }

  return { registerTools, getTool: (name) => catalog.get(name), listTools, executeTool };
}

/** Default catalog consumed by every adapter. */
export const toolRegistry = createToolRegistry();

export function registerTools(...descriptors: AnyToolDescriptor[]): void {
  toolRegistry.registerTools(...descriptors);
}

export function getTool(name: string): AnyToolDescriptor | undefined {
  return toolRegistry.getTool(name);
}

export function listTools(principal: ToolPrincipal, surface: ToolSurface): AnyToolDescriptor[] {
  return toolRegistry.listTools(principal, surface);
}

export function executeTool(options: ExecuteToolInput): Promise<ToolResult<unknown>> {
  return toolRegistry.executeTool(options);
}
