import * as React from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../../src/components/ui/tooltip";
import type { XpComponentStatus, XpNodeStatus } from "../../lib/project-runtime-metrics";
import {
  formatXpHourWindow,
  parseXpCellComponents,
  XP_COMPONENT_STATUS_LABELS,
  XP_STATUS_LABELS,
} from "../../lib/xp-display";
import {
  createRuntimeTouchGestureController,
  type RuntimeTouchGestureController,
} from "./runtime-cell-gesture";

interface Anchor {
  left: number;
  top: number;
  width: number;
  height: number;
}

const emptyAnchor: Anchor = { left: 0, top: 0, width: 0, height: 0 };
const cellSelector = "[data-xp-uptime-cell]";
const linkSelector = "[data-xp-uptime-link]";

interface ActiveCell {
  nodeName: string;
  startAt: string;
  status: XpNodeStatus;
  components: XpComponentStatus[];
}

function isElementTarget(target: EventTarget | null): target is Element {
  return target instanceof Element;
}

function cellsIn(grid: HTMLElement): HTMLElement[] {
  return Array.from(grid.querySelectorAll<HTMLElement>(cellSelector));
}

function cellFromTarget(target: EventTarget | null, grid: HTMLElement): HTMLElement | null {
  if (!isElementTarget(target)) return null;
  const cell = target.closest<HTMLElement>(cellSelector);
  return cell && grid.contains(cell) ? cell : null;
}

function focusTarget(cell: HTMLElement): HTMLElement {
  return cell.querySelector<HTMLElement>(linkSelector) ?? cell;
}

function setRovingTabIndex(cells: HTMLElement[], active: HTMLElement) {
  for (const cell of cells) {
    focusTarget(cell).tabIndex = cell === active ? 0 : -1;
  }
}

function cellFromCoordinates(grid: HTMLElement, clientX: number, clientY: number) {
  const bounds = grid.getBoundingClientRect();
  if (
    clientX < bounds.left ||
    clientX > bounds.right ||
    clientY < bounds.top ||
    clientY > bounds.bottom
  ) {
    return null;
  }
  let best: HTMLElement | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const cell of cellsIn(grid)) {
    const rect = cell.getBoundingClientRect();
    const horizontalGap =
      clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0;
    const verticalGap =
      clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
    const candidateDistance = horizontalGap ** 2 + verticalGap ** 2;
    if (candidateDistance === 0) return cell;
    if (candidateDistance < bestDistance) {
      best = cell;
      bestDistance = candidateDistance;
    }
  }
  if (!best) return null;
  const bestRect = best.getBoundingClientRect();
  const maxGap = Math.max(Math.max(bestRect.width, bestRect.height) * 0.75, 4);
  return Math.sqrt(bestDistance) <= maxGap ? best : null;
}

