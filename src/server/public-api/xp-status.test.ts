import { afterEach, describe, expect, test } from "bun:test";
import { loadXpStatus } from "./xp-status";

const NOW = new Date("2026-12-18T12:34:00Z");
const WINDOW_END = Math.floor(NOW.getTime() / 300_000) * 300_000;

interface FakeSeries {
  metric: Record<string, string>;
  value: [number, string];
}

function sample(metric: Record<string, string>, value: string): FakeSeries {
  return { metric, value: [WINDOW_END / 1000, value] };
}

function uptimeSeries(node: string, offset: number, code: number): FakeSeries {
  return sample(
    { __name__: "xp_public_node_uptime_hour", node_name: node, hour_offset: String(offset) },
    String(code)
  );
}

function componentSeries(
  node: string,
  offset: number,
  component: string,
  code: number
): FakeSeries {
  return sample(
    {
      __name__: "xp_public_node_component_hour",
      node_name: node,
      hour_offset: String(offset),
      component,
    },
    String(code)
  );
}

function fakeFetch(
  series: Record<string, FakeSeries[]>,
  calls: string[] = [],
  extraUp: FakeSeries[] = []
) {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    const query = decodeURIComponent(new URLSearchParams(body).get("query") ?? "");
    calls.push(query);
    const result = query.startsWith("up{")
      ? [
          sample({ __name__: "up", node_name: "101" }, "1"),
          sample({ __name__: "up", node_name: "us2" }, "1"),
          ...extraUp,
        ]
      : query.includes("xp_public_node_order")
        ? [
            sample({ __name__: "xp_public_node_order", node_name: "101" }, "1"),
            sample({ __name__: "xp_public_node_order", node_name: "us2" }, "3"),
          ]
        : query.includes("xp_public_window_end_seconds")
          ? [sample({ __name__: "xp_public_window_end_seconds" }, String(WINDOW_END / 1000))]
          : query.includes("xp_public_node_uptime_hour")
            ? series.uptime
            : query.includes("xp_public_node_component_hour")
              ? series.components
              : query.includes("xp_public_traffic_hour_bytes")
                ? series.trafficBytes
                : series.trafficComplete;
    return new Response(
      JSON.stringify({
        status: "success",
        data: { resultType: "vector", result },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as typeof fetch;
}

function fullSeries() {
  const uptime: FakeSeries[] = [];
  const components: FakeSeries[] = [];
  const trafficBytes: FakeSeries[] = [];
  const trafficComplete: FakeSeries[] = [];
  for (const node of ["101", "us2"] as const) {
    for (let offset = 0; offset < 24; offset += 1) {
      uptime.push(uptimeSeries(node, offset, offset === 7 && node === "us2" ? 2 : 1));
      if (offset === 7 && node === "us2") {
        components.push(componentSeries(node, offset, "xp", 1));
        components.push(componentSeries(node, offset, "xp_proxy", 2));
        components.push(componentSeries(node, offset, "cloudflared", 1));
      } else {
        components.push(componentSeries(node, offset, "xp", 1));
      }
      const bytes = node === "101" ? 100 : 50;
      trafficBytes.push(
        sample(
          {
            __name__: "xp_public_traffic_hour_bytes",
            node_name: node,
            hour_offset: String(offset),
          },
          String(bytes)
        )
      );
      trafficComplete.push(
        sample(
          {
            __name__: "xp_public_traffic_hour_complete",
            node_name: node,
            hour_offset: String(offset),
          },
          offset === 8 ? "0" : "1"
        )
      );
    }
  }
  return { uptime, components, trafficBytes, trafficComplete };
}

afterEach(() => {
  delete process.env.XP_STATUS_PROMETHEUS_URL;
});

describe("XP status relay", () => {
  test("maps Prometheus hour series into the existing card contract", async () => {
    const calls: string[] = [];
    const payload = await loadXpStatus({
      fetchImpl: fakeFetch(fullSeries(), calls),
      now: NOW,
      prometheusUrl: "http://prometheus.test",
    });

    expect(payload).not.toBeNull();
    if (!payload) return;
    expect(payload.kind).toBe("xp");
    expect(payload.observed_at).toBe(new Date(WINDOW_END).toISOString());
    expect(payload.nodes.map((node) => node.name)).toEqual(["101", "us2"]);
    expect(payload.nodes[0]?.uptime_24h).toHaveLength(24);
    expect(payload.nodes[0]?.uptime_24h.every((status) => status === "up")).toBe(true);
    expect(payload.nodes[1]?.uptime_24h[7]).toBe("degraded");
    expect(payload.nodes[1]?.components_24h[7]).toEqual([
      { name: "xp", status: "up" },
      { name: "xp_proxy", status: "degraded" },
      { name: "cloudflared", status: "up" },
    ]);
    expect(payload.traffic_24h).toHaveLength(24);
    expect(payload.traffic_24h[7]?.total_bytes).toBe(150);
    expect(payload.traffic_24h[7]?.complete).toBe(true);
    expect(payload.traffic_24h[8]?.total_bytes).toBe(150);
    expect(payload.traffic_24h[8]?.complete).toBe(false);
    expect(payload.traffic_24h[23]?.start_at).toBe(new Date(WINDOW_END - 3_600_000).toISOString());
    expect(calls).toHaveLength(7);
    expect(calls.every((query) => query.includes('job="xp"'))).toBe(true);
  });

  test("treats a stale exporter window as unavailable", async () => {
    const now = new Date(WINDOW_END + 11 * 60_000);
    expect(
      await loadXpStatus({
        fetchImpl: fakeFetch(fullSeries()),
        now,
        prometheusUrl: "http://prometheus.test",
      })
    ).toBeNull();
  });

  test("omits bytes when every node is missing and keeps null traffic", async () => {
    const base = fullSeries();
    const payload = await loadXpStatus({
      fetchImpl: fakeFetch({
        ...base,
        trafficBytes: [],
        trafficComplete: base.trafficComplete.map((series) => sample(series.metric, "0")),
      }),
      now: NOW,
      prometheusUrl: "http://prometheus.test",
    });
    expect(payload?.traffic_24h[7]).toEqual({
      start_at: new Date(WINDOW_END - 17 * 3_600_000).toISOString(),
      total_bytes: null,
      complete: false,
    });
  });

  test("keeps a down target in the node roster with unknown hours", async () => {
    const payload = await loadXpStatus({
      fetchImpl: fakeFetch(fullSeries(), [], [sample({ __name__: "up", node_name: "us4" }, "0")]),
      now: NOW,
      prometheusUrl: "http://prometheus.test",
    });
    expect(payload?.nodes.map((node) => node.name)).toEqual(["101", "us2", "us4"]);
    expect(payload?.nodes[2]?.uptime_24h.every((status) => status === "unknown")).toBe(true);
    expect(payload?.traffic_24h[7]?.complete).toBe(false);
  });

  test("returns null without a configured Prometheus source", async () => {
    expect(await loadXpStatus({ now: NOW })).toBeNull();
  });
});
