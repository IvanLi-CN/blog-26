import { afterEach, describe, expect, test } from "bun:test";
import { projectRuntimeMetricsBySlug } from "../../site/lib/project-runtime-metrics";
import {
  getProjectRuntimeBaseUrl,
  getProjectRuntimeEndpoint,
  parseProjectRuntimeMetrics,
} from "../../site/lib/project-runtime-sources";

const envNames = [
  "PUBLIC_TOKEN_NE_METRICS_BASE_URL",
  "PUBLIC_TAVILY_HIKARI_METRICS_BASE_URL",
  "PUBLIC_OCTO_RILL_METRICS_BASE_URL",
] as const;

const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));

afterEach(() => {
  envNames.forEach((name) => {
    const value = originalEnv[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  });
});

function asTokenNePayload() {
  const metrics = structuredClone(projectRuntimeMetricsBySlug["token-ne"]);
  return {
    kind: metrics.kind,
    tokensPerMinute: metrics.tokensPerMinute,
    parallelCalls: metrics.parallelCalls,
    todayTokens: metrics.todayTokens,
    tokenActivity90d: {
      status: "partial",
      points: metrics.tokenActivity90d,
    },
  };
}

function asHikariPayload() {
  const metrics = structuredClone(projectRuntimeMetricsBySlug["tavily-hikari"]);
  return {
    todayRequests: metrics.todayRequests,
    todayCredits: metrics.todayCredits,
    monthCredits: metrics.monthCredits,
    totalCredits: metrics.totalCredits,
    requestActivity90d: metrics.requestActivity90d,
  };
}

function asOctoPayload() {
  const metrics = structuredClone(projectRuntimeMetricsBySlug["octo-rill"]);
  return {
    deduplicatedRepositories: {
      value: metrics.deduplicatedRepositories.value,
      trend: metrics.deduplicatedRepositories.trend.points.map((point) => point.value ?? 0),
    },
    pressure: {
      value: metrics.pressure.value,
      trend: metrics.pressure.trend.points.map((point) => point.value ?? 0),
    },
    freshness: Array.from(metrics.freshness),
  };
}

describe("project runtime sources", () => {
  test("keeps all three sources disabled when BaseURLs are empty", () => {
    envNames.forEach((name) => {
      delete process.env[name];
    });

    expect(getProjectRuntimeBaseUrl("token-ne")).toBe("");
    expect(getProjectRuntimeBaseUrl("tavily-hikari")).toBe("");
    expect(getProjectRuntimeBaseUrl("octo-rill")).toBe("");
    expect(getProjectRuntimeEndpoint("token-ne")).toBe("");
    expect(getProjectRuntimeEndpoint("tavily-hikari")).toBe("");
    expect(getProjectRuntimeEndpoint("octo-rill")).toBe("");
  });

  test("normalizes an enabled BaseURL and appends the shared endpoint path", () => {
    process.env.PUBLIC_TOKEN_NE_METRICS_BASE_URL = " https://metrics.example.test/// ";

    expect(getProjectRuntimeBaseUrl("token-ne")).toBe("https://metrics.example.test");
    expect(getProjectRuntimeEndpoint("token-ne")).toBe(
      "https://metrics.example.test/api/public/metrics/v1/token-ne"
    );
  });

  test("adapts the three approved response shapes without reordering data", () => {
    const tokenNe = parseProjectRuntimeMetrics("token-ne", asTokenNePayload());
    const hikari = parseProjectRuntimeMetrics("tavily-hikari", asHikariPayload());
    const octo = parseProjectRuntimeMetrics("octo-rill", asOctoPayload());

    expect(tokenNe?.kind).toBe("token-ne");
    expect(tokenNe && "tokenActivity90d" in tokenNe ? tokenNe.tokenActivity90d : []).toHaveLength(
      90
    );
    expect(hikari?.kind).toBe("tavily-hikari");
    expect(hikari && "requestActivity90d" in hikari ? hikari.requestActivity90d : []).toHaveLength(
      90
    );
    expect(octo?.kind).toBe("octo-rill");
    expect(octo && "freshness" in octo ? Array.from(octo.freshness).slice(0, 8) : []).toEqual(
      Array.from(projectRuntimeMetricsBySlug["octo-rill"].freshness).slice(0, 8)
    );
  });

  test("accepts OctoRill hourly trends with fewer than twelve available samples", () => {
    const octo = asOctoPayload();
    octo.deduplicatedRepositories.trend = octo.deduplicatedRepositories.trend.slice(-10);
    octo.pressure.trend = octo.pressure.trend.slice(-10);

    const parsed = parseProjectRuntimeMetrics("octo-rill", octo);

    expect(parsed?.kind).toBe("octo-rill");
    expect(parsed && "freshness" in parsed ? parsed.freshness.length : -1).toBe(
      octo.freshness.length
    );
  });

  test("keeps OctoRill hourly trend bounds strict", () => {
    const empty = asOctoPayload();
    empty.deduplicatedRepositories.trend = [];
    empty.pressure.trend = [];
    expect(parseProjectRuntimeMetrics("octo-rill", empty)).toBeNull();

    const oversized = asOctoPayload();
    oversized.deduplicatedRepositories.trend = Array(13).fill(0);
    oversized.pressure.trend = Array(13).fill(0);
    expect(parseProjectRuntimeMetrics("octo-rill", oversized)).toBeNull();
  });

  test("accepts missing historical token-ne values but rejects missing current trend values", () => {
    const payload = asTokenNePayload();
    payload.tokenActivity90d.points[0] = {
      date: payload.tokenActivity90d.points[0].date,
      value: null,
    };
    expect(parseProjectRuntimeMetrics("token-ne", payload)).not.toBeNull();

    const currentTrend = payload.tokensPerMinute.trend.points;
    const latestIndex = currentTrend.findLastIndex((point) => point.value !== null);
    currentTrend[latestIndex] = { ...currentTrend[latestIndex], value: null };
    expect(parseProjectRuntimeMetrics("token-ne", payload)).toBeNull();
  });

  test("accepts zero metrics and empty OctoRill repositories", () => {
    const tokenNe = asTokenNePayload();
    tokenNe.tokensPerMinute.value = 0;
    tokenNe.tokensPerMinute.trend.points = tokenNe.tokensPerMinute.trend.points.map((point) => ({
      ...point,
      value: 0,
    }));
    expect(parseProjectRuntimeMetrics("token-ne", tokenNe)?.kind).toBe("token-ne");

    const hikari = asHikariPayload();
    hikari.todayRequests.value = 0;
    hikari.todayRequests.trend.points = hikari.todayRequests.trend.points.map((point) => ({
      ...point,
      value: 0,
    }));
    expect(parseProjectRuntimeMetrics("tavily-hikari", hikari)?.kind).toBe("tavily-hikari");

    const octo = asOctoPayload();
    octo.deduplicatedRepositories.value = 0;
    octo.deduplicatedRepositories.trend = Array(12).fill(0);
    octo.freshness = [];
    const parsed = parseProjectRuntimeMetrics("octo-rill", octo);
    expect(parsed?.kind).toBe("octo-rill");
    expect(parsed && "freshness" in parsed ? parsed.freshness.length : -1).toBe(0);
  });

  test("rejects missing Hikari activity and incomplete OctoRill data", () => {
    expect(
      parseProjectRuntimeMetrics("tavily-hikari", {
        ...asHikariPayload(),
        requestActivity90d: [],
      })
    ).toBeNull();
    const octo = asOctoPayload();
    expect(parseProjectRuntimeMetrics("octo-rill", { ...octo, freshness: [] })).toBeNull();
    expect(parseProjectRuntimeMetrics("octo-rill", { freshness: octo.freshness })).toBeNull();
  });

  test("rejects fields outside the public allowlist", () => {
    expect(
      parseProjectRuntimeMetrics("tavily-hikari", { ...asHikariPayload(), accountId: "private" })
    ).toBeNull();
  });
});
