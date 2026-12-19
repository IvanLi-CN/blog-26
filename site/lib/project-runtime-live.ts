import { webDemoFetch } from "@/lib/web-demo-fetch";
import {
  WEB_DEMO_ACTION_EVENT,
  WEB_DEMO_STATE_EVENT,
  type WebDemoActionDetail,
  type WebDemoStateChangeDetail,
} from "../../src/lib/web-demo-runtime";
import {
  type AgentVmResourceKey,
  agentVmPressureLabel,
  agentVmPressureSummary,
  agentVmPrimaryHint,
  agentVmPrimaryLabel,
  agentVmResourceAriaLabel,
  agentVmUsagePercent,
  formatAgentVmHour,
  formatAgentVmObservationAbsolute,
  formatAgentVmObservationAge,
  formatAgentVmResource,
} from "./agent-vm-display";
import {
  clearProjectRuntimeChannel,
  isProjectRuntimeRendered,
  markProjectRuntimeRendered,
  type ProjectRuntimeMetricsUpdatedDetail,
  publishProjectRuntimeFallback,
  publishProjectRuntimeMetrics,
  readLatestProjectRuntimeMetrics,
} from "./project-runtime-channel";
import type {
  AgentVmResourceUsage,
  AgentVmRuntimeMetrics,
  ProjectRuntimeMetrics,
  RuntimeStat,
} from "./project-runtime-metrics";
import { createProjectRuntimeMotion } from "./project-runtime-motion";
import {
  getProjectRuntimeRefreshInterval,
  type ProjectRuntimeSlug,
  parseProjectRuntimeMetrics,
} from "./project-runtime-sources";
import { formatRuntimeValue, getRuntimeValueCandidates } from "./runtime-format";
import { calculateFreshnessLayout } from "./runtime-freshness-layout";
import { applyXpMetrics } from "./xp-runtime-live";

type MotionGroup = {
  motion: ReturnType<typeof createProjectRuntimeMotion>;
  panels: Set<HTMLElement>;
};
const groups = new WeakMap<HTMLElement, MotionGroup>();
const panelGroups = new WeakMap<HTMLElement, MotionGroup>();

const isRuntimeSlug = (value: string): value is ProjectRuntimeSlug =>
  value === "agent-vm" ||
  value === "token-ne" ||
  value === "tavily-hikari" ||
  value === "octo-rill" ||
  value === "xp";

function metricStats(metrics: ProjectRuntimeMetrics): Record<string, RuntimeStat> {
  if (metrics.kind === "agent-vm") return {};
  if (metrics.kind === "xp") return {};
  if (metrics.kind === "token-ne")
    return {
      tokensPerMinute: metrics.tokensPerMinute,
      parallelCalls: metrics.parallelCalls,
      todayTokens: metrics.todayTokens,
    };
  if (metrics.kind === "tavily-hikari")
    return {
      todayRequests: metrics.todayRequests,
      todayCredits: metrics.todayCredits,
      monthCredits: metrics.monthCredits,
      totalCredits: metrics.totalCredits,
    };
  return { deduplicatedRepositories: metrics.deduplicatedRepositories, pressure: metrics.pressure };
}

