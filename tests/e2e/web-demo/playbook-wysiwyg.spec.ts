import { expect, test } from "@playwright/test";

test.describe("Playbook WYSIWYG workspace", () => {
  test("opens a supported topic in WYSIWYG and keeps Source available", async ({ page }) => {
    await page.goto("/admin/playbook?d_persona=admin&d_data=fixture&d_delay=normal", {
      waitUntil: "domcontentloaded",
    });

    await expect(page.getByTestId("editor-file-browser")).toBeVisible();
    await page.getByText("主题", { exact: true }).click();
    await page.getByText("delivery", { exact: true }).click();
    await page.getByRole("button", { name: "TOPIC.md" }).first().click();

    const wysiwyg = page.getByRole("button", { name: "WYSIWYG" });
    await expect(wysiwyg).toBeEnabled();
    await wysiwyg.click();
    await expect(page.locator('[contenteditable="true"]').first()).toBeVisible();

    await page.getByRole("button", { name: "Source" }).click();
    await expect(page.getByRole("textbox", { name: "Markdown source editor" })).toBeVisible();

    await page.screenshot({ path: "test-results/playbook-wysiwyg.png", fullPage: true });
  });
});
