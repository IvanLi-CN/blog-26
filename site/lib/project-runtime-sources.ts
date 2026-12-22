import type {
  AgentVmPairedResource,
  AgentVmPressureLevel,
  AgentVmPressurePoint,
  AgentVmResourceUsage,
  AgentVmRuntimeMetrics,
  ProjectRuntimeMetrics,
  RuntimeActivityPoint,
  RuntimeStat,
  RuntimeTrend,
  RuntimeTrendPoint,
  XpComponentName,
  XpComponentStatus,
  XpNodeStatus,
  XpRuntimeMetrics,
} from "./project-runtime-metrics";
import { XP_COMPONENT_NAMES } from "./project-runtime-metrics";

export type ProjectRuntimeSlug = "agent-vm" | "token-ne" | "tavily-hikari" | "octo-rill" | "xp";

const TRAILING_SLASHES = /\/+$/;

export const projectRuntimeEndpointPaths: Record<ProjectRuntimeSlug, string> = {
  "agent-vm": "/api/v1/public/metrics",
  "token-ne": "/api/public/metrics/v1/token-ne",
  "tavily-hikari": "/api/public/metrics/v1/tavily-hikari",
  "octo-rill": "/api/public/metrics/v1/octo-rill",
  xp: "/api/public/projects/xp/status",
};

const projectRuntimeBaseUrlEnv: Partial<Record<ProjectRuntimeSlug, string>> = {
  "agent-vm": "PUBLIC_AGENT_VM_METRICS_BASE_URL",
  "token-ne": "PUBLIC_TOKEN_NE_METRICS_BASE_URL",
  "tavily-hikari": "PUBLIC_TAVILY_HIKARI_METRICS_BASE_URL",
  "octo-rill": "PUBLIC_OCTO_RILL_METRICS_BASE_URL",
};

const projectRuntimeRefreshIntervals: Record<ProjectRuntimeSlug, number> = {
  "agent-vm": 30_000,
  "token-ne": 30_000,
  "tavily-hikari": 30_000,
  "octo-rill": 300_000,
  xp: 60_000,
};

function readPublicEnv(name: string) {
  const importMetaEnv =
    typeof import.meta !== "undefined" &&
    (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
      ? (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
      : undefined;
  const fromImportMeta = importMetaEnv?.[name];
  if (typeof fromImportMeta === "string") return fromImportMeta;

  const fromProcess =
    typeof process !== "undefined" && process.env
      ? process.env[name as keyof typeof process.env]
      : undefined;
  return typeof fromProcess === "string" ? fromProcess : "";
}

export function getProjectRuntimeBaseUrl(slug: string): string {
  if (slug === "xp") return "";
  if (!(slug in projectRuntimeBaseUrlEnv)) return "";
  const envName = projectRuntimeBaseUrlEnv[slug as ProjectRuntimeSlug];
  return readPublicEnv(envName).trim().replace(TRAILING_SLASHES, "");
}

export function getProjectRuntimeEndpoint(slug: string): string {
  if (!(slug in projectRuntimeEndpointPaths)) return "";
  const projectSlug = slug as ProjectRuntimeSlug;
  if (projectSlug === "xp") return projectRuntimeEndpointPaths.xp;
  const baseUrl = getProjectRuntimeBaseUrl(projectSlug);
  return baseUrl ? `${baseUrl}${projectRuntimeEndpointPaths[projectSlug]}` : "";
}

export function getProjectRuntimeRefreshInterval(slug: string): number {
  return projectRuntimeRefreshIntervals[slug as ProjectRuntimeSlug] ?? 60_000;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: JsonRecord, keys: readonly string[]) {
  return Object.keys(value).sort().join("\u0000") === [...keys].sort().join("\u0000");
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  );
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

const RFC3339_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** The Agent VM contract types `observed_at` as OpenAPI `date-time`; a bare year is not valid. */
function isDateTime(value: unknown): value is string {
  return (
    typeof value === "string" && RFC3339_DATE_TIME.test(value) && Number.isFinite(Date.parse(value))
  );
}

function parseTrendPoint(value: unknown): RuntimeTrendPoint | null {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["timestamp", "value"]) ||
    !isTimestamp(value.timestamp)
  ) {
    return null;
  }
  if (value.value !== null && !isNonNegativeNumber(value.value)) return null;
  return { timestamp: value.timestamp, value: value.value };
}