function applyAgentVmMetrics(panel: HTMLElement, metrics: AgentVmRuntimeMetrics) {
  panel.dataset.runtimeState = "ready";
  panel.dataset.agentVmLevel = metrics.primary.level;
  const primary = panel.querySelector<HTMLElement>("[data-agent-vm-primary-value]");
  if (primary) primary.textContent = agentVmPrimaryLabel(metrics.primary);
  const hint = panel.querySelector<HTMLElement>("[data-agent-vm-primary-hint]");
  if (hint) hint.textContent = agentVmPrimaryHint(metrics.primary);
  const setResourceValue = (
    row: HTMLElement,
    kind: "virtual" | "physical" | "used",
    usage: AgentVmResourceUsage,
    unit: "vcpu" | "bytes" | "cores"
  ) => {
    const value = row.querySelector<HTMLElement>(`[data-agent-vm-resource-value="${kind}"]`);
    const unitLabel = row.querySelector<HTMLElement>(`[data-agent-vm-resource-unit="${kind}"]`);
    const unitText = unitLabel?.textContent?.trim() ?? "";
    if (value) value.textContent = formatAgentVmResource(usage, unit);
    if (unitLabel) unitLabel.hidden = usage.total === null || usage.used === null;
    const key = row.dataset.agentVmResource as AgentVmResourceKey | undefined;
    const cell = value?.closest<HTMLElement>(".agent-vm-resource-cell");
    if (cell && key) {
      cell.setAttribute("aria-label", agentVmResourceAriaLabel(key, kind, usage, unit, unitText));
    }
  };
  const setResourceBar = (row: HTMLElement, usage: AgentVmResourceUsage) => {
    const fill = row.querySelector<HTMLElement>("[data-agent-vm-usage-fill]");
    if (!fill) return;
    const percent = agentVmUsagePercent(usage);
    fill.style.setProperty("--agent-vm-usage", `${percent ?? 0}%`);
    fill.dataset.empty = String(percent === null);
  };
  for (const [key, virtualUsage, physicalUsage, virtualUnit, physicalUnit] of [
    ["cpu", metrics.resources.cpu.virtual, metrics.resources.cpu.physical, "vcpu", "cores"],
    [
      "memory",
      metrics.resources.memory.virtual,
      metrics.resources.memory.physical,
      "bytes",
      "bytes",
    ],
  ] as const) {
    const row = panel.querySelector<HTMLElement>(`[data-agent-vm-resource="${key}"]`);
    if (!row) continue;
    setResourceValue(row, "virtual", virtualUsage, virtualUnit);
    setResourceValue(row, "physical", physicalUsage, physicalUnit);
    setResourceBar(row, virtualUsage);
  }
  for (const [key, usage] of [
    ["swap", metrics.resources.swap],
    ["disk", metrics.resources.disk],
  ] as const) {
    const row = panel.querySelector<HTMLElement>(`[data-agent-vm-resource="${key}"]`);
    if (!row) continue;
    setResourceValue(row, "used", usage, "bytes");
    setResourceBar(row, usage);
  }
  const bars = panel.querySelectorAll<HTMLElement>("[data-agent-vm-pressure]");
  metrics.pressure24h.forEach((point, index) => {
    const bar = bars[index];
    if (!bar) return;
    const label = `${formatAgentVmHour(point.hour)} · ${agentVmPressureLabel(point.level)} pressure`;
    bar.dataset.level = point.level;
    bar.className = `agent-vm-pressure-cell agent-vm-pressure-cell--${point.level}`;
    bar.dataset.label = label;
    bar.removeAttribute("title");
    bar.setAttribute("aria-label", label);
  });
  const pressureSummary = agentVmPressureSummary(metrics.pressure24h);
  panel
    .querySelectorAll<HTMLElement>(".agent-vm-pressure, .agent-vm-pressure-grid")
    .forEach((element) => {
      element.setAttribute("aria-label", pressureSummary);
    });
  const sessions = panel.querySelector<HTMLElement>("[data-agent-vm-sessions-value]");
  if (sessions) {
    sessions.textContent =
      metrics.activeSessions === null ? "No data" : metrics.activeSessions.toLocaleString("en-US");
  }
  const observed = panel.querySelector<HTMLElement>("[data-agent-vm-observed-value]");
  if (observed) {
    observed.textContent = formatAgentVmObservationAge(metrics.observedAt);
    observed.title = formatAgentVmObservationAbsolute(metrics.observedAt);
    if (metrics.observedAt) {
      observed.setAttribute("datetime", metrics.observedAt);
    } else {
      observed.removeAttribute("datetime");
    }
  }
  delete panel.dataset.runtimeError;
  publishProjectRuntimeMetrics(panel, metrics);
  panelGroups.get(panel)?.motion.request(panel, "panel");
}

