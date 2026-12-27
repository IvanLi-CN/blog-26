import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import OpenAI from "openai";
import { ZodError, z } from "zod";
import type { AiUsageContext } from "@/lib/ai-usage";
import { db } from "@/lib/db";
import { isValidIconId } from "@/lib/icons/aliases";
import {
  decorateUpstreamLlmModelNames,
  type LlmModelCapability,
  type LlmModelSource,
  toBuiltinLlmModelOptions,
} from "@/lib/llm-models";
import { type LlmTier, llmTierSchema } from "@/lib/llm-settings";
import { hasTrustedSameOriginNavigation } from "@/lib/public-cors";
import { frontendUsers } from "@/lib/schema";
import { aiSearchModeSchema } from "@/lib/search/settings";
import { normalizeTagPath } from "@/lib/tag-directory";
import { createContext } from "@/server/context";
import { handleAdminPreviewAssetRequest } from "@/server/public-media";
import { appRouter } from "@/server/router";
import {
  ADMIN_USAGE_RANGES,
  type AdminUsageGroupBy,
  type AdminUsageRange,
  getAdminAiUsageOverview,
  listAdminUsers,
  resetAdminUserQuota,
} from "@/server/services/admin-ai-usage";
import {
  AdminOidcSettingsConfigError,
  AdminOidcSettingsConflictError,
  AdminOidcSettingsInputError,
  getAdminOidcSettingsPayload,
  resetAdminOidcSettings,
  updateAdminOidcSettings,
} from "@/server/services/admin-oidc-settings";
import type {
  ContentRevisionActorKind,
  ContentRevisionChangeKind,
  ContentRevisionDomain,
} from "@/server/services/content-revision-service";
import { getAdminLlmModelCatalog } from "@/server/services/llm-model-catalog";
import {
  getAdminLlmSettingsPayload,
  getResolvedLlmConfig,
  LlmSettingsConfigError,
  LlmSettingsInputError,
  LlmSettingsTestError,
  testAdminLlmSettings,
  updateAdminLlmSettings,
} from "@/server/services/llm-settings";
import { getAdminSearchSettings, saveSearchPolicy } from "@/server/services/search-policy";
import { getSearchValidationRun, startSearchValidation } from "@/server/services/search-validation";
import {
  getSiteFeatureSettings,
  SiteFeatureSettingsConflictError,
  updateSiteFeatureSettings,
} from "@/server/services/site-features";
import { organizeTagsWithAI } from "@/server/services/tag-ai";
import {
  assignTagDescription,
  getAllTagDescriptions,
  listDormantTagEnhancements,
  removeDormantTagEnhancement,
  TagEnhancementConflictError,
} from "@/server/services/tag-descriptions";
import {
  readTagGroupsFromDB,
  validateTagGroupsConfig,
  writeTagGroupsToDB,
} from "@/server/services/tag-groups";
import {
  assignCategoryIcon,
  assignTagIcon,
  getAllCategoryIcons,
  getAllTagIcons,
  suggestCategoryIcon,
  suggestTagIcon,
} from "@/server/services/tag-icons";
import { getTagSummaries } from "@/server/services/tag-service";
import { handlePlaybookAuthoringRequest } from "./playbook-authoring";

function json(data: unknown, init: ResponseInit = {}, extraHeaders?: Headers) {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  if (extraHeaders) {
    for (const [key, value] of extraHeaders.entries()) {
      headers.set(key, value);
    }
  }
  return new Response(JSON.stringify(data), { ...init, headers });
}

function serializeValidationDetails(error: ZodError | LlmSettingsInputError) {
  if (error instanceof ZodError) {
    return error.issues.map((issue) => ({
      code: issue.code,
      message: issue.message,
      path: issue.path,
      minimum: "minimum" in issue ? issue.minimum : undefined,
      inclusive: "inclusive" in issue ? issue.inclusive : undefined,
      origin: "origin" in issue ? issue.origin : undefined,
    }));
  }

  return undefined;
}

function trpcErrorResponse(error: TRPCError, resHeaders?: Headers) {
  return json(
    {
      error: {
        code: error.code,
        message: error.message,
        details:
          error.cause instanceof ZodError ? serializeValidationDetails(error.cause) : undefined,
      },
    },
    { status: statusFromTrpcError(error) },
    resHeaders
  );
}

function statusFromTrpcError(error: TRPCError) {
  switch (error.code) {
    case "BAD_REQUEST":
      return 400;
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "METHOD_NOT_SUPPORTED":
      return 405;
    case "CONFLICT":
      return 409;
    case "PRECONDITION_FAILED":
      return 412;
    case "NOT_IMPLEMENTED":
      return 501;
    case "SERVICE_UNAVAILABLE":
      return 503;
    default:
      return 500;
  }
}

function methodNotAllowed(method: string, resHeaders?: Headers) {
  return json(
    { error: { code: "METHOD_NOT_SUPPORTED", message: `Method ${method} not allowed` } },
    { status: 405 },
    resHeaders
  );
}

async function parseJsonBody<T = Record<string, unknown>>(request: Request): Promise<T> {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    return {} as T;
  }
  try {
    return (await request.json()) as T;
  } catch {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid JSON body" });
  }
}

