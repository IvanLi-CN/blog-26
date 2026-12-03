import { expect, type Locator, type Page } from "@playwright/test";
import { adminTest as test } from "../fixtures";
import { openMemoEditDialog, waitForAdminLiveMemoCard, waitForQuickMemoEditor } from "./helpers";

type TypeSample = {
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  lineHeight: string;
};

async function readType(locator: Locator): Promise<TypeSample> {
  return locator.evaluate(
    (element) => {
      const styles = getComputedStyle(element);
      return {
        fontFamily: styles.fontFamily,
        fontSize: styles.fontSize,
        fontWeight: styles.fontWeight,
        lineHeight: styles.lineHeight,
      };
    },
    undefined,
    { timeout: 30_000 }
  );
}

async function expectType(
  locator: Locator,
  expected: { size: string; weight: string; lineHeight?: string; family?: string }
) {
  const actual = await readType(locator);
  expect(actual.fontSize).toBe(expected.size);
  expect(actual.fontWeight).toBe(expected.weight);
  if (expected.lineHeight) expect(actual.lineHeight).toBe(expected.lineHeight);
  if (expected.family) expect(actual.fontFamily).toContain(expected.family);
}

async function publishTypographyMemo(page: Page, title: string) {
  const { container, editor } = await waitForQuickMemoEditor(page);
  await editor.click();
  await page.keyboard.insertText(`# ${title}\n\n卡片、详情和编辑器应使用同一套 Memo 尺度。`);

  await container.getByRole("button", { name: "公开发布 Memo" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "公开 Memo 已保存；公开时间线将在下次发布后更新。",
    { timeout: 30_000 }
  );
  return waitForAdminLiveMemoCard(page, title);
}

async function expectMemoScale(owner: Page | Locator, title: string) {
  await expect(owner.getByRole("heading", { name: title, exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await expectType(owner.locator(".memo-title"), {
    size: "20px",
    weight: "600",
    lineHeight: "28px",
    family: "Noto Serif SC",
  });
  await expectType(owner.locator(".memo-prose p").first(), {
    size: "16px",
    weight: "400",
    lineHeight: "28px",
    family: "Noto Sans SC",
  });
}

test.describe("Memo typography", () => {
  test.describe.configure({ timeout: 180_000 });

  test("card, detail and WYSIWYG consume the same Memo scale", async ({ page }) => {
    await page.goto("/memos", { waitUntil: "domcontentloaded", timeout: 60_000 });
    const title = `排版尺度 ${Date.now()}`;
    const card = await publishTypographyMemo(page, title);
    await expectType(card.locator(".memo-title"), {
      size: "20px",
      weight: "600",
      lineHeight: "28px",
      family: "Noto Serif SC",
    });
    await expectType(card.locator(".memo-excerpt, .memo-prose p").first(), {
      size: "16px",
      weight: "400",
      lineHeight: "28px",
      family: "Noto Sans SC",
    });

    const slug = await card.getAttribute("data-slug");
    expect(slug).toBeTruthy();
    if (!slug) throw new Error("Expected a created Memo slug");

    await page.goto(`/memos/${slug}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await expect(page.getByTestId("public-memo-detail-controls")).toBeVisible({ timeout: 60_000 });
    await expectMemoScale(page, title);

    const controls = page.getByTestId("public-memo-detail-controls");
    const dialog = await openMemoEditDialog(
      page,
      controls.getByRole("button", { name: "编辑 Memo" })
    );
    const editor = dialog.locator(".milkdown .ProseMirror").first();
    await expect(editor).toBeVisible();
    await expectType(editor.locator("h1").first(), {
      size: "20px",
      weight: "600",
      lineHeight: "28px",
    });
    await expectType(editor.locator("p").first(), {
      size: "16px",
      weight: "400",
      lineHeight: "28px",
    });

    const detailFixture = await page.evaluate(() => {
      const host = document.createElement("div");
      host.className = "memo-prose";
      host.style.position = "fixed";
      host.style.left = "-10000px";
      host.innerHTML = "<h1>H1</h1><h2>H2</h2><h3>H3</h3><h4>H4</h4>";
      document.body.append(host);
      const read = (selector: string) => {
        const styles = getComputedStyle(host.querySelector(selector) as HTMLElement);
        return { fontSize: styles.fontSize, fontWeight: styles.fontWeight };
      };
      const result = {
        h1: read("h1"),
        h2: read("h2"),
        h3: read("h3"),
        h4: read("h4"),
      };
      host.remove();
      return result;
    });

    expect(detailFixture.h1).toEqual({ fontSize: "20px", fontWeight: "600" });
    expect(detailFixture.h2).toEqual({ fontSize: "18px", fontWeight: "600" });
    expect(detailFixture.h3).toEqual({ fontSize: "16px", fontWeight: "600" });
    expect(detailFixture.h4).toEqual({ fontSize: "14px", fontWeight: "600" });
  });

  test("article surfaces keep the article scale", async ({ page }) => {
    await page.goto("/posts/hello-world", { waitUntil: "domcontentloaded", timeout: 60_000 });
    const articleParagraph = page.locator(".prose p").first();
    await expect(articleParagraph).toBeVisible({ timeout: 60_000 });
    await expectType(articleParagraph, {
      size: "16px",
      weight: "400",
      lineHeight: "32px",
    });
  });

  for (const width of [393, 320]) {
    test(`Memo typography stays constant at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 852 });
      await page.goto("/memos", { waitUntil: "domcontentloaded", timeout: 60_000 });
      const title = `移动排版 ${Date.now()}`;
      const card = await publishTypographyMemo(page, title);
      await expectType(card.locator(".memo-title"), { size: "20px", weight: "600" });
      await expectType(card.locator(".memo-excerpt, .memo-prose p").first(), {
        size: "16px",
        weight: "400",
      });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      ).toBe(true);

      const slug = await card.getAttribute("data-slug");
      expect(slug).toBeTruthy();
      if (!slug) throw new Error("Expected a created Memo slug");

      await page.goto(`/memos/${slug}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await expect(page.getByTestId("public-memo-detail-controls")).toBeVisible({
        timeout: 60_000,
      });
      await expectMemoScale(page, title);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      ).toBe(true);
    });
  }
});