function updateMetricElements(panel: HTMLElement, metrics: ProjectRuntimeMetrics) {
  for (const [key, stat] of Object.entries(metricStats(metrics))) {
    const metric = panel.querySelector<HTMLElement>(`[data-runtime-stat-key="${key}"]`);
    if (!metric) continue;
    const value = metric.querySelector<HTMLElement>("[data-runtime-value]");
    if (value) {
      const fullValue = key === "pressure" ? stat.value.toFixed(2) : formatRuntimeValue(stat.value);
      value.dataset.runtimeValueFull = fullValue;
      value.dataset.runtimeValueOptions = JSON.stringify(
        key === "pressure" ? [fullValue] : getRuntimeValueCandidates(stat.value)
      );
      value.setAttribute("aria-label", fullValue);
    }
    const sparkline = metric.querySelector<HTMLElement>("[data-runtime-sparkline]");
    if (!sparkline) continue;
    sparkline.dataset.runtimeTrend = JSON.stringify(stat.trend);
    sparkline.dataset.runtimeRange = stat.trend.range;
    sparkline.dataset.runtimePointCount = String(stat.trend.points.length);
    sparkline.dataset.runtimeFutureCount = String(
      stat.trend.points.filter((point) => point.value === null).length
    );
  }
}

async function refreshPanel(
  panel: HTMLElement,
  controller: AbortController,
  isCurrent: () => boolean = () => true
) {
  if (panel.dataset.runtimeFetching === "true") return;
  const sourceUrl = panel.dataset.runtimeSourceUrl;
  const slug = panel.dataset.runtimeKind;
  if (!sourceUrl || !slug) return;
  panel.dataset.runtimeFetching = "true";
  try {
    const response = await webDemoFetch(sourceUrl, {
      cache: "no-store",
      credentials: "omit",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`public status request failed: ${response.status}`);
    const payload: unknown = await response.json();
    const metrics = isRuntimeSlug(slug) ? parseProjectRuntimeMetrics(slug, payload) : null;
    if (!metrics || !isCurrent()) throw new Error("project runtime response failed validation");
    if (metrics.kind === "agent-vm") {
      applyAgentVmMetrics(panel, metrics);
      return;
    }
    if (metrics.kind === "xp") {
      if (!applyXpMetrics(panel, metrics)) {
        throw new Error("project runtime XP panel is incomplete");
      }
      delete panel.dataset.runtimeError;
      panel.dataset.runtimeState = "ready";
      publishProjectRuntimeMetrics(panel, metrics);
      panelGroups.get(panel)?.motion.request(panel, "panel");
      return;
    }
    updateMetricElements(panel, metrics);
    delete panel.dataset.runtimeError;
    panel.dataset.runtimeState = "ready";
    publishProjectRuntimeMetrics(panel, metrics);
  } catch (error) {
    if (isCurrent() && !(error instanceof DOMException && error.name === "AbortError")) {
      panel.dataset.runtimeError = "true";
      panel.dataset.runtimeState = "pending";
      publishProjectRuntimeFallback(panel);
      panelGroups.get(panel)?.motion.request(panel, "poster");
    }
  } finally {
    delete panel.dataset.runtimeFetching;
  }
}

function bindPanel(panel: HTMLElement) {
  if (panel.dataset.runtimeLiveBound === "true") return;
  const sourceUrl = panel.dataset.runtimeSourceUrl;
  const slug = panel.dataset.runtimeKind;
  if (!sourceUrl || !slug || !isRuntimeSlug(slug)) return;
  panel.dataset.runtimeLiveBound = "true";
  const controller = new AbortController();
  let timer: number | undefined;
  let refreshRequested = false;
  let refreshRevision = 0;
  let fitFrame: number | undefined;
  let freshnessGrid: HTMLElement | null = null;
  const fitFreshness = () => {
    fitFrame = undefined;
    if (slug === "agent-vm") return;
    const metrics = readLatestProjectRuntimeMetrics(panel);
    if (!metrics || !isProjectRuntimeRendered(panel, "grid")) return;
    const freshnessSection = panel.querySelector<HTMLElement>(".runtime-freshness");
    const title = freshnessSection?.querySelector<HTMLElement>(".runtime-chart-title");
    const grid = freshnessSection?.querySelector<HTMLElement>(".runtime-freshness-grid");
    if (!grid || !freshnessSection) {
      markProjectRuntimeRendered(panel, metrics, "layout");
      return;
    }
    freshnessGrid = grid;
    const bounds = freshnessSection.getBoundingClientRect();
    const style = getComputedStyle(freshnessSection);
    const titleHeight = title?.getBoundingClientRect().height ?? 0;
    const num = (value: string) => Number.parseFloat(value) || 0;
    const width = Math.max(
      0,
      bounds.width -
        num(style.paddingLeft) -
        num(style.paddingRight) -
        num(style.borderLeftWidth) -
        num(style.borderRightWidth)
    );
    const gap = grid.childElementCount > 0 ? num(style.rowGap) : 0;
    const height = Math.max(
      0,
      bounds.height -
        num(style.paddingTop) -
        num(style.paddingBottom) -
        num(style.borderTopWidth) -
        num(style.borderBottomWidth) -
        titleHeight -
        gap
    );
    const fontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const layout = calculateFreshnessLayout(
      grid.querySelectorAll<HTMLElement>(".runtime-freshness-cell").length,
      width,
      height,
      fontSize * 0.18
    );
    if (!layout) return;
    freshnessSection.dataset.runtimeEmpty = String(layout.rows === 0);
    grid.style.setProperty("--runtime-freshness-columns", String(layout.columns));
    grid.style.setProperty("--runtime-freshness-rows", String(layout.rows));
    grid.style.setProperty("--runtime-freshness-gap", `${layout.gap}px`);
    grid.style.setProperty("--runtime-freshness-cell-size", `${layout.cellSize}px`);
    grid.style.setProperty("--runtime-freshness-grid-height", `${layout.gridHeight}px`);
    grid.dataset.runtimeFreshnessColumns = String(layout.columns);
    grid.dataset.runtimeFreshnessRows = String(layout.rows);
    grid.dispatchEvent(new CustomEvent("runtime-freshness-layout"));
    markProjectRuntimeRendered(panel, metrics, "layout");
  };
  const scheduleFitFreshness = () => {
    if (fitFrame !== undefined) return;
    fitFrame = window.requestAnimationFrame(fitFreshness);
  };
  const onMetricsUpdated = (event: Event) => {
    const detail = (event as CustomEvent<ProjectRuntimeMetricsUpdatedDetail>).detail;
    if (detail?.panel !== panel) return;
    if (detail.metrics && detail.source !== "adapter") {
      if (detail.metrics.kind === "agent-vm") applyAgentVmMetrics(panel, detail.metrics);
      else if (detail.metrics.kind === "xp") {
        if (applyXpMetrics(panel, detail.metrics)) {
          delete panel.dataset.runtimeError;
          panel.dataset.runtimeState = "ready";
          publishProjectRuntimeMetrics(panel, detail.metrics);
          panelGroups.get(panel)?.motion.request(panel, "panel");
        }
      } else {
        updateMetricElements(panel, detail.metrics);
        delete panel.dataset.runtimeError;
        publishProjectRuntimeMetrics(panel, detail.metrics);
      }
      if (detail.metrics.kind !== "xp") panel.dataset.runtimeState = "ready";
    }
    scheduleFitFreshness();
  };
  const onRenderProgress = (event: Event) => {
    const detail = (event as CustomEvent<{ panel: HTMLElement; part: string }>).detail;
    if (detail?.panel !== panel) return;
    if (detail.part === "grid") scheduleFitFreshness();
    if (isProjectRuntimeRendered(panel)) panelGroups.get(panel)?.motion.request(panel, "panel");
  };
  const runRefresh = () => {
    if (controller.signal.aborted) return;
    if (panel.dataset.runtimeFetching === "true") {
      refreshRequested = true;
      return;
    }
    refreshRequested = false;
    const revision = refreshRevision;
    void refreshPanel(panel, controller, () => revision === refreshRevision).finally(() => {
      if (refreshRequested && !controller.signal.aborted) runRefresh();
    });
  };
  const refreshFromDemo = () => {
    refreshRevision += 1;
    refreshRequested = true;
    runRefresh();
  };
  const onDemoAction = (event: Event) => {
    const detail = (event as CustomEvent<WebDemoActionDetail>).detail;
    if (detail?.action === "refresh-data" || detail?.action === "reset-state") refreshFromDemo();
  };
  const onDemoState = (event: Event) => {
    const detail = (event as CustomEvent<WebDemoStateChangeDetail>).detail;
    if (detail?.changed.some((key) => ["data", "connection", "delay"].includes(key)))
      refreshFromDemo();
  };
  const resizeObserver = new ResizeObserver(scheduleFitFreshness);
  resizeObserver.observe(panel);
  window.addEventListener("project-runtime-metrics-updated", onMetricsUpdated);
  window.addEventListener("project-runtime-render-progress", onRenderProgress);
  window.addEventListener(WEB_DEMO_ACTION_EVENT, onDemoAction);
  window.addEventListener(WEB_DEMO_STATE_EVENT, onDemoState);
  const mutationObserver = new MutationObserver(() => {
    const grid = panel.querySelector<HTMLElement>(".runtime-freshness-grid");
    if (grid && grid !== freshnessGrid) resizeObserver.observe(grid);
    scheduleFitFreshness();
  });
  mutationObserver.observe(panel, { childList: true, subtree: true });
  scheduleFitFreshness();
  const interval = getProjectRuntimeRefreshInterval(slug);
  const stop = () => {
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
    refreshRevision += 1;
    if (fitFrame !== undefined) window.cancelAnimationFrame(fitFrame);
    fitFrame = undefined;
    controller.abort();
    const group = panelGroups.get(panel);
    group?.motion.unregister(panel);
    group?.panels.delete(panel);
    if (group?.panels.size === 0) {
      group.motion.dispose();
      const root = panel.closest<HTMLElement>(".projects-domain-grid");
      if (root) groups.delete(root);
    }
    panelGroups.delete(panel);
    clearProjectRuntimeChannel(panel);
    delete panel.dataset.runtimeLiveBound;
    resizeObserver.disconnect();
    mutationObserver.disconnect();
    window.removeEventListener("project-runtime-metrics-updated", onMetricsUpdated);
    window.removeEventListener("project-runtime-render-progress", onRenderProgress);
    window.removeEventListener(WEB_DEMO_ACTION_EVENT, onDemoAction);
    window.removeEventListener(WEB_DEMO_STATE_EVENT, onDemoState);
    window.removeEventListener("pagehide", stop);
    document.removeEventListener("astro:before-swap", stop);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    panel.removeEventListener("runtime:stop", stop);
  };
  const start = () => {
    if (document.hidden || controller.signal.aborted || timer !== undefined) return;
    runRefresh();
    timer = window.setInterval(runRefresh, interval);
  };
  const onVisibilityChange = () => {
    if (document.hidden) {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    } else start();
  };
  start();
  panel.addEventListener("runtime:stop", stop, { once: true });
  window.addEventListener("pagehide", stop, { once: true });
  document.addEventListener("astro:before-swap", stop, { once: true });
  document.addEventListener("visibilitychange", onVisibilityChange);
}

export function initializeProjectRuntimeLiveData() {
  const panels = document.querySelectorAll<HTMLElement>("[data-runtime-source-url]");
  panels.forEach((panel) => {
    if (panel.dataset.runtimeLiveBound === "true") return;
    const root = panel.closest<HTMLElement>(".projects-domain-grid");
    if (!root) return;
    let group = groups.get(root);
    if (!group) {
      group = { motion: createProjectRuntimeMotion(root), panels: new Set() };
      groups.set(root, group);
    }
    group.panels.add(panel);
    panelGroups.set(panel, group);
    group.motion.register(panel);
  });
  panels.forEach(bindPanel);
}

if (typeof window !== "undefined") {
  window.addEventListener("pageshow", () => initializeProjectRuntimeLiveData());
}
