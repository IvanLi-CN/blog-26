import { expect, type Page, test } from "@playwright/test";

async function openInspector(page: Page) {
  const trigger = page.getByTestId("web-demo-inspector-trigger");
  if (await trigger.isVisible()) await trigger.click();
}

test.describe("Admin Web Demo control propagation", () => {
  test("offers both admin login presets on the login page", async ({ page }) => {
    await page.goto("/admin/login", { waitUntil: "domcontentloaded" });

    await expect(page.getByRole("heading", { name: "管理员登录" })).toBeVisible();
    await expect(page.getByRole("button", { name: "使用 Authelia 登录" })).toBeVisible();
    await expect(page.getByTestId("web-demo-inspector-trigger")).toBeVisible();

    await openInspector(page);
    const scene = page.getByTestId("web-demo-inspector-scene-select");
    await expect(scene).toContainText("登录 · OIDC 已启用");
    await scene.click();
    await page.getByRole("option", { name: "登录 · OIDC 未启用" }).click();

    await expect(page).toHaveURL(/d_scene=admin-login-otp/);
    await expect(page.getByText("OIDC 登录未配置，当前使用邮箱验证码。")).toBeVisible();
    await expect(page.getByRole("button", { name: "发送验证码" })).toBeVisible();
  });

  test("saves the OIDC provider settings", async ({ page }) => {
    await page.goto("/admin/oidc-settings?d_persona=admin&d_delay=normal", {
      waitUntil: "domcontentloaded",
    });

    await expect(page.getByRole("heading", { name: "OIDC 登录" })).toBeVisible();
    await expect(page.getByText("OIDC 已启用")).toBeVisible();

    await page.getByPlaceholder("Authelia").fill("Authelia Demo");
    await page.getByRole("button", { name: "保存设置" }).click();

    await expect(page.getByText("OIDC 提供方配置已保存。")).toBeVisible();
    await expect(page.getByText("数据库配置")).toBeVisible();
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
