import { describe, expect, test } from "bun:test";
import {
  ContentRevisionError,
  normalizeContentRevisionReason,
} from "@/server/services/content-revision-service";
import { contentTools } from "./register/content";
import { playbookTools } from "./register/playbook";
import { contentRevisionToolCode, revisionActor } from "./revision";
import type { ToolExecutionContext, ToolPrincipal } from "./types";

const pat: ToolPrincipal = {
  kind: "pat",
  userId: "pat-1",
  scopes: ["content.write", "content.publish", "content.history"],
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
    expect(revisionActor(context("admin"), "memo.update", undefined).reason).toBeNull();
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
});