function getString(value: string | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function getNumber(value: string | null, fallback: number): number {
  if (value === null || value.trim() === "") return fallback;
  const raw = Number(value);
  return Number.isFinite(raw) ? raw : fallback;
}

async function listUpstreamLlmModels(tier: LlmTier = "chat") {
  const resolved = await getResolvedLlmConfig();
  const target = resolved[tier];
  const apiKey = target.apiKey;
  if (!apiKey) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${tier} model API key is not configured`,
    });
  }

  const client = new OpenAI({
    apiKey,
    baseURL: target.baseUrl || undefined,
  });
  const page = await client.models.list();
  const modelIds = page.data.map((model) => model.id);
  return decorateUpstreamLlmModelNames(modelIds, modelCapabilityForTier(tier));
}

function modelCapabilityForTier(tier: LlmTier): LlmModelCapability {
  if (tier === "embedding") return "embedding";
  if (tier === "rerank") return "rerank";
  return "chat";
}

async function createCallerForRequest(request: Request) {
  const resHeaders = new Headers();
  const ctx = await createContext({ req: request, resHeaders });
  return {
    caller: appRouter.createCaller(ctx),
    resHeaders,
    ctx,
  };
}

function withExtraHeaders(request: Request, extraHeaders: HeadersInit) {
  const headers = new Headers(request.headers);
  for (const [key, value] of new Headers(extraHeaders).entries()) {
    headers.set(key, value);
  }
  return new Request(request, { headers });
}

async function createAdminCallerForRequest(request: Request) {
  const state = await createCallerForRequest(request);
  const user = state.ctx.user;
  if (!user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Unauthorized" });
  }
  if (!state.ctx.isAdmin) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Forbidden" });
  }
  return { ...state, ctx: { ...state.ctx, user } };
}

function buildTagIconOverview(
  groupsCfg: Awaited<ReturnType<typeof readTagGroupsFromDB>>,
  summaries: Awaited<ReturnType<typeof getTagSummaries>>
) {
  const tagToGroup = new Map<string, { key: string; title: string }>();
  for (const group of groupsCfg.groups) {
    for (const tag of group.tags) {
      tagToGroup.set(tag, { key: group.key, title: group.title });
    }
  }

  const grouped = new Map<
    string,
    {
      key: string;
      title: string;
      tags: Array<{ name: string; lastSegment: string; count: number }>;
    }
  >();

  const ensure = (key: string, title: string) => {
    let record = grouped.get(key);
    if (!record) {
      record = { key, title, tags: [] };
      grouped.set(key, record);
    }
    return record;
  };

  for (const tag of summaries) {
    const group = tagToGroup.get(tag.name);
    const record = group ? ensure(group.key, group.title) : ensure("other", "Other");
    record.tags.push({
      name: tag.name,
      lastSegment: tag.lastSegment,
      count: tag.count,
    });
  }

  const ordered = groupsCfg.groups
    .map((group) => ({
      key: group.key,
      title: group.title,
      tags: grouped.get(group.key)?.tags ?? [],
    }))
    .filter((group) => group.tags.length > 0);

  if ((grouped.get("other")?.tags.length ?? 0) > 0) {
    ordered.push({ key: "other", title: "Other", tags: grouped.get("other")?.tags ?? [] });
  }

  return ordered;
}

export async function handleAdminApiRequest(request: Request, subPath: string) {
  try {
    const url = new URL(request.url);
    const pathname = subPath.replace(/\/+/g, "/").replace(/\/$/, "") || "/";

    if (pathname === "/session") {
      if (request.method !== "GET") return methodNotAllowed(request.method);
      const { ctx, resHeaders } = await createCallerForRequest(request);
      return json(
        {
          user: ctx.user ?? null,
          isAdmin: ctx.isAdmin,
        },
        { status: 200 },
        resHeaders
      );
    }

    const { caller, resHeaders, ctx } = await createAdminCallerForRequest(request);
    const adminFrontendUserId = ctx.user
      ? ((
          await db
            .select({ id: frontendUsers.id })
            .from(frontendUsers)
            .where(eq(frontendUsers.adminUserId, ctx.user.id))
            .get()
        )?.id ?? null)
      : null;
    const adminMetering = {
      frontendUserId: adminFrontendUserId,
      isAdmin: ctx.isAdmin,
      chargePersonalQuota: false,
      metadata: { adminUserId: ctx.user?.id ?? null },
    } satisfies Pick<
      AiUsageContext,
      "frontendUserId" | "isAdmin" | "chargePersonalQuota" | "metadata"
    >;

    if (pathname === "/github-binding") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.githubBinding.get(),
        { status: 200, headers: { "cache-control": "no-store" } },
        resHeaders
      );
    }

    if (pathname === "/github-binding/unbind") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      if (!hasTrustedSameOriginNavigation(request)) {
        return json(
          { error: { code: "FORBIDDEN", message: "请求来源不受信任" } },
          { status: 403 },
          resHeaders
        );
      }
      return json(await caller.admin.githubBinding.unbind(), { status: 200 }, resHeaders);
    }

    if (
      pathname === "/playbook/objects" ||
      pathname.startsWith("/playbook/objects/") ||
      pathname === "/playbook/publish" ||
      pathname === "/playbook/pull" ||
      pathname === "/playbook/diff" ||
      pathname === "/playbook/mirror/retry" ||
      pathname === "/playbook/rollback" ||
      pathname === "/playbook/status"
    ) {
      const response = await handlePlaybookAuthoringRequest(
        request,
        pathname,
        { id: ctx.user.id, source: "admin" },
        { resHeaders }
      );
      if (response) return response;
    }

    if (pathname === "/search-settings") {
      if (request.method === "GET")
        return json(
          await getAdminSearchSettings(),
          { status: 200, headers: { "cache-control": "no-store" } },
          resHeaders
        );
      if (request.method === "PUT")
        return json(await saveSearchPolicy(await request.json()), { status: 200 }, resHeaders);
      return methodNotAllowed(request.method, resHeaders);
    }

    if (pathname === "/oidc-settings") {
      if (request.method === "GET") {
        return json(
          await getAdminOidcSettingsPayload(),
          { status: 200, headers: { "cache-control": "no-store" } },
          resHeaders
        );
      }
      if (request.method === "PUT") {
        try {
          return json(
            await updateAdminOidcSettings(await parseJsonBody(request)),
            { status: 200 },
            resHeaders
          );
        } catch (error) {
          if (error instanceof ZodError) {
            return json(
              { error: { code: "BAD_REQUEST", message: "OIDC 配置格式不正确" } },
              { status: 400 },
              resHeaders
            );
          }
          if (error instanceof AdminOidcSettingsInputError) {
            return json(
              { error: { code: error.code, message: error.message } },
              { status: error.status },
              resHeaders
            );
          }
          if (error instanceof AdminOidcSettingsConflictError) {
            return json(
              { error: { code: error.code, message: error.message } },
              { status: error.status },
              resHeaders
            );
          }
          if (error instanceof AdminOidcSettingsConfigError) {
            return json(
              { error: { code: error.code, message: error.message } },
              { status: error.status },
              resHeaders
            );
          }
          throw error;
        }
      }
      if (request.method === "DELETE") {
        const expectedRevision = Number(url.searchParams.get("expectedRevision") ?? "0");
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
          return json(
            {
              error: {
                code: "BAD_REQUEST",
                message: "expectedRevision must be a non-negative integer",
              },
            },
            { status: 400 },
            resHeaders
          );
        }
        try {
          return json(
            await resetAdminOidcSettings(expectedRevision),
            { status: 200, headers: { "cache-control": "no-store" } },
            resHeaders
          );
        } catch (error) {
          if (error instanceof AdminOidcSettingsConflictError) {
            return json(
              { error: { code: error.code, message: error.message } },
              { status: error.status },
              resHeaders
            );
          }
          throw error;
        }
      }
      return methodNotAllowed(request.method, resHeaders);
    }

    if (pathname === "/site-features") {
      if (request.method === "GET") {
        return json(
          await getSiteFeatureSettings(),
          { status: 200, headers: { "cache-control": "no-store" } },
          resHeaders
        );
      }
      if (request.method === "PUT") {
        try {
          return json(
            await updateSiteFeatureSettings(await request.json()),
            { status: 200 },
            resHeaders
          );
        } catch (error) {
          if (error instanceof ZodError) {
            return json(
              { error: { code: "BAD_REQUEST", message: "站点功能配置格式不正确" } },
              { status: 400 },
              resHeaders
            );
          }
          if (error instanceof SiteFeatureSettingsConflictError) {
            return json(
              { error: { code: error.code, message: error.message } },
              { status: error.status },
              resHeaders
            );
          }
          throw error;
        }
      }
      return methodNotAllowed(request.method, resHeaders);
    }

    if (pathname === "/search-settings/validate") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = z
        .object({ mode: aiSearchModeSchema })
        .strict()
        .parse(await request.json());
      return json(
        await startSearchValidation(body.mode, {
          feature: "search-validation",
          ...adminMetering,
        }),
        { status: 202 },
        resHeaders
      );
    }
    const validationMatch = pathname.match(/^\/search-settings\/validation\/([0-9a-f-]{36})$/u);
    if (validationMatch) {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const run = getSearchValidationRun(validationMatch[1]);
      return run
        ? json(run, { status: 200, headers: { "cache-control": "no-store" } }, resHeaders)
        : json(
            { error: { code: "NOT_FOUND", message: "Validation run not found" } },
            { status: 404 },
            resHeaders
          );
    }
    if (pathname === "/llm-settings") {
      if (request.method === "GET") {
        return json(await getAdminLlmSettingsPayload(), { status: 200 }, resHeaders);
      }
      if (request.method === "PUT") {
        const body = await parseJsonBody(request);
        try {
          return json(await updateAdminLlmSettings(body as never), { status: 200 }, resHeaders);
        } catch (error) {
          if (error instanceof ZodError || error instanceof LlmSettingsInputError) {
            return json(
              {
                error: {
                  code: "BAD_REQUEST",
                  message: error.message,
                  details: serializeValidationDetails(error),
                },
              },
              { status: 400 },
              resHeaders
            );
          }
          if (error instanceof LlmSettingsConfigError) {
            return json(
              {
                error: {
                  code: error.code,
                  message: error.message,
                },
              },
              { status: error.status },
              resHeaders
            );
          }
          throw error;
        }
      }
      return methodNotAllowed(request.method, resHeaders);
    }

    if (pathname === "/llm-settings/test") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      try {
        const payload = body as { tier?: unknown; settings?: unknown };
        const tier = llmTierSchema.parse(payload.tier);
        return json(
          await testAdminLlmSettings(tier, payload.settings as never, {
            feature: "model-validation",
            ...adminMetering,
          }),
          { status: 200 },
          resHeaders
        );
      } catch (error) {
        if (error instanceof ZodError || error instanceof LlmSettingsInputError) {
          return json(
            {
              error: {
                code: "BAD_REQUEST",
                message: error.message,
                details: serializeValidationDetails(error),
              },
            },
            { status: 400 },
            resHeaders
          );
        }
        if (error instanceof LlmSettingsTestError) {
          return json(
            {
              error: {
                code: error.code,
                message: error.message,
              },
            },
            { status: error.status },
            resHeaders
          );
        }
        throw error;
      }
    }

    if (pathname === "/llm-settings/catalog") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const tierValue = getString(url.searchParams.get("tier"));
      try {
        const tier = tierValue ? llmTierSchema.parse(tierValue) : undefined;
        return json(
          await getAdminLlmModelCatalog({ tier, signal: request.signal }),
          { status: 200 },
          resHeaders
        );
      } catch (error) {
        if (error instanceof ZodError) {
          return json(
            {
              error: {
                code: "BAD_REQUEST",
                message: error.message,
              },
            },
            { status: 400 },
            resHeaders
          );
        }
        throw error;
      }
    }

    const previewPostMatch = pathname.match(/^\/preview\/posts\/(.+)$/);
    if (previewPostMatch) {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const slug = decodeURIComponent(previewPostMatch[1]);
      const previewRequest = withExtraHeaders(request, { "x-admin-preview": "1" });
      const previewState = await createCallerForRequest(previewRequest);
      const post = await previewState.caller.posts.get({ slug });
      return json(
        {
          kind: "post",
          ...post,
        },
        { status: 200 },
        previewState.resHeaders
      );
    }

    const previewAssetMatch = pathname.match(
      /^\/preview\/assets\/(post|memo)\/([^/]+)\/([0-9a-f]+)(?:\/([a-z0-9-]+))?\/(card|cover|content|full|social|poster|play)\.([a-z0-9]+)$/iu
    );
    if (previewAssetMatch) {
      return handleAdminPreviewAssetRequest(request, {
        kind: previewAssetMatch[1],
        slug: decodeURIComponent(previewAssetMatch[2]),
        mediaHash: previewAssetMatch[3],
        renderId: previewAssetMatch[4],
        variant: previewAssetMatch[5],
        ext: previewAssetMatch[6],
      });
    }

    const previewMemoMatch = pathname.match(/^\/preview\/memos\/(.+)$/);
    if (previewMemoMatch) {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const slug = decodeURIComponent(previewMemoMatch[1]);
      const previewRequest = withExtraHeaders(request, { "x-admin-preview": "1" });
      const previewState = await createCallerForRequest(previewRequest);
      const memo = await previewState.caller.memos.bySlug({ slug });
      return json(
        {
          kind: "memo",
          ...memo,
        },
        { status: 200 },
        previewState.resHeaders
      );
    }

    if (pathname === "/dashboard/stats") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.dashboard.stats(), { status: 200 }, resHeaders);
    }

    if (pathname === "/dashboard/recent-activity") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.dashboard.recentActivity({
          limit: getNumber(url.searchParams.get("limit"), 10),
        }),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/dashboard/ai-usage") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const overview = await getAdminAiUsageOverview({ range: "7d" });
      return json(
        {
          timezone: overview.timezone,
          range: { from: overview.range.from, to: overview.range.to },
          metric: overview.metric,
          trend: overview.trend,
        },
        { status: 200, headers: { "cache-control": "no-store" } },
        resHeaders
      );
    }

    if (pathname === "/users") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await listAdminUsers({
          search: getString(url.searchParams.get("search")),
        }),
        { status: 200, headers: { "cache-control": "no-store" } },
        resHeaders
      );
    }

    if (pathname === "/project-status/overview") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.projectStatus.overview(), { status: 200 }, resHeaders);
    }

    if (pathname === "/project-status/history") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.projectStatus.history({
          limit: getNumber(url.searchParams.get("limit"), 30),
        }),
        { status: 200 },
        resHeaders
      );
    }

    const userQuotaResetMatch = pathname.match(/^\/users\/([^/]+)\/(?:quota-reset|reset-quota)$/u);
    if (userQuotaResetMatch) {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      if (!hasTrustedSameOriginNavigation(request)) {
        return json(
          { error: { code: "FORBIDDEN", message: "请求来源不受信任" } },
          { status: 403 },
          resHeaders
        );
      }
      let userId: string;
      try {
        userId = decodeURIComponent(userQuotaResetMatch[1]);
      } catch {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid user id" });
      }
      const result = await resetAdminUserQuota(userId);
      if (!result) {
        return json(
          { error: { code: "NOT_FOUND", message: "前台用户不存在" } },
          { status: 404 },
          resHeaders
        );
      }
      return json({ success: true, ...result }, { status: 200 }, resHeaders);
    }

    if (pathname === "/project-status/trigger") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      if (!hasTrustedSameOriginNavigation(request)) {
        return json(
          { error: { code: "FORBIDDEN", message: "请求来源不受信任" } },
          { status: 403 },
          resHeaders
        );
      }
      return json(await caller.admin.projectStatus.trigger(), { status: 202 }, resHeaders);
    }

    if (pathname === "/ai-usage" || pathname === "/ai-usage/overview") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const range = getString(url.searchParams.get("range")) as AdminUsageRange | undefined;
      if (range && !ADMIN_USAGE_RANGES.includes(range)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid AI usage range" });
      }
      const status = getString(url.searchParams.get("status"));
      const groupBy = (getString(url.searchParams.get("groupBy")) ??
        "feature") as AdminUsageGroupBy;
      if (!["user", "feature", "model"].includes(groupBy)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid AI usage group" });
      }
      if (
        status &&
        !["success", "failure", "cancelled", "missing", "incomplete"].includes(status)
      ) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid AI usage result" });
      }
      const from = getString(url.searchParams.get("from"));
      const to = getString(url.searchParams.get("to"));
      if (range === "custom") {
        const validDay = (value: string | undefined) => {
          if (!value || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
          const [year, month, day] = value.split("-").map(Number);
          const parsed = new Date(Date.UTC(year, month - 1, day));
          return (
            parsed.getUTCFullYear() === year &&
            parsed.getUTCMonth() === month - 1 &&
            parsed.getUTCDate() === day
          );
        };
        if (!validDay(from) || !validDay(to) || (from as string) > (to as string)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid AI usage date range" });
        }
      }
      return json(
        await getAdminAiUsageOverview({
          range,
          from,
          to,
          groupBy,
          filters: {
            frontendUserId: getString(url.searchParams.get("user")),
            feature: getString(url.searchParams.get("feature")),
            model: getString(url.searchParams.get("model")),
            status: status as
              | "success"
              | "failure"
              | "cancelled"
              | "missing"
              | "incomplete"
              | undefined,
          },
        }),
        { status: 200, headers: { "cache-control": "no-store" } },
        resHeaders
      );
    }

    if (pathname === "/ai-usage/policy") {
      if (request.method === "GET") {
        const { getAssistantQuotaPolicy } = await import("@/lib/ai-usage");
        return json(await getAssistantQuotaPolicy(), { status: 200 }, resHeaders);
      }
      if (request.method !== "PUT") return methodNotAllowed(request.method, resHeaders);
      if (!hasTrustedSameOriginNavigation(request)) {
        return json(
          { error: { code: "FORBIDDEN", message: "请求来源不受信任" } },
          { status: 403 },
          resHeaders
        );
      }
      const body = await parseJsonBody(request);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Request body must be an object" });
      }
      const positiveInteger = (value: unknown, name: string) => {
        if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `${name} must be a non-negative integer`,
          });
        }
        return value;
      };
      const timezone = typeof body.timezone === "string" ? body.timezone : "Asia/Shanghai";
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
      } catch {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "timezone must be a valid IANA timezone",
        });
      }
      const { setAssistantQuotaPolicy } = await import("@/lib/ai-usage");
      return json(
        await setAssistantQuotaPolicy({
          tokenHourlyLimit: positiveInteger(body.tokenHourlyLimit, "tokenHourlyLimit"),
          tokenWeeklyLimit: positiveInteger(body.tokenWeeklyLimit, "tokenWeeklyLimit"),
          questionHourlyLimit: positiveInteger(body.questionHourlyLimit, "questionHourlyLimit"),
          questionWeeklyLimit: positiveInteger(body.questionWeeklyLimit, "questionWeeklyLimit"),
          maxConversations: positiveInteger(body.maxConversations, "maxConversations"),
          retentionMs: positiveInteger(body.retentionMs, "retentionMs"),
          timezone,
        }),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/posts") {
      if (request.method === "GET") {
        const result = await caller.admin.posts.list({
          page: getNumber(url.searchParams.get("page"), 1),
          limit: getNumber(url.searchParams.get("limit"), 10),
          search: getString(url.searchParams.get("search")),
          status:
            (getString(url.searchParams.get("status")) as
              | "all"
              | "published"
              | "draft"
              | undefined) ?? "all",
          sortBy:
            (getString(url.searchParams.get("sortBy")) as
              | "publishDate"
              | "updateDate"
              | "title"
              | undefined) ?? "publishDate",
          sortOrder:
            (getString(url.searchParams.get("sortOrder")) as "asc" | "desc" | undefined) ?? "desc",
        });
        return json(result, { status: 200 }, resHeaders);
      }

      if (request.method === "POST") {
        const body = await parseJsonBody(request);
        try {
          return json(await caller.admin.posts.create(body as never), { status: 200 }, resHeaders);
        } catch (error) {
          if (error instanceof TRPCError) {
            return trpcErrorResponse(error, resHeaders);
          }
          throw error;
        }
      }

      return methodNotAllowed(request.method, resHeaders);
    }

    if (pathname === "/posts/batch") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      return json(await caller.admin.posts.batchUpdate(body as never), { status: 200 }, resHeaders);
    }

    if (pathname === "/posts/vectorize") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = (await parseJsonBody(request)) as {
        slug?: string;
        isFull?: boolean;
        model?: string;
        chunking?: boolean;
      };

      if (body.slug) {
        return json(
          await caller.admin.vectorize.vectorizeBySlug({
            slug: body.slug,
            model: body.model,
            chunking: body.chunking,
          }),
          { status: 200 },
          resHeaders
        );
      }

      return json(
        await caller.admin.vectorize.triggerVectorize({
          isFull: body.isFull ?? false,
          model: body.model,
          chunking: body.chunking,
        }),
        { status: 200 },
        resHeaders
      );
    }

    const postBySlugMatch = pathname.match(/^\/posts\/by-slug\/(.+)$/);
    if (postBySlugMatch) {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const slug = decodeURIComponent(postBySlugMatch[1]);
      return json(await caller.admin.posts.getBySlug({ slug }), { status: 200 }, resHeaders);
    }

    const postMatch = pathname.match(/^\/posts\/([^/]+)$/);
    if (postMatch) {
      const id = decodeURIComponent(postMatch[1]);
      if (request.method === "GET") {
        return json(await caller.admin.posts.get({ id }), { status: 200 }, resHeaders);
      }
      if (request.method === "PATCH") {
        const body = await parseJsonBody(request);
        try {
          return json(
            await caller.admin.posts.update({ id, ...(body as object) } as never),
            { status: 200 },
            resHeaders
          );
        } catch (error) {
          if (error instanceof TRPCError) {
            return trpcErrorResponse(error, resHeaders);
          }
          throw error;
        }
      }
      if (request.method === "DELETE") {
        return json(await caller.admin.posts.delete({ id }), { status: 200 }, resHeaders);
      }
      return methodNotAllowed(request.method, resHeaders);
    }

    if (pathname === "/comments") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.comments.list({
          page: getNumber(url.searchParams.get("page"), 1),
          limit: getNumber(url.searchParams.get("limit"), 20),
          search: getString(url.searchParams.get("search")),
          status:
            (getString(url.searchParams.get("status")) as
              | "all"
              | "approved"
              | "pending"
              | "rejected"
              | "deleted"
              | undefined) ?? "all",
          targetType:
            (getString(url.searchParams.get("targetType")) as
              | "article"
              | "memo"
              | "project"
              | undefined) ?? undefined,
          sortBy:
            (getString(url.searchParams.get("sortBy")) as "createdAt" | "authorName" | undefined) ??
            "createdAt",
          sortOrder:
            (getString(url.searchParams.get("sortOrder")) as "asc" | "desc" | undefined) ?? "desc",
        }),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/comments/batch") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      return json(
        await caller.admin.comments.batchUpdate(body as never),
        { status: 200 },
        resHeaders
      );
    }

    const commentMatch = pathname.match(/^\/comments\/([^/]+)$/);
    if (commentMatch) {
      const id = decodeURIComponent(commentMatch[1]);
      if (request.method === "GET") {
        return json(await caller.admin.comments.get({ id }), { status: 200 }, resHeaders);
      }
      if (request.method === "PATCH") {
        const body = await parseJsonBody(request);
        return json(
          await caller.admin.comments.update({ id, ...(body as object) } as never),
          { status: 200 },
          resHeaders
        );
      }
      if (request.method === "DELETE") {
        const body = await parseJsonBody(request);
        return json(
          await caller.admin.comments.delete({ id, ...(body as object) } as never),
          { status: 200 },
          resHeaders
        );
      }
      return methodNotAllowed(request.method, resHeaders);
    }

    if (pathname === "/content-sync/status") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.contentSync.getStatus({
          source: url.searchParams.get("source") ?? "all",
          type: url.searchParams.get("type") ?? "all",
          edition: url.searchParams.get("edition") ?? "current",
        } as never),
        { status: 200 },
        resHeaders
      );
    }
    if (pathname === "/content-sync/rag/trigger") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.contentSync.triggerRagIndex((await parseJsonBody(request)) as never),
        { status: 202 },
        resHeaders
      );
    }
    if (pathname === "/content-sync/tasks") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.contentSync.getTasks({
          source: url.searchParams.get("source") ?? undefined,
          kind: url.searchParams.get("kind") ?? undefined,
          offset: getNumber(url.searchParams.get("offset"), 0),
          limit: getNumber(url.searchParams.get("limit"), 20),
        } as never),
        { status: 200 },
        resHeaders
      );
    }
    const taskProgressRoute = pathname.match(/^\/content-sync\/tasks\/([^/]+)\/progress$/);
    if (taskProgressRoute) {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.contentSync.getTaskProgress({ taskId: taskProgressRoute[1] }),
        { status: 200, headers: { "cache-control": "no-store" } },
        resHeaders
      );
    }
    const taskRoute = pathname.match(/^\/content-sync\/tasks\/([^/]+)(\/cancel|\/retry)?$/);
    if (taskRoute) {
      if (request.method !== (taskRoute[2] ? "POST" : "GET"))
        return methodNotAllowed(request.method, resHeaders);
      const input = { taskId: taskRoute[1] };
      if (taskRoute[2] === "/retry")
        return json(await caller.admin.contentRepo.retry(input), { status: 200 }, resHeaders);
      return json(
        taskRoute[2]
          ? await caller.admin.contentSync.cancelTask(input)
          : await caller.admin.contentSync.getTask(input),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/content-repo/status") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.contentRepo.status(), { status: 200 }, resHeaders);
    }
    if (pathname === "/content-history") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const params = url.searchParams;
      const numeric = (key: string) => {
        const raw = params.get(key);
        if (raw === null) return undefined;
        // A supplied value must parse; only an omitted one falls back to the default,
        // so `?limit=` is malformed rather than a silent 20.
        return raw.trim() === "" ? Number.NaN : Number(raw);
      };
      const from = numeric("from");
      const to = numeric("to");
      const limit = numeric("limit");
      const malformed = [
        ["from", from],
        ["to", to],
        ["limit", limit],
      ].filter(([, value]) => value !== undefined && !Number.isFinite(value));
      if (malformed.length > 0)
        return json(
          {
            error: {
              code: "BAD_REQUEST",
              message: `${malformed.map(([key]) => key).join(", ")} must be numeric`,
            },
          },
          { status: 400 },
          resHeaders
        );
      return json(
        await caller.admin.contentHistory.list({
          domain: (params.get("domain") ?? undefined) as ContentRevisionDomain | undefined,
          changeKind: (params.get("changeKind") ?? undefined) as
            | ContentRevisionChangeKind
            | undefined,
          slug: params.get("slug") ?? undefined,
          actorKind: (params.get("actorKind") ?? undefined) as ContentRevisionActorKind | undefined,
          actorId: params.get("actorId") ?? undefined,
          contentKey: params.get("contentKey") ?? undefined,
          from,
          to,
          limit: limit ?? 20,
          cursor: params.get("cursor") ?? undefined,
        }),
        { status: 200, headers: { "cache-control": "no-store" } },
        resHeaders
      );
    }
    if (pathname === "/content-history/days") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const params = url.searchParams;
      const rawFrom = params.get("from");
      const rawTo = params.get("to");
      const offsetRaw = params.get("offsetMinutes");
      const offsetMinutes = offsetRaw === null || offsetRaw === "" ? undefined : Number(offsetRaw);
      // `Number(null)` is 0, so a missing bound must be rejected before conversion.
      if (rawFrom === null || rawFrom === "" || rawTo === null || rawTo === "")
        return json(
          {
            error: {
              code: "BAD_REQUEST",
              message: "from and to are required and must be numeric",
            },
          },
          { status: 400 },
          resHeaders
        );
      const from = Number(rawFrom);
      const to = Number(rawTo);
      if (!Number.isFinite(from) || !Number.isFinite(to))
        return json(
          {
            error: {
              code: "BAD_REQUEST",
              message: "from and to are required and must be numeric",
            },
          },
          { status: 400 },
          resHeaders
        );
      if (offsetMinutes !== undefined && !Number.isFinite(offsetMinutes))
        return json(
          {
            error: { code: "BAD_REQUEST", message: "offsetMinutes must be numeric" },
          },
          { status: 400 },
          resHeaders
        );
      return json(
        await caller.admin.contentHistory.days({
          from,
          to,
          domain: (params.get("domain") ?? undefined) as ContentRevisionDomain | undefined,
          actorKind: (params.get("actorKind") ?? undefined) as ContentRevisionActorKind | undefined,
          offsetMinutes,
        }),
        { status: 200, headers: { "cache-control": "no-store" } },
        resHeaders
      );
    }
    if (pathname === "/content-history/get") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const id = url.searchParams.get("id");
      if (!id)
        return json(
          { error: { code: "BAD_REQUEST", message: "id is required" } },
          { status: 400 },
          resHeaders
        );
      return json(
        await caller.admin.contentHistory.get({ id }),
        { status: 200, headers: { "cache-control": "no-store" } },
        resHeaders
      );
    }
    if (pathname === "/content-repo/media") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const path = url.searchParams.get("path");
      if (!path) return json({ error: "path is required" }, { status: 400 }, resHeaders);
      return json(await caller.admin.contentRepo.media({ path }), { status: 200 }, resHeaders);
    }
    if (pathname === "/content-repo/media/remote") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const sha = url.searchParams.get("sha");
      const path = url.searchParams.get("path");
      if (!sha || !path)
        return json({ error: "sha and path are required" }, { status: 400 }, resHeaders);
      const media = await caller.admin.contentRepo.remoteMedia({ sha, path });
      if (media.status !== "ready" || !media.bytes)
        return json({ error: media.message ?? "unavailable" }, { status: 404 }, resHeaders);
      const headers = new Headers(resHeaders);
      headers.set("content-type", media.mime ?? "application/octet-stream");
      headers.set("cache-control", "no-store");
      headers.set(
        "content-disposition",
        `inline; filename="${path.split("/").pop() ?? "attachment"}"`
      );
      const body = new ArrayBuffer(media.bytes.byteLength);
      new Uint8Array(body).set(media.bytes);
      return new Response(body, { status: 200, headers });
    }
    if (pathname === "/content-repo/media/adopt" && request.method === "POST") {
      const body = (await parseJsonBody(request)) as { path?: string; media?: string };
      if (!body?.path || !body.media)
        return json({ error: "path and media are required" }, { status: 400 }, resHeaders);
      return json(
        await caller.admin.contentRepo.adoptMedia({ path: body.path, mediaPath: body.media }),
        { status: 200 },
        resHeaders
      );
    }
    if (pathname === "/content-repo/resolve" && request.method === "POST") {
      const body = (await parseJsonBody(request)) as { path?: string; text?: string };
      if (!body?.path || typeof body.text !== "string")
        return json({ error: "path and text are required" }, { status: 400 }, resHeaders);
      return json(
        await caller.admin.contentRepo.resolve({ path: body.path, text: body.text }),
        { status: 200 },
        resHeaders
      );
    }
    if (pathname === "/content-repo/diff") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const path = url.searchParams.get("path");
      if (!path) return json({ error: "path is required" }, { status: 400 }, resHeaders);
      return json(await caller.admin.contentRepo.diff({ path }), { status: 200 }, resHeaders);
    }
    if (pathname === "/content-repo/check") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const ids = url.searchParams.getAll("id");
      return json(
        await caller.admin.contentRepo.check(ids.length ? { ids } : undefined),
        { status: 200 },
        resHeaders
      );
    }
    const contentRepoTaskRoute = pathname.match(
      /^\/content-repo\/tasks\/([^/]+)(\/progress|\/retry)?$/
    );
    if (contentRepoTaskRoute) {
      const taskId = contentRepoTaskRoute[1];
      if (contentRepoTaskRoute[2] === "/retry") {
        if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
        return json(await caller.admin.contentRepo.retry({ taskId }), { status: 200 }, resHeaders);
      }
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.contentRepo.taskProgress({ taskId }),
        { status: 200, headers: { "cache-control": "no-store" } },
        resHeaders
      );
    }
    const contentRepoAction = pathname.match(
      /^\/content-repo\/(pull|push|merge|accept-remote|remove-remote-deleted)$/
    );
    if (contentRepoAction) {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = (await parseJsonBody(request)) as {
        ids?: string[];
        paths?: string[];
        all?: boolean;
      };
      switch (contentRepoAction[1]) {
        case "pull":
          return json(
            await caller.admin.contentRepo.pull({ ids: body?.ids }),
            { status: 202 },
            resHeaders
          );
        case "push":
          return json(
            await caller.admin.contentRepo.push({ ids: body?.ids, all: body?.all }),
            { status: 202 },
            resHeaders
          );
        case "merge":
          return json(
            await caller.admin.contentRepo.merge({ ids: body?.ids }),
            { status: 202 },
            resHeaders
          );
        case "accept-remote":
          return json(
            await caller.admin.contentRepo.acceptRemote({ paths: body?.paths }),
            { status: 200 },
            resHeaders
          );
        default:
          return json(
            await caller.admin.contentRepo.removeRemoteDeleted({ paths: body?.paths }),
            { status: 200 },
            resHeaders
          );
      }
    }

    if (pathname === "/content-sync/system-config") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.contentSync.getSystemConfig(), { status: 200 }, resHeaders);
    }

    if (pathname === "/content-sync/manager-stats") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.contentSync.getManagerStats(), { status: 200 }, resHeaders);
    }

    if (pathname === "/content-sync/content-stats") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.contentSync.getContentStats(), { status: 200 }, resHeaders);
    }

    if (pathname === "/content-sync/sources-status") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.contentSync.getSourcesStatus(), { status: 200 }, resHeaders);
    }

    if (pathname === "/content-sync/progress") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.contentSync.getSyncProgress(), { status: 200 }, resHeaders);
    }

    if (pathname === "/content-sync/logs") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.contentSync.getSyncLogs({
          limit: getNumber(url.searchParams.get("limit"), 100),
          offset: getNumber(url.searchParams.get("offset"), 0),
        }),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/content-sync/history") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.contentSync.getSyncHistory({
          limit: getNumber(url.searchParams.get("limit"), 20),
        }),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/content-sync/vectorization-stats") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.vectorize.getVectorizationStats(),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/content-sync/trigger") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      return json(
        await caller.admin.contentSync.triggerSync(body as never),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/content-sync/cancel") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.contentSync.cancelSync(), { status: 200 }, resHeaders);
    }

    if (pathname === "/content-sync/playbook/trigger") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.contentSync.triggerPlaybookSync(),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/content-sync/vectorize") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = (await parseJsonBody(request)) as {
        isFull?: boolean;
        model?: string;
        chunking?: boolean;
      };
      return json(
        await caller.admin.vectorize.triggerVectorize({
          isFull: body.isFull ?? true,
          model: body.model,
          chunking: body.chunking,
        }),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/jobs") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.jobs.list(), { status: 200 }, resHeaders);
    }

    if (pathname === "/jobs/trigger") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      return json(await caller.admin.jobs.trigger(body as never), { status: 200 }, resHeaders);
    }

    if (pathname === "/jobs/runs") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.jobs.runs({
          key: getString(url.searchParams.get("key")),
          limit: getNumber(url.searchParams.get("limit"), 20),
        }),
        { status: 200 },
        resHeaders
      );
    }

    const runLogMatch = pathname.match(/^\/jobs\/runs\/([^/]+)\/log$/);
    if (runLogMatch) {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const id = decodeURIComponent(runLogMatch[1]);
      return json(await caller.admin.jobs.getRunLog({ id }), { status: 200 }, resHeaders);
    }

    const runMatch = pathname.match(/^\/jobs\/runs\/([^/]+)$/);
    if (runMatch) {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const id = decodeURIComponent(runMatch[1]);
      return json(await caller.admin.jobs.getRun({ id }), { status: 200 }, resHeaders);
    }

    if (pathname === "/pats") {
      if (request.method === "GET") {
        return json(
          await caller.admin.personalAccessTokens.list({
            includeRevoked: url.searchParams.get("includeRevoked") === "true",
          }),
          { status: 200 },
          resHeaders
        );
      }
      if (request.method === "POST") {
        const body = await parseJsonBody(request);
        return json(
          await caller.admin.personalAccessTokens.create(body as never),
          { status: 200 },
          resHeaders
        );
      }
      return methodNotAllowed(request.method, resHeaders);
    }

    const revokePatMatch = pathname.match(/^\/pats\/([^/]+)\/revoke$/);
    if (revokePatMatch) {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const tokenId = decodeURIComponent(revokePatMatch[1]);
      return json(
        await caller.admin.personalAccessTokens.revoke({ tokenId }),
        { status: 200 },
        resHeaders
      );
    }

    const updatePatMatch = pathname.match(/^\/pats\/([^/]+)$/);
    if (updatePatMatch) {
      if (request.method !== "PATCH" && request.method !== "PUT") {
        return methodNotAllowed(request.method, resHeaders);
      }
      const tokenId = decodeURIComponent(updatePatMatch[1]);
      const body = (await parseJsonBody(request)) as Record<string, unknown>;
      return json(
        await caller.admin.personalAccessTokens.update({ tokenId, ...body } as never),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/llm/models") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const source = (url.searchParams.get("source") || "upstream") as LlmModelSource;
      const tierValue = getString(url.searchParams.get("tier"));
      if (source !== "upstream" && source !== "builtin") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid model source" });
      }
      try {
        const tier = tierValue ? llmTierSchema.parse(tierValue) : "chat";
        const models =
          source === "builtin" ? toBuiltinLlmModelOptions() : await listUpstreamLlmModels(tier);
        return json({ source, models }, { status: 200 }, resHeaders);
      } catch (error) {
        if (error instanceof ZodError) {
          return json(
            {
              error: {
                code: "BAD_REQUEST",
                message: error.message,
              },
            },
            { status: 400 },
            resHeaders
          );
        }
        throw error;
      }
    }

    if (pathname === "/tags/overview") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const [config, summaries, tagIcons, categoryIcons] = await Promise.all([
        readTagGroupsFromDB(),
        getTagSummaries({ includeDrafts: true, includeUnpublished: true }),
        getAllTagIcons(),
        getAllCategoryIcons(),
      ]);
      return json(
        {
          groups: config.groups,
          tagSummaries: summaries,
          tagIcons,
          categoryIcons,
          initialModel: (await getResolvedLlmConfig()).chat.model,
        },
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/tags/organize") {
      if (request.method === "GET") {
        const current = await readTagGroupsFromDB();
        return json({ success: true, data: current }, { status: 200 }, resHeaders);
      }

      if (request.method === "POST") {
        const body = (await parseJsonBody(request)) as {
          targetGroups?: number;
          persist?: boolean;
          model?: string;
        };

        const result = await organizeTagsWithAI({
          targetGroups: body.targetGroups,
          model: body.model,
          signal: request.signal,
          metering: { feature: "tag-organization", ...adminMetering },
        });

        if (body.persist) {
          const tagSummaries = await getTagSummaries({
            includeDrafts: true,
            includeUnpublished: true,
          });
          const knownTags = tagSummaries.map((item) => item.name);
          const validation = validateTagGroupsConfig({ groups: result.groups }, { knownTags });
          if (!validation.valid) {
            return json(
              { success: false, error: "Validation failed", details: validation.errors },
              { status: 422 },
              resHeaders
            );
          }
          await writeTagGroupsToDB(result.groups, knownTags);
        }

        return json({ success: true, data: result }, { status: 200 }, resHeaders);
      }

      if (request.method === "PUT") {
        const body = (await parseJsonBody(request)) as { groups?: unknown };
        if (!Array.isArray(body.groups)) {
          return json({ success: false, error: "Invalid payload" }, { status: 400 }, resHeaders);
        }
        const tagSummaries = await getTagSummaries({
          includeDrafts: true,
          includeUnpublished: true,
        });
        const knownTags = tagSummaries.map((item) => item.name);
        const validation = validateTagGroupsConfig({ groups: body.groups as any }, { knownTags });
        if (!validation.valid) {
          return json(
            { success: false, error: "Validation failed", details: validation.errors },
            { status: 422 },
            resHeaders
          );
        }
        await writeTagGroupsToDB(body.groups as any, knownTags);
        return json({ success: true }, { status: 200 }, resHeaders);
      }

      return methodNotAllowed(request.method, resHeaders);
    }

    if (pathname === "/tags/descriptions") {
      if (request.method === "GET") {
        const [summaries, descriptions] = await Promise.all([
          getTagSummaries({
            includeDrafts: true,
            includeUnpublished: true,
            includeArchived: true,
          }),
          getAllTagDescriptions(),
        ]);
        const knownTags = summaries.map((tag) => tag.name);
        return json(
          {
            descriptions,
            dormant: await listDormantTagEnhancements(knownTags),
          },
          { status: 200 },
          resHeaders
        );
      }
      if (request.method === "POST") {
        const body = (await parseJsonBody(request)) as { tag?: string; description?: string };
        const tag = normalizeTagPath(String(body.tag || ""));
        if (!tag)
          return json(
            { error: { code: "BAD_REQUEST", message: "tag required" } },
            { status: 400 },
            resHeaders
          );
        const description = typeof body.description === "string" ? body.description : "";
        await assignTagDescription(tag, description);
        return json({ ok: true }, { status: 200 }, resHeaders);
      }
      if (request.method === "DELETE") {
        const body = (await parseJsonBody(request)) as { tag?: string };
        const tag = String(body.tag || "").trim();
        if (!tag)
          return json(
            { error: { code: "BAD_REQUEST", message: "tag required" } },
            { status: 400 },
            resHeaders
          );
        const summaries = await getTagSummaries({
          includeDrafts: true,
          includeUnpublished: true,
          includeArchived: true,
        });
        try {
          const removed = await removeDormantTagEnhancement(
            tag,
            summaries.map((item) => item.name)
          );
          return json({ ok: true, removed }, { status: 200 }, resHeaders);
        } catch (error) {
          if (error instanceof TagEnhancementConflictError) {
            return json(
              { error: { code: "CONFLICT", message: error.message } },
              { status: 409 },
              resHeaders
            );
          }
          throw error;
        }
      }
      return methodNotAllowed(request.method, resHeaders);
    }

    if (pathname === "/tag-icons/overview") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      const [groupsCfg, summaries, tagIcons, categoryIcons] = await Promise.all([
        readTagGroupsFromDB(),
        getTagSummaries({ includeDrafts: false, includeUnpublished: false }),
        getAllTagIcons(),
        getAllCategoryIcons(),
      ]);
      return json(
        {
          groups: buildTagIconOverview(groupsCfg, summaries),
          iconsMap: tagIcons,
          categoryIcons,
        },
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/tag-icons/suggest") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = (await parseJsonBody(request)) as {
        type?: "tag" | "category";
        name?: string;
        key?: string;
        title?: string;
      };
      if (body.type === "tag") {
        const name = String(body.name || "").trim();
        if (!name) return json({ error: "name required" }, { status: 400 }, resHeaders);
        const result = await suggestTagIcon(name, {
          metering: { feature: "icon-rerank", ...adminMetering },
        });
        return json({ type: "tag", name, ...result }, { status: 200 }, resHeaders);
      }
      if (body.type === "category") {
        const key = String(body.key || "").trim();
        if (!key) return json({ error: "key required" }, { status: 400 }, resHeaders);
        const result = await suggestCategoryIcon(key, body.title ? String(body.title) : undefined, {
          metering: { feature: "icon-rerank", ...adminMetering },
        });
        return json(
          { type: "category", key, title: body.title, ...result },
          { status: 200 },
          resHeaders
        );
      }
      return json({ error: "invalid type" }, { status: 400 }, resHeaders);
    }

    if (pathname === "/tag-icons/assign") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = (await parseJsonBody(request)) as {
        type?: "tag" | "category";
        icon?: string;
        name?: string;
        key?: string;
      };
      const icon = typeof body.icon === "string" ? body.icon.trim() : "";
      const clearing = icon.length === 0;
      if (!clearing && !isValidIconId(icon)) {
        return json({ error: "invalid icon" }, { status: 400 }, resHeaders);
      }
      if (body.type === "tag") {
        const name = String(body.name || "").trim();
        if (!name || !normalizeTagPath(name))
          return json(
            { error: { code: "BAD_REQUEST", message: "name required" } },
            { status: 400 },
            resHeaders
          );
        await assignTagIcon(name, clearing ? null : icon);
        return json({ ok: true }, { status: 200 }, resHeaders);
      }
      if (body.type === "category") {
        const key = String(body.key || "").trim();
        if (!key) return json({ error: "key required" }, { status: 400 }, resHeaders);
        await assignCategoryIcon(key, clearing ? null : icon);
        return json({ ok: true }, { status: 200 }, resHeaders);
      }
      return json({ error: "invalid type" }, { status: 400 }, resHeaders);
    }

    if (pathname === "/files/sources") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(await caller.admin.files.getSources(), { status: 200 }, resHeaders);
    }

    if (pathname === "/files/tree") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.files.listDirectory({
          source: getString(url.searchParams.get("source")) || "local",
          path: url.searchParams.get("path") || "",
        }),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/files/read") {
      if (request.method !== "GET") return methodNotAllowed(request.method, resHeaders);
      return json(
        await caller.admin.files.readFile({
          source: getString(url.searchParams.get("source")) || "local",
          path: getString(url.searchParams.get("path")) || "",
        }),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/files/write") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      return json(await caller.admin.files.writeFile(body as never), { status: 200 }, resHeaders);
    }

    if (pathname === "/files/rename") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      return json(await caller.admin.files.renameFile(body as never), { status: 200 }, resHeaders);
    }

    if (pathname === "/files/create-directory") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      return json(
        await caller.admin.files.createDirectory(body as never),
        { status: 200 },
        resHeaders
      );
    }

    if (pathname === "/files/move") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      return json(await caller.admin.files.moveEntries(body as never), { status: 200 }, resHeaders);
    }

    if (pathname === "/files/copy") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      return json(await caller.admin.files.copyEntries(body as never), { status: 200 }, resHeaders);
    }

    if (pathname === "/files/delete") {
      if (request.method !== "POST") return methodNotAllowed(request.method, resHeaders);
      const body = await parseJsonBody(request);
      return json(
        await caller.admin.files.deleteEntries(body as never),
        { status: 200 },
        resHeaders
      );
    }

    return json(
      { error: { code: "NOT_FOUND", message: "Not found" } },
      { status: 404 },
      resHeaders
    );
  } catch (error) {
    if (error instanceof ZodError || error instanceof SyntaxError) {
      return json({ error: { code: "BAD_REQUEST", message: "请求参数不合法" } }, { status: 400 });
    }
    if (error instanceof TRPCError) {
      return trpcErrorResponse(error);
    }

    console.error("[admin-api] unexpected error", error);
    return json(
      { error: { code: "INTERNAL_SERVER_ERROR", message: "Internal server error" } },
      { status: 500 }
    );
  }
}
