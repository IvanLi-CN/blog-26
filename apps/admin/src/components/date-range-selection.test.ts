import { describe, expect, test } from "bun:test";
import {
  type DateRangeValue,
  localDayBounds,
  resolveDateRangeSelection,
} from "./date-range-selection";

const day = (year: number, monthIndex: number, dayOfMonth: number): DateRangeValue =>
  localDayBounds(year, monthIndex, dayOfMonth);

describe("date range selection", () => {
  test("pins a single day on the first pick", () => {
    const picked = resolveDateRangeSelection(null, day(2026, 11, 10));
    expect(picked).toEqual(day(2026, 11, 10));
    if (!picked) throw new Error("expected a range");
    expect(new Date(picked.end).getHours()).toBe(23);
  });

  test("extends forward to the picked day", () => {
    const extended = resolveDateRangeSelection(day(2026, 11, 10), day(2026, 11, 14));
    expect(extended).toEqual({ start: day(2026, 11, 10).start, end: day(2026, 11, 14).end });
  });

  test("keeps the end day inclusive when the second pick is earlier", () => {
    // A backwards pick used to clamp the end edge to midnight of that day, which
    // dropped every revision created on the last day of the range.
    const extended = resolveDateRangeSelection(day(2026, 11, 10), day(2026, 11, 3));
    expect(extended).toEqual({ start: day(2026, 11, 3).start, end: day(2026, 11, 10).end });
  });

  test("clears the range when the pinned day is picked again", () => {
    expect(resolveDateRangeSelection(day(2026, 11, 10), day(2026, 11, 10))).toBeNull();
  });

  test("starts over from an existing multi-day range", () => {
    const current: DateRangeValue = { start: day(2026, 11, 1).start, end: day(2026, 11, 5).end };
    expect(resolveDateRangeSelection(current, day(2026, 11, 20))).toEqual(day(2026, 11, 20));
  });
});