function parseTrend(value: unknown): RuntimeTrend | null {
  if (Array.isArray(value)) {
    if (value.length < 1 || value.length > 12 || !value.every(isNonNegativeNumber)) return null;
    const end = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    return {
      range: "recent-hours",
      points: value.map((point, index) => ({
        timestamp: new Date(end - (value.length - index - 1) * 3_600_000).toISOString(),
        value: point,
      })),
    };
  }

  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["range", "points"]) ||
    !Array.isArray(value.points)
  ) {
    return null;
  }
  const sourceRange = value.range;
  const range =
    sourceRange === "60m"
      ? "recent-hours"
      : sourceRange === "local-business-day"
        ? "today"
        : sourceRange;
  if (range !== "recent-hours" && range !== "today") return null;
  const expectedLength = range === "today" ? 25 : 12;
  if (value.points.length !== expectedLength) return null;
  const points = value.points.map(parseTrendPoint);
  if (points.some((point): point is null => point === null)) return null;
  const parsedPoints = points as RuntimeTrendPoint[];
  const timestamps = parsedPoints.map((point) => Date.parse(point.timestamp));
  if (
    !timestamps.every((timestamp, index) => {
      const previousTimestamp = timestamps[index - 1];
      return index === 0 || (previousTimestamp !== undefined && timestamp >= previousTimestamp);
    })
  ) {
    return null;
  }
  if (range === "today") {
    if (sourceRange === "today") {
      const first = parsedPoints[0]?.timestamp;
      const last = parsedPoints.at(-1)?.timestamp;
      if (!first?.includes("T00:00:00") || !last?.includes("T00:00:00")) return null;
    }
    if (
      !timestamps.every((timestamp, index) => {
        const previousTimestamp = timestamps[index - 1];
        return (
          index === 0 ||
          (previousTimestamp !== undefined && timestamp - previousTimestamp === 3_600_000)
        );
      })
    ) {
      return null;
    }
    const nullIndexes = parsedPoints
      .map((point, index) => (point.value === null ? index : -1))
      .filter((index) => index >= 0);
    const firstNullIndex = nullIndexes[0];
    if (
      firstNullIndex !== undefined &&
      nullIndexes.some((index, position) => index !== firstNullIndex + position)
    ) {
      return null;
    }
  }
  return { range, points: parsedPoints };
}

function parseStat(value: unknown): RuntimeStat | null {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["value", "trend"]) ||
    !isNonNegativeNumber(value.value)
  ) {
    return null;
  }
  const trend = parseTrend(value.trend);
  if (!trend) return null;
  const latestValue = [...trend.points].reverse().find((point) => point.value !== null)?.value;
  return latestValue === value.value ? { value: value.value, trend } : null;
}

function parseActivityPoints(value: unknown, allowNull: boolean): RuntimeActivityPoint[] | null {
  if (!Array.isArray(value) || value.length !== 90) return null;
  const points = value.map((point): RuntimeActivityPoint | null => {
    if (!isRecord(point) || !hasExactKeys(point, ["date", "value"]) || !isDate(point.date))
      return null;
    if (point.value === null && allowNull) return { date: point.date, value: null };
    if (!isNonNegativeNumber(point.value)) return null;
    return { date: point.date, value: point.value };
  });
  if (points.some((point): point is null => point === null)) return null;
  const parsedPoints = points as RuntimeActivityPoint[];
  const dates = parsedPoints.map((point) => point.date);
  if (new Set(dates).size !== dates.length) return null;
  if (
    !dates.every((date, index) => {
      const previousDate = dates[index - 1];
      return index === 0 || (previousDate !== undefined && date >= previousDate);
    })
  ) {
    return null;
  }
  return parsedPoints;
}

function parseTokenNeActivity(value: unknown) {
  if (!isRecord(value) || !hasExactKeys(value, ["status", "points"])) return null;
  if (
    value.status !== "available" &&
    value.status !== "partial" &&
    value.status !== "unavailable"
  ) {
    return null;
  }
  return parseActivityPoints(value.points, true);
}

