import type {
  XpComponentName,
  XpComponentStatus,
  XpNodeStatus,
} from "../../../site/lib/project-runtime-metrics";

const COMPONENT_ORDER: XpComponentName[] = ["xp", "xray", "xp_proxy", "cloudflared", "ddns"];
const HOURS = 24;
const FIVE_MINUTES_MS = 5 * 60_000;
const HOUR_MS = 60 * 60_000;
const STALE_AFTER_MS = 10 * 60_000;
const FUTURE_GRACE_MS = 5 * 60_000;
const QUERY_TIMEOUT_MS = 8_000;

const XP_JOB_SELECTOR = 'job="xp"';
const UPTIME_QUERY = `last_over_time(xp_public_node_uptime_hour{${XP_JOB_SELECTOR}}[2m])`;
const COMPONENT_QUERY = `last_over_time(xp_public_node_component_hour{${XP_JOB_SELECTOR}}[2m])`;
const TRAFFIC_BYTES_QUERY = `last_over_time(xp_public_traffic_hour_bytes{${XP_JOB_SELECTOR}}[2m])`;
const TRAFFIC_COMPLETE_QUERY = `last_over_time(xp_public_traffic_hour_complete{${XP_JOB_SELECTOR}}[2m])`;
const WINDOW_QUERY = `max(last_over_time(xp_public_window_end_seconds{${XP_JOB_SELECTOR}}[2m]))`;
const NODE_ORDER_QUERY = `last_over_time(xp_public_node_order{${XP_JOB_SELECTOR}}[2m])`;
const UP_QUERY = `up{${XP_JOB_SELECTOR},node_name!=""}`;

const STATUS_BY_CODE: Record<string, XpNodeStatus> = {
  "0": "unknown",
  "1": "up",
  "2": "degraded",
  "3": "down",
};

interface PrometheusSample {
  metric: Record<string, string>;
  value: [number, string];
}

interface PrometheusVectorResponse {
  status?: unknown;
  data?: {
    resultType?: unknown;
    result?: unknown;
  };
}

export interface XpStatusPayload {
  kind: "xp";
  observed_at: string;
  nodes: Array<{
    name: string;
    uptime_24h: XpNodeStatus[];
    components_24h: XpComponentStatus[][];
  }>;
  traffic_24h: Array<{
    start_at: string;
    total_bytes: number | null;
    complete: boolean;
  }>;
}

export interface LoadXpStatusOptions {
  fetchImpl?: typeof fetch;
  now?: Date;
  prometheusUrl?: string;
  token?: string;
}

function readState(value: string): XpNodeStatus | null {
  return STATUS_BY_CODE[value] ?? null;
}

function readHourOffset(value: string | undefined): number | null {
  if (!value || !/^\d+$/u.test(value)) return null;
  const offset = Number(value);
  return offset >= 0 && offset < HOURS ? offset : null;
}

function readNodeName(sample: PrometheusSample): string | null {
  const name = sample.metric.node_name?.trim() ?? "";
  return name && name.length <= 64 ? name : null;
}

function readSampleValue(sample: PrometheusSample): string | null {
  const value = sample.value?.[1];
  return typeof value === "string" ? value : null;
}

