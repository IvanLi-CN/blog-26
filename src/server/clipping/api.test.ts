import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import matter from "gray-matter";
import { ASSISTANT_DISCUSSION_MIGRATION_ID } from "@/lib/assistant-discussion-migration";
import { createAssistantStorage } from "@/lib/assistant-storage";
import { db, initializeDB } from "@/lib/db";
import {
  assistantMigrationState,
  frontendSessions,
  frontendUsers,
  memoClippings,
  posts,
  searchOutbox,
  sessions,
  siteFeatureSettings,
  users,
} from "@/lib/schema";
import { buildPublicSnapshot, writePublicSnapshot } from "@/public-site/snapshot";
import { createAssistantRuntimeForTest } from "@/server/assistant/runtime";
import { AssistantServiceError, createAssistantServiceForTest } from "@/server/assistant/service";
import type { TRPCContext } from "@/server/context";
import { memosRouter } from "@/server/routers/memos";
import { handlePublicApiRequest } from "../public-api/router";
import { handleClippingRequest, handleClippingResourceRequest } from "./api";
import { ClippingService } from "./service";
import {
  attachClippingReference,
  ClippingStore,
  clippingManifestSchema,
  clippingVersionSchema,
} from "./store";

let root: string;
let store: ClippingStore;
const id = "Memos/clip.md";
const body = "https://article.example/one\n\n备注\n\n#剪藏";
const fm: Record<string, unknown> = { public: true, tags: ["剪藏"] };
const prior = { ...process.env };
let clippingId: string;
const versionId = randomUUID();
const frontendToken = "clipping-frontend-session-token";
const backendAdminToken = "clipping-backend-admin-session-token";
const resourceFilename = `${createHash("sha256").update("captured image").digest("hex")}.png`;
const sourceContent = `# Article\n\nSource.\n\n![Asset](./assets/${resourceFilename})`;
let raw: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "clipping-api-"));
  process.env.DB_PATH = join(root, "app.sqlite");
  process.env.LOCAL_CONTENT_BASE_PATH = join(root, "authored");
  process.env.CLIPPING_CONTENT_BASE_PATH = join(root, "materials");
  process.env.ADMIN_EMAIL = "admin@example.com";
  await mkdir(join(root, "authored", "Memos"), { recursive: true });
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
  await db.insert(users).values({
    id: "clipping-backend-admin",
    email: "admin@example.com",
    name: "Clipping Admin",
    createdAt: Date.now(),
  });
  await db.insert(sessions).values({
    id: backendAdminToken,
    userId: "clipping-backend-admin",
    deviceInfo: null,
    ipAddress: null,
    expiresAt: Date.now() + 60_000,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    isActive: true,
  });
  await db.insert(frontendUsers).values({
    id: "clipping-frontend-user",
    adminUserId: null,
    isAdmin: false,
    displayName: "Clipping Reader",
    email: "reader@example.com",
    avatarUrl: "/site-assets/default-avatar.svg",
    profileUrl: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  await db.insert(frontendSessions).values({
    id: "clipping-frontend-session",
    frontendUserId: "clipping-frontend-user",
    authSource: "github",
    tokenHash: createHash("sha256").update(frontendToken).digest("hex"),
    expiresAt: Date.now() + 60_000,
    createdAt: Date.now(),
    revokedAt: null,
  });
  await attachClippingReference(body, fm, "creator", id);
  clippingId = (fm.clipping as { id: string }).id;
  raw = matter.stringify(body, fm);
  await writeFile(join(root, "authored", id), raw);
  await db.insert(posts).values({
    id,
    slug: "clip",
    type: "memo",
    title: "",
    body,
    filePath: id,
    public: true,
    draft: false,
    publishDate: Date.now(),
    source: "local",
    dataSource: "local",
    tags: '["剪藏"]',
    metadata: JSON.stringify(fm),
    contentHash: createHash("sha256").update(body).digest("hex"),
  });
  store = new ClippingStore();
  await store.save(
    clippingManifestSchema.parse({
      schemaVersion: 1,
      id: clippingId,
      memoId: id,
      creatorId: "creator",
      revision: 1,
      enabled: true,
      targetUrl: "https://article.example/one",
      conversationId: "private-conversation",
      previousConversations: [],
      currentVersionId: versionId,
      activeVersionId: versionId,
      versions: [
        clippingVersionSchema.parse({
          id: versionId,
          revision: 1,
          targetUrl: "https://article.example/one",
          createdAt: Date.now(),
          status: "completed",
          summaryState: "completed",
          translationState: "completed",
          sourceHash: createHash("sha256").update(sourceContent).digest("hex"),
          pageTitle: "Article",
        }),
      ],
    })
  );
  await store.writeResource(
    clippingId,
    versionId,
    `assets/${resourceFilename}`,
    Buffer.from("captured image")
  );
  const stored = await store.manifest(clippingId);
  if (!stored) throw new Error("Fixture manifest is missing");
  const storedVersion = stored.versions.find((version) => version.id === versionId);
  if (!storedVersion) throw new Error("Fixture version is missing");
  storedVersion.resourcesCaptured = true;
  storedVersion.resources = [
    {
      id: createHash("sha256").update("captured image").digest("hex"),
      originalUrl: "https://article.example/image.png",
      finalUrl: "https://cdn.example/image.png",
      path: `assets/${resourceFilename}`,
      mimeType: "image/png",
      bytes: "captured image".length,
      status: "captured",
      error: null,
    },
  ];
  await store.save(stored);
  for (const [artifact, content] of Object.entries({
    source: sourceContent,
    summary: "摘要。",
    translation: "# 文章\n\n正文。",
  }))
    await store.write(
      clippingId,
      versionId,
      artifact as "source" | "summary" | "translation",
      content
    );
});
afterAll(async () => {
  for (const key of [
    "DB_PATH",
    "LOCAL_CONTENT_BASE_PATH",
    "CLIPPING_CONTENT_BASE_PATH",
    "ADMIN_EMAIL",
  ]) {
    if (prior[key] === undefined) delete process.env[key];
    else process.env[key] = prior[key];
  }
  await rm(root, { recursive: true, force: true });
});
function context(actor: "admin" | "creator" | "other" | "guest"): TRPCContext {
  return {
    req: new Request("http://localhost"),
    resHeaders: new Headers(),
    isAdmin: actor === "admin",
    ...(actor === "guest"
      ? {}
      : { user: { id: actor, nickname: actor, email: `${actor}@example.com` } }),
  };
}
async function request(operation: string, actor: Parameters<typeof context>[0]) {
  return handleClippingRequest(
    new Request(
      `http://localhost/api/public/memos/clip/clipping/${operation}`,
      operation === "reprocess"
        ? {
            method: "POST",
            headers: { origin: "http://localhost", "content-type": "application/json" },
            body: "{}",
          }
        : undefined
    ),
    "clip",
    operation,
    context(actor)
  );
}
function frontendRequest(operation: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", `frontend_session_id=${frontendToken}`);
  return handleClippingRequest(
    new Request(`http://localhost/api/public/memos/clip/clipping/${operation}`, {
      ...init,
      headers,
    }),
    "clip",
    operation,
    context("guest")
  );
}

