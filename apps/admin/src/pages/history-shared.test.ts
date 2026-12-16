import { describe, expect, test } from "bun:test";
import { normalizeHistorySearch } from "./history-shared";

describe("history search normalization", () => {
  test("drops fractional timestamps the API would reject", () => {
    expect(normalizeHistorySearch({ from: 0.5, to: 1.5 })).toEqual({});
    expect(normalizeHistorySearch({ from: "0.5", to: "1000" })).toEqual({});
  });

  test("keeps a whole-millisecond window and trims the slug", () => {
    expect(normalizeHistorySearch({ from: "1000", to: 2000, slug: "  hooks  " })).toEqual({
      from: 1000,
      to: 2000,
      slug: "hooks",
    });
  });

  test("drops an inverted window and unknown enum values", () => {
    expect(normalizeHistorySearch({ from: 2000, to: 1000 })).toEqual({});
    expect(normalizeHistorySearch({ domain: "nope", changeKind: "nope" })).toEqual({});
  });
});
