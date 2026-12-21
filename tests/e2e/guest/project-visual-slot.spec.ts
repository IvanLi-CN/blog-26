import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { projectRuntimeMetricsBySlug } from "../../../site/lib/project-runtime-metrics";
import { formatRuntimeValue } from "../../../site/lib/runtime-format";

const sourceBaseUrl = "https://metrics.example.test";
const sourceEnvNames = [
  "PUBLIC_TOKEN_NE_METRICS_BASE_URL",
  "PUBLIC_TAVILY_HIKARI_METRICS_BASE_URL",
  "PUBLIC_OCTO_RILL_METRICS_BASE_URL",
  "PUBLIC_AGENT_VM_METRICS_BASE_URL",
] as const;

type Theme = "light" | "dark";
type ResponseMode = "valid" | "error" | "invalid";
type AgentVmMode = "available" | "degraded" | "empty" | "capacity" | ResponseMode;

interface RouteOptions {
  getOctoCount?: () => number;
  getOctoMode?: () => ResponseMode;
  getHikariMode?: () => ResponseMode;
  getAgentVmMode?: () => AgentVmMode;
  getAgentVmNowMs?: () => number;
  installClock?: boolean;
  onRequest?: (slug: string) => void;
}

function octoPayload(repositoryCount: number) {
  const metrics = projectRuntimeMetricsBySlug["octo-rill"];
  return {
    deduplicatedRepositories: {
      value: repositoryCount,
      trend: Array.from({ length: 12 }, () => repositoryCount),
    },
    pressure: {
      value: metrics.pressure.value,
      trend: metrics.pressure.trend.points.map((point) => point.value ?? 0),
    },
    freshness: Array.from({ length: repositoryCount }, (_, index) => index % 5),
  };
}

function responsePayload(slug: string, repositoryCount = 501) {
  if (slug === "token-ne") {
    const metrics = projectRuntimeMetricsBySlug[slug];
    return {
      ...metrics,
      tokenActivity90d: { status: "partial", points: metrics.tokenActivity90d },
    };
  }
  if (slug === "tavily-hikari") {
    const { kind: _kind, ...metrics } = projectRuntimeMetricsBySlug[slug];
    return metrics;
  }
  return octoPayload(repositoryCount);
}

function xpPayload(nowMs: number) {
  const metrics = projectRuntimeMetricsBySlug.xp;
  const windowEnd = Math.floor(nowMs / 300_000) * 300_000;
  const firstStart = windowEnd - 24 * 3_600_000;
  return {
    kind: "xp",
    observed_at: new Date(nowMs).toISOString(),
    nodes: metrics.nodes.map((node) => ({
      name: node.name,
      uptime_24h: node.uptime24h,
      components_24h: node.components24h.map((hour) =>
        hour.map((component) => ({ name: component.name, status: component.status }))
      ),
    })),
    traffic_24h: metrics.traffic24h.map((hour, index) => ({
      start_at: new Date(firstStart + index * 3_600_000).toISOString(),
      total_bytes: hour.totalBytes,
      complete: hour.complete,
    })),
  };
}

function agentVmPayload(mode: AgentVmMode, nowMs: number) {
  const gib = 1024 ** 3;
  const currentHour = Math.floor(nowMs / 3_600_000) * 3_600_000;
  if (mode === "empty") {
    return {
      primary: { level: "unknown", reason: "observation" },
      resources: {
        cpu: {
          virtual_total_vcpu: null,
          virtual_used_vcpu: null,
          physical_total_cores: null,
          physical_used_cores: null,
        },
        memory: {
          virtual_total_bytes: null,
          virtual_used_bytes: null,
          physical_total_bytes: null,
          physical_used_bytes: null,
        },
        swap: { total_bytes: null, used_bytes: null },
        disk: { total_bytes: null, used_bytes: null },
      },
      pressure_24h: Array.from({ length: 24 }, (_, index) => ({
        hour: new Date(currentHour - (23 - index) * 3_600_000).toISOString(),
        level: "unknown",
      })),
      active_sessions: 0,
      observed_at: null,
      observation_state: "unverified",
      stale_after_seconds: 90,
    };
  }
  const degraded = mode === "degraded";
  const capacity = mode === "capacity";
  return {
    primary: capacity
      ? { level: "degraded", reason: "capacity" }
      : degraded
        ? { level: "degraded", reason: "memory_pressure" }
        : { level: "available", reason: "capacity" },
    resources: {
      cpu: {
        virtual_total_vcpu: 16,
        virtual_used_vcpu: 3.2,
        physical_total_cores: 8,
        physical_used_cores: degraded ? 7.4 : 3.4,
      },
      memory: {
        virtual_total_bytes: 8 * gib,
        virtual_used_bytes: degraded ? Math.round(7.2 * gib) : Math.round(6.4 * gib),
        physical_total_bytes: 128 * gib,
        physical_used_bytes: degraded ? 121 * gib : 61 * gib,
      },
      swap: { total_bytes: 4 * gib, used_bytes: degraded ? 3.2 * gib : 1.2 * gib },
      disk: { total_bytes: 500 * gib, used_bytes: 200 * gib },
    },
    pressure_24h: Array.from({ length: 24 }, (_, index) => ({
      hour: new Date(currentHour - (23 - index) * 3_600_000).toISOString(),
      level: degraded ? "high" : index % 3 === 0 ? "elevated" : "low",
    })),
    active_sessions: degraded ? 9 : 5,
    observed_at: new Date(nowMs - 5_000).toISOString(),
    observation_state: "available",
    stale_after_seconds: 90,
  };
}

async function routeRuntimeResponses(page: Page, options: RouteOptions = {}) {
  await page.route(`${sourceBaseUrl}/api/v1/public/metrics`, async (route) => {
    options.onRequest?.("agent-vm");
    const mode = options.getAgentVmMode?.() ?? "available";
    if (mode === "error") {
      await route.fulfill({ status: 503, body: "" });
      return;
    }
    if (mode === "invalid") {
      await route.fulfill({ json: { primary: { level: "available" } } });
      return;
    }
    const nowMs =
      options.getAgentVmNowMs?.() ??
      (options.installClock ? await page.evaluate(() => Date.now()) : Date.now());
    await route.fulfill({ json: agentVmPayload(mode, nowMs) });
  });
  await page.route("**/api/public/projects/xp/status", async (route) => {
    options.onRequest?.("xp");
    const nowMs = options.installClock ? await page.evaluate(() => Date.now()) : Date.now();
    await route.fulfill({ json: xpPayload(nowMs) });
  });
  await page.route(`${sourceBaseUrl}/api/public/metrics/v1/*`, async (route) => {
    const slug = new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
    options.onRequest?.(slug);
    if (slug === "tavily-hikari") {
      const mode = options.getHikariMode?.() ?? "error";
      if (mode === "error") {
        await route.fulfill({ status: 503, body: "" });
        return;
      }
      if (mode === "invalid") {
        const payload = responsePayload(slug) as { requestActivity90d: unknown };
        await route.fulfill({ json: { ...payload, requestActivity90d: [] } });
        return;
      }
      await route.fulfill({ json: responsePayload(slug) });
      return;
    }
    if (slug === "octo-rill") {
      const mode = options.getOctoMode?.() ?? "valid";
      if (mode === "error") {
        await route.fulfill({ status: 503, body: "" });
        return;
      }
      if (mode === "invalid") {
        await route.fulfill({ json: { freshness: [] } });
        return;
      }
      await route.fulfill({
        json: responsePayload(slug, options.getOctoCount?.() ?? 501),
      });
      return;
    }
    if (slug === "token-ne") {
      await route.fulfill({ json: responsePayload(slug) });
      return;
    }
    await route.fulfill({ status: 404, body: "" });
  });
}

