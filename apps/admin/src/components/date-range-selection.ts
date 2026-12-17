/**
 * Day maths for the admin range picker.
 *
 * Kept apart from the component so the selection state machine can be tested
 * without a DOM, and so the picker and its callers share one definition of a day.
 */

/** Inclusive day range; both edges are whole local days. */
export interface DateRangeValue {
  /** Range start at 00:00 of the selected day. */
  start: number;
  /** Range end at 23:59:59.999 of the selected day. */
  end: number;
}

export function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function endOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999).getTime();
}

/** Local calendar day key, matching the day activity the API reports. */
export function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Both edges of one local calendar day. */
export function localDayBounds(year: number, monthIndex: number, day: number): DateRangeValue {
  return {
    start: new Date(year, monthIndex, day).getTime(),
    end: new Date(year, monthIndex, day, 23, 59, 59, 999).getTime(),
  };
}

/**
 * Range state machine for one click.
 *
 * A pinned single day extends to the picked day; picking the pinned day clears the
 * range; an existing multi-day range starts over. Clamping on the raw edges keeps
 * the far day inclusive whichever direction the second click goes — clamping on the
 * day start would truncate a backwards pick to midnight and drop that day's rows.
 */
export function resolveDateRangeSelection(
  current: DateRangeValue | null,
  picked: DateRangeValue
): DateRangeValue | null {
  if (!current) return picked;
  const currentStart = startOfLocalDay(new Date(current.start));
  const currentEnd = startOfLocalDay(new Date(current.end));
  if (currentStart !== currentEnd) return picked;
  if (currentStart === startOfLocalDay(new Date(picked.start))) return null;
  return {
    start: Math.min(currentStart, picked.start),
    end: Math.max(endOfLocalDay(new Date(current.end)), picked.end),
  };
}