function backendAdminRequest(operation: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", `session_id=${backendAdminToken}`);
  return handleClippingRequest(
    new Request(`http://localhost/api/public/memos/clip/clipping/${operation}`, {
      ...init,
      headers,
    }),
    "clip",
    operation,
    context("guest")
  );
}

test("reprocess rejects cross-origin cookie mutations", async () => {
  await expect(
    handleClippingRequest(
      new Request("http://localhost/api/public/memos/clip/clipping/reprocess", {
        method: "POST",
        headers: { origin: "https://attacker.example", "content-type": "application/json" },
        body: "{}",
      }),
      "clip",
      "reprocess",
      context("creator")
    )
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("versioned clipping resources enforce ownership and public visibility", async () => {
  const response = await handleClippingResourceRequest(
    new Request(
      `http://localhost/api/public/memos/clip/clipping/assets/${versionId}/${resourceFilename}`
    ),
    "clip",
    versionId,
    resourceFilename,
    context("guest")
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(await response.text()).toBe("captured image");
  expect(
    (
      await handleClippingResourceRequest(
        new Request("http://localhost/api/public/memos/clip/clipping/assets/invalid/not-found.png"),
        "clip",
        versionId,
        "not-found.png",
        context("guest")
      )
    ).status
  ).toBe(404);
  await writeFile(join(root, "authored", id), matter.stringify(body, { ...fm, public: false }));
  try {
    await expect(
      handleClippingResourceRequest(
        new Request(
          `http://localhost/api/public/memos/clip/clipping/assets/${versionId}/${resourceFilename}`
        ),
        "clip",
        versionId,
        resourceFilename,
        context("guest")
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  } finally {
    await writeFile(join(root, "authored", id), raw);
  }
});

test("public API router dispatches captured clipping resources", async () => {
  const response = await handlePublicApiRequest(
    new Request(
      `http://localhost/api/public/memos/clip/clipping/assets/${versionId}/${resourceFilename}`
    ),
    `/memos/clip/clipping/assets/${versionId}/${resourceFilename}`
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(await response.text()).toBe("captured image");
});

test("resource facade resolves safe fallback MIME types for supported extensions", async () => {
  const manifest = await store.manifest(clippingId);
  if (!manifest) throw new Error("Fixture manifest is missing");
  const version = manifest.versions.find((candidate) => candidate.id === versionId);
  const resource = version?.resources[0];
  if (!version || !resource) throw new Error("Fixture resource is missing");
  const original = { path: resource.path, mimeType: resource.mimeType };
  try {
    for (const [extension, contentType] of [
      ["apng", "image/apng"],
      ["mpeg", "video/mpeg"],
    ] as const) {
      resource.path = `assets/${resource.id}.${extension}`;
      resource.mimeType = null;
      await store.writeResource(
        clippingId,
        versionId,
        resource.path,
        Buffer.from("captured image")
      );
      await store.save(manifest);
      const response = await handleClippingResourceRequest(
        new Request(
          `http://localhost/api/public/memos/clip/clipping/assets/${versionId}/${resource.id}.${extension}`
        ),
        "clip",
        versionId,
        `${resource.id}.${extension}`,
        context("guest")
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(contentType);
    }
  } finally {
    resource.path = original.path;
    resource.mimeType = original.mimeType;
    await store.save(manifest);
  }
});

test("resource facade rejects an SVG path when the manifest MIME is missing", async () => {
  const manifest = await store.manifest(clippingId);
  if (!manifest) throw new Error("Fixture manifest is missing");
  const version = manifest.versions.find((candidate) => candidate.id === versionId);
  const resource = version?.resources[0];
  if (!version || !resource) throw new Error("Fixture resource is missing");
  const original = { path: resource.path, mimeType: resource.mimeType };
  const svgFilename = `${resource.id}.svg`;
  resource.path = `assets/${svgFilename}`;
  resource.mimeType = null;
  await store.writeResource(clippingId, versionId, resource.path, Buffer.from("captured image"));
  await store.save(manifest);
  try {
    const response = await handleClippingResourceRequest(
      new Request(
        `http://localhost/api/public/memos/clip/clipping/assets/${versionId}/${svgFilename}`
      ),
      "clip",
      versionId,
      svgFilename,
      context("guest")
    );
    expect(response.status).toBe(404);
  } finally {
    resource.path = original.path;
    resource.mimeType = original.mimeType;
    await store.save(manifest);
  }
});

test("resource facade rejects captured files from an incomplete version", async () => {
  const manifest = await store.manifest(clippingId);
  if (!manifest) throw new Error("Fixture manifest is missing");
  const version = manifest.versions.find((candidate) => candidate.id === versionId);
  if (!version) throw new Error("Fixture version is missing");
  version.resourcesCaptured = false;
  await store.save(manifest);
  try {
    const response = await handleClippingResourceRequest(
      new Request(
        `http://localhost/api/public/memos/clip/clipping/assets/${versionId}/${resourceFilename}`
      ),
      "clip",
      versionId,
      resourceFilename,
      context("guest")
    );
    expect(response.status).toBe(404);
  } finally {
    version.resourcesCaptured = true;
    await store.save(manifest);
  }
});

test("public reading exposes only materials; conversation requires a frontend session", async () => {
  const reading = await (await request("", "guest")).json();
  expect(reading.source).toContain("Source.");
  expect(reading.content).toBe("备注\n\n---\n\n**Agent 摘要**\n\n摘要。");
  expect(reading.resourceBaseUrl).toContain("/api/public/memos/clip/clipping/assets/");
  expect(JSON.stringify(reading)).not.toContain("article.example/image.png");
  expect(JSON.stringify(reading)).not.toContain("cdn.example/image.png");
  expect(JSON.stringify(reading)).not.toContain("private-conversation");
  expect(JSON.stringify(reading)).not.toContain("creator");
  for (const actor of ["guest", "other", "creator", "admin"] as const)
    for (const operation of ["chat", "chat/events"])
      await expect(request(operation, actor)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
  for (const actor of ["guest", "creator", "admin"] as const) {
    expect((await request("history", actor)).status).toBe(404);
    expect((await request("restore", actor)).status).toBe(404);
  }
  expect((await (await request("status", "guest")).json()).source).toBeUndefined();
});
test("public exports omit identities, runtime data, private conversation and stale article artifacts", async () => {
  const output = join(root, "export", "snapshot.json");
  await mkdir(join(root, "export"), { recursive: true });
  const exported = await writePublicSnapshot(output);
  expect(exported.clippingArticles?.clip.source).toContain("Source.");
  expect(JSON.stringify(exported)).not.toContain("private-conversation");
  expect(JSON.stringify(exported)).not.toContain('"proof"');
  expect(await Bun.file(join(root, "export", "clippings", "clip.json")).exists()).toBe(true);
  await writeFile(join(root, "authored", id), matter.stringify(body, { ...fm, public: false }));
  await expect(request("", "guest")).rejects.toMatchObject({ code: "NOT_FOUND" });
  const hidden = await writePublicSnapshot(output);
  expect(hidden.memos).toHaveLength(0);
  expect(hidden.clippingArticles).toEqual({});
  expect(await Bun.file(join(root, "export", "clippings", "clip.json")).exists()).toBe(false);
  await writeFile(join(root, "authored", id), raw);
});
test("legacy resource versions remain readable without a public resource facade", async () => {
  const manifest = await store.manifest(clippingId);
  if (!manifest) throw new Error("Fixture manifest is missing");
  const version = manifest.versions.find((candidate) => candidate.id === versionId);
  if (!version) throw new Error("Fixture version is missing");
  const originalSource = await store.read(clippingId, versionId, "source");
  const originalTranslation = await store.read(clippingId, versionId, "translation");
  const external = "https://cdn.example/image(1).png";
  const referenced = "https://cdn.example/reference.png";
  version.resourcesCaptured = false;
  version.resources = [];
  await store.save(manifest);
  await store.write(
    clippingId,
    versionId,
    "source",
    `${originalSource}\n\n![External](${external})\n\n![Referenced][hero]\n\n[hero]: ${referenced}`
  );
  await store.write(
    clippingId,
    versionId,
    "translation",
    `${originalTranslation}\n\n![Translated external](${external})`
  );
  try {
    const reading = await (await request("", "guest")).json();
    expect(reading.source).not.toContain("./assets/");
    expect(reading.source).toContain("External");
    expect(reading.source).not.toContain(external);
    expect(reading.source).not.toContain(referenced);
    expect(reading.translation).toContain("Translated external");
    expect(reading.translation).not.toContain(external);
    expect(reading.resourceBaseUrl).toBeNull();
    expect(reading.reading.warning).toContain("外链");
    const exported = await writePublicSnapshot(join(root, "export", "legacy.json"));
    const article = exported.clippingArticles?.clip;
    expect(article?.source).toContain("Asset");
    expect(article?.source).not.toContain("./assets/");
  } finally {
    version.resourcesCaptured = true;
    version.resources = [
      {
        id: createHash("sha256").update("captured image").digest("hex"),
        originalUrl: "https://article.example/image.png",
        finalUrl: "https://cdn.example/image.png",
        path: `assets/${resourceFilename}`,
        mimeType: "image/png",
        bytes: "captured image".length,
        status: "captured",
        error: null,
      },
    ];
    await store.save(manifest);
    if (originalSource !== null) await store.write(clippingId, versionId, "source", originalSource);
    if (originalTranslation !== null)
      await store.write(clippingId, versionId, "translation", originalTranslation);
  }
});
test("canonical files rebuild a deleted index without executing completed materials", async () => {
  await db.delete(memoClippings);
  const service = await ClippingService.open({
    store,
    runtimePath: join(root, "pi.sqlite"),
    memoIds: async () => [id],
    resolveModel: async () => ({ model: null, baseUrl: null, apiKey: null }),
    scanIntervalMs: 60_000,
  });
  try {
    await service.idle();
    expect((await db.select().from(memoClippings))[0]?.creatorId).toBe("creator");
    expect((await buildPublicSnapshot()).clippingArticles?.clip.translation).toContain("正文。");
  } finally {
    await service.close();
  }
});

test("reconcile does not append search outbox rows when the clipping index is unchanged", async () => {
  const service = await ClippingService.open({
    store,
    runtimePath: join(root, "pi.sqlite"),
    memoIds: async () => [id],
    resolveModel: async () => ({ model: null, baseUrl: null, apiKey: null }),
    scanIntervalMs: 60_000,
  });
  try {
    await service.idle();
    await service.reconcile(id);
    const before = (await db.select().from(searchOutbox)).length;
    await service.reconcile(id);
    await service.reconcile(id);
    const after = (await db.select().from(searchOutbox)).length;
    expect(after).toBe(before);
  } finally {
    await service.close();
  }
});

test("conversation selectors cannot expose an earlier target discussion", async () => {
  for (const actor of ["creator", "admin"] as const) {
    await expect(
      handleClippingRequest(
        new Request(
          "http://localhost/api/public/memos/clip/clipping/chat?conversationId=old-target"
        ),
        "clip",
        "chat",
        context(actor)
      )
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  }
});

test("memo detail rejects stale public clipping rows after private tag removal", async () => {
  try {
    await writeFile(
      join(root, "authored", id),
      matter.stringify("Private author remarks.", { ...fm, public: false, tags: [] })
    );
    await expect(
      memosRouter.createCaller(context("guest")).bySlug({ slug: "clip" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      memosRouter.createCaller(context("other")).bySlug({ slug: "clip" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  } finally {
    await writeFile(join(root, "authored", id), raw);
  }
});

test("private operations reject a removed canonical marker before stale runtime state", async () => {
  try {
    await writeFile(
      join(root, "authored", id),
      matter.stringify("https://article.example/one", { ...fm, tags: [] })
    );
    for (const actor of ["creator", "admin"] as const) {
      for (const operation of ["chat", "chat/events"])
        await expect(request(operation, actor)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await expect(request("reprocess", actor)).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  } finally {
    await writeFile(join(root, "authored", id), raw);
  }
});

test("a snapshot loaded across a target change cannot be returned as the current conversation", async () => {
  const service = await ClippingService.open({
    store,
    runtimePath: join(root, "api-race.sqlite"),
    memoIds: async () => [id],
    resolveModel: async () => ({ model: null, baseUrl: null, apiKey: null }),
    scanIntervalMs: 60_000,
  });
  const key = Symbol.for("blog26.clipping.runtime");
  const globals = globalThis as typeof globalThis & { [key]: { service: ClippingService | null } };
  const previous = globals[key].service;
  const original = service.assistantSnapshot;
  let entered!: () => void;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  service.assistantSnapshot = async () => {
    entered();
    await gate;
    return null;
  };
  globals[key].service = service;
  try {
    const pending = frontendRequest("chat");
    const result = pending.then(
      () => ({ code: "unexpected-success" }),
      (error) => error
    );
    await blocked;
    await writeFile(join(root, "authored", id), matter.stringify(body.replace("/one", "/two"), fm));
    release();
    expect(await result).toMatchObject({ code: "CONFLICT" });
    await expect(frontendRequest("chat")).rejects.toMatchObject({ code: "CONFLICT" });
  } finally {
    release();
    globals[key].service = previous;
    service.assistantSnapshot = original;
    await writeFile(join(root, "authored", id), raw);
    await service.close();
  }
});

test("frontend clipping chat routes use the unified assistant and cap SSE streams", async () => {
  const manifest = await store.manifest(clippingId);
  if (!manifest) throw new Error("Fixture manifest is missing");
  const originalManifest = structuredClone(manifest);
  const previousState = (
    await db
      .select()
      .from(assistantMigrationState)
      .where(eq(assistantMigrationState.id, ASSISTANT_DISCUSSION_MIGRATION_ID))
  )[0];
  store.beforePublish = undefined;
  manifest.conversationId = null;
  manifest.previousConversations = [];
  await store.save(manifest);
  await db
    .insert(assistantMigrationState)
    .values({
      id: ASSISTANT_DISCUSSION_MIGRATION_ID,
      status: "complete",
      sourceVersion: "pi-durable-1",
      cursor: null,
      scanned: 0,
      migrated: 0,
      quarantined: 0,
      errorCount: 0,
      updatedAt: Date.now(),
      lastError: null,
    })
    .onConflictDoUpdate({
      target: assistantMigrationState.id,
      set: { status: "complete", errorCount: 0, lastError: null, updatedAt: Date.now() },
    });
  const assistantStorage = createAssistantStorage(db ?? undefined);
  const assistantRuntime = createAssistantRuntimeForTest({
    storage: assistantStorage,
    pumpDelayMs: 0,
    generate: async ({ onDelta }) => {
      await onDelta("HTTP unified answer");
      return { content: "HTTP unified answer", citations: [] };
    },
  });
  const assistantService = createAssistantServiceForTest({
    storage: assistantStorage,
    runtime: assistantRuntime,
  });
  const service = await ClippingService.open({
    store,
    assistantService,
    runtimePath: join(root, "api-unified-assistant.sqlite"),
    memoIds: async () => [id],
    resolveModel: async () => ({ model: null, baseUrl: null, apiKey: null }),
    scanIntervalMs: 60_000,
    index: async () => undefined,
  });
  const key = Symbol.for("blog26.clipping.runtime");
  const globals = globalThis as typeof globalThis & { [key]: { service: ClippingService | null } };
  const previous = globals[key].service;
  const originalSnapshot = service.assistantSnapshot;
  let release: (() => void) | undefined;
  try {
    globals[key].service = service;
    const adminArticle = await backendAdminRequest("");
    expect(adminArticle.status).toBe(200);
    expect((await adminArticle.json()).canDiscuss).toBe(true);
    const initial = await frontendRequest("chat");
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({ conversationId: null, messages: [] });

    const originalChat = service.assistantChat;
    try {
      for (const [error, status] of [
        [new AssistantServiceError("conflict", "discussion changed"), 409],
        [new AssistantServiceError("quota", "quota exceeded"), 429],
      ] as const) {
        service.assistantChat = async () => {
          throw error;
        };
        const response = await handlePublicApiRequest(
          new Request("http://localhost/api/public/memos/clip/clipping/chat", {
            method: "POST",
            headers: {
              cookie: `frontend_session_id=${frontendToken}`,
              origin: "http://localhost",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              text: "What does the article preserve?",
              requestId: `error-${status}`,
            }),
          }),
          "/memos/clip/clipping/chat"
        );
        expect(response.status).toBe(status);
      }
    } finally {
      service.assistantChat = originalChat;
    }

    const submitted = await frontendRequest("chat", {
      method: "POST",
      headers: { origin: "http://localhost", "content-type": "application/json" },
      body: JSON.stringify({ text: "What does the article preserve?", requestId: "http-chat-1" }),
    });
    expect(submitted.status).toBe(202);
    const submission = await submitted.json();
    expect(submission.conversationId).toBeString();
    const current = await frontendRequest("chat");
    expect((await current.json()).conversationId).toBe(submission.conversationId);

    const continuation = await frontendRequest("chat", {
      method: "POST",
      headers: { origin: "http://localhost", "content-type": "application/json" },
      body: JSON.stringify({ text: "What can be continued?", requestId: "http-chat-2" }),
    });
    expect(continuation.status).toBe(202);
    expect((await continuation.json()).conversationId).toBe(submission.conversationId);

    const events = await frontendRequest("chat/events");
    expect(events.status).toBe(200);
    const eventReader = events.body?.getReader();
    expect(eventReader).toBeTruthy();
    await eventReader?.read();
    await eventReader?.cancel();

    const originalAdminSnapshot = service.assistantSnapshot;
    service.assistantSnapshot = async () => {
      await db.update(sessions).set({ isActive: false }).where(eq(sessions.id, backendAdminToken));
      return {
        conversation: {
          id: "admin-private-conversation",
          frontendUserId: "admin",
          kind: "clipping",
          title: "private",
          clippingMemoId: id,
          clippingSlug: "clip",
          clippingVersionId: versionId,
          status: "active",
          createdAt: Date.now(),
          lastUserMessageAt: Date.now(),
          expiresAt: Date.now() + 60_000,
          deletedAt: null,
        },
        messages: [],
        generationJobs: [],
        activeGenerationJob: null,
        eventSequence: 1,
      };
    };
    try {
      const revokedEvents = await backendAdminRequest("chat/events");
      expect(await revokedEvents.text()).not.toContain("event: snapshot");
    } finally {
      service.assistantSnapshot = originalAdminSnapshot;
      await db.update(sessions).set({ isActive: true }).where(eq(sessions.id, backendAdminToken));
    }

    let entered = 0;
    let resolveEntered!: () => void;
    const allEntered = new Promise<void>((resolve) => {
      resolveEntered = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    service.assistantSnapshot = async () => {
      entered++;
      if (entered === 4) resolveEntered();
      await blocked;
      return null;
    };
    const streams = await Promise.all(
      Array.from({ length: 4 }, () => frontendRequest("chat/events"))
    );
    await allEntered;
    await expect(frontendRequest("chat/events")).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    await Promise.all(streams.map((stream) => stream.body?.cancel()));
    release?.();
  } finally {
    release?.();
    service.assistantSnapshot = originalSnapshot;
    globals[key].service = previous;
    await store.save(originalManifest);
    await service.close();
    await assistantRuntime.stop();
    await db.delete(assistantMigrationState);
    if (previousState) await db.insert(assistantMigrationState).values(previousState);
  }
});

test("migration gate blocks clipping chat while reprocess remains available", async () => {
  const manifest = await store.manifest(clippingId);
  if (!manifest) throw new Error("Fixture manifest is missing");
  const originalManifest = structuredClone(manifest);
  const service = await ClippingService.open({
    store,
    runtimePath: join(root, "api-migration-gate.sqlite"),
    memoIds: async () => [id],
    resolveModel: async () => ({ model: null, baseUrl: null, apiKey: null }),
    capture: async (target) => ({
      markdown: "# Reprocessed article\n\nFresh source.",
      title: "Reprocessed article",
      url: target,
      warning: null,
      resources: [],
    }),
    scanIntervalMs: 60_000,
    index: async () => undefined,
  });
  const key = Symbol.for("blog26.clipping.runtime");
  const globals = globalThis as typeof globalThis & { [key]: { service: ClippingService | null } };
  const previous = globals[key].service;
  try {
    globals[key].service = service;
    await expect(frontendRequest("chat")).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    await expect(frontendRequest("chat/events")).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    expect((await request("reprocess", "creator")).status).toBe(202);
  } finally {
    globals[key].service = previous;
    await store.save(originalManifest);
    await service.close();
  }
});

test("disabled assistant service gates clipping chat before auth", async () => {
  const previous = await db.select().from(siteFeatureSettings);
  await db.delete(siteFeatureSettings);
  await db.insert(siteFeatureSettings).values({
    id: "global",
    config: JSON.stringify({
      schemaVersion: 1,
      features: {
        assistant: {
          service: { enabled: false },
          launcher: { enabled: true },
        },
      },
    }),
    revision: 3,
    updatedAt: Date.now(),
  });

  try {
    for (const operation of ["chat", "chat/events", "chat/stop"]) {
      await expect(frontendRequest(operation)).rejects.toMatchObject({
        code: "FEATURE_DISABLED",
        status: 404,
      });

      const publicResponse = await handlePublicApiRequest(
        new Request(`http://localhost/api/public/memos/clip/clipping/${operation}`, {
          headers: { origin: "http://localhost" },
        }),
        `/memos/clip/clipping/${operation}`
      );
      expect(publicResponse.status).toBe(404);
      expect(publicResponse.headers.get("cache-control")).toBe("no-store, private");
      expect(publicResponse.headers.get("access-control-allow-origin")).toBe("http://localhost");
      expect(publicResponse.headers.get("access-control-allow-credentials")).toBe("true");
      expect(await publicResponse.json()).toMatchObject({ code: "FEATURE_DISABLED" });
    }
  } finally {
    await db.delete(siteFeatureSettings);
    if (previous.length > 0) await db.insert(siteFeatureSettings).values(previous);
  }
});
