import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { initializeDB } from "@/lib/db";
import { ALL_TOOL_CAPABILITIES } from "@/server/tools/capabilities";
import { executeTool } from "@/server/tools/registry";
import type { AnyToolDescriptor, ToolExecutionContext, ToolResult } from "@/server/tools/types";
import { mediaTools } from "./media";
import "@/server/tools/register";

const environment = { ...process.env };
let root: string;

const admin: ToolExecutionContext = {
  principal: {
    kind: "admin",
    userId: "admin-1",
    scopes: [...ALL_TOOL_CAPABILITIES],
  },
  surface: "command",
  requestId: "req-media-admin",
};

const reader: ToolExecutionContext = {
  principal: { kind: "reader", userId: "reader-1", scopes: ["content.read_public"] },
  surface: "command",
  requestId: "req-media-reader",
};

function tool(name: string): AnyToolDescriptor {
  const found = mediaTools.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`Missing tool ${name}`);
  return found;
}

function data<T>(result: ToolResult<unknown>): T {
  if (result.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result.data as T;
}

// 1x1 transparent PNG.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "media-tools-"));
  process.env.MEDIA_UPLOAD_DIR = join(root, "uploads");
  process.env.DB_PATH = join(root, "db.sqlite");
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
});

describe("media tools", () => {
  test("uploads a validated image and lists the stable public reference", async () => {
    const uploaded = await tool("media.upload").execute(admin, {
      filename: "cover.png",
      content: PNG_BASE64,
      contentType: "image/png",
    });
    const result = data<{ filename: string; url: string; size: number; type: string }>(uploaded);
    expect(result.type).toBe("image/png");
    expect(result.url).toBe(`/uploads/images/${result.filename}`);
    expect(result.url).not.toContain(root);
    expect(result.size).toBeGreaterThan(0);

    const listed = await tool("media.list").execute(admin, { page: 1, limit: 10 });
    const items = data<{ items: Array<{ filename: string; url: string }> }>(listed).items;
    expect(items.map((item) => item.filename)).toContain(result.filename);
  });

  test("rejects unsupported types, invalid base64, and oversized media", async () => {
    const badType = await tool("media.upload").execute(admin, {
      filename: "cover.svg",
      content: PNG_BASE64,
      contentType: "image/svg+xml",
    });
    expect(badType).toMatchObject({ status: "error", error: { code: "VALIDATION" } });

    const badBase64 = await tool("media.upload").execute(admin, {
      filename: "cover.png",
      content: "not base64!",
      contentType: "image/png",
    });
    expect(badBase64).toMatchObject({ status: "error", error: { code: "VALIDATION" } });

    const oversized = await tool("media.upload").execute(admin, {
      filename: "large.png",
      content: Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64"),
      contentType: "image/png",
    });
    expect(oversized).toMatchObject({ status: "error", error: { code: "VALIDATION" } });
  });

  test("persists only the extension derived from the validated media type", async () => {
    const rejected = [
      { filename: "cover.svg", contentType: "image/png" },
      { filename: "cover.svg" },
      { filename: "cover.png", contentType: "image/gif" },
    ];
    for (const input of rejected) {
      const result = await tool("media.upload").execute(admin, { ...input, content: PNG_BASE64 });
      expect(result).toMatchObject({ status: "error", error: { code: "VALIDATION" } });
    }

    const directory = process.env.MEDIA_UPLOAD_DIR as string;
    expect(readdirSync(directory).filter((name) => name.endsWith(".svg"))).toEqual([]);

    const inferred = data<{ filename: string; type: string }>(
      await tool("media.upload").execute(admin, { filename: "photo.png", content: PNG_BASE64 })
    );
    expect(inferred.type).toBe("image/png");
    expect(inferred.filename).toMatch(/^\d+-[0-9a-f-]+\.png$/u);

    const declared = data<{ filename: string; type: string }>(
      await tool("media.upload").execute(admin, {
        filename: "diagram.jpeg",
        content: PNG_BASE64,
        contentType: "image/jpg",
      })
    );
    expect(declared.type).toBe("image/jpeg");
    expect(declared.filename).toMatch(/\.jpg$/u);
  });

  test("lists image files while skipping non-image leftovers", async () => {
    const directory = process.env.MEDIA_UPLOAD_DIR as string;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "legacy.svg"), "<svg/>");
    writeFileSync(join(directory, "notes.txt"), "text");

    const listed = data<{ items: Array<{ filename: string; type: string }> }>(
      await tool("media.list").execute(admin, { page: 1, limit: 100 })
    );
    const names = listed.items.map((item) => item.filename);
    expect(names.length).toBeGreaterThan(0);
    expect(names).not.toContain("legacy.svg");
    expect(names).not.toContain("notes.txt");
    expect(listed.items.every((item) => item.type.startsWith("image/"))).toBe(true);
  });

  test("readers cannot upload media", async () => {
    await expect(
      executeTool({
        name: "media.upload",
        input: { filename: "cover.png", content: PNG_BASE64, contentType: "image/png" },
        ctx: { ...reader, surface: "mcp" },
      })
    ).resolves.toMatchObject({ status: "error", error: { code: "FORBIDDEN" } });
  });

  test("media tools expose no delete", () => {
    expect(mediaTools.map((candidate) => candidate.name)).toEqual(["media.upload", "media.list"]);
  });
});
