import { expect } from "@playwright/test";
import { adminTest as test } from "../fixtures";
import { waitForQuickMemoEditor } from "./helpers";

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@example.com";

test.describe("Quick memo slash menu escapes editor clipping", () => {
  test("renders the full block-type menu when it overflows the editor surface", async ({
    page,
  }) => {
    test.setTimeout(150_000);

    await page.request.post("/api/dev/login", {
      data: { email: ADMIN_EMAIL },
    });

    await page.goto("/memos", { waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).toBeVisible();
    await page.waitForSelector(".memos-list", { timeout: 15_000 });

    const { editor } = await waitForQuickMemoEditor(page);
    await editor.click();
    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.type(`line ${index}`);
      await page.keyboard.press("Enter");
    }
    await page.keyboard.type("/");

    const menu = page.locator(".milkdown-slash-menu").first();
    await expect(menu).toHaveAttribute("data-show", "true");
    await expect(menu.getByText("Heading 2", { exact: true })).toBeVisible();

    const geometry = await page.evaluate(() => {
      const surface = document.querySelector<HTMLElement>(
        '[data-testid="quick-memo-editor-surface"]'
      );
      const menu = document.querySelector<HTMLElement>(".milkdown-slash-menu");
      if (!surface || !menu) {
        throw new Error("Quick memo surface or slash menu is missing");
      }
      const surfaceRect = surface.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const probeX = menuRect.left + Math.min(menuRect.width / 2, 40);
      const probeY = surfaceRect.top - 8;
      const topmost = document.elementFromPoint(probeX, probeY);

      return {
        menuTop: menuRect.top,
        menuBottom: menuRect.bottom,
        surfaceTop: surfaceRect.top,
        viewportHeight: window.innerHeight,
        probeInsideMenu: Boolean(topmost?.closest(".milkdown-slash-menu")),
      };
    });

    // The setup must keep exercising the regression: a tall menu flips above
    // the caret and crosses the editor surface's top edge.
    expect(geometry.menuTop).toBeLessThan(geometry.surfaceTop);
    expect(geometry.menuBottom).toBeLessThanOrEqual(geometry.viewportHeight + 1);
    // A point above the editor scroller must still hit the menu. When the menu
    // is mounted inside the editor DOM, the scroller and panel clip it here.
    expect(geometry.probeInsideMenu).toBe(true);
  });
});
