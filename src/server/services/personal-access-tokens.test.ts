import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { personalAccessTokens, users } from "@/lib/schema";
import type { Context } from "@/server/context";
import { adminPersonalAccessTokensRouter } from "@/server/routers/admin/personal-access-tokens";
import { parsePatScopes, parseStoredPatScopes } from "@/server/tools/capabilities";
import {
  createPersonalAccessToken,
  resolveUserByPersonalAccessToken,
} from "./personal-access-tokens";

const environment = { ...process.env };
let root: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "pat-scopes-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(personalAccessTokens);
  await db.delete(users);
  await db.insert(users).values({
    id: "admin-1",
    email: "admin@example.com",
    name: "Admin",
    createdAt: Date.now(),
  });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(process.env, environment);
});

describe("personal access token scopes", () => {
  test("omitted scopes default to content.read_public", async () => {
    const created = await createPersonalAccessToken({ userId: "admin-1" });
    expect(created.record.scopes).toBe('["content.read_public"]');

    const resolved = await resolveUserByPersonalAccessToken(created.token);
    expect(resolved).not.toBeNull();
    expect(parseStoredPatScopes(resolved?.token.scopes)).toEqual(["content.read_public"]);
  });

  test("explicit scope arrays are stored verbatim", async () => {
    const created = await createPersonalAccessToken({
      userId: "admin-1",
      label: "writer",
      scopes: ["content.read_public", "content.read_private", "content.write", "ai.invoke"],
    });
    expect(parseStoredPatScopes(created.record.scopes)).toEqual([
      "content.read_public",
      "content.read_private",
      "content.write",
      "ai.invoke",
    ]);
  });

  test("an explicit empty scope list grants nothing", async () => {
    const created = await createPersonalAccessToken({ userId: "admin-1", scopes: [] });
    expect(created.record.scopes).toBe("[]");
    expect(parseStoredPatScopes(created.record.scopes)).toEqual([]);
  });

  test("unknown scopes are rejected before a token is created", async () => {
    await expect(
      createPersonalAccessToken({
        userId: "admin-1",
        // @ts-expect-error runtime validation of a scope the type system excludes
        scopes: ["content.read_public", "admin"],
      })
    ).rejects.toThrow("Unknown tool capability");
    expect(await db.select().from(personalAccessTokens)).toHaveLength(0);
  });

  test("duplicate scopes are normalized and an omitted value stays the read-only default", async () => {
    expect(parsePatScopes(undefined)).toEqual(["content.read_public"]);
    expect(parsePatScopes(["content.read_public", "content.read_public", "ai.invoke"])).toEqual([
      "content.read_public",
      "ai.invoke",
    ]);
    expect(() => parsePatScopes("content.read_public")).toThrow("must be an array");
  });

  test("prerequisite-free write scopes are rejected before a token is created", async () => {
    await expect(
      createPersonalAccessToken({
        userId: "admin-1",
        scopes: ["content.read_public", "content.write"],
      })
    ).rejects.toThrow("require prerequisites");
    expect(await db.select().from(personalAccessTokens)).toHaveLength(0);
  });

  test("the admin API defaults to content.read_public and validates selected scopes", async () => {
    const caller = adminPersonalAccessTokensRouter.createCaller({
      req: new Request("http://localhost/api/trpc"),
      resHeaders: new Headers(),
      user: { id: "admin-1", nickname: "Admin", email: "admin@example.com" },
      isAdmin: true,
      clientAddress: "127.0.0.1",
    } satisfies Context);

    const defaulted = await caller.create({ label: "default" });
    expect(defaulted.record.scopes).toEqual(["content.read_public"]);

    const selected = await caller.create({
      label: "writer",
      scopes: ["content.read_public", "content.read_private", "content.write", "ai.invoke"],
    });
    expect(selected.record.scopes).toEqual([
      "content.read_public",
      "content.read_private",
      "content.write",
      "ai.invoke",
    ]);

    const listed = await caller.list({});
    expect(listed.every((row) => Array.isArray(row.token.scopes))).toBe(true);

    await expect(
      caller.create({
        label: "invalid",
        // @ts-expect-error runtime rejection of a capability the schema excludes
        scopes: ["content.read_public", "admin"],
      })
    ).rejects.toThrow();

    await expect(
      caller.create({
        label: "missing-prerequisite",
        scopes: ["content.read_public", "content.write"],
      })
    ).rejects.toThrow("缺少前置权限");
  });

  test("the admin API updates scopes and label without rotating the token", async () => {
    const caller = adminPersonalAccessTokensRouter.createCaller({
      req: new Request("http://localhost/api/trpc"),
      resHeaders: new Headers(),
      user: { id: "admin-1", nickname: "Admin", email: "admin@example.com" },
      isAdmin: true,
      clientAddress: "127.0.0.1",
    } satisfies Context);

    const created = await caller.create({
      label: "before",
      scopes: ["content.read_public"],
    });

    const updated = await caller.update({
      tokenId: created.record.id,
      label: "after",
      scopes: ["content.read_public", "content.read_private", "content.publish"],
    });

    expect(updated.record.label).toBe("after");
    expect(updated.record.scopes).toEqual([
      "content.read_public",
      "content.read_private",
      "content.publish",
    ]);

    const resolved = await resolveUserByPersonalAccessToken(created.token);
    expect(parseStoredPatScopes(resolved?.token.scopes)).toEqual([
      "content.read_public",
      "content.read_private",
      "content.publish",
    ]);

    await expect(
      caller.update({
        tokenId: created.record.id,
        scopes: ["content.read_public", "content.publish"],
      })
    ).rejects.toThrow("缺少前置权限");

    await expect(
      caller.update({
        tokenId: "00000000-0000-4000-8000-000000000000",
        label: "missing",
        scopes: ["content.read_public"],
      })
    ).rejects.toThrow("令牌不存在");
  });

  test("revocation is idempotent and accepts opaque token ids", async () => {
    const caller = adminPersonalAccessTokensRouter.createCaller({
      req: new Request("http://localhost/api/trpc"),
      resHeaders: new Headers(),
      user: { id: "admin-1", nickname: "Admin", email: "admin@example.com" },
      isAdmin: true,
      clientAddress: "127.0.0.1",
    } satisfies Context);

    const now = Date.now();
    await db.insert(personalAccessTokens).values({
      id: "mcp-e2e-admin-token",
      userId: "admin-1",
      label: "seed",
      tokenHash: "seed-hash",
      scopes: '["content.read_public"]',
      createdAt: now,
      updatedAt: now,
      revokedAt: null,
      lastUsedAt: null,
    });

    const updated = await caller.update({
      tokenId: "mcp-e2e-admin-token",
      label: "edited",
      scopes: ["content.read_public", "content.read_private", "content.publish"],
    });
    expect(updated.record.label).toBe("edited");

    const first = await caller.revoke({ tokenId: "mcp-e2e-admin-token" });
    expect(first).toEqual({ success: true });
    const afterFirst = await db
      .select()
      .from(personalAccessTokens)
      .where(eq(personalAccessTokens.id, "mcp-e2e-admin-token"))
      .get();
    expect(afterFirst?.revokedAt).not.toBeNull();

    const second = await caller.revoke({ tokenId: "mcp-e2e-admin-token" });
    expect(second).toEqual({ success: true });
    const afterSecond = await db
      .select()
      .from(personalAccessTokens)
      .where(eq(personalAccessTokens.id, "mcp-e2e-admin-token"))
      .get();
    expect(afterSecond?.revokedAt).toBe(afterFirst?.revokedAt);

    await expect(caller.revoke({ tokenId: "missing-token" })).rejects.toThrow("令牌不存在");
  });
});
