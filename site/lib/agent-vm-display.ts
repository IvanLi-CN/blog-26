import type {
  AgentVmPressureLevel,
  AgentVmPressurePoint,
  AgentVmPrimaryLevel,
  AgentVmPrimaryReason,
  AgentVmResourceUsage,
} from "./project-runtime-metrics";
import { formatRuntimeValue } from "./runtime-format";

type Primary = { level: AgentVmPrimaryLevel; reason: AgentVmPrimaryReason };

export function agentVmPrimaryLabel(primary: Primary): string {
  if (primary.level === "available") return "Available";
  if (primary.level === "blocked") return "Unavailable";
  if (primary.level === "unknown") return "Unknown";
  switch (primary.reason) {
    case "capacity":
      return "Capacity constrained";
    case "cpu_pressure":
      return "CPU pressure";
    case "memory_pressure":
      return "Memory pressure";
    case "draining":
      return "Draining";
    default:
      return "Constrained";
  }
}

export function agentVmPrimaryHint(primary: Primary): string {
  if (primary.level === "available") return "Resources are sufficient for a new Agent session";
  if (primary.level === "blocked") return "New Agent sessions are not accepted";
  if (primary.level === "unknown") return "No valid observation; current state is unconfirmed";
  switch (primary.reason) {
    case "capacity":
      return "Remaining resources are below the default session request";
    case "cpu_pressure":
      return "CPU pressure is elevated";
    case "memory_pressure":
      return "Memory pressure is elevated";
    case "draining":
      return "The service is draining and is not accepting new sessions";
    default:
      return "Admission is currently constrained";
  }
}

const GIB = 1024 ** 3;

export function formatAgentVmResource(
  usage: AgentVmResourceUsage,
  unit: "vcpu" | "bytes" | "cores"
): string {
  if (usage.total === null || usage.used === null) return "No data";
  if (unit === "vcpu" || unit === "cores") {
    return `${formatRuntimeValue(usage.used)} / ${formatRuntimeValue(usage.total)}`;
  }
  return `${(usage.used / GIB).toFixed(1)} / ${(usage.total / GIB).toFixed(1)}`;
}

const resourceNames = { cpu: "CPU", memory: "Memory", swap: "Swap", disk: "Disk" } as const;

export type AgentVmResourceKey = keyof typeof resourceNames;

export function agentVmResourceAriaLabel(
  key: AgentVmResourceKey,
  scope: "virtual" | "physical" | "used",
  usage: AgentVmResourceUsage,
  unit: "vcpu" | "bytes" | "cores",
  unitLabel: string
): string {
  const value = formatAgentVmResource(usage, unit);
  const suffix = usage.total === null || usage.used === null ? "" : ` ${unitLabel}`;
  return `${resourceNames[key]}${scope === "used" ? "" : ` ${scope}`} usage: ${value}${suffix}`;
}

export function agentVmUsagePercent(usage: AgentVmResourceUsage): number | null {
  if (usage.total === null || usage.used === null || usage.total <= 0) return null;
  return Math.max(0, Math.min(100, (usage.used / usage.total) * 100));
}

const pressureLabels: Record<AgentVmPressureLevel, string> = {
  low: "Low",
  elevated: "Elevated",
  high: "High",
  unknown: "Unknown",
};

export function agentVmPressureLabel(level: AgentVmPressureLevel): string {
  return pressureLabels[level];
}

export function agentVmPressureSummary(points: AgentVmPressurePoint[]): string {
  const counts = points.reduce(
    (total, point) => {
      total[point.level] += 1;
      return total;
    },
    { low: 0, elevated: 0, high: 0, unknown: 0 }
  );
  return `Hourly pressure over the last 24 hours: ${counts.low} low, ${counts.elevated} elevated, ${counts.high} high, ${counts.unknown} unknown`;
}

export function formatAgentVmHour(hour: string): string {
  const parsed = Date.parse(hour);
  if (!Number.isFinite(parsed)) return hour;
  const time = new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }).format(new Date(parsed));
  return `${time} UTC`;
}

export function formatAgentVmObservationAge(observedAt: string | null, now = Date.now()): string {
  if (!observedAt) return "No data";
  const observed = Date.parse(observedAt);
  if (!Number.isFinite(observed)) return "No data";
  const age = now - observed;
  if (age < 0) return "No data";
  if (age < 60_000) return "just now";
  const minutes = Math.floor(age / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export function formatAgentVmObservationAbsolute(observedAt: string | null): string {
  if (!observedAt) return "No data";
  return `${new Intl.DateTimeFormat("en-US", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(observedAt))} UTC`;
}
