import { describe, expect, test } from "bun:test";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import "@/server/tools/register";
import { ALL_TOOL_CAPABILITIES } from "../capabilities";
import type { ToolPrincipal } from "../types";
import { listMcpTools, registerMcpToolCatalog } from "./mcp";
import { createPiTools } from "./pi";

const readOnlyPat: ToolPrincipal = {
  kind: "pat",
  userId: "pat-1",
  scopes: ["content.read_public"],
};
const emptyPat: ToolPrincipal = { kind: "pat", userId: "pat-2", scopes: [] };

type RegisteredCall = {
  name: string;
  config: { description?: string; inputSchema?: unknown };
  handler: (args: unknown) => Promise<unknown>;
};

function fakeMcpServer() {
  const calls: RegisteredCall[] = [];
  const server = {
    registerTool(
      name: string,
      config: RegisteredCall["config"],
      handler: RegisteredCall["handler"]
    ) {
      calls.push({ name, config, handler });
      return {};
    },
  } as unknown as McpServer;
  return { calls, server };
}

const mcpResponseSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string() })),
  isError: z.boolean().optional(),
});

describe("MCP adapter", () => {
  test("lists only catalog tools covered by the PAT scopes", () => {
    expect(listMcpTools(readOnlyPat).map((tool) => tool.name)).toEqual([
      "comment.list",
      "media.list",
      "memo.get",
      "memo.list",
      "playbook.get",
      "playbook.list",
      "post.get",
      "post.list",
      "project.get",
      "project.list",
      "search.query",
      "tag.list",
    ]);
    expect(listMcpTools(emptyPat)).toEqual([]);
  });

  test("registers zod shapes and wraps errors as JSON text with isError", async () => {
    const { calls, server } = fakeMcpServer();
    const names = registerMcpToolCatalog(server, readOnlyPat);

    expect(names).toEqual([
      "comment.list",
      "media.list",
      "memo.get",
      "memo.list",
      "playbook.get",
      "playbook.list",
      "post.get",
      "post.list",
      "project.get",
      "project.list",
      "search.query",
      "tag.list",
    ]);
    expect(calls.map((call) => call.name)).toEqual(names);
    expect(calls[0].config.inputSchema).toBeDefined();

    const response = mcpResponseSchema.parse(await calls[0].handler({}));
    expect(response.isError).toBe(true);
    expect(response.content[0].type).toBe("text");
    expect(JSON.parse(response.content[0].text)).toMatchObject({
      status: "error",
      error: { code: "VALIDATION" },
    });
  });

  test("registers nothing without scopes", () => {
    const { calls, server } = fakeMcpServer();
    expect(registerMcpToolCatalog(server, emptyPat)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("Pi adapter", () => {
  test("maps authorized descriptors to defineTool entries with JSON Schema parameters", () => {
    const tools = createPiTools({
      kind: "reader",
      userId: "reader-1",
      scopes: ["content.read_public", "comment.create", "ai.invoke"],
    });

    expect(tools.map((tool) => tool.name)).toEqual([
      "ai.ask",
      "ai.rewrite",
      "ai.summarize",
      "ai.tag_suggest",
      "ai.translate",
      "comment.create",
      "comment.list",
      "media.list",
      "memo.get",
      "memo.list",
      "playbook.get",
      "playbook.list",
      "post.get",
      "post.list",
      "project.get",
      "project.list",
      "search.query",
      "tag.list",
    ]);
    for (const tool of tools) {
      expect(tool.parameters).toMatchObject({ type: "object" });
    }
    expect(tools.find((tool) => tool.name === "ai.ask")?.replay).toBe("safe");
    expect(tools.find((tool) => tool.name === "comment.create")?.replay).toBe("unsafe");
  });

  test("offers no tools to a principal without scopes", () => {
    expect(createPiTools(emptyPat)).toEqual([]);
  });

  test("offers writes only to administrators on the assistant surface", () => {
    const admin: ToolPrincipal = {
      kind: "admin",
      userId: "admin-1",
      scopes: [...ALL_TOOL_CAPABILITIES],
    };
    const reader = createPiTools({
      kind: "reader",
      userId: "reader-1",
      scopes: ["content.read_public", "comment.create", "ai.invoke"],
    }).map((tool) => tool.name);
    const administrator = createPiTools(admin).map((tool) => tool.name);

    expect(reader).toContain("search.query");
    expect(reader).toContain("post.get");
    expect(reader).not.toContain("post.publish");
    expect(reader).not.toContain("config.llm.update");
    expect(administrator).toEqual(expect.arrayContaining(["post.publish", "config.llm.update"]));
    expect(administrator).not.toContain("tools.list");
  });
});
