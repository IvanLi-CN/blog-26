import { describe, expect, test } from "bun:test";
import {
  ContentRevisionError,
  normalizeContentRevisionReason,
} from "@/server/services/content-revision-service";
import { contentTools } from "./register/content";
import { playbookTools } from "./register/playbook";
import { executeTool, getTool } from "./registry";
import { contentRevisionToolCode, revisionActor } from "./revision";
import type { ToolExecutionContext, ToolPrincipal } from "./types";
import "@/server/tools/register";

const pat: ToolPrincipal = {
  kind: "pat",
  userId: "pat-1",
  scopes: [
    "content.read_public",
    "content.read_private",
    "content.write",
    "content.publish",
    "content.history",
  ],
};

function context(surface: ToolExecutionContext["surface"]): ToolExecutionContext {
  return { principal: pat, surface, requestId: "req-test" };
}

describe("content revision attribution", () => {
  test("rejects a missing reason on the MCP surface", () => {
    expect(() => revisionActor(context("mcp"), "post.update", undefined)).toThrow(
      ContentRevisionError
    );
    expect(() => revisionActor(context("mcp"), "post.update", "   ")).toThrow(ContentRevisionError);
    expect(revisionActor(context("mcp"), "post.update", " 修正正文 ").reason).toBe("修正正文");
  });

  test("leaves the reason empty on other surfaces", () => {
    // Admin writes never reach the tool layer; command is the interactive surface here.
    expect(revisionActor(context("command"), "memo.update", undefined).reason).toBeNull();
    expect(normalizeContentRevisionReason("assistant", undefined)).toBeNull();
  });

  test("maps integrity failures to an internal tool error", () => {
    expect(contentRevisionToolCode("INTEGRITY")).toBe("INTERNAL");
    expect(contentRevisionToolCode("NOT_FOUND")).toBe("NOT_FOUND");
  });

  test("content and Playbook mutations refuse an MCP call without a reason", async () => {
    const postCreate = contentTools.find((tool) => tool.name === "post.create");
    const playbookCreate = playbookTools.find((tool) => tool.name === "playbook.create_draft");
    if (!postCreate?.execute || !playbookCreate?.execute)
      throw new Error("mutating tools are missing");

    const post = await postCreate.execute(context("mcp"), { body: "content" });
    expect(post.status).toBe("error");
    if (post.status === "error") expect(post.error.code).toBe("VALIDATION");

    const playbook = await playbookCreate.execute(context("mcp"), {
      kind: "topic",
      slug: "ai-coding",
      body: "# Topic",
    });
    expect(playbook.status).toBe("error");
    if (playbook.status === "error") expect(playbook.error.code).toBe("VALIDATION");
  });

  test("every mutating family refuses an MCP call without a reason", async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["post.create", { body: "body" }],
      ["post.update", { slug: "missing-post", body: "body" }],
      ["post.publish", { slug: "missing-post" }],
      ["memo.create", { body: "body" }],
      ["memo.update", { slug: "missing-memo", body: "body" }],
      ["project.create", { body: "body" }],
      ["project.update", { slug: "missing-project", body: "body" }],
    ];
    for (const [name, input] of cases) {
      const tool = getTool(name);
      if (!tool?.execute) throw new Error(`${name} is not registered`);
      const result = await executeTool({
        name,
        input,
        ctx: context("mcp"),
        clientRequestId: undefined,
      });
      expect({ name, status: result.status }).toEqual({ name, status: "error" });
      if (result.status === "error") {
        // A missing reason must be the failure, not an unrelated input error.
        expect({ name, code: result.error.code }).toEqual({ name, code: "VALIDATION" });
        expect(result.error.message).toContain("reason");
      }
    }
  });

  test("revision reads are read-only, mcp-only and scoped to content.history", async () => {
    for (const name of ["revision.list", "revision.get"]) {
      const tool = getTool(name);
      if (!tool) throw new Error(`${name} is not registered`);
      expect(tool.capabilities).toEqual(["content.history"]);
      expect(tool.readOnly).toBe(true);
      expect(tool.approval).toBe("none");
      expect(tool.surfaces).toEqual(["mcp"]);
    }

    const withoutHistory: ToolPrincipal = {
      kind: "pat",
      userId: "pat-2",
      scopes: ["content.read_public"],
    };
    const denied = await executeTool({
      name: "revision.list",
      input: { limit: 1 },
      ctx: { principal: withoutHistory, surface: "mcp", requestId: "req-deny" },
      clientRequestId: undefined,
    });
    expect(denied.status).toBe("error");
    if (denied.status === "error") expect(denied.error.code).toBe("FORBIDDEN");

    const legacyHistory: ToolPrincipal = {
      kind: "pat",
      userId: "pat-legacy-history",
      scopes: ["content.read_public", "content.history"],
    };
    const prerequisiteDenied = await executeTool({
      name: "revision.list",
      input: { limit: 1 },
      ctx: { principal: legacyHistory, surface: "mcp", requestId: "req-legacy" },
      clientRequestId: undefined,
    });
    expect(prerequisiteDenied.status).toBe("error");
    if (prerequisiteDenied.status === "error")
      expect(prerequisiteDenied.error.code).toBe("FORBIDDEN");
  });
});
