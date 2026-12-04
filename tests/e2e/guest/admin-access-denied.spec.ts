import { expect, test } from "@playwright/test";

test.describe("Admin access denied (guest)", () => {
  test("guest sees 401 page when accessing admin dashboard without SSO header", async ({
    page,
  }) => {
    const response = await page.goto("/admin/dashboard", {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    expect(response?.status()).toBe(401);

    await expect(page.getByRole("heading", { name: "Authentication required" })).toBeVisible();
    await expect(
      page.getByText("Open the admin area with a valid development session or SSO identity.")
    ).toBeVisible();

    // URL 应恢复为原始访问地址，刷新时仍然访问 /admin/dashboard
    await page.waitForFunction(() => window.location.pathname === "/admin/dashboard");
  });

  test("guest sees the admin login page", async ({ page }) => {
    const response = await page.goto("/admin/login", {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    expect(response?.status()).toBe(200);

    await expect(page.getByRole("heading", { name: "管理员登录" })).toBeVisible();
    await page.waitForFunction(() => window.location.pathname === "/admin/login");
  });
});
