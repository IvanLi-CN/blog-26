import * as React from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../../src/components/ui/tooltip";
import {
  agentVmPressureLabel,
  agentVmPressureSummary,
  formatAgentVmHour,
} from "../../lib/agent-vm-display";
import type { AgentVmPressurePoint } from "../../lib/project-runtime-metrics";

interface Props {
  points: AgentVmPressurePoint[];
  detailUrl?: string;
}

interface Anchor {
  left: number;
  top: number;
  width: number;
  height: number;
}

const emptyAnchor: Anchor = { left: 0, top: 0, width: 0, height: 0 };

function cellLabel(point: AgentVmPressurePoint) {
  return `${formatAgentVmHour(point.hour)} · ${agentVmPressureLabel(point.level)} pressure`;
}

export default function AgentVmPressureChart({ points, detailUrl = "" }: Props) {
  const [activeIndex, setActiveIndex] = React.useState<number | null>(null);
  const [activeLabel, setActiveLabel] = React.useState("");
  const [anchor, setAnchor] = React.useState<Anchor>(emptyAnchor);
  const [open, setOpen] = React.useState(false);
  const gridRef = React.useRef<HTMLDivElement>(null);
  const activeCellRef = React.useRef<HTMLElement | null>(null);
  const summary = agentVmPressureSummary(points);
  const anchorStyle: React.CSSProperties = {
    left: `${anchor.left}px`,
    top: `${anchor.top}px`,
    width: `${anchor.width}px`,
    height: `${anchor.height}px`,
  };

  const close = React.useCallback(() => {
    setOpen(false);
    setActiveIndex(null);
    activeCellRef.current = null;
  }, []);

  const leave = (event: React.PointerEvent<HTMLElement>) => {
    const related = event.relatedTarget as Element | null;
    if (related?.closest("[data-agent-vm-pressure], [data-agent-vm-tooltip-content]")) return;
    const cells = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>("[data-agent-vm-pressure]")
    );
    if (cells.length === 0) {
      close();
      return;
    }
    const first = cells[0].getBoundingClientRect();
    const last = cells[cells.length - 1].getBoundingClientRect();
    const inside =
      event.clientX >= first.left &&
      event.clientX <= last.right &&
      event.clientY >= first.top &&
      event.clientY <= last.bottom;
    if (!inside) close();
  };

  const show = (event: React.SyntheticEvent<HTMLElement>) => {
    const cell = (event.target as Element | null)?.closest<HTMLElement>("[data-agent-vm-pressure]");
    const grid = gridRef.current;
    if (!cell || !grid) return;
    const index = Number(cell.dataset.index ?? -1);
    if (!Number.isInteger(index) || index < 0 || !points[index]) return;
    const gridBounds = grid.getBoundingClientRect();
    const cellBounds = cell.getBoundingClientRect();
    setAnchor({
      left: Math.round(cellBounds.left - gridBounds.left),
      top: Math.round(cellBounds.top - gridBounds.top),
      width: Math.round(cellBounds.width),
      height: Math.round(cellBounds.height),
    });
    activeCellRef.current = cell;
    setActiveIndex(index);
    setActiveLabel(cell.dataset.label ?? cellLabel(points[index]));
    setOpen(true);
  };

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch") close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [close, open]);

  React.useEffect(() => {
    const panel = gridRef.current?.closest<HTMLElement>("[data-project-runtime-panel]");
    if (!panel) return;
    const onMetricsUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ panel?: HTMLElement }>).detail;
      if (detail?.panel !== panel) return;
      const cell = activeCellRef.current;
      if (cell) setActiveLabel(cell.dataset.label ?? "");
    };
    const onFallback = (event: Event) => {
      const detail = (event as CustomEvent<{ panel?: HTMLElement }>).detail;
      if (detail?.panel === panel) close();
    };
    const onVisibility = () => {
      if (document.hidden) close();
    };
    window.addEventListener("project-runtime-metrics-updated", onMetricsUpdated);
    window.addEventListener("project-runtime-metrics-fallback", onFallback);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", close);
    document.addEventListener("astro:before-swap", close);
    return () => {
      window.removeEventListener("project-runtime-metrics-updated", onMetricsUpdated);
      window.removeEventListener("project-runtime-metrics-fallback", onFallback);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", close);
      document.removeEventListener("astro:before-swap", close);
    };
  }, [close]);

  return (
    <section
      className="agent-vm-pressure"
      aria-label={summary}
      data-runtime-motion-layer="activity"
    >
      <h3 className="runtime-chart-title">Hourly pressure · last 24 h</h3>
      <TooltipProvider delayDuration={150} skipDelayDuration={100}>
        <Tooltip open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
          <div className="runtime-grid-shell">
            {/* biome-ignore lint/a11y/useSemanticElements: The uptime-style pressure strip is a CSS grid strip, not a form group. */}
            <div
              ref={gridRef}
              className="agent-vm-pressure-grid"
              role="group"
              aria-label={summary}
              onPointerOver={show}
              onFocus={show}
              onPointerOut={leave}
              onBlur={close}
            >
              {points.map((point, index) => {
                const label = cellLabel(point);
                return (
                  <a
                    key={point.hour}
                    href={detailUrl || undefined}
                    role={detailUrl ? undefined : "button"}
                    className={`agent-vm-pressure-cell agent-vm-pressure-cell--${point.level}`}
                    data-agent-vm-pressure=""
                    data-index={index}
                    data-level={point.level}
                    data-label={label}
                    data-runtime-active={activeIndex === index ? "true" : undefined}
                    tabIndex={index === 0 ? 0 : -1}
                    aria-label={label}
                    onClick={(event) => {
                      if (!detailUrl) event.preventDefault();
                      show(event);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        close();
                        return;
                      }
                      if (event.key === "Enter" && detailUrl) return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        show(event);
                        return;
                      }
                      const offset =
                        event.key === "ArrowRight" || event.key === "ArrowDown"
                          ? 1
                          : event.key === "ArrowLeft" || event.key === "ArrowUp"
                            ? -1
                            : 0;
                      if (offset === 0 || !points[index + offset]) return;
                      event.preventDefault();
                      event.currentTarget.tabIndex = -1;
                      const nextCell = gridRef.current?.querySelector<HTMLElement>(
                        `[data-agent-vm-pressure][data-index="${index + offset}"]`
                      );
                      if (!nextCell) return;
                      nextCell.tabIndex = 0;
                      nextCell.focus();
                    }}
                  >
                    <span className="sr-only">{label}</span>
                  </a>
                );
              })}
            </div>
            <TooltipTrigger asChild>
              <span aria-hidden="true" className="runtime-tooltip-anchor" style={anchorStyle} />
            </TooltipTrigger>
          </div>
          <TooltipContent side="top" align="center" sideOffset={8} data-agent-vm-tooltip-content="">
            {activeLabel}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <div className="agent-vm-pressure-axis" aria-hidden="true">
        <span>24h ago</span>
        <span>12h ago</span>
        <span>Now</span>
      </div>
    </section>
  );
}
