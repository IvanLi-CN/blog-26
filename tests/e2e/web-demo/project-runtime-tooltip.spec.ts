import { expect, test } from "@playwright/test";

const xpCard = '.projects-poster-card:has(a[href="/projects/xp/"])';

test.describe("XP uptime cell inspection", () => {
  test("shows node hour status on hover and keyboard inspection", async ({ page }) => {
    await page.goto(
      "/projects/?d_delay=normal&d_connection=online&d_motion=system#operations-tools"
    );
    const card = page.locator(xpCard);
    const panel = card.locator(".project-runtime-panel--xp");
    await expect(panel).toHaveAttribute("data-runtime-state", "ready");
    const grid = panel.locator('[data-xp-node-rows][role="grid"]');
    await expect(grid).toHaveAttribute("aria-rowcount", "5");
    await expect(grid).toHaveAttribute("aria-colcount", "24");
    const cells = panel.locator("[data-xp-uptime-cell]");
    await expect(cells).toHaveCount(120);
    await expect(panel.locator("[data-xp-uptime-link]")).toHaveCount(120);
    await expect(panel.locator("[data-xp-uptime-link]").first()).toHaveAttribute("tabindex", "0");
    await expect(panel.locator("[data-xp-uptime-link]").nth(1)).toHaveAttribute("tabindex", "-1");

    const degraded = panel.locator(
      '[data-xp-uptime-cell][data-xp-node-index="2"][data-xp-hour-index="7"]'
    );
    await expect(degraded).toHaveAttribute("data-status", "degraded");
    const degradedLabel = await degraded.getAttribute("data-xp-label");
    expect(degradedLabel).toMatch(/^us2 · .+ UTC · xp 正常，xp_proxy 降级，cloudflared 正常$/);
    await degraded.scrollIntoViewIfNeeded();
    const scrolled = await degraded.boundingBox();
    if (!scrolled) throw new Error("XP uptime cell has no scrolled hitbox");
    await page.mouse.move(scrolled.x + scrolled.width / 2, scrolled.y + scrolled.height / 2);
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("us2");
    const timeRows = tooltip.locator(".xp-uptime-tooltip-time-row");
    await expect(timeRows).toHaveCount(2);
    const degradedStart = await degraded.getAttribute("data-xp-start-at");
    if (!degradedStart) throw new Error("XP degraded cell has no start time");
    const expectedTime = await page.evaluate((startAt) => {
      const start = new Date(startAt);
      const end = new Date(start.getTime() + 3_600_000);
      const options = { dateStyle: "short", timeStyle: "short" } as const;
      return {
        local: new Intl.DateTimeFormat(undefined, options).formatRange(start, end),
        utc: new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" }).formatRange(
          start,
          end
        ),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    }, degradedStart);
    await expect(timeRows.nth(0)).toContainText(expectedTime.local);
    await expect(timeRows.nth(0)).toContainText(expectedTime.zone);
    await expect(timeRows.nth(1)).toContainText(expectedTime.utc);
    await expect(timeRows.nth(1)).toContainText("UTC");
    const componentRows = tooltip.locator(".xp-uptime-tooltip-components li");
    await expect(componentRows).toHaveCount(3);
    await expect(componentRows.nth(0)).toContainText("xp");
    await expect(componentRows.nth(0)).toContainText("正常");
    await expect(componentRows.nth(1)).toContainText("xp_proxy");
    await expect(componentRows.nth(1)).toContainText("降级");
    await expect(componentRows.nth(2)).toContainText("cloudflared");
    await expect(componentRows.nth(2)).toContainText("正常");
    const tooltipBounds = await tooltip.boundingBox();
    if (!tooltipBounds) throw new Error("XP tooltip has no hitbox");
    const viewport = page.viewportSize();
    if (!viewport) throw new Error("Viewport is unavailable");
    expect(tooltipBounds.x).toBeGreaterThanOrEqual(0);
    expect(tooltipBounds.y).toBeGreaterThanOrEqual(0);
    expect(tooltipBounds.x + tooltipBounds.width).toBeLessThanOrEqual(viewport.width);
    expect(tooltipBounds.y + tooltipBounds.height).toBeLessThanOrEqual(viewport.height);
    await expect(degraded).toHaveAttribute("data-runtime-active", "true");
    await page.mouse.move(tooltipBounds.x + tooltipBounds.width / 2, tooltipBounds.y + 12);
    await page.waitForTimeout(220);
    await expect(tooltip).toBeVisible();

    const unknown = panel.locator(
      '[data-xp-uptime-cell][data-xp-node-index="4"][data-xp-hour-index="0"]'
    );
    const unknownBounds = await unknown.boundingBox();
    if (!unknownBounds) throw new Error("XP unknown cell has no hitbox");
    await page.mouse.move(
      unknownBounds.x + unknownBounds.width / 2,
      unknownBounds.y + unknownBounds.height / 2
    );
    await expect(tooltip).toContainText("us-shlii");
    await expect(tooltip).toContainText("未知");
    await expect(degraded).not.toHaveAttribute("data-runtime-active", "true");

    await page.mouse.move(0, 0);
    await expect(tooltip).toBeHidden();
    await expect(panel.locator('[data-runtime-active="true"]')).toHaveCount(0);

    const firstLink = panel.locator("[data-xp-uptime-link]").first();
    const firstLabel = await firstLink.getAttribute("aria-label");
    expect(firstLabel).toMatch(/^101 · .+ UTC · xp 正常，xray 正常$/);
    await firstLink.focus();
    await expect(tooltip).toBeVisible();
    await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("101");
    await expect(tooltip.locator(".xp-uptime-tooltip-components")).toContainText("xray");
    await page.keyboard.press("ArrowRight");
    const secondLink = panel.locator("[data-xp-uptime-link]").nth(1);
    await expect(secondLink).toBeFocused();
    await expect(secondLink).toHaveAttribute("tabindex", "0");
    await expect(firstLink).toHaveAttribute("tabindex", "-1");
    await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("101");
    await page.keyboard.press("ArrowDown");
    await expect(panel.locator("[data-xp-uptime-link]").nth(25)).toBeFocused();
    await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("hk2");
    await page.keyboard.press("End");
    await expect(panel.locator("[data-xp-uptime-link]").nth(47)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
    await expect(panel.locator('[data-runtime-active="true"]')).toHaveCount(0);
    await page.keyboard.press("Space");
    await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("hk2");
    const panelBounds = await panel.boundingBox();
    expect(panelBounds?.width ?? 0).toBeGreaterThan(0);
    expect(Math.abs((panelBounds?.height ?? 0) / (panelBounds?.width ?? 1) - 1.25)).toBeLessThan(
      0.01
    );
  });

  test("retains normal navigation and supports touch long-press inspection", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    try {
      await page.goto(
        "/projects/?d_delay=normal&d_connection=online&d_motion=system#operations-tools"
      );
      const panel = page.locator(xpCard).locator(".project-runtime-panel--xp");
      await expect(panel).toHaveAttribute("data-runtime-state", "ready");
      const cell = panel.locator(
        '[data-xp-uptime-cell][data-xp-node-index="2"][data-xp-hour-index="7"]'
      );
      await cell.scrollIntoViewIfNeeded();
      const bounds = await cell.boundingBox();
      if (!bounds) throw new Error("XP touch cell has no hitbox");
      const client = await context.newCDPSession(page);
      const x = bounds.x + bounds.width / 2;
      const y = bounds.y + bounds.height / 2;
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ id: 1, x, y }],
      });
      const tooltip = page.getByRole("tooltip");
      await expect(tooltip).toBeVisible({ timeout: 2000 });
      await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("us2");
      await expect(tooltip.locator(".xp-uptime-tooltip-components")).toContainText("xp_proxy");
      await expect(tooltip.locator(".xp-uptime-tooltip-components")).toContainText("降级");
      const nextCell = panel.locator(
        '[data-xp-uptime-cell][data-xp-node-index="2"][data-xp-hour-index="8"]'
      );
      const nextStart = await nextCell.getAttribute("data-xp-start-at");
      if (!nextStart) throw new Error("XP next cell has no start time");
      const expectedNextUtc = await page.evaluate((startAt) => {
        const start = new Date(startAt);
        const end = new Date(start.getTime() + 3_600_000);
        return new Intl.DateTimeFormat(undefined, {
          dateStyle: "short",
          timeStyle: "short",
          timeZone: "UTC",
        }).formatRange(start, end);
      }, nextStart);
      const nextBounds = await nextCell.boundingBox();
      if (!nextBounds) throw new Error("XP next touch cell has no hitbox");
      await page.evaluate(
        ({ x: nextX, y: nextY }) => {
          const target = document.elementFromPoint(nextX, nextY);
          if (!target) throw new Error("XP next touch target is missing");
          const touch = {
            identifier: 1,
            clientX: nextX,
            clientY: nextY,
            radiusX: 4,
            radiusY: 4,
            target,
          };
          const event = new Event("touchmove", { bubbles: true, cancelable: true });
          Object.defineProperties(event, {
            touches: { value: [touch] },
            targetTouches: { value: [touch] },
            changedTouches: { value: [touch] },
          });
          target.dispatchEvent(event);
        },
        { x: nextBounds.x + nextBounds.width / 2, y: nextBounds.y + nextBounds.height / 2 }
      );
      await expect(tooltip.locator(".xp-uptime-tooltip-time-row").nth(1)).toContainText(
        expectedNextUtc
      );
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(tooltip).toBeHidden();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/projects/");
      await expect(panel.locator('[data-runtime-active="true"]')).toHaveCount(0);
      await page.waitForTimeout(1300);
      await cell.tap();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/projects/xp/");
      await client.detach();
    } finally {
      await context.close();
    }
  });

  test("shows only the node status row when component history is unavailable", async ({ page }) => {
    await page.goto("/projects/?d_data=empty&d_delay=normal&d_connection=online&d_motion=system");
    const panel = page.locator(xpCard).locator(".project-runtime-panel--xp");
    await expect(panel).toHaveAttribute("data-runtime-state", "ready");
    const cell = panel.locator(
      '[data-xp-uptime-cell][data-xp-node-index="2"][data-xp-hour-index="7"]'
    );
    await cell.scrollIntoViewIfNeeded();
    const bounds = await cell.boundingBox();
    if (!bounds) throw new Error("XP empty-history cell has no hitbox");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip.locator(".xp-uptime-tooltip-node")).toHaveText("us2");
    const rows = tooltip.locator(".xp-uptime-tooltip-components li");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("节点状态");
    await expect(rows.first()).toContainText("无数据");
    await expect(tooltip.locator(".xp-uptime-tooltip-components")).not.toContainText("xp_proxy");
  });
});
