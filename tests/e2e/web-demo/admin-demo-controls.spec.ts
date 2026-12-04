import { expect, type Page, test } from "@playwright/test";

async function openInspector(page: Page) {
  const trigger = page.getByTestId("web-demo-inspector-trigger");
  if (await trigger.isVisible()) await trigger.click();
}

test.describe("Admin Web Demo control propagation", () => {
  test("keeps the inspector available on the admin login page", async ({ page }) => {
    await page.goto("/admin/login?d_persona=guest", { waitUntil: "domcontentloaded" });

    await expect(page.getByRole("heading", { name: "管理员登录" })).toBeVisible();
    await expect(page.getByTestId("web-demo-inspector-trigger")).toBeVisible();
  });

  test("applies the Data preset to the mounted post list", async ({ page }) => {
    await page.goto("/admin/posts?d_persona=admin&d_data=fixture&d_delay=normal", {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByText("当前结果：6 篇")).toBeVisible();
    await openInspector(page);

    await page.getByRole("radio", { name: "空数据", exact: true }).click();
    await expect(page.getByText("当前结果：0 篇")).toBeVisible();

    await page.getByRole("radio", { name: "标准", exact: true }).click();
    await expect(page.getByText("当前结果：6 篇")).toBeVisible();
  });

  test("drops stale admin rows when the identity loses admin rights", async ({ page }) => {
    await page.goto("/admin/users?d_persona=admin&d_delay=normal", {
      waitUntil: "domcontentloaded",
    });
    const rows = page.locator('[data-testid^="admin-user-row-"]');
    await expect(rows).toHaveCount(3);

    await openInspector(page);
    await page.getByTestId("web-demo-persona-guest").click();
    await expect(rows).toHaveCount(0);
    await expect(page.getByText("演示会话没有管理员权限。", { exact: false })).toBeVisible();
  });
});
