import { expect, type Page, test } from "@playwright/test";
import { MEMO_LIST_WEB_DEMO_FIXTURES } from "../../../site/lib/memo-list-web-demo-fixtures";

const FIXTURE_PAGE_COUNT = MEMO_LIST_WEB_DEMO_FIXTURES.length + 1;

async function ready(page: Page) {
  await page.waitForFunction(
    () =>
      !document.querySelector('astro-island[component-url*="PublicRouter"]')?.hasAttribute("ssr")
  );
}

async function openInspector(page: Page) {
  const trigger = page.getByTestId("web-demo-inspector-trigger");
  if (await trigger.isVisible()) await trigger.click();
}

test.describe("Public memo stream Web Demo controls", () => {
  test("applies the Data preset without re-reading the prerendered route", async ({ page }) => {
    await page.goto("/memos/?d_persona=guest&d_delay=normal&d_data=fixture", {
      waitUntil: "domcontentloaded",
    });
    await ready(page);
    await expect(page.getByTestId("memo-list-demo-status")).toContainText(
      `已加载 ${FIXTURE_PAGE_COUNT}`
    );
    await openInspector(page);

    await page.getByRole("radio", { name: "空数据", exact: true }).click();
    await expect(page.getByTestId("memo-list-demo-status")).toContainText("已加载 0");
    await page.getByRole("radio", { name: "标准", exact: true }).click();
    await expect(page.getByTestId("memo-list-demo-status")).toContainText(
      `已加载 ${FIXTURE_PAGE_COUNT}`
    );
  });

  test("upgrades the stream into admin authoring without a reload", async ({ page }) => {
    await page.goto("/memos/?d_persona=guest&d_delay=normal", {
      waitUntil: "domcontentloaded",
    });
    await ready(page);
    await expect(page.getByTestId("public-memo-composer")).toHaveCount(0);
    await openInspector(page);

    await page.getByTestId("web-demo-persona-admin").click();
    await expect(page.getByTestId("public-memo-composer")).toBeVisible({ timeout: 15_000 });

    await page.getByTestId("web-demo-persona-guest").click();
    await expect(page.getByTestId("public-memo-composer")).toHaveCount(0);
  });
});
