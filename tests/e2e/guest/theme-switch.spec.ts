import { expect, type Page, test } from "@playwright/test";

const SWITCH_CLASS = "theme-switching";

/**
 * The toggle is server-rendered with an empty placeholder span and swaps in its
 * icon once the island hydrates; clicking before that silently does nothing.
 * Wait for that control's own hydrated marker rather than a fixed delay.
 */
async function waitForThemeToggle(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLButtonElement>("button[data-theme-option]")).some(
          (button) => button.querySelector("svg") !== null
        )
      )
    )
    .toBe(true);
  await expect(page.locator('button[title="Dark"]').first()).toBeVisible();
}

async function gotoLight(page: Page, route = "/posts/") {
  await page.goto(route, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.setItem("theme", "light"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "light");
  await waitForThemeToggle(page);
}

async function clickDark(page: Page) {
  await page.locator('button[title="Dark"]').first().click();
}

test.describe("theme switch", () => {
  test("interpolates surface and ink on one clock", async ({ page }) => {
    await gotoLight(page);

    // Read the transitions the switch actually scheduled. This is the mechanism
    // itself, so it holds regardless of how many frames the machine renders.
    const scheduled = await page.evaluate(() => {
      const target = document.querySelector<HTMLButtonElement>('button[data-theme-option="dark"]');
      target?.click();
      return document.getAnimations().map((animation) => {
        const transition = animation as CSSTransition;
        const timing = animation.effect?.getComputedTiming();
        return {
          property: transition.transitionProperty,
          duration: Number(timing?.duration ?? 0),
          delay: Number(timing?.delay ?? 0),
        };
      });
    });

    const surface = scheduled.find((item) => item.property === "--nature-bg");
    const ink = scheduled.find((item) => item.property === "--nature-text");
    // Both halves of the palette share one timeline: an ink that lags behind or
    // steps instead of blending is what used to read as a flicker.
    expect(surface?.duration).toBeGreaterThan(0);
    expect(ink?.duration).toBe(surface?.duration);
    expect(ink?.delay).toBe(0);

    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
    await expect(page.locator("html")).not.toHaveClass(new RegExp(SWITCH_CLASS));
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--nature-bg").trim()
      )
    ).toBe("rgb(15, 22, 19)");
  });

  test("animates every token that changes between themes", async ({ page }) => {
    await gotoLight(page);

    // A token missing from the transition lists snaps instead of blending, and
    // that reads as one element flipping while the rest of the page drifts.
    // Diff the two palettes and require the switch to have scheduled each key.
    const { changed, animated } = await page.evaluate(() => {
      const readBlock = (selector: string) => {
        const values = new Map<string, string>();
        for (const sheet of Array.from(document.styleSheets)) {
          let rules: CSSRuleList;
          try {
            rules = sheet.cssRules;
          } catch {
            continue;
          }
          for (const rule of Array.from(rules)) {
            if ((rule as CSSStyleRule).selectorText !== selector) continue;
            const style = (rule as CSSStyleRule).style;
            for (const name of Array.from(style)) {
              if (name.startsWith("--nature-")) values.set(name, style.getPropertyValue(name));
            }
          }
        }
        return values;
      };

      const light = readBlock(":root");
      const dark = readBlock('html[data-ui-theme="dark"]');
      const differing = [...dark.keys()].filter(
        (name) => light.has(name) && light.get(name) !== dark.get(name)
      );

      Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
        .find((button) => button.title === "Dark")
        ?.click();

      const scheduled = document
        .getAnimations()
        .map((animation) => (animation as CSSTransition).transitionProperty)
        .filter((property): property is string => typeof property === "string");

      return { changed: differing, animated: scheduled };
    });

    expect(changed.length).toBeGreaterThan(30);
    expect(animated.length).toBeGreaterThan(0);
    // `syntax: "<shadow>"` is not interpolable in every engine, so the shadow
    // tokens step instead of blending. Everything else must be scheduled.
    const notScheduled = changed.filter(
      (name) => !name.startsWith("--nature-shadow") && !animated.includes(name)
    );
    expect(notScheduled).toEqual([]);
  });

  test("settles theme-color at the new background", async ({ page }) => {
    await gotoLight(page);

    await clickDark(page);
    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
    // The settle timer republishes the chrome colour once the palette lands, so
    // wait for the switch to end before comparing it with the final token.
    await expect(page.locator("html")).not.toHaveClass(new RegExp(SWITCH_CLASS));
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const meta = document.querySelector('meta[name="theme-color"]');
            const background = getComputedStyle(document.documentElement)
              .getPropertyValue("--nature-bg")
              .trim();
            return meta?.getAttribute("content") === background;
          }),
        { timeout: 15_000 }
      )
      .toBe(true);
  });

  test("keeps the native scrollbar in step with the page ink", async ({ page }) => {
    await gotoLight(page);

    const read = () =>
      page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return {
          theme: document.documentElement.dataset.uiTheme,
          ink: style.color,
          scrollbar: style.scrollbarColor,
        };
      });

    await page.waitForTimeout(500);
    const light = await read();
    await clickDark(page);
    await expect(page.locator("html")).not.toHaveClass(new RegExp(SWITCH_CLASS));
    await page.waitForTimeout(300);
    const dark = await read();

    expect(light.theme).toBe("light");
    expect(dark.theme).toBe("dark");
    // The scrollbar is painted from `currentColor`. Before `html` carried an ink
    // of its own it kept one colour across both themes and visibly moved out of
    // step with the page, which read as the scrollbar flickering.
    expect(dark.ink).not.toBe(light.ink);
    expect(dark.scrollbar).not.toBe(light.scrollbar);
  });

  test("leaves no colour transition running once the switch settles", async ({ page }) => {
    await gotoLight(page);

    await clickDark(page);
    await expect(page.locator("html")).not.toHaveClass(new RegExp(SWITCH_CLASS));

    const running = () =>
      page.evaluate(
        () =>
          document.getAnimations().filter((animation) => {
            const property = (animation as CSSTransition).transitionProperty;
            return typeof property === "string" && property.length > 0;
          }).length
      );

    // The tokens settle with the class, and the components' own colour
    // transitions have nothing left to chase. A late style recalc used to
    // restart them a second later, so the page kept repainting well after it
    // looked finished; hold the window open and require it stays quiet.
    await expect.poll(running).toBe(0);
    await page.waitForTimeout(1200);
    expect(await running()).toBe(0);
  });

  test("does not animate under reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await gotoLight(page);

    await clickDark(page);

    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
    await expect(page.locator("html")).not.toHaveClass(new RegExp(SWITCH_CLASS));
  });

  test("does not animate a system preference change", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/posts/", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.setItem("theme", "system"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "light");
    await waitForThemeToggle(page);

    await page.emulateMedia({ colorScheme: "dark" });

    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
    await expect(page.locator("html")).not.toHaveClass(new RegExp(SWITCH_CLASS));
  });
});
