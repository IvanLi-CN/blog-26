import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { projectRuntimeMetricsBySlug } from "../../site/lib/project-runtime-metrics";
import {
  getProjectRuntimeBaseUrl,
  getProjectRuntimeEndpoint,
  getProjectRuntimeRefreshInterval,
  parseProjectRuntimeMetrics,
} from "../../site/lib/project-runtime-sources";
import { toPublicApiUrl } from "../../site/lib/runtime-urls";

const envNames = [
  "PUBLIC_TOKEN_NE_METRICS_BASE_URL",
  "PUBLIC_TAVILY_HIKARI_METRICS_BASE_URL",
  "PUBLIC_OCTO_RILL_METRICS_BASE_URL",
  "PUBLIC_AGENT_VM_METRICS_BASE_URL",
] as const;

const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));

afterEach(() => {
  envNames.forEach((name) => {
    const value = originalEnv[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  });
});

type WirePoint = { timestamp: string; value: number | null };
type WireTrend = { range: string; points: WirePoint[] };
type WireStat = { value: number; trend: WireTrend };
type WireTokenNePayload = {
  kind: string;
  tokensPerMinute: WireStat;
  parallelCalls: WireStat;
  todayTokens: WireStat;
  tokenActivity90d: unknown;
};

function asTokenNePayload(): WireTokenNePayload {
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

function asXpPayload(nowMs = Date.now()) {
  const metrics = structuredClone(projectRuntimeMetricsBySlug.xp);
  const windowEnd = Math.floor(nowMs / 300_000) * 300_000;
  const firstStart = windowEnd - 24 * 3_600_000;
  return {
    kind: "xp",
    observed_at: new Date(nowMs).toISOString(),
    nodes: metrics.nodes.map((node) => ({
      name: node.name,
      uptime_24h: node.uptime24h,
      components_24h: node.components24h.map((hour) =>
        hour.map((component) => ({ name: component.name, status: component.status }))
      ),
    })),
    traffic_24h: metrics.traffic24h.map((hour, index) => ({
      start_at: new Date(firstStart + index * 3_600_000).toISOString(),
      total_bytes: hour.totalBytes,
      complete: hour.complete,
    })),
  };
}

describe("project runtime sources", () => {
  const pressureHours = (offsetHours = 0) => {
    const base = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    return Array.from({ length: 24 }, (_, index) =>
      new Date(base - (23 - index) * 3_600_000 + offsetHours * 3_600_000).toISOString()
    );
  };

  function asAgentVmPayload() {
    return {
      primary: { level: "available", reason: "capacity" },
      resources: {
        cpu: {
          virtual_total_vcpu: 16,
          virtual_used_vcpu: 9.5,
          physical_total_cores: 8,
          physical_used_cores: 3.4,
        },
        memory: {
          virtual_total_bytes: 64 * 1024 ** 3,
          virtual_used_bytes: 48 * 1024 ** 3,
          physical_total_bytes: 128 * 1024 ** 3,
          physical_used_bytes: 61 * 1024 ** 3,
        },
        swap: { total_bytes: 4 * 1024 ** 3, used_bytes: 1.2 * 1024 ** 3 },
        disk: { total_bytes: 500 * 1024 ** 3, used_bytes: 200 * 1024 ** 3 },
      },
      pressure_24h: pressureHours().map((hour) => ({
        hour,
        level: "low",
      })),
      active_sessions: 3,
      observed_at: new Date(Date.now() - 5_000).toISOString(),
      observation_state: "available",
      stale_after_seconds: 90,
    };
  }

  test("keeps every source disabled when BaseURLs are empty", () => {
    envNames.forEach((name) => {
      delete process.env[name];
    });

    for (const slug of ["agent-vm", "token-ne", "tavily-hikari", "octo-rill"]) {
      expect(getProjectRuntimeBaseUrl(slug)).toBe("");
      expect(getProjectRuntimeEndpoint(slug)).toBe("");
    }
    expect(getProjectRuntimeBaseUrl("xp")).toBe("");
    expect(getProjectRuntimeEndpoint("xp")).toBe("/api/public/projects/xp/status");
  });

  test("normalizes an enabled BaseURL and appends the shared endpoint path", () => {
    process.env.PUBLIC_TOKEN_NE_METRICS_BASE_URL = " https://metrics.example.test/// ";

    expect(getProjectRuntimeBaseUrl("token-ne")).toBe("https://metrics.example.test");
    expect(getProjectRuntimeEndpoint("token-ne")).toBe(
      "https://metrics.example.test/api/public/metrics/v1/token-ne"
    );
  });

  test("normalizes the anonymous Agent VM metrics endpoint independently", () => {
    process.env.PUBLIC_AGENT_VM_METRICS_BASE_URL = " https://agent-vm.example.test/// ";

    expect(getProjectRuntimeBaseUrl("agent-vm")).toBe("https://agent-vm.example.test");
    expect(getProjectRuntimeEndpoint("agent-vm")).toBe(
      "https://agent-vm.example.test/api/v1/public/metrics"
    );
    expect(getProjectRuntimeRefreshInterval("agent-vm")).toBe(30_000);
  });

  test("serves XP status from the same-origin blog relay", () => {
    expect(getProjectRuntimeBaseUrl("xp")).toBe("");
    expect(getProjectRuntimeEndpoint("xp")).toBe("/api/public/projects/xp/status");
    expect(getProjectRuntimeRefreshInterval("xp")).toBe(60_000);
  });

  test("builds the XP relay URL through the public API base", () => {
    const previous = process.env.PUBLIC_API_BASE_URL;
    delete process.env.PUBLIC_API_BASE_URL;
    try {
      const endpoint = getProjectRuntimeEndpoint("xp");
      expect(toPublicApiUrl(endpoint)).toBe("/api/public/projects/xp/status");
    } finally {
      if (previous === undefined) delete process.env.PUBLIC_API_BASE_URL;
      else process.env.PUBLIC_API_BASE_URL = previous;
    }
  });

  test("adapts the XP public status and traffic contract", () => {
    const nowMs = Date.parse("2026-12-10T11:00:05Z");
    setSystemTime(new Date(nowMs));
    try {
      const parsed = parseProjectRuntimeMetrics("xp", asXpPayload(nowMs));

      expect(parsed).toMatchObject({
        kind: "xp",
        observedAt: new Date(nowMs).toISOString(),
      });
      expect(parsed?.kind === "xp" ? parsed.nodes.map((node) => node.name) : []).toEqual([
        "101",
        "hk2",
        "us2",
        "us4",
        "us-shlii",
      ]);
      expect(parsed?.kind === "xp" ? parsed.nodes[2].uptime24h.slice(6, 10) : []).toEqual([
        "up",
        "degraded",
        "degraded",
        "up",
      ]);
      expect(parsed?.kind === "xp" ? parsed.nodes[2].components24h[7] : []).toEqual([
        { name: "xp", status: "up" },
        { name: "xp_proxy", status: "degraded" },
        { name: "cloudflared", status: "up" },
      ]);
      expect(
        parsed?.kind === "xp" ? parsed.nodes[4].uptime24h.every((s) => s === "unknown") : false
      ).toBe(true);
      expect(
        parsed?.kind === "xp"
          ? parsed.nodes[4].components24h.every((hour) =>
              hour.every((component) => component.status === "unknown")
            )
          : false
      ).toBe(true);
      expect(parsed?.kind === "xp" ? parsed.traffic24h : []).toHaveLength(24);
      expect(parsed?.kind === "xp" ? parsed.traffic24h.at(-1)?.startAt : null).toBe(
        "2026-12-10T10:00:00.000Z"
      );
    } finally {
      setSystemTime();
    }
  });

  test("rejects XP payloads outside the public contract", () => {
    const nowMs = Date.parse("2026-12-10T11:00:05Z");
    setSystemTime(new Date(nowMs));
    try {
      const valid = asXpPayload(nowMs);
      expect(parseProjectRuntimeMetrics("xp", valid)).not.toBeNull();
      expect(parseProjectRuntimeMetrics("xp", { ...valid, node_id: "private" })).toBeNull();
      expect(
        parseProjectRuntimeMetrics("xp", {
          ...valid,
          nodes: valid.nodes.map((node) => ({ ...node, node_id: "private" })),
        })
      ).toBeNull();
      expect(
        parseProjectRuntimeMetrics("xp", {
          ...valid,
          nodes: valid.nodes.map((node) => ({ ...node, uptime_24h: node.uptime_24h.slice(1) })),
        })
      ).toBeNull();
      expect(
        parseProjectRuntimeMetrics("xp", {
          ...valid,
          nodes: valid.nodes.map((node, index) =>
            index === 0
              ? { ...node, uptime_24h: [...node.uptime_24h.slice(0, -1), "healthy"] }
              : node
          ),
        })
      ).toBeNull();
      expect(
        parseProjectRuntimeMetrics("xp", {
          ...valid,
          nodes: valid.nodes.map((node, index) =>
            index === 0 ? { name: node.name, uptime_24h: node.uptime_24h } : node
          ),
        })
      ).toBeNull();
      expect(
        parseProjectRuntimeMetrics("xp", {
          ...valid,
          nodes: valid.nodes.map((node, index) =>
            index === 0
              ? {
                  ...node,
                  components_24h: node.components_24h.map((hour, hourIndex) =>
                    hourIndex === 0 ? [{ name: "canary", status: "up" }] : hour
                  ),
                }
              : node
          ),
        })
      ).toBeNull();
      expect(
        parseProjectRuntimeMetrics("xp", {
          ...valid,
          nodes: valid.nodes.map((node, index) =>
            index === 0
              ? {
                  ...node,
                  components_24h: node.components_24h.map((hour, hourIndex) =>
                    hourIndex === 0 ? [{ name: "xp", status: "healthy" }] : hour
                  ),
                }
              : node
          ),
        })
      ).toBeNull();
      expect(
        parseProjectRuntimeMetrics("xp", {
          ...valid,
          nodes: valid.nodes.map((node, index) =>
            index === 0
              ? {
                  ...node,
                  components_24h: node.components_24h.map((hour, hourIndex) =>
                    hourIndex === 0
                      ? [
                          { name: "xp", status: "up" },
                          { name: "xp", status: "up" },
                        ]
                      : hour
                  ),
                }
              : node
          ),
        })
      ).toBeNull();
      expect(
        parseProjectRuntimeMetrics("xp", {
          ...valid,
          traffic_24h: valid.traffic_24h.map((hour, index) =>
            index === 23
              ? { ...hour, start_at: new Date(Date.parse(hour.start_at) + 300_000).toISOString() }
              : hour
          ),
        })
      ).toBeNull();
      expect(
        parseProjectRuntimeMetrics("xp", {
          ...valid,
          traffic_24h: valid.traffic_24h.map((hour, index) =>
            index === 0 ? { ...hour, total_bytes: null, complete: true } : hour
          ),
        })
      ).toBeNull();
      expect(
        parseProjectRuntimeMetrics("xp", {
          ...valid,
          traffic_24h: valid.traffic_24h.map((hour, index) =>
            index === 0 ? { ...hour, total_bytes: 1.5 } : hour
          ),
        })
      ).toBeNull();
      expect(parseProjectRuntimeMetrics("xp", { ...valid, nodes: [] })).toBeNull();
      setSystemTime(new Date(nowMs + 11 * 60_000));
      expect(parseProjectRuntimeMetrics("xp", valid)).toBeNull();
    } finally {
      setSystemTime();
    }
  });

  test("adapts the Agent VM public metrics contract", () => {
    const parsed = parseProjectRuntimeMetrics("agent-vm", asAgentVmPayload());

    expect(parsed).toMatchObject({
      kind: "agent-vm",
      primary: { level: "available", reason: "capacity" },
      activeSessions: 3,
      observationState: "available",
      staleAfterSeconds: 90,
    });
    expect(parsed?.kind === "agent-vm" ? parsed.resources.cpu : null).toEqual({
      virtual: { total: 16, used: 9.5 },
      physical: { total: 8, used: 3.4 },
    });
    expect(parsed?.kind === "agent-vm" ? parsed.resources.memory.virtual.used : null).toBe(
      48 * 1024 ** 3
    );
    expect(parsed?.kind === "agent-vm" ? parsed.resources.swap.used : null).toBe(1.2 * 1024 ** 3);
    expect(parsed?.kind === "agent-vm" ? parsed.pressure24h : []).toHaveLength(24);
  });

  test("downgrades expired or untrusted Agent VM observations to unknown", () => {
    const now = Date.now();
    const payloads = [
      { ...asAgentVmPayload(), observed_at: new Date(now - 91_000).toISOString() },
      { ...asAgentVmPayload(), observed_at: new Date(now + 60_000).toISOString() },
      { ...asAgentVmPayload(), observation_state: "stale" },
      { ...asAgentVmPayload(), observation_state: "missing" },
      { ...asAgentVmPayload(), observation_state: "unverified" },
      { ...asAgentVmPayload(), observed_at: null },
    ];

    for (const payload of payloads) {
      expect(parseProjectRuntimeMetrics("agent-vm", payload)).toMatchObject({
        kind: "agent-vm",
        primary: { level: "unknown", reason: "observation" },
        activeSessions: null,
        resources: {
          cpu: {
            virtual: { total: null, used: null },
            physical: { total: null, used: null },
          },
          memory: {
            virtual: { total: null, used: null },
            physical: { total: null, used: null },
          },
          swap: { total: null, used: null },
          disk: { total: null, used: null },
        },
      });
    }
  });

  test("applies a bounded grace to the Agent VM pressure tail", () => {
    const endingAt = (endMs: number) =>
      Array.from({ length: 24 }, (_, index) => ({
        hour: new Date(endMs - (23 - index) * 3_600_000).toISOString(),
        level: "low",
      }));
    setSystemTime(new Date("2026-12-12T13:02:00Z"));
    try {
      const base = Math.floor(Date.now() / 3_600_000) * 3_600_000;
      const previousHour = endingAt(base - 3_600_000);
      expect(
        parseProjectRuntimeMetrics("agent-vm", {
          ...asAgentVmPayload(),
          pressure_24h: previousHour,
        })
      ).toMatchObject({ kind: "agent-vm" });
      const currentHour = endingAt(base);
      expect(
        parseProjectRuntimeMetrics("agent-vm", {
          ...asAgentVmPayload(),
          pressure_24h: currentHour,
        })
      ).toMatchObject({ kind: "agent-vm" });
      expect(
        parseProjectRuntimeMetrics("agent-vm", {
          ...asAgentVmPayload(),
          pressure_24h: endingAt(base - 3_600_000 + 30 * 60_000),
        })
      ).toBeNull();
      expect(
        parseProjectRuntimeMetrics("agent-vm", {
          ...asAgentVmPayload(),
          pressure_24h: endingAt(base + 3_600_000),
        })
      ).toBeNull();
      // Late in the hour the next hour's bucket is only 2 min ahead, so it is accepted.
      setSystemTime(new Date("2026-12-12T13:58:00Z"));
      expect(
        parseProjectRuntimeMetrics("agent-vm", {
          ...asAgentVmPayload(),
          pressure_24h: endingAt(base + 3_600_000),
        })
      ).toMatchObject({ kind: "agent-vm" });
      setSystemTime(new Date("2026-12-12T13:10:00Z"));
      expect(
        parseProjectRuntimeMetrics("agent-vm", {
          ...asAgentVmPayload(),
          pressure_24h: previousHour,
        })
      ).toBeNull();
    } finally {
      setSystemTime();
    }
  });

  test("keeps a verified failed observation and nullable sessions", () => {
    const stillUp = parseProjectRuntimeMetrics("agent-vm", {
      ...asAgentVmPayload(),
      observation_state: "failed",
    });
    expect(stillUp).toMatchObject({
      kind: "agent-vm",
      primary: { level: "available", reason: "capacity" },
      observationState: "failed",
    });
    expect(stillUp && "activeSessions" in stillUp ? stillUp.activeSessions : undefined).toBe(3);

    const stale = parseProjectRuntimeMetrics("agent-vm", {
      ...asAgentVmPayload(),
      observation_state: "stale",
      active_sessions: null,
    });
    expect(stale).toMatchObject({
      kind: "agent-vm",
      primary: { level: "unknown", reason: "observation" },
      activeSessions: null,
    });

    expect(
      parseProjectRuntimeMetrics("agent-vm", { ...asAgentVmPayload(), active_sessions: -1 })
    ).toBeNull();
  });

  test("preserves a fresh zero Agent VM session count", () => {
    const payload = asAgentVmPayload();
    payload.active_sessions = 0;
    const parsed = parseProjectRuntimeMetrics("agent-vm", payload);
    expect(parsed?.kind).toBe("agent-vm");
    expect(parsed && "activeSessions" in parsed ? parsed.activeSessions : -1).toBe(0);
  });

  test("rejects an off-anchor Hikari today window", () => {
    const payload = asHikariPayload();
    payload.todayRequests.trend.points = payload.todayRequests.trend.points.map((point) => ({
      ...point,
      timestamp: new Date(Date.parse(point.timestamp) + 3 * 3_600_000).toISOString(),
    }));
    expect(parseProjectRuntimeMetrics("tavily-hikari", payload)).toBeNull();
  });

  test("rejects an interior misaligned trend point", () => {
    const shifted = asHikariPayload();
    shifted.todayRequests.trend.points = shifted.todayRequests.trend.points.map((point, index) =>
      index === 1
        ? { ...point, timestamp: new Date(Date.parse(point.timestamp) + 30 * 60_000).toISOString() }
        : point
    );
    expect(parseProjectRuntimeMetrics("tavily-hikari", shifted)).toBeNull();

    const businessDay = asTokenNePayload();
    businessDay.todayTokens.trend.range = "local-business-day";
    businessDay.todayTokens.trend.points = businessDay.todayTokens.trend.points.map(
      (point, index) =>
        index === 1
          ? {
              ...point,
              timestamp: new Date(Date.parse(point.timestamp) + 30 * 60_000).toISOString(),
            }
          : point
    );
    expect(parseProjectRuntimeMetrics("token-ne", businessDay)).toBeNull();
  });

  test("preserves null and zero Agent VM resource values", () => {
    const nulls = asAgentVmPayload();
    nulls.resources.cpu = {
      virtual_total_vcpu: null,
      virtual_used_vcpu: null,
      physical_total_cores: null,
      physical_used_cores: null,
    };
    nulls.resources.memory = {
      virtual_total_bytes: null,
      virtual_used_bytes: null,
      physical_total_bytes: null,
      physical_used_bytes: null,
    };
    nulls.resources.swap = { total_bytes: null, used_bytes: null };
    nulls.resources.disk = { total_bytes: null, used_bytes: null };
    const parsedNulls = parseProjectRuntimeMetrics("agent-vm", nulls);
    expect(parsedNulls?.kind === "agent-vm" ? parsedNulls.resources.cpu : null).toEqual({
      virtual: { total: null, used: null },
      physical: { total: null, used: null },
    });

    const zeros = asAgentVmPayload();
    zeros.resources.cpu = {
      virtual_total_vcpu: 16,
      virtual_used_vcpu: 0,
      physical_total_cores: 8,
      physical_used_cores: 0,
    };
    zeros.resources.memory = {
      virtual_total_bytes: 64 * 1024 ** 3,
      virtual_used_bytes: 0,
      physical_total_bytes: 128 * 1024 ** 3,
      physical_used_bytes: 0,
    };
    zeros.resources.swap = { total_bytes: 4 * 1024 ** 3, used_bytes: 0 };
    zeros.resources.disk = { total_bytes: 500 * 1024 ** 3, used_bytes: 0 };
    const parsedZeros = parseProjectRuntimeMetrics("agent-vm", zeros);
    expect(parsedZeros?.kind === "agent-vm" ? parsedZeros.resources.cpu.virtual.used : null).toBe(
      0
    );
    expect(parsedZeros?.kind === "agent-vm" ? parsedZeros.resources.cpu.physical.used : null).toBe(
      0
    );
    expect(
      parsedZeros?.kind === "agent-vm" ? parsedZeros.resources.memory.virtual.used : null
    ).toBe(0);
    expect(parsedZeros?.kind === "agent-vm" ? parsedZeros.resources.swap.used : null).toBe(0);
  });

  test("rejects Agent VM payloads outside the public metrics contract", () => {
    expect(parseProjectRuntimeMetrics("agent-vm", null)).toBeNull();
    expect(parseProjectRuntimeMetrics("agent-vm", [])).toBeNull();
    expect(
      parseProjectRuntimeMetrics("agent-vm", { ...asAgentVmPayload(), host: "vm-1" })
    ).toBeNull();
    expect(
      parseProjectRuntimeMetrics("agent-vm", {
        ...asAgentVmPayload(),
        primary: { level: "healthy", reason: "capacity" },
      })
    ).toBeNull();
    expect(
      parseProjectRuntimeMetrics("agent-vm", { ...asAgentVmPayload(), pressure_24h: [] })
    ).toBeNull();
    expect(
      parseProjectRuntimeMetrics("agent-vm", {
        ...asAgentVmPayload(),
        pressure_24h: Array.from({ length: 24 }, () => ({ hour: "2026", level: "low" })),
      })
    ).toBeNull();
    const reversed = pressureHours();
    [reversed[0], reversed[1]] = [reversed[1], reversed[0]];
    expect(
      parseProjectRuntimeMetrics("agent-vm", {
        ...asAgentVmPayload(),
        pressure_24h: reversed.map((hour) => ({ hour, level: "low" })),
      })
    ).toBeNull();
    const base = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    const gapped = Array.from({ length: 24 }, (_, index) => ({
      hour: new Date(base - (index <= 5 ? 24 - index : 23 - index) * 3_600_000).toISOString(),
      level: "low",
    }));
    expect(
      parseProjectRuntimeMetrics("agent-vm", {
        ...asAgentVmPayload(),
        pressure_24h: gapped,
      })
    ).toBeNull();
    const outdated = pressureHours(-2).map((hour) => ({ hour, level: "low" }));
    expect(
      parseProjectRuntimeMetrics("agent-vm", {
        ...asAgentVmPayload(),
        pressure_24h: outdated,
      })
    ).toBeNull();
    expect(
      parseProjectRuntimeMetrics("agent-vm", { ...asAgentVmPayload(), active_sessions: -1 })
    ).toBeNull();
    expect(
      parseProjectRuntimeMetrics("agent-vm", { ...asAgentVmPayload(), stale_after_seconds: 0 })
    ).toBeNull();
    expect(
      parseProjectRuntimeMetrics("agent-vm", { ...asAgentVmPayload(), observed_at: "2026" })
    ).toBeNull();
    expect(
      parseProjectRuntimeMetrics("agent-vm", {
        ...asAgentVmPayload(),
        resources: { cpu: { total_vcpu: 16, used_vcpu: 9.5 } },
      })
    ).toBeNull();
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

  test("accepts missing recent token-ne samples but requires the stat to match the last observed value", () => {
    const payload = asTokenNePayload();
    payload.tokenActivity90d.points[0] = {
      date: payload.tokenActivity90d.points[0].date,
      value: null,
    };
    payload.tokensPerMinute.trend.points[0] = {
      ...payload.tokensPerMinute.trend.points[0],
      value: null,
    };
    expect(parseProjectRuntimeMetrics("token-ne", payload)).not.toBeNull();

    payload.tokensPerMinute.value += 1;
    expect(parseProjectRuntimeMetrics("token-ne", payload)).toBeNull();
  });

  test("normalizes token-ne live trend ranges", () => {
    const payload = asTokenNePayload();
    payload.tokensPerMinute.trend.range = "60m";
    payload.parallelCalls.trend.range = "60m";
    payload.todayTokens.trend.range = "local-business-day";
    const parsed = parseProjectRuntimeMetrics("token-ne", payload);
    expect(parsed?.kind).toBe("token-ne");
    expect(parsed?.kind === "token-ne" ? parsed.tokensPerMinute.trend.range : null).toBe(
      "recent-hours"
    );
    expect(parsed?.kind === "token-ne" ? parsed.todayTokens.trend.range : null).toBe("today");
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
