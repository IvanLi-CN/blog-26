import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { CommandToolDescriptor } from "@/lib/command/contracts";
import type { Context } from "@/server/context";
import { principalFromTrpcContext } from "@/server/tools/capabilities";
import { executeTool, listTools } from "@/server/tools/registry";
import "@/server/tools/register";
import { createTRPCRouter, publicProcedure } from "../trpc";

const executeInput = z
  .object({
    name: z.string().min(1).max(120),
    input: z.unknown(),
    approvalId: z.string().uuid().optional(),
    clientRequestId: z.string().min(1).max(200).optional(),
  })
  .strict();

function requireCommandPrincipal(ctx: Context) {
  const principal = principalFromTrpcContext(ctx);
  if (!principal) {
    // The backend administrator flag alone is not a frontend identity.
    throw new TRPCError({ code: "FORBIDDEN", message: "Frontend session required" });
  }
  return principal;
}

export const toolsRouter = createTRPCRouter({
  list: publicProcedure.query(({ ctx }) => {
    const principal = requireCommandPrincipal(ctx);
    const tools: CommandToolDescriptor[] = listTools(principal, "command").map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputJsonSchema: z.toJSONSchema(tool.input),
      capabilities: tool.capabilities,
      approval: tool.approval,
      readOnly: tool.readOnly,
    }));
    return tools;
  }),

  execute: publicProcedure.input(executeInput).mutation(async ({ ctx, input }) => {
    const principal = requireCommandPrincipal(ctx);
    return executeTool({
      name: input.name,
      input: input.input,
      ctx: {
        principal,
        surface: "command",
        requestId: randomUUID(),
        approvalId: input.approvalId,
      },
      approvalId: input.approvalId,
      clientRequestId: input.clientRequestId,
    });
  }),
});
