import type { XpRuntimeMetrics } from "./project-runtime-metrics";
import {
  xpHourAriaLabel,
  xpNodeCurrentStatus,
  xpNodeSummary,
  xpOrbitNodePositions,
  xpPeakCenterPercent,
  xpPeakIndex,
  xpTrafficScale,
  xpTrafficSummary,
  xpUptimeCellLabel,
} from "./xp-display";

const SVG_NS = "http://www.w3.org/2000/svg";

function syncNodeRows(container: HTMLElement, metrics: XpRuntimeMetrics, detailUrl: string) {
  const document = container.ownerDocument;
  const fragment = document.createDocumentFragment();
  metrics.nodes.forEach((node, rowIndex) => {
    const row = document.createElement("div");
    row.className = "xp-node-row";
    row.dataset.xpNodeRow = "";
    row.setAttribute("role", "row");
    row.setAttribute("aria-rowindex", String(rowIndex + 1));
    row.setAttribute("aria-label", node.name);

    const label = document.createElement("span");
    label.className = "xp-node-label";
    label.setAttribute("aria-hidden", "true");
    const dot = document.createElement("i");
    dot.className = "xp-status-dot";
    dot.dataset.status = xpNodeCurrentStatus(node.uptime24h);
    dot.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "xp-node-name";
    name.textContent = node.name;
    label.append(dot, name);

    const cells = document.createElement("span");
    cells.className = "xp-node-bars";
    cells.setAttribute("role", "presentation");
    node.uptime24h.forEach((status, hourIndex) => {
      const startAt = metrics.traffic24h[hourIndex]?.startAt ?? "";
      const components = node.components24h[hourIndex] ?? [];
      const cellLabel = xpUptimeCellLabel(node.name, startAt, status, components);
      const cell = document.createElement("span");
      cell.className = "xp-u-cell";
      cell.dataset.status = status;
      cell.dataset.xpUptimeCell = "";
      cell.dataset.xpNodeIndex = String(rowIndex);
      cell.dataset.xpHourIndex = String(hourIndex);
      cell.dataset.xpNodeName = node.name;
      cell.dataset.xpStartAt = startAt;
      cell.dataset.xpNodeStatus = status;
      cell.dataset.xpComponents = JSON.stringify(components);
      cell.dataset.xpLabel = cellLabel;
      cell.setAttribute("role", "gridcell");
      cell.setAttribute("aria-colindex", String(hourIndex + 1));
      cell.setAttribute("aria-label", cellLabel);
      const link = document.createElement("a");
      link.className = "xp-u-cell-link";
      link.dataset.xpUptimeLink = "";
      if (detailUrl) link.href = detailUrl;
      else link.setAttribute("role", "button");
      link.tabIndex = rowIndex === 0 && hourIndex === 0 ? 0 : -1;
      link.setAttribute("aria-label", cellLabel);
      const srText = document.createElement("span");
      srText.className = "sr-only";
      srText.textContent = cellLabel;
      link.append(srText);
      cell.append(link);
      cells.append(cell);
    });

    row.append(label, cells);
    fragment.append(row);
  });
  container.replaceChildren(fragment);
  container.setAttribute("role", "grid");
  container.setAttribute("aria-rowcount", String(metrics.nodes.length));
  container.setAttribute("aria-colcount", "24");
  container.setAttribute(
    "aria-label",
    `${xpNodeSummary(metrics.nodes)}。使用方向键逐格查看小时状态。`
  );
}

function syncOrbitNodes(container: Element, metrics: XpRuntimeMetrics) {
  const positions = xpOrbitNodePositions(metrics.nodes.length);
  const fragment = container.ownerDocument.createDocumentFragment();
  metrics.nodes.forEach((node, index) => {
    const position = positions[index];
    if (!position) return;
    const dot = container.ownerDocument.createElementNS(SVG_NS, "circle");
    dot.setAttribute("class", "xp-orbit-node");
    dot.setAttribute("data-status", xpNodeCurrentStatus(node.uptime24h));
    dot.setAttribute("cx", position.cx.toFixed(2));
    dot.setAttribute("cy", position.cy.toFixed(2));
    dot.setAttribute("r", position.r.toFixed(2));
    fragment.append(dot);
  });
  container.replaceChildren(fragment);
}

export function applyXpMetrics(panel: HTMLElement, metrics: XpRuntimeMetrics): boolean {
  const root = panel.querySelector<HTMLElement>("[data-xp-panel]");
  if (!root) return false;

  const scale = xpTrafficScale(metrics.traffic24h);
  const peakIndex = xpPeakIndex(metrics.traffic24h);
  const bars = root.querySelectorAll<HTMLElement>("[data-xp-traffic-bar]");
  if (bars.length !== metrics.traffic24h.length) return false;

  const axisTop = root.querySelector<HTMLElement>("[data-xp-axis-top]");
  if (axisTop) axisTop.textContent = scale.topLabel;
  const axisMid = root.querySelector<HTMLElement>("[data-xp-axis-mid]");
  if (axisMid) axisMid.textContent = scale.midLabel;

  metrics.traffic24h.forEach((hour, index) => {
    const bar = bars[index];
    if (!bar) return;
    bar.style.height = `${scale.heights[index]}%`;
    bar.dataset.empty = String(hour.totalBytes === null);
    bar.dataset.complete = String(hour.complete);
    bar.title = xpHourAriaLabel(hour);
    bar.className = [
      "xp-bar",
      hour.complete ? "" : "is-partial",
      index === peakIndex ? "is-peak" : "",
      index === metrics.traffic24h.length - 1 ? "is-now" : "",
    ]
      .filter(Boolean)
      .join(" ");
  });

  const plot = root.querySelector<HTMLElement>("[data-xp-plot]");
  if (plot) {
    plot.dataset.empty = String(peakIndex < 0);
    plot.style.setProperty("--xp-peak-left", `${xpPeakCenterPercent(peakIndex)}%`);
  }

  const chart = root.querySelector<HTMLElement>("[data-xp-traffic-group]");
  if (chart) chart.setAttribute("aria-label", xpTrafficSummary(metrics.traffic24h));

  const nodeRows = root.querySelector<HTMLElement>("[data-xp-node-rows]");
  if (nodeRows) syncNodeRows(nodeRows, metrics, root.dataset.xpDetailUrl ?? "");

  const orbitNodes = root.querySelector("[data-xp-orbit-nodes]");
  if (orbitNodes) syncOrbitNodes(orbitNodes, metrics);

  return true;
}