function parseTokenNe(payload: JsonRecord): ProjectRuntimeMetrics | null {
  if (
    !hasExactKeys(payload, [
      "kind",
      "tokensPerMinute",
      "parallelCalls",
      "todayTokens",
      "tokenActivity90d",
    ]) ||
    payload.kind !== "token-ne"
  ) {
    return null;
  }
  const tokensPerMinute = parseStat(payload.tokensPerMinute);
  const parallelCalls = parseStat(payload.parallelCalls);
  const todayTokens = parseStat(payload.todayTokens);
  const tokenActivity90d = parseTokenNeActivity(payload.tokenActivity90d);
  if (!tokensPerMinute || !parallelCalls || !todayTokens || !tokenActivity90d) return null;
  return {
    kind: "token-ne",
    tokensPerMinute,
    parallelCalls,
    todayTokens,
    tokenActivity90d,
  };
}

function parseHikari(payload: JsonRecord): ProjectRuntimeMetrics | null {
  if (
    !hasExactKeys(payload, [
      "todayRequests",
      "todayCredits",
      "monthCredits",
      "totalCredits",
      "requestActivity90d",
    ])
  ) {
    return null;
  }
  const todayRequests = parseStat(payload.todayRequests);
  const todayCredits = parseStat(payload.todayCredits);
  const monthCredits = parseStat(payload.monthCredits);
  const totalCredits = parseStat(payload.totalCredits);
  const requestActivity90d = parseActivityPoints(payload.requestActivity90d, false);
  if (!todayRequests || !todayCredits || !monthCredits || !totalCredits || !requestActivity90d)
    return null;
  return {
    kind: "tavily-hikari",
    todayRequests,
    todayCredits,
    monthCredits,
    totalCredits,
    requestActivity90d,
  };
}

function parseOcto(payload: JsonRecord): ProjectRuntimeMetrics | null {
  if (!hasExactKeys(payload, ["deduplicatedRepositories", "pressure", "freshness"])) return null;
  const deduplicatedRepositories = parseStat(payload.deduplicatedRepositories);
  const pressure = parseStat(payload.pressure);
  if (!deduplicatedRepositories || !pressure || !Array.isArray(payload.freshness)) return null;
  if (
    payload.freshness.length !== deduplicatedRepositories.value ||
    !payload.freshness.every(
      (statusCode): statusCode is number =>
        Number.isInteger(statusCode) && statusCode >= 0 && statusCode <= 4
    )
  ) {
    return null;
  }
  return {
    kind: "octo-rill",
    deduplicatedRepositories,
    pressure,
    freshness: Uint8Array.from(payload.freshness),
  };
}

const xpNodeStatuses = ["up", "degraded", "down", "unknown"] as const;
const XP_HOUR_MS = 3_600_000;
const XP_BUCKET_MS = 5 * 60_000;
const XP_OBSERVATION_STALE_MS = 10 * 60_000;
const XP_OBSERVATION_FUTURE_GRACE_MS = 5 * 60_000;

