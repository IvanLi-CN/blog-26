import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import sharp from "sharp";
import { COMMENT_MIGRATION_ID } from "@/lib/comment-migration";
import { db, initializeDB } from "@/lib/db";
import { PlaybookStore } from "@/lib/playbook/cache";
import { encodeJson } from "@/lib/playbook/manifest";
import { publicRelationIndexFromCatalog } from "@/lib/playbook/supplement";
import { computePostContentHash } from "@/lib/post-body-contract-server";
import { buildPublicMediaHash } from "@/lib/public-media";
import {
  adminGithubBindingEvents,
  adminGithubBindings,
  commentMigrationState,
  llmSettings,
  postEmbeddings,
  posts,
  readerOAuthAttempts,
  readerSessions,
  readers,
  sessions,
  users,
  vectorizedFiles,
} from "@/lib/schema";
import { SEARCH_QUERY_LIMITS } from "@/lib/search/query";
import { DEFAULT_SEARCH_POLICY } from "@/lib/search/settings";
import { handlePlaybookSupplementSyncRequest } from "@/server/admin-api/playbook-supplement";
import { contentSearchIndex } from "@/server/services/content-search-index";
import { buildPublicMemoStaticPages } from "../../site/lib/memo-pagination";
import { makePublicBundle, makeSupplementBundle } from "../../tests/lib/playbook-fixture";

const TEST_DB_PATH = path.join(process.cwd(), "tmp/http-compat-api-test.sqlite");
const MIGRATIONS_PATH = path.join(process.cwd(), "drizzle");
const LOCAL_CONTENT_BASE_PATH = path.join(process.cwd(), "tmp/http-compat-local");
const PLAYBOOK_TEST_PATH = path.join(process.cwd(), "tmp/http-compat-playbook");
const ADMIN_EMAIL = "admin-test@test.local";
const USER_EMAIL = "user-test@test.local";

let handleAdminApiRequest: typeof import("@/server/admin-api/router").handleAdminApiRequest;
let handlePublicApiRequest: typeof import("@/server/public-api/router").handlePublicApiRequest;
let handleFilesApiRequest: typeof import("@/server/files-api/router").handleFilesApiRequest;
let handlePublicAssetFacadeRequest: typeof import("@/server/public-media").handlePublicAssetFacadeRequest;
let handleInternalAssetSourceRequest: typeof import("@/server/public-media").handleInternalAssetSourceRequest;

function resetHttpCompatEnv() {
  process.env.NODE_ENV = "development";
  process.env.ADMIN_EMAIL = ADMIN_EMAIL;
  process.env.DB_PATH = TEST_DB_PATH;
  process.env.LOCAL_CONTENT_BASE_PATH = LOCAL_CONTENT_BASE_PATH;
  process.env.CONTENT_SOURCES = "local";
  process.env.LOCAL_BLOG_PATH = "/blog,/Hardware";
  process.env.PUBLIC_SITE_URL = "https://pages.example.test";
  process.env.LLM_SETTINGS_MASTER_KEY = "test-master-key";
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_BASE_URL;
  delete process.env.PLAYBOOK_SEED_PATH;
  delete process.env.PLAYBOOK_SUPPLEMENT_SEED_PATH;
  delete process.env.PLAYBOOK_SUPPLEMENT_SYNC_TOKEN;
  delete process.env.PLAYBOOK_SUPPLEMENT_SYNC_URL;
}

function buildRequest(pathname: string, init: RequestInit = {}, email?: string) {
  const headers = new Headers(init.headers);
  if (email) {
    headers.set("Remote-Email", email);
  }
  return new Request(`http://localhost${pathname}`, { ...init, headers });
}

async function readJson(response: Response) {
  return (await response.json()) as Record<string, any>;
}

function supplementFiles(bundle: ReturnType<typeof makeSupplementBundle>) {
  return {
    catalog: Buffer.from(bundle.files[0].content).toString("base64"),
    search: Buffer.from(bundle.files[1].content).toString("base64"),
  };
}

function createSuccessfulSyncResult() {
  return {
    success: true,
    startTime: Date.now(),
    endTime: Date.now(),
    sources: ["local"],
    stats: {
      totalProcessed: 0,
      created: 0,
      updated: 0,
      deleted: 0,
      skipped: 0,
      errors: 0,
    },
    errors: [],
    logs: [],
  };
}

function createFailedSyncResult(message: string) {
  return {
    ...createSuccessfulSyncResult(),
    success: false,
    errors: [{ source: "local", operation: "sync", message, timestamp: Date.now() }],
  };
}

async function seedPost(
  overrides: Partial<{
    id: string;
    slug: string;
    type: "post" | "memo";
    title: string;
    excerpt: string | null;
    body: string;
    publishDate: number;
    updateDate: number;
    draft: boolean;
    public: boolean;
    category: string | null;
    tags: string | null;
    source: "local" | "local";
    filePath: string;
    author: string | null;
    metadata: string | null;
    image: string | null;
  }> = {}
) {
  if (!db) {
    throw new Error("Database has not been initialised");
  }

  const now = Date.now();
  const id = overrides.id ?? `content/${randomUUID()}.md`;
  await db.insert(posts).values({
    id,
    slug: overrides.slug ?? `slug-${randomUUID()}`,
    type: overrides.type ?? "post",
    title: overrides.title ?? "Sample",
    excerpt: overrides.excerpt ?? null,
    body: overrides.body ?? "Body",
    publishDate: overrides.publishDate ?? now,
    updateDate: overrides.updateDate ?? now,
    draft: overrides.draft ?? false,
    public: overrides.public ?? true,
    category: overrides.category ?? null,
    tags: overrides.tags ?? JSON.stringify(["preview"]),
    author: overrides.author ?? ADMIN_EMAIL,
    image: overrides.image ?? null,
    metadata: overrides.metadata ?? null,
    dataSource: overrides.source ?? "local",
    contentHash: randomUUID(),
    lastModified: overrides.updateDate ?? now,
    source: overrides.source ?? "local",
    filePath: overrides.filePath ?? id,
  });

  return id;
}

async function seedPostEmbedding(postId: string, slug: string, suffix = "main") {
  const now = Date.now();
  await db.insert(postEmbeddings).values({
    id: `${postId}:embedding:${suffix}`,
    postId,
    slug,
    type: "post",
    modelName: "test-embedding",
    dim: 2,
    contentHash: `hash-${suffix}`,
    chunkIndex: -1,
    vector: Buffer.from(new Float32Array([0.1, 0.2]).buffer),
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  });
}

async function seedVectorizedFile(filepath: string, slug: string) {
  const now = Date.now();
  await db.insert(vectorizedFiles).values({
    filepath,
    slug,
    contentHash: `hash-${slug}`,
    lastModifiedTime: now,
    contentUpdatedAt: now,
    indexedAt: now,
    modelName: "test-embedding",
    vector: Buffer.from(new Float32Array([0.3, 0.4]).buffer),
    errorMessage: null,
  });
}

