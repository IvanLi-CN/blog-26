import type { Page } from "@playwright/test";

/**
 * Waits until the self-hosted public font payload has finished swapping in.
 *
 * Public pages paint the fallback stack first and swap to the Noto faces once
 * their unicode-range slices arrive. The swap is a real reflow: text metrics
 * change, so a header can move from one row to two and scroll anchoring can
 * rewrite a saved position. Geometry, scroll, and pixel-contrast assertions
 * must observe the settled typography instead of the fallback frame.
 *
 * Re-run this after any change that reveals text the page had not laid out yet
 * (for example a responsive breakpoint that un-hides the search field): those
 * characters start a fresh slice load and fall back until it lands.
 */
export async function settlePublicFonts(page: Page) {
  await page.evaluate(async () => {
    for (let remaining = 2; remaining > 0; remaining -= 1) {
      const frame = Promise.withResolvers<void>();
      requestAnimationFrame(() => frame.resolve());
      await frame.promise;
    }
    // Resolves once the slices queued by the layout above finish loading.
    await document.fonts.ready;
  });
  await page.waitForFunction(
    () => [...document.fonts].every((face) => face.status !== "loading"),
    undefined,
    { timeout: 15_000 }
  );
  // The swap lands one frame after the slices resolve; let layout settle.
  await page.evaluate(async () => {
    for (let remaining = 2; remaining > 0; remaining -= 1) {
      const frame = Promise.withResolvers<void>();
      requestAnimationFrame(() => frame.resolve());
      await frame.promise;
    }
  });
}
