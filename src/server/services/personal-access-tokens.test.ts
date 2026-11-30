import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { personalAccessTokens, users } from "@/lib/schema";
import { parseStoredPatScopes } from "@/server/tools/capabilities";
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
  test("omitted scopes default to content.read", async () => {
    const created = await createPersonalAccessToken({ userId: "admin-1" });
    expect(created.record.scopes).toBe('["content.read"]');

    const resolved = await resolveUserByPersonalAccessToken(created.token);
    expect(resolved).not.toBeNull();
    expect(parseStoredPatScopes(resolved?.token.scopes)).toEqual(["content.read"]);
  });

  test("explicit scope arrays are stored verbatim", async () => {
    const created = await createPersonalAccessToken({
      userId: "admin-1",
      label: "writer",
      scopes: ["content.read", "content.write", "ai.invoke"],
    });
    expect(parseStoredPatScopes(created.record.scopes)).toEqual([
      "content.read",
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
        scopes: ["content.read", "admin"],
      })
    ).rejects.toThrow("Unknown tool capability");
    expect(await db.select().from(personalAccessTokens)).toHaveLength(0);
  });
});