describe("HTTP compatibility APIs", () => {
  beforeAll(async () => {
    resetHttpCompatEnv();
    const { resetContentSourceManager } = await import("@/lib/content-sources");
    await resetContentSourceManager();

    fs.mkdirSync(path.dirname(TEST_DB_PATH), { recursive: true });
    fs.mkdirSync(LOCAL_CONTENT_BASE_PATH, { recursive: true });

    if (fs.existsSync(TEST_DB_PATH)) {
      fs.rmSync(TEST_DB_PATH);
    }

    const sqlite = new Database(TEST_DB_PATH);
    const client = drizzle(sqlite);
    migrate(client, { migrationsFolder: MIGRATIONS_PATH });
    sqlite.close();

    ({ handleAdminApiRequest } = await import("@/server/admin-api/router"));
    ({ handlePublicApiRequest } = await import("@/server/public-api/router"));
    ({ handleFilesApiRequest } = await import("@/server/files-api/router"));
    ({ handlePublicAssetFacadeRequest, handleInternalAssetSourceRequest } = await import(
      "@/server/public-media"
    ));

    await initializeDB(true);
    fs.rmSync(`${TEST_DB_PATH}.search`, { recursive: true, force: true });
    if (process.platform === "linux") {
      await (await contentSearchIndex()).prepare();
    }
  }, 20_000);

  afterAll(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (fs.existsSync(TEST_DB_PATH)) {
      fs.rmSync(TEST_DB_PATH);
    }
    fs.rmSync(LOCAL_CONTENT_BASE_PATH, { recursive: true, force: true });
    fs.rmSync(PLAYBOOK_TEST_PATH, { recursive: true, force: true });
  }, 10_000);

  beforeEach(async () => {
    resetHttpCompatEnv();
    const { resetContentSourceManager } = await import("@/lib/content-sources");
    await resetContentSourceManager();

    if (!db) {
      throw new Error("Database has not been initialised");
    }

    await db.delete(llmSettings);
    await db.delete(sessions);
    await db.delete(posts);
    await db.delete(users);

    fs.rmSync(LOCAL_CONTENT_BASE_PATH, { recursive: true, force: true });
    fs.mkdirSync(LOCAL_CONTENT_BASE_PATH, { recursive: true });
  }, 10_000);

  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { resetContentSourceManager } = await import("@/lib/content-sources");
    await resetContentSourceManager();
  }, 10_000);

  it("returns a preset 404 body for both missing targets and missing routes", async () => {
    if (!db) throw new Error("Database has not been initialised");
    await db
      .update(commentMigrationState)
      .set({ status: "complete", updatedAt: Date.now(), lastError: null })
      .where(eq(commentMigrationState.id, COMMENT_MIGRATION_ID));

    const targetResponse = await handlePublicApiRequest(
      buildRequest(
        "/api/public/comments?slug=missing-http-target&targetType=article&targetKey=missing-http-target"
      ),
      "/comments"
    );
    expect(targetResponse.status).toBe(404);
    expect(await targetResponse.json()).toMatchObject({
      code: "NOT_FOUND",
      error: "目标内容不存在或已不可用。",
    });

    const routeResponse = await handlePublicApiRequest(
      buildRequest("/api/public/missing-route"),
      "/missing-route"
    );
    expect(routeResponse.status).toBe(404);
    expect(await routeResponse.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("protects project status overview and exposes the shared 42-entry catalog", async () => {
    const anonymous = await handleAdminApiRequest(
      buildRequest("/api/admin/project-status/overview"),
      "/project-status/overview"
    );
    expect(anonymous.status).toBe(401);

    const member = await handleAdminApiRequest(
      buildRequest("/api/admin/project-status/overview", {}, USER_EMAIL),
      "/project-status/overview"
    );
    expect(member.status).toBe(403);

    const overview = await handleAdminApiRequest(
      buildRequest("/api/admin/project-status/overview", {}, ADMIN_EMAIL),
      "/project-status/overview"
    );
    expect(overview.status).toBe(200);
    expect(await overview.json()).toMatchObject({
      catalog: expect.arrayContaining([expect.objectContaining({ entryKind: "repository" })]),
      latestRun: null,
      summary: { total: 42, available: 0, unavailable: 0, unknown: 42 },
    });

    const history = await handleAdminApiRequest(
      buildRequest("/api/admin/project-status/history", {}, ADMIN_EMAIL),
      "/project-status/history"
    );
    expect(history.status).toBe(200);
    expect(await history.json()).toEqual({ runs: [] });

    const anonymousTrigger = await handleAdminApiRequest(
      buildRequest("/api/admin/project-status/trigger", { method: "POST" }),
      "/project-status/trigger"
    );
    expect(anonymousTrigger.status).toBe(401);

    const memberTrigger = await handleAdminApiRequest(
      buildRequest("/api/admin/project-status/trigger", { method: "POST" }, USER_EMAIL),
      "/project-status/trigger"
    );
    expect(memberTrigger.status).toBe(403);

    const crossSiteTrigger = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/project-status/trigger",
        { method: "POST", headers: { origin: "https://evil.example" } },
        ADMIN_EMAIL
      ),
      "/project-status/trigger"
    );
    expect(crossSiteTrigger.status).toBe(403);
  });

  it("protects search settings and validates only saved mode policies", async () => {
    for (const [method, route] of [
      ["GET", "/api/admin/search-settings"],
      ["PUT", "/api/admin/search-settings"],
      ["POST", "/api/admin/search-settings/validate"],
      ["GET", "/api/admin/search-settings/validation/00000000-0000-0000-0000-000000000000"],
    ] as const) {
      const anonymous = await handleAdminApiRequest(
        buildRequest(route, { method }),
        route.replace("/api/admin", "")
      );
      expect(anonymous.status).toBe(401);
      const member = await handleAdminApiRequest(
        buildRequest(route, { method }, USER_EMAIL),
        route.replace("/api/admin", "")
      );
      expect(member.status).toBe(403);
    }
    const policy = structuredClone(DEFAULT_SEARCH_POLICY);
    policy.rag.enabled = false;
    policy.rewrite.timeoutMs = 4500;
    const saved = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/search-settings",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(policy),
        },
        ADMIN_EMAIL
      ),
      "/search-settings"
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      policy,
      status: { rag: { available: false, reason: "disabled", qualityStatus: "not-run" } },
    });
    const invalid = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/search-settings",
        { method: "PUT", body: JSON.stringify({ ...policy, apiKey: "unexpected-credential" }) },
        ADMIN_EMAIL
      ),
      "/search-settings"
    );
    expect(invalid.status).toBe(400);
    const requested = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/search-settings/validate",
        { method: "POST", body: '{"mode":"rewrite"}' },
        ADMIN_EMAIL
      ),
      "/search-settings/validate"
    );
    expect(requested.status).toBe(202);
    const run = await requested.json();
    const polled = await handleAdminApiRequest(
      buildRequest(`/api/admin/search-settings/validation/${run.id}`, {}, ADMIN_EMAIL),
      `/search-settings/validation/${run.id}`
    );
    expect(polled.status).toBe(200);
    expect(await polled.json()).toMatchObject({ mode: "rewrite", total: 4 });
    const settings = await handleAdminApiRequest(
      buildRequest("/api/admin/search-settings", {}, ADMIN_EMAIL),
      "/search-settings"
    );
    expect(JSON.stringify(await settings.json())).not.toContain("apiKey");
  });

  it("requires same-origin requests for admin GitHub unbinding", async () => {
    if (!db) throw new Error("Database has not been initialised");
    await db.insert(users).values({
      id: "admin-unbind-origin-test",
      email: ADMIN_EMAIL,
      name: "Admin",
      createdAt: Date.now(),
    });
    await db.insert(adminGithubBindings).values({
      id: "admin-unbind-origin-binding",
      adminUserId: "admin-unbind-origin-test",
      githubId: "github-unbind-origin-test",
      githubLogin: "unbind-origin-test",
      displayName: "Unbind Origin",
      avatarUrl: null,
      profileUrl: "https://github.com/unbind-origin-test",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const crossSite = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/github-binding/unbind",
        { method: "POST", headers: { "sec-fetch-site": "cross-site" } },
        ADMIN_EMAIL
      ),
      "/github-binding/unbind"
    );
    expect(crossSite.status).toBe(403);
    expect(await db.select().from(adminGithubBindings).get()).toMatchObject({
      githubId: "github-unbind-origin-test",
    });

    const sameOrigin = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/github-binding/unbind",
        { method: "POST", headers: { "sec-fetch-site": "same-origin" } },
        ADMIN_EMAIL
      ),
      "/github-binding/unbind"
    );
    expect(sameOrigin.status).toBe(200);
    expect(await db.select().from(adminGithubBindings).get()).toBeUndefined();
    await db.delete(adminGithubBindingEvents);
  });

  it("exposes protected AI usage overview, user list, and policy routes", async () => {
    if (!db) throw new Error("Database has not been initialised");
    await db.insert(users).values({
      id: "admin-ai-usage-api",
      email: ADMIN_EMAIL,
      name: "AI Usage Admin",
      createdAt: Date.now(),
    });

    const unauthorized = await handleAdminApiRequest(
      buildRequest("/api/admin/ai-usage"),
      "/ai-usage"
    );
    expect(unauthorized.status).toBe(401);

    const overview = await handleAdminApiRequest(
      buildRequest("/api/admin/ai-usage?range=7d&groupBy=feature", {}, ADMIN_EMAIL),
      "/ai-usage"
    );
    expect(overview.status).toBe(200);
    expect(await readJson(overview)).toMatchObject({
      range: { preset: "7d" },
      trend: expect.any(Array),
      metric: expect.any(Object),
    });

    const dashboardUsage = await handleAdminApiRequest(
      buildRequest("/api/admin/dashboard/ai-usage", {}, ADMIN_EMAIL),
      "/dashboard/ai-usage"
    );
    expect(dashboardUsage.status).toBe(200);
    const dashboardUsageBody = await readJson(dashboardUsage);
    expect(Array.isArray(dashboardUsageBody.trend)).toBe(true);
    expect(dashboardUsageBody.trend).toHaveLength(7);
    expect(dashboardUsageBody).toMatchObject({
      timezone: expect.any(String),
      range: { from: expect.any(String), to: expect.any(String) },
      metric: expect.any(Object),
      trend: expect.arrayContaining([expect.objectContaining({ day: expect.any(String) })]),
    });

    const usersResponse = await handleAdminApiRequest(
      buildRequest("/api/admin/users", {}, ADMIN_EMAIL),
      "/users"
    );
    expect(usersResponse.status).toBe(200);
    expect(await readJson(usersResponse)).toMatchObject({
      users: expect.any(Array),
      policy: expect.any(Object),
    });

    const policyBody = {
      tokenHourlyLimit: 120,
      tokenWeeklyLimit: 840,
      questionHourlyLimit: 4,
      questionWeeklyLimit: 20,
      maxConversations: 2,
      retentionMs: 86_400_000,
      timezone: "Asia/Shanghai",
    };
    const crossSite = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/ai-usage/policy",
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "cross-site",
          },
          body: JSON.stringify(policyBody),
        },
        ADMIN_EMAIL
      ),
      "/ai-usage/policy"
    );
    expect(crossSite.status).toBe(403);

    const sameOrigin = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/ai-usage/policy",
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify(policyBody),
        },
        ADMIN_EMAIL
      ),
      "/ai-usage/policy"
    );
    expect(sameOrigin.status).toBe(200);
    expect(await readJson(sameOrigin)).toMatchObject(policyBody);

    const invalidTimezone = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/ai-usage/policy",
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ ...policyBody, timezone: "Not/AZone" }),
        },
        ADMIN_EMAIL
      ),
      "/ai-usage/policy"
    );
    expect(invalidTimezone.status).toBe(400);

    const invalidBody = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/ai-usage/policy",
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: "null",
        },
        ADMIN_EMAIL
      ),
      "/ai-usage/policy"
    );
    expect(invalidBody.status).toBe(400);

    const invalidUserId = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/users/%E0%A4%A/quota-reset",
        {
          method: "POST",
          headers: { "sec-fetch-site": "same-origin" },
        },
        ADMIN_EMAIL
      ),
      "/users/%E0%A4%A/quota-reset"
    );
    expect(invalidUserId.status).toBe(400);

    const invalidDate = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/ai-usage?range=custom&from=2026-02-30&to=2026-03-01",
        {},
        ADMIN_EMAIL
      ),
      "/ai-usage"
    );
    expect(invalidDate.status).toBe(400);
  });

  it("exposes the merged playbook only to administrators", async () => {
    const publicBundle = makePublicBundle();
    const supplementBundle = makeSupplementBundle();
    const supplement = {
      manifest: supplementBundle.manifest,
      catalog: JSON.parse(supplementBundle.files[0].content),
      search: JSON.parse(supplementBundle.files[1].content),
    };
    fs.mkdirSync(PLAYBOOK_TEST_PATH, { recursive: true });
    const publicSeedPath = path.join(PLAYBOOK_TEST_PATH, "public.json");
    const supplementSeedPath = path.join(PLAYBOOK_TEST_PATH, "supplement.json");
    fs.writeFileSync(publicSeedPath, JSON.stringify(publicBundle.edition));
    fs.writeFileSync(supplementSeedPath, JSON.stringify(supplement));
    process.env.PLAYBOOK_SEED_PATH = publicSeedPath;
    process.env.PLAYBOOK_SUPPLEMENT_SEED_PATH = supplementSeedPath;

    const anonymous = await handleAdminApiRequest(buildRequest("/api/admin/playbook"), "/playbook");
    expect(anonymous.status).toBe(401);
    const member = await handleAdminApiRequest(
      buildRequest("/api/admin/playbook", {}, USER_EMAIL),
      "/playbook"
    );
    expect(member.status).toBe(403);

    const response = await handleAdminApiRequest(
      buildRequest("/api/admin/playbook?kind=search&q=私有&limit=10", {}, ADMIN_EMAIL),
      "/playbook"
    );
    expect(response.status).toBe(200);
    const payload = await readJson(response);
    expect(payload.supplementAvailable).toBe(true);
    expect(payload.catalog.private_source_metadata).toEqual([
      expect.objectContaining({ project_slug: "private-project" }),
    ]);
    expect(payload.results).toEqual([
      expect.objectContaining({
        document: expect.objectContaining({ id: "page:topic:private-topic" }),
      }),
    ]);
  });

  it("accepts a source-bound supplement through the protected receiver and persists it", async () => {
    const publicBundle = makePublicBundle();
    const nextBundle = makePublicBundle("v3.1.0", "101");
    const publicRelationIndex = publicRelationIndexFromCatalog(publicBundle.edition.catalog);
    const supplementBundle = makeSupplementBundle("v3.1.0", "101");
    const supplement = {
      manifest: supplementBundle.manifest,
      catalog: JSON.parse(supplementBundle.files[0].content),
      search: JSON.parse(supplementBundle.files[1].content),
    };
    const receiverRoot = path.join(PLAYBOOK_TEST_PATH, "receiver");
    fs.mkdirSync(receiverRoot, { recursive: true });
    const publicSeed = path.join(receiverRoot, "public.json");
    fs.writeFileSync(publicSeed, encodeJson(publicBundle.edition));
    const store = new PlaybookStore(receiverRoot);
    await store.adopt(publicBundle.edition);
    process.env.PLAYBOOK_SUPPLEMENT_SYNC_TOKEN = "receiver-test-token";

    const unknownRelationCatalog = structuredClone(supplement.catalog);
    unknownRelationCatalog.relation_edges.push({
      topic_slug: "missing-topic",
      project_slug: "private-project",
      project_name: "Private Project",
    });
    const unknownRelationBundle = makeSupplementBundle("v3.1.0", "101", unknownRelationCatalog);
    const unknownRelation = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: unknownRelationBundle.manifest.source,
          supplement: {
            manifest: unknownRelationBundle.manifest,
            catalog: unknownRelationCatalog,
            search: JSON.parse(unknownRelationBundle.files[1].content),
          },
          supplementFiles: supplementFiles(unknownRelationBundle),
          publicRelationIndex,
        }),
      }),
      store
    );
    expect(unknownRelation.status).toBe(400);
    expect(store.adminEdition?.supplement).toBeUndefined();

    const tamperedRoot = path.join(PLAYBOOK_TEST_PATH, "receiver-tampered");
    fs.mkdirSync(tamperedRoot, { recursive: true });
    const tamperedStore = new PlaybookStore(tamperedRoot);
    await tamperedStore.adopt(nextBundle.edition);
    const acceptedBeforeTamper = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: supplementBundle.manifest.source,
          supplement,
          supplementFiles: supplementFiles(supplementBundle),
          publicRelationIndex,
        }),
      }),
      tamperedStore
    );
    expect(acceptedBeforeTamper.status).toBe(200);
    expect(tamperedStore.adminEdition?.supplement).toBeDefined();
    const tamperedSearch = structuredClone(supplement.search);
    tamperedSearch.documents[0].body = "Tampered supplement content";
    const tampered = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: supplementBundle.manifest.source,
          supplement: { ...supplement, search: tamperedSearch },
          supplementFiles: supplementFiles(supplementBundle),
          publicRelationIndex,
        }),
      }),
      tamperedStore
    );
    expect(tampered.status).toBe(400);
    expect(tamperedStore.adminEdition?.supplement).toBeUndefined();

    const unauthorized = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: supplementBundle.manifest.source, supplement }),
      }),
      store
    );
    expect(unauthorized.status).toBe(401);

    const duplicateSource = JSON.stringify(supplementBundle.manifest.source);
    const duplicateKey = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: `{"source":${duplicateSource},"source":${duplicateSource},"supplement":${JSON.stringify(supplement)},"supplementFiles":${JSON.stringify(supplementFiles(supplementBundle))},"publicRelationIndex":${JSON.stringify(publicRelationIndex)}}`,
      }),
      store
    );
    expect(duplicateKey.status).toBe(400);

    const accepted = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: supplementBundle.manifest.source,
          supplement,
          supplementFiles: supplementFiles(supplementBundle),
          publicRelationIndex,
        }),
      }),
      store
    );
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({
      accepted: true,
      supplementAvailable: true,
      currentSourceMatches: false,
    });
    expect(store.adminEdition?.catalog.snapshot.projects).toHaveLength(1);

    const absent = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: supplementBundle.manifest.source,
          supplement: null,
          supplementStatus: "absent",
        }),
      }),
      store
    );
    expect(absent.status).toBe(200);
    expect(store.adminEdition?.supplement).toBeUndefined();

    await store.adopt(nextBundle.edition);
    expect(store.adminEdition?.catalog.snapshot.projects).toHaveLength(1);

    const invalidClear = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: supplementBundle.manifest.source,
          supplement: null,
          supplementStatus: "invalid",
        }),
      }),
      store
    );
    expect(invalidClear.status).toBe(200);
    expect(store.adminEdition?.catalog.snapshot.projects).toHaveLength(1);

    const retried = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: supplementBundle.manifest.source,
          supplement,
          supplementFiles: supplementFiles(supplementBundle),
          publicRelationIndex,
        }),
      }),
      store
    );
    expect(retried.status).toBe(200);
    expect(store.adminEdition?.catalog.snapshot.projects).toHaveLength(2);

    const rollbackBundle = makePublicBundle("v2.9.0", "99");
    const rollbackSupplementBundle = makeSupplementBundle("v2.9.0", "99");
    const olderSupplement = {
      manifest: rollbackSupplementBundle.manifest,
      catalog: JSON.parse(rollbackSupplementBundle.files[0].content),
      search: JSON.parse(rollbackSupplementBundle.files[1].content),
    };
    const outOfOrder = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: rollbackSupplementBundle.manifest.source,
          supplement: olderSupplement,
          supplementFiles: supplementFiles(rollbackSupplementBundle),
          publicRelationIndex,
        }),
      }),
      store
    );
    expect(outOfOrder.status).toBe(400);
    expect(store.adminEdition?.catalog.snapshot.projects).toHaveLength(2);

    const conflictingCatalog = structuredClone(supplement.catalog);
    conflictingCatalog.snapshot.projects[0].slug = "sample-project";
    conflictingCatalog.project_details[0].item.slug = "sample-project";
    const conflictingBundle = makeSupplementBundle(
      supplementBundle.manifest.source.tag,
      supplementBundle.manifest.source.releaseId,
      conflictingCatalog
    );
    const conflictingSupplement = {
      manifest: conflictingBundle.manifest,
      catalog: JSON.parse(conflictingBundle.files[0].content),
      search: JSON.parse(conflictingBundle.files[1].content),
    };
    const rejected = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: conflictingBundle.manifest.source,
          supplement: conflictingSupplement,
          supplementFiles: supplementFiles(conflictingBundle),
          publicRelationIndex,
        }),
      }),
      store
    );
    expect(rejected.status).toBe(400);
    expect(store.adminEdition?.supplement).toBeDefined();
    expect(store.adminEdition?.catalog.snapshot.projects).toHaveLength(2);

    const pendingRollback = await handlePlaybookSupplementSyncRequest(
      new Request("http://localhost/api/admin/playbook/supplement", {
        method: "PUT",
        headers: {
          authorization: "Bearer receiver-test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          source: rollbackSupplementBundle.manifest.source,
          supplement: olderSupplement,
          supplementFiles: supplementFiles(rollbackSupplementBundle),
          publicRelationIndex,
          rollback: true,
        }),
      }),
      store
    );
    expect(pendingRollback.status).toBe(200);
    expect(store.adminEdition?.supplement).toBeUndefined();
    await store.adopt(rollbackBundle.edition);
    expect(store.adminEdition?.supplement).toBeDefined();

    const restored = new PlaybookStore(receiverRoot);
    await restored.load(publicSeed);
    expect(restored.adminEdition?.catalog.snapshot.projects).toHaveLength(2);
  });

  it("returns masked LLM settings, persists overrides, and can clear saved keys", async () => {
    const initial = await handleAdminApiRequest(
      buildRequest("/api/admin/llm-settings", {}, ADMIN_EMAIL),
      "/llm-settings"
    );
    expect(initial.status).toBe(200);
    const initialPayload = await readJson(initial);
    expect(initialPayload.settings.chat.model).toBe("");
    expect(initialPayload.resolved.chat.model).toBeDefined();
    expect(initialPayload.settings.chat.apiKey.hasValue).toBe(false);

    const saved = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/llm-settings",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat: {
              model: "openai/gpt-4.1-mini",
              baseUrl: "https://api.example.test",
              apiKeyInput: "sk-test-chat-123456",
            },
            embedding: {
              model: "openai/text-embedding-3-small",
              useCustomProvider: false,
              baseUrlMode: "inherit",
              baseUrl: "",
              apiKeyMode: "inherit",
              apiKeyInput: "",
            },
            rerank: {
              model: "cohere/rerank-v3.5",
              useCustomProvider: true,
              baseUrlMode: "custom",
              baseUrl: "https://rerank.example.test",
              apiKeyMode: "custom",
              apiKeyInput: "sk-rerank-123456",
            },
          }),
        },
        ADMIN_EMAIL
      ),
      "/llm-settings"
    );
    expect(saved.status).toBe(200);
    const savedPayload = await readJson(saved);
    expect(savedPayload.settings.chat.apiKey.hasValue).toBe(true);
    expect(savedPayload.settings.chat.apiKey.maskedValue).not.toContain("sk-test-chat-123456");
    expect(savedPayload.settings.chat.apiKey.maskedValue).toBe("•".repeat(19));
    expect(savedPayload.resolved.chat.baseUrl).toBe("https://api.example.test/v1");
    expect(savedPayload.resolved.embedding.baseUrl).toBe("https://api.example.test/v1");
    expect(savedPayload.resolved.embedding.apiKeyAvailable).toBe(true);
    expect(savedPayload.settings.rerank.apiKey.hasValue).toBe(true);

    const reloaded = await handleAdminApiRequest(
      buildRequest("/api/admin/llm-settings", {}, ADMIN_EMAIL),
      "/llm-settings"
    );
    expect(reloaded.status).toBe(200);
    const reloadedPayload = await readJson(reloaded);
    expect(reloadedPayload.settings.chat.model).toBe("openai/gpt-4.1-mini");
    expect(reloadedPayload.settings.chat.apiKey.hasValue).toBe(true);
    expect(reloadedPayload.settings.chat.apiKey.maskedValue).not.toContain("sk-test-chat-123456");
    expect(reloadedPayload.settings.chat.apiKey.maskedValue).toBe("•".repeat(19));

    const cleared = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/llm-settings",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat: {
              model: "openai/gpt-4.1-mini",
              baseUrl: "",
              clearApiKey: true,
            },
            embedding: {
              model: "openai/text-embedding-3-small",
              useCustomProvider: false,
              baseUrlMode: "inherit",
              baseUrl: "",
              apiKeyMode: "inherit",
            },
            rerank: {
              model: "cohere/rerank-v3.5",
              useCustomProvider: true,
              baseUrlMode: "custom",
              baseUrl: "https://rerank.example.test",
              apiKeyMode: "custom",
            },
          }),
        },
        ADMIN_EMAIL
      ),
      "/llm-settings"
    );
    expect(cleared.status).toBe(200);
    const clearedPayload = await readJson(cleared);
    expect(clearedPayload.settings.chat.apiKey.hasValue).toBe(false);
    expect(clearedPayload.settings.rerank.apiKey.hasValue).toBe(true);
  });

  it("rejects baseURL saves without an available API key", async () => {
    delete process.env.OPENAI_API_KEY;

    const response = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/llm-settings",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat: {
              model: "",
              baseUrl: "https://api.example.test",
            },
            embedding: {
              model: "",
              useCustomProvider: false,
              baseUrlMode: "inherit",
              baseUrl: "",
              apiKeyMode: "inherit",
            },
            rerank: {
              model: "",
              useCustomProvider: false,
              baseUrlMode: "inherit",
              baseUrl: "",
              apiKeyMode: "inherit",
            },
          }),
        },
        ADMIN_EMAIL
      ),
      "/llm-settings"
    );

    expect(response.status).toBe(400);
    const payload = await readJson(response);
    expect(payload.error.message).toContain("必须同时提供 API Key");
  });

  it("uses resolved tier LLM settings when listing upstream models", async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_BASE_URL;

    const saved = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/llm-settings",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat: {
              model: "openai/gpt-4.1-mini",
              baseUrl: "https://models.example.test",
              apiKeyInput: "sk-test-chat-123456",
            },
            embedding: {
              model: "",
              useCustomProvider: true,
              baseUrlMode: "custom",
              baseUrl: "https://embedding-models.example.test",
              apiKeyMode: "custom",
              apiKeyInput: "sk-test-embedding-123456",
            },
            rerank: {
              model: "",
              useCustomProvider: false,
              baseUrlMode: "inherit",
              baseUrl: "",
              apiKeyMode: "inherit",
            },
          }),
        },
        ADMIN_EMAIL
      ),
      "/llm-settings"
    );
    expect(saved.status).toBe(200);

    const originalFetch = globalThis.fetch;
    const seenUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      seenUrls.push(url);
      if (url === "https://models.example.test/v1/models") {
        return new Response(
          JSON.stringify({
            object: "list",
            data: [{ id: "gpt-4o-mini", object: "model", created: 0, owned_by: "openai" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://embedding-models.example.test/v1/models") {
        return new Response(
          JSON.stringify({
            object: "list",
            data: [
              { id: "text-embedding-3-small", object: "model", created: 0, owned_by: "openai" },
              { id: "provider-embedding-custom", object: "model", created: 0, owned_by: "custom" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    try {
      const response = await handleAdminApiRequest(
        buildRequest("/api/admin/llm/models?source=upstream", {}, ADMIN_EMAIL),
        "/llm/models"
      );

      expect(response.status).toBe(200);
      const payload = await readJson(response);
      expect(payload.source).toBe("upstream");
      expect(payload.models).toEqual([
        expect.objectContaining({
          id: "gpt-4o-mini",
          name: "GPT-4o mini",
          known: true,
        }),
      ]);

      const embeddingResponse = await handleAdminApiRequest(
        buildRequest("/api/admin/llm/models?source=upstream&tier=embedding", {}, ADMIN_EMAIL),
        "/llm/models"
      );

      expect(embeddingResponse.status).toBe(200);
      const embeddingPayload = await readJson(embeddingResponse);
      expect(embeddingPayload.models).toEqual([
        expect.objectContaining({
          capabilities: ["embedding"],
          id: "provider-embedding-custom",
          known: false,
          name: "provider-embedding-custom",
        }),
        expect.objectContaining({
          capabilities: ["embedding"],
          id: "text-embedding-3-small",
          name: "Text Embedding 3 Small",
          known: true,
        }),
      ]);
      expect(seenUrls).toEqual([
        "https://models.example.test/v1/models",
        "https://embedding-models.example.test/v1/models",
      ]);

      const invalidTierResponse = await handleAdminApiRequest(
        buildRequest("/api/admin/llm/models?source=upstream&tier=invalid", {}, ADMIN_EMAIL),
        "/llm/models"
      );

      expect(invalidTierResponse.status).toBe(400);
      const invalidTierPayload = await readJson(invalidTierResponse);
      expect(invalidTierPayload.error.code).toBe("BAD_REQUEST");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("returns tier-filtered model catalog entries for admin LLM settings", async () => {
    const response = await handleAdminApiRequest(
      buildRequest("/api/admin/llm-settings/catalog?tier=embedding", {}, ADMIN_EMAIL),
      "/llm-settings/catalog"
    );
    expect(response.status).toBe(200);
    const payload = await readJson(response);
    expect(Array.isArray(payload.items)).toBe(true);
    expect(payload.items.length).toBeGreaterThan(0);
    expect(payload.items.every((item: any) => item.capabilities.includes("embeddings"))).toBe(true);
  });

  it("validates URLs and can test unsaved LLM settings through the admin API", async () => {
    const invalidResponse = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/llm-settings",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat: {
              model: "",
              baseUrl: "not-a-url",
            },
            embedding: {
              model: "",
              useCustomProvider: false,
              baseUrlMode: "inherit",
              baseUrl: "",
              apiKeyMode: "inherit",
            },
            rerank: {
              model: "",
              useCustomProvider: false,
              baseUrlMode: "inherit",
              baseUrl: "",
              apiKeyMode: "inherit",
            },
          }),
        },
        ADMIN_EMAIL
      ),
      "/llm-settings"
    );
    expect(invalidResponse.status).toBe(400);
    expect((await readJson(invalidResponse)).error.message).toContain("不是合法的 URL");

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/chat/completions")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "pong" } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/llm-settings/test",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              tier: "chat",
              settings: {
                chat: {
                  model: "openai/gpt-4.1-mini",
                  baseUrl: "https://chat.example.test",
                  apiKeyInput: "sk-chat-test-123456",
                },
                embedding: {
                  model: "",
                  useCustomProvider: false,
                  baseUrlMode: "inherit",
                  baseUrl: "",
                  apiKeyMode: "inherit",
                  apiKeyInput: "",
                },
                rerank: {
                  model: "",
                  useCustomProvider: false,
                  baseUrlMode: "inherit",
                  baseUrl: "",
                  apiKeyMode: "inherit",
                  apiKeyInput: "",
                },
              },
            }),
          },
          ADMIN_EMAIL
        ),
        "/llm-settings/test"
      );

      expect(response.status).toBe(200);
      const payload = await readJson(response);
      expect(payload.ok).toBe(true);
      expect(payload.summary).toContain("测试通过");
      expect(payload.baseUrl).toBe("https://chat.example.test/v1");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("returns an actionable config error when the LLM settings master key is missing", async () => {
    const previousMasterKey = process.env.LLM_SETTINGS_MASTER_KEY;
    delete process.env.LLM_SETTINGS_MASTER_KEY;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/llm-settings",
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              chat: {
                model: "openai/gpt-4.1-mini",
                baseUrl: "https://api.example.test",
                apiKeyInput: "sk-test-chat-123456",
              },
              embedding: {
                model: "openai/text-embedding-3-small",
                useCustomProvider: false,
                baseUrlMode: "inherit",
                baseUrl: "",
                apiKeyMode: "inherit",
                apiKeyInput: "",
              },
              rerank: {
                model: "",
                useCustomProvider: false,
                baseUrlMode: "inherit",
                baseUrl: "",
                apiKeyMode: "inherit",
                apiKeyInput: "",
              },
            }),
          },
          ADMIN_EMAIL
        ),
        "/llm-settings"
      );

      expect(response.status).toBe(503);
      const payload = await readJson(response);
      expect(payload.error.code).toBe("LLM_SETTINGS_MASTER_KEY_MISSING");
      expect(payload.error.message).toContain("LLM_SETTINGS_MASTER_KEY");
    } finally {
      if (previousMasterKey === undefined) {
        delete process.env.LLM_SETTINGS_MASTER_KEY;
      } else {
        process.env.LLM_SETTINGS_MASTER_KEY = previousMasterKey;
      }
    }
  });

  it("returns actionable provider test failures instead of a generic 500", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/chat/completions")) {
        return new Response("bad credentials", { status: 401, statusText: "Unauthorized" });
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/llm-settings/test",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              tier: "chat",
              settings: {
                chat: {
                  model: "openai/gpt-4.1-mini",
                  baseUrl: "https://chat.example.test",
                  apiKeyInput: "sk-chat-test-123456",
                },
                embedding: {
                  model: "",
                  useCustomProvider: false,
                  baseUrlMode: "inherit",
                  baseUrl: "",
                  apiKeyMode: "inherit",
                  apiKeyInput: "",
                },
                rerank: {
                  model: "",
                  useCustomProvider: false,
                  baseUrlMode: "inherit",
                  baseUrl: "",
                  apiKeyMode: "inherit",
                  apiKeyInput: "",
                },
              },
            }),
          },
          ADMIN_EMAIL
        ),
        "/llm-settings/test"
      );

      expect(response.status).toBe(502);
      const payload = await readJson(response);
      expect(payload.error.code).toBe("PROVIDER_TEST_FAILED");
      expect(payload.error.message).toContain("对话模型测试失败：401 Unauthorized bad credentials");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("requires admin auth for /api/admin/preview/posts/:slug and allows draft previews", async () => {
    await seedPost({
      id: "blog/preview-secret.md",
      filePath: "blog/preview-secret.md",
      slug: "preview-secret",
      title: "Preview Secret",
      body: "# Draft only preview",
      draft: true,
      public: false,
      tags: JSON.stringify(["draft", "secret"]),
    });

    const unauthorized = await handleAdminApiRequest(
      buildRequest("/api/admin/preview/posts/preview-secret"),
      "/preview/posts/preview-secret"
    );
    expect(unauthorized.status).toBe(401);

    const forbidden = await handleAdminApiRequest(
      buildRequest("/api/admin/preview/posts/preview-secret", {}, USER_EMAIL),
      "/preview/posts/preview-secret"
    );
    expect(forbidden.status).toBe(403);

    const ok = await handleAdminApiRequest(
      buildRequest("/api/admin/preview/posts/preview-secret", {}, ADMIN_EMAIL),
      "/preview/posts/preview-secret"
    );
    expect(ok.status).toBe(200);
    const payload = await readJson(ok);
    expect(payload.kind).toBe("post");
    expect(payload.slug).toBe("preview-secret");
    expect(payload.title).toBe("Draft only preview");
    expect(payload.draft).toBe(true);
  });

  it("cleans contaminated post bodies for admin preview payloads while preserving draft visibility flags", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/cover.png"), "cover");

    await seedPost({
      id: "blog/preview-contaminated.md",
      filePath: "blog/preview-contaminated.md",
      slug: "preview-contaminated",
      title: "Persisted wrong title",
      excerpt: "Persisted wrong excerpt",
      body: `---
title: USB-C 安全 5V Sink
slug: preview-contaminated
excerpt: 面向作者态预览的摘要。
draft: true
public: false
category: hardware
author: Ivan Li
image: ./assets/cover.png
tags:
  - usb-c
  - sink
---

![1.00](./assets/cover.png)

纯正文第一段。`,
      draft: true,
      public: false,
      category: "hardware",
      author: "Persisted Author",
      image: "./assets/persisted-cover.png",
      tags: JSON.stringify(["preview"]),
    });

    const ok = await handleAdminApiRequest(
      buildRequest("/api/admin/preview/posts/preview-contaminated", {}, ADMIN_EMAIL),
      "/preview/posts/preview-contaminated"
    );

    expect(ok.status).toBe(200);
    const payload = await readJson(ok);
    expect(payload.kind).toBe("post");
    expect(payload.title).toBe("USB-C 安全 5V Sink");
    expect(payload.excerpt).toBe("面向作者态预览的摘要。");
    expect(payload.body).toContain("纯正文第一段。");
    expect(payload.body).not.toContain("title:");
    expect(payload.body).not.toContain("slug:");
    expect(payload.body).not.toContain("draft:");
    expect(payload.body).not.toContain("public:");
    expect(payload.draft).toBe(true);
    expect(payload.public).toBe(false);
  });

  it("serves admin preview assets for contaminated draft posts through an admin-only facade", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/cover.png"), "cover");
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/persisted-cover.png"),
      "persisted-cover"
    );

    await seedPost({
      id: "blog/preview-contaminated-assets.md",
      filePath: "blog/preview-contaminated-assets.md",
      slug: "preview-contaminated-assets",
      title: "Persisted wrong title",
      excerpt: "Persisted wrong excerpt",
      body: `---
title: USB-C 安全 5V Sink
slug: preview-contaminated-assets
excerpt: 面向作者态预览的摘要。
draft: true
public: false
image: ./assets/cover.png
---

![1.00](./assets/cover.png)

纯正文第一段。`,
      draft: true,
      public: false,
      image: "./assets/persisted-cover.png",
      tags: JSON.stringify(["preview"]),
    });

    const preview = await handleAdminApiRequest(
      buildRequest("/api/admin/preview/posts/preview-contaminated-assets", {}, ADMIN_EMAIL),
      "/preview/posts/preview-contaminated-assets"
    );
    expect(preview.status).toBe(200);
    const payload = await readJson(preview);
    const coverHash = buildPublicMediaHash("blog/assets/cover.png", "cover");
    const persistedCoverHash = buildPublicMediaHash("blog/assets/persisted-cover.png", "cover");
    expect(String(payload.image)).toContain(
      `/api/admin/preview/assets/post/preview-contaminated-assets/${coverHash}/wm-b-v5/cover`
    );
    expect(String(payload.image)).not.toContain(persistedCoverHash);
    expect(String(payload.body)).toContain(
      "/api/admin/preview/assets/post/preview-contaminated-assets/"
    );
    expect(payload.media?.cover?.sourcePath).toBe("blog/assets/cover.png");
    expect(String(payload.media?.cover?.variants?.card)).toContain(
      `/api/admin/preview/assets/post/preview-contaminated-assets/${coverHash}/wm-a-v5/card`
    );
    expect(String(payload.media?.cover?.variants?.card)).toContain("/wm-a-v5/card");
    expect(String(payload.media?.cover?.variants?.cover)).toContain(coverHash);
    expect(String(payload.media?.cover?.variants?.cover)).toContain("/wm-b-v5/cover");
    expect(String(payload.media?.primary?.variants?.cover)).toContain(coverHash);
    expect(String(payload.media?.primary?.variants?.cover)).toContain("/wm-b-v5/cover");

    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://localhost";
    try {
      const internalResponse = await handleInternalAssetSourceRequest(
        buildRequest(
          `/_internal/assets/source/post/preview-contaminated-assets/${coverHash}?scope=admin-preview`
        ),
        {
          kind: "post",
          slug: "preview-contaminated-assets",
          mediaHash: coverHash,
        }
      );
      expect(internalResponse.status).toBe(200);
      expect(await internalResponse.text()).toBe("cover");
    } finally {
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
    }

    const unauthorized = await handleAdminApiRequest(
      buildRequest(
        `/api/admin/preview/assets/post/preview-contaminated-assets/${coverHash}/cover.webp`
      ),
      `/preview/assets/post/preview-contaminated-assets/${coverHash}/cover.webp`
    );
    expect(unauthorized.status).toBe(401);

    const forbidden = await handleAdminApiRequest(
      buildRequest(
        `/api/admin/preview/assets/post/preview-contaminated-assets/${coverHash}/cover.webp`,
        {},
        USER_EMAIL
      ),
      `/preview/assets/post/preview-contaminated-assets/${coverHash}/cover.webp`
    );
    expect(forbidden.status).toBe(403);

    const originalFetch = globalThis.fetch;
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://blog:25090";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("http://imagor.example.test/")) {
        expect(init?.method).toBe("GET");
        expect(url).toContain("/fit-in/1600x900/");
        const sourceSegment = new URL(url).pathname.split("/").at(-1) || "";
        expect(sourceSegment.startsWith("b64:")).toBe(true);
        expect(Buffer.from(sourceSegment.slice(4), "base64url").toString()).toBe(
          `http://blog:25090/_internal/assets/source/post/preview-contaminated-assets/${coverHash}?scope=admin-preview`
        );
        return new Response("admin-preview-image", {
          status: 200,
          headers: {
            "content-type": "image/webp",
            "cache-control": "public, max-age=600",
          },
        });
      }
      return originalFetch(input as never, init);
    }) as typeof fetch;

    try {
      const ok = await handleAdminApiRequest(
        buildRequest(
          `/api/admin/preview/assets/post/preview-contaminated-assets/${coverHash}/cover.webp`,
          {},
          ADMIN_EMAIL
        ),
        `/preview/assets/post/preview-contaminated-assets/${coverHash}/cover.webp`
      );

      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-type")).toBe("image/webp");
      expect(await ok.text()).toBe("admin-preview-image");
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("rewrites admin preview video sources to the admin preview assets facade", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/preview-video.mp4"), "video");

    await seedPost({
      id: "blog/preview-video-assets.md",
      filePath: "blog/preview-video-assets.md",
      slug: "preview-video-assets",
      title: "Preview Video Assets",
      body: `---
title: Preview Video Assets
slug: preview-video-assets
draft: true
public: false
---

<video controls src="./assets/preview-video.mp4"></video>`,
      draft: true,
      public: false,
    });

    const preview = await handleAdminApiRequest(
      buildRequest("/api/admin/preview/posts/preview-video-assets", {}, ADMIN_EMAIL),
      "/preview/posts/preview-video-assets"
    );

    expect(preview.status).toBe(200);
    const payload = await readJson(preview);
    expect(String(payload.body)).toContain("/api/admin/preview/assets/post/preview-video-assets/");
    expect(String(payload.body)).not.toContain("/api/public/assets/post/preview-video-assets/");
    expect(Array.isArray(payload.media?.content)).toBe(true);
    const videoItem = payload.media.content.find(
      (item: { playback?: string | null }) => typeof item.playback === "string"
    );
    expect(String(videoItem?.playback)).toContain(
      "/api/admin/preview/assets/post/preview-video-assets/"
    );
    expect(videoItem?.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: expect.stringContaining("/api/admin/preview/assets/post/preview-video-assets/"),
        }),
      ])
    );
  });

  it("falls back to the original local asset for admin preview images when imagor is unavailable", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/admin-preview-cover.png"),
      "cover"
    );

    await seedPost({
      id: "blog/admin-preview-fallback.md",
      filePath: "blog/admin-preview-fallback.md",
      slug: "admin-preview-fallback",
      title: "Admin preview fallback",
      body: "Body",
      draft: true,
      public: false,
      image: "./assets/admin-preview-cover.png",
    });

    const originalFetch = globalThis.fetch;
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("http://imagor.example.test/")) {
        throw new Error("imagor offline");
      }
      return originalFetch(input as never, init);
    }) as typeof fetch;

    try {
      const mediaHash = buildPublicMediaHash("blog/assets/admin-preview-cover.png", "cover");
      const response = await handleAdminApiRequest(
        buildRequest(
          `/api/admin/preview/assets/post/admin-preview-fallback/${mediaHash}/cover.webp`,
          {},
          ADMIN_EMAIL
        ),
        `/preview/assets/post/admin-preview-fallback/${mediaHash}/cover.webp`
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(await response.text()).toBe("cover");
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("reports contaminated rows through the post body contract backfill dry-run without writing the database", async () => {
    await seedPost({
      id: "blog/backfill-preview-contaminated.md",
      filePath: "blog/backfill-preview-contaminated.md",
      slug: "backfill-preview-contaminated",
      title: "Persisted wrong title",
      excerpt: "Persisted wrong excerpt",
      body: `---
title: USB-C Safe 5V Sink
slug: backfill-preview-contaminated
excerpt: backfill excerpt
draft: true
public: false
---

![1.00](./assets/cover.png)

纯正文第一段。`,
      draft: true,
      public: false,
      tags: JSON.stringify(["preview"]),
    });

    const before = await db
      .select()
      .from(posts)
      .where(eq(posts.slug, "backfill-preview-contaminated"))
      .get();
    expect(before?.body.startsWith("---")).toBe(true);

    const result = spawnSync("bun", ["scripts/backfill-post-body-contract.ts"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DB_PATH: TEST_DB_PATH,
      },
      encoding: "utf8",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("mode=dry-run");
    expect(result.stdout).toContain("affected_posts=1");
    expect(result.stdout).toContain("vectorize_slugs=backfill-preview-contaminated");
    expect(result.stdout).toContain("content_hash_rewrites=1");

    const after = await db
      .select()
      .from(posts)
      .where(eq(posts.slug, "backfill-preview-contaminated"))
      .get();
    expect(after?.body).toBe(before?.body);
  });

  it("adds CORS headers for configured Pages frontend origins", async () => {
    await seedPost({
      id: "blog/cors-visible.md",
      filePath: "blog/cors-visible.md",
      slug: "cors-visible",
      title: "CORS Visible",
      body: "Visible over public API",
      public: true,
    });

    const preflight = await handlePublicApiRequest(
      buildRequest(
        "/api/public/memos",
        {
          method: "OPTIONS",
          headers: {
            origin: "https://pages.example.test",
            "access-control-request-headers": "content-type",
          },
        },
        ADMIN_EMAIL
      ),
      "/memos"
    );

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://pages.example.test");
    expect(preflight.headers.get("access-control-allow-credentials")).toBe("true");

    const response = await handlePublicApiRequest(
      buildRequest(
        "/api/public/posts?limit=1",
        {
          headers: {
            origin: "https://pages.example.test",
          },
        },
        ADMIN_EMAIL
      ),
      "/posts"
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://pages.example.test");
  });

  it("returns OAuth cancellation to the original page", async () => {
    if (!db) throw new Error("Database has not been initialised");
    const originalReaderEnv = {
      clientId: process.env.GITHUB_READER_CLIENT_ID,
      clientSecret: process.env.GITHUB_READER_CLIENT_SECRET,
      callbackUrl: process.env.GITHUB_READER_CALLBACK_URL,
    };
    process.env.GITHUB_READER_CLIENT_ID = "reader-client-id";
    process.env.GITHUB_READER_CLIENT_SECRET = "reader-client-secret";
    process.env.GITHUB_READER_CALLBACK_URL =
      "http://localhost/api/public/reader-auth/github/callback";
    await db.delete(readerOAuthAttempts);

    try {
      const returnTo = "http://localhost/memos/demo/?draft=1#comments";
      const startResponse = await handlePublicApiRequest(
        buildRequest(
          `/api/public/reader-auth/github/start?returnTo=${encodeURIComponent(returnTo)}`,
          { headers: { origin: "http://localhost" } }
        ),
        "/reader-auth/github/start"
      );
      expect(startResponse.status).toBe(302);
      const authorizeUrl = new URL(startResponse.headers.get("location") ?? "");
      const state = authorizeUrl.searchParams.get("state");
      const cookie = startResponse.headers.get("set-cookie")?.split(";")[0];
      expect(state).toBeTruthy();
      expect(cookie).toContain("reader_oauth_state=");

      const cancelResponse = await handlePublicApiRequest(
        buildRequest(
          `/api/public/reader-auth/github/callback?state=${encodeURIComponent(state as string)}&error=access_denied`,
          { headers: { cookie: cookie as string } }
        ),
        "/reader-auth/github/callback"
      );
      expect(cancelResponse.status).toBe(302);
      expect(cancelResponse.headers.get("location")).toBe(
        "http://localhost/memos/demo/?draft=1&reader_auth_error=cancelled#comments"
      );
      expect(cancelResponse.headers.get("set-cookie")).toContain("reader_oauth_state=");
    } finally {
      await db.delete(readerOAuthAttempts);
      if (originalReaderEnv.clientId === undefined) delete process.env.GITHUB_READER_CLIENT_ID;
      else process.env.GITHUB_READER_CLIENT_ID = originalReaderEnv.clientId;
      if (originalReaderEnv.clientSecret === undefined)
        delete process.env.GITHUB_READER_CLIENT_SECRET;
      else process.env.GITHUB_READER_CLIENT_SECRET = originalReaderEnv.clientSecret;
      if (originalReaderEnv.callbackUrl === undefined)
        delete process.env.GITHUB_READER_CALLBACK_URL;
      else process.env.GITHUB_READER_CALLBACK_URL = originalReaderEnv.callbackUrl;
    }
  });

  it("rejects cross-site navigation from starting an admin GitHub binding", async () => {
    const response = await handlePublicApiRequest(
      buildRequest(
        "/api/public/reader-auth/github/binding/start",
        { headers: { "sec-fetch-site": "cross-site" } },
        ADMIN_EMAIL
      ),
      "/reader-auth/github/binding/start"
    );

    expect(response.status).toBe(403);
    expect(await readJson(response)).toMatchObject({ code: "FORBIDDEN" });
  });

  it("binds GitHub through the admin callback and identifies the reader session", async () => {
    if (!db) throw new Error("Database has not been initialised");
    const originalFetch = globalThis.fetch;
    const originalReaderEnv = {
      clientId: process.env.GITHUB_READER_CLIENT_ID,
      clientSecret: process.env.GITHUB_READER_CLIENT_SECRET,
      callbackUrl: process.env.GITHUB_READER_CALLBACK_URL,
    };
    process.env.GITHUB_READER_CLIENT_ID = "reader-client-id";
    process.env.GITHUB_READER_CLIENT_SECRET = "reader-client-secret";
    process.env.GITHUB_READER_CALLBACK_URL =
      "http://localhost/api/public/reader-auth/github/callback";
    await db.delete(readerOAuthAttempts);
    await db.delete(readerSessions);
    await db.delete(readers);
    await db.delete(adminGithubBindingEvents);
    await db.delete(adminGithubBindings);

    try {
      const startResponse = await handlePublicApiRequest(
        buildRequest(
          "/api/public/reader-auth/github/binding/start?returnTo=http%3A%2F%2Flocalhost%2Fadmin%2Fgithub-binding",
          { headers: { "sec-fetch-site": "same-origin" } },
          ADMIN_EMAIL
        ),
        "/reader-auth/github/binding/start"
      );
      expect(startResponse.status).toBe(302);
      const authorizeUrl = new URL(startResponse.headers.get("location") ?? "");
      const state = authorizeUrl.searchParams.get("state");
      const cookie = startResponse.headers.get("set-cookie")?.split(";")[0];
      expect(authorizeUrl.searchParams.get("scope")).toBeNull();
      expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
      expect(cookie).toContain("reader_binding_oauth_state=");

      globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes("access_token"))
            return Response.json({ access_token: "one-shot-token" });
          if (url === "https://api.github.com/user") {
            return Response.json({
              id: 81001,
              login: "http-bound-admin",
              name: "HTTP Bound Admin",
              avatar_url: null,
              html_url: "https://github.com/http-bound-admin",
            });
          }
          throw new Error(`unexpected OAuth request: ${url}`);
        },
        { preconnect: originalFetch.preconnect }
      ) as typeof fetch;

      const callbackResponse = await handlePublicApiRequest(
        buildRequest(
          `/api/public/reader-auth/github/callback?state=${encodeURIComponent(state as string)}&code=oauth-code`,
          { headers: { cookie: cookie as string, origin: "http://localhost" } },
          ADMIN_EMAIL
        ),
        "/reader-auth/github/callback"
      );
      expect(callbackResponse.status).toBe(302);
      expect(callbackResponse.headers.get("location")).toBe(
        "http://localhost/admin/github-binding?binding=success"
      );
      const sessionCookie = callbackResponse.headers
        .getSetCookie()
        .find((value) => value.startsWith("reader_session_id="))
        ?.split(";")[0];
      expect(sessionCookie).toBeTruthy();
      expect(callbackResponse.headers.get("set-cookie")).not.toContain("one-shot-token");

      const meResponse = await handlePublicApiRequest(
        buildRequest(
          "/api/public/reader-auth/me",
          { headers: { cookie: sessionCookie as string } },
          ADMIN_EMAIL
        ),
        "/reader-auth/me"
      );
      expect(meResponse.status).toBe(200);
      expect(await meResponse.json()).toMatchObject({
        isAdminAuthor: true,
        reader: { githubId: "81001", githubLogin: "http-bound-admin" },
      });
    } finally {
      globalThis.fetch = originalFetch;
      await db.delete(readerOAuthAttempts);
      await db.delete(readerSessions);
      await db.delete(readers);
      await db.delete(adminGithubBindingEvents);
      await db.delete(adminGithubBindings);
      if (originalReaderEnv.clientId === undefined) delete process.env.GITHUB_READER_CLIENT_ID;
      else process.env.GITHUB_READER_CLIENT_ID = originalReaderEnv.clientId;
      if (originalReaderEnv.clientSecret === undefined)
        delete process.env.GITHUB_READER_CLIENT_SECRET;
      else process.env.GITHUB_READER_CLIENT_SECRET = originalReaderEnv.clientSecret;
      if (originalReaderEnv.callbackUrl === undefined)
        delete process.env.GITHUB_READER_CALLBACK_URL;
      else process.env.GITHUB_READER_CALLBACK_URL = originalReaderEnv.callbackUrl;
    }
  });

  it("exports a live public snapshot from /api/public/snapshot", async () => {
    await seedPost({
      id: "blog/http-snapshot-post.md",
      filePath: "blog/http-snapshot-post.md",
      slug: "http-snapshot-post",
      type: "post",
      title: "HTTP Snapshot Post",
      excerpt: "snapshot post excerpt",
      body: "snapshot post body",
      public: true,
      draft: false,
      tags: JSON.stringify(["Hardware/DC-DC", "Project/Pages"]),
    });

    await seedPost({
      id: "Memos/http-snapshot-memo.md",
      filePath: "Memos/http-snapshot-memo.md",
      slug: "http-snapshot-memo",
      type: "memo",
      title: "HTTP Snapshot Memo",
      excerpt: "snapshot memo excerpt",
      body: "# memo body\n\n#Hardware/DC-DC",
      public: true,
      draft: false,
      tags: JSON.stringify(["Hardware/DC-DC"]),
      source: "local",
    });

    const response = await handlePublicApiRequest(
      buildRequest(
        "/api/public/snapshot",
        {
          headers: {
            origin: "https://pages.example.test",
          },
        },
        ADMIN_EMAIL
      ),
      "/snapshot"
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe("https://pages.example.test");

    const payload = await readJson(response);
    expect(typeof payload.generatedAt).toBe("string");
    expect(Array.isArray(payload.posts)).toBe(true);
    expect(Array.isArray(payload.memos)).toBe(true);
    const snapshotPost = payload.posts.find(
      (post: { slug: string }) => post.slug === "http-snapshot-post"
    );
    const snapshotMemo = payload.memos.find(
      (memo: { slug: string }) => memo.slug === "http-snapshot-memo"
    );

    expect(snapshotPost?.filePath).toBe("blog/http-snapshot-post.md");
    expect(snapshotMemo?.filePath).toBe("Memos/http-snapshot-memo.md");
  }, 60_000);

  it("keeps public draft memos out of the published snapshot and static pages", async () => {
    const publishedAt = Date.UTC(2026, 0, 10);
    for (let index = 0; index < 10; index += 1) {
      await seedPost({
        id: `Memos/published-snapshot-${index}.md`,
        filePath: `Memos/published-snapshot-${index}.md`,
        slug: `published-snapshot-${index}`,
        type: "memo",
        title: `Published snapshot ${index}`,
        body: `Published body ${index}`,
        publishDate: publishedAt - index,
        public: true,
        draft: false,
        tags: JSON.stringify([]),
      });
    }
    await seedPost({
      id: "Memos/public-draft-snapshot.md",
      filePath: "Memos/public-draft-snapshot.md",
      slug: "public-draft-snapshot",
      type: "memo",
      title: "SECRET DRAFT TITLE",
      body: "SECRET DRAFT BODY",
      publishDate: publishedAt - 100,
      public: true,
      draft: true,
      tags: JSON.stringify([]),
    });

    const response = await handlePublicApiRequest(
      buildRequest("/api/public/snapshot"),
      "/snapshot"
    );
    expect(response.status).toBe(200);
    const snapshot = await readJson(response);
    const pages = buildPublicMemoStaticPages(snapshot.memos);
    const generatedPageJson = JSON.stringify(pages);

    expect(generatedPageJson).not.toContain("SECRET DRAFT TITLE");
    expect(generatedPageJson).not.toContain("SECRET DRAFT BODY");
    expect(snapshot.memos.map((memo: { slug: string }) => memo.slug)).not.toContain(
      "public-draft-snapshot"
    );
    expect(pages).toEqual([]);
  }, 60_000);

  it("does not serve a public draft memo through the guest detail API", async () => {
    await seedPost({
      id: "Memos/public-draft-detail.md",
      filePath: "Memos/public-draft-detail.md",
      slug: "public-draft-detail",
      type: "memo",
      title: "SECRET DRAFT TITLE",
      body: "SECRET DRAFT BODY",
      public: true,
      draft: true,
      tags: JSON.stringify([]),
    });

    const guestResponse = await handlePublicApiRequest(
      buildRequest("/api/public/memos/public-draft-detail"),
      "/memos/public-draft-detail"
    );
    const missingResponse = await handlePublicApiRequest(
      buildRequest("/api/public/memos/missing-public-draft-detail"),
      "/memos/missing-public-draft-detail"
    );

    expect(guestResponse.status).toBe(missingResponse.status);
    expect(guestResponse.status).toBe(404);
    expect(await guestResponse.text()).not.toContain("SECRET DRAFT BODY");

    const adminResponse = await handlePublicApiRequest(
      buildRequest("/api/public/memos/public-draft-detail", {}, ADMIN_EMAIL),
      "/memos/public-draft-detail"
    );
    expect(adminResponse.status).toBe(200);
    expect(await adminResponse.text()).toContain("SECRET DRAFT BODY");
  });

  it("rewrites public snapshot media fields to assets facade urls", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/public-cover.png"), "cover");
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/public-media-post.md"), "content");

    await seedPost({
      id: "blog/public-media-post.md",
      filePath: "blog/public-media-post.md",
      slug: "public-media-post",
      type: "post",
      title: "Public Media Post",
      body: "![inline](./assets/public-cover.png)",
      image: "./assets/public-cover.png",
      public: true,
      draft: false,
    });

    const response = await handlePublicApiRequest(
      buildRequest("/api/public/snapshot"),
      "/snapshot"
    );
    expect(response.status).toBe(200);

    const payload = await readJson(response);
    const snapshotPost = payload.posts.find(
      (post: { slug: string }) => post.slug === "public-media-post"
    );
    expect(snapshotPost?.image).toContain("/api/public/assets/post/public-media-post/");
    expect(snapshotPost?.image).not.toContain("/api/files/");
    expect(snapshotPost?.image).toContain("/wm-b-v5/cover");
    expect(snapshotPost?.media?.cover?.variants?.card).toContain(
      "/api/public/assets/post/public-media-post/"
    );
    expect(snapshotPost?.media?.cover?.variants?.card).not.toContain("/wm-");
    expect(snapshotPost?.media?.cover?.variants?.cover).toContain(
      "/api/public/assets/post/public-media-post/"
    );
    expect(snapshotPost?.media?.cover?.variants?.cover).toContain("/wm-b-v5/cover");
    expect(snapshotPost?.media?.cover?.presentations?.cover?.a).toContain("/wm-a-v5/cover");
    expect(snapshotPost?.media?.cover?.presentations?.cover?.b).toContain("/wm-b-v5/cover");
    const coverSources = snapshotPost?.media?.cover?.sources ?? [];
    const cardSource = coverSources.find(
      (source: { variant: string }) => source.variant === "card"
    );
    const detailCoverSource = coverSources.find(
      (source: { variant: string }) => source.variant === "cover"
    );
    expect(cardSource?.url).toMatch(/\/wm-a-v5\/card\./);
    expect(detailCoverSource?.url).toMatch(/\/wm-b-v5\/cover\./);
    expect(snapshotPost?.media?.content?.[0]?.presentations?.content?.a).toContain(
      "/wm-a-v5/content"
    );
    expect(snapshotPost?.media?.content?.[0]?.presentations?.content?.b).toContain(
      "/wm-b-v5/content"
    );

    const listResponse = await handlePublicApiRequest(
      buildRequest("/api/public/posts?limit=50"),
      "/posts"
    );
    expect(listResponse.status).toBe(200);
    const listPayload = await readJson(listResponse);
    const listPost = listPayload.posts.find(
      (post: { slug: string }) => post.slug === "public-media-post"
    );
    expect(listPost?.image).toContain("/wm-b-v5/cover");
    expect(listPost?.media?.cover?.variants?.card).not.toContain("/wm-");
  }, 30_000);

  it("omits local public content whose media source is missing", async () => {
    await seedPost({
      id: "Memos/missing-public-media.md",
      filePath: "Memos/missing-public-media.md",
      slug: "missing-public-media",
      type: "memo",
      title: "Missing Public Media",
      body: "![missing](./assets/does-not-exist.png)",
      public: true,
      draft: false,
      source: "local",
    });

    const response = await handlePublicApiRequest(
      buildRequest("/api/public/snapshot"),
      "/snapshot"
    );
    expect(response.status).toBe(200);

    const payload = await readJson(response);
    expect(
      payload.memos.some((memo: { slug: string }) => memo.slug === "missing-public-media")
    ).toBe(false);
  }, 30_000);

  it("omits local public media when the content source file is missing", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "Memos/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "Memos/assets/existing.png"), "image");

    await seedPost({
      id: "Memos/missing-content-source.md",
      filePath: "Memos/missing-content-source.md",
      slug: "missing-content-source",
      type: "memo",
      title: "Missing Content Source",
      body: "![existing](./assets/existing.png)",
      public: true,
      draft: false,
      source: "local",
    });

    const response = await handlePublicApiRequest(
      buildRequest("/api/public/snapshot"),
      "/snapshot"
    );
    expect(response.status).toBe(200);

    const payload = await readJson(response);
    expect(
      payload.memos.some((memo: { slug: string }) => memo.slug === "missing-content-source")
    ).toBe(false);
  }, 30_000);

  it("rewrites legacy files-api memo content to facade urls in public snapshot and internal source", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "Memos/assets"), { recursive: true });
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "Memos/assets/inline-legacy.png"),
      "legacy-image"
    );
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "Memos/legacy-webdav-memo.md"), "content");

    await seedPost({
      id: "Memos/legacy-webdav-memo.md",
      filePath: "Memos/legacy-webdav-memo.md",
      slug: "legacy-webdav-memo",
      type: "memo",
      title: "Legacy WebDAV Memo",
      body: "![legacy](/api/files/webdav/Memos/assets/inline-legacy.png)",
      public: true,
      draft: false,
    });

    const snapshotResponse = await handlePublicApiRequest(
      buildRequest("/api/public/snapshot"),
      "/snapshot"
    );
    expect(snapshotResponse.status).toBe(200);

    const snapshotPayload = await readJson(snapshotResponse);
    const snapshotMemo = snapshotPayload.memos.find(
      (memo: { slug: string }) => memo.slug === "legacy-webdav-memo"
    );
    expect(snapshotMemo?.content).toContain("/api/public/assets/memo/legacy-webdav-memo/");
    expect(snapshotMemo?.content).not.toContain("/api/files/");

    const mediaHash = buildPublicMediaHash("Memos/assets/inline-legacy.png", "content");
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://localhost";
    try {
      const internalResponse = await handleInternalAssetSourceRequest(
        buildRequest(`/_internal/assets/source/memo/legacy-webdav-memo/${mediaHash}`),
        {
          kind: "memo",
          slug: "legacy-webdav-memo",
          mediaHash,
        }
      );

      expect(internalResponse.status).toBe(200);
      expect(await internalResponse.text()).toBe("legacy-image");
    } finally {
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
    }
  }, 30_000);

  it("indexes rewritten markdown and html media links for public snapshot internal source", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/link-photo.png"),
      "link-photo"
    );
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/link-clip.mp4"), "link-clip");
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/link-media-post.md"), "content");

    await seedPost({
      id: "blog/link-media-post.md",
      filePath: "blog/link-media-post.md",
      slug: "link-media-post",
      type: "post",
      title: "Link Media Post",
      body: [
        "[photo](./assets/link-photo.png)",
        "",
        '<a href="./assets/link-clip.mp4#watch">clip</a>',
      ].join("\n"),
      public: true,
      draft: false,
    });

    const snapshotResponse = await handlePublicApiRequest(
      buildRequest("/api/public/snapshot"),
      "/snapshot"
    );
    expect(snapshotResponse.status).toBe(200);

    const snapshotPayload = await readJson(snapshotResponse);
    const snapshotPost = snapshotPayload.posts.find(
      (post: { slug: string }) => post.slug === "link-media-post"
    );
    expect(snapshotPost?.body).toContain("/api/public/assets/post/link-media-post/");
    expect(snapshotPost?.body).toContain("/content.webp");
    expect(snapshotPost?.body).toContain("/play.mp4");
    expect(snapshotPost?.body).not.toContain("./assets/link-photo.png");
    expect(snapshotPost?.body).not.toContain("./assets/link-clip.mp4");

    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://localhost";
    try {
      const imageHash = buildPublicMediaHash("blog/assets/link-photo.png", "content");
      const imageResponse = await handleInternalAssetSourceRequest(
        buildRequest(`/_internal/assets/source/post/link-media-post/${imageHash}`),
        {
          kind: "post",
          slug: "link-media-post",
          mediaHash: imageHash,
        }
      );
      expect(imageResponse.status).toBe(200);
      expect(await imageResponse.text()).toBe("link-photo");

      const videoHash = buildPublicMediaHash("blog/assets/link-clip.mp4", "playback");
      const videoResponse = await handleInternalAssetSourceRequest(
        buildRequest(`/_internal/assets/source/post/link-media-post/${videoHash}`),
        {
          kind: "post",
          slug: "link-media-post",
          mediaHash: videoHash,
        }
      );
      expect(videoResponse.status).toBe(200);
      expect(await videoResponse.text()).toBe("link-clip");
    } finally {
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
    }
  }, 30_000);

  it("rewrites local media urls to the public facade for public rows", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/local-cover.png"), "cover");
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/local-media-post.md"), "content");

    await seedPost({
      id: "blog/local-media-post.md",
      filePath: "blog/local-media-post.md",
      slug: "local-media-post",
      type: "post",
      title: "Local Media Post",
      body: "![inline](./assets/local-cover.png)",
      image: "./assets/local-cover.png",
      public: true,
      draft: false,
      source: "local",
    });

    const response = await handlePublicApiRequest(
      buildRequest("/api/public/snapshot"),
      "/snapshot"
    );
    expect(response.status).toBe(200);

    const payload = await readJson(response);
    const snapshotPost = payload.posts.find(
      (post: { slug: string }) => post.slug === "local-media-post"
    );
    expect(snapshotPost?.image).toContain("/api/public/assets/post/local-media-post/");
    expect(snapshotPost?.image).not.toContain("/api/files/");
    expect(snapshotPost?.media?.cover?.variants?.cover).toContain(
      "/api/public/assets/post/local-media-post/"
    );
  }, 30_000);

  it("proxies public facade image requests through imagorvideo without redirecting", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/facade-cover.png"), "cover");

    await seedPost({
      id: "blog/facade-post.md",
      filePath: "blog/facade-post.md",
      slug: "facade-post",
      type: "post",
      title: "Facade Post",
      image: "./assets/facade-cover.png",
      body: "Body",
      public: true,
      draft: false,
    });

    const originalFetch = globalThis.fetch;
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://blog:25090";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_SECRET = "test-source-secret";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("http://imagor.example.test/")) {
        expect(init?.method).toBe("GET");
        if (url.includes("/fit-in/960x640/")) {
          expect(url).not.toContain("watermark(");
        } else {
          expect(url).toContain("/fit-in/1600x900/");
          expect(url).toContain("watermark(");
        }
        expect(url).toContain("filters:");
        const sourceSegment = new URL(url).pathname.split("/").at(-1) || "";
        expect(sourceSegment.startsWith("b64:")).toBe(true);
        expect(Buffer.from(sourceSegment.slice(4), "base64url").toString()).toBe(
          `http://blog:25090/_internal/assets/source/post/facade-post/${buildPublicMediaHash("blog/assets/facade-cover.png", "cover")}?source-token=test-source-secret`
        );
        return new Response("optimized-image", {
          status: 200,
          headers: {
            "content-type": "image/webp",
            "cache-control": "public, max-age=600",
          },
        });
      }
      return originalFetch(input as never, init);
    }) as typeof fetch;

    try {
      const mediaHash = buildPublicMediaHash("blog/assets/facade-cover.png", "cover");
      const response = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/facade-post/${mediaHash}/card.webp`),
        `/assets/post/facade-post/${mediaHash}/card.webp`
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/webp");
      expect(response.headers.get("cache-control")).toBe("public, max-age=600");
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toBe("optimized-image");

      const detailResponse = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/facade-post/${mediaHash}/cover.webp`),
        `/assets/post/facade-post/${mediaHash}/cover.webp`
      );
      expect(detailResponse.status).toBe(200);
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_SECRET;
      globalThis.fetch = originalFetch;
    }
  });

  it("keeps list card covers clean while watermarking detail cover candidates", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    await sharp({
      create: {
        width: 800,
        height: 400,
        channels: 3,
        background: { r: 40, g: 80, b: 60 },
      },
    })
      .png()
      .toFile(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/versioned-cover.png"));

    await seedPost({
      id: "blog/versioned-logo-post.md",
      filePath: "blog/versioned-logo-post.md",
      slug: "versioned-logo-post",
      type: "post",
      title: "Versioned Logo Post",
      image: "./assets/versioned-cover.png",
      body: "Body",
      public: true,
      draft: false,
    });

    const originalFetch = globalThis.fetch;
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://blog:25090";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(init?.method ?? "GET").toBe("GET");
      expect(url).toContain("strip_exif()");
      if (url.includes("/fit-in/960x640/")) {
        expect(url).not.toContain("watermark(");
      } else {
        expect(url).toContain("/fit-in/1600x900/");
        expect(url).toContain("watermark(");
      }
      return new Response("versioned-image", {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    }) as typeof fetch;

    try {
      const mediaHash = buildPublicMediaHash("blog/assets/versioned-cover.png", "cover");
      const cardResponse = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/versioned-logo-post/${mediaHash}/card.webp`),
        `/assets/post/versioned-logo-post/${mediaHash}/card.webp`
      );
      expect(cardResponse.status).toBe(200);
      const response = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/versioned-logo-post/${mediaHash}/wm-b-v4/cover.webp`),
        `/assets/post/versioned-logo-post/${mediaHash}/wm-b-v4/cover.webp`
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("versioned-image");
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("uses signed imagor metadata for versioned video poster dimensions", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/video-poster.mp4"), "video");

    await seedPost({
      id: "blog/video-meta-post.md",
      filePath: "blog/video-meta-post.md",
      slug: "video-meta-post",
      type: "post",
      title: "Video Meta Post",
      image: "./assets/video-poster.mp4",
      body: "Body",
      public: true,
      draft: false,
    });

    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://blog:25090";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requests.push(url);
      expect(init?.method ?? "GET").toBe("GET");
      if (requests.length === 1) {
        expect(url).toContain("/meta/fit-in/1600x900/filters:frame(0)/");
        expect(init?.headers).toMatchObject({ accept: "application/json" });
        return Response.json({ width: 1600, height: 900 });
      }
      expect(url).toContain("/fit-in/1600x900/filters:frame(0):format(webp):watermark(");
      expect(url).toContain(
        Buffer.from("http://blog:25090/watermark-ivanli-b.v1.svg").toString("base64url")
      );
      expect(url).toContain(
        `watermark(b64:${Buffer.from("http://blog:25090/watermark-ivanli-b.v1.svg").toString("base64url")},-32,-32,36,18,100)`
      );
      expect(url).toContain(":strip_exif()/");
      return new Response("versioned-video-poster", {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    }) as typeof fetch;

    try {
      const mediaHash = buildPublicMediaHash("blog/assets/video-poster.mp4", "cover");
      const response = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/video-meta-post/${mediaHash}/wm-b-v2/cover.webp`),
        `/assets/post/video-meta-post/${mediaHash}/wm-b-v2/cover.webp`
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("versioned-video-poster");
      expect(requests).toHaveLength(2);
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("analyzes a signed video frame before selecting the v3 poster watermark", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/video-adaptive-poster.mp4"),
      "video"
    );

    await seedPost({
      id: "blog/video-adaptive-post.md",
      filePath: "blog/video-adaptive-post.md",
      slug: "video-adaptive-post",
      type: "post",
      title: "Video Adaptive Post",
      image: "./assets/video-adaptive-poster.mp4",
      body: "Body",
      public: true,
      draft: false,
    });

    const analysisPng = await sharp({
      create: { width: 1600, height: 900, channels: 3, background: { r: 246, g: 246, b: 246 } },
    })
      .png()
      .toBuffer();
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://blog:25090";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requests.push(url);
      expect(init?.method ?? "GET").toBe("GET");
      if (requests.length === 1) {
        expect(url).toContain("/meta/fit-in/1600x900/filters:frame(0)/");
        return Response.json({ width: 1600, height: 900 });
      }
      if (requests.length === 2) {
        expect(url).toContain("/fit-in/1600x900/filters:frame(0):format(png)/");
        expect(init?.headers).toMatchObject({ accept: "image/png" });
        return new Response(analysisPng, { status: 200, headers: { "content-type": "image/png" } });
      }
      expect(url).toContain(
        Buffer.from("http://blog:25090/watermark-ivanli-b.dark.v3.svg").toString("base64url")
      );
      expect(url).toContain("/fit-in/1600x900/filters:frame(0):format(webp):watermark(");
      return new Response("versioned-video-poster", {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    }) as typeof fetch;

    try {
      const mediaHash = buildPublicMediaHash("blog/assets/video-adaptive-poster.mp4", "cover");
      const response = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/video-adaptive-post/${mediaHash}/wm-b-v3/cover.webp`),
        `/assets/post/video-adaptive-post/${mediaHash}/wm-b-v3/cover.webp`
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("versioned-video-poster");
      expect(requests).toHaveLength(3);
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("rejects an oversized video analysis stream before buffering the full body", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/video-oversized-analysis.mp4"),
      "video"
    );

    await seedPost({
      id: "blog/video-oversized-analysis.md",
      filePath: "blog/video-oversized-analysis.md",
      slug: "video-oversized-analysis",
      type: "post",
      title: "Video Oversized Analysis",
      image: "./assets/video-oversized-analysis.mp4",
      body: "Body",
      public: true,
      draft: false,
    });

    let chunks = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks += 1;
        if (chunks > 3) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(8 * 1024 * 1024));
      },
    });
    const originalFetch = globalThis.fetch;
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://blog:25090";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/meta/")) return Response.json({ width: 1600, height: 900 });
      return new Response(oversizedStream, {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }) as typeof fetch;

    try {
      const mediaHash = buildPublicMediaHash("blog/assets/video-oversized-analysis.mp4", "cover");
      const response = await handlePublicApiRequest(
        buildRequest(
          `/api/public/assets/post/video-oversized-analysis/${mediaHash}/wm-b-v3/cover.webp`
        ),
        `/assets/post/video-oversized-analysis/${mediaHash}/wm-b-v3/cover.webp`
      );
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: "Public media processor unavailable" });
      expect(chunks).toBeLessThanOrEqual(4);
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("never serves private rows through the public asset facade", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/private-public-cover.png"),
      "cover"
    );

    await seedPost({
      id: "blog/private-public-facade.md",
      filePath: "blog/private-public-facade.md",
      slug: "private-public-facade",
      type: "post",
      title: "Private Public Facade",
      image: "./assets/private-public-cover.png",
      body: "Body",
      public: false,
      draft: true,
    });

    const mediaHash = buildPublicMediaHash("blog/assets/private-public-cover.png", "cover");
    for (const email of [undefined, ADMIN_EMAIL]) {
      const response = await handlePublicApiRequest(
        buildRequest(
          `/api/public/assets/post/private-public-facade/${mediaHash}/cover.webp`,
          {},
          email
        ),
        `/assets/post/private-public-facade/${mediaHash}/cover.webp`
      );
      expect(response.status).toBe(404);
    }
  });

  it("rejects unregistered public render identities", async () => {
    const response = await handlePublicApiRequest(
      buildRequest("/api/public/assets/post/any-slug/abc123/wm-c-v1/cover.webp"),
      "/assets/post/any-slug/abc123/wm-c-v1/cover.webp"
    );
    expect(response.status).toBe(404);
  });

  it("rejects render identities on controlled playback URLs", async () => {
    const response = await handlePublicApiRequest(
      buildRequest("/api/public/assets/post/any-slug/abc123/wm-a-v1/play.mp4"),
      "/assets/post/any-slug/abc123/wm-a-v1/play.mp4"
    );
    expect(response.status).toBe(404);
  });

  it("never serves draft memos through the public asset facade", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "Memos/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "Memos/assets/draft-cover.png"), "cover");

    await seedPost({
      id: "Memos/draft-public-facade.md",
      filePath: "Memos/draft-public-facade.md",
      slug: "draft-public-facade",
      type: "memo",
      title: "Draft Public Facade",
      image: "./assets/draft-cover.png",
      body: "Body",
      public: true,
      draft: true,
    });

    const mediaHash = buildPublicMediaHash("Memos/assets/draft-cover.png", "cover");
    const response = await handlePublicAssetFacadeRequest(
      buildRequest(`/api/public/assets/memo/draft-public-facade/${mediaHash}/cover.webp`),
      {
        kind: "memo",
        slug: "draft-public-facade",
        mediaHash,
        variant: "cover",
        ext: "webp",
      }
    );
    expect(response.status).toBe(404);
  });

  it("falls back to the original admin preview asset on imagor HTTP failures", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/admin-fallback-cover.png"),
      "cover"
    );

    await seedPost({
      id: "blog/admin-fallback-cover.md",
      filePath: "blog/admin-fallback-cover.md",
      slug: "admin-fallback-cover",
      type: "post",
      title: "Admin Fallback Cover",
      image: "./assets/admin-fallback-cover.png",
      body: "Body",
      public: false,
      draft: true,
    });

    const originalFetch = globalThis.fetch;
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("http://imagor.example.test/")) {
        expect(init?.method).toBe("GET");
        return new Response("imagor unavailable", { status: 503 });
      }
      return originalFetch(input as never, init);
    }) as typeof fetch;

    try {
      const mediaHash = buildPublicMediaHash("blog/assets/admin-fallback-cover.png", "cover");
      const response = await handleAdminApiRequest(
        buildRequest(
          `/api/admin/preview/assets/post/admin-fallback-cover/${mediaHash}/cover.webp`,
          {},
          ADMIN_EMAIL
        ),
        `/preview/assets/post/admin-fallback-cover/${mediaHash}/cover.webp`
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(await response.text()).toBe("cover");
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("resolves a public media hash only through the slug that owns it", async () => {
    // A type can no longer own two rows with one slug (ADR 0046), so the media route resolves
    // the hash against the single owning row and never against a namesake.
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/duplicate-old.png"), "old");
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/duplicate-current.png"),
      "current"
    );
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/duplicate-old.md"), "old");
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/duplicate-current.md"), "current");

    await seedPost({
      id: "blog/duplicate-old.md",
      filePath: "blog/duplicate-old.md",
      slug: "duplicate-media-post-old",
      type: "post",
      title: "Duplicate Media Post (old)",
      body: "![old](./assets/duplicate-old.png)",
      public: true,
      draft: false,
    });
    await seedPost({
      id: "blog/duplicate-current.md",
      filePath: "blog/duplicate-current.md",
      slug: "duplicate-media-post",
      type: "post",
      title: "Duplicate Media Post (current)",
      body: "![current](./assets/duplicate-current.png)",
      public: true,
      draft: false,
    });

    const mediaHash = buildPublicMediaHash("blog/assets/duplicate-current.png", "content");
    const foreignHash = buildPublicMediaHash("blog/assets/duplicate-old.png", "content");
    const originalFetch = globalThis.fetch;
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toContain(`/${mediaHash}`);
      return new Response("optimized-image", {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    }) as typeof fetch;

    try {
      const response = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/duplicate-media-post/${mediaHash}/content.webp`),
        `/assets/post/duplicate-media-post/${mediaHash}/content.webp`
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("optimized-image");

      const namesake = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/duplicate-media-post/${foreignHash}/content.webp`),
        `/assets/post/duplicate-media-post/${foreignHash}/content.webp`
      );
      expect(namesake.status).toBe(404);
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("renders a local derivative when imagor rejects an oversized animated source", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "Memos/assets"), { recursive: true });
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "Memos/assets/large-frame.png"),
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
        "base64"
      )
    );
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "Memos/large-frame.md"), "content");
    await seedPost({
      id: "Memos/large-frame.md",
      filePath: "Memos/large-frame.md",
      slug: "large-frame",
      type: "memo",
      title: "Large Frame",
      body: "![image](./assets/large-frame.png)",
      public: true,
      draft: false,
    });

    const originalFetch = globalThis.fetch;
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    globalThis.fetch = (async () =>
      new Response('{"message":"maximum resolution exceeded"}', { status: 422 })) as typeof fetch;

    try {
      const mediaHash = buildPublicMediaHash("Memos/assets/large-frame.png", "content");
      const response = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/memo/large-frame/${mediaHash}/content.webp`),
        `/assets/memo/large-frame/${mediaHash}/content.webp`
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/webp");
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("applies versioned local Logo watermarks after orientation and size thresholds", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    const cases = [
      {
        name: "narrow",
        width: 239,
        height: 400,
        background: { r: 40, g: 80, b: 60 },
        expectedWatermark: false,
      },
      {
        name: "short",
        width: 400,
        height: 159,
        background: { r: 40, g: 80, b: 60 },
        expectedWatermark: false,
      },
      {
        name: "small-area",
        width: 300,
        height: 200,
        background: { r: 40, g: 80, b: 60 },
        expectedWatermark: false,
      },
      {
        name: "eligible",
        width: 400,
        height: 200,
        background: { r: 40, g: 80, b: 60 },
        expectedWatermark: true,
        expectedInk: "light",
      },
      {
        name: "light-eligible",
        width: 400,
        height: 200,
        background: { r: 245, g: 245, b: 245 },
        expectedWatermark: true,
        expectedInk: "dark",
      },
      {
        name: "oriented-narrow",
        width: 400,
        height: 200,
        background: { r: 40, g: 80, b: 60 },
        orientation: 6,
        expectedWatermark: false,
      },
    ] as const;

    for (const item of cases) {
      const sourcePath = path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets", `${item.name}.png`);
      let image = sharp({
        create: {
          width: item.width,
          height: item.height,
          channels: 3,
          background: item.background,
        },
      });
      if (item.orientation) image = image.withMetadata({ orientation: item.orientation });
      await image.png().toFile(sourcePath);
      await seedPost({
        id: `blog/${item.name}.md`,
        filePath: `blog/${item.name}.md`,
        slug: `watermark-${item.name}`,
        type: "post",
        title: `Watermark ${item.name}`,
        body: `![image](./assets/${item.name}.png)`,
        public: true,
        draft: false,
      });
    }

    const originalFetch = globalThis.fetch;
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    globalThis.fetch = (async () =>
      new Response('{"message":"maximum resolution exceeded"}', { status: 422 })) as typeof fetch;

    try {
      for (const item of cases) {
        const sourcePath = `blog/assets/${item.name}.png`;
        const mediaHash = buildPublicMediaHash(sourcePath, "content");
        const response = await handlePublicApiRequest(
          buildRequest(
            `/api/public/assets/post/watermark-${item.name}/${mediaHash}/wm-a-v3/content.webp`
          ),
          `/assets/post/watermark-${item.name}/${mediaHash}/wm-a-v3/content.webp`
        );
        expect(response.status).toBe(200);
        const responseBuffer = Buffer.from(await response.arrayBuffer());
        const evidenceDir = process.env.PUBLIC_MEDIA_EVIDENCE_DIR;
        if (evidenceDir) {
          fs.mkdirSync(evidenceDir, { recursive: true });
          fs.writeFileSync(path.join(evidenceDir, `local-${item.name}.webp`), responseBuffer);
          if (item.name === "eligible" || item.name === "light-eligible") {
            const bResponse = await handlePublicApiRequest(
              buildRequest(
                `/api/public/assets/post/watermark-${item.name}/${mediaHash}/wm-b-v3/content.webp`
              ),
              `/assets/post/watermark-${item.name}/${mediaHash}/wm-b-v3/content.webp`
            );
            expect(bResponse.status).toBe(200);
            fs.writeFileSync(
              path.join(evidenceDir, `local-${item.name}-b.webp`),
              Buffer.from(await bResponse.arrayBuffer())
            );
          }
        }
        const { data, info } = await sharp(responseBuffer)
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        let brightPixels = 0;
        let darkPixels = 0;
        const roiTop = Math.max(0, info.height - 45);
        const roiLeft = Math.max(0, info.width - 60);
        for (let y = roiTop; y < info.height; y += 1) {
          for (let x = roiLeft; x < info.width; x += 1) {
            const offset = (y * info.width + x) * info.channels;
            if (data[offset] > 150 && data[offset + 1] > 150 && data[offset + 2] > 150) {
              brightPixels += 1;
            }
            if (data[offset] < 170 && data[offset + 1] < 180 && data[offset + 2] < 175) {
              darkPixels += 1;
            }
          }
        }
        if (item.expectedInk === "light") {
          expect(brightPixels).toBeGreaterThan(0);
        } else if (item.expectedInk === "dark") {
          expect(darkPixels).toBeGreaterThan(0);
        } else {
          expect(brightPixels > 0).toBe(item.expectedWatermark);
        }
      }

      const gifWidth = 400;
      const gifHeight = 200;
      const firstFrame = await sharp({
        create: {
          width: gifWidth,
          height: gifHeight,
          channels: 3,
          background: { r: 246, g: 246, b: 246 },
        },
      })
        .raw()
        .toBuffer();
      const secondFrame = await sharp({
        create: {
          width: gifWidth,
          height: gifHeight,
          channels: 3,
          background: { r: 40, g: 80, b: 60 },
        },
      })
        .raw()
        .toBuffer();
      const gifRaw = Buffer.concat([firstFrame, secondFrame]);
      const encodeGif = (delay: [number, number]) =>
        sharp(gifRaw, {
          raw: { width: gifWidth, height: gifHeight * 2, channels: 3, pageHeight: gifHeight },
        })
          .gif({ loop: 0, delay })
          .toBuffer();
      const gifPath = path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/animated.gif");
      await sharp(gifRaw, {
        raw: { width: gifWidth, height: gifHeight * 2, channels: 3, pageHeight: gifHeight },
      })
        .gif({ loop: 0, delay: [100, 900] })
        .toFile(gifPath);
      await seedPost({
        id: "blog/animated-logo.md",
        filePath: "blog/animated-logo.md",
        slug: "animated-logo",
        type: "post",
        title: "Animated Logo",
        body: "![animation](./assets/animated.gif)",
        public: true,
        draft: false,
      });
      const gifHash = buildPublicMediaHash("blog/assets/animated.gif", "content");
      const gifResponse = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/animated-logo/${gifHash}/wm-a-v3/content.webp`),
        `/assets/post/animated-logo/${gifHash}/wm-a-v3/content.webp`
      );
      expect(gifResponse.status).toBe(200);
      const gifBuffer = Buffer.from(await gifResponse.arrayBuffer());
      const evidenceDir = process.env.PUBLIC_MEDIA_EVIDENCE_DIR;
      if (evidenceDir) {
        fs.mkdirSync(evidenceDir, { recursive: true });
        fs.writeFileSync(path.join(evidenceDir, "local-animated.gif"), gifBuffer);
      }
      const gifMetadata = await sharp(gifBuffer, { animated: true }).metadata();
      expect(gifMetadata.pages).toBe(2);
      expect(gifMetadata.pageHeight).toBe(gifHeight);
      expect(gifMetadata.delay).toEqual([100, 900]);

      const { data: gifPixels, info: gifInfo } = await sharp(gifBuffer, { animated: true })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const baselineGifBuffer = await encodeGif([100, 900]);
      const { data: baselineGifPixels, info: baselineGifInfo } = await sharp(baselineGifBuffer, {
        animated: true,
      })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const pageHeight = gifInfo.pageHeight ?? gifInfo.height;
      const pageCount = gifInfo.pages ?? Math.max(1, Math.floor(gifInfo.height / pageHeight));
      for (let page = 0; page < pageCount; page += 1) {
        let brightPixels = 0;
        let darkPixels = 0;
        let changedPixels = 0;
        const pageTop = page * pageHeight;
        for (let y = Math.max(0, pageHeight - 45); y < pageHeight; y += 1) {
          for (let x = Math.max(0, gifInfo.width - 60); x < gifInfo.width; x += 1) {
            const offset = ((pageTop + y) * gifInfo.width + x) * gifInfo.channels;
            const baselineOffset =
              ((pageTop + y) * baselineGifInfo.width + x) * baselineGifInfo.channels;
            if (
              gifPixels[offset] > 120 &&
              gifPixels[offset + 1] > 120 &&
              gifPixels[offset + 2] > 120
            ) {
              brightPixels += 1;
            }
            if (
              gifPixels[offset] < 170 &&
              gifPixels[offset + 1] < 180 &&
              gifPixels[offset + 2] < 175
            ) {
              darkPixels += 1;
            }
            if (
              Math.abs(gifPixels[offset] - baselineGifPixels[baselineOffset]) > 8 ||
              Math.abs(gifPixels[offset + 1] - baselineGifPixels[baselineOffset + 1]) > 8 ||
              Math.abs(gifPixels[offset + 2] - baselineGifPixels[baselineOffset + 2]) > 8
            ) {
              changedPixels += 1;
            }
          }
        }
        expect(brightPixels).toBeGreaterThan(0);
        expect(changedPixels).toBeGreaterThan(0);
        if (page === 0) expect(darkPixels).toBe(0);
      }

      const reversedGifPath = path.join(
        LOCAL_CONTENT_BASE_PATH,
        "blog/assets/animated-reversed.gif"
      );
      await sharp(gifRaw, {
        raw: { width: gifWidth, height: gifHeight * 2, channels: 3, pageHeight: gifHeight },
      })
        .gif({ loop: 0, delay: [900, 100] })
        .toFile(reversedGifPath);
      await seedPost({
        id: "blog/animated-reversed-logo.md",
        filePath: "blog/animated-reversed-logo.md",
        slug: "animated-reversed-logo",
        type: "post",
        title: "Animated Reversed Logo",
        body: "![animation](./assets/animated-reversed.gif)",
        public: true,
        draft: false,
      });
      const reversedGifHash = buildPublicMediaHash("blog/assets/animated-reversed.gif", "content");
      const reversedGifResponse = await handlePublicApiRequest(
        buildRequest(
          `/api/public/assets/post/animated-reversed-logo/${reversedGifHash}/wm-a-v3/content.webp`
        ),
        `/assets/post/animated-reversed-logo/${reversedGifHash}/wm-a-v3/content.webp`
      );
      expect(reversedGifResponse.status).toBe(200);
      const reversedGifBuffer = Buffer.from(await reversedGifResponse.arrayBuffer());
      if (evidenceDir)
        fs.writeFileSync(path.join(evidenceDir, "local-animated-reversed.gif"), reversedGifBuffer);
      const reversedGifMetadata = await sharp(reversedGifBuffer, { animated: true }).metadata();
      expect(reversedGifMetadata.pages).toBe(2);
      expect(reversedGifMetadata.delay).toEqual([900, 100]);
      const { data: reversedGifPixels, info: reversedGifInfo } = await sharp(reversedGifBuffer, {
        animated: true,
      })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const reversedBaselineGifBuffer = await encodeGif([900, 100]);
      const { data: reversedBaselineGifPixels, info: reversedBaselineGifInfo } = await sharp(
        reversedBaselineGifBuffer,
        { animated: true }
      )
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const reversedPageHeight = reversedGifInfo.pageHeight ?? reversedGifInfo.height;
      const reversedPageCount =
        reversedGifInfo.pages ??
        Math.max(1, Math.floor(reversedGifInfo.height / reversedPageHeight));
      const reversedPageDarkPixels: number[] = [];
      const reversedPageBrightPixels: number[] = [];
      const reversedPageChangedPixels: number[] = [];
      for (let page = 0; page < reversedPageCount; page += 1) {
        let darkPixels = 0;
        let brightPixels = 0;
        let changedPixels = 0;
        const pageTop = page * reversedPageHeight;
        for (let y = Math.max(0, reversedPageHeight - 45); y < reversedPageHeight; y += 1) {
          for (let x = Math.max(0, reversedGifInfo.width - 60); x < reversedGifInfo.width; x += 1) {
            const offset = ((pageTop + y) * reversedGifInfo.width + x) * reversedGifInfo.channels;
            const baselineOffset =
              ((pageTop + y) * reversedBaselineGifInfo.width + x) *
              reversedBaselineGifInfo.channels;
            if (
              reversedGifPixels[offset] < 170 &&
              reversedGifPixels[offset + 1] < 180 &&
              reversedGifPixels[offset + 2] < 175
            ) {
              darkPixels += 1;
            }
            if (
              reversedGifPixels[offset] > 120 &&
              reversedGifPixels[offset + 1] > 120 &&
              reversedGifPixels[offset + 2] > 120
            ) {
              brightPixels += 1;
            }
            if (
              Math.abs(reversedGifPixels[offset] - reversedBaselineGifPixels[baselineOffset]) > 8 ||
              Math.abs(
                reversedGifPixels[offset + 1] - reversedBaselineGifPixels[baselineOffset + 1]
              ) > 8 ||
              Math.abs(
                reversedGifPixels[offset + 2] - reversedBaselineGifPixels[baselineOffset + 2]
              ) > 8
            ) {
              changedPixels += 1;
            }
          }
        }
        reversedPageDarkPixels.push(darkPixels);
        reversedPageBrightPixels.push(brightPixels);
        reversedPageChangedPixels.push(changedPixels);
      }
      expect(reversedPageDarkPixels[0]).toBeGreaterThan(0);
      expect(reversedPageBrightPixels[1]).toBe(0);
      expect(reversedPageChangedPixels[0]).toBeGreaterThan(0);
      expect(reversedPageChangedPixels[1]).toBeGreaterThan(0);

      if (evidenceDir) {
        const complexPath = path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/complex.png");
        await sharp({
          create: {
            width: 640,
            height: 360,
            channels: 3,
            background: { r: 246, g: 246, b: 246 },
          },
        })
          .composite([
            {
              input: Buffer.from(
                '<svg width="640" height="360"><rect x="0" y="0" width="280" height="360" fill="#24352d"/><rect x="280" y="0" width="180" height="180" fill="#b8c6bf"/><circle cx="530" cy="115" r="82" fill="#e1b866"/></svg>'
              ),
            },
          ])
          .png()
          .toFile(complexPath);
        await seedPost({
          id: "blog/complex-logo.md",
          filePath: "blog/complex-logo.md",
          slug: "complex-logo",
          type: "post",
          title: "Complex Logo",
          body: "![image](./assets/complex.png)",
          public: true,
          draft: false,
        });
        const complexHash = buildPublicMediaHash("blog/assets/complex.png", "content");
        for (const composition of ["a", "b"] as const) {
          const complexResponse = await handlePublicApiRequest(
            buildRequest(
              `/api/public/assets/post/complex-logo/${complexHash}/wm-${composition}-v3/content.webp`
            ),
            `/assets/post/complex-logo/${complexHash}/wm-${composition}-v3/content.webp`
          );
          expect(complexResponse.status).toBe(200);
          fs.writeFileSync(
            path.join(evidenceDir, `local-complex-${composition}.webp`),
            Buffer.from(await complexResponse.arrayBuffer())
          );
        }
      }
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("returns 502 in non-production when imagor is unavailable", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/fallback-cover.png"), "cover");

    await seedPost({
      id: "blog/fallback-post.md",
      filePath: "blog/fallback-post.md",
      slug: "fallback-post",
      type: "post",
      title: "Fallback Post",
      image: "./assets/fallback-cover.png",
      body: "Body",
      public: true,
      draft: false,
    });

    const originalFetch = globalThis.fetch;
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("http://imagor.example.test/")) {
        throw new Error("imagor offline");
      }
      return originalFetch(input as never, init);
    }) as typeof fetch;

    try {
      const mediaHash = buildPublicMediaHash("blog/assets/fallback-cover.png", "cover");
      const response = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/fallback-post/${mediaHash}/cover.webp`),
        `/assets/post/fallback-post/${mediaHash}/cover.webp`
      );

      expect(response.status).toBe(502);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-public-media-fallback")).toBeNull();
      expect(await response.json()).toEqual({
        error: "Public media processor unavailable",
      });
    } finally {
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      globalThis.fetch = originalFetch;
    }
  });

  it("returns 502 in production when imagor is unavailable", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/prod-cover.png"), "cover");

    await seedPost({
      id: "blog/prod-facade-post.md",
      filePath: "blog/prod-facade-post.md",
      slug: "prod-facade-post",
      type: "post",
      title: "Prod Facade Post",
      image: "./assets/prod-cover.png",
      body: "Body",
      public: true,
      draft: false,
    });

    const originalFetch = globalThis.fetch;
    const originalConsoleError = console.error;
    let loggedError: unknown[] = [];
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL = "http://imagor.example.test";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://blog:25090";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_SECRET = "test-source-secret";
    console.error = (...args: unknown[]) => {
      loggedError = args;
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("http://imagor.example.test/")) {
        throw new Error("imagor offline");
      }
      return originalFetch(input as never, init);
    }) as typeof fetch;

    try {
      const mediaHash = buildPublicMediaHash("blog/assets/prod-cover.png", "cover");
      const response = await handlePublicApiRequest(
        buildRequest(`/api/public/assets/post/prod-facade-post/${mediaHash}/cover.webp`),
        `/assets/post/prod-facade-post/${mediaHash}/cover.webp`
      );

      expect(response.status).toBe(502);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-public-media-fallback")).toBeNull();
      expect(await response.json()).toEqual({
        error: "Public media processor unavailable",
      });
      expect(JSON.stringify(loggedError)).not.toContain("test-source-secret");
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
      delete process.env.PUBLIC_MEDIA_IMAGOR_BASE_URL;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_SECRET;
      console.error = originalConsoleError;
      globalThis.fetch = originalFetch;
    }
  });

  it("serves internal source media with range support", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(
      path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/range-video.mp4"),
      "0123456789"
    );

    await seedPost({
      id: "blog/range-video-post.md",
      filePath: "blog/range-video-post.md",
      slug: "range-video-post",
      type: "post",
      title: "Range Video Post",
      body: '<video src="./assets/range-video.mp4" controls></video>',
      public: true,
      draft: false,
    });

    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://localhost";
    try {
      const mediaHash = buildPublicMediaHash("blog/assets/range-video.mp4", "playback");
      const response = await handleInternalAssetSourceRequest(
        buildRequest(`/_internal/assets/source/post/range-video-post/${mediaHash}`, {
          headers: {
            range: "bytes=2-5",
          },
        }),
        { kind: "post", slug: "range-video-post", mediaHash }
      );

      expect(response.status).toBe(206);
      expect(response.headers.get("accept-ranges")).toBe("bytes");
      expect(response.headers.get("content-range")).toBe("bytes 2-5/10");
      expect(await response.text()).toBe("2345");
    } finally {
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
    }
  });

  it("rejects internal source requests that do not use the configured internal host", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/private-cover.png"), "cover");

    await seedPost({
      id: "blog/private-host-check.md",
      filePath: "blog/private-host-check.md",
      slug: "private-host-check",
      type: "post",
      title: "Private Host Check",
      image: "./assets/private-cover.png",
      public: true,
      draft: false,
    });

    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://blog:25090";
    try {
      const mediaHash = buildPublicMediaHash("blog/assets/private-cover.png", "cover");
      const response = await handleInternalAssetSourceRequest(
        buildRequest(`/_internal/assets/source/post/private-host-check/${mediaHash}`),
        { kind: "post", slug: "private-host-check", mediaHash }
      );

      expect(response.status).toBe(404);
    } finally {
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
    }
  });

  it("requires the internal source secret in production", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, "blog/assets/secret-cover.png"), "cover");

    await seedPost({
      id: "blog/secret-host-check.md",
      filePath: "blog/secret-host-check.md",
      slug: "secret-host-check",
      type: "post",
      title: "Secret Host Check",
      image: "./assets/secret-cover.png",
      public: true,
      draft: false,
    });

    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://blog:25090";
    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_SECRET = "test-source-secret";
    try {
      const mediaHash = buildPublicMediaHash("blog/assets/secret-cover.png", "cover");
      const path = `/_internal/assets/source/post/secret-host-check/${mediaHash}`;
      const missingSecret = await handleInternalAssetSourceRequest(buildRequest(path), {
        kind: "post",
        slug: "secret-host-check",
        mediaHash,
      });
      expect(missingSecret.status).toBe(404);

      const authorized = await handleInternalAssetSourceRequest(
        new Request(`http://blog:25090${path}?source-token=test-source-secret`),
        { kind: "post", slug: "secret-host-check", mediaHash }
      );
      expect(authorized.status).toBe(200);
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_SECRET;
    }
  });

  it("serves facade media whose persisted source path contains encoded spaces", async () => {
    fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "Hardware/assets"), { recursive: true });
    const assetName = "SW2303+INA138 实现高侧检流的原理图_test.png";
    fs.writeFileSync(path.join(LOCAL_CONTENT_BASE_PATH, `Hardware/assets/${assetName}`), "cover");

    await seedPost({
      id: "Hardware/encoded-media-post.md",
      filePath: "Hardware/encoded-media-post.md",
      slug: "encoded-media-post",
      type: "post",
      title: "Encoded Media Post",
      image: `./assets/${encodeURIComponent(assetName)}`,
      body: "Body",
      public: true,
      draft: false,
    });

    process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL = "http://localhost";
    try {
      const mediaHash = buildPublicMediaHash(`Hardware/assets/${assetName}`, "cover");
      const response = await handleInternalAssetSourceRequest(
        buildRequest(`/_internal/assets/source/post/encoded-media-post/${mediaHash}`),
        { kind: "post", slug: "encoded-media-post", mediaHash }
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(await response.text()).toBe("cover");
    } finally {
      delete process.env.PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL;
    }
  });

  it("serves public search recovery suggestions from /api/public/search/suggestions", async () => {
    await seedPost({
      slug: "react-hooks-deep-dive",
      type: "post",
      title: "React Hooks 深度解析",
      excerpt: "从依赖数组、闭包和渲染时机解释 Hook 的稳定用法。",
      tags: JSON.stringify(["frontend/react", "programming/hooks"]),
    });

    const response = await handlePublicApiRequest(
      buildRequest("/api/public/search/suggestions?q=React%20Hookz&reason=empty&limit=3"),
      "/search/suggestions"
    );

    expect(response.status).toBe(200);
    const payload = await readJson(response);
    expect(payload).toEqual(
      expect.objectContaining({
        source: "fallback",
        reason: "empty",
      })
    );
    expect(payload.suggestions).toEqual(expect.any(Array));
    expect(payload.items).toEqual(expect.any(Array));
    expect(
      payload.items.some((item: { strategy?: string }) =>
        ["broader_by_domain", "related", "sibling", "alternative_label"].includes(
          item.strategy ?? ""
        )
      )
    ).toBe(true);
    expect(payload.suggestions.some((term: string) => /react|hooks/i.test(term))).toBe(true);
  });

  it.skipIf(process.platform !== "linux")(
    "keeps the public search array available when embeddings are unavailable",
    async () => {
      await seedPost({
        slug: "fts-public-search",
        type: "post",
        title: "FTS public search",
        body: "This result is available without an embedding provider.",
        public: true,
        draft: false,
      });

      const response = await handlePublicApiRequest(
        buildRequest("/api/public/search?q=embedding%20provider"),
        "/search"
      );

      expect(response.status).toBe(200);
      const payload = await response.json();
      expect(Array.isArray(payload)).toBe(true);
      expect(payload).toEqual(
        expect.arrayContaining([expect.objectContaining({ slug: "fts-public-search" })])
      );
    }
  );

  it.skipIf(process.platform !== "linux")(
    "rechecks canonical clipping visibility before returning public search results",
    async () => {
      const relativePath = "Memos/private-search-clipping.md";
      fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "Memos"), { recursive: true });
      fs.writeFileSync(
        path.join(LOCAL_CONTENT_BASE_PATH, relativePath),
        "---\ntitle: Private clipping\npublic: false\ntags:\n  - 剪藏\n---\n\nhttps://example.com/private-search\n\nprivate-clipping-search-marker",
        "utf8"
      );
      await seedPost({
        id: relativePath,
        filePath: relativePath,
        slug: "private-search-clipping",
        type: "memo",
        title: "Stale public clipping title",
        body: "https://example.com/private-search\n\nprivate-clipping-search-marker",
        tags: JSON.stringify(["剪藏"]),
        metadata: null,
        public: true,
        draft: false,
      });

      const response = await handlePublicApiRequest(
        buildRequest("/api/public/search?q=private-clipping-search-marker&topK=20"),
        "/search"
      );

      expect(response.status).toBe(200);
      const payload = (await response.json()) as Array<{ slug: string }>;
      expect(payload.some((result) => result.slug === "private-search-clipping")).toBe(false);

      const nearResponse = await handlePublicApiRequest(
        buildRequest(
          `/api/public/search?q=${encodeURIComponent("NEAR(private marker, 5)")}&topK=20`
        ),
        "/search"
      );
      expect(nearResponse.status).toBe(200);
      const nearPayload = (await nearResponse.json()) as Array<{ slug: string }>;
      expect(nearPayload.some((result) => result.slug === "private-search-clipping")).toBe(false);
    }
  );

  it.skipIf(process.platform !== "linux")(
    "normalizes legacy memo titles across search, list, detail, and snapshot reads",
    async () => {
      fs.mkdirSync(path.join(LOCAL_CONTENT_BASE_PATH, "Memos"), { recursive: true });
      fs.writeFileSync(
        path.join(LOCAL_CONTENT_BASE_PATH, "Memos", "20260615_xayc4b0t.md"),
        "---\ntitle: Source-derived memo title\n---\n\nneedle-public-search-marker",
        "utf8"
      );
      fs.writeFileSync(
        path.join(LOCAL_CONTENT_BASE_PATH, "Memos", "20260615_notitle1.md"),
        "A prose-only memo\n\n#### A detail heading",
        "utf8"
      );
      await seedPost({
        id: "Memos/20260615_xayc4b0t.md",
        filePath: "Memos/20260615_xayc4b0t.md",
        slug: "legacy-title-with-source",
        type: "memo",
        title: "20260615 xayc4b0t",
        body: "needle-public-search-marker",
      });
      await seedPost({
        id: "Memos/20260615_notitle1.md",
        filePath: "Memos/20260615_notitle1.md",
        slug: "legacy-title-without-heading",
        type: "memo",
        title: "20260615 notitle1",
        body: "A prose-only memo\n\n#### A detail heading",
      });
      await seedPost({
        id: "Memos/20260615_missin12.md",
        filePath: "Memos/20260615_missin12.md",
        slug: "legacy-title-without-source",
        type: "memo",
        title: "20260615 missin12",
        body: "needle-public-search-marker",
      });

      const response = await handlePublicApiRequest(
        buildRequest("/api/public/search?q=needle-public-search-marker&topK=20"),
        "/search"
      );

      expect(response.status).toBe(200);
      const payload = (await response.json()) as Array<{ slug: string; title: string | null }>;
      expect(payload).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            slug: "legacy-title-with-source",
            title: "Source-derived memo title",
          }),
          expect.objectContaining({
            slug: "legacy-title-without-source",
            title: "20260615 missin12",
          }),
        ])
      );

      const snapshotResponse = await handlePublicApiRequest(
        buildRequest("/api/public/snapshot"),
        "/snapshot"
      );
      const snapshot = await readJson(snapshotResponse);
      expect(snapshot.memos).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            slug: "legacy-title-with-source",
            title: "Source-derived memo title",
          }),
          expect.objectContaining({ slug: "legacy-title-without-heading", title: null }),
          expect.objectContaining({
            slug: "legacy-title-without-source",
            title: "20260615 missin12",
          }),
        ])
      );

      const listResponse = await handlePublicApiRequest(
        buildRequest("/api/public/memos?publicOnly=false&limit=20", {}, ADMIN_EMAIL),
        "/memos"
      );
      expect(listResponse.status).toBe(200);
      const listPayload = await readJson(listResponse);
      expect(listPayload.memos).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            slug: "legacy-title-with-source",
            title: "Source-derived memo title",
          }),
          expect.objectContaining({ slug: "legacy-title-without-heading", title: null }),
          expect.objectContaining({
            slug: "legacy-title-without-source",
            title: "20260615 missin12",
          }),
        ])
      );

      for (const [slug, title] of [
        ["legacy-title-with-source", "Source-derived memo title"],
        ["legacy-title-without-heading", null],
        ["legacy-title-without-source", "20260615 missin12"],
      ] as const) {
        const detailResponse = await handlePublicApiRequest(
          buildRequest(`/api/public/memos/${slug}`, {}, ADMIN_EMAIL),
          `/memos/${slug}`
        );
        expect(detailResponse.status).toBe(200);
        expect(await readJson(detailResponse)).toEqual(expect.objectContaining({ title }));
      }
    },
    15_000
  );

  it("paginates memo IDs containing underscores without repeating the first page", async () => {
    await seedPost({
      id: "Memos/20260616_recent_memo.md",
      filePath: "Memos/20260616_recent_memo.md",
      slug: "recent-underscore-memo",
      type: "memo",
      title: "Recent",
      publishDate: Date.UTC(2026, 5, 16),
    });
    await seedPost({
      id: "Memos/20260615_older_memo.md",
      filePath: "Memos/20260615_older_memo.md",
      slug: "older-underscore-memo",
      type: "memo",
      title: "Older",
      publishDate: Date.UTC(2026, 5, 15),
    });

    const firstResponse = await handlePublicApiRequest(
      buildRequest("/api/public/memos?publicOnly=false&limit=1", {}, ADMIN_EMAIL),
      "/memos"
    );
    const firstPage = await readJson(firstResponse);
    expect(firstPage.memos.map((memo: { slug: string }) => memo.slug)).toEqual([
      "recent-underscore-memo",
    ]);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.hasPrevious).toBe(false);
    expect(firstPage.nextCursor).toContain("Memos/20260616_recent_memo.md");
    expect(firstPage).not.toHaveProperty("previousCursor");

    const nextResponse = await handlePublicApiRequest(
      buildRequest(
        `/api/public/memos?publicOnly=false&limit=1&cursor=${encodeURIComponent(firstPage.nextCursor)}`,
        {},
        ADMIN_EMAIL
      ),
      "/memos"
    );
    const nextPage = await readJson(nextResponse);
    expect(nextPage.memos.map((memo: { slug: string }) => memo.slug)).toEqual([
      "older-underscore-memo",
    ]);
    expect(nextPage.hasMore).toBe(false);
    expect(nextPage.hasPrevious).toBe(true);
    expect(nextPage.previousCursor).toContain("Memos/20260615_older_memo.md");

    const previousResponse = await handlePublicApiRequest(
      buildRequest(
        `/api/public/memos?publicOnly=false&limit=1&direction=newer&cursor=${encodeURIComponent(nextPage.previousCursor)}`,
        {},
        ADMIN_EMAIL
      ),
      "/memos"
    );
    const previousPage = await readJson(previousResponse);
    expect(previousPage.memos.map((memo: { slug: string }) => memo.slug)).toEqual([
      "recent-underscore-memo",
    ]);
    expect(previousPage.hasMore).toBe(false);

    const emptyResponse = await handlePublicApiRequest(
      buildRequest(
        `/api/public/memos?publicOnly=false&limit=1&cursor=${encodeURIComponent(nextPage.previousCursor)}`,
        {},
        ADMIN_EMAIL
      ),
      "/memos"
    );
    const emptyPage = await readJson(emptyResponse);
    expect(emptyPage.memos).toEqual([]);
    expect(emptyPage.hasMore).toBe(false);
    expect(emptyPage.hasPrevious).toBe(false);
    expect(emptyPage).not.toHaveProperty("previousCursor");
  });

  it("returns a controlled bad request for an over-budget public search query", async () => {
    const query = "x".repeat(SEARCH_QUERY_LIMITS.maxCodePoints + 1);
    const response = await handlePublicApiRequest(
      buildRequest(`/api/public/search?q=${encodeURIComponent(query)}`),
      "/search"
    );

    expect(response.status).toBe(400);
    expect(await readJson(response)).toEqual(expect.objectContaining({ code: "INVALID_REQUEST" }));
  });

  it("shares FTS list filtering while preserving public and administrator visibility", async () => {
    await seedPost({
      id: "fts-list-public-post",
      slug: "fts-list-public-post",
      type: "post",
      title: "Unrelated public title",
      body: "shared-list-term",
      public: true,
      draft: false,
    });
    await seedPost({
      id: "fts-list-private-post",
      slug: "fts-list-private-post",
      type: "post",
      title: "Unrelated private title",
      body: "shared-list-term",
      public: false,
      draft: true,
    });
    await seedPost({
      id: "fts-list-public-memo",
      slug: "fts-list-public-memo",
      type: "memo",
      title: "Unrelated memo title",
      body: "shared-list-term",
      public: true,
      draft: false,
    });
    await seedPost({
      id: "fts-list-public-draft-memo",
      slug: "fts-list-public-draft-memo",
      type: "memo",
      title: "Unrelated public draft memo",
      body: "shared-list-term",
      public: true,
      draft: true,
    });

    const publicPostsResponse = await handlePublicApiRequest(
      buildRequest("/api/public/posts?search=shared-list-term"),
      "/posts"
    );
    const publicPosts = await readJson(publicPostsResponse);
    expect(publicPosts.posts.map((post: { slug: string }) => post.slug)).toEqual([
      "fts-list-public-post",
    ]);

    const publicMemosResponse = await handlePublicApiRequest(
      buildRequest("/api/public/memos?search=shared-list-term"),
      "/memos"
    );
    const publicMemos = await readJson(publicMemosResponse);
    expect(publicMemos.memos.map((memo: { slug: string }) => memo.slug)).toEqual([
      "fts-list-public-memo",
    ]);

    const adminPostsResponse = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/posts?page=1&limit=10&search=shared-list-term&status=all",
        {},
        ADMIN_EMAIL
      ),
      "/posts"
    );
    const adminPosts = await readJson(adminPostsResponse);
    const adminSlugs = adminPosts.posts.map((post: { slug: string }) => post.slug);
    expect(adminSlugs).toHaveLength(2);
    expect(adminSlugs).toEqual(
      expect.arrayContaining(["fts-list-private-post", "fts-list-public-post"])
    );
  });

  it("requires admin auth for cross-origin file uploads while preserving Pages CORS", async () => {
    const pathname = "/api/files/local/Memos/uploads/http-upload.txt";
    const params = { source: "local", path: ["Memos", "uploads", "http-upload.txt"] };
    const headers = {
      origin: "https://pages.example.test",
      "content-type": "text/plain",
    };

    const unauthorized = await handleFilesApiRequest(
      buildRequest(pathname, { method: "POST", headers, body: "hello" }),
      params
    );
    expect(unauthorized.status).toBe(403);
    expect(unauthorized.headers.get("access-control-allow-origin")).toBe(
      "https://pages.example.test"
    );

    const forbidden = await handleFilesApiRequest(
      buildRequest(pathname, { method: "POST", headers, body: "hello" }, USER_EMAIL),
      params
    );
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("access-control-allow-origin")).toBe("https://pages.example.test");

    const ok = await handleFilesApiRequest(
      buildRequest(pathname, { method: "POST", headers, body: "hello" }, ADMIN_EMAIL),
      params
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://pages.example.test");

    const payload = await readJson(ok);
    expect(payload.success).toBe(true);
    expect(payload.path).toBe("Memos/uploads/http-upload.txt");

    const uploadedFile = path.join(LOCAL_CONTENT_BASE_PATH, "Memos/uploads/http-upload.txt");
    expect(fs.existsSync(uploadedFile)).toBe(true);
    expect(fs.readFileSync(uploadedFile, "utf-8")).toBe("hello");
  });

  it("keeps same-origin file uploads compatible without admin auth", async () => {
    const pathname = "/api/files/local/Memos/uploads/http-upload-same-origin.txt";
    const params = {
      source: "local",
      path: ["Memos", "uploads", "http-upload-same-origin.txt"],
    };

    const response = await handleFilesApiRequest(
      buildRequest(pathname, { method: "POST", body: "same-origin-ok" }),
      params
    );

    expect(response.status).toBe(200);
    const payload = await readJson(response);
    expect(payload.success).toBe(true);
    expect(payload.path).toBe("Memos/uploads/http-upload-same-origin.txt");

    const uploadedFile = path.join(
      LOCAL_CONTENT_BASE_PATH,
      "Memos/uploads/http-upload-same-origin.txt"
    );
    expect(fs.existsSync(uploadedFile)).toBe(true);
    expect(fs.readFileSync(uploadedFile, "utf-8")).toBe("same-origin-ok");
  });

  it("returns a missing-image friendly 404 for local files", async () => {
    const response = await handleFilesApiRequest(
      buildRequest("/api/files/local/blog/assets/missing-cover.jpg", {
        method: "GET",
        headers: {
          accept: "image/jpeg,image/*",
          origin: "https://pages.example.test",
        },
      }),
      { source: "local", path: ["blog", "assets", "missing-cover.jpg"] }
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe("https://pages.example.test");
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body.byteLength).toBe(0);
  });

  it("serves memo CRUD from /api/public/memos/* without tRPC routing", async () => {
    const createResponse = await handlePublicApiRequest(
      buildRequest(
        "/api/public/memos",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            title: "HTTP Memo",
            content: "# hello from compatibility api",
            isPublic: false,
            tags: ["compat", "memo"],
            attachments: [],
          }),
        },
        ADMIN_EMAIL
      ),
      "/memos"
    );

    expect(createResponse.status).toBe(200);
    const created = await readJson(createResponse);
    expect(created.slug).toBeTruthy();
    expect(created.isPublic).toBe(false);
    expect(created.tags).toEqual(["compat", "memo"]);
    expect(typeof created.id).toBe("string");

    const createdFile = path.join(LOCAL_CONTENT_BASE_PATH, created.id);
    expect(fs.existsSync(createdFile)).toBe(true);

    const detailResponse = await handlePublicApiRequest(
      buildRequest(`/api/public/memos/${created.slug}`, {}, ADMIN_EMAIL),
      `/memos/${created.slug}`
    );
    expect(detailResponse.status).toBe(200);
    const detail = await readJson(detailResponse);
    expect(detail.slug).toBe(created.slug);
    expect(detail.content).toContain("compatibility api");

    const listResponse = await handlePublicApiRequest(
      buildRequest("/api/public/memos?publicOnly=false&limit=20", {}, ADMIN_EMAIL),
      "/memos"
    );
    expect(listResponse.status).toBe(200);
    const listPayload = await readJson(listResponse);
    expect(Array.isArray(listPayload.memos)).toBe(true);
    expect(listPayload.memos.some((memo: { slug: string }) => memo.slug === created.slug)).toBe(
      true
    );

    const patchResponse = await handlePublicApiRequest(
      buildRequest(
        `/api/public/memos/${created.slug}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: created.id,
            title: "HTTP Memo Updated",
            content: "# updated via http api",
            isPublic: true,
            tags: ["compat", "updated"],
            attachments: [],
          }),
        },
        ADMIN_EMAIL
      ),
      `/memos/${created.slug}`
    );

    expect(patchResponse.status).toBe(200);
    const updated = await readJson(patchResponse);
    expect(updated.title).toBe("HTTP Memo Updated");
    expect(updated.isPublic).toBe(true);
    expect(updated.tags).toEqual(["compat", "updated"]);
    const updatedFileContent = fs.readFileSync(createdFile, "utf8");
    expect(updatedFileContent).toContain("HTTP Memo Updated");
    expect(updatedFileContent).toContain("updated via http api");

    const deleteResponse = await handlePublicApiRequest(
      buildRequest(`/api/public/memos/${created.slug}`, { method: "DELETE" }, ADMIN_EMAIL),
      `/memos/${created.slug}`
    );
    expect(deleteResponse.status).toBe(200);
    const deleted = await readJson(deleteResponse);
    expect(deleted.success).toBe(true);
    expect(fs.existsSync(createdFile)).toBe(false);

    const afterDelete = await handlePublicApiRequest(
      buildRequest(`/api/public/memos/${created.slug}`, {}, ADMIN_EMAIL),
      `/memos/${created.slug}`
    );
    expect(afterDelete.status).toBe(404);
  });

  it("keeps create response slug aligned with synced memo preview lookups for untitled memos", async () => {
    process.env.NODE_ENV = "test";

    const createResponse = await handlePublicApiRequest(
      buildRequest(
        "/api/public/memos",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            content: "Untitled memo body with inline image marker",
            isPublic: true,
            tags: [],
            attachments: [],
          }),
        },
        ADMIN_EMAIL
      ),
      "/memos"
    );

    expect(createResponse.status).toBe(200);
    const created = await readJson(createResponse);
    expect(created.slug).toMatch(/^[a-zA-Z0-9_-]{8}$/);

    await new Promise((resolve) => setTimeout(resolve, 300));

    const detailResponse = await handlePublicApiRequest(
      buildRequest(`/api/public/memos/${created.slug}`, {}, ADMIN_EMAIL),
      `/memos/${created.slug}`
    );
    expect(detailResponse.status).toBe(200);
    const detail = await readJson(detailResponse);
    expect(detail.slug).toBe(created.slug);

    const previewResponse = await handleAdminApiRequest(
      buildRequest(`/api/admin/preview/memos/${created.slug}`, {}, ADMIN_EMAIL),
      `/preview/memos/${created.slug}`
    );
    expect(previewResponse.status).toBe(200);
    const preview = await readJson(previewResponse);
    expect(preview.slug).toBe(created.slug);
    expect(preview.content).toContain("inline image marker");
  });

  it("keeps titleless memos nullable through the admin-aware API and preserves them on PATCH", async () => {
    const id = "Memos/titleless-admin-roundtrip.md";
    await seedPost({
      id,
      filePath: id,
      slug: "titleless-admin-roundtrip",
      type: "memo",
      title: "",
      body: "A memo without a title.",
      public: true,
      tags: JSON.stringify(["titleless"]),
    });

    const listResponse = await handlePublicApiRequest(
      buildRequest("/api/public/memos?publicOnly=false&limit=20", {}, ADMIN_EMAIL),
      "/memos"
    );
    expect(listResponse.status).toBe(200);
    const listPayload = await readJson(listResponse);
    const listedMemo = listPayload.memos.find(
      (memo: { slug: string }) => memo.slug === "titleless-admin-roundtrip"
    );
    expect(listedMemo?.title).toBeNull();

    const detailResponse = await handlePublicApiRequest(
      buildRequest("/api/public/memos/titleless-admin-roundtrip", {}, ADMIN_EMAIL),
      "/memos/titleless-admin-roundtrip"
    );
    expect(detailResponse.status).toBe(200);
    expect((await readJson(detailResponse)).title).toBeNull();

    const patchResponse = await handlePublicApiRequest(
      buildRequest(
        "/api/public/memos/titleless-admin-roundtrip",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            content: "Updated memo body without a title.",
            title: "",
            isPublic: false,
            tags: ["titleless", "updated"],
            attachments: [],
          }),
        },
        ADMIN_EMAIL
      ),
      "/memos/titleless-admin-roundtrip"
    );
    expect(patchResponse.status).toBe(200);
    const updated = await readJson(patchResponse);
    expect(updated.title).toBe("");
    expect(updated.isPublic).toBe(false);

    const stored = await db
      .select({ title: posts.title, body: posts.body })
      .from(posts)
      .where(eq(posts.id, id))
      .limit(1)
      .then((rows) => rows[0]);
    expect(stored?.title).toBe("");
    expect(stored?.body).toBe("Updated memo body without a title.");
  });

  it("keeps the path slug authoritative when patching /api/public/memos/:slug", async () => {
    const primaryId = await seedPost({
      id: "memos/path-authoritative.md",
      filePath: "memos/path-authoritative.md",
      slug: "path-authoritative",
      type: "memo",
      title: "Path Authoritative",
      body: "original primary body",
      public: true,
    });
    const secondaryId = await seedPost({
      id: "memos/other-target.md",
      filePath: "memos/other-target.md",
      slug: "other-target",
      type: "memo",
      title: "Other Target",
      body: "original secondary body",
      public: true,
    });

    const patchResponse = await handlePublicApiRequest(
      buildRequest(
        "/api/public/memos/path-authoritative",
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: secondaryId,
            title: "Updated via path slug",
            content: "updated primary body",
            isPublic: false,
            tags: ["path", "locked"],
            attachments: [],
          }),
        },
        ADMIN_EMAIL
      ),
      "/memos/path-authoritative"
    );

    expect(patchResponse.status).toBe(200);
    const updated = await readJson(patchResponse);
    expect(updated.id).toBe(primaryId);
    expect(updated.slug).toBe("path-authoritative");
    expect(updated.title).toBe("Updated via path slug");
    expect(updated.content).toContain("updated primary body");

    const primaryDetail = await handlePublicApiRequest(
      buildRequest("/api/public/memos/path-authoritative", {}, ADMIN_EMAIL),
      "/memos/path-authoritative"
    );
    const primaryPayload = await readJson(primaryDetail);
    expect(primaryPayload.title).toBe("Updated via path slug");
    expect(primaryPayload.content).toContain("updated primary body");
    expect(primaryPayload.isPublic).toBe(false);

    const secondaryDetail = await handlePublicApiRequest(
      buildRequest("/api/public/memos/other-target", {}, ADMIN_EMAIL),
      "/memos/other-target"
    );
    const secondaryPayload = await readJson(secondaryDetail);
    expect(secondaryPayload.id).toBe(secondaryId);
    expect(secondaryPayload.title).toBe("Other Target");
    expect(secondaryPayload.content).toContain("original secondary body");
  });

  it("allows clearing a memo body via /api/public/memos/:slug", async () => {
    await seedPost({
      id: "memos/clearable-body.md",
      filePath: "memos/clearable-body.md",
      slug: "clearable-body",
      type: "memo",
      title: "Clearable Body",
      body: "body to remove",
      public: true,
    });

    const patchResponse = await handlePublicApiRequest(
      buildRequest(
        "/api/public/memos/clearable-body",
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            content: "",
            title: "Cleared Memo",
            isPublic: false,
            tags: [],
            attachments: [],
          }),
        },
        ADMIN_EMAIL
      ),
      "/memos/clearable-body"
    );

    expect(patchResponse.status).toBe(200);
    const updated = await readJson(patchResponse);
    expect(updated.slug).toBe("clearable-body");
    expect(updated.title).toBe("Cleared Memo");
    expect(updated.content).toBe("");
    expect(updated.isPublic).toBe(false);
  });

  it("shares project discovery with protected tag administration and the public timeline API", async () => {
    const unauthorized = await handleAdminApiRequest(
      buildRequest("/api/admin/tags/overview"),
      "/tags/overview"
    );
    expect(unauthorized.status).toBe(401);
    const overview = await handleAdminApiRequest(
      buildRequest("/api/admin/tags/overview", {}, ADMIN_EMAIL),
      "/tags/overview"
    );
    expect(overview.status).toBe(200);
    const payload = await readJson(overview);
    expect(
      payload.tagSummaries.find((tag: { name: string }) => tag.name === "Harness")?.projectCount
    ).toBeGreaterThan(0);
    const icons = await handleAdminApiRequest(
      buildRequest("/api/admin/tag-icons/overview", {}, ADMIN_EMAIL),
      "/tag-icons/overview"
    );
    expect(icons.status).toBe(200);
    expect(JSON.stringify(await readJson(icons))).toContain("I²C");
    const timeline = await handlePublicApiRequest(
      buildRequest("/api/public/tags/timeline?tagPath=Harness"),
      "/tags/timeline"
    );
    expect(timeline.status).toBe(200);
    const publicPayload = await readJson(timeline);
    expect(publicPayload.projects.length).toBeGreaterThan(0);
    expect(publicPayload.items).toEqual([]);
  });

  it("keeps stored memo body raw when patching metadata without content", async () => {
    await seedPost({
      id: "memos/legacy-facade-source.md",
      filePath: "Memos/legacy-facade-source.md",
      slug: "legacy-facade-source",
      type: "memo",
      title: "Legacy Facade Source",
      body: "![legacy](/api/files/webdav/Memos/assets/inline-legacy.png)",
      public: true,
      tags: JSON.stringify(["legacy"]),
    });

    const patchResponse = await handlePublicApiRequest(
      buildRequest(
        "/api/public/memos/legacy-facade-source",
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            title: "Legacy Facade Source Updated",
            isPublic: false,
            tags: ["legacy", "updated"],
            attachments: [],
          }),
        },
        ADMIN_EMAIL
      ),
      "/memos/legacy-facade-source"
    );

    expect(patchResponse.status).toBe(200);
    const updated = await readJson(patchResponse);
    expect(updated.content).toBe("![legacy](./assets/inline-legacy.png)");
    expect(updated.content).not.toContain("/api/public/assets/");

    const detailResponse = await handlePublicApiRequest(
      buildRequest("/api/public/memos/legacy-facade-source", {}, ADMIN_EMAIL),
      "/memos/legacy-facade-source"
    );
    expect(detailResponse.status).toBe(200);
    const detail = await readJson(detailResponse);
    expect(detail.content).toContain("/api/public/assets/memo/legacy-facade-source/");
    expect(detail.content).not.toContain("/api/files/");

    const stored = await db
      .select({ body: posts.body, title: posts.title, public: posts.public, tags: posts.tags })
      .from(posts)
      .where(eq(posts.slug, "legacy-facade-source"))
      .limit(1)
      .then((rows) => rows[0]);
    expect(stored?.title).toBe("Legacy Facade Source Updated");
    expect(stored?.public).toBe(false);
    expect(stored?.body).toBe("![legacy](./assets/inline-legacy.png)");
    expect(stored?.body).not.toContain("/api/public/assets/");
    expect(stored?.tags).toBe(JSON.stringify(["legacy", "updated"]));
  });

  it("returns structured validation details when creating an empty post", async () => {
    const response = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/posts",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "未命名文章",
            slug: "untitled-post",
            body: "",
            excerpt: "",
            type: "post",
            draft: true,
            public: false,
          }),
        },
        ADMIN_EMAIL
      ),
      "/posts"
    );

    expect(response.status).toBe(400);
    const payload = await readJson(response);
    expect(payload.error.code).toBe("BAD_REQUEST");
    expect(Array.isArray(payload.error.details)).toBe(true);
    expect(payload.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ["body"],
          message: "内容不能为空",
        }),
      ])
    );
  });

  it("advances updateDate for ordinary post edits when the request does not set one explicitly", async () => {
    const originalUpdateDate = Date.now() - 60_000;
    const postId = "blog/update-date-regression.md";
    const encodedPostId = encodeURIComponent(postId);
    await seedPost({
      id: postId,
      filePath: "blog/update-date-regression.md",
      slug: "update-date-regression",
      title: "Update Date Regression",
      body: "# Original\n",
      excerpt: "Original excerpt",
      draft: false,
      public: true,
      updateDate: originalUpdateDate,
      publishDate: originalUpdateDate - 5_000,
      tags: JSON.stringify(["preview"]),
    });

    const response = await handleAdminApiRequest(
      buildRequest(
        `/api/admin/posts/${encodedPostId}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Update Date Regression",
            slug: "update-date-regression",
            body: "# Updated\n\nBody changed.",
            excerpt: "Updated excerpt",
            draft: false,
            public: true,
          }),
        },
        ADMIN_EMAIL
      ),
      `/posts/${encodedPostId}`
    );

    expect(response.status).toBe(200);

    const stored = await db
      .select({ body: posts.body, excerpt: posts.excerpt, updateDate: posts.updateDate })
      .from(posts)
      .where(eq(posts.id, postId))
      .limit(1)
      .then((rows) => rows[0]);

    expect(stored?.body).toBe("# Updated\n\nBody changed.");
    expect(stored?.excerpt).toBe("Updated excerpt");
    expect(stored?.updateDate).toBeNumber();
    expect(stored?.updateDate).toBeGreaterThan(originalUpdateDate);
  });

  it("preserves explicit metadata edits when updating a contaminated legacy post", async () => {
    const postId = "blog/contaminated-update-fields.md";
    const encodedPostId = encodeURIComponent(postId);
    await seedPost({
      id: postId,
      filePath: "blog/contaminated-update-fields.md",
      slug: "contaminated-update-fields",
      title: "Persisted Title",
      body: `---
title: Embedded stale title
slug: embedded-stale-slug
excerpt: embedded stale excerpt
category: embedded-category
author: Embedded Author
image: ./assets/embedded-cover.png
tags:
  - embedded
draft: true
public: false
---

# Original

Body changed.`,
      excerpt: "Persisted excerpt",
      draft: false,
      public: true,
      category: "persisted-category",
      author: "Persisted Author",
      image: "./assets/persisted-cover.png",
      tags: JSON.stringify(["persisted"]),
    });

    const response = await handleAdminApiRequest(
      buildRequest(
        `/api/admin/posts/${encodedPostId}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Updated Title",
            slug: "updated-slug",
            body: "# Updated\n\nBody changed.",
            excerpt: "Updated excerpt",
            draft: false,
            public: true,
            category: "updated-category",
            author: "Updated Author",
            image: "./assets/updated-cover.png",
            tags: ["legacy", "updated"],
          }),
        },
        ADMIN_EMAIL
      ),
      `/posts/${encodedPostId}`
    );

    expect(response.status).toBe(200);

    const stored = await db
      .select({
        title: posts.title,
        slug: posts.slug,
        excerpt: posts.excerpt,
        body: posts.body,
        draft: posts.draft,
        public: posts.public,
        category: posts.category,
        author: posts.author,
        image: posts.image,
        tags: posts.tags,
      })
      .from(posts)
      .where(eq(posts.id, postId))
      .limit(1)
      .then((rows) => rows[0]);

    expect(stored?.title).toBe("Updated Title");
    expect(stored?.slug).toBe("updated-slug");
    expect(stored?.excerpt).toBe("Updated excerpt");
    expect(stored?.body).toBe("# Updated\n\nBody changed.");
    expect(stored?.draft).toBe(false);
    expect(stored?.public).toBe(true);
    expect(stored?.category).toBe("updated-category");
    expect(stored?.author).toBe("Updated Author");
    expect(stored?.image).toBe("./assets/updated-cover.png");
    expect(stored?.tags).toBe(JSON.stringify(["legacy", "updated"]));
  });

  it("recomputes contentHash from final metadata for metadata-only post updates", async () => {
    const postId = "blog/hash-metadata-only.md";
    const encodedPostId = encodeURIComponent(postId);
    await seedPost({
      id: postId,
      filePath: "blog/hash-metadata-only.md",
      slug: "hash-metadata-only",
      title: "Original Title",
      excerpt: "Original excerpt",
      body: "# Original\n\nBody stays the same.",
      draft: false,
      public: true,
    });

    const response = await handleAdminApiRequest(
      buildRequest(
        `/api/admin/posts/${encodedPostId}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Updated Metadata Title",
            excerpt: "Updated metadata excerpt",
            slug: "hash-metadata-only",
            draft: false,
            public: true,
          }),
        },
        ADMIN_EMAIL
      ),
      `/posts/${encodedPostId}`
    );

    expect(response.status).toBe(200);

    const stored = await db
      .select({
        title: posts.title,
        excerpt: posts.excerpt,
        body: posts.body,
        contentHash: posts.contentHash,
      })
      .from(posts)
      .where(eq(posts.id, postId))
      .limit(1)
      .then((rows) => rows[0]);

    expect(stored?.contentHash).toBe(
      computePostContentHash({
        title: stored?.title,
        excerpt: stored?.excerpt,
        body: stored?.body,
      })
    );
  });

  it("recomputes contentHash from final metadata when body and structured fields change together", async () => {
    const postId = "blog/hash-body-and-metadata.md";
    const encodedPostId = encodeURIComponent(postId);
    await seedPost({
      id: postId,
      filePath: "blog/hash-body-and-metadata.md",
      slug: "hash-body-and-metadata",
      title: "Original Title",
      excerpt: "Original excerpt",
      body: `---
title: Embedded Title
excerpt: Embedded excerpt
---

# Original

Body.`,
      draft: false,
      public: true,
    });

    const response = await handleAdminApiRequest(
      buildRequest(
        `/api/admin/posts/${encodedPostId}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Final Title",
            excerpt: "Final excerpt",
            slug: "hash-body-and-metadata",
            body: "# Updated\n\nNew body.",
            draft: false,
            public: true,
          }),
        },
        ADMIN_EMAIL
      ),
      `/posts/${encodedPostId}`
    );

    expect(response.status).toBe(200);

    const stored = await db
      .select({
        title: posts.title,
        excerpt: posts.excerpt,
        body: posts.body,
        contentHash: posts.contentHash,
      })
      .from(posts)
      .where(eq(posts.id, postId))
      .limit(1)
      .then((rows) => rows[0]);

    expect(stored?.title).toBe("Final Title");
    expect(stored?.excerpt).toBe("Final excerpt");
    expect(stored?.body).toBe("# Updated\n\nNew body.");
    expect(stored?.contentHash).toBe(
      computePostContentHash({
        title: stored?.title,
        excerpt: stored?.excerpt,
        body: stored?.body,
      })
    );
  });

  it("returns a friendly not found error when reading a missing local file", async () => {
    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(hardwareDir, { recursive: true });

    const response = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/files/read?source=local&path=Hardware%2Fmissing.md",
        {},
        ADMIN_EMAIL
      ),
      "/files/read"
    );

    expect(response.status).toBe(404);
    const payload = await readJson(response);
    expect(payload.error).toMatchObject({
      code: "NOT_FOUND",
      message: "文件不存在：Hardware/missing.md",
    });
  });

  it("reads markdown files from a configured real local content root", async () => {
    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(hardwareDir, { recursive: true });
    fs.writeFileSync(
      path.join(hardwareDir, "usb-pd.md"),
      "---\ntitle: USB PD\n---\n\n# USB PD\n",
      "utf-8"
    );

    const response = await handleAdminApiRequest(
      buildRequest("/api/admin/files/read?source=local&path=Hardware%2Fusb-pd.md", {}, ADMIN_EMAIL),
      "/files/read"
    );

    expect(response.status).toBe(200);
    const payload = await readJson(response);
    expect(payload).toMatchObject({
      source: "local",
      path: "Hardware/usb-pd.md",
      content: "---\ntitle: USB PD\n---\n\n# USB PD\n",
      contentKind: "markdown",
    });
  });

  it("classifies directory items and extensionless text reads consistently", async () => {
    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(hardwareDir, { recursive: true });
    fs.writeFileSync(path.join(hardwareDir, "usb-pd.md"), "# USB PD\n", "utf-8");
    fs.writeFileSync(path.join(hardwareDir, "plain-config"), "mode=5v\n", "utf-8");
    fs.writeFileSync(path.join(hardwareDir, "settings.json"), '{"safe":true}\n', "utf-8");
    fs.writeFileSync(path.join(hardwareDir, "archive.bin"), Buffer.from([0xde, 0xad, 0xbe, 0xef]));

    const treeResponse = await handleAdminApiRequest(
      buildRequest("/api/admin/files/tree?source=local&path=%2FHardware%2F", {}, ADMIN_EMAIL),
      "/files/tree"
    );

    expect(treeResponse.status).toBe(200);
    const treePayload = await readJson(treeResponse);
    expect(treePayload.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "usb-pd.md",
          extension: "md",
          contentKind: "markdown",
        }),
        expect.objectContaining({
          name: "plain-config",
          extension: "",
          contentKind: "text",
        }),
        expect.objectContaining({
          name: "settings.json",
          extension: "json",
          contentKind: "text",
        }),
        expect.objectContaining({
          name: "archive.bin",
          extension: "bin",
          contentKind: "unsupported",
        }),
      ])
    );

    const textReadResponse = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/files/read?source=local&path=Hardware%2Fplain-config",
        {},
        ADMIN_EMAIL
      ),
      "/files/read"
    );

    expect(textReadResponse.status).toBe(200);
    const textReadPayload = await readJson(textReadResponse);
    expect(textReadPayload).toMatchObject({
      source: "local",
      path: "Hardware/plain-config",
      content: "mode=5v\n",
      contentKind: "text",
      size: 8,
    });
  });

  it("returns a structured bad request for unsupported local file types", async () => {
    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(hardwareDir, { recursive: true });
    fs.writeFileSync(path.join(hardwareDir, "capture.bin"), Buffer.from([0x01, 0x02, 0x03]));

    const response = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/files/read?source=local&path=Hardware%2Fcapture.bin",
        {},
        ADMIN_EMAIL
      ),
      "/files/read"
    );

    expect(response.status).toBe(400);
    const payload = await readJson(response);
    expect(payload.error).toMatchObject({
      code: "BAD_REQUEST",
      message: "文件类型不受支持：Hardware/capture.bin",
    });
  });

  it("rejects unsupported file writes before touching the filesystem", async () => {
    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(hardwareDir, { recursive: true });
    const binaryPath = path.join(hardwareDir, "capture.bin");
    fs.writeFileSync(binaryPath, Buffer.from([0xde, 0xad, 0xbe, 0xef]));

    const response = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/files/write",
        {
          method: "POST",
          body: JSON.stringify({
            source: "local",
            path: "Hardware/capture.bin",
            content: "corrupted",
          }),
          headers: {
            "content-type": "application/json",
          },
        },
        ADMIN_EMAIL
      ),
      "/files/write"
    );

    expect(response.status).toBe(400);
    const payload = await readJson(response);
    expect(payload.error).toMatchObject({
      code: "BAD_REQUEST",
      message: "文件类型不受支持：Hardware/capture.bin",
    });
    expect(fs.readFileSync(binaryPath)).toEqual(Buffer.from([0xde, 0xad, 0xbe, 0xef]));
  });

  it("returns a structured bad request for oversized local text files", async () => {
    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(hardwareDir, { recursive: true });
    fs.writeFileSync(
      path.join(hardwareDir, "oversized.log"),
      `${"0123456789abcdef".repeat(131072)}\n`,
      "utf-8"
    );

    const response = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/files/read?source=local&path=Hardware%2Foversized.log",
        {},
        ADMIN_EMAIL
      ),
      "/files/read"
    );

    expect(response.status).toBe(400);
    const payload = await readJson(response);
    expect(payload.error).toMatchObject({
      code: "BAD_REQUEST",
      message: "文件过大，禁止直接打开：Hardware/oversized.log（最大支持 2 MiB）",
    });
  });

  it("returns a friendly bad request error when reading a local directory as a file", async () => {
    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(path.join(hardwareDir, "assets"), { recursive: true });

    const response = await handleAdminApiRequest(
      buildRequest("/api/admin/files/read?source=local&path=Hardware%2Fassets", {}, ADMIN_EMAIL),
      "/files/read"
    );

    expect(response.status).toBe(400);
    const payload = await readJson(response);
    expect(payload.error).toMatchObject({
      code: "BAD_REQUEST",
      message: "路径不是文件：Hardware/assets",
    });
  });

  it("initializes the local content source once and reuses it for repeated admin writes", async () => {
    const { LocalContentSource, getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const initializedFilePath = "Hardware/new-admin-file.md";
    const repeatedFilePath = "Hardware/repeated-admin-file.md";
    fs.mkdirSync(hardwareDir, { recursive: true });

    const manager = getContentSourceManager();
    const originalInitialize = LocalContentSource.prototype.initialize;
    const originalSyncAll = manager.syncAll;
    let initializeCalls = 0;

    LocalContentSource.prototype.initialize = async function (...args) {
      initializeCalls += 1;
      return await originalInitialize.apply(this, args);
    };
    manager.syncAll = (async () => ({
      success: true,
      startTime: Date.now(),
      endTime: Date.now(),
      sources: ["local"],
      stats: {
        totalProcessed: 0,
        created: 0,
        updated: 0,
        deleted: 0,
        skipped: 0,
        errors: 0,
      },
      errors: [],
      logs: [],
    })) as typeof manager.syncAll;

    try {
      const initializedWrite = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/write",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              path: initializedFilePath,
              content: "",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/write"
      );

      expect(initializedWrite.status).toBe(200);
      const initializedPayload = await readJson(initializedWrite);
      expect(initializedPayload.success).toBe(true);
      expect(fs.existsSync(path.join(hardwareDir, "new-admin-file.md"))).toBe(true);

      const firstRepeatedWrite = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/write",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              path: repeatedFilePath,
              content: "first",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/write"
      );
      expect(firstRepeatedWrite.status).toBe(200);
      const initializeCallsAfterFirstRepeatedWrite = initializeCalls;

      const secondRepeatedWrite = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/write",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              path: repeatedFilePath,
              content: "second",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/write"
      );
      expect(secondRepeatedWrite.status).toBe(200);
      expect(initializeCallsAfterFirstRepeatedWrite).toBeGreaterThan(0);
      expect(initializeCalls).toBe(initializeCallsAfterFirstRepeatedWrite);
      expect(fs.readFileSync(path.join(LOCAL_CONTENT_BASE_PATH, repeatedFilePath), "utf-8")).toBe(
        "second"
      );
    } finally {
      LocalContentSource.prototype.initialize = originalInitialize;
      manager.syncAll = originalSyncAll;
    }
  });

  it("writes extensionless text files without triggering content sync", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const textFilePath = "Hardware/USB-C Safe5V 诱骗器";
    fs.mkdirSync(hardwareDir, { recursive: true });

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    let syncCalls = 0;
    manager.syncAll = (async () => {
      syncCalls += 1;
      return createSuccessfulSyncResult();
    }) as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/write",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              path: textFilePath,
              content: "plain text payload",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/write"
      );

      expect(response.status).toBe(200);
      const payload = await readJson(response);
      expect(payload).toMatchObject({
        success: true,
        path: textFilePath,
      });
      expect(fs.readFileSync(path.join(LOCAL_CONTENT_BASE_PATH, textFilePath), "utf-8")).toBe(
        "plain text payload"
      );
      expect(syncCalls).toBe(0);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("initializes the local content source before renaming files", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(hardwareDir, { recursive: true });
    fs.writeFileSync(path.join(hardwareDir, "rename-me.md"), "rename");
    const databaseOnlyPostId = await seedPost({
      id: "post-database-only",
      slug: "database-only",
      title: "Database Only",
      body: "Database only",
      filePath: "",
    });

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    let syncedSources: string[] | null = null;
    let syncArgument: boolean | undefined;

    manager.syncAll = async function (isFullSync?: boolean) {
      syncArgument = isFullSync;
      const result = await originalSyncAll.call(this, isFullSync);
      syncedSources = result.sources;
      return result;
    } as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/rename",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              oldPath: "Hardware/rename-me.md",
              newName: "renamed.md",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/rename"
      );

      expect(response.status).toBe(200);
      expect(fs.existsSync(path.join(hardwareDir, "renamed.md"))).toBe(true);
      expect(syncedSources).toContain("local");
      expect(syncArgument).toBe(false);
      const databaseOnlyPost = await db
        .select()
        .from(posts)
        .where(eq(posts.id, databaseOnlyPostId))
        .get();
      expect(databaseOnlyPost).toMatchObject({
        id: databaseOnlyPostId,
        slug: "database-only",
      });
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("moves and copies local files through the admin API", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "docs");
    const archiveDir = path.join(hardwareDir, "archive");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "move-me.md"), "move");
    await seedPost({
      id: "Hardware/docs/move-me.md",
      slug: "move-me",
      title: "Move Me",
      body: "Move",
      filePath: "Hardware/docs/move-me.md",
    });
    await seedPostEmbedding("Hardware/docs/move-me.md", "move-me", "stale");
    await seedVectorizedFile("Hardware/docs/move-me.md", "move-me");
    const databaseOnlyPostId = await seedPost({
      id: "post-move-database-only",
      slug: "move-database-only",
      title: "Move Database Only",
      body: "Move database only",
      filePath: "",
    });

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    const syncArguments: Array<boolean | undefined> = [];
    manager.syncAll = (async (isFullSync?: boolean) => {
      syncArguments.push(isFullSync);
      return originalSyncAll.call(manager, isFullSync);
    }) as typeof manager.syncAll;

    try {
      const moveResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/docs/move-me.md"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );
      expect(moveResponse.status).toBe(200);
      const movePayload = await readJson(moveResponse);
      expect(movePayload.destinationPath).toBe("Hardware/archive");
      expect(movePayload.moved).toEqual([
        {
          path: "Hardware/docs/move-me.md",
          nextPath: "Hardware/archive/move-me.md",
          type: "file",
        },
      ]);
      expect(fs.existsSync(path.join(archiveDir, "move-me.md"))).toBe(true);
      const oldMovedPostAfterMove = await db
        .select()
        .from(posts)
        .where(eq(posts.id, "Hardware/docs/move-me.md"))
        .get();
      const movedPostAfterMove = await db
        .select()
        .from(posts)
        .where(eq(posts.id, "Hardware/archive/move-me.md"))
        .get();
      const oldMoveEmbeddingsAfterMove = await db
        .select()
        .from(postEmbeddings)
        .where(eq(postEmbeddings.postId, "Hardware/docs/move-me.md"));
      const oldMoveVectorizedAfterMove = await db
        .select()
        .from(vectorizedFiles)
        .where(eq(vectorizedFiles.filepath, "Hardware/docs/move-me.md"))
        .get();
      expect(oldMovedPostAfterMove).toBeUndefined();
      expect(oldMoveEmbeddingsAfterMove).toHaveLength(0);
      expect(oldMoveVectorizedAfterMove).toBeUndefined();
      expect(movedPostAfterMove).toMatchObject({ id: "Hardware/archive/move-me.md" });

      const copyResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/archive/move-me.md"],
              destinationPath: "Hardware/docs",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );
      expect(copyResponse.status).toBe(400);
      const copyPayload = await readJson(copyResponse);
      expect(copyPayload.error.message).toContain("复制 Markdown 内容文件可能产生重复 slug");
      expect(fs.existsSync(path.join(docsDir, "move-me.md"))).toBe(false);
      expect(syncArguments).toEqual([false]);
      const movedPost = await db
        .select()
        .from(posts)
        .where(eq(posts.id, "Hardware/archive/move-me.md"))
        .get();
      const databaseOnlyPost = await db
        .select()
        .from(posts)
        .where(eq(posts.id, databaseOnlyPostId))
        .get();
      expect(movedPost).toMatchObject({ id: "Hardware/archive/move-me.md" });
      expect(databaseOnlyPost).toMatchObject({
        id: databaseOnlyPostId,
        slug: "move-database-only",
      });
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("keeps database-only posts when deleting local file entries", async () => {
    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "delete-safe");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "delete-me.md"), "# Delete Me\n");
    const databaseOnlyPostId = await seedPost({
      id: "post-delete-database-only",
      slug: "delete-database-only",
      title: "Delete Database Only",
      body: "Delete database only",
      filePath: "",
    });

    const response = await handleAdminApiRequest(
      buildRequest(
        "/api/admin/files/delete",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            source: "local",
            entries: [{ path: "Hardware/delete-safe/delete-me.md", type: "file" }],
          }),
        },
        ADMIN_EMAIL
      ),
      "/files/delete"
    );

    expect(response.status).toBe(200);
    expect(fs.existsSync(path.join(docsDir, "delete-me.md"))).toBe(false);
    const deletedLocalPost = await db
      .select()
      .from(posts)
      .where(eq(posts.id, "Hardware/delete-safe/delete-me.md"))
      .get();
    const databaseOnlyPost = await db
      .select()
      .from(posts)
      .where(eq(posts.id, databaseOnlyPostId))
      .get();
    expect(deletedLocalPost).toBeUndefined();
    expect(databaseOnlyPost).toMatchObject({
      id: databaseOnlyPostId,
      slug: "delete-database-only",
    });
  });

  it("keeps local file source enabled when CONTENT_SOURCES contains only legacy values", async () => {
    process.env.CONTENT_SOURCES = "webdav";

    try {
      const response = await handleAdminApiRequest(
        buildRequest("/api/admin/files/sources", {}, ADMIN_EMAIL),
        "/files/sources"
      );

      expect(response.status).toBe(200);
      const payload = await readJson(response);
      expect(payload[0]).toMatchObject({
        name: "local",
        type: "local",
        enabled: true,
      });
    } finally {
      resetHttpCompatEnv();
    }
  });

  it("rolls back file writes when content sync fails", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(hardwareDir, { recursive: true });

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () =>
      createFailedSyncResult("index unavailable")) as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/write",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              path: "Hardware/sync-failure.md",
              content: "sync failure",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/write"
      );

      expect(response.status).toBe(500);
      const payload = await readJson(response);
      expect(payload.error.message).toContain("内容同步失败：index unavailable");
      expect(fs.existsSync(path.join(hardwareDir, "sync-failure.md"))).toBe(false);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rolls back file-tree mutations when content sync fails", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const preservedPostId = await seedPost({
      id: "Hardware/existing-post.md",
      slug: "existing-post",
      title: "Existing Post",
      body: "Existing body",
      filePath: "Hardware/existing-post.md",
    });
    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "docs");
    const archiveDir = path.join(hardwareDir, "archive");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "rename.md"), "rename");
    fs.writeFileSync(path.join(docsDir, "move.md"), "move");
    fs.writeFileSync(path.join(docsDir, "copy.txt"), "copy");
    fs.writeFileSync(path.join(docsDir, "delete.md"), "delete");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () =>
      createFailedSyncResult("index unavailable")) as typeof manager.syncAll;

    try {
      const renameResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/rename",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              oldPath: "Hardware/docs/rename.md",
              newName: "renamed.md",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/rename"
      );

      expect(renameResponse.status).toBe(500);
      expect(fs.existsSync(path.join(docsDir, "rename.md"))).toBe(true);
      expect(fs.existsSync(path.join(docsDir, "renamed.md"))).toBe(false);

      const moveResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/docs/move.md"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );

      expect(moveResponse.status).toBe(500);
      expect(fs.existsSync(path.join(docsDir, "move.md"))).toBe(true);
      expect(fs.existsSync(path.join(archiveDir, "move.md"))).toBe(false);

      const copyResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/docs/copy.txt"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );

      expect(copyResponse.status).toBe(500);
      expect(fs.existsSync(path.join(docsDir, "copy.txt"))).toBe(true);
      expect(fs.existsSync(path.join(archiveDir, "copy.txt"))).toBe(false);

      const deleteResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/delete",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              entries: [{ path: "Hardware/docs/delete.md", type: "file" }],
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/delete"
      );

      expect(deleteResponse.status).toBe(500);
      expect(fs.existsSync(path.join(docsDir, "delete.md"))).toBe(true);
      expect(fs.readFileSync(path.join(docsDir, "delete.md"), "utf-8")).toBe("delete");
      expect(
        fs
          .readdirSync(LOCAL_CONTENT_BASE_PATH)
          .some((entry) => entry.startsWith(".admin-delete-rollback-"))
      ).toBe(false);
      const preservedPost = await db
        .select()
        .from(posts)
        .where(eq(posts.id, preservedPostId))
        .get();
      expect(preservedPost).toMatchObject({
        id: preservedPostId,
        slug: "existing-post",
        title: "Existing Post",
      });
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("scopes file mutation sync rollback to mutated post and vector rows", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const stablePostId = await seedPost({
      id: "Hardware/stable.md",
      slug: "stable",
      title: "Stable",
      body: "Stable body",
      filePath: "Hardware/stable.md",
    });
    await seedPostEmbedding(stablePostId, "stable", "before");
    await seedVectorizedFile(stablePostId, "stable");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(hardwareDir, { recursive: true });
    fs.writeFileSync(path.join(hardwareDir, "rename-scoped.md"), "rename scoped");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => {
      await seedPost({
        id: "blog/concurrent.md",
        slug: "concurrent",
        title: "Concurrent",
        body: "Concurrent body",
        filePath: "blog/concurrent.md",
      });
      await seedPost({
        id: "Hardware/renamed-scoped.md",
        slug: "renamed-scoped",
        title: "Renamed Scoped",
        body: "Renamed body",
        filePath: "Hardware/renamed-scoped.md",
      });
      await seedPostEmbedding("Hardware/renamed-scoped.md", "renamed-scoped", "ghost");
      await seedVectorizedFile("Hardware/renamed-scoped.md", "renamed-scoped");
      return createFailedSyncResult("index unavailable");
    }) as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/rename",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              oldPath: "Hardware/rename-scoped.md",
              newName: "renamed-scoped.md",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/rename"
      );

      expect(response.status).toBe(500);
      expect(fs.existsSync(path.join(hardwareDir, "rename-scoped.md"))).toBe(true);
      expect(fs.existsSync(path.join(hardwareDir, "renamed-scoped.md"))).toBe(false);

      const concurrentPost = await db
        .select()
        .from(posts)
        .where(eq(posts.id, "blog/concurrent.md"))
        .get();
      const stablePost = await db.select().from(posts).where(eq(posts.id, stablePostId)).get();
      const ghostPost = await db
        .select()
        .from(posts)
        .where(eq(posts.id, "Hardware/renamed-scoped.md"))
        .get();
      const stableEmbeddings = await db
        .select()
        .from(postEmbeddings)
        .where(eq(postEmbeddings.postId, stablePostId));
      const ghostEmbeddings = await db
        .select()
        .from(postEmbeddings)
        .where(eq(postEmbeddings.postId, "Hardware/renamed-scoped.md"));
      const stableVectorized = await db
        .select()
        .from(vectorizedFiles)
        .where(eq(vectorizedFiles.filepath, stablePostId))
        .get();
      const ghostVectorized = await db
        .select()
        .from(vectorizedFiles)
        .where(eq(vectorizedFiles.filepath, "Hardware/renamed-scoped.md"))
        .get();

      expect(concurrentPost).toMatchObject({
        id: "blog/concurrent.md",
        slug: "concurrent",
      });
      expect(stablePost).toMatchObject({ id: stablePostId, slug: "stable" });
      expect(ghostPost).toBeUndefined();
      expect(stableEmbeddings).toHaveLength(1);
      expect(ghostEmbeddings).toHaveLength(0);
      expect(stableVectorized).toMatchObject({ filepath: stablePostId, slug: "stable" });
      expect(ghostVectorized).toBeUndefined();
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rolls back partial delete backups when batched delete setup fails", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");
    const fsPromises = await import("node:fs/promises");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "first.md"), "first");
    fs.writeFileSync(path.join(docsDir, "second.md"), "second");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    const originalRename = fsPromises.rename;
    let backupRenameCount = 0;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;
    mock.module("node:fs/promises", () => ({
      ...fsPromises,
      rename: async (...args: Parameters<typeof originalRename>) => {
        const nextPath = String(args[1]);
        if (nextPath.includes(".admin-delete-rollback-")) {
          backupRenameCount++;
          if (backupRenameCount === 2) {
            throw new Error("injected backup failure");
          }
        }
        return originalRename(...args);
      },
    }));

    try {
      const deleteResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/delete",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              entries: [
                { path: "Hardware/docs/first.md", type: "file" },
                { path: "Hardware/docs/second.md", type: "file" },
              ],
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/delete"
      );

      expect(deleteResponse.status).toBe(500);
      expect(fs.readFileSync(path.join(docsDir, "first.md"), "utf-8")).toBe("first");
      expect(fs.readFileSync(path.join(docsDir, "second.md"), "utf-8")).toBe("second");
      expect(
        fs
          .readdirSync(LOCAL_CONTENT_BASE_PATH)
          .some((entry) => entry.startsWith(".admin-delete-rollback-"))
      ).toBe(false);
    } finally {
      mock.restore();
      manager.syncAll = originalSyncAll;
    }
  });

  it("rewrites runtime file URLs when writing MDX files", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(path.join(hardwareDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(hardwareDir, "assets", "cover.png"), "cover");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/write",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              path: "Hardware/article.mdx",
              content:
                "---\nimage: /api/files/local/Hardware/assets/cover.png\n---\n\n![cover](/api/files/local/Hardware/assets/cover.png)",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/write"
      );

      expect(response.status).toBe(200);
      const savedContent = fs.readFileSync(path.join(hardwareDir, "article.mdx"), "utf-8");
      expect(savedContent).not.toContain("/api/files/");
      expect(savedContent).toContain("image: ./assets/cover.png");
      expect(savedContent).toContain("![cover](./assets/cover.png)");
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rebases moved markdown links and rejects copied markdown file links", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "docs");
    const archiveDir = path.join(hardwareDir, "archive");
    fs.mkdirSync(path.join(docsDir, "assets"), { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "assets", "cover.png"), "cover");
    fs.writeFileSync(
      path.join(docsDir, "linked.md"),
      [
        "---",
        "image: ./assets/cover.png",
        "---",
        "",
        "![cover](./assets/cover.png)",
        "![[./assets/wiki.png|1200]]",
      ].join("\n")
    );

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const moveResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/docs/linked.md"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );
      expect(moveResponse.status).toBe(200);
      const movedContent = fs.readFileSync(path.join(archiveDir, "linked.md"), "utf-8");
      expect(movedContent).toContain("image: ../docs/assets/cover.png");
      expect(movedContent).toContain("![cover](../docs/assets/cover.png)");
      expect(movedContent).toContain("![[../docs/assets/wiki.png|1200]]");

      const copyResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/archive/linked.md"],
              destinationPath: "Hardware/docs",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );
      expect(copyResponse.status).toBe(400);
      const copyPayload = await readJson(copyResponse);
      expect(copyPayload.error.message).toContain("复制 Markdown 内容文件可能产生重复 slug");
      expect(fs.existsSync(path.join(docsDir, "linked.md"))).toBe(false);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rejects moving and copying local files across configured content roots", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const blogDir = path.join(LOCAL_CONTENT_BASE_PATH, "blog");
    fs.mkdirSync(hardwareDir, { recursive: true });
    fs.mkdirSync(blogDir, { recursive: true });
    fs.writeFileSync(path.join(hardwareDir, "move-me.md"), "move");
    fs.writeFileSync(path.join(hardwareDir, "copy-me.txt"), "copy");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/move-me.md"],
              destinationPath: "blog",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );

      expect(response.status).toBe(400);
      const payload = await readJson(response);
      expect(payload.error.message).toContain("不能跨内容根目录操作项目");
      expect(fs.existsSync(path.join(hardwareDir, "move-me.md"))).toBe(true);
      expect(fs.existsSync(path.join(blogDir, "move-me.md"))).toBe(false);

      const copyResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/copy-me.txt"],
              destinationPath: "blog",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );

      expect(copyResponse.status).toBe(400);
      const copyPayload = await readJson(copyResponse);
      expect(copyPayload.error.message).toContain("不能跨内容根目录操作项目");
      expect(fs.existsSync(path.join(hardwareDir, "copy-me.txt"))).toBe(true);
      expect(fs.existsSync(path.join(blogDir, "copy-me.txt"))).toBe(false);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rejects empty destinations for local move and copy operations", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const blogDir = path.join(LOCAL_CONTENT_BASE_PATH, "blog");
    fs.mkdirSync(blogDir, { recursive: true });
    fs.writeFileSync(path.join(blogDir, "move-me.md"), "move");
    fs.writeFileSync(path.join(blogDir, "copy-me.md"), "copy");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const moveResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["blog/move-me.md"],
              destinationPath: "",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );

      expect(moveResponse.status).toBe(400);
      expect(fs.existsSync(path.join(blogDir, "move-me.md"))).toBe(true);
      expect(fs.existsSync(path.join(LOCAL_CONTENT_BASE_PATH, "move-me.md"))).toBe(false);

      const copyResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["blog/copy-me.md"],
              destinationPath: "",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );

      expect(copyResponse.status).toBe(400);
      expect(fs.existsSync(path.join(blogDir, "copy-me.md"))).toBe(true);
      expect(fs.existsSync(path.join(LOCAL_CONTENT_BASE_PATH, "copy-me.md"))).toBe(false);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rebases inbound markdown references after moving local asset files", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const assetsDir = path.join(hardwareDir, "assets");
    const archiveDir = path.join(hardwareDir, "archive");
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, "cover.png"), "cover");
    fs.writeFileSync(
      path.join(hardwareDir, "post.md"),
      ["---", "image: ./assets/cover.png", "---", "", "![cover](./assets/cover.png)"].join("\n")
    );

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/assets/cover.png"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );

      expect(response.status).toBe(200);
      const content = fs.readFileSync(path.join(hardwareDir, "post.md"), "utf-8");
      expect(content).toContain("image: ./archive/cover.png");
      expect(content).toContain("![cover](./archive/cover.png)");
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rolls back local file moves when inbound markdown reference rebasing fails", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const assetsDir = path.join(hardwareDir, "assets");
    const archiveDir = path.join(hardwareDir, "archive");
    const postPath = path.join(hardwareDir, "post.md");
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, "cover.png"), "cover");
    fs.writeFileSync(postPath, "![cover](./assets/cover.png)");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      fs.chmodSync(postPath, 0o444);
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/assets/cover.png"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(fs.existsSync(path.join(assetsDir, "cover.png"))).toBe(true);
      expect(fs.existsSync(path.join(archiveDir, "cover.png"))).toBe(false);
      fs.chmodSync(postPath, 0o644);
      expect(fs.readFileSync(postPath, "utf-8")).toBe("![cover](./assets/cover.png)");
    } finally {
      fs.chmodSync(postPath, 0o644);
      manager.syncAll = originalSyncAll;
    }
  });

  it("rolls back local file renames when inbound markdown reference rebasing fails", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const assetsDir = path.join(hardwareDir, "assets");
    const postPath = path.join(hardwareDir, "post.md");
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, "cover.png"), "cover");
    fs.writeFileSync(postPath, "![cover](./assets/cover.png)");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      fs.chmodSync(postPath, 0o444);
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/rename",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              oldPath: "Hardware/assets/cover.png",
              newName: "hero.png",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/rename"
      );

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(fs.existsSync(path.join(assetsDir, "cover.png"))).toBe(true);
      expect(fs.existsSync(path.join(assetsDir, "hero.png"))).toBe(false);
      fs.chmodSync(postPath, 0o644);
      expect(fs.readFileSync(postPath, "utf-8")).toBe("![cover](./assets/cover.png)");
    } finally {
      fs.chmodSync(postPath, 0o644);
      manager.syncAll = originalSyncAll;
    }
  });

  it("rejects copying markdown content files before creating targets", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "docs");
    const archiveDir = path.join(hardwareDir, "archive");
    const sourcePath = path.join(docsDir, "linked.md");
    fs.mkdirSync(path.join(docsDir, "assets"), { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "assets", "cover.png"), "cover");
    fs.writeFileSync(sourcePath, "![cover](./assets/cover.png)");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/docs/linked.md"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );

      expect(response.status).toBe(400);
      const payload = await readJson(response);
      expect(payload.error.message).toContain("复制 Markdown 内容文件可能产生重复 slug");
      expect(fs.existsSync(path.join(archiveDir, "linked.md"))).toBe(false);
      expect(fs.existsSync(sourcePath)).toBe(true);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rebases inbound markdown references after renaming local asset files", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const assetsDir = path.join(hardwareDir, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, "cover.png"), "cover");
    fs.writeFileSync(
      path.join(hardwareDir, "post.md"),
      ["---", "image: ./assets/cover.png", "---", "", "![cover](./assets/cover.png)"].join("\n")
    );

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/rename",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              oldPath: "Hardware/assets/cover.png",
              newName: "hero.png",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/rename"
      );

      expect(response.status).toBe(200);
      const content = fs.readFileSync(path.join(hardwareDir, "post.md"), "utf-8");
      expect(content).toContain("image: ./assets/hero.png");
      expect(content).toContain("![cover](./assets/hero.png)");
      expect(fs.existsSync(path.join(assetsDir, "hero.png"))).toBe(true);
      expect(fs.existsSync(path.join(assetsDir, "cover.png"))).toBe(false);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rebases inbound markdown references across configured roots after renaming local assets", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const blogAssetsDir = path.join(LOCAL_CONTENT_BASE_PATH, "blog", "assets");
    const memoDir = path.join(LOCAL_CONTENT_BASE_PATH, "Memos");
    fs.mkdirSync(blogAssetsDir, { recursive: true });
    fs.mkdirSync(memoDir, { recursive: true });
    fs.writeFileSync(path.join(blogAssetsDir, "cover.png"), "cover");
    fs.writeFileSync(
      path.join(memoDir, "note.md"),
      ["# Note", "", "![cover](../blog/assets/cover.png)"].join("\n")
    );

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/rename",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              oldPath: "blog/assets/cover.png",
              newName: "hero.png",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/rename"
      );

      expect(response.status).toBe(200);
      const memoContent = fs.readFileSync(path.join(memoDir, "note.md"), "utf-8");
      expect(memoContent).toContain("![cover](../blog/assets/hero.png)");
      expect(fs.existsSync(path.join(blogAssetsDir, "hero.png"))).toBe(true);
      expect(fs.existsSync(path.join(blogAssetsDir, "cover.png"))).toBe(false);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rejects copying directory subtrees that contain markdown content files", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "docs");
    const archiveDir = path.join(hardwareDir, "archive");
    const sharedDir = path.join(docsDir, "shared");
    fs.mkdirSync(path.join(docsDir, "series"), { recursive: true });
    fs.mkdirSync(path.join(docsDir, "series", "assets"), { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, "logo.png"), "logo");
    fs.writeFileSync(path.join(docsDir, "series", "assets", "cover.png"), "cover");
    fs.writeFileSync(
      path.join(docsDir, "series", "overview.md"),
      [
        "---",
        "title: Series",
        "slug: series",
        "---",
        "",
        "# Series",
        "",
        "![cover](./assets/cover.png)",
        "![logo](../shared/logo.png)",
      ].join("\n")
    );

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const copyResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/docs/series"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );

      expect(copyResponse.status).toBe(400);
      const payload = await readJson(copyResponse);
      expect(payload.error.message).toContain("复制 Markdown 内容文件可能产生重复 slug");
      expect(fs.existsSync(path.join(archiveDir, "series"))).toBe(false);
      const originalContent = fs.readFileSync(path.join(docsDir, "series", "overview.md"), "utf-8");
      expect(originalContent).toContain("slug: series");
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("copies non-markdown asset entries in one batch", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "docs");
    const archiveDir = path.join(hardwareDir, "archive");
    fs.mkdirSync(path.join(docsDir, "assets"), { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "assets", "cover.png"), "cover");
    fs.writeFileSync(path.join(docsDir, "assets", "hero.png"), "hero");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const copyResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/docs/assets"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );

      expect(copyResponse.status).toBe(200);
      expect(fs.existsSync(path.join(archiveDir, "assets", "cover.png"))).toBe(true);
      expect(fs.existsSync(path.join(archiveDir, "assets", "hero.png"))).toBe(true);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rebases persisted markdown asset links for .markdown files", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "docs");
    const archiveDir = path.join(hardwareDir, "archive");
    fs.mkdirSync(path.join(docsDir, "assets"), { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "assets", "cover.png"), "cover");
    fs.writeFileSync(
      path.join(docsDir, "linked.markdown"),
      ["---", "image: ./assets/cover.png", "---", "", "![cover](./assets/cover.png)"].join("\n")
    );

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const moveResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/docs/linked.markdown"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );
      expect(moveResponse.status).toBe(200);

      const movedContent = fs.readFileSync(path.join(archiveDir, "linked.markdown"), "utf-8");
      expect(movedContent).toContain("image: ../docs/assets/cover.png");
      expect(movedContent).toContain("![cover](../docs/assets/cover.png)");
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rebases persisted markdown asset links for .mdx files", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "docs");
    const archiveDir = path.join(hardwareDir, "archive");
    fs.mkdirSync(path.join(docsDir, "assets"), { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "assets", "cover.png"), "cover");
    fs.writeFileSync(
      path.join(docsDir, "linked.mdx"),
      ["---", "image: ./assets/cover.png", "---", "", "![cover](./assets/cover.png)"].join("\n")
    );

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const moveResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/docs/linked.mdx"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );
      expect(moveResponse.status).toBe(200);

      const movedContent = fs.readFileSync(path.join(archiveDir, "linked.mdx"), "utf-8");
      expect(movedContent).toContain("image: ../docs/assets/cover.png");
      expect(movedContent).toContain("![cover](../docs/assets/cover.png)");
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rejects copying local files when the destination already has the same name", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const docsDir = path.join(hardwareDir, "docs");
    const archiveDir = path.join(hardwareDir, "archive");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "duplicate.txt"), "from-docs");
    fs.writeFileSync(path.join(archiveDir, "duplicate.txt"), "from-archive");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const copyResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/archive/duplicate.txt"],
              destinationPath: "Hardware/docs",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );

      expect(copyResponse.status).toBe(409);
      const payload = await readJson(copyResponse);
      expect(payload.error.message).toContain("目标已存在");
      expect(fs.readFileSync(path.join(docsDir, "duplicate.txt"), "utf-8")).toBe("from-docs");
      expect(fs.readFileSync(path.join(archiveDir, "duplicate.txt"), "utf-8")).toBe("from-archive");
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rejects nested selection payloads for local move operations", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const seriesDir = path.join(hardwareDir, "series");
    const nestedDir = path.join(seriesDir, "react");
    const archiveDir = path.join(hardwareDir, "archive");
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, "notes.md"), "nested");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const moveResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/series", "Hardware/series/react/notes.md"],
              destinationPath: "Hardware/archive",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );

      expect(moveResponse.status).toBe(400);
      const payload = await readJson(moveResponse);
      expect(payload.error.message).toContain("不能同时操作父目录与其子项");
      expect(fs.existsSync(seriesDir)).toBe(true);
      expect(fs.existsSync(path.join(nestedDir, "notes.md"))).toBe(true);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rejects moving or copying a directory into its descendant directory", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const seriesDir = path.join(hardwareDir, "series");
    const reactDir = path.join(seriesDir, "react");
    fs.mkdirSync(reactDir, { recursive: true });
    fs.writeFileSync(path.join(seriesDir, "overview.txt"), "series");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const moveResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/series"],
              destinationPath: "Hardware/series/react",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );

      expect(moveResponse.status).toBe(400);
      const movePayload = await readJson(moveResponse);
      expect(movePayload.error.message).toContain("不能将目录移动到其自身或后代目录内");

      const copyResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["Hardware/series"],
              destinationPath: "Hardware/series/react",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );

      expect(copyResponse.status).toBe(400);
      const copyPayload = await readJson(copyResponse);
      expect(copyPayload.error.message).toContain("不能将目录复制到其自身或后代目录内");
      expect(fs.existsSync(seriesDir)).toBe(true);
      expect(fs.existsSync(reactDir)).toBe(true);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rejects dot-segment destinations for local move and copy operations", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const blogDir = path.join(LOCAL_CONTENT_BASE_PATH, "blog");
    fs.mkdirSync(blogDir, { recursive: true });
    fs.writeFileSync(path.join(blogDir, "post.md"), "post");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const moveResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/move",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["blog/post.md"],
              destinationPath: "blog/..",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/move"
      );

      expect(moveResponse.status).toBe(400);
      const movePayload = await readJson(moveResponse);
      expect(movePayload.error.message).toContain("本地路径不能包含 . 或 .. 路径段");

      const copyResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/copy",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              paths: ["blog/post.md"],
              destinationPath: "blog/..",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/copy"
      );

      expect(copyResponse.status).toBe(400);
      const copyPayload = await readJson(copyResponse);
      expect(copyPayload.error.message).toContain("本地路径不能包含 . 或 .. 路径段");
      expect(fs.existsSync(path.join(blogDir, "post.md"))).toBe(true);
      expect(fs.existsSync(path.join(LOCAL_CONTENT_BASE_PATH, "post.md"))).toBe(false);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("rejects deleting non-empty directories and allows deleting empty directories", async () => {
    const { getContentSourceManager } = await import("@/lib/content-sources");

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    const fullDir = path.join(hardwareDir, "full-dir");
    const emptyDir = path.join(hardwareDir, "empty-dir");
    fs.mkdirSync(fullDir, { recursive: true });
    fs.mkdirSync(emptyDir, { recursive: true });
    fs.writeFileSync(path.join(fullDir, "nested.md"), "nested");

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => createSuccessfulSyncResult()) as typeof manager.syncAll;

    try {
      const failedDeleteResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/delete",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              entries: [{ path: "Hardware/full-dir", type: "directory" }],
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/delete"
      );
      expect(failedDeleteResponse.status).toBe(400);
      const failedPayload = await readJson(failedDeleteResponse);
      expect(failedPayload.error.message).toContain("目录不为空");

      const successDeleteResponse = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/delete",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              entries: [{ path: "Hardware/empty-dir", type: "directory" }],
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/delete"
      );
      expect(successDeleteResponse.status).toBe(200);
      const successPayload = await readJson(successDeleteResponse);
      expect(successPayload.deleted).toEqual([
        {
          path: "Hardware/empty-dir",
          type: "directory",
        },
      ]);
      expect(fs.existsSync(emptyDir)).toBe(false);
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });

  it("uses the current local content env after config modules were imported earlier", async () => {
    process.env.LOCAL_CONTENT_BASE_PATH = "";
    process.env.CONTENT_SOURCES = "webdav";

    await import("@/config/paths?http-compat-stale-config-preload");

    resetHttpCompatEnv();
    const { resetContentSourceManager } = await import("@/lib/content-sources");
    await resetContentSourceManager();

    const hardwareDir = path.join(LOCAL_CONTENT_BASE_PATH, "Hardware");
    fs.mkdirSync(hardwareDir, { recursive: true });

    const manager = (await import("@/lib/content-sources")).getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => ({
      success: true,
      startTime: Date.now(),
      endTime: Date.now(),
      sources: ["local"],
      stats: {
        totalProcessed: 0,
        created: 0,
        updated: 0,
        deleted: 0,
        skipped: 0,
        errors: 0,
      },
      errors: [],
      logs: [],
    })) as typeof manager.syncAll;

    try {
      const response = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/write",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              path: "Hardware/stale-config-admin-file.md",
              content: "from-current-env",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/write"
      );

      expect(response.status).toBe(200);
      expect(fs.readFileSync(path.join(hardwareDir, "stale-config-admin-file.md"), "utf-8")).toBe(
        "from-current-env"
      );
    } finally {
      manager.syncAll = originalSyncAll;
      resetHttpCompatEnv();
      await resetContentSourceManager();
    }
  });

  it("re-registers the local content source when env-derived roots change", async () => {
    const { getContentSourceManager, resetContentSourceManager } = await import(
      "@/lib/content-sources"
    );
    await resetContentSourceManager();

    const firstBasePath = path.join(LOCAL_CONTENT_BASE_PATH, "first-root");
    const secondBasePath = path.join(LOCAL_CONTENT_BASE_PATH, "second-root");
    fs.mkdirSync(path.join(firstBasePath, "Hardware"), { recursive: true });
    fs.mkdirSync(path.join(secondBasePath, "Projects"), { recursive: true });

    process.env.LOCAL_CONTENT_BASE_PATH = firstBasePath;
    process.env.LOCAL_BLOG_PATH = "/Hardware";
    process.env.LOCAL_PROJECTS_PATH = "/projects";

    const manager = getContentSourceManager();
    const originalSyncAll = manager.syncAll;
    manager.syncAll = (async () => ({
      success: true,
      startTime: Date.now(),
      endTime: Date.now(),
      sources: ["local"],
      stats: {
        totalProcessed: 0,
        created: 0,
        updated: 0,
        deleted: 0,
        skipped: 0,
        errors: 0,
      },
      errors: [],
      logs: [],
    })) as typeof manager.syncAll;

    try {
      const firstWrite = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/write",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              path: "Hardware/first-root-file.md",
              content: "first-root",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/write"
      );
      expect(firstWrite.status).toBe(200);
      expect(
        fs.readFileSync(path.join(firstBasePath, "Hardware/first-root-file.md"), "utf-8")
      ).toBe("first-root");

      process.env.LOCAL_CONTENT_BASE_PATH = secondBasePath;
      process.env.LOCAL_BLOG_PATH = "/blog";
      process.env.LOCAL_PROJECTS_PATH = "/Projects";

      const secondWrite = await handleAdminApiRequest(
        buildRequest(
          "/api/admin/files/write",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: "local",
              path: "Projects/second-root-file.md",
              content: "second-root",
            }),
          },
          ADMIN_EMAIL
        ),
        "/files/write"
      );
      expect(secondWrite.status).toBe(200);
      expect(fs.existsSync(path.join(firstBasePath, "Projects/second-root-file.md"))).toBe(false);
      expect(
        fs.readFileSync(path.join(secondBasePath, "Projects/second-root-file.md"), "utf-8")
      ).toBe("second-root");
    } finally {
      manager.syncAll = originalSyncAll;
    }
  });
});
