import { describe, expect, test } from "bun:test";
import type { FrontendPrincipal } from "@/lib/assistant-contracts";
import type { Context } from "@/server/context";
import {
  ALL_TOOL_CAPABILITIES,
  PAT_DEFAULT_SCOPES,
  PatScopeValidationError,
  parsePatScopes,
  parseStoredPatScopes,
  principalCanReadPrivate,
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
    expect(parsePatScopes(undefined)).toEqual(["content.read_public"]);
    expect(parsePatScopes(null)).toEqual([...PAT_DEFAULT_SCOPES]);
    expect(parsePatScopes([])).toEqual([]);
    expect(parsePatScopes(["content.read_public", "ai.invoke", "content.read_public"])).toEqual([
      "content.read_public",
      "ai.invoke",
    ]);
  });

  test("unknown or non-array scopes are rejected", () => {
    expect(() => parsePatScopes(["content.read_public", "admin"])).toThrow(
      "Unknown tool capability"
    );
    expect(() => parsePatScopes(["content.read"])).toThrow("Unknown tool capability");
    expect(() => parsePatScopes("content.read_public")).toThrow("must be an array");
  });

  test("capability prerequisites are enforced when parsing PAT scopes", () => {
    expect(() => parsePatScopes(["content.read_private"])).toThrow(PatScopeValidationError);
    expect(() => parsePatScopes(["content.write"])).toThrow(PatScopeValidationError);
    expect(() => parsePatScopes(["content.publish"])).toThrow(PatScopeValidationError);
    expect(() => parsePatScopes(["content.history"])).toThrow(PatScopeValidationError);
    expect(
      parsePatScopes(["content.read_public", "content.read_private", "content.write"])
    ).toEqual(["content.read_public", "content.read_private", "content.write"]);
  });

  test("stored values fall back to read-only when legacy or corrupt", () => {
    expect(parseStoredPatScopes(null)).toEqual(["content.read_public"]);
    expect(parseStoredPatScopes("not-json")).toEqual(["content.read_public"]);
    expect(parseStoredPatScopes('{"scopes":[]}')).toEqual(["content.read_public"]);
    expect(parseStoredPatScopes("[]")).toEqual([]);
    expect(parseStoredPatScopes('["content.read","unknown"]')).toEqual(["content.read_public"]);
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
    expect(reader?.scopes).toEqual(["content.read_public", "comment.create", "ai.invoke"]);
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
      scopes: ["content.read_public"],
    });
    expect(pat).toEqual({
      kind: "pat",
      userId: "admin-1",
      email: "admin@example.com",
      scopes: ["content.read_public"],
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
    const pat = principalFromMcpAuth({
      isAdmin: false,
      userId: "pat-1",
      scopes: ["content.read_public"],
    });

    if (!admin || !reader) throw new Error("principals must exist");

    expect(principalHasCapabilities(admin, ["config.write"])).toBe(true);
    expect(principalHasCapabilities(reader, ["content.read_public"])).toBe(true);
    expect(principalHasCapabilities(reader, ["content.read_private"])).toBe(false);
    expect(principalHasCapabilities(reader, ["content.publish"])).toBe(false);
    expect(principalHasCapabilities(pat, ["content.read_public"])).toBe(true);
    expect(principalHasCapabilities(pat, ["content.read_public", "ai.invoke"])).toBe(false);
  });

  test("content write, publish and history require the private read chain", () => {
    const readOnly = principalFromMcpAuth({
      isAdmin: false,
      userId: "pat-read",
      scopes: ["content.read_public"],
    });
    const legacyWriter = principalFromMcpAuth({
      isAdmin: false,
      userId: "pat-legacy",
      scopes: ["content.read_public", "content.write"],
    });
    const privateReader = principalFromMcpAuth({
      isAdmin: false,
      userId: "pat-private",
      scopes: ["content.read_public", "content.read_private"],
    });
    const writer = principalFromMcpAuth({
      isAdmin: false,
      userId: "pat-writer",
      scopes: ["content.read_public", "content.read_private", "content.write"],
    });
    const legacyPublisher = principalFromMcpAuth({
      isAdmin: false,
      userId: "pat-legacy-publisher",
      scopes: ["content.read_public", "content.publish"],
    });
    const publisher = principalFromMcpAuth({
      isAdmin: false,
      userId: "pat-publisher",
      scopes: ["content.read_public", "content.read_private", "content.publish"],
    });
    const legacyHistoryReader = principalFromMcpAuth({
      isAdmin: false,
      userId: "pat-legacy-history",
      scopes: ["content.read_public", "content.history"],
    });
    const historyReader = principalFromMcpAuth({
      isAdmin: false,
      userId: "pat-history",
      scopes: ["content.read_public", "content.read_private", "content.history"],
    });
    const orphanPrivate = principalFromMcpAuth({
      isAdmin: false,
      userId: "pat-orphan",
      scopes: ["content.read_private"],
    });

    expect(principalCanReadPrivate(readOnly)).toBe(false);
    expect(principalCanReadPrivate(privateReader)).toBe(true);
    expect(principalCanReadPrivate(orphanPrivate)).toBe(false);
    expect(principalHasCapabilities(legacyWriter, ["content.write"])).toBe(false);
    expect(principalHasCapabilities(writer, ["content.write"])).toBe(true);
    expect(principalHasCapabilities(legacyWriter, ["content.publish"])).toBe(false);
    expect(principalHasCapabilities(writer, ["content.publish"])).toBe(false);
    expect(principalHasCapabilities(legacyPublisher, ["content.publish"])).toBe(false);
    expect(principalHasCapabilities(publisher, ["content.publish"])).toBe(true);
    expect(principalHasCapabilities(legacyHistoryReader, ["content.history"])).toBe(false);
    expect(principalHasCapabilities(historyReader, ["content.history"])).toBe(true);
  });

  test("principal keys bind kind and stable identity", () => {
    const pat = principalFromMcpAuth({ isAdmin: false, userId: "user-1", scopes: [] });
    expect(principalKey(pat)).toBe("pat:user-1");
    expect(principalKey({ kind: "reader", email: "reader@example.com", scopes: [] })).toBe(
      "reader:reader@example.com"
    );
  });
});
