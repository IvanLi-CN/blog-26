import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import "@/server/tools/register";
import { executeTool, listTools } from "../registry";
import type { ToolPrincipal } from "../types";
import { toolResultContent } from "./envelope";

/** Tools visible to an MCP client: catalog entries enabled for MCP and covered by PAT scopes. */
export function listMcpTools(principal: ToolPrincipal) {
  return listTools(principal, "mcp");
}

/**
 * Register the catalog on an MCP server. Tool input schemas stay in zod shape
 * form; results keep the shared envelope as JSON text.
 */
export function registerMcpToolCatalog(server: McpServer, principal: ToolPrincipal): string[] {
  const tools = listMcpTools(principal);
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.input.shape },
      async (args) => {
        const result = await executeTool({
          name: tool.name,
          input: args,
          ctx: { principal, surface: "mcp", requestId: randomUUID() },
        });
        return toolResultContent(result);
      }
    );
  }
  return tools.map((tool) => tool.name);
}
