import { describe, expect, test } from "bun:test";
import type { FrontendPrincipal } from "@/lib/assistant-contracts";
import type { Context } from "@/server/context";
import {
  ALL_TOOL_CAPABILITIES,
  PAT_DEFAULT_SCOPES,
  parsePatScopes,
  parseStoredPatScopes,
  principalFromFrontend,
  principalFromMcpAuth,
  principalFromTrpcContext,
  principalHasCapabilities,
  principalKey,
} from "./capabilities";

function frontend(overrides: Partial<FrontendPrincipal>): FrontendPrincipal {
  return {
    id: "frontend-1",
    kind: "reader",
    isAdmin: false,
    displayName: "Reader",
    email: "reader@example.com",
    avatarUrl: "/avatar.png",
    profileUrl: null,
    adminUserId: null,
    readerId: "reader-1",
    github: null,
    ...overrides,
  };
}

describe("personal access token scopes", () => {
  test("omitted scopes default to read-only while an explicit empty list stays empty", () => {
    expect(parsePatScopes(undefined)).toEqual(["content.read"]);
    expect(parsePatScopes(null)).toEqual([...PAT_DEFAULT_SCOPES]);
    expect(parsePatScopes([])).toEqual([]);
    expect(parsePatScopes(["content.read", "ai.invoke", "content.read"])).toEqual([
      "content.read",
      "ai.invoke",
    ]);
  });

  test("unknown or non-array scopes are rejected", () => {
    expect(() => parsePatScopes(["content.read", "admin"])).toThrow("Unknown tool capability");
    expect(() => parsePatScopes("content.read")).toThrow("must be an array");
  });

  test("stored values fall back to read-only when legacy or corrupt", () => {
    expect(parseStoredPatScopes(null)).toEqual(["content.read"]);
    expect(parseStoredPatScopes("not-json")).toEqual(["content.read"]);
    expect(parseStoredPatScopes('{"scopes":[]}')).toEqual(["content.read"]);
    expect(parseStoredPatScopes("[]")).toEqual([]);
    expect(parseStoredPatScopes('["content.read","unknown"]')).toEqual(["content.read"]);
  });
});

describe("principal construction", () => {
  test("frontend admin receives every capability and readers receive the reader set", () => {
    const admin = principalFromFrontend(
      frontend({ kind: "admin", isAdmin: true, adminUserId: "admin-1" })
    );
    expect(admin?.kind).toBe("admin");
    expect(admin?.userId).toBe("admin-1");
    expect(admin?.scopes).toEqual([...ALL_TOOL_CAPABILITIES]);

    const reader = principalFromFrontend(frontend({}));
    expect(reader?.kind).toBe("reader");
    expect(reader?.userId).toBe("reader-1");
    expect(reader?.scopes).toEqual(["content.read", "comment.create", "ai.invoke"]);
  });

  test("a missing frontend principal yields no principal even for a backend admin", () => {
    expect(principalFromFrontend(null)).toBeNull();
    const context = {
      req: new Request("http://localhost/api/trpc"),
      resHeaders: new Headers(),
      isAdmin: true,
    } satisfies Context;
    expect(principalFromTrpcContext(context)).toBeNull();
  });

  test("MCP auth maps to a PAT principal with only the token scopes", () => {
    const pat = principalFromMcpAuth({
      isAdmin: true,
      userId: "admin-1",
      userEmail: "admin@example.com",
      scopes: ["content.read"],
    });
    expect(pat).toEqual({
      kind: "pat",
      userId: "admin-1",
      email: "admin@example.com",
      scopes: ["content.read"],
    });
    expect(principalFromMcpAuth({ isAdmin: false }).scopes).toEqual([]);
  });
});

describe("capability checks", () => {
  test("admins bypass listings but other principals must hold every capability", () => {
    const admin = principalFromFrontend(
      frontend({ kind: "admin", isAdmin: true, adminUserId: "admin-1" })
    );
    const reader = principalFromFrontend(frontend({}));
    const pat = principalFromMcpAuth({ isAdmin: false, userId: "pat-1", scopes: ["content.read"] });

    if (!admin || !reader) throw new Error("principals must exist");

    expect(principalHasCapabilities(admin, ["config.write"])).toBe(true);
    expect(principalHasCapabilities(reader, ["content.read"])).toBe(true);
    expect(principalHasCapabilities(reader, ["content.publish"])).toBe(false);
    expect(principalHasCapabilities(pat, ["content.read"])).toBe(true);
    expect(principalHasCapabilities(pat, ["content.read", "ai.invoke"])).toBe(false);
  });

  test("principal keys bind kind and stable identity", () => {
    const pat = principalFromMcpAuth({ isAdmin: false, userId: "user-1", scopes: [] });
    expect(principalKey(pat)).toBe("pat:user-1");
    expect(principalKey({ kind: "reader", email: "reader@example.com", scopes: [] })).toBe(
      "reader:reader@example.com"
    );
  });
});
