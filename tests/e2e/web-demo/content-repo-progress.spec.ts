import { expect, test } from "@playwright/test";

test.describe("Content repository task progress Web Demo", () => {
  test("shows a partial task with skips, failures and retry", async ({ page }) => {
    await page.goto("/admin/content-sync?d_scene=admin-repo-partial");
    const card = page.getByTestId("content-task-progress");
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-status", "failed");
    await expect(page.getByTestId("content-task-status")).toContainText("失败");
    await page.getByTestId("content-task-filter-all").click();
    const completed = page
      .getByTestId("content-task-item")
      .filter({ hasText: "blog/content-repo-sync.md" });
    await expect(completed).toContainText("成功");
    // A push task lists its own candidates only: the merge-conflict path is not pushed.
    await expect(page.getByTestId("content-task-items")).toContainText("blog/repo-demo-2.md");
    await expect(page.getByTestId("content-task-items")).not.toContainText("blog/merge-demo.md");
    await page.getByTestId("content-task-filter-skipped").click();
    await expect(page.getByTestId("content-task-items")).toContainText("附件已变化");
    await page.getByTestId("content-task-filter-all").click();
    await expect(page.getByTestId("content-task-retry")).toBeVisible();
    await page.getByTestId("content-task-retry").click();
    await expect(card).toHaveAttribute("data-status", "running");
  });

  test("cancels a running push and retains completed work", async ({ page }) => {
    await page.goto("/admin/content-sync?d_scene=admin-repo-running-push");
    const card = page.getByTestId("content-task-progress");
    await expect(card).toHaveAttribute("data-status", "running");
    await expect(page.getByTestId("content-task-progress-bar")).toBeVisible();
    await page.getByTestId("content-task-cancel").click();
    // A terminal task folds the panel; reopen it to read the retained result.
    await expect(page.getByTestId("content-task-panel-toggle")).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    await page.getByTestId("content-task-panel-toggle").click();
    await expect(page.getByTestId("content-task-progress")).toHaveAttribute(
      "data-status",
      "cancelled"
    );
    await page.getByTestId("content-task-filter-all").click();
    const retained = page
      .getByTestId("content-task-item")
      .filter({ hasText: "blog/content-repo-sync.md" });
    await expect(retained).toContainText("成功");
    const pending = page
      .getByTestId("content-task-item")
      .filter({ hasText: "blog/repo-demo-3.md" });
    await expect(pending).toContainText("待处理");
    await expect(page.getByTestId("content-task-metrics")).toContainText("2/5");
  });

  test("shows the legacy task note when item records are absent", async ({ page }) => {
    await page.goto("/admin/content-sync?d_scene=admin-repo-legacy");
    // The legacy demo task is terminal, so the panel starts folded.
    await page.getByTestId("content-task-panel-toggle").click();
    await expect(page.getByTestId("content-task-progress")).toBeVisible();
    await expect(page.getByTestId("content-task-items-empty")).toContainText("逐项进度上线之前");
  });

  test("selects eligible merge files and exposes batch actions", async ({ page }) => {
    await page.goto("/admin/content-sync/blog/merge?d_scene=admin-merge-batch");
    const toolbar = page.getByTestId("content-merge-batch-toolbar");
    await expect(toolbar).toBeVisible();
    await page.getByTestId("content-merge-select-push").click();
    await expect(page.getByTestId("content-merge-push-selected")).toBeEnabled();
    await page.getByTestId("content-merge-clear").click();
    await expect(page.getByTestId("content-merge-push-selected")).toBeDisabled();
    await page.getByTestId("file-card-select-blog/content-repo-sync.md").click();
    await expect(page.getByTestId("content-merge-push-selected")).toBeEnabled();
  });

  test("resolves Playbook merge conflicts and pulls clean objects", async ({ page }) => {
    await page.goto("/admin/content-sync/playbook/merge");
    await expect(page.getByTestId("content-merge-batch-toolbar")).toBeVisible();
    await expect(page.getByTestId("content-merge-select-push")).toHaveCount(0);
    await expect(page.getByTestId("content-merge-push-selected")).toHaveCount(0);
    await expect(page.getByTestId("content-merge-select-merge")).toHaveCount(0);

    const testingCard = page.getByTestId(
      "file-card-skills/style-playbook/references/topics/testing/TOPIC.md"
    );
    await expect(testingCard).toBeVisible();
    await testingCard.getByRole("button", { name: "拉取到内容库", exact: true }).click();
    await expect(page.getByText(/已拉取并写入内容库/)).toBeVisible();
    await expect(testingCard).toHaveCount(0);

    const alphaCard = page.getByTestId(
      "file-card-skills/style-playbook/references/projects/alpha.md"
    );
    await expect(alphaCard).toBeVisible();
    await expect(alphaCard.getByRole("button", { name: "尝试自动合并" })).toHaveCount(0);
    await alphaCard.getByRole("button", { name: "采用远端", exact: true }).click();
    await expect(alphaCard.getByText(/并记录批次 ID/)).toBeVisible();
    const editor = alphaCard.locator(".cm-content").first();
    await editor.focus();
    await expect(editor).toBeFocused();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
    await expect(alphaCard.getByRole("button", { name: "采用远端", exact: true })).toBeVisible();
    await expect(alphaCard.getByText(/镜像失败不阻塞阅读/)).toBeVisible();
    await alphaCard.getByRole("button", { name: "采用远端", exact: true }).click();
    await alphaCard.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByText(/已合并并写入内容库/)).toBeVisible();
    await expect(alphaCard).toHaveCount(0);
  });

  test("redirects legacy merge routes to the source path", async ({ page }) => {
    await page.goto("/admin/content-merge?d_scene=admin-merge-batch");
    await expect(page).toHaveURL(/\/admin\/content-sync\/blog\/merge\?d_scene=admin-merge-batch/);
    await expect(page.getByTestId("content-merge-batch-toolbar")).toBeVisible();
    await expect(page.getByTestId("content-merge-select-push")).toBeVisible();
    await page.goto("/admin/content-sync/merge?source=playbook");
    await expect(page).toHaveURL(/\/admin\/content-sync\/playbook\/merge\?source=playbook/);
    await expect(page.getByTestId("content-merge-batch-toolbar")).toBeVisible();
    await expect(page.getByTestId("content-merge-select-push")).toHaveCount(0);
    await expect(
      page.getByTestId("file-card-skills/style-playbook/references/projects/alpha.md")
    ).toBeVisible();
    await page.goto("/admin/content-sync/other/merge");
    await expect(page).toHaveURL(/\/admin\/content-sync\/blog\/merge/);
    await expect(page.getByTestId("content-merge-batch-toolbar")).toBeVisible();
    await expect(page.getByTestId("content-merge-select-push")).toBeVisible();
  });

  test("keeps the task and batch surfaces within a narrow viewport", {
    tag: "@own-viewport",
  }, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto("/admin/content-sync?d_scene=admin-repo-partial");
    await expect(page.getByTestId("content-task-progress")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);
    await page.goto("/admin/content-sync/blog/merge?d_scene=admin-merge-batch");
    await expect(page.getByTestId("content-merge-batch-toolbar")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);
  });
});
