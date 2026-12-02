import { expect, type Page, test } from "@playwright/test";

async function hideInspector(page: Page) {
  const collapse = page.getByRole("button", { name: "收起 Web Demo 控制面板" });
  if (await collapse.isVisible()) await collapse.click();
}

async function openCommandBox(page: Page) {
  const input = page.getByTestId("command-box-input");
  const header = page.getByTestId("command-box-trigger-header");
  const icon = page.getByTestId("command-box-trigger-icon");
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await input.isVisible().catch(() => false)) return input;
    const trigger = (await header.isVisible().catch(() => false)) ? header : icon;
    await trigger.click({ force: true, timeout: 1_000 }).catch(() => undefined);
    await page.waitForTimeout(150);
  }
  await expect(input).toBeVisible({ timeout: 5_000 });
  return input;
}

async function screenshot(page: Page, name: string) {
  const suffix = (page.viewportSize()?.width ?? 1440) < 600 ? "mobile" : "desktop";
  await page.screenshot({ path: `/tmp/command-box-evidence/${name}-${suffix}.png` });
}

test("visitors only get RAG search and Enter navigates to the search page", async ({ page }) => {
  await page.goto("/posts/hello-world/?d_persona=guest&d_delay=normal");
  await hideInspector(page);
  const input = await openCommandBox(page);
  await input.press("Escape");
  await page.keyboard.press("Meta+k");
  await expect(input).toBeVisible();
  await input.fill("SQLite");
  const options = page.getByRole("option");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText("AI 搜索");
  await screenshot(page, "visitor-search");

  await input.press("Enter");
  await expect(page).toHaveURL(/q=SQLite/);
  await expect(page).toHaveURL(/mode=rag/);
});

test("admins get the three natural-language options and curated commands", async ({ page }) => {
  await page.goto("/posts/hello-world/?d_persona=admin&d_delay=normal");
  await hideInspector(page);
  const input = await openCommandBox(page);
  await input.fill("Arch Linux");
  const options = page.getByRole("option");
  await expect(options).toHaveCount(3, { timeout: 10_000 });
  await expect(options.nth(0)).toContainText("AI 搜索");
  await expect(options.nth(1)).toContainText("创建闪念");
  await expect(options.nth(2)).toContainText("创建文章");
  await screenshot(page, "admin-three-options");

  await input.fill(">");
  await expect(page.getByTestId("command-option-publish-current")).toBeVisible();
  await expect(page.getByTestId("command-option-archive-current")).toBeVisible();
  await expect(page.getByTestId("command-option-site-features")).toBeVisible();
  await screenshot(page, "admin-curated-commands");
});

test("publishing the current post shows the approval preview before executing", async ({
  page,
}) => {
  await page.goto("/posts/hello-world/?d_persona=admin&d_delay=normal");
  await hideInspector(page);
  const input = await openCommandBox(page);
  await input.fill(">");
  await page.getByTestId("command-option-publish-current").click();
  const approval = page.getByTestId("command-box-approval");
  await expect(approval).toBeVisible();
  await expect(approval).toContainText("需要确认");
  await expect(approval).toContainText("post.publish");
  await screenshot(page, "admin-approval-preview");

  await page.getByTestId("command-box-confirm").click();
  await expect(page.getByTestId("command-box-dialog")).toHaveCount(0);
});

test("admin plain input matches the dashboard command before natural-language options", async ({
  page,
}) => {
  await page.goto("/posts/hello-world/?d_persona=admin&d_delay=normal");
  await hideInspector(page);
  const input = await openCommandBox(page);
  await input.fill("后台");

  const first = page.getByRole("option").first();
  await expect(first).toHaveAttribute("id", "command-option-open-admin");
  await expect(first).toContainText("进入管理后台");
  await expect(first).toHaveAttribute("aria-selected", "true");
  await screenshot(page, "admin-matched-commands");
});

test("readers only get AI search", async ({ page }) => {
  await page.goto("/posts/hello-world/?d_persona=user&d_delay=normal");
  await hideInspector(page);
  const input = await openCommandBox(page);
  await input.fill("Arch");
  const options = page.getByRole("option");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText("AI 搜索");
  await screenshot(page, "reader-search");
});
