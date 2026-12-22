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
    {
      capabilities: { tools: {} },
      instructions:
        "Playbook tags live in metadata only. Topic tags go in frontmatter.catalog_categories; project tags go in record.insights.tags. Never write a `- Tags:` line in the project body; the `## Taxonomy` section explains the rationale only. The shared tag set is read-only and derived from site content; tag suggestions must come from existing tags and must not invent new ones.",
    }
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
