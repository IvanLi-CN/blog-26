import * as React from "react";
import type { XpRuntimeMetrics } from "../../lib/project-runtime-metrics";
import { cssStyle } from "../../lib/react-template";
import {
  XP_SSR_TIME_OPTIONS,
  type XpHourTimeFormatOptions,
  xpHourAriaLabel,
  xpNodeCurrentStatus,
  xpNodeSummary,
  xpOrbitNodePositions,
  xpPeakCenterPercent,
  xpPeakIndex,
  xpTrafficScale,
  xpTrafficSummary,
  xpUptimeCellLabel,
} from "../../lib/xp-display";
import XpUptimeInspector from "./XpUptimeInspector";
import "./xp-runtime-panel.css";

interface Props {
  metrics: XpRuntimeMetrics;
  detailUrl?: string;
}

function XpMarkSvg({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 1024 1024" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="24">
        <circle cx="512" cy="512" r="315" />
        <ellipse cx="512" cy="512" rx="315" ry="142" transform="rotate(-32 512 512)" />
        <ellipse cx="512" cy="512" rx="315" ry="142" transform="rotate(32 512 512)" />
      </g>
      <path
        d="M512 250 739 381v262L512 774 285 643V381Z"
        fill="currentColor"
        fillOpacity="0.28"
        stroke="currentColor"
        strokeWidth="24"
      />
      <g fill="currentColor">
        <circle cx="512" cy="197" r="62" />
        <circle cx="788" cy="362" r="44" />
        <circle cx="236" cy="362" r="44" />
        <circle cx="788" cy="662" r="44" />
        <circle cx="236" cy="662" r="44" />
        <circle cx="512" cy="827" r="62" />
      </g>
    </svg>
  );
}