async function openProjectPage(context: BrowserContext, theme: Theme, options: RouteOptions = {}) {
  const page = await context.newPage();
  await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
  if (options.installClock) {
    await page.clock.install({ time: new Date("2026-10-04T08:00:00+08:00") });
  }
  await page.setViewportSize({ width: 1780, height: 1071 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeRuntimeResponses(page, options);
  await page.mouse.move(0, 0);
  await page.goto("/projects/", { waitUntil: "domcontentloaded" });
  return page;
}

function projectCard(page: Page, slug: string) {
  return page.locator(`.projects-poster-card:has(a[href="/projects/${slug}/"])`);
}

async function readVisualBounds(page: Page, slug: string) {
  return projectCard(page, slug).evaluate((element) => {
    const slot = element.querySelector<HTMLElement>(".projects-poster-visual");
    const visual =
      element.querySelector<HTMLElement>(
        '[data-project-runtime-panel][data-runtime-state="ready"]'
      ) ??
      element.querySelector<HTMLElement>(
        "[data-runtime-fallback-poster]:not([hidden]) .project-poster, .projects-poster-poster-link > .project-poster"
      );
    const copy = element.querySelector<HTMLElement>(".projects-poster-copy");
    if (!slot || !visual || !copy) throw new Error("project visual structure is incomplete");
    const slotRect = slot.getBoundingClientRect();
    const visualRect = visual.getBoundingClientRect();
    const copyRect = copy.getBoundingClientRect();
    return {
      slotWidth: slotRect.width,
      slotHeight: slotRect.height,
      visualHeight: visualRect.height,
      copyTop: copyRect.top,
      slotBottom: slotRect.bottom,
    };
  });
}

test("@targeted project visual slot keeps the poster height after runtime data loads", async ({
  context,
}) => {
  for (const name of sourceEnvNames) {
    expect(process.env[name], `${name} must be set before the E2E build`).toBe(sourceBaseUrl);
  }

  for (const theme of ["dark", "light"] as const) {
    const page = await openProjectPage(context, theme);
    try {
      for (const width of [1780, 1048, 820, 772, 393, 375, 360, 320]) {
        await page.setViewportSize({ width, height: 1071 });
        for (const slug of [
          "token-ne",
          "tavily-hikari",
          "octo-rill",
          "agent-vm",
          "xp",
          "loadlynx",
        ]) {
          const card = projectCard(page, slug);
          if (slug !== "loadlynx" && slug !== "tavily-hikari") {
            await expect(
              card.locator('[data-project-runtime-panel][data-runtime-state="ready"]')
            ).toBeVisible();
          } else if (slug === "tavily-hikari") {
            await expect(card.locator("[data-runtime-fallback-poster]")).toBeVisible();
          }
          const bounds = await readVisualBounds(page, slug);
          const context = `${theme} ${width}px ${slug} ${JSON.stringify(bounds)}`;
          expect(
            Math.abs(bounds.slotHeight - bounds.slotWidth * 1.25),
            context
          ).toBeLessThanOrEqual(1);
          expect(Math.abs(bounds.visualHeight - bounds.slotHeight), context).toBeLessThanOrEqual(1);
          expect(bounds.copyTop, context).toBeGreaterThan(bounds.slotBottom);
        }
        const adjacentWidths = await page
          .locator(
            '.projects-poster-card:has(a[href="/projects/tavily-hikari/"]), .projects-poster-card:has(a[href="/projects/octo-rill/"])'
          )
          .evaluateAll((cards) =>
            cards.map((card) => {
              const rect = (selector: string) =>
                card.querySelector(selector)?.getBoundingClientRect();
              return {
                slot: rect(".projects-poster-visual")?.width ?? 0,
                height: rect(".projects-poster-visual")?.height ?? 0,
              };
            })
          );
        expect(
          Math.abs(adjacentWidths[0].slot - adjacentWidths[1].slot),
          `${theme} ${width}px ${JSON.stringify(adjacentWidths)}`
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(adjacentWidths[0].height - adjacentWidths[1].height),
          `${theme} ${width}px ${JSON.stringify(adjacentWidths)}`
        ).toBeLessThanOrEqual(1);
      }
    } finally {
      await page.close();
    }
  }
});

test("@targeted XP panel shows node uptime strips and hourly cluster traffic", async ({
  context,
}) => {
  const page = await openProjectPage(context, "dark", {
    getHikariMode: () => "valid",
    getOctoMode: () => "valid",
  });
  try {
    const card = projectCard(page, "xp");
    const panel = card.locator('[data-project-runtime-panel][data-runtime-state="ready"]');
    await expect(panel).toBeVisible();
    await expect(card.locator("[data-runtime-fallback-poster]")).toBeHidden();
    await expect(card.locator(".xp-poster-headline")).toHaveText("多节点 Xray，一个控制面");
    await expect(card.locator(".xp-poster-sub")).toHaveText("统一管理集群，掌握运行状态");
    await expect(card.locator(".xp-node-row")).toHaveCount(5);
    for (const row of await card.locator(".xp-node-row").all()) {
      await expect(row.locator(".xp-u-cell")).toHaveCount(24);
    }
    await expect(card.locator("[data-xp-traffic-bar]")).toHaveCount(24);
    await expect(card.locator(".xp-orbit-node")).toHaveCount(5);
    await expect(card.locator(".xp-node-row").last().locator(".xp-status-dot")).toHaveAttribute(
      "data-status",
      "unknown"
    );
    await expect(
      card.locator('.xp-node-row:nth-child(3) .xp-u-cell[data-status="degraded"]')
    ).toHaveCount(2);
    await expect(card.locator(".xp-y-axis span")).toHaveText(["50", "25", "0"]);
    await expect(card.locator("[data-xp-traffic-group]")).toHaveAttribute(
      "aria-label",
      /峰值 50 GiB/
    );
    await expect(card.locator("[data-xp-node-rows]")).toHaveAttribute(
      "aria-label",
      /4 个正常，1 个无数据/
    );

    const geometry = await card.locator(".xp-panel").evaluate((root) => {
      const panel = root.closest<HTMLElement>(".project-runtime-panel");
      const plot = root.querySelector<HTMLElement>(".xp-plot");
      const footer = root.querySelector<HTMLElement>(".xp-poster-foot");
      if (!panel || !plot || !footer) throw new Error("XP panel structure is incomplete");
      const panelRect = panel.getBoundingClientRect();
      const rows = Array.from(root.querySelectorAll<HTMLElement>(".xp-node-row"));
      const labelsFit = rows.every((row) => {
        const label = row.querySelector<HTMLElement>(".xp-node-label")?.getBoundingClientRect();
        const cells = row.querySelector<HTMLElement>(".xp-node-bars")?.getBoundingClientRect();
        return Boolean(label && cells && label.right <= cells.left + 0.5);
      });
      return {
        plotHeight: plot.getBoundingClientRect().height,
        barHeights: Array.from(root.querySelectorAll<HTMLElement>("[data-xp-traffic-bar]")).map(
          (bar) => bar.getBoundingClientRect().height
        ),
        labelsFit,
        footerBottom: footer.getBoundingClientRect().bottom,
        panelBottom: panelRect.bottom,
      };
    });
    expect(geometry.plotHeight).toBeGreaterThan(100);
    expect(geometry.barHeights.every((height) => height > 0)).toBe(true);
    expect(geometry.labelsFit).toBe(true);
    expect(geometry.footerBottom).toBeLessThanOrEqual(geometry.panelBottom);

    await expect(card.locator("[data-xp-node-rows]")).toHaveAttribute("role", "grid");
    await expect(card.locator("[data-xp-node-rows]")).toHaveAttribute("aria-colcount", "24");
    await expect(card.locator("[data-xp-uptime-link]")).toHaveCount(120);
    const firstLink = card.locator("[data-xp-uptime-link]").first();
    await expect(firstLink).toHaveAttribute("href", "/projects/xp/");
    await expect(firstLink).toHaveAttribute("tabindex", "0");
    await expect(card.locator("[data-xp-uptime-link]").nth(1)).toHaveAttribute("tabindex", "-1");

    const degradedCell = card.locator(
      '[data-xp-uptime-cell][data-xp-node-index="2"][data-xp-hour-index="7"]'
    );
    const degradedLabel = await degradedCell.getAttribute("data-xp-label");
    expect(degradedLabel).toMatch(/^us2 · .+ UTC · xp 正常，xp_proxy 降级，cloudflared 正常$/);
    await expect(degradedCell.locator("a")).toHaveAttribute("aria-label", degradedLabel ?? "");
    await degradedCell.scrollIntoViewIfNeeded();
    const cellBounds = await degradedCell.boundingBox();
    if (!cellBounds) throw new Error("XP uptime cell has no hitbox");
    await page.mouse.move(
      cellBounds.x + cellBounds.width / 2,
      cellBounds.y + cellBounds.height / 2
    );
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("us2");
    const timeRows = tooltip.locator(".xp-uptime-tooltip-time-row");
    await expect(timeRows).toHaveCount(2);
    await expect(timeRows.nth(1)).toContainText("UTC");
    const componentRows = tooltip.locator(".xp-uptime-tooltip-components li");
    await expect(componentRows).toHaveCount(3);
    await expect(componentRows.nth(0)).toContainText("xp");
    await expect(componentRows.nth(0)).toContainText("正常");
    await expect(componentRows.nth(1)).toContainText("xp_proxy");
    await expect(componentRows.nth(1)).toContainText("降级");
    await expect(componentRows.nth(2)).toContainText("cloudflared");
    await expect(componentRows.nth(2)).toContainText("正常");
    await expect(degradedCell).toHaveAttribute("data-runtime-active", "true");
    await page.mouse.move(0, 0);
    await expect(tooltip).toBeHidden();
    await expect(card.locator('[data-runtime-active="true"]')).toHaveCount(0);

    await firstLink.focus();
    await expect(tooltip).toBeVisible();
    await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("101");
    await expect(tooltip.locator(".xp-uptime-tooltip-components")).toContainText("xray");
    await page.keyboard.press("ArrowRight");
    await expect(card.locator("[data-xp-uptime-link]").nth(1)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(card.locator("[data-xp-uptime-link]").nth(25)).toBeFocused();
    await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("hk2");
    await page.keyboard.press("End");
    await expect(card.locator("[data-xp-uptime-link]").nth(47)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
    await expect(card.locator('[data-runtime-active="true"]')).toHaveCount(0);

    await degradedCell.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const touch = {
        identifier: 1,
        clientX: bounds.left + bounds.width / 2,
        clientY: bounds.top + bounds.height / 2,
        radiusX: 4,
        radiusY: 4,
        target: element,
      };
      const event = new Event("touchstart", { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        touches: { value: [touch] },
        targetTouches: { value: [touch] },
        changedTouches: { value: [touch] },
      });
      element.dispatchEvent(event);
    });
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("us2");
    await expect(tooltip.locator(".xp-uptime-tooltip-components")).toContainText("xp_proxy");
    await expect(tooltip.locator(".xp-uptime-tooltip-components")).toContainText("降级");
    await degradedCell.evaluate((element) => {
      const event = new Event("touchend", { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        touches: { value: [] },
        targetTouches: { value: [] },
        changedTouches: { value: [] },
      });
      element.dispatchEvent(event);
    });
    await expect(tooltip).toBeHidden();
    await expect(card.locator('[data-runtime-active="true"]')).toHaveCount(0);
  } finally {
    await page.close();
  }
});

test("@targeted Agent VM panel shows resources, primary status and 24h pressure", async ({
  context,
}) => {
  const clockBaseMs = new Date("2026-10-04T08:00:00+08:00").getTime();
  let agentVmNowMs = clockBaseMs;
  let mode: AgentVmMode = "available";
  const page = await openProjectPage(context, "dark", {
    getAgentVmMode: () => mode,
    getAgentVmNowMs: () => agentVmNowMs,
    getHikariMode: () => "valid",
    getOctoMode: () => "valid",
    installClock: true,
  });
  const advance = async () => {
    agentVmNowMs += 30_001;
    await page.clock.fastForward(30_001);
  };
  try {
    const card = projectCard(page, "agent-vm");
    const panel = card.locator('[data-project-runtime-panel][data-runtime-state="ready"]');
    const poster = card.locator("[data-runtime-fallback-poster]");
    await expect(panel).toBeVisible();
    await expect(poster).toBeHidden();
    await expect(card.locator("[data-agent-vm-primary-value]")).toHaveText("Available");
    await expect(
      card.locator('[data-agent-vm-resource="cpu"] [data-agent-vm-resource-value="virtual"]')
    ).toHaveText("3.2 / 16");
    await expect(
      card.locator('[data-agent-vm-resource="cpu"] [data-agent-vm-resource-value="physical"]')
    ).toHaveText("3.4 / 8");
    await expect(
      card.locator('[data-agent-vm-resource="memory"] [data-agent-vm-resource-value="virtual"]')
    ).toHaveText("6.4 / 8.0");
    await expect(
      card.locator('[data-agent-vm-resource="memory"] [data-agent-vm-resource-value="physical"]')
    ).toHaveText("61.0 / 128.0");
    await expect(
      card.locator('[data-agent-vm-resource="memory"] .agent-vm-resource-cell').first()
    ).toHaveAttribute("aria-label", "Memory virtual usage: 6.4 / 8.0 GiB");
    await expect(
      card.locator('[data-agent-vm-resource="swap"] [data-agent-vm-resource-value="used"]')
    ).toHaveText("1.2 / 4.0");
    await expect(
      card.locator('[data-agent-vm-resource="disk"] [data-agent-vm-resource-value="used"]')
    ).toHaveText("200.0 / 500.0");
    await expect(card.locator("[data-agent-vm-pressure]")).toHaveCount(24);
    await expect(card.locator("[data-agent-vm-sessions-value]")).toHaveText("5");
    const pressureCell = card.locator('[data-agent-vm-pressure][data-index="0"]');
    await pressureCell.hover();
    await expect(page.getByRole("tooltip")).toContainText("01:00 UTC · Elevated pressure");
    await expect(pressureCell).toHaveAttribute("aria-label", "01:00 UTC · Elevated pressure");
    await expect(pressureCell).toHaveAttribute("data-runtime-active", "true");
    const bounds = await readVisualBounds(page, "agent-vm");
    expect(Math.abs(bounds.slotHeight - bounds.slotWidth * 1.25)).toBeLessThanOrEqual(1);
    expect(Math.abs(bounds.visualHeight - bounds.slotHeight)).toBeLessThanOrEqual(1);

    mode = "degraded";
    await advance();
    await expect(card.locator("[data-agent-vm-primary-value]")).toHaveText("Memory pressure");
    await expect(
      card.locator('[data-agent-vm-resource="memory"] [data-agent-vm-resource-value="virtual"]')
    ).toHaveText("7.2 / 8.0");
    await expect(
      card.locator('[data-agent-vm-resource="memory"] [data-agent-vm-resource-value="physical"]')
    ).toHaveText("121.0 / 128.0");
    await expect(
      card.locator('[data-agent-vm-resource="memory"] .agent-vm-resource-cell').first()
    ).toHaveAttribute("aria-label", "Memory virtual usage: 7.2 / 8.0 GiB");
    await expect(card.locator('[data-agent-vm-pressure][data-level="high"]')).toHaveCount(24);
    await expect(card.locator(".agent-vm-pressure")).toHaveAttribute(
      "aria-label",
      "Hourly pressure over the last 24 hours: 0 low, 0 elevated, 24 high, 0 unknown"
    );
    await expect(card.locator(".agent-vm-pressure-grid")).toHaveAttribute(
      "aria-label",
      "Hourly pressure over the last 24 hours: 0 low, 0 elevated, 24 high, 0 unknown"
    );
    await expect(card.locator("[data-agent-vm-sessions-value]")).toHaveText("9");
    await expect(page.getByRole("tooltip")).toContainText("High pressure");

    mode = "capacity";
    await advance();
    await expect(card.locator("[data-agent-vm-primary-value]")).toHaveText("Capacity constrained");
    for (const width of [1048, 320]) {
      await page.setViewportSize({ width, height: 933 });
      await card.evaluate((element) => {
        element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      });
      await expect
        .poll(async () => {
          const primary = card.locator("[data-agent-vm-primary-value]");
          const disk = card.locator('[data-agent-vm-resource="disk"]');
          const pressure = card.locator(".agent-vm-pressure");
          const [fits, diskBox, pressureBox] = await Promise.all([
            primary.evaluate((element) => {
              const container = element.closest<HTMLElement>(".agent-vm-primary");
              if (!container) return false;
              const value = element.getBoundingClientRect();
              const bounds = container.getBoundingClientRect();
              return value.left >= bounds.left - 1 && value.right <= bounds.right + 1;
            }),
            disk.boundingBox(),
            pressure.boundingBox(),
          ]);
          const result = {
            fits,
            diskBox: diskBox && { y: Math.round(diskBox.y), h: Math.round(diskBox.height) },
            pressureBox: pressureBox && { y: Math.round(pressureBox.y) },
            width,
          };
          return fits && diskBox && pressureBox && diskBox.y + diskBox.height <= pressureBox.y + 1
            ? true
            : JSON.stringify(result);
        })
        .toBe(true);
    }
    await page.setViewportSize({ width: 1780, height: 1071 });

    mode = "empty";
    await advance();
    await expect(card.locator("[data-agent-vm-primary-value]")).toHaveText("Unknown");
    await expect(card.locator("[data-agent-vm-sessions-value]")).toHaveText("No data");
    await expect(
      card.locator('[data-agent-vm-resource="cpu"] [data-agent-vm-resource-value="virtual"]')
    ).toHaveText("No data");
    await expect(
      card.locator('[data-agent-vm-resource="swap"] [data-agent-vm-resource-value="used"]')
    ).toHaveText("No data");
    await expect(card.locator('[data-agent-vm-pressure][data-level="unknown"]')).toHaveCount(24);
    await expect(card.locator(".agent-vm-pressure")).toHaveAttribute(
      "aria-label",
      "Hourly pressure over the last 24 hours: 0 low, 0 elevated, 0 high, 24 unknown"
    );
    await expect(card.locator("[data-agent-vm-sessions-value]")).toHaveText("No data");
    await card.locator('[data-agent-vm-pressure][data-index="0"]').hover();
    await expect(page.getByRole("tooltip")).toContainText(/Unknown pressure/i);

    mode = "invalid";
    await advance();
    await expect(panel).toBeHidden();
    await expect(poster).toBeVisible();
    await expect(page.getByRole("tooltip")).toBeHidden();

    mode = "available";
    await advance();
    await expect(panel).toBeVisible();
    await expect(card.locator("[data-agent-vm-primary-value]")).toHaveText("Available");
  } finally {
    await page.close();
  }
});

test("@targeted Agent VM pressure strip navigates to the project detail route", async ({
  context,
}) => {
  const page = await openProjectPage(context, "dark", {
    getAgentVmMode: () => "available",
    getHikariMode: () => "valid",
    getOctoMode: () => "valid",
  });
  const card = projectCard(page, "agent-vm");
  const cells = card.locator("[data-agent-vm-pressure]");
  await expect(cells).toHaveCount(24);
  await expect(
    card.locator('[data-project-runtime-panel][data-runtime-state="ready"]')
  ).toBeVisible();
  await expect(cells.first()).toHaveAttribute("href", "/projects/agent-vm/");

  const readGap = async () => {
    await expect(
      card.locator('[data-project-runtime-panel][data-runtime-state="ready"]')
    ).toBeVisible();
    await card.locator(".agent-vm-pressure").scrollIntoViewIfNeeded();
    return card.locator(".agent-vm-pressure-grid").evaluate((grid) => {
      const first = grid.querySelector<HTMLElement>("[data-agent-vm-pressure]");
      const second = grid.querySelectorAll<HTMLElement>("[data-agent-vm-pressure]")[1];
      if (!first || !second) throw new Error("pressure cells are missing");
      const left = first.getBoundingClientRect();
      const right = second.getBoundingClientRect();
      const x = (left.right + right.left) / 2;
      const y = left.top + left.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        x,
        y,
        hitsCell: Boolean(hit?.closest("[data-agent-vm-pressure]")),
        hitsDetailLink: Boolean(hit?.closest(".runtime-panel-detail-link")),
      };
    });
  };

  const initial = await readGap();
  expect(initial.hitsCell).toBe(false);
  expect(initial.hitsDetailLink).toBe(true);

  await cells.nth(1).click();
  await page.waitForURL("**/projects/agent-vm/**");
  await page.goBack();

  const gap = await readGap();
  expect(gap.hitsCell).toBe(false);
  expect(gap.hitsDetailLink).toBe(true);
  await page.mouse.click(gap.x, gap.y);
  await page.waitForURL("**/projects/agent-vm/**");
  await page.goBack();

  await expect(
    card.locator('[data-project-runtime-panel][data-runtime-state="ready"]')
  ).toBeVisible();
  await cells.nth(2).focus();
  await page.keyboard.press("Enter");
  await page.waitForURL("**/projects/agent-vm/**");
});

test("@targeted Agent VM tooltip closes only after leaving the pressure strip", async ({
  context,
}) => {
  const page = await openProjectPage(context, "dark", {
    getAgentVmMode: () => "available",
    getHikariMode: () => "valid",
    getOctoMode: () => "valid",
    installClock: true,
  });
  const card = projectCard(page, "agent-vm");
  await expect(
    card.locator('[data-project-runtime-panel][data-runtime-state="ready"]')
  ).toBeVisible();
  await card.locator(".agent-vm-pressure").scrollIntoViewIfNeeded();

  const cell = card.locator('[data-agent-vm-pressure][data-index="6"]');
  const tooltip = page.getByRole("tooltip");
  const box = await cell.boundingBox();
  if (!box) throw new Error("pressure cell is missing");

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(tooltip).toBeVisible();
  const tipBox = await tooltip.boundingBox();
  if (tipBox) {
    await page.mouse.move(tipBox.x + tipBox.width / 2, tipBox.y + tipBox.height / 2);
    await expect(tooltip).toBeVisible();
  }

  const grid = await card.locator(".agent-vm-pressure-grid").boundingBox();
  if (!grid) throw new Error("pressure grid is missing");
  // Enter the grid's top padding (inside its box, above the cells), then leave sideways.
  await page.mouse.move(box.x + box.width / 2, grid.y + 1);
  await page.mouse.move(grid.x - 40, grid.y + 1);
  await expect(tooltip).toBeHidden();
});

test("@targeted OctoRill freshness density keeps every repository in the fixed panel", async ({
  context,
}) => {
  let repositoryCount = 0;
  const page = await openProjectPage(context, "dark", {
    getOctoCount: () => repositoryCount,
    getHikariMode: () => "valid",
    installClock: true,
  });
  try {
    await page.setViewportSize({ width: 1048, height: 1071 });
    const octo = projectCard(page, "octo-rill");
    const panel = octo.locator('[data-project-runtime-panel][data-runtime-state="ready"]');
    const grid = octo.locator(".runtime-freshness-grid");
    await expect(panel).toBeVisible();
    await expect(grid).toHaveCount(1);
    await expect(grid.locator(".runtime-freshness-cell")).toHaveCount(0);

    const readUpper = () =>
      octo.evaluate((element) => {
        const read = (selector: string) =>
          element.querySelector<HTMLElement>(selector)?.getBoundingClientRect();
        const metric = read(".runtime-metric-grid");
        const logo = read("[data-runtime-project-logo]");
        const value = element.querySelector<HTMLElement>(".runtime-metric-value");
        const label = element.querySelector<HTMLElement>(".runtime-metric-label");
        if (!metric || !logo || !value || !label)
          throw new Error("OctoRill upper metrics are incomplete");
        return {
          metric: {
            x: metric.x,
            y: metric.y,
            width: metric.width,
            height: metric.height,
          },
          logo: { x: logo.x, y: logo.y, width: logo.width, height: logo.height },
          fontSize: getComputedStyle(value).fontSize,
          labelFontSize: getComputedStyle(label).fontSize,
        };
      });
    let baseline = await readUpper();

    const assertFreshness = async (expectedCount: number, label: string) => {
      await expect(grid.locator(".runtime-freshness-cell")).toHaveCount(expectedCount);
      const snapshot = await grid.evaluate((element) => {
        const gridRect = element.getBoundingClientRect();
        const section = element.closest<HTMLElement>(".runtime-freshness");
        const title = section?.querySelector<HTMLElement>(".runtime-chart-title");
        const panelRect = element
          .closest<HTMLElement>(".project-runtime-panel")
          ?.getBoundingClientRect();
        const metricRect = element
          .closest<HTMLElement>(".project-runtime-panel")
          ?.querySelector<HTMLElement>(".runtime-metric-grid")
          ?.getBoundingClientRect();
        const cells = Array.from(element.querySelectorAll<HTMLElement>(".runtime-freshness-cell"));
        const rects = cells.map((cell) => {
          const rect = cell.getBoundingClientRect();
          return {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          };
        });
        return {
          grid: {
            left: gridRect.left,
            right: gridRect.right,
            top: gridRect.top,
            bottom: gridRect.bottom,
            clientWidth: element.clientWidth,
            clientHeight: element.clientHeight,
            scrollWidth: element.scrollWidth,
            scrollHeight: element.scrollHeight,
          },
          titleBottom: title?.getBoundingClientRect().bottom,
          titleGap: section ? Number.parseFloat(getComputedStyle(section).rowGap) : undefined,
          columns: Number(element.style.getPropertyValue("--runtime-freshness-columns")),
          panel: panelRect && {
            left: panelRect.left,
            right: panelRect.right,
            top: panelRect.top,
            bottom: panelRect.bottom,
          },
          metricBottom: metricRect?.bottom,
          statuses: cells.map((cell) => cell.dataset.statusCode),
          ariaRows: Number(element.getAttribute("aria-rowcount")),
          ariaColumns: Number(element.getAttribute("aria-colcount")),
          cssRows: Number.parseInt(
            getComputedStyle(element).getPropertyValue("--runtime-freshness-rows"),
            10
          ),
          cssColumns: Number.parseInt(
            getComputedStyle(element).getPropertyValue("--runtime-freshness-columns"),
            10
          ),
          rowSizes: Array.from(element.querySelectorAll<HTMLElement>('[role="row"]')).map(
            (row) => row.querySelectorAll<HTMLElement>(".runtime-freshness-cell").length
          ),
          rects,
        };
      });
      expect(snapshot.statuses, label).toEqual(
        Array.from({ length: expectedCount }, (_, index) => String(index % 5))
      );
      expect(snapshot.panel, label).toBeTruthy();
      if (snapshot.panel) {
        expect(snapshot.grid.left, label).toBeGreaterThanOrEqual(snapshot.panel.left - 1);
        expect(snapshot.grid.right, label).toBeLessThanOrEqual(snapshot.panel.right + 1);
        expect(snapshot.grid.top, label).toBeGreaterThanOrEqual(snapshot.panel.top - 1);
        expect(snapshot.grid.bottom, label).toBeLessThanOrEqual(snapshot.panel.bottom + 1);
      }
      expect(snapshot.metricBottom, label).toBeDefined();
      if (snapshot.metricBottom !== undefined) {
        expect(snapshot.grid.top, label).toBeGreaterThanOrEqual(snapshot.metricBottom - 1);
      }
      expect(snapshot.titleBottom, label).toBeDefined();
      if (expectedCount > 0) {
        expect(snapshot.ariaColumns, label).toBe(snapshot.cssColumns);
        expect(snapshot.ariaRows, label).toBe(snapshot.cssRows);
        expect(snapshot.rowSizes, label).toEqual(
          Array.from({ length: snapshot.cssRows }, (_, rowIndex) =>
            Math.min(snapshot.cssColumns, expectedCount - rowIndex * snapshot.cssColumns)
          )
        );
        expect(
          snapshot.rects.every((rect) => rect.width > 0 && rect.height > 0),
          label
        ).toBe(true);
        const lastRect = snapshot.rects.at(-1);
        expect(lastRect, label).toBeDefined();
        if (lastRect) {
          expect(
            Math.abs(lastRect.bottom - snapshot.grid.bottom),
            `${label} freshness should align to the bottom of its available region`
          ).toBeLessThanOrEqual(1);
        }
        expect(snapshot.titleGap, label).toBeCloseTo(0.55 * 16, 1);
        if (snapshot.titleBottom !== undefined && snapshot.titleGap !== undefined) {
          expect(
            Math.abs(snapshot.rects[0].top - snapshot.titleBottom - snapshot.titleGap),
            `${label} title should stay adjacent to the freshness grid`
          ).toBeLessThanOrEqual(1);
        }
        if (snapshot.columns > 0 && expectedCount >= snapshot.columns) {
          const completeRowEnd = snapshot.rects[snapshot.columns - 1];
          expect(completeRowEnd, label).toBeDefined();
          if (completeRowEnd) {
            expect(
              Math.abs(completeRowEnd.right - snapshot.grid.right),
              `${label} complete rows should fill the freshness width`
            ).toBeLessThanOrEqual(1);
          }
        }
        expect(
          snapshot.rects.every((rect) => Math.abs(rect.width - rect.height) <= 1),
          label
        ).toBe(true);
        expect(
          snapshot.rects.every(
            (rect) =>
              rect.left >= snapshot.grid.left - 1 &&
              rect.right <= snapshot.grid.right + 1 &&
              rect.top >= snapshot.grid.top - 1 &&
              rect.bottom <= snapshot.grid.bottom + 1
          ),
          label
        ).toBe(true);
      } else {
        expect(snapshot.titleGap, label).toBe(0);
        expect(snapshot.grid.bottom - snapshot.grid.top, label).toBeLessThanOrEqual(1);
        if (snapshot.titleBottom !== undefined) {
          expect(Math.abs(snapshot.grid.top - snapshot.titleBottom), label).toBeLessThanOrEqual(1);
        }
      }
      expect(snapshot.grid.scrollWidth).toBeLessThanOrEqual(snapshot.grid.clientWidth + 1);
      expect(snapshot.grid.scrollHeight).toBeLessThanOrEqual(snapshot.grid.clientHeight + 1);

      expect(await readUpper()).toEqual(baseline);
    };

    for (const nextCount of [1, 30, 31, 502, 503, 3000, 10000, 502]) {
      repositoryCount = nextCount;
      await page.clock.fastForward(300_001);
      await assertFreshness(nextCount, `dark 1048px ${nextCount}`);
    }

    await page.setViewportSize({ width: 320, height: 1071 });
    baseline = await readUpper();
    repositoryCount = 10000;
    await page.clock.fastForward(300_001);
    await assertFreshness(10000, "dark 320px 10000");
    await expect(panel).toBeVisible();
  } finally {
    await page.close();
  }
});

test("@targeted runtime failure and recovery preserve the visual slot", async ({ context }) => {
  let octoMode: ResponseMode = "error";
  let hikariMode: ResponseMode = "error";
  const requestCounts = new Map<string, number>();
  const page = await openProjectPage(context, "light", {
    getOctoMode: () => octoMode,
    getHikariMode: () => hikariMode,
    installClock: true,
    onRequest: (slug) => requestCounts.set(slug, (requestCounts.get(slug) ?? 0) + 1),
  });
  try {
    const cards = ["token-ne", "tavily-hikari", "octo-rill"];
    for (const slug of cards) {
      if (slug === "token-ne") {
        await expect(
          projectCard(page, slug).locator(
            '[data-project-runtime-panel][data-runtime-state="ready"]'
          )
        ).toBeVisible();
      } else {
        await expect(
          projectCard(page, slug).locator("[data-runtime-fallback-poster]")
        ).toBeVisible();
        await expect(
          projectCard(page, slug).locator(
            '[data-project-runtime-panel][data-runtime-state="pending"]'
          )
        ).toBeHidden();
      }
    }

    for (const slug of ["tavily-hikari", "octo-rill"]) {
      const panel = projectCard(page, slug).locator("[data-project-runtime-panel]");
      await expect(panel).toHaveAttribute("data-runtime-error", "true");
      await expect(panel).not.toHaveAttribute("data-runtime-fetching", "true");
    }

    octoMode = "valid";
    hikariMode = "valid";
    const beforeRebind = new Map(requestCounts);
    await page.evaluate(() => document.dispatchEvent(new Event("astro:page-load")));
    await page.clock.fastForward(300_001);
    for (const slug of cards) {
      await expect
        .poll(() => requestCounts.get(slug), {
          message: `${slug} must bind only one refresh timer`,
        })
        .toBe((beforeRebind.get(slug) ?? 0) + 1);
    }
    for (const slug of cards) {
      await expect(
        projectCard(page, slug).locator('[data-project-runtime-panel][data-runtime-state="ready"]')
      ).toBeVisible();
      await expect(projectCard(page, slug).locator("[data-runtime-fallback-poster]")).toBeHidden();
    }
    const tokenNeActivity = projectRuntimeMetricsBySlug["token-ne"].tokenActivity90d;
    const hikariActivity = projectRuntimeMetricsBySlug["tavily-hikari"].requestActivity90d;
    await expect(
      projectCard(page, "token-ne").locator("[data-runtime-chart] [data-runtime-point]")
    ).toHaveCount(tokenNeActivity.filter((point) => point.value !== null).length);
    await expect(
      projectCard(page, "tavily-hikari").locator("[data-runtime-chart] [data-runtime-point]")
    ).toHaveCount(hikariActivity.length);
    await expect(
      projectCard(page, "token-ne").locator(
        '[data-runtime-stat-key="todayTokens"] [data-runtime-value]'
      )
    ).toHaveAttribute(
      "data-runtime-value-full",
      formatRuntimeValue(projectRuntimeMetricsBySlug["token-ne"].todayTokens.value)
    );
    const readyBounds = await Promise.all(cards.map((slug) => readVisualBounds(page, slug)));

    octoMode = "invalid";
    hikariMode = "invalid";
    await page.clock.fastForward(300_001);
    for (const [index, slug] of cards.entries()) {
      if (slug === "token-ne") {
        await expect(
          projectCard(page, slug).locator(
            '[data-project-runtime-panel][data-runtime-state="ready"]'
          )
        ).toBeVisible();
      } else {
        await expect(
          projectCard(page, slug).locator("[data-runtime-fallback-poster]")
        ).toBeVisible();
        await expect(
          projectCard(page, slug).locator(
            '[data-project-runtime-panel][data-runtime-state="pending"]'
          )
        ).toBeHidden();
      }
      const fallback = await readVisualBounds(page, slug);
      expect(
        Math.abs(fallback.slotHeight - readyBounds[index].slotHeight),
        slug
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(fallback.copyTop - readyBounds[index].copyTop), slug).toBeLessThanOrEqual(1);
    }

    octoMode = "valid";
    hikariMode = "valid";
    await page.clock.fastForward(300_001);
    for (const [index, slug] of cards.entries()) {
      await expect(
        projectCard(page, slug).locator('[data-project-runtime-panel][data-runtime-state="ready"]')
      ).toBeVisible();
      await expect(projectCard(page, slug).locator("[data-runtime-fallback-poster]")).toBeHidden();
      const recovered = await readVisualBounds(page, slug);
      expect(
        Math.abs(recovered.slotHeight - readyBounds[index].slotHeight),
        slug
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(recovered.copyTop - readyBounds[index].copyTop), slug).toBeLessThanOrEqual(1);
    }

    const beforePagehide = new Map(requestCounts);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    for (const slug of cards) {
      await expect(
        projectCard(page, slug).locator("[data-project-runtime-panel]")
      ).not.toHaveAttribute("data-runtime-live-bound", "true");
    }
    await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
    for (const slug of cards) {
      await expect(projectCard(page, slug).locator("[data-project-runtime-panel]")).toHaveAttribute(
        "data-runtime-live-bound",
        "true"
      );
      expect(requestCounts.get(slug), `${slug} must rebind after pagehide`).toBe(
        (beforePagehide.get(slug) ?? 0) + 1
      );
    }
    await page.evaluate(() => document.dispatchEvent(new Event("astro:page-load")));
  } finally {
    await page.close();
  }
});

test("@targeted runtime cells keep exact inspection data across pointer, keyboard, and touch", async ({
  context,
}) => {
  test.setTimeout(120_000);
  const page = await openProjectPage(context, "dark", {
    getHikariMode: () => "valid",
    getOctoMode: () => "valid",
  });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    const tokenNe = projectCard(page, "token-ne");
    const tokenNeCells = tokenNe.locator(".runtime-activity-cell");
    await expect(tokenNeCells).toHaveCount(90);
    const exactCell = tokenNe.locator('.runtime-activity-cell[data-date="2026-09-27"]');
    await exactCell.hover();
    await page.waitForTimeout(180);
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText("2026-09-27");
    await expect(tooltip).toContainText("2.12B Token");

    const zeroCell = tokenNe.locator('[data-runtime-cell][data-value="0"]').first();
    await expect(zeroCell).toHaveAttribute("data-value", "0");
    await zeroCell.locator("[data-runtime-link]").focus();
    await expect(tooltip).toContainText("0 Token");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('[data-runtime-cell][data-runtime-active="true"]')).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();

    const spatialCell = tokenNe.locator('.runtime-activity-cell[data-date="2026-09-27"]');
    const spatialWeek = Number(await spatialCell.getAttribute("data-week"));
    const spatialWeekday = await spatialCell.getAttribute("data-weekday");
    await spatialCell.locator("[data-runtime-link]").focus();
    await expect(spatialCell).toHaveAttribute("aria-colindex", String(spatialWeek));
    await page.keyboard.press("ArrowLeft");
    const spatialPrevious = page.locator('[data-runtime-cell][data-runtime-active="true"]');
    await expect(spatialPrevious).toHaveAttribute("data-week", String(spatialWeek - 1));
    await expect(spatialPrevious).toHaveAttribute("data-weekday", spatialWeekday ?? "");
    await page.keyboard.press("Escape");

    const freshness = projectCard(page, "octo-rill").locator(".runtime-freshness-cell");
    await expect(freshness).toHaveCount(501);
    await expect(projectCard(page, "octo-rill").locator(".runtime-freshness-grid")).toHaveAttribute(
      "role",
      "grid"
    );
    await expect(freshness.first()).toHaveRole("gridcell");
    const freshnessLinks = projectCard(page, "octo-rill").locator(".runtime-freshness-link");
    await expect(freshnessLinks).toHaveCount(501);
    await expect(freshnessLinks.first()).toHaveRole("link");
    await expect(freshnessLinks.first()).toHaveAttribute("href", "/projects/octo-rill/");
    const freshnessLabels = [
      "最近成功刷新：30 分钟内",
      "最近成功刷新：30 分钟–6 小时前",
      "最近成功刷新：6–24 小时前",
      "最近成功刷新：超过 24 小时",
      "从未成功刷新",
    ];
    const freshnessClasses = [
      "runtime-freshness-cell--within-30-minutes",
      "runtime-freshness-cell--within-6-hours",
      "runtime-freshness-cell--within-24-hours",
      "runtime-freshness-cell--over-24-hours",
      "runtime-freshness-cell--no-success",
    ];
    for (const [index, label] of freshnessLabels.entries()) {
      const freshnessCell = freshness.nth(index);
      await expect(freshnessCell).toHaveClass(
        new RegExp(`(?:^|\\s)${freshnessClasses[index]}(?:\\s|$)`)
      );
      await freshnessCell.scrollIntoViewIfNeeded();
      const freshnessBounds = await freshnessCell.boundingBox();
      if (!freshnessBounds) throw new Error("freshness cell has no hitbox");
      await page.mouse.move(
        freshnessBounds.x + freshnessBounds.width / 2,
        freshnessBounds.y + freshnessBounds.height / 2
      );
      await page.waitForTimeout(180);
      await expect(freshnessCell).toHaveAttribute("data-runtime-active", "true");
      await expect(tooltip).toHaveText(label);
      await expect(tooltip).not.toContainText("仓库");
    }

    const firstFreshnessLink = freshnessLinks.first();
    await firstFreshnessLink.focus();
    await expect(firstFreshnessLink).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(freshnessLinks.nth(1)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(firstFreshnessLink).toBeFocused();
    await page.setViewportSize({ width: 320, height: 852 });
    await page.waitForTimeout(50);
    await expect(freshnessLinks.first()).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(50);
    await expect(freshnessLinks.first()).toBeFocused();
    await page.keyboard.press("Space");
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();

    await page.evaluate(() => {
      const link = document.querySelector<HTMLAnchorElement>(".runtime-freshness-link");
      if (!link) throw new Error("OctoRill freshness link is missing");
      link.addEventListener(
        "click",
        (event) => {
          event.preventDefault();
          (window as Window & { __octoLinkActivated?: boolean }).__octoLinkActivated = true;
        },
        { once: true }
      );
    });
    await firstFreshnessLink.focus();
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as Window & { __octoLinkActivated?: boolean }).__octoLinkActivated
        )
      )
      .toBe(true);

    await page.keyboard.press("Escape");
    await page.waitForTimeout(20);
    const grid = tokenNe.locator(".runtime-activity-grid");
    const tooltipAnchor = tokenNe.locator(".runtime-tooltip-anchor");
    const octoGrid = projectCard(page, "octo-rill").locator(".runtime-freshness-grid");
    const dispatchMouseClick = (index: number) =>
      grid.evaluate((element, cellIndex) => {
        const cell = Array.from(element.querySelectorAll<HTMLElement>("[data-runtime-cell]"))[
          cellIndex
        ];
        if (!cell) throw new Error("mouse click test cell missing");
        cell.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" })
        );
        const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
        cell.dispatchEvent(event);
        return event.defaultPrevented;
      }, index);
    const dispatchTouchClick = (index: number) =>
      grid.evaluate((element, cellIndex) => {
        const cell = Array.from(element.querySelectorAll<HTMLElement>("[data-runtime-cell]"))[
          cellIndex
        ];
        if (!cell) throw new Error("touch click test cell missing");
        const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
        Object.defineProperty(event, "sourceCapabilities", {
          value: { firesTouchEvents: true },
        });
        cell.dispatchEvent(event);
        return event.defaultPrevented;
      }, index);
    const dispatchTouchPointerDown = (index: number) =>
      grid.evaluate((element, cellIndex) => {
        const cell = Array.from(element.querySelectorAll<HTMLElement>("[data-runtime-cell]"))[
          cellIndex
        ];
        if (!cell) throw new Error("touch pointerdown test cell missing");
        const event = new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
          isPrimary: true,
          button: 0,
        });
        cell.dispatchEvent(event);
        return event.defaultPrevented;
      }, index);
    const dispatchLinkClick = (index: number) =>
      freshnessLinks.nth(index).evaluate((link) => {
        const panel = link.closest<HTMLElement>("[data-project-runtime-panel]");
        if (!panel) throw new Error("OctoRill runtime panel is missing");
        let observedDefaultPrevented: boolean | null = null;
        const observeClick = (event: MouseEvent) => {
          observedDefaultPrevented = event.defaultPrevented;
          event.preventDefault();
        };
        panel.addEventListener("click", observeClick);
        const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
        link.dispatchEvent(event);
        panel.removeEventListener("click", observeClick);
        return observedDefaultPrevented ?? event.defaultPrevented;
      });
    const dispatchExplicitMouseLinkClick = (index: number) =>
      freshnessLinks.nth(index).evaluate((link) => {
        const grid = link.closest<HTMLElement>(".runtime-freshness-grid");
        if (!grid) throw new Error("OctoRill freshness grid is missing");
        let observedDefaultPrevented = false;
        grid.addEventListener(
          "click",
          (event) => {
            observedDefaultPrevented = event.defaultPrevented;
            event.preventDefault();
          },
          { once: true }
        );
        const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
        Object.defineProperty(event, "sourceCapabilities", {
          value: { firesTouchEvents: false },
        });
        link.dispatchEvent(event);
        return observedDefaultPrevented;
      });
    const dispatchTouch = (
      type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
      index?: number,
      touchCount = 1,
      targetGrid: typeof grid = grid
    ) =>
      targetGrid.evaluate(
        (element, payload) => {
          const cells = Array.from(element.querySelectorAll<HTMLElement>("[data-runtime-cell]"));
          const cell = payload.index === undefined ? null : cells[payload.index];
          if (payload.index !== undefined && !cell) throw new Error("touch test cell missing");
          const makeTouch = (target: HTMLElement, identifier: number) => {
            const rect = target.getBoundingClientRect();
            return {
              identifier,
              clientX: rect.left + rect.width / 2,
              clientY: rect.top + rect.height / 2,
              radiusX: 4,
              radiusY: 4,
              target,
            };
          };
          const touches = cell
            ? Array.from({ length: payload.touchCount }, (_, touchIndex) =>
                makeTouch(cell, touchIndex + 1)
              )
            : [];
          const event = new Event(payload.type, { bubbles: true, cancelable: true });
          Object.defineProperties(event, {
            touches: { value: touches },
            targetTouches: { value: touches },
            changedTouches: { value: touches },
          });
          element.dispatchEvent(event);
          return event.defaultPrevented;
        },
        { type, index, touchCount }
      );
    const dispatchShortTouch = (index: number, nextIndex?: number) =>
      grid.evaluate(
        (element, payload) => {
          const cells = element.querySelectorAll<HTMLElement>("[data-runtime-cell]");
          const touchAt = (cellIndex: number) => {
            const cell = cells[cellIndex];
            const bounds = cell.getBoundingClientRect();
            return {
              identifier: 1,
              clientX: bounds.x + bounds.width / 2,
              clientY: bounds.y + bounds.height / 2,
              radiusX: 4,
              radiusY: 4,
              target: cell,
            };
          };
          const dispatch = (type: string, touches: ReturnType<typeof touchAt>[]) => {
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperties(event, {
              touches: { value: touches },
              targetTouches: { value: touches },
              changedTouches: { value: touches },
            });
            element.dispatchEvent(event);
            return event.defaultPrevented;
          };
          dispatch("touchstart", [touchAt(payload.index)]);
          return payload.nextIndex === undefined
            ? dispatch("touchend", [])
            : dispatch("touchmove", [touchAt(payload.nextIndex)]);
        },
        { index, nextIndex }
      );
    const dispatchTouchAt = (
      type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
      point: { x: number; y: number },
      targetGrid: typeof grid = grid
    ) =>
      targetGrid.evaluate(
        (element, payload) => {
          const target = document.elementFromPoint(payload.x, payload.y) ?? element;
          const touch = {
            identifier: 1,
            clientX: payload.x,
            clientY: payload.y,
            radiusX: 4,
            radiusY: 4,
            target,
          };
          const touches =
            payload.type === "touchend" || payload.type === "touchcancel" ? [] : [touch];
          const event = new Event(payload.type, { bubbles: true, cancelable: true });
          Object.defineProperties(event, {
            touches: { value: touches },
            targetTouches: { value: touches },
            changedTouches: { value: [touch] },
          });
          target.dispatchEvent(event);
          return event.defaultPrevented;
        },
        { type, ...point }
      );
    await dispatchTouch("touchstart", 0, 1, octoGrid);
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    await dispatchTouch("touchend", undefined, 1, octoGrid);
    await expect(tooltip).toBeHidden();
    expect(await dispatchExplicitMouseLinkClick(0)).toBe(false);
    await dispatchTouch("touchstart", 0, 1, octoGrid);
    await page.waitForTimeout(550);
    await dispatchTouch("touchend", undefined, 1, octoGrid);
    expect(await dispatchLinkClick(0)).toBe(true);
    const keyboardClickObservedDefaultPrevented = await firstFreshnessLink.evaluate((link) => {
      const grid = link.closest<HTMLElement>(".runtime-freshness-grid");
      if (!grid) throw new Error("OctoRill freshness grid is missing");
      let observedDefaultPrevented: boolean | null = null;
      grid.addEventListener(
        "click",
        (event) => {
          observedDefaultPrevented = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true }
      );
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 });
      link.dispatchEvent(event);
      return observedDefaultPrevented;
    });
    expect(keyboardClickObservedDefaultPrevented).toBe(false);
    await dispatchTouch("touchstart", 0, 1, octoGrid);
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    await dispatchTouch("touchend", undefined, 1, octoGrid);
    await expect(tooltip).toBeHidden();
    expect(await dispatchLinkClick(0)).toBe(true);
    await expect(page).toHaveURL(/\/projects\/?$/);

    await page.evaluate(() => {
      const link = document.querySelector<HTMLAnchorElement>(".runtime-freshness-link");
      if (!link) throw new Error("OctoRill freshness link is missing");
      (window as Window & { __octoKeyboardLinkActivated?: boolean }).__octoKeyboardLinkActivated =
        false;
      link.addEventListener(
        "click",
        (event) => {
          event.preventDefault();
          (
            window as Window & { __octoKeyboardLinkActivated?: boolean }
          ).__octoKeyboardLinkActivated = true;
        },
        { once: true }
      );
    });
    await firstFreshnessLink.focus();
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as Window & { __octoKeyboardLinkActivated?: boolean })
              .__octoKeyboardLinkActivated
        )
      )
      .toBe(true);

    const preRecognitionMovePrevented = await dispatchShortTouch(4, 5);
    expect(preRecognitionMovePrevented).toBe(false);
    await expect(tooltip).toBeHidden();
    await dispatchTouch("touchend");
    await dispatchTouch("touchstart", 4);
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    const initialTouchAnchor = await tooltipAnchor.boundingBox();
    if (!initialTouchAnchor) throw new Error("touch tooltip anchor is missing");
    const movePrevented = await dispatchTouch("touchmove", 5);
    expect(movePrevented).toBe(true);
    const movedTouchAnchor = await tooltipAnchor.boundingBox();
    if (!movedTouchAnchor) throw new Error("moved touch tooltip anchor is missing");
    expect(movedTouchAnchor.x).toBeCloseTo(initialTouchAnchor.x, 1);
    expect(movedTouchAnchor.y).toBeCloseTo(initialTouchAnchor.y, 1);
    const contextMenuPrevented = await grid.evaluate((element) => {
      const event = new Event("contextmenu", { bubbles: true, cancelable: true });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(contextMenuPrevented).toBe(true);
    await dispatchTouch("touchend");
    await expect(tooltip).toBeHidden();
    expect(await dispatchMouseClick(4)).toBe(false);
    await expect(tooltip).toBeHidden();
    await dispatchTouch("touchstart", 4);
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    await dispatchTouch("touchend");
    await expect(tooltip).toBeHidden();
    expect(await dispatchTouchClick(4)).toBe(true);
    await expect(tooltip).toBeHidden();
    expect(await dispatchMouseClick(5)).toBe(false);
    await expect(tooltip).toBeHidden();
    await dispatchShortTouch(5);
    expect(await dispatchTouchPointerDown(5)).toBe(true);
    expect(await dispatchTouchClick(5)).toBe(false);
    await expect(tooltip).toBeHidden();

    const gapPoint = await grid.evaluate((element) => {
      const cells = Array.from(element.querySelectorAll<HTMLElement>("[data-runtime-cell]"));
      let best: { distance: number; point: { x: number; y: number } } | undefined;
      for (let leftIndex = 0; leftIndex < cells.length; leftIndex += 1) {
        const left = cells[leftIndex].getBoundingClientRect();
        for (let rightIndex = leftIndex + 1; rightIndex < cells.length; rightIndex += 1) {
          const right = cells[rightIndex].getBoundingClientRect();
          const horizontalOverlap =
            Math.min(left.right, right.right) - Math.max(left.left, right.left);
          const verticalGap = Math.max(left.top, right.top) - Math.min(left.bottom, right.bottom);
          if (horizontalOverlap <= 0 || verticalGap <= 0) continue;
          const point = {
            x: Math.max(left.left, right.left) + horizontalOverlap / 2,
            y: (Math.min(left.bottom, right.bottom) + Math.max(left.top, right.top)) / 2,
          };
          if (!best || verticalGap < best.distance) {
            best = { distance: verticalGap, point };
          }
        }
      }
      if (!best) throw new Error("runtime cell gap is missing");
      return best;
    });
    expect(await dispatchTouchAt("touchstart", gapPoint.point)).toBe(false);
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    expect(await grid.locator('[data-runtime-active="true"]').count()).toBe(1);
    const gapContextMenuPrevented = await page.evaluate((point) => {
      const target = document.elementFromPoint(point.x, point.y);
      if (!target) throw new Error("gap context-menu target is missing");
      const event = new Event("contextmenu", { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    }, gapPoint.point);
    expect(gapContextMenuPrevented).toBe(true);
    await dispatchTouchAt("touchend", gapPoint.point);
    await expect(tooltip).toBeHidden();

    const refreshDate = "2026-09-27";
    const refreshCell = tokenNe.locator(`.runtime-activity-cell[data-date="${refreshDate}"]`);
    const refreshCellIndex = await grid.evaluate((element, date) => {
      const cells = Array.from(element.querySelectorAll<HTMLElement>("[data-runtime-cell]"));
      return cells.findIndex((cell) => cell.dataset.date === date);
    }, refreshDate);
    expect(refreshCellIndex).toBeGreaterThanOrEqual(0);
    const initialRefreshValue = await refreshCell.getAttribute("data-value");
    const publishTokenNeMetrics = async (todayTokens: number) => {
      const metrics = projectRuntimeMetricsBySlug["token-ne"];
      const nextMetrics = {
        ...metrics,
        todayTokens: {
          ...metrics.todayTokens,
          value: todayTokens,
          trend: {
            ...metrics.todayTokens.trend,
            points: metrics.todayTokens.trend.points.map((point, index, points) =>
              index === points.length - 1 ? { ...point, value: todayTokens } : point
            ),
          },
        },
        tokenActivity90d: metrics.tokenActivity90d.map((point) =>
          point.date === refreshDate ? { ...point, value: todayTokens } : point
        ),
      };
      await page.evaluate((payload) => {
        const panel = document.querySelector<HTMLElement>(
          '.projects-poster-card:has(a[href="/projects/token-ne/"]) [data-project-runtime-panel]'
        );
        if (!panel) throw new Error("token-ne runtime panel is missing");
        window.dispatchEvent(
          new CustomEvent("project-runtime-metrics-updated", {
            detail: { panel, metrics: payload },
          })
        );
      }, nextMetrics);
    };

    await dispatchTouch("touchstart", refreshCellIndex);
    await publishTokenNeMetrics(111);
    await publishTokenNeMetrics(222);
    await expect(refreshCell).toHaveAttribute("data-value", initialRefreshValue ?? "");
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    await dispatchTouch("touchend");
    await expect(
      tokenNe.locator('[data-runtime-stat-key="todayTokens"] [data-runtime-value]')
    ).toHaveAttribute("data-runtime-value-full", "222");
    await expect(refreshCell).toHaveAttribute("data-value", "222");
    await expect(tooltip).toBeHidden();

    await dispatchTouch("touchstart", refreshCellIndex);
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    await publishTokenNeMetrics(333);
    await dispatchTouch("touchmove", refreshCellIndex, 2);
    await expect(tooltip).toBeHidden();
    await expect(refreshCell).toHaveAttribute("data-value", "222");

    await dispatchTouch("touchstart", refreshCellIndex);
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    await publishTokenNeMetrics(445);
    await dispatchTouch("touchcancel", refreshCellIndex);
    await expect(tooltip).toBeHidden();
    await expect(refreshCell).toHaveAttribute("data-value", "222");

    await dispatchTouch("touchstart", refreshCellIndex);
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    await publishTokenNeMetrics(444);
    await page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>(
        '.projects-poster-card:has(a[href="/projects/token-ne/"]) [data-project-runtime-panel]'
      );
      if (!panel) throw new Error("token-ne runtime panel is missing");
      window.dispatchEvent(
        new CustomEvent("project-runtime-metrics-fallback", { detail: { panel } })
      );
    });
    await expect(tooltip).toBeHidden();
    await expect(refreshCell).toHaveAttribute("data-value", "222");

    await dispatchTouch("touchstart", refreshCellIndex);
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    await publishTokenNeMetrics(555);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(tooltip).toBeHidden();
    await expect(refreshCell).toHaveAttribute("data-value", "222");
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await dispatchTouch("touchstart", refreshCellIndex);
    await page.waitForTimeout(550);
    await expect(tooltip).toBeVisible();
    await publishTokenNeMetrics(666);
    await page.evaluate(() => document.dispatchEvent(new Event("astro:before-swap")));
    await expect(tooltip).toBeHidden();
    await expect(tokenNe.locator('[data-runtime-cell][data-runtime-active="true"]')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const mobile of [false, true]) {
  for (const slug of ["token-ne", "tavily-hikari", "octo-rill"]) {
    test(`@targeted runtime poster clicks retain details (${slug}, ${mobile ? "touch" : "mouse"})`, async ({
      browser,
    }) => {
      test.setTimeout(90_000);
      const context = await browser.newContext({
        viewport: mobile ? { width: 393, height: 852 } : { width: 1780, height: 1071 },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      await routeRuntimeResponses(page, { getHikariMode: () => "valid" });
      const open = async (slug: string) => {
        await page.goto("/projects/", { waitUntil: "domcontentloaded" });
        const panel = projectCard(page, slug).locator("[data-project-runtime-panel]");
        await expect(panel).toHaveAttribute("data-runtime-state", "ready");
        await panel.evaluate((element) =>
          element.scrollIntoView({ inline: "center", block: "center", behavior: "instant" })
        );
        return panel;
      };
      try {
        for (const selector of [
          "[data-runtime-project-logo]",
          ".runtime-metric-grid",
          "[data-runtime-link]",
          "gap",
        ]) {
          const panel = await open(slug);
          const target = panel
            .locator(selector === "gap" ? "[data-runtime-cell]" : selector)
            .first();
          // Record the state at the actual browser click before navigation unmounts the grid.
          await panel.evaluate((element) => {
            element.addEventListener("click", () => {
              sessionStorage.setItem(
                "runtime-tap-state",
                JSON.stringify({
                  active: Boolean(element.querySelector('[data-runtime-active="true"]')),
                  tooltip: Boolean(document.querySelector("[data-radix-popper-content-wrapper]")),
                })
              );
            });
          });
          await target.scrollIntoViewIfNeeded();
          const bounds = await target.boundingBox();
          if (!bounds) throw new Error("runtime navigation target missing");
          const point =
            selector === "gap"
              ? await panel.evaluate((element) => {
                  const cells = element.querySelectorAll("[data-runtime-cell]");
                  const first = cells[0].getBoundingClientRect();
                  const second = cells[1].getBoundingClientRect();
                  return { x: (first.right + second.left) / 2, y: first.y + first.height / 2 };
                })
              : { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
          const { x, y } = point;
          if (mobile) await page.touchscreen.tap(x, y);
          else await page.mouse.click(x, y);
          await expect(page).toHaveURL(new RegExp(`/projects/${slug}/?$`));
          if (mobile) {
            expect(
              await page.evaluate(() =>
                JSON.parse(sessionStorage.getItem("runtime-tap-state") ?? "null")
              )
            ).toEqual({ active: false, tooltip: false });
          }
        }
        if (!mobile) return;
        const panel = await open(slug);
        const cell = panel.locator("[data-runtime-link]").first();
        await cell.scrollIntoViewIfNeeded();
        const bounds = await cell.boundingBox();
        if (!bounds) throw new Error("touch inspection cell missing");
        const client = await context.newCDPSession(page);
        await client.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }],
        });
        await expect(page.getByRole("tooltip")).toBeVisible();
        await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect(page.getByRole("tooltip")).toBeHidden();
        await expect(panel.locator('[data-runtime-active="true"]')).toHaveCount(0);
        await expect(page).toHaveURL(/\/projects\/?$/);
        await cell.tap();
        await expect(page).toHaveURL(new RegExp(`/projects/${slug}/?$`));
        await client.detach();
      } finally {
        await context.close();
      }
    });
  }
}
