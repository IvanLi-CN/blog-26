import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button, Popover, PopoverContent, PopoverTrigger } from "~/components/ui";

import {
  type DateRangeValue,
  localDayBounds,
  localDayKey,
  resolveDateRangeSelection,
  startOfLocalDay,
} from "./date-range-selection";

export type { DateRangeValue } from "./date-range-selection";

const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];
/** Half-height end spacers let the first and last wheel item sit centered. */
const RAIL_SPACER = "block h-[3.4375rem] lg:h-[3.9375rem]";
const MONTH_OPTIONS = Array.from({ length: 12 }, (_, index) => ({
  value: String(index),
  label: `${index + 1}月`,
}));
const MONTH_VALUES = MONTH_OPTIONS.map((option) => Number(option.value));

function formatShortDay(ms: number): string {
  const date = new Date(ms);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}/${month}/${day}`;
}

/** Local calendar day key, matching the day activity the API reports. */
/** Monday-first month grid; `day: null` pads the cells before and after the month. */
function monthGrid(year: number, month: number): Array<{ key: string; day: number | null }> {
  const leading = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: Array<{ key: string; day: number | null }> = [];
  for (let slot = 0; slot < leading; slot += 1) cells.push({ key: `lead-${slot}`, day: null });
  for (let day = 1; day <= daysInMonth; day += 1) cells.push({ key: `day-${day}`, day });
  for (let slot = 0; cells.length % 7 !== 0; slot += 1)
    cells.push({ key: `trail-${slot}`, day: null });
  return cells;
}

/** Selectable years stay near the current one while keeping the shown month valid. */
function yearOptions(year: number, value: DateRangeValue | null): number[] {
  const currentYear = new Date().getFullYear();
  const years = new Set<number>();
  for (let offset = -4; offset <= 0; offset += 1) years.add(currentYear + offset);
  years.add(year);
  if (value) {
    years.add(new Date(value.start).getFullYear());
    years.add(new Date(value.end).getFullYear());
  }
  return [...years].sort((left, right) => left - right);
}

/** Centers one wheel item inside its rail without touching any other scroll container. */
function centerItem(rail: HTMLElement | null, item: HTMLElement | null) {
  if (!rail || !item) return;
  rail.scrollTop = item.offsetTop - rail.clientHeight / 2 + item.offsetHeight / 2;
}

/** Centers a wheel rail on its active item so the selection is visible on open. */
function centerActive(rail: HTMLElement | null) {
  centerItem(rail, rail?.querySelector<HTMLElement>('[data-active="true"]') ?? null);
}

/**
 * Moves a wheel rail with the arrow keys.
 *
 * Only the active item is a tab stop, so Tab leaves the rail instead of walking
 * every year or month; the picked item takes focus and stays centered.
 */
function railKeyDown(
  event: KeyboardEvent<HTMLFieldSetElement>,
  items: number[],
  current: number,
  onPick: (next: number) => void
) {
  const index = items.indexOf(current);
  const last = items.length - 1;
  let next: number | undefined;
  if (event.key === "ArrowDown") next = items[Math.min(index + 1, last)];
  else if (event.key === "ArrowUp") next = items[Math.max(index - 1, 0)];
  else if (event.key === "Home") next = items[0];
  else if (event.key === "End") next = items[last];
  if (next === undefined) return;
  event.preventDefault();
  if (next === current) return;
  const rail = event.currentTarget;
  onPick(next);
  const target = rail.querySelectorAll<HTMLElement>("button")[items.indexOf(next)] ?? null;
  target?.focus({ preventScroll: true });
  centerItem(rail, target);
}

/**
 * Single-month range picker for admin filters.
 *
 * The first click pins one day as both edges; a second click on another day moves
 * the far edge; clicking the pinned day again clears the range. Every click is
 * reported immediately so callers must not debounce it.
 */
export function DateRangePicker({
  value,
  onChange,
  placeholder = "全部时间",
  ariaLabel = "时间范围",
  className,
  dayCounts,
  onMonthChange,
}: {
  value: DateRangeValue | null;
  onChange: (value: DateRangeValue | null) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  /** Revisions per local `YYYY-MM-DD`; a marked day also announces its count. */
  dayCounts?: Record<string, number>;
  /** Reports the visible month so the caller can load that month's activity. */
  onMonthChange?: (year: number, monthIndex: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => {
    const base = new Date(value ? value.start : Date.now());
    return { year: base.getFullYear(), month: base.getMonth() };
  });
  const [focusDay, setFocusDay] = useState(() =>
    new Date(value ? value.start : Date.now()).getDate()
  );
  const todayStart = startOfLocalDay(new Date());
  const startDay = value ? startOfLocalDay(new Date(value.start)) : null;
  const endDay = value ? startOfLocalDay(new Date(value.end)) : null;
  const yearRail = useRef<HTMLFieldSetElement>(null);
  const monthRail = useRef<HTMLFieldSetElement>(null);
  const gridRef = useRef<HTMLFieldSetElement>(null);
  const pendingFocusDay = useRef<number | null>(null);
  const years = yearOptions(view.year, value);

  // The callback may be a new closure on every render; only the month reports.
  const monthChange = useRef(onMonthChange);
  useEffect(() => {
    monthChange.current = onMonthChange;
  }, [onMonthChange]);
  useEffect(() => {
    monthChange.current?.(view.year, view.month);
  }, [view.year, view.month]);

  /** Restores focus after the grid re-renders for a new month. */
  useEffect(() => {
    const day = pendingFocusDay.current;
    if (day === null) return;
    pendingFocusDay.current = null;
    gridRef.current
      ?.querySelector<HTMLElement>(`[data-day="${day}"]`)
      ?.focus({ preventScroll: true });
    // Keyboard navigation can leave the month behind; keep the active rail entries visible.
    centerActive(yearRail.current);
    centerActive(monthRail.current);
  });

  // A range chosen outside this popover still scrolls the calendar to its start.
  const valueStart = value ? value.start : null;
  useEffect(() => {
    if (valueStart === null) return;
    const base = new Date(valueStart);
    setView((current) =>
      current.year === base.getFullYear() && current.month === base.getMonth()
        ? current
        : { year: base.getFullYear(), month: base.getMonth() }
    );
  }, [valueStart]);

  function selectDay(day: number) {
    onChange(resolveDateRangeSelection(value, localDayBounds(view.year, view.month, day)));
  }

  const rangeLabel = value
    ? startDay === endDay
      ? formatShortDay(value.start)
      : `${formatShortDay(value.start)} – ${formatShortDay(value.end)}`
    : null;

  const cells = monthGrid(view.year, view.month);
  const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();
  const focusedDay = Math.min(focusDay, daysInMonth);
  /** Whether the grid cell at `index` is a real day inside the selected range. */
  const inRangeAt = (index: number) => {
    const cell = cells[index];
    if (!cell || cell.day === null || startDay === null || endDay === null) return false;
    const dayStart = new Date(view.year, view.month, cell.day).getTime();
    return dayStart >= startDay && dayStart <= endDay;
  };

  /** Arrow keys rove one day focus across weeks and month boundaries. */
  function gridKeyDown(event: KeyboardEvent<HTMLFieldSetElement>) {
    const anchorDay = Number(
      gridRef.current?.querySelector<HTMLElement>("button[data-day]:focus")?.dataset.day ??
        focusedDay
    );
    const current = new Date(view.year, view.month, anchorDay);
    const weekday = (current.getDay() + 6) % 7;
    const shift = (days: number) =>
      new Date(current.getFullYear(), current.getMonth(), current.getDate() + days);
    const clampToMonth = (offset: number) =>
      new Date(
        view.year,
        view.month + offset,
        Math.min(anchorDay, new Date(view.year, view.month + offset + 1, 0).getDate())
      );
    let target: Date;
    if (event.key === "ArrowLeft") target = shift(-1);
    else if (event.key === "ArrowRight") target = shift(1);
    else if (event.key === "ArrowUp") target = shift(-7);
    else if (event.key === "ArrowDown") target = shift(7);
    else if (event.key === "Home") target = shift(-weekday);
    else if (event.key === "End") target = shift(6 - weekday);
    else if (event.key === "PageUp") target = clampToMonth(-1);
    else if (event.key === "PageDown") target = clampToMonth(1);
    else return;
    event.preventDefault();
    pendingFocusDay.current = target.getDate();
    setFocusDay(target.getDate());
    setView({ year: target.getFullYear(), month: target.getMonth() });
  }

  /** Steps the visible month; the rails are desktop-only, this header is not. */
  function shiftMonth(offset: number) {
    const next = new Date(view.year, view.month + offset, 1);
    const daysInNextMonth = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    setFocusDay((current) => Math.min(current, daysInNextMonth));
    setView({ year: next.getFullYear(), month: next.getMonth() });
  }

  // The trigger's visible text carries the value, so its name repeats it: a bare
  // `aria-label` would hide the selected range from screen readers.
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          const base = new Date(value ? value.start : Date.now());
          setView({ year: base.getFullYear(), month: base.getMonth() });
          setFocusDay(base.getDate());
        }
        setOpen(nextOpen);
      }}
    >
      <PopoverTrigger asChild>
        {/* The visible text carries the value, so the name must repeat it:
            a bare `aria-label` would hide the selected range from screen readers. */}
        <Button
          variant="field"
          aria-label={`${ariaLabel}：${rangeLabel ?? placeholder}`}
          className={className}
        >
          <span className={cn("truncate", rangeLabel === null && "text-muted-foreground")}>
            {rangeLabel ?? placeholder}
          </span>
          <ChevronDown className="size-4 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="w-[24rem] max-w-[calc(100vw-1rem)]"
        onOpenAutoFocus={() => {
          requestAnimationFrame(() => {
            centerActive(yearRail.current);
            centerActive(monthRail.current);
          });
        }}
      >
        <div className="grid grid-cols-1 items-start gap-2 lg:grid-cols-[2.75rem_2.5rem_1fr]">
          <fieldset
            ref={yearRail}
            aria-label="年份"
            onKeyDown={(event) =>
              railKeyDown(event, years, view.year, (year) =>
                setView((current) => ({ ...current, year }))
              )
            }
            className="relative hidden h-[9.625rem] min-w-0 snap-y snap-proximity overflow-y-auto [scrollbar-width:none] lg:block [&::-webkit-scrollbar]:hidden"
          >
            <span aria-hidden className={RAIL_SPACER} />
            {years.map((year) => (
              <Button
                key={year}
                variant="bare"
                size="sm"
                data-active={year === view.year}
                aria-pressed={year === view.year}
                tabIndex={year === view.year ? 0 : -1}
                onClick={() => setView((current) => ({ ...current, year }))}
                className={cn(
                  "w-full snap-start justify-center rounded-lg px-0 text-xs tabular-nums ring-inset focus-visible:ring-offset-0",
                  year === view.year && "bg-primary/12 font-medium text-foreground"
                )}
              >
                {year}
              </Button>
            ))}
            <span aria-hidden className={RAIL_SPACER} />
          </fieldset>
          <fieldset
            ref={monthRail}
            aria-label="月份"
            onKeyDown={(event) =>
              railKeyDown(event, MONTH_VALUES, view.month, (month) =>
                setView((current) => ({ ...current, month }))
              )
            }
            className="relative hidden h-[9.625rem] min-w-0 snap-y snap-proximity overflow-y-auto [scrollbar-width:none] lg:block [&::-webkit-scrollbar]:hidden"
          >
            <span aria-hidden className={RAIL_SPACER} />
            {MONTH_OPTIONS.map((option) => (
              <Button
                key={option.value}
                variant="bare"
                size="sm"
                data-active={Number(option.value) === view.month}
                aria-pressed={Number(option.value) === view.month}
                tabIndex={Number(option.value) === view.month ? 0 : -1}
                onClick={() => setView((current) => ({ ...current, month: Number(option.value) }))}
                className={cn(
                  "w-full snap-start justify-center rounded-lg px-0 text-xs tabular-nums ring-inset focus-visible:ring-offset-0",
                  Number(option.value) === view.month && "bg-primary/12 font-medium text-foreground"
                )}
              >
                {option.label}
              </Button>
            ))}
            <span aria-hidden className={RAIL_SPACER} />
          </fieldset>
          <fieldset
            ref={gridRef}
            aria-label="日期"
            onKeyDown={gridKeyDown}
            className="min-w-0 space-y-1"
          >
            {/* The rails are desktop-only; phones step months from this header. */}
            <div className="flex items-center justify-between gap-2 lg:hidden">
              <Button
                variant="ghost"
                size="icon"
                aria-label="上个月"
                onClick={() => shiftMonth(-1)}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span className="text-sm font-medium tabular-nums">
                {view.year}年{view.month + 1}月
              </span>
              <Button variant="ghost" size="icon" aria-label="下个月" onClick={() => shiftMonth(1)}>
                <ChevronRight className="size-4" />
              </Button>
            </div>
            <div className="grid grid-cols-7 text-center text-xs text-muted-foreground">
              {WEEKDAY_LABELS.map((label) => (
                <span key={label} className="py-0.5">
                  {label}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-y-1">
              {cells.map(({ key, day }, index) => {
                if (day === null) return <span key={key} />;
                const dayStart = new Date(view.year, view.month, day).getTime();
                const isRangeStart = startDay === dayStart;
                const isRangeEnd = endDay === dayStart;
                const isEdge = isRangeStart || isRangeEnd;
                const inRange = inRangeAt(index);
                const count = dayCounts?.[localDayKey(new Date(dayStart))] ?? 0;
                // Edges and a day's activity are announced, never colour alone.
                const accessibleName = `${view.year}年${view.month + 1}月${day}日${
                  count > 0 ? `，${count} 条修订` : ""
                }${isEdge ? "，范围端点" : inRange ? "，范围内" : ""}`;
                return (
                  <div key={key} className="relative">
                    {inRange ? (
                      <span
                        aria-hidden
                        className={cn(
                          "pointer-events-none absolute inset-y-0 bg-primary/12",
                          isRangeStart ? "left-1/2" : "left-0",
                          isRangeEnd ? "right-1/2" : "right-0"
                        )}
                      />
                    ) : null}
                    <Button
                      variant="bare"
                      size="sm"
                      data-day={day}
                      tabIndex={day === focusedDay ? 0 : -1}
                      aria-label={accessibleName}
                      aria-current={dayStart === todayStart ? "date" : undefined}
                      aria-pressed={inRange}
                      onClick={() => selectDay(day)}
                      onFocus={() => setFocusDay(day)}
                      className="group relative w-full min-w-11 rounded-full px-0 text-sm tabular-nums hover:bg-transparent focus-visible:ring-0 focus-visible:ring-offset-0 active:scale-100"
                    >
                      <span
                        className={cn(
                          "relative grid size-7 shrink-0 place-items-center rounded-full group-focus-visible:ring-2 group-focus-visible:ring-ring/60",
                          inRange && !isEdge && "text-foreground",
                          isEdge && "bg-primary font-medium text-primary-foreground",
                          !inRange && "hover:bg-muted/60",
                          inRange && !isEdge && "hover:bg-primary/16",
                          dayStart === todayStart && !isEdge && "ring-1 ring-primary/40"
                        )}
                      >
                        {day}
                        {count > 0 ? (
                          <span
                            aria-hidden
                            className={cn(
                              "absolute -bottom-0.5 size-1 rounded-full",
                              isEdge ? "bg-primary-foreground" : "bg-primary"
                            )}
                          />
                        ) : null}
                      </span>
                    </Button>
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>
      </PopoverContent>
    </Popover>
  );
}