async function queryPrometheus(
  fetchImpl: typeof fetch,
  prometheusUrl: string,
  token: string,
  query: string
): Promise<PrometheusSample[]> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetchImpl(`${prometheusUrl.replace(/\/+$/u, "")}/api/v1/query`, {
    method: "POST",
    headers,
    body: new URLSearchParams({ query }).toString(),
    signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Prometheus query failed: ${response.status}`);
  const payload = (await response.json()) as PrometheusVectorResponse;
  if (payload.status !== "success" || payload.data?.resultType !== "vector") {
    throw new Error("Prometheus query returned an invalid response");
  }
  if (!Array.isArray(payload.data.result)) throw new Error("Prometheus result is not a vector");
  return payload.data.result.filter((sample): sample is PrometheusSample => {
    if (!sample || typeof sample !== "object") return false;
    const candidate = sample as PrometheusSample;
    return (
      typeof candidate.metric === "object" &&
      candidate.metric !== null &&
      Array.isArray(candidate.value) &&
      typeof candidate.value[1] === "string"
    );
  });
}

function emptyStates(): XpNodeStatus[] {
  return Array.from({ length: HOURS }, () => "unknown");
}

function emptyComponents(): XpComponentStatus[][] {
  return Array.from({ length: HOURS }, () => []);
}

export async function loadXpStatus(
  options: LoadXpStatusOptions = {}
): Promise<XpStatusPayload | null> {
  const prometheusUrl = (
    options.prometheusUrl ??
    process.env.XP_STATUS_PROMETHEUS_URL ??
    ""
  ).trim();
  if (!prometheusUrl) return null;
  const now = options.now ?? new Date();
  const fetchImpl = options.fetchImpl ?? fetch;
  const token = (options.token ?? process.env.XP_STATUS_PROMETHEUS_TOKEN ?? "").trim();

  const [up, uptime, components, trafficBytes, trafficComplete, window, nodeOrder] =
    await Promise.all([
      queryPrometheus(fetchImpl, prometheusUrl, token, UP_QUERY),
      queryPrometheus(fetchImpl, prometheusUrl, token, UPTIME_QUERY),
      queryPrometheus(fetchImpl, prometheusUrl, token, COMPONENT_QUERY),
      queryPrometheus(fetchImpl, prometheusUrl, token, TRAFFIC_BYTES_QUERY),
      queryPrometheus(fetchImpl, prometheusUrl, token, TRAFFIC_COMPLETE_QUERY),
      queryPrometheus(fetchImpl, prometheusUrl, token, WINDOW_QUERY),
      queryPrometheus(fetchImpl, prometheusUrl, token, NODE_ORDER_QUERY),
    ]);

  const windowEnd = window
    .map((sample) => Number(readSampleValue(sample)))
    .filter((value) => Number.isFinite(value) && value > 0)
    .reduce((latest, value) => Math.max(latest, value), 0);
  if (!windowEnd) return null;
  const windowEndMs = Math.floor((windowEnd * 1000) / FIVE_MINUTES_MS) * FIVE_MINUTES_MS;
  const age = now.getTime() - windowEndMs;
  if (age > STALE_AFTER_MS || age < -FUTURE_GRACE_MS) return null;

  const nodes = new Map<
    string,
    { name: string; uptime: XpNodeStatus[]; components: XpComponentStatus[][] }
  >();
  const nodeRanks = new Map<string, number>();
  const trafficByNode = new Map<string, Array<number | null>>();
  const completeByNode = new Map<string, boolean[]>();
  const readNodeKey = (sample: PrometheusSample, name: string) =>
    sample.metric.node?.trim() || name;
  const ensureNode = (key: string, name: string) => {
    let node = nodes.get(key);
    if (!node) {
      node = { name, uptime: emptyStates(), components: emptyComponents() };
      nodes.set(key, node);
    }
    return node;
  };

  for (const sample of up) {
    const name = readNodeName(sample);
    if (!name) continue;
    const key = readNodeKey(sample, name);
    ensureNode(key, name);
  }

  for (const sample of nodeOrder) {
    const name = readNodeName(sample);
    const value = Number(readSampleValue(sample));
    if (!name || !Number.isSafeInteger(value) || value < 1) continue;
    const key = readNodeKey(sample, name);
    ensureNode(key, name);
    nodeRanks.set(key, value);
  }

  for (const sample of uptime) {
    const name = readNodeName(sample);
    const offset = readHourOffset(sample.metric.hour_offset);
    const value = readSampleValue(sample);
    const state = value === null ? null : readState(value);
    if (!name || offset === null || !state) continue;
    ensureNode(readNodeKey(sample, name), name).uptime[offset] = state;
  }

  for (const sample of components) {
    const name = readNodeName(sample);
    const component = sample.metric.component as XpComponentName | undefined;
    const offset = readHourOffset(sample.metric.hour_offset);
    const value = readSampleValue(sample);
    const state = value === null ? null : readState(value);
    if (!name || offset === null || !component || !COMPONENT_ORDER.includes(component) || !state) {
      continue;
    }
    const key = readNodeKey(sample, name);
    const hour = ensureNode(key, name).components[offset];
    if (!hour.some((entry) => entry.name === component)) {
      hour.push({ name: component, status: state });
    }
  }

  for (const sample of trafficBytes) {
    const name = readNodeName(sample);
    const offset = readHourOffset(sample.metric.hour_offset);
    const value = readSampleValue(sample);
    if (!name || offset === null || value === null) continue;
    const total = Number(value);
    if (!Number.isSafeInteger(total) || total < 0) continue;
    const key = readNodeKey(sample, name);
    ensureNode(key, name);
    const hours = trafficByNode.get(key) ?? Array.from({ length: HOURS }, () => null);
    hours[offset] = total;
    trafficByNode.set(key, hours);
  }

  for (const sample of trafficComplete) {
    const name = readNodeName(sample);
    const offset = readHourOffset(sample.metric.hour_offset);
    const value = readSampleValue(sample);
    if (!name || offset === null || (value !== "0" && value !== "1")) continue;
    const key = readNodeKey(sample, name);
    ensureNode(key, name);
    const hours = completeByNode.get(key) ?? Array.from({ length: HOURS }, () => false);
    hours[offset] = value === "1";
    completeByNode.set(key, hours);
  }

  const nodeKeys = [...nodes.keys()].sort((left, right) => {
    const rank =
      (nodeRanks.get(left) ?? Number.MAX_SAFE_INTEGER) -
      (nodeRanks.get(right) ?? Number.MAX_SAFE_INTEGER);
    if (rank) return rank;
    return (nodes.get(left)?.name ?? left).localeCompare(nodes.get(right)?.name ?? right);
  });
  if (nodeKeys.length === 0 || nodeKeys.length > 64) return null;

  const hourStarts = Array.from(
    { length: HOURS },
    (_, index) => windowEndMs - (HOURS - index) * HOUR_MS
  );
  const traffic24h = hourStarts.map((startAt, offset) => {
    let total = 0;
    let known = false;
    let complete = true;
    for (const key of nodeKeys) {
      const value = trafficByNode.get(key)?.[offset] ?? null;
      if (value === null) {
        complete = false;
      } else {
        known = true;
        total += value;
      }
      if (completeByNode.get(key)?.[offset] !== true) complete = false;
    }
    return {
      start_at: new Date(startAt).toISOString(),
      total_bytes: known ? total : null,
      complete: known && complete,
    };
  });

  return {
    kind: "xp",
    observed_at: new Date(windowEndMs).toISOString(),
    nodes: nodeKeys.map((key) => {
      const node = nodes.get(key);
      return {
        name: node?.name ?? key,
        uptime_24h: node?.uptime ?? emptyStates(),
        components_24h: (node?.components ?? emptyComponents()).map((hour) =>
          COMPONENT_ORDER.flatMap((component) => hour.filter((entry) => entry.name === component))
        ),
      };
    }),
    traffic_24h: traffic24h,
  };
}