function parseXp(payload: JsonRecord): XpRuntimeMetrics | null {
  if (
    !hasExactKeys(payload, ["kind", "observed_at", "nodes", "traffic_24h"]) ||
    payload.kind !== "xp" ||
    !isDateTime(payload.observed_at)
  ) {
    return null;
  }
  if (!Array.isArray(payload.nodes) || payload.nodes.length < 1 || payload.nodes.length > 64) {
    return null;
  }
  const nodes: XpRuntimeMetrics["nodes"] = [];
  for (const node of payload.nodes) {
    if (!isRecord(node) || !hasExactKeys(node, ["name", "uptime_24h", "components_24h"]))
      return null;
    if (
      typeof node.name !== "string" ||
      node.name.trim().length === 0 ||
      node.name.length > 64 ||
      !Array.isArray(node.uptime_24h) ||
      node.uptime_24h.length !== 24 ||
      !node.uptime_24h.every((status) => xpNodeStatuses.includes(status as XpNodeStatus)) ||
      !Array.isArray(node.components_24h) ||
      node.components_24h.length !== 24
    ) {
      return null;
    }
    const components24h: XpComponentStatus[][] = [];
    for (const hour of node.components_24h) {
      if (!Array.isArray(hour) || hour.length > XP_COMPONENT_NAMES.length) return null;
      const seen = new Set<string>();
      const components: XpComponentStatus[] = [];
      for (const component of hour) {
        if (!isRecord(component) || !hasExactKeys(component, ["name", "status"])) return null;
        if (
          typeof component.name !== "string" ||
          !XP_COMPONENT_NAMES.includes(component.name as XpComponentName) ||
          seen.has(component.name) ||
          typeof component.status !== "string" ||
          !xpNodeStatuses.includes(component.status as XpNodeStatus)
        ) {
          return null;
        }
        seen.add(component.name);
        components.push({
          name: component.name as XpComponentName,
          status: component.status as XpNodeStatus,
        });
      }
      components24h.push(components);
    }
    nodes.push({
      name: node.name,
      uptime24h: node.uptime_24h as XpNodeStatus[],
      components24h,
    });
  }

  if (!Array.isArray(payload.traffic_24h) || payload.traffic_24h.length !== 24) return null;
  const traffic24h: XpRuntimeMetrics["traffic24h"] = [];
  for (const hour of payload.traffic_24h) {
    if (
      !isRecord(hour) ||
      !hasExactKeys(hour, ["start_at", "total_bytes", "complete"]) ||
      !isDateTime(hour.start_at) ||
      typeof hour.complete !== "boolean"
    ) {
      return null;
    }
    const startMs = Date.parse(hour.start_at);
    if (startMs % XP_BUCKET_MS !== 0) return null;
    const previous = traffic24h.at(-1);
    if (previous && startMs - Date.parse(previous.startAt) !== XP_HOUR_MS) return null;
    const totalBytes = hour.total_bytes;
    if (
      totalBytes !== null &&
      (typeof totalBytes !== "number" || !Number.isSafeInteger(totalBytes) || totalBytes < 0)
    ) {
      return null;
    }
    if (hour.complete && totalBytes === null) return null;
    traffic24h.push({
      startAt: hour.start_at,
      totalBytes: totalBytes as number | null,
      complete: hour.complete,
    });
  }

  const observedAtMs = Date.parse(payload.observed_at);
  const now = Date.now();
  if (
    observedAtMs > now + XP_OBSERVATION_FUTURE_GRACE_MS ||
    now - observedAtMs > XP_OBSERVATION_STALE_MS
  ) {
    return null;
  }
  const latestSampleMs = Math.floor(observedAtMs / XP_BUCKET_MS) * XP_BUCKET_MS;
  const lastStartMs = Date.parse(traffic24h[23].startAt);
  if (lastStartMs !== latestSampleMs - XP_HOUR_MS) return null;

  return {
    kind: "xp",
    observedAt: payload.observed_at,
    nodes,
    traffic24h,
  };
}

export function parseProjectRuntimeMetrics(
  slug: ProjectRuntimeSlug,
  payload: unknown
): ProjectRuntimeMetrics | null {
  if (!isRecord(payload)) return null;
  if (slug === "agent-vm") return parseAgentVmMetrics(payload);
  if (slug === "token-ne") return parseTokenNe(payload);
  if (slug === "tavily-hikari") return parseHikari(payload);
  if (slug === "xp") return parseXp(payload);
  return parseOcto(payload);
}

const agentVmPrimaryLevels = ["available", "degraded", "blocked", "unknown"] as const;
const agentVmPrimaryReasons = [
  "capacity",
  "cpu_pressure",
  "memory_pressure",
  "draining",
  "observation",
] as const;
const agentVmPressureLevels = ["low", "elevated", "high", "unknown"] as const;

function parseAgentVmUsage(
  value: unknown,
  totalKey: string,
  usedKey: string
): AgentVmResourceUsage | null {
  if (!isRecord(value) || !hasExactKeys(value, [totalKey, usedKey])) return null;
  return readAgentVmUsage(value, totalKey, usedKey);
}

function readAgentVmUsage(
  value: JsonRecord,
  totalKey: string,
  usedKey: string
): AgentVmResourceUsage | null {
  const valid = (input: unknown) => input === null || isNonNegativeNumber(input);
  if (!valid(value[totalKey]) || !valid(value[usedKey])) return null;
  return {
    total: value[totalKey] as number | null,
    used: value[usedKey] as number | null,
  };
}

function parseAgentVmPaired(
  value: unknown,
  keys: readonly [string, string, string, string]
): AgentVmPairedResource | null {
  const [virtualTotalKey, virtualUsedKey, physicalTotalKey, physicalUsedKey] = keys;
  if (!isRecord(value) || !hasExactKeys(value, keys)) return null;
  const virtual = readAgentVmUsage(value, virtualTotalKey, virtualUsedKey);
  const physical = readAgentVmUsage(value, physicalTotalKey, physicalUsedKey);
  if (!virtual || !physical) return null;
  return { virtual, physical };
}

