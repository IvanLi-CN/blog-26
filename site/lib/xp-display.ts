import {
  XP_COMPONENT_NAMES,
  type XpComponentName,
  type XpComponentStatus,
  type XpNodeStatus,
  type XpNodeUptime,
  type XpTrafficHour,
} from "./project-runtime-metrics";

export const XP_STATUS_LABELS: Record<XpNodeStatus, string> = {
  up: "正常",
  degraded: "部分可用",
  down: "离线",
  unknown: "无数据",
};

export const XP_COMPONENT_STATUS_LABELS: Record<XpNodeStatus, string> = {
  up: "正常",
  degraded: "降级",
  down: "故障",
  unknown: "未知",
};

const GIB = 1024 ** 3;
const AXIS_STEPS = [1, 2, 2.5, 5, 10] as const;
const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

export const XP_SSR_TIME_OPTIONS: XpHourTimeFormatOptions = {
  locale: "en-US",
  timeZone: "UTC",
};

function getDateTimeFormatter(locale: string | undefined, timeZone?: string) {
  const key = `${locale ?? ""}\u0000${timeZone ?? ""}`;
  const cached = dateTimeFormatters.get(key);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat(locale, {
    dateStyle: "short",
    timeStyle: "short",
    ...(timeZone ? { timeZone } : {}),
  });
  dateTimeFormatters.set(key, formatter);
  return formatter;
}

export interface XpHourTimeRange {
  local: string;
  utc: string;
  localZone: string;
}

export interface XpHourTimeFormatOptions {
  locale?: string;
  timeZone?: string;
}

function niceAxisMaximum(maximum: number): number {
  if (!Number.isFinite(maximum) || maximum <= 0) return 1;
  const exponent = Math.floor(Math.log10(maximum));
  const base = 10 ** exponent;
  const normalized = maximum / base;
  const step = AXIS_STEPS.find((value) => normalized <= value) ?? 10;
  return step * base;
}

export function formatXpAxisValue(value: number): string {
  return NUMBER_FORMAT.format(value);
}

export function formatXpGiB(bytes: number): string {
  return `${NUMBER_FORMAT.format(bytes / GIB)} GiB`;
}

export function xpNodeCurrentStatus(slots: readonly XpNodeStatus[]): XpNodeStatus {
  return slots.at(-1) ?? "unknown";
}

export function xpTrafficScale(traffic: readonly XpTrafficHour[]) {
  const values = traffic.map((hour) => (hour.totalBytes === null ? null : hour.totalBytes / GIB));
  const maximum = values.reduce<number>(
    (current, value) => (value !== null && value > current ? value : current),
    0
  );
  const axisMax = niceAxisMaximum(maximum);
  return {
    axisMax,
    topLabel: formatXpAxisValue(axisMax),
    midLabel: formatXpAxisValue(axisMax / 2),
    heights: values.map((value) =>
      value === null ? 0 : Math.min(100, Math.max(0, (value / axisMax) * 100))
    ),
  };
}

export function xpPeakIndex(traffic: readonly XpTrafficHour[]): number {
  let peakIndex = -1;
  let peakValue = -1;
  traffic.forEach((hour, index) => {
    if (hour.totalBytes !== null && hour.totalBytes > peakValue) {
      peakValue = hour.totalBytes;
      peakIndex = index;
    }
  });
  return peakIndex;
}

export function xpPeakCenterPercent(index: number): number {
  return index < 0 ? 73 : ((index + 0.5) / 24) * 100;
}

export function formatXpHourWindow(
  startAt: string,
  options?: XpHourTimeFormatOptions
): XpHourTimeRange {
  const parsed = Date.parse(startAt);
  const resolvedOptions =
    options ?? (typeof window === "undefined" ? XP_SSR_TIME_OPTIONS : undefined);
  const localZone =
    resolvedOptions?.timeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "local");
  if (!Number.isFinite(parsed)) {
    const fallback = startAt || "时间未知";
    return { local: fallback, utc: fallback, localZone };
  }
  const start = new Date(parsed);
  const end = new Date(parsed + 3_600_000);
  const localFormat = getDateTimeFormatter(resolvedOptions?.locale, resolvedOptions?.timeZone);
  const utcFormat = getDateTimeFormatter(resolvedOptions?.locale, "UTC");
  return {
    local: localFormat.formatRange(start, end),
    utc: utcFormat.formatRange(start, end),
    localZone,
  };
}

