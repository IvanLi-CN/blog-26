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
    // The two composite shadows cannot be registered (`<shadow>` is not a
    // registerable syntax component), so they step. Every other token —
    // including `--nature-shadow-rgb` — must be scheduled.
    const notScheduled = changed.filter(
      (name) =>
        name !== "--nature-shadow" && name !== "--nature-shadow-strong" && !animated.includes(name)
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
    // One frame past the settle and both reads describe the same palette, so a
    // single comparison is deterministic here; polling only masks a stuck meta.
    const pair = await page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      const meta = document.querySelector('meta[name="theme-color"]');
      return {
        content: meta?.getAttribute("content") ?? null,
        token: getComputedStyle(document.documentElement).getPropertyValue("--nature-bg").trim(),
      };
    });
    expect(pair.token).toBe("rgb(15, 22, 19)");
    expect(pair.content).toBe(pair.token);
  });

  test("softens the content layer while the palette crosses", async ({ page }) => {
    await gotoLight(page);

    // Ink and surface meet mid-window, so the text and the page behind it are
    // both mid-grey (about 1.2:1) for a moment. The blur is what keeps that from
    // reading as dissolving glyphs, so it has to be present while they cross.
    const result = await page.evaluate(async () => {
      const requireElement = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element) throw new Error(`Missing ${selector}`);
        return element;
      };
      const layer = requireElement(".nature-content-layer");
      const ambient = requireElement(".nature-ambient");
      const ambientBefore = JSON.stringify(ambient.getBoundingClientRect());

      const root = document.documentElement;
      root.classList.add("theme-switching");
      void root.offsetWidth;
      root.setAttribute("data-ui-theme", "dark");

      // Hold every animation at the crossing so the sampled frame is the one
      // that matters, not whichever frame the machine happens to reach.
      for (const animation of document.getAnimations()) {
        animation.pause();
        const timing = animation.effect?.getComputedTiming();
        animation.currentTime = Number(timing?.delay ?? 0) + Number(timing?.duration ?? 360) * 0.4;
      }
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

      const during = getComputedStyle(layer).filter;
      const ambientDuring = JSON.stringify(ambient.getBoundingClientRect());
      root.classList.remove("theme-switching");
      return {
        during,
        after: getComputedStyle(layer).filter,
        geometryStable: ambientDuring === ambientBefore,
      };
    });

    expect(result.during).toContain("blur");
    expect(result.after).toBe("none");
    // `filter` creates a containing block; the fixed ambient layer must not be
    // re-anchored to the blurred element, which would rescale the background.
    expect(result.geometryStable).toBe(true);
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
    const dark = await read();

    expect(light.theme).toBe("light");
    expect(dark.theme).toBe("dark");
    // The scrollbar is painted from `currentColor`, so its value must equal what
    // the daisyUI base rule derives from the page ink. Comparing only the two
    // themes would also pass if some other rule set `scrollbar-color` directly
    // and the scrollbar had stopped tracking the ink again.
    const derived = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.color = getComputedStyle(document.documentElement).color;
      probe.style.scrollbarColor = "color-mix(in oklch, currentColor 35%, #0000)";
      document.body.append(probe);
      const value = getComputedStyle(probe).scrollbarColor;
      probe.remove();
      return value;
    });
    expect(dark.ink).not.toBe(light.ink);
    expect(dark.scrollbar).toBe(derived);
  });

  test("keeps the whole palette on the switch clock", async ({ page }) => {
    await gotoLight(page);

    // A late style recalc used to leave the ink at its old value until after the
    // class was gone, which both dragged the token transition past the switch and
    // made the components chase it with their own fades. Recording every
    // `transitionstart` across the whole window is what makes that observable;
    // sampling two instants can miss it.
    const result = await page.evaluate(async () => {
      let duringTokens = 0;
      const lateTokens: string[] = [];
      const lateComponentColours: string[] = [];
      const paletteColour = /^(color|background-color|border-.+-color|box-shadow)$/;
      const onStart = (event: TransitionEvent) => {
        const name = event.propertyName;
        const inSwitch = document.documentElement.classList.contains("theme-switching");
        if (name.startsWith("--nature-")) {
          if (inSwitch) duringTokens += 1;
          else lateTokens.push(name);
          return;
        }
        // `scrollbar-color` is excluded: it is transparent on these elements and
        // `transition: all` restarts it even when the theme is changed without
        // this mechanism at all.
        if (!inSwitch && paletteColour.test(name)) lateComponentColours.push(name);
      };
      document.addEventListener("transitionstart", onStart, true);
      document.querySelector<HTMLButtonElement>('button[data-theme-option="dark"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 2000));
      document.removeEventListener("transitionstart", onStart, true);
      return { duringTokens, lateTokens, lateComponentColours };
    });

    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
    // The tokens animate, inside the window...
    expect(result.duringTokens).toBeGreaterThan(30);
    // ...none of them starts late...
    expect(result.lateTokens).toEqual([]);
    // ...and the components have nothing left to chase.
    expect(result.lateComponentColours).toEqual([]);
  });

  test("does not animate under reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await gotoLight(page);

    // A Playwright round-trip after the click can land after a 420ms switch has
    // already finished, so polling `toHaveClass` would let a regression that
    // ignores the preference pass. Record the class from inside the page instead.
    const switched = await page.evaluate(async () => {
      let seen = false;
      const observer = new MutationObserver(() => {
        if (document.documentElement.classList.contains("theme-switching")) seen = true;
      });
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class"],
      });
      document.querySelector<HTMLButtonElement>('button[data-theme-option="dark"]')?.click();
      const duringCall = document.documentElement.classList.contains("theme-switching");
      await new Promise((resolve) => setTimeout(resolve, 600));
      observer.disconnect();
      return seen || duringCall;
    });

    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
    expect(switched).toBe(false);
  });

  test("does not animate a system preference change", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/posts/", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.setItem("theme", "system"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "light");
    await waitForThemeToggle(page);

    // Same race as the reduced-motion test: record the class in the page so the
    // observation cannot be outrun by the protocol round-trip.
    await page.evaluate(() => {
      const root = document.documentElement;
      delete root.dataset.themeSwitchSeen;
      new MutationObserver(() => {
        if (root.classList.contains("theme-switching")) root.dataset.themeSwitchSeen = "1";
      }).observe(root, { attributes: true, attributeFilter: ["class"] });
    });
    await page.emulateMedia({ colorScheme: "dark" });

    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
    await page.waitForTimeout(600);
    expect(
      await page.evaluate(() => document.documentElement.dataset.themeSwitchSeen ?? null)
    ).toBeNull();
  });
});