function parseAgentVmMetrics(payload: JsonRecord): AgentVmRuntimeMetrics | null {
  if (
    !hasExactKeys(payload, [
      "primary",
      "resources",
      "pressure_24h",
      "active_sessions",
      "observed_at",
      "observation_state",
      "stale_after_seconds",
    ])
  ) {
    return null;
  }
  const primary = payload.primary;
  if (
    !isRecord(primary) ||
    !hasExactKeys(primary, ["level", "reason"]) ||
    !agentVmPrimaryLevels.includes(primary.level as AgentVmRuntimeMetrics["primary"]["level"]) ||
    !agentVmPrimaryReasons.includes(primary.reason as AgentVmRuntimeMetrics["primary"]["reason"])
  ) {
    return null;
  }
  const resources = payload.resources;
  if (!isRecord(resources) || !hasExactKeys(resources, ["cpu", "memory", "swap", "disk"])) {
    return null;
  }
  const cpu = parseAgentVmPaired(resources.cpu, [
    "virtual_total_vcpu",
    "virtual_used_vcpu",
    "physical_total_cores",
    "physical_used_cores",
  ]);
  const memory = parseAgentVmPaired(resources.memory, [
    "virtual_total_bytes",
    "virtual_used_bytes",
    "physical_total_bytes",
    "physical_used_bytes",
  ]);
  const swap = parseAgentVmUsage(resources.swap, "total_bytes", "used_bytes");
  const disk = parseAgentVmUsage(resources.disk, "total_bytes", "used_bytes");
  if (!cpu || !memory || !swap || !disk) return null;
  if (!Array.isArray(payload.pressure_24h) || payload.pressure_24h.length !== 24) return null;
  const pressure24h: AgentVmPressurePoint[] = [];
  for (const point of payload.pressure_24h) {
    if (
      !isRecord(point) ||
      !hasExactKeys(point, ["hour", "level"]) ||
      !isDateTime(point.hour) ||
      !agentVmPressureLevels.includes(point.level as AgentVmPressureLevel)
    ) {
      return null;
    }
    const hourMs = Date.parse(point.hour);
    if (hourMs % 3_600_000 !== 0) return null;
    const previous = pressure24h.at(-1);
    if (previous && hourMs - Date.parse(previous.hour) !== 3_600_000) return null;
    pressure24h.push({ hour: point.hour, level: point.level as AgentVmPressureLevel });
  }
  if (
    (payload.active_sessions !== null &&
      (typeof payload.active_sessions !== "number" ||
        !Number.isSafeInteger(payload.active_sessions) ||
        payload.active_sessions < 0)) ||
    (payload.observed_at !== null && !isDateTime(payload.observed_at)) ||
    !agentVmObservationStates.includes(
      payload.observation_state as AgentVmRuntimeMetrics["observationState"]
    ) ||
    typeof payload.stale_after_seconds !== "number" ||
    !Number.isSafeInteger(payload.stale_after_seconds) ||
    payload.stale_after_seconds < 1
  ) {
    return null;
  }

  const now = Date.now();
  const observedAtMs = payload.observed_at === null ? null : Date.parse(payload.observed_at);
  const lastHourMs = Date.parse(pressure24h[23].hour);
  const bucketGraceMs = 5 * 60_000;
  // Accept the previous hour up to 5 min into the current one and the next hour from 5 min before it.
  if (lastHourMs < now - 65 * 60_000 || lastHourMs > now + bucketGraceMs) return null;
  const isStale =
    payload.observation_state === "stale" ||
    payload.observation_state === "missing" ||
    payload.observation_state === "unverified" ||
    observedAtMs === null ||
    observedAtMs > now ||
    now - observedAtMs > payload.stale_after_seconds * 1000;
  return {
    kind: "agent-vm",
    primary: isStale
      ? { level: "unknown", reason: "observation" }
      : {
          level: primary.level as AgentVmRuntimeMetrics["primary"]["level"],
          reason: primary.reason as AgentVmRuntimeMetrics["primary"]["reason"],
        },
    resources: isStale
      ? {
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
        }
      : { cpu, memory, swap, disk },
    pressure24h,
    activeSessions: isStale ? null : (payload.active_sessions as number | null),
    observedAt: payload.observed_at as string | null,
    observationState: payload.observation_state as AgentVmRuntimeMetrics["observationState"],
    staleAfterSeconds: payload.stale_after_seconds,
  };
}

const agentVmObservationStates = ["available", "stale", "missing", "failed", "unverified"] as const;
