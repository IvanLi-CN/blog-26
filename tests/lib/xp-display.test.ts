import { describe, expect, test } from "bun:test";
import {
  formatXpHourWindow,
  parseXpCellComponents,
  XP_SSR_TIME_OPTIONS,
  xpPeakIndex,
  xpTrafficSummary,
  xpUptimeCellLabel,
} from "../../site/lib/xp-display";

const SHANGHAI = { locale: "zh-CN", timeZone: "Asia/Shanghai" } as const;
const compactRange = (value: string) => value.replace(/\s*–\s*/g, "–");

describe("XP uptime cell labels", () => {
  test("formats the hour in the browser timezone and UTC using locale range format", () => {
    const shanghai = formatXpHourWindow("2026-12-18T07:30:00Z", SHANGHAI);
    expect(compactRange(shanghai.local)).toBe("2026/12/18 15:30–16:30");
    expect(compactRange(shanghai.utc)).toBe("2026/12/18 07:30–08:30");
    expect(shanghai.localZone).toBe("Asia/Shanghai");
    const rollover = formatXpHourWindow("2026-12-18T15:30:00Z", SHANGHAI);
    expect(compactRange(rollover.local)).toBe("2026/12/18 23:30–2026/12/19 00:30");
    expect(compactRange(rollover.utc)).toBe("2026/12/18 15:30–16:30");
    expect(rollover.localZone).toBe("Asia/Shanghai");
    expect(formatXpHourWindow("not-a-date", SHANGHAI)).toEqual({
      local: "not-a-date",
      utc: "not-a-date",
      localZone: "Asia/Shanghai",
    });
    expect(formatXpHourWindow("", SHANGHAI)).toEqual({
      local: "时间未知",
      utc: "时间未知",
      localZone: "Asia/Shanghai",
    });
  });

  test("describes component statuses directly and falls back to node status", () => {
    expect(
      compactRange(
        xpUptimeCellLabel(
          "101",
          "2026-12-18T07:00:00Z",
          "up",
          [
            { name: "xp", status: "up" },
            { name: "xray", status: "up" },
          ],
          SHANGHAI
        )
      )
    ).toBe(
      "101 · 2026/12/18 15:00–16:00 Asia/Shanghai / 2026/12/18 07:00–08:00 UTC · xp 正常，xray 正常"
    );
    expect(
      compactRange(
        xpUptimeCellLabel(
          "us2",
          "2026-12-18T07:00:00Z",
          "degraded",
          [
            { name: "xp", status: "up" },
            { name: "xp_proxy", status: "degraded" },
            { name: "cloudflared", status: "up" },
          ],
          SHANGHAI
        )
      )
    ).toBe(
      "us2 · 2026/12/18 15:00–16:00 Asia/Shanghai / 2026/12/18 07:00–08:00 UTC · xp 正常，xp_proxy 降级，cloudflared 正常"
    );
    expect(
      compactRange(xpUptimeCellLabel("us-shlii", "2026-12-18T07:00:00Z", "unknown", [], SHANGHAI))
    ).toBe(
      "us-shlii · 2026/12/18 15:00–16:00 Asia/Shanghai / 2026/12/18 07:00–08:00 UTC · 节点状态 无数据"
    );
  });

  test("only accepts known component names and statuses from cell data", () => {
    expect(
      parseXpCellComponents(
        JSON.stringify([
          { name: "xp", status: "up" },
          { name: "canary", status: "up" },
          { name: "xray", status: "healthy" },
          { name: "cloudflared", status: "down" },
        ])
      )
    ).toEqual([
      { name: "xp", status: "up" },
      { name: "cloudflared", status: "down" },
    ]);
    expect(parseXpCellComponents("not json")).toEqual([]);
    expect(parseXpCellComponents(undefined)).toEqual([]);
  });

  test("renders UTC-only SSR labels and treats all-zero traffic as a peak", () => {
    const ssr = formatXpHourWindow("2026-12-18T07:00:00Z", XP_SSR_TIME_OPTIONS);
    expect(ssr.localZone).toBe("UTC");
    const ssrLabel = xpUptimeCellLabel(
      "101",
      "2026-12-18T07:00:00Z",
      "up",
      [{ name: "xp", status: "up" }],
      XP_SSR_TIME_OPTIONS
    );
    expect(ssrLabel.split("UTC")).toHaveLength(2);
    const zeroTraffic = Array.from({ length: 24 }, (_, index) => ({
      startAt: new Date(Date.UTC(2026, 11, 18, index)).toISOString(),
      totalBytes: 0,
      complete: true,
    }));
    expect(xpPeakIndex(zeroTraffic)).toBe(0);
    expect(xpTrafficSummary(zeroTraffic, SHANGHAI)).toContain("峰值 0 GiB");
  });
});