export default function XpRuntimePanel({ metrics, detailUrl = "" }: Props) {
  const [timeOptions, setTimeOptions] =
    React.useState<XpHourTimeFormatOptions>(XP_SSR_TIME_OPTIONS);
  React.useEffect(() => {
    setTimeOptions({});
  }, []);
  const scale = xpTrafficScale(metrics.traffic24h);
  const peakIndex = xpPeakIndex(metrics.traffic24h);
  const peakLeft = xpPeakCenterPercent(peakIndex);
  const orbitPositions = xpOrbitNodePositions(metrics.nodes.length);
  const gridLabel = `${xpNodeSummary(metrics.nodes)}。使用方向键逐格查看小时状态。`;

  return (
    <div className="xp-panel" data-xp-panel="" data-xp-detail-url={detailUrl || undefined}>
      <svg
        className="xp-orbit-art"
        viewBox="0 0 378 472"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <g transform="rotate(-19 286 248)" fill="none">
          <ellipse
            className="xp-orbit-line xp-orbit-line--warm"
            cx="286"
            cy="248"
            rx="188"
            ry="70"
          />
          <ellipse
            className="xp-orbit-line xp-orbit-line--accent"
            cx="286"
            cy="248"
            rx="144"
            ry="42"
          />
          <ellipse
            className="xp-orbit-line xp-orbit-line--faint"
            cx="252"
            cy="272"
            rx="214"
            ry="90"
            transform="rotate(16 252 272)"
          />
        </g>
        <g>
          <circle className="xp-orbit-dot xp-orbit-dot--warm" cx="126" cy="336" r="2" />
          <circle className="xp-orbit-dot xp-orbit-dot--warm" cx="323" cy="180" r="2.5" />
          <circle className="xp-orbit-dot xp-orbit-dot--faint" cx="352" cy="292" r="1.8" />
          <circle className="xp-orbit-dot xp-orbit-dot--faint" cx="262" cy="372" r="1.8" />
          <circle className="xp-orbit-dot xp-orbit-dot--accent" cx="88" cy="228" r="1.6" />
          <circle className="xp-orbit-dot xp-orbit-dot--accent-faint" cx="214" cy="124" r="1.6" />
        </g>
      </svg>
      <div className="xp-orbit-glow" aria-hidden="true" />
      <XpMarkSvg className="xp-watermark" />

      <header className="xp-brand-row">
        <div className="xp-brand-lockup">
          <XpMarkSvg className="xp-brand-mark" />
          <span className="xp-brand-wordmark">XP</span>
        </div>
        <span className="xp-brand-meta">24H</span>
      </header>

      <p className="xp-poster-headline">多节点 Xray，一个控制面</p>
      <p className="xp-poster-sub">统一管理集群，掌握运行状态</p>

      <div className="xp-section-head xp-traffic-head">
        <span className="xp-section-title">集群流量</span>
        <span className="xp-section-meta">全节点合计 · 每小时 · GiB</span>
      </div>

      <div
        className="xp-chart-grid"
        data-xp-traffic-group=""
        role="img"
        aria-label={xpTrafficSummary(metrics.traffic24h, timeOptions)}
      >
        <div className="xp-y-axis" aria-hidden="true">
          <span data-xp-axis-top="">{scale.topLabel}</span>
          <span data-xp-axis-mid="">{scale.midLabel}</span>
          <span data-xp-axis-bottom="">0</span>
        </div>
        <div
          className="xp-plot"
          data-xp-plot=""
          data-empty={String(peakIndex < 0)}
          style={cssStyle(`--xp-peak-left:${peakLeft}%`)}
        >
          <div className="xp-gridlines" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <div className="xp-plot-glow" aria-hidden="true" />
          {metrics.traffic24h.map((hour, index) => {
            const classes = [
              "xp-bar",
              hour.complete ? "" : "is-partial",
              index === peakIndex ? "is-peak" : "",
              index === metrics.traffic24h.length - 1 ? "is-now" : "",
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <span
                key={hour.startAt}
                className={classes}
                data-xp-traffic-bar=""
                data-empty={String(hour.totalBytes === null)}
                data-complete={String(hour.complete)}
                style={cssStyle(`height:${scale.heights[index]}%`)}
                title={xpHourAriaLabel(hour, timeOptions)}
                aria-hidden="true"
              />
            );
          })}
        </div>
        <div className="xp-axis-spacer" aria-hidden="true" />
        <div className="xp-x-axis" aria-hidden="true">
          <span>24h 前</span>
          <span>12h 前</span>
          <span>现在</span>
        </div>
      </div>

      <div className="xp-section-head xp-nodes-head">
        <span className="xp-section-title">节点在线</span>
        <span className="xp-section-meta">每小时一格 · 与上方对齐</span>
      </div>

      {/* biome-ignore lint/a11y/useSemanticElements: The XP uptime heatmap uses the ARIA grid pattern required for roving keyboard inspection. */}
      <div
        className="xp-node-rows"
        data-xp-node-rows=""
        role="grid"
        aria-label={gridLabel}
        aria-rowcount={metrics.nodes.length}
        aria-colcount={24}
      >
        {metrics.nodes.map((node, rowIndex) => (
          // biome-ignore lint/a11y/useSemanticElements: CSS grid rows preserve the XP heatmap geometry; keyboard focus lives on the cell links.
          // biome-ignore lint/a11y/useFocusableInteractive: Cell links provide roving keyboard focus inside the row.
          <div
            className="xp-node-row"
            data-xp-node-row=""
            key={node.name}
            role="row"
            aria-rowindex={rowIndex + 1}
            aria-label={node.name}
          >
            <span className="xp-node-label" aria-hidden="true">
              <i
                className="xp-status-dot"
                data-status={xpNodeCurrentStatus(node.uptime24h)}
                aria-hidden="true"
              />
              <span className="xp-node-name">{node.name}</span>
            </span>
            <span className="xp-node-bars" role="presentation">
              {node.uptime24h.map((status, index) => {
                const startAt = metrics.traffic24h[index]?.startAt ?? "";
                const components = node.components24h[index] ?? [];
                const label = xpUptimeCellLabel(
                  node.name,
                  startAt,
                  status,
                  components,
                  timeOptions
                );
                return (
                  // biome-ignore lint/a11y/useSemanticElements: The XP uptime heatmap uses gridcells inside a CSS grid without table semantics.
                  // biome-ignore lint/a11y/useFocusableInteractive: The inner cell link owns roving keyboard focus.
                  <span
                    className="xp-u-cell"
                    data-status={status}
                    data-xp-uptime-cell=""
                    data-xp-node-index={rowIndex}
                    data-xp-hour-index={index}
                    data-xp-node-name={node.name}
                    data-xp-start-at={startAt}
                    data-xp-node-status={status}
                    data-xp-components={JSON.stringify(components)}
                    data-xp-label={label}
                    role="gridcell"
                    aria-colindex={index + 1}
                    aria-label={label}
                    key={metrics.traffic24h[index]?.startAt ?? `${node.name}-${status}`}
                  >
                    <a
                      className="xp-u-cell-link"
                      data-xp-uptime-link=""
                      href={detailUrl || undefined}
                      role={detailUrl ? undefined : "button"}
                      tabIndex={rowIndex === 0 && index === 0 ? 0 : -1}
                      aria-label={label}
                    >
                      <span className="sr-only">{label}</span>
                    </a>
                  </span>
                );
              })}
            </span>
          </div>
        ))}
      </div>

      <footer className="xp-poster-foot">
        <span className="xp-foot-features">RAFT 集群 · 运行观测 · 灵活部署</span>
        <svg className="xp-orbit-emblem" viewBox="0 0 60 25" aria-hidden="true">
          <g fill="none" transform="rotate(-8 30 12.5)">
            <ellipse
              className="xp-orbit-emblem-ring xp-orbit-emblem-ring--warm"
              cx="30"
              cy="12.5"
              rx="26"
              ry="7.5"
            />
            <ellipse
              className="xp-orbit-emblem-ring xp-orbit-emblem-ring--accent"
              cx="30"
              cy="12.5"
              rx="19"
              ry="4.2"
            />
          </g>
          <circle className="xp-orbit-emblem-hub" cx="30" cy="12.5" r="3.3" />
          <circle className="xp-orbit-emblem-core" cx="30" cy="12.5" r="1.8" />
          <g data-xp-orbit-nodes="">
            {metrics.nodes.map((node, index) => {
              const position = orbitPositions[index];
              if (!position) return null;
              return (
                <circle
                  key={node.name}
                  className="xp-orbit-node"
                  data-status={xpNodeCurrentStatus(node.uptime24h)}
                  cx={position.cx.toFixed(2)}
                  cy={position.cy.toFixed(2)}
                  r={position.r.toFixed(2)}
                />
              );
            })}
          </g>
        </svg>
      </footer>
      <XpUptimeInspector />
    </div>
  );
}
