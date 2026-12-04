import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { initializeDB } from "@/lib/db";
import { getMcpAuthContext } from "./mcp-auth-context";
import { registerMcpToolCatalog } from "./tools/adapters/mcp";
import { principalFromMcpAuth } from "./tools/capabilities";

export interface McpWebTransport {
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
}

/**
 * Build one MCP server whose tools come exclusively from the shared catalog.
 * The catalog filters by the PAT scopes captured in the auth context, so no
 * transport-specific tool or permission code lives here.
 */
async function buildConnectedServer<TTransport>(nextTransport: TTransport) {
  await initializeDB(false);
  const server = new McpServer(
    { name: "blog-mcp-http", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );

  registerMcpToolCatalog(server, principalFromMcpAuth(getMcpAuthContext()));

  await server.connect(nextTransport as never);
  return { server, transport: nextTransport };
}

export async function createMcpWebTransport(): Promise<McpWebTransport> {
  return buildConnectedServer(
    new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() })
  );
}