export default function XpUptimeInspector() {
  const layerRef = React.useRef<HTMLDivElement | null>(null);
  const activeIndexRef = React.useRef<number | null>(null);
  const rovingIndexRef = React.useRef(0);
  const focusedIndexRef = React.useRef<number | null>(null);
  const hoverTimer = React.useRef<number | undefined>(undefined);
  const touchGestureRef = React.useRef<RuntimeTouchGestureController | null>(null);
  const restoreFrameRef = React.useRef<number | undefined>(undefined);
  const touchClickUntil = React.useRef(0);
  const suppressClickUntil = React.useRef(0);
  const suppressContextMenuUntil = React.useRef(0);
  const [activeCell, setActiveCell] = React.useState<ActiveCell | null>(null);
  const [anchor, setAnchor] = React.useState<Anchor>(emptyAnchor);

  const clearHover = React.useCallback(() => {
    if (hoverTimer.current !== undefined) {
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = undefined;
    }
  }, []);

  const clearActiveCell = React.useCallback(() => {
    const grid = layerRef.current
      ?.closest<HTMLElement>("[data-xp-panel]")
      ?.querySelector<HTMLElement>("[data-xp-node-rows]");
    grid?.querySelectorAll<HTMLElement>(cellSelector).forEach((cell) => {
      delete cell.dataset.runtimeActive;
    });
    activeIndexRef.current = null;
    setActiveCell(null);
  }, []);

  const hide = React.useCallback(() => {
    clearHover();
    touchGestureRef.current?.cancel();
    clearActiveCell();
  }, [clearActiveCell, clearHover]);

  const setCell = React.useCallback((cell: HTMLElement, touch = false) => {
    const layer = layerRef.current;
    const grid = layer
      ?.closest<HTMLElement>("[data-xp-panel]")
      ?.querySelector<HTMLElement>("[data-xp-node-rows]");
    if (!layer || !grid) return;
    const cells = cellsIn(grid);
    const index = cells.indexOf(cell);
    if (index < 0) return;
    setRovingTabIndex(cells, cell);
    for (const candidate of cells) {
      if (candidate === cell) candidate.dataset.runtimeActive = "true";
      else delete candidate.dataset.runtimeActive;
    }
    const layerBounds = layer.getBoundingClientRect();
    const gridBounds = grid.getBoundingClientRect();
    const rect = touch ? null : cell.getBoundingClientRect();
    setAnchor(
      touch
        ? {
            left: gridBounds.left - layerBounds.left + gridBounds.width / 2 - 1,
            top: gridBounds.top - layerBounds.top,
            width: 2,
            height: 2,
          }
        : {
            left: (rect?.left ?? 0) - layerBounds.left,
            top: (rect?.top ?? 0) - layerBounds.top,
            width: rect?.width ?? 2,
            height: rect?.height ?? 2,
          }
    );
    activeIndexRef.current = index;
    rovingIndexRef.current = index;
    const status = cell.dataset.xpNodeStatus;
    setActiveCell({
      nodeName: cell.dataset.xpNodeName ?? "",
      startAt: cell.dataset.xpStartAt ?? "",
      status:
        status === "up" || status === "degraded" || status === "down" || status === "unknown"
          ? status
          : "unknown",
      components: parseXpCellComponents(cell.dataset.xpComponents),
    });
  }, []);

  React.useEffect(() => {
    const layer = layerRef.current;
    const panel = layer?.closest<HTMLElement>("[data-xp-panel]");
    const interactionRoot = panel?.closest<HTMLElement>("[data-project-runtime-panel]") ?? panel;
    const grid = panel?.querySelector<HTMLElement>("[data-xp-node-rows]");
    if (!panel || !interactionRoot || !grid) return;

    const gesture = createRuntimeTouchGestureController({
      onRecognized: (point) => {
        const cell = cellFromCoordinates(grid, point.x, point.y);
        if (cell) setCell(cell, true);
      },
    });
    touchGestureRef.current = gesture;

    const schedulePointerCell = (cell: HTMLElement, resetDelay: boolean) => {
      const index = cellsIn(grid).indexOf(cell);
      if (activeIndexRef.current === index) return;
      if (activeIndexRef.current !== null) {
        clearHover();
        setCell(cell);
        return;
      }
      if (resetDelay) clearHover();
      if (hoverTimer.current === undefined) {
        hoverTimer.current = window.setTimeout(() => {
          hoverTimer.current = undefined;
          setCell(cell);
        }, 150);
      }
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === "touch" || Date.now() < touchClickUntil.current) return;
      const cell = cellFromTarget(event.target, grid);
      if (cell) schedulePointerCell(cell, true);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch" || Date.now() < touchClickUntil.current) return;
      const direct = cellFromTarget(event.target, grid);
      if (direct) {
        schedulePointerCell(direct, false);
        return;
      }
      if (activeIndexRef.current === null) return;
      const cell = cellFromCoordinates(grid, event.clientX, event.clientY);
      if (cell) schedulePointerCell(cell, false);
    };
    const onPointerOut = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const related = isElementTarget(event.relatedTarget) ? event.relatedTarget : null;
      if (related?.closest("[data-radix-popper-content-wrapper], [data-xp-uptime-tooltip-content]"))
        return;
      if (cellFromTarget(related, grid)) return;
      if (cellFromCoordinates(grid, event.clientX, event.clientY)) return;
      hide();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch" && event.isPrimary && event.button === 0) {
        event.preventDefault();
      }
      if (event.pointerType === "mouse") {
        suppressClickUntil.current = 0;
        touchClickUntil.current = 0;
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      const cell = cellFromTarget(event.target, grid);
      if (!cell) return;
      if (Date.now() < touchClickUntil.current && !focusTarget(cell).matches(":focus-visible")) {
        return;
      }
      focusedIndexRef.current = cellsIn(grid).indexOf(cell);
      setCell(cell);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (cellFromTarget(event.relatedTarget, grid)) return;
      focusedIndexRef.current = null;
      hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      touchClickUntil.current = 0;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const cell = cellFromTarget(event.target, grid);
      if (!cell) return;
      if (event.key === "Escape") {
        event.preventDefault();
        hide();
        return;
      }
      if (event.key === " " || event.key === "Spacebar") {
        event.preventDefault();
        setCell(cell);
        return;
      }
      if (event.key === "Enter") {
        if (focusTarget(cell).matches("a[href]")) return;
        event.preventDefault();
        setCell(cell);
        return;
      }
      const row = Number(cell.dataset.xpNodeIndex);
      const hour = Number(cell.dataset.xpHourIndex);
      if (!Number.isFinite(row) || !Number.isFinite(hour)) return;
      let targetRow = row;
      let targetHour = hour;
      if (event.key === "ArrowRight") targetHour += 1;
      else if (event.key === "ArrowLeft") targetHour -= 1;
      else if (event.key === "ArrowDown") targetRow += 1;
      else if (event.key === "ArrowUp") targetRow -= 1;
      else if (event.key === "Home") targetHour = 0;
      else if (event.key === "End") targetHour = 23;
      else return;
      if (targetRow === row && targetHour === hour) return;
      const nextCell = cellsIn(grid).find(
        (candidate) =>
          Number(candidate.dataset.xpNodeIndex) === targetRow &&
          Number(candidate.dataset.xpHourIndex) === targetHour
      );
      if (!nextCell) return;
      event.preventDefault();
      setRovingTabIndex(cellsIn(grid), nextCell);
      focusTarget(nextCell).focus();
    };
    const onClick = (event: MouseEvent) => {
      const sourceCapabilities = (
        event as MouseEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } }
      ).sourceCapabilities;
      const explicitMouseClick = sourceCapabilities?.firesTouchEvents === false;
      const keyboardActivated = event.detail === 0 && !sourceCapabilities?.firesTouchEvents;
      if (explicitMouseClick) suppressClickUntil.current = 0;
      if (Date.now() < suppressClickUntil.current && !keyboardActivated) {
        suppressClickUntil.current = 0;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      suppressClickUntil.current = 0;
    };
    const onTouchStart = (event: TouchEvent) => {
      suppressClickUntil.current = 0;
      suppressContextMenuUntil.current = 0;
      touchClickUntil.current = Date.now() + 1200;
      clearHover();
      clearActiveCell();
      if (event.touches.length !== 1) {
        gesture.cancel();
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      const bounds = grid.getBoundingClientRect();
      if (
        touch.clientX < bounds.left ||
        touch.clientX > bounds.right ||
        touch.clientY < bounds.top ||
        touch.clientY > bounds.bottom
      ) {
        return;
      }
      suppressContextMenuUntil.current = Date.now() + 800;
      if (!cellFromCoordinates(grid, touch.clientX, touch.clientY)) {
        gesture.cancel();
        return;
      }
      gesture.start({
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        radius: Math.max(touch.radiusX || 0, touch.radiusY || 0),
      });
    };
    const onTouchMove = (event: TouchEvent) => {
      if (gesture.phase === "idle") return;
      const result = gesture.move(
        Array.from(event.touches, (touch) => ({
          id: touch.identifier,
          x: touch.clientX,
          y: touch.clientY,
          radius: Math.max(touch.radiusX || 0, touch.radiusY || 0),
        }))
      );
      if (result.cancelled) {
        suppressContextMenuUntil.current = 0;
        clearActiveCell();
        return;
      }
      if (result.preventDefault && event.cancelable) event.preventDefault();
      if (!result.point) return;
      const cell = cellFromCoordinates(grid, result.point.x, result.point.y);
      if (!cell) {
        clearActiveCell();
        return;
      }
      setCell(cell, true);
    };
    const onTouchEnd = () => {
      touchClickUntil.current = Date.now() + 1200;
      const recognized = gesture.end().recognized;
      if (recognized) {
        const suppressUntil = Date.now() + 1200;
        suppressContextMenuUntil.current = suppressUntil;
        suppressClickUntil.current = suppressUntil;
      } else {
        suppressContextMenuUntil.current = 0;
      }
      hide();
    };
    const onTouchCancel = () => {
      gesture.cancel();
      hide();
      suppressClickUntil.current = 0;
      suppressContextMenuUntil.current = 0;
    };
    const onContextMenu = (event: MouseEvent) => {
      if (gesture.phase !== "idle" || Date.now() < suppressContextMenuUntil.current) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onMetricsUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ panel?: HTMLElement }>).detail;
      if (detail?.panel !== interactionRoot) return;
      const focusedIndex = focusedIndexRef.current;
      const rovingIndex = rovingIndexRef.current;
      hide();
      focusedIndexRef.current = null;
      if (restoreFrameRef.current !== undefined)
        window.cancelAnimationFrame(restoreFrameRef.current);
      restoreFrameRef.current = window.requestAnimationFrame(() => {
        restoreFrameRef.current = undefined;
        const currentGrid = panel.querySelector<HTMLElement>("[data-xp-node-rows]");
        if (!currentGrid) return;
        const cells = cellsIn(currentGrid);
        const target = cells[rovingIndex] ?? cells[0];
        if (!target) return;
        setRovingTabIndex(cells, target);
        if (focusedIndex !== null) {
          focusedIndexRef.current = cells.indexOf(target);
          focusTarget(target).focus();
        }
      });
    };
    const onFallback = (event: Event) => {
      const detail = (event as CustomEvent<{ panel?: HTMLElement }>).detail;
      if (detail?.panel === interactionRoot) {
        focusedIndexRef.current = null;
        hide();
      }
    };
    const onVisibility = () => {
      if (!document.hidden) return;
      focusedIndexRef.current = null;
      hide();
    };
    const onPageHide = () => {
      focusedIndexRef.current = null;
      hide();
    };

    interactionRoot.addEventListener("pointerover", onPointerOver);
    interactionRoot.addEventListener("pointermove", onPointerMove);
    interactionRoot.addEventListener("pointerout", onPointerOut);
    grid.addEventListener("pointerdown", onPointerDown);
    grid.addEventListener("focusin", onFocusIn);
    grid.addEventListener("focusout", onFocusOut);
    grid.addEventListener("keydown", onKeyDown);
    interactionRoot.addEventListener("click", onClick, { capture: true });
    interactionRoot.addEventListener("touchstart", onTouchStart, {
      capture: true,
      passive: true,
    });
    interactionRoot.addEventListener("touchmove", onTouchMove, {
      capture: true,
      passive: false,
    });
    interactionRoot.addEventListener("touchend", onTouchEnd, { capture: true, passive: true });
    interactionRoot.addEventListener("touchcancel", onTouchCancel, {
      capture: true,
      passive: true,
    });
    interactionRoot.addEventListener("contextmenu", onContextMenu, { capture: true });
    window.addEventListener("project-runtime-metrics-updated", onMetricsUpdated);
    window.addEventListener("project-runtime-metrics-fallback", onFallback);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("astro:before-swap", onPageHide);

    return () => {
      interactionRoot.removeEventListener("pointerover", onPointerOver);
      interactionRoot.removeEventListener("pointermove", onPointerMove);
      interactionRoot.removeEventListener("pointerout", onPointerOut);
      grid.removeEventListener("pointerdown", onPointerDown);
      grid.removeEventListener("focusin", onFocusIn);
      grid.removeEventListener("focusout", onFocusOut);
      grid.removeEventListener("keydown", onKeyDown);
      interactionRoot.removeEventListener("click", onClick, { capture: true });
      interactionRoot.removeEventListener("touchstart", onTouchStart, { capture: true });
      interactionRoot.removeEventListener("touchmove", onTouchMove, { capture: true });
      interactionRoot.removeEventListener("touchend", onTouchEnd, { capture: true });
      interactionRoot.removeEventListener("touchcancel", onTouchCancel, { capture: true });
      interactionRoot.removeEventListener("contextmenu", onContextMenu, { capture: true });
      window.removeEventListener("project-runtime-metrics-updated", onMetricsUpdated);
      window.removeEventListener("project-runtime-metrics-fallback", onFallback);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("astro:before-swap", onPageHide);
      if (restoreFrameRef.current !== undefined) {
        window.cancelAnimationFrame(restoreFrameRef.current);
        restoreFrameRef.current = undefined;
      }
      if (touchGestureRef.current === gesture) touchGestureRef.current = null;
      gesture.cancel();
      clearHover();
      if (layerRef.current) clearActiveCell();
    };
  }, [clearActiveCell, clearHover, hide, setCell]);

  const activeTime = activeCell ? formatXpHourWindow(activeCell.startAt) : null;

  return (
    <div className="xp-inspection-layer" ref={layerRef}>
      <TooltipProvider delayDuration={150} skipDelayDuration={100}>
        <Tooltip
          open={activeCell !== null}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) hide();
          }}
        >
          <TooltipTrigger asChild>
            <span
              aria-hidden="true"
              className="xp-tooltip-anchor"
              style={{
                left: `${anchor.left}px`,
                top: `${anchor.top}px`,
                width: `${anchor.width}px`,
                height: `${anchor.height}px`,
              }}
            />
          </TooltipTrigger>
          <TooltipContent
            side="top"
            align="center"
            sideOffset={8}
            className="overflow-hidden p-0"
            data-xp-uptime-tooltip-content=""
            onPointerLeave={(event) => {
              const related = isElementTarget(event.relatedTarget) ? event.relatedTarget : null;
              if (
                related?.closest(
                  "[data-xp-panel], [data-radix-popper-content-wrapper], [data-xp-uptime-tooltip-content]"
                )
              ) {
                return;
              }
              hide();
            }}
          >
            {activeCell ? (
              <div className="xp-uptime-tooltip">
                <div className="xp-uptime-tooltip-head">
                  <span className="xp-uptime-tooltip-node">{activeCell.nodeName}</span>
                  {activeTime ? (
                    <span className="xp-uptime-tooltip-time">
                      <span className="xp-uptime-tooltip-time-row">
                        {activeTime.local}{" "}
                        <span className="xp-uptime-tooltip-zone">{activeTime.localZone}</span>
                      </span>
                      <span className="xp-uptime-tooltip-time-row">
                        {activeTime.utc} <span className="xp-uptime-tooltip-zone">UTC</span>
                      </span>
                    </span>
                  ) : null}
                </div>
                <ul className="xp-uptime-tooltip-components" aria-label="组件状态">
                  {activeCell.components.length > 0 ? (
                    activeCell.components.map((component) => (
                      <li key={component.name} data-status={component.status}>
                        <span className="xp-uptime-tooltip-component">{component.name}</span>
                        <span className="xp-uptime-tooltip-status">
                          {XP_COMPONENT_STATUS_LABELS[component.status]}
                        </span>
                      </li>
                    ))
                  ) : (
                    <li data-status={activeCell.status}>
                      <span className="xp-uptime-tooltip-component">节点状态</span>
                      <span className="xp-uptime-tooltip-status">
                        {XP_STATUS_LABELS[activeCell.status]}
                      </span>
                    </li>
                  )}
                </ul>
              </div>
            ) : null}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );
}
