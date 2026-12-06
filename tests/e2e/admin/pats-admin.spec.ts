import { execSync } from "node:child_process";
import { expect } from "@playwright/test";
import { E2E_ADMIN_EMAIL, readE2EBaseUrl, readE2EDbPath } from "../runtime";
import { adminTest as test } from "./fixtures";

const DB_PATH = readE2EDbPath();
const ADMIN_EMAIL = E2E_ADMIN_EMAIL;
const BASE_URL = readE2EBaseUrl();

let sessionCookie: { name: string; value: string } | null = null;

function assertTokenPrefix(value: string) {
  expect(value.startsWith("blog-")).toBeTruthy();
  expect(value.includes("-pat-")).toBeTruthy();
}

test.describe("Admin PAT management", () => {
  test.beforeAll(() => {
    const sessionOutput = execSync(
      `ADMIN_EMAIL=${ADMIN_EMAIL} DB_PATH=${JSON.stringify(DB_PATH)} bun scripts/dev-create-admin-session.ts`,
      { encoding: "utf-8" }
    );
    const jsonStart = sessionOutput.indexOf("{");
    const jsonEnd = sessionOutput.lastIndexOf("}");
    if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) {
      throw new Error(`Failed to parse admin session output: ${sessionOutput}`);
    }
    const parsed = JSON.parse(sessionOutput.slice(jsonStart, jsonEnd + 1));
    sessionCookie = {
      name: parsed.cookieName,
      value: parsed.sessionId,
    };
  });

  test.beforeEach(async ({ context, page }) => {
    await context.clearCookies();
    if (sessionCookie) {
      await context.addCookies([
        {
          name: sessionCookie.name,
          value: sessionCookie.value,
          domain: new URL(BASE_URL).hostname,
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
          secure: false,
        },
      ]);
    }

    // 备用：通过 dev 登录接口再次确保会话（容错）
    await page.request.post("/api/dev/login", { data: { email: ADMIN_EMAIL } });
  });

  test.afterEach(async ({ context }) => {
    await context.clearCookies();
  });

  test("creates and revokes a personal access token", async ({ page }) => {
    page.on("console", (msg) => {
      // surface server error logs during debugging
      if (msg.type() === "error" || msg.type() === "warning") {
        console.log("browser-console", msg.type(), msg.text());
      }
    });
    await page.goto("/admin/pats");
    await expect(page).toHaveURL(/\/admin\/pats/);
    await page.waitForLoadState("networkidle");

    await expect(page.getByRole("heading", { name: "个人访问令牌" })).toBeVisible();

    const tableRows = page.locator("table tbody tr");
    const initialCount = (await tableRows.count()) || 0;

    const createTokenButton = page.getByRole("button", { name: "新建访问令牌" }).first();
    await createTokenButton.click();
    await expect(page.getByRole("heading", { name: "创建新的访问令牌" })).toBeVisible();

    const createDialog = page
      .getByRole("dialog")
      .filter({ has: page.getByRole("heading", { name: "创建新的访问令牌" }) });
    const submitButton = createDialog.getByRole("button", { name: "生成访问令牌" });
    await expect(submitButton).toBeVisible();
    const [dialogBox, submitBox] = await Promise.all([
      createDialog.boundingBox(),
      submitButton.boundingBox(),
    ]);
    if (!dialogBox || !submitBox) {
      throw new Error("Dialog geometry is unavailable");
    }
    expect(submitBox.y + submitBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 1);

    const label = `E2E 自动化 ${Date.now()}`;
    await page.getByPlaceholder("例如：CI、脚本、调试").fill(label);
    await page.getByRole("button", { name: "生成访问令牌" }).click();

    const issuedModal = page.getByRole("heading", { name: "访问令牌已生成" });
    await expect(issuedModal).toBeVisible();

    const tokenInput = page.locator('input[readonly][value^="blog-"]');
    const tokenValue = await tokenInput.inputValue();
    assertTokenPrefix(tokenValue);

    const bearerResponse = await fetch(`${BASE_URL}/api/test/auth`, {
      headers: {
        Authorization: `Bearer ${tokenValue}`,
      },
    });

    expect.soft(bearerResponse.status, "PAT bearer auth should succeed").toBe(200);
    const bearerPayload: { user?: { email: string }; isAdmin: boolean } =
      await bearerResponse.json();
    expect
      .soft(bearerPayload.user?.email, "PAT bearer auth should resolve the correct user")
      .toBe(ADMIN_EMAIL);
    expect.soft(bearerPayload.isAdmin, "PAT bearer auth should grant admin access").toBe(true);

    await page.getByRole("button", { name: "我已妥善保存" }).click();
    await expect(issuedModal).toBeHidden();

    const createdRow = page.locator("table tbody tr", { hasText: label });
    await expect(createdRow).toBeVisible();
    await expect(tableRows).toHaveCount(initialCount + 1);

    await createdRow.getByRole("button", { name: "编辑权限" }).click();
    const editDialog = page
      .getByRole("dialog")
      .filter({ has: page.getByRole("heading", { name: "编辑访问令牌权限" }) });
    await expect(editDialog).toBeVisible();
    await editDialog.getByRole("checkbox", { name: "发布与归档" }).check();
    await editDialog.getByRole("button", { name: "保存权限" }).click();

    await expect(page.getByText("访问令牌权限已更新。")).toBeVisible();
    await expect(createdRow.getByText("发布与归档")).toBeVisible();

    await createdRow.getByRole("button", { name: "撤销" }).click();

    const deleteModal = page.getByRole("dialog", { name: "撤销访问令牌" });
    await expect(deleteModal).toBeVisible();
    await expect(deleteModal.getByText("此令牌会立即失效")).toBeVisible();

    let revokeAttempts = 0;
    await page.route("**/api/admin/pats/*/revoke", async (route) => {
      revokeAttempts += 1;
      if (revokeAttempts === 1) {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 500);
        await promise;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "INTERNAL_SERVER_ERROR", message: "模拟撤销失败" },
          }),
        });
        return;
      }
      await route.continue();
    });

    await deleteModal.getByRole("button", { name: "撤销令牌" }).click();

    const pendingConfirm = deleteModal.getByRole("button", { name: "正在撤销" });
    await expect(pendingConfirm).toBeDisabled();
    await expect(deleteModal.getByRole("button", { name: "取消" })).toBeDisabled();
    await expect(deleteModal.getByRole("button", { name: "关闭" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(deleteModal).toBeVisible();

    const revokeAlert = deleteModal.getByRole("alert");
    await expect(revokeAlert).toBeVisible();
    await expect(revokeAlert).toContainText("模拟撤销失败");
    const [alertBox, revokeButtonBox] = await Promise.all([
      revokeAlert.boundingBox(),
      deleteModal.getByRole("button", { name: "撤销令牌" }).boundingBox(),
    ]);
    if (!alertBox || !revokeButtonBox) {
      throw new Error("Revoke dialog geometry is unavailable");
    }
    expect(alertBox.y + alertBox.height).toBeLessThanOrEqual(revokeButtonBox.y + 1);
    await expect(deleteModal).toBeVisible();

    await deleteModal.getByRole("button", { name: "撤销令牌" }).click();

    // Retry clears the previous failure before the new attempt settles.
    await expect(deleteModal.getByRole("alert")).toHaveCount(0);

    await expect(page.getByText("访问令牌已撤销。")).toBeVisible();
    await expect(page.locator("table tbody tr", { hasText: label })).toHaveCount(0);
    await expect(tableRows).toHaveCount(initialCount);
  });

  test("closes the create modal with Escape", async ({ page }) => {
    await page.goto("/admin/pats");
    await expect(page).toHaveURL(/\/admin\/pats/);
    await page.waitForLoadState("networkidle");

    const reopenButton = page.getByRole("button", { name: "新建访问令牌" }).first();
    await reopenButton.click();
    await expect(page.getByRole("heading", { name: "创建新的访问令牌" })).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "创建新的访问令牌" })).toBeHidden();
  });

  test("shows a token list instead of a table on narrow screens", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/admin/pats");
    await expect(page).toHaveURL(/\/admin\/pats/);
    await page.waitForLoadState("networkidle");

    await page.getByRole("button", { name: "新建访问令牌" }).click();
    await page.getByPlaceholder("例如：CI、脚本、调试").fill(`Narrow ${Date.now()}`);
    await page.getByRole("button", { name: "生成访问令牌" }).click();
    await expect(page.getByRole("heading", { name: "访问令牌已生成" })).toBeVisible();
    await page.getByRole("button", { name: "我已妥善保存" }).click();

    await expect(page.getByRole("table")).toBeHidden();
    await expect(page.getByRole("button", { name: "编辑权限" }).first()).toBeVisible();
    const overflows = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(overflows).toBe(false);
  });
});
