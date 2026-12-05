import { expect, test } from "@playwright/test";

test.describe("Admin access denied (guest)", () => {
  test("guest is redirected to admin login when accessing admin dashboard", async ({ page }) => {
    const response = await page.goto("/admin/dashboard", {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    expect(response?.status()).toBe(200);

    await expect(page.getByRole("heading", { name: "管理员登录" })).toBeVisible();
    await page.waitForFunction(
      () =>
        window.location.pathname === "/admin/login" &&
        new URLSearchParams(window.location.search).get("returnTo") === "/admin/dashboard"
    );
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