function formatXpHourRangeText(range: XpHourTimeRange): string {
  return range.localZone === "UTC"
    ? `${range.utc} UTC`
    : `${range.local} ${range.localZone} / ${range.utc} UTC`;
}

export function formatXpHour(startAt: string, options?: XpHourTimeFormatOptions): string {
  return formatXpHourRangeText(formatXpHourWindow(startAt, options));
}

export function xpUptimeCellLabel(
  nodeName: string,
  startAt: string,
  status: XpNodeStatus,
  components: readonly XpComponentStatus[],
  timeOptions?: XpHourTimeFormatOptions
): string {
  const range = formatXpHourWindow(startAt, timeOptions);
  const detail =
    components.length > 0
      ? components
          .map((component) => `${component.name} ${XP_COMPONENT_STATUS_LABELS[component.status]}`)
          .join("，")
      : `节点状态 ${XP_STATUS_LABELS[status]}`;
  return `${nodeName} · ${formatXpHourRangeText(range)} · ${detail}`;
}

export function parseXpCellComponents(raw: string | undefined): XpComponentStatus[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const components: XpComponentStatus[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const { name, status } = item as { name?: unknown; status?: unknown };
    if (
      typeof name !== "string" ||
      !XP_COMPONENT_NAMES.includes(name as XpComponentName) ||
      typeof status !== "string" ||
      !(status in XP_COMPONENT_STATUS_LABELS)
    ) {
      continue;
    }
    components.push({
      name: name as XpComponentName,
      status: status as XpNodeStatus,
    });
  }
  return components;
}

export function xpHourAriaLabel(hour: XpTrafficHour, options?: XpHourTimeFormatOptions): string {
  const time = formatXpHour(hour.startAt, options);
  if (hour.totalBytes === null) return `${time} · 无数据`;
  return `${time} · ${formatXpGiB(hour.totalBytes)}${hour.complete ? "" : "（不完整）"}`;
}

export function xpTrafficSummary(
  traffic: readonly XpTrafficHour[],
  options?: XpHourTimeFormatOptions
): string {
  let peak: XpTrafficHour | null = null;
  for (const hour of traffic) {
    if (hour.totalBytes === null) continue;
    if (!peak || (peak.totalBytes !== null && hour.totalBytes > peak.totalBytes)) peak = hour;
  }
  if (!peak || peak.totalBytes === null) return "最近 24 小时全节点每小时流量：暂无数据";
  return `最近 24 小时全节点每小时流量：峰值 ${formatXpGiB(peak.totalBytes)}，出现在 ${formatXpHour(peak.startAt, options)}`;
}

export function xpNodeSummary(nodes: readonly XpNodeUptime[]): string {
  const counts: Record<XpNodeStatus, number> = { up: 0, degraded: 0, down: 0, unknown: 0 };
  for (const node of nodes) counts[xpNodeCurrentStatus(node.uptime24h)] += 1;
  const parts = (Object.keys(counts) as XpNodeStatus[])
    .filter((status) => counts[status] > 0)
    .map((status) => `${counts[status]} 个${XP_STATUS_LABELS[status]}`);
  return parts.length > 0
    ? `最近 24 小时节点在线状态：${parts.join("，")}`
    : "最近 24 小时节点在线状态：暂无节点";
}

export interface XpOrbitNodePosition {
  cx: number;
  cy: number;
  r: number;
}

export function xpOrbitNodePositions(count: number): XpOrbitNodePosition[] {
  if (count <= 0) return [];
  const radiusX = 23.5;
  const radiusY = 6.6;
  const centerX = 30;
  const centerY = 12.5;
  const dotRadius = count > 8 ? 1.55 : 2.1;
  return Array.from({ length: count }, (_, index) => {
    const angle = -2.5 + (index * Math.PI * 2) / count;
    return {
      cx: centerX + Math.cos(angle) * radiusX,
      cy: centerY + Math.sin(angle) * radiusY,
      r: dotRadius,
    };
  });
}
