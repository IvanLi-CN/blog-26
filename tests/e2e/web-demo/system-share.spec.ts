import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

declare global {
  interface Window {
    recordSystemShareSuccessToast: (geometry: {
      noticeTop: number;
      noticeBottom: number;
      headerBottom: number | null;
    }) => void;
    /** Written by the destination-page measurement script, read by the assertion. */
    __destinationNoticeGeometry?: {
      noticeTop: number;
      noticeHeight: number;
    };
    /** Progress-bar box plus the card box it must stay inside. */
    __destinationProgressBar?: {
      left: number;
      right: number;
      bottom: number;
      noticeLeft: number;
      noticeRight: number;
      noticeBottom: number;
    };
  }
}

async function clearPendingShare(page: import("@playwright/test").Page) {
  await page.goto("/share?d_persona=admin&d_share=text", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("system-share-page")).toBeVisible({ timeout: 15_000 });
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("ivan-console-system-share", 2);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains("pending")) {
            request.result.createObjectStore("pending");
          }
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("pending", "readwrite");
          transaction.objectStore("pending").clear();
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => {
            database.close();
            reject(transaction.error);
          };
          transaction.onabort = () => {
            database.close();
            reject(transaction.error);
          };
        };
      })
  );
}

async function expectSharePage(page: import("@playwright/test").Page) {
  await expect(page.getByTestId("system-share-page")).toBeVisible({ timeout: 15_000 });
}

async function readPendingIdentity(page: import("@playwright/test").Page) {
  return page.evaluate(
    () =>
      new Promise<string | null>((resolve, reject) => {
        const request = indexedDB.open("ivan-console-system-share", 2);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const read = database
            .transaction("pending", "readonly")
            .objectStore("pending")
            .get("current");
          read.onsuccess = () => {
            database.close();
            resolve(read.result?.submissionId ?? null);
          };
          read.onerror = () => {
            database.close();
            reject(read.error);
          };
        };
      })
  );
}

async function readPendingText(page: import("@playwright/test").Page) {
  return page.evaluate(
    () =>
      new Promise<string | null>((resolve, reject) => {
        const request = indexedDB.open("ivan-console-system-share", 2);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const read = database
            .transaction("pending", "readonly")
            .objectStore("pending")
            .get("current");
          read.onsuccess = () => {
            database.close();
            resolve(typeof read.result?.text === "string" ? read.result.text : null);
          };
          read.onerror = () => {
            database.close();
            reject(read.error);
          };
        };
      })
  );
}

type ShareLayoutSnapshot = {
  viewport: { width: number; height: number };
  document: { clientWidth: number; scrollWidth: number; scrollHeight: number; scrollTop: number };
  main: { left: number; right: number; top: number; bottom: number };
  form: { left: number; right: number; top: number; bottom: number };
  editor: { left: number; right: number; top: number; bottom: number; height: number };
  editorMeta: { left: number; right: number; top: number; bottom: number; height: number };
  submit: { left: number; right: number; top: number; bottom: number; height: number };
  visibility: { top: number; bottom: number; height: number };
  bodyOverflow: { overflowX: string; overflowY: string; overscrollBehaviorY: string };
  editorBody: { overflowY: string; overscrollBehaviorY: string };
};

async function readShareLayout(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const rect = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`Missing layout element: ${selector}`);
      const box = element.getBoundingClientRect();
      return {
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        height: box.height,
      };
    };
    const scroll = document.scrollingElement ?? document.documentElement;
    const editorBody = document.querySelector<HTMLElement>(
      '[data-testid="system-share-memo-editor-body"]'
    );
    if (!editorBody) throw new Error("Missing share editor body");
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      document: {
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: scroll.scrollHeight,
        scrollTop: scroll.scrollTop,
      },
      main: rect('[data-testid="system-share-page"]'),
      form: rect('[data-testid="system-share-memo-editor"]'),
      editor: rect('[data-testid="system-share-memo-editor-surface"]'),
      editorMeta: rect('[data-testid="system-share-memo-editor-meta"]'),
      submit: rect('[data-testid="system-share-submit"]'),
      visibility: rect(".quick-memo-edit-visibility"),
      bodyOverflow: {
        overflowX: getComputedStyle(document.body).overflowX,
        overflowY: getComputedStyle(document.body).overflowY,
        overscrollBehaviorY: getComputedStyle(document.body).overscrollBehaviorY,
      },
      editorBody: {
        overflowY: getComputedStyle(editorBody).overflowY,
        overscrollBehaviorY: getComputedStyle(editorBody).overscrollBehaviorY,
      },
    } satisfies ShareLayoutSnapshot;
  });
}

async function synthesizeTouchScroll(
  page: import("@playwright/test").Page,
  selector: string,
  distance: number
) {
  const point = await page.evaluate(
    ({ targetSelector, distance: gestureDistance }) => {
      const target = document.querySelector<HTMLElement>(targetSelector);
      const scroll = document.scrollingElement ?? document.documentElement;
      if (!target) throw new Error(`Missing touch target: ${targetSelector}`);
      const maxScrollTop = Math.max(0, scroll.scrollHeight - window.innerHeight);
      const gestureHeadroom = Math.abs(gestureDistance);
      target.scrollIntoView({ block: "center", inline: "nearest" });
      const centeredBox = target.getBoundingClientRect();
      const targetDocumentTop = centeredBox.top + scroll.scrollTop;
      const minScrollTop = Math.min(gestureHeadroom, maxScrollTop);
      const maxScrollTopWithHeadroom = Math.max(minScrollTop, maxScrollTop - gestureHeadroom);
      const preferredScrollTop = targetDocumentTop - window.innerHeight / 2;
      scroll.scrollTop = Math.max(
        minScrollTop,
        Math.min(maxScrollTopWithHeadroom, preferredScrollTop)
      );
      const box = target.getBoundingClientRect();
      return {
        x: Math.max(2, Math.min(window.innerWidth - 2, box.left + box.width / 2)),
        y: Math.max(2, Math.min(window.innerHeight - 2, box.top + Math.min(24, box.height / 2))),
        before: scroll.scrollTop,
        maxScrollTop,
      };
    },
    { targetSelector: selector, distance }
  );
  expect(point.maxScrollTop).toBeGreaterThan(0);

  const before = await page.evaluate(() => {
    const scroll = document.scrollingElement ?? document.documentElement;
    return scroll.scrollTop;
  });
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  try {
    await client.send("Input.synthesizeScrollGesture", {
      x: point.x,
      y: point.y,
      yDistance: distance,
      speed: 1000,
      gestureSourceType: "default",
    });
  } finally {
    await client.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await client.detach();
  }
  await page.waitForTimeout(100);
  const after = await page.evaluate(() => {
    const scroll = document.scrollingElement ?? document.documentElement;
    return scroll.scrollTop;
  });
  return { ...point, before, after };
}

test.describe("Console system share Web Demo", () => {
  test.describe.configure({ timeout: 60_000 });

  test("offers the share scenes on the product Inspector, not the admin one", async ({ page }) => {
    await page.goto("/share?d_persona=admin&d_scene=system-share-confirmation", {
      waitUntil: "domcontentloaded",
    });
    await expect(page.locator('body[data-web-demo-inspector-app="public"]')).toHaveAttribute(
      "data-web-demo-inspector-open",
      /^(true|false)$/
    );
    // `/share` is a product route even in the console build, so the branded admin
    // Inspector must not appear here.
    await expect(page.locator('body[data-web-demo-inspector-app="admin"]')).toHaveCount(0);
    await expect(page.getByTestId("system-share-page")).toBeVisible({ timeout: 15_000 });
    const trigger = page.getByTestId("web-demo-inspector-trigger");
    if (await trigger.isVisible()) await trigger.click();
    await expect(page.getByTestId("web-demo-inspector-scene-select")).toContainText("系统分享");
  });

  test("switches the share identity without leaving the page", async ({ page }) => {
    await clearPendingShare(page);
    await page.goto("/share?d_persona=guest&d_scene=system-share-confirmation&d_delay=normal", {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByTestId("system-share-auth-required")).toBeVisible({
      timeout: 15_000,
    });
    const trigger = page.getByTestId("web-demo-inspector-trigger");
    if (await trigger.isVisible()) await trigger.click();

    await page.getByTestId("web-demo-persona-admin").click();
    await expect(page.getByTestId("system-share-page")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("system-share-auth-required")).toHaveCount(0);

    // The reverse direction must remove the form instead of leaving an admin
    // surface under a signed-out identity.
    await page.getByTestId("web-demo-persona-guest").click();
    await expect(page.getByTestId("system-share-auth-required")).toBeVisible();
    await expect(page.getByTestId("system-share-page")).toHaveCount(0);
  });

  // Walking eleven presets, each with its own document load, exceeds the default
  // per-test budget; the assertions themselves are all bounded.
  test("reaches every share preset surface from its own URL", async ({ page }) => {
    test.setTimeout(180_000);
    // The Inspector advertises twelve share presets. Each one names a state, so a
    // preset that renders a different surface than its label promises is a defect
    // the Inspector cannot show. This walks them without waiting for the two that
    // publish, which the dedicated tests below cover in full.
    const expected = [
      { scene: "system-share-loading", surface: "system-share-loading" },
      { scene: "system-share-confirmation", surface: "system-share-page" },
      { scene: "system-share-error", surface: "system-share-page" },
      { scene: "system-share-response-loss", surface: "system-share-page" },
      { scene: "system-share-clipping", surface: "system-share-page" },
      { scene: "system-share-attachments", surface: "system-share-page" },
      { scene: "system-share-empty", surface: "system-share-empty" },
      { scene: "system-share-storage-failure", surface: "system-share-error" },
      // These two presets are authored for a signed-out visitor: under an admin
      // identity the pending branch wins and they render the form instead. The
      // Inspector switches the persona with them; a URL must do the same.
      {
        scene: "system-share-auth-required",
        surface: "system-share-auth-required",
        persona: "guest",
      },
      { scene: "system-share-guest", surface: "system-share-auth-required", persona: "guest" },
    ] as const;
    for (const entry of expected) {
      const { scene, surface } = entry;
      const persona = "persona" in entry ? entry.persona : "admin";
      await clearPendingShare(page);
      await page.goto(`/share?d_persona=${persona}&d_scene=${scene}`, {
        waitUntil: "domcontentloaded",
      });
      // The preset seeds (or deliberately does not seed) the slot after the read
      // settles, so wait for the surface rather than sampling once.
      await expect(page.getByTestId(surface)).toBeVisible({ timeout: 20_000 });
      // And it must not quietly resolve to a different state.
      const others = [
        "system-share-empty",
        "system-share-error",
        "system-share-auth-required",
      ].filter((id) => id !== surface);
      for (const other of others) {
        await expect(page.getByTestId(other)).toHaveCount(0);
      }
    }
  });

  test("shows a structured reading state while the pending share loads", async ({ page }) => {
    // Two slow document loads (the seeded form, then the delayed read) plus the
    // geometry assertions exceed the default budget under parallel workers.
    test.setTimeout(120_000);
    await clearPendingShare(page);
    await page.goto("/share?d_persona=admin&d_share=url&d_delay=slow", {
      waitUntil: "domcontentloaded",
    });
    const loading = page.getByTestId("system-share-loading");
    await expect(loading).toBeVisible();
    await expect(loading).toHaveAttribute("aria-busy", "true");
    await expect(loading.getByRole("heading", { name: "发布 Memo" })).toBeVisible();
    await expect(loading.getByRole("status")).toContainText("正在读取待处理分享…");
    await expect(loading.locator(".nature-spinner")).toHaveCount(1);
    // The placeholder mirrors the populated form: the editor surface and its
    // attachment column exist already, so the page does not reshuffle on load.
    await expect(loading.getByRole("heading", { name: "编辑 Memo" })).toBeVisible();
    await expect(loading.locator(".system-share-reading-editor")).toBeVisible();
    await expect(loading.locator(".system-share-memo-attachments")).toBeVisible();
    await expect(loading.locator(".system-share-reading-footer")).toBeVisible();
    await expect(loading.locator(".system-share-reading-body")).toHaveAttribute(
      "aria-hidden",
      "true"
    );
    await expectSharePage(page);
    // The populated page reuses the same two structural regions.
    await expect(page.getByRole("heading", { name: "编辑 Memo" })).toBeVisible();
    await expect(page.locator(".system-share-memo-attachments")).toBeVisible();
  });

  test("keeps the page layout fixed while the publish notice appears", async ({ page }) => {
    await clearPendingShare(page);
    await page.goto("/share?d_persona=admin&d_share=text&d_delay=slow", {
      waitUntil: "domcontentloaded",
    });
    await expectSharePage(page);
    const before = await page.getByTestId("system-share-memo-editor").boundingBox();
    const headerBefore = await page.locator(".system-share-page-header").boundingBox();
    if (!before || !headerBefore) throw new Error("Missing confirmation layout");
    const paddingBefore = await page
      .getByTestId("system-share-page")
      .evaluate((element) => getComputedStyle(element).paddingTop);
    const heightBefore = await page.evaluate(
      () => (document.scrollingElement ?? document.documentElement).scrollHeight
    );
    await page.getByTestId("system-share-submit").click();
    await expect(page.getByTestId("system-share-toast-progress")).toBeVisible();
    const during = await page.getByTestId("system-share-memo-editor").boundingBox();
    const headerDuring = await page.locator(".system-share-page-header").boundingBox();
    if (!during || !headerDuring) throw new Error("Missing layout after the notice appeared");
    // A layout-neutral notice cannot move the page; the panel's own 2px hover
    // lift is unrelated to the notice.
    expect(Math.abs(during.y - before.y)).toBeLessThanOrEqual(3);
    expect(Math.abs(headerDuring.y - headerBefore.y)).toBeLessThanOrEqual(3);
    const heightDuring = await page.evaluate(
      () => (document.scrollingElement ?? document.documentElement).scrollHeight
    );
    expect(heightDuring).toBe(heightBefore);
    const paddingDuring = await page
      .getByTestId("system-share-page")
      .evaluate((element) => getComputedStyle(element).paddingTop);
    expect(paddingDuring).toBe(paddingBefore);
    await expect(page).toHaveURL(/\/memos\/console-demo-created-\d+$/, { timeout: 15_000 });
  });

  test("publishes the failure preset once and stays on the failure", async ({ page }) => {
    await clearPendingShare(page);
    // No `d_submission`: this is the preset driving itself, which is exactly the
    // path where a second automatic publish would turn the failure into a success.
    await page.goto("/share?d_persona=admin&d_scene=system-share-error", {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByTestId("system-share-toast-error")).toBeVisible({ timeout: 15_000 });
    // Hold past the auto-publish delay plus the scene's fetch delay; the failure
    // must not resolve into a navigation on its own.
    await page.waitForTimeout(6_000);
    await expect(page).toHaveURL(/\/share\?/);
    await expect(page.getByTestId("system-share-toast-error")).toBeVisible();
    await expect(page.getByTestId("system-share-toast-success")).toHaveCount(0);
  });

  test("keeps the publish notice fixed on screen while the page scrolls", async ({ page }) => {
    // A short viewport guarantees real scroll range; the form fits 393x852.
    await page.setViewportSize({ width: 393, height: 600 });
    await clearPendingShare(page);
    await page.goto(
      `/share?d_persona=admin&d_share=text&d_scene=system-share-response-loss&d_delay=slow`,
      { waitUntil: "domcontentloaded" }
    );
    await expectSharePage(page);
    await page.getByTestId("system-share-submit").click();
    const notice = page.getByTestId("system-share-toast-error");
    await expect(notice).toBeVisible();
    const before = await page.locator(".system-share-toast").boundingBox();
    if (!before) throw new Error("Missing notice box");
    const beforeScroll = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(beforeScroll);
    const after = await page.locator(".system-share-toast").boundingBox();
    if (!after) throw new Error("Missing notice box after scrolling");
    // Scrolling must not move the notice relative to the user.
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator(".system-share-toast")).toHaveCount(1);
  });

  test("places the publish notice at its derived offset at every width", async ({ page }) => {
    // Four viewports, each with its own cleared slot, slow load and publish.
    test.setTimeout(180_000);
    for (const size of [
      { width: 1440, height: 1000 },
      { width: 768, height: 1024 },
      { width: 393, height: 852 },
      { width: 360, height: 740 },
    ]) {
      await page.setViewportSize(size);
      await clearPendingShare(page);
      await page.goto("/share?d_persona=admin&d_share=url&d_delay=slow", {
        waitUntil: "domcontentloaded",
      });
      await expectSharePage(page);
      await page.getByTestId("system-share-submit").click();
      await expect(page.getByTestId("system-share-toast-progress")).toBeVisible();
      // Measure the settled box; the zoom transition scales the card briefly.
      await expect
        .poll(
          () =>
            page
              .locator(".system-share-toast")
              .first()
              .evaluate((element) => getComputedStyle(element).transform),
          { timeout: 5_000 }
        )
        .toBe("none");
      const geometry = await page.evaluate(() => {
        const rect = (selector: string) => {
          const element = document.querySelector<HTMLElement>(selector);
          if (!element) throw new Error(`Missing element: ${selector}`);
          const box = element.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
        };
        return {
          viewport: { width: window.innerWidth, height: window.innerHeight },
          notice: rect(".system-share-toast"),
          header: rect(".system-share-page-header"),
          submit: rect('[data-testid="system-share-submit"]'),
        };
      });
      // The place is a fixed constant derived from the header's design geometry,
      // never measured from the live header.
      if (geometry.viewport.width >= 1024) {
        expect(geometry.notice.top).toBeGreaterThanOrEqual(20);
        expect(geometry.notice.top).toBeLessThanOrEqual(24);
      } else {
        // Chromium reports no safe-area inset, leaving the `12px` inset.
        expect(geometry.notice.top).toBeGreaterThanOrEqual(8);
        expect(geometry.notice.top).toBeLessThanOrEqual(16);
      }
      expect(geometry.notice.top).toBeLessThan(geometry.header.bottom);
      expect(geometry.notice.bottom).toBeLessThan(geometry.viewport.height / 2);
      const center = (geometry.notice.left + geometry.notice.right) / 2;
      expect(Math.abs(center - geometry.viewport.width / 2)).toBeLessThanOrEqual(2);
      expect(geometry.notice.bottom).toBeLessThan(geometry.submit.top);
      await expect(page).toHaveURL(/\/memos\/console-demo-created-\d+$/, { timeout: 15_000 });
    }
  });

  test("persists edits through refresh and publishes into the returned detail", async ({
    page,
  }) => {
    await clearPendingShare(page);
    await page.goto("/share?d_persona=admin&d_share=file&d_delay=slow", {
      waitUntil: "domcontentloaded",
    });
    await expectSharePage(page);
    const originalShare = page.getByTestId("system-share-original");
    await expect(originalShare).toBeVisible();
    await expect(page.getByTestId("system-share-memo-editor")).toBeVisible();
    await expect(page.getByTestId("system-share-memo-editor").locator(".ProseMirror")).toHaveCount(
      1
    );
    await expect(page.getByLabel("标题")).toHaveCount(0);
    await expect(page.getByLabel("网址（可选）")).toHaveCount(0);
    await expect(page.getByLabel("添加 Memo 标签")).toHaveCount(0);
    await expect(page.getByTestId("system-share-memo-editor-surface")).toContainText(
      "把这段文字整理成一条可以继续编辑的闪念。"
    );
    await originalShare.getByTestId("system-share-original-toggle").click();
    await expect(originalShare).toHaveAttribute("open", "");
    await expect(originalShare).toContainText("分享附件.txt");
    await expect(originalShare).toContainText("把这段文字整理成一条可以继续编辑的闪念。");
    const editor = page.getByTestId("system-share-memo-editor").locator(".ProseMirror");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText("刷新后仍然保留在唯一 Memo 编辑框内的内容。");
    await expect
      .poll(() => readPendingText(page), { timeout: 5_000 })
      .toContain("刷新后仍然保留在唯一 Memo 编辑框内的内容。");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expectSharePage(page);
    await expect(page.getByTestId("system-share-memo-editor-surface")).toContainText(
      "刷新后仍然保留在唯一 Memo 编辑框内的内容。"
    );
    await page.getByTestId("system-share-original-toggle").click();
    await expect(page.getByTestId("system-share-original")).toContainText("会议记录附件");
    await page.getByTestId("system-share-submit").click();
    await expect(page.getByTestId("system-share-toast-progress")).toBeVisible();
    await expect(editor).toHaveAttribute("contenteditable", "false");
    // The notice is delivered across the navigation instead of holding the
    // confirmation page open. Assert the notice before the URL so its bounded
    // auto-dismiss cannot race the navigation assertions under parallel load.
    await expect(page.getByTestId("system-share-toast-success")).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/memos\/console-demo-created-\d+$/);
    await expect(page.getByTestId("system-share-toast-success")).toContainText("发布成功");
  });

  test("keeps a clipping URL in the single Memo content field", async ({ page }) => {
    await clearPendingShare(page);
    await page.goto("/share?d_persona=admin&d_share=url", {
      waitUntil: "domcontentloaded",
    });
    await expectSharePage(page);
    await expect(page.getByTestId("system-share-classification")).toHaveCount(0);
    await expect(page.getByTestId("system-share-memo-editor-surface")).toContainText(
      "https://example.com/reading-note"
    );
    await expect(page.getByTestId("system-share-memo-editor-surface")).toContainText(
      "分享时附带的剪藏备注。"
    );
    await expect(page.getByTestId("system-share-memo-editor-surface")).toContainText("#剪藏");
  });

  test("clears the pending slot before navigating to the created Memo", async ({ page }) => {
    await clearPendingShare(page);
    const submissionId = randomUUID();
    await page.goto(`/share?d_persona=admin&d_share=url&d_submission=${submissionId}`, {
      waitUntil: "domcontentloaded",
    });
    await expectSharePage(page);
    const editor = page.getByTestId("system-share-memo-editor").locator(".ProseMirror");
    await expect(editor).toContainText("#剪藏");
    expect(await readPendingIdentity(page)).toBe(submissionId);
    // The finished slot is cleared before leaving, so a reload of the detail
    // page cannot reopen the published share.
    await page.getByTestId("system-share-submit").click();
    await expect(page).toHaveURL(/\/memos\/console-demo-created-\d+$/);
    expect(await readPendingIdentity(page)).toBeNull();
  });

  test("navigates immediately and carries the notice to the detail page", async ({ page }) => {
    await clearPendingShare(page);
    await page.addInitScript(() => {
      // Record only that the notice appeared on the destination document: it
      // auto-dismisses, so a later locator query can legitimately miss it.
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[data-testid="system-share-toast-success"]')) return;
        if (!window.location.pathname.startsWith("/memos/")) return;
        void window.recordSystemShareSuccessToast({
          noticeTop: 0,
          noticeBottom: 0,
          headerBottom: null,
        });
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    const submissionId = randomUUID();
    let noticeSeen = false;
    await page.exposeBinding("recordSystemShareSuccessToast", () => {
      noticeSeen = true;
    });
    await page.goto(
      `/share?d_persona=admin&d_share=text&d_submission=${submissionId}&d_delay=slow`,
      {
        waitUntil: "domcontentloaded",
      }
    );
    await expectSharePage(page);
    // The old implementation held this document open for 1.15 s after the response
    // arrived. Measure that hold directly instead of the total click-to-URL time:
    // the scene's own fetch delay and CI scheduling would otherwise dominate, and a
    // wall-clock bound either misses the hold or flakes under parallel load.
    // Install the probe on the confirmation document right before submitting. The
    // removed hold kept this document open so the administrator could read a success
    // notice here; asserting the notice never appears on `/share` is deterministic,
    // unlike a wall-clock budget that the fetch delay and CI scheduling both move.
    await page.evaluate(() => {
      sessionStorage.removeItem("e2e-success-on-share");
      const check = () => {
        if (!window.location.pathname.startsWith("/share")) return;
        const toast = document.querySelector('[data-testid="system-share-toast-success"]');
        if (!toast) return;
        sessionStorage.setItem("e2e-success-on-share", "true");
      };
      const tick = () => {
        check();
        if (!sessionStorage.getItem("e2e-success-on-share")) requestAnimationFrame(tick);
      };
      new MutationObserver(check).observe(document, { childList: true, subtree: true });
      requestAnimationFrame(tick);
    });
    await page.getByTestId("system-share-submit").click();
    // `toHaveURL` retries against the live URL; `waitForURL` races the navigation
    // under parallel load and reports a timeout after the document already moved.
    await expect(page).toHaveURL(/\/memos\/console-demo-created-\d+$/, { timeout: 20_000 });
    // The success notice was never rendered on the confirmation document, so the
    // navigation did not wait for it to be perceived.
    expect(await page.evaluate(() => sessionStorage.getItem("e2e-success-on-share"))).toBeNull();
    // The confirmation page did not hold the navigation to display the notice.
    expect(page.url()).toMatch(/\/memos\/console-demo-created-\d+$/);
    // And the notice was delivered to that destination document.
    await expect.poll(() => noticeSeen, { timeout: 15_000 }).toBe(true);
    // It does not linger: the auto-dismiss removes it without user action.
    await expect(page.getByTestId("system-share-toast-success")).toHaveCount(0, { timeout: 8_000 });
  });

  test("places the destination notice at its derived desktop offset", async ({ page }) => {
    // Publish, then let the destination consume the real handoff: this exercises
    // the same path a real publish takes, and needs no fixture slug.
    await clearPendingShare(page);
    await page.addInitScript(() => {
      // Keep re-measuring while the notice exists, so the recorded value is a
      // settled one rather than the first frame of the zoom transition.
      const measure = () => {
        const notice = document.querySelector<HTMLElement>(".system-share-toast");
        if (!notice) return;
        if (!window.location.pathname.startsWith("/memos/")) return;
        if (getComputedStyle(notice).transform !== "none") return;
        const box = notice.getBoundingClientRect();
        window.__destinationNoticeGeometry = {
          noticeTop: box.top,
          noticeHeight: box.height,
        };
        const bar = document
          .querySelector<HTMLElement>(".Toastify__progress-bar")
          ?.getBoundingClientRect();
        if (bar) {
          window.__destinationProgressBar = {
            left: bar.left,
            right: bar.right,
            bottom: bar.bottom,
            noticeLeft: box.left,
            noticeRight: box.right,
            noticeBottom: box.bottom,
          };
        }
      };
      const observer = new MutationObserver(measure);
      observer.observe(document, { childList: true, subtree: true });
      window.addEventListener("resize", measure);
      const tick = () => {
        measure();
        window.requestAnimationFrame(tick);
      };
      tick();
    });
    await page.goto("/share?d_persona=admin&d_share=text&d_delay=normal", {
      waitUntil: "domcontentloaded",
    });
    await expectSharePage(page);
    await page.getByTestId("system-share-submit").click();
    await page.waitForURL(/\/memos\/console-demo-created-\d+$/, {
      waitUntil: "domcontentloaded",
      timeout: 15_000,
    });
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (window as unknown as { __destinationNoticeGeometry?: unknown })
                .__destinationNoticeGeometry ?? null
          ),
        { timeout: 15_000 }
      )
      .not.toBeNull();
    const geometry = (await page.evaluate(
      () =>
        (window as unknown as { __destinationNoticeGeometry?: unknown }).__destinationNoticeGeometry
    )) as {
      noticeTop: number;
      noticeHeight: number;
    };
    // Fixed top derived from the header card: 12 + (63 - 43) / 2. The notice
    // never reads the live header, so the assertion is the constant itself.
    expect(geometry.noticeTop).toBeGreaterThanOrEqual(20);
    expect(geometry.noticeTop).toBeLessThanOrEqual(24);
    // The card is sized by its text row: the close button's hit area is drawn
    // outside the visual box and must not grow the card.
    expect(geometry.noticeHeight).toBeLessThanOrEqual(52);
    // The progress bar is positioned inside the card and clipped by its rounded
    // bottom, so it never paints across the border or past the corners.
    const bar = await page.evaluate(() => window.__destinationProgressBar ?? null);
    if (!bar) throw new Error("the success notice did not render its progress bar");
    expect(bar.left).toBeGreaterThanOrEqual(bar.noticeLeft + 0.5);
    expect(bar.right).toBeLessThanOrEqual(bar.noticeRight - 0.5 + 0.001);
    expect(bar.bottom).toBeLessThanOrEqual(bar.noticeBottom - 0.5);
    // And it does not linger: the auto-dismiss removes it without user action.
    await expect(page.getByTestId("system-share-toast-success")).toHaveCount(0, { timeout: 8_000 });
  });

  test("places the mobile notice on the site header first row", async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await clearPendingShare(page);
    await page.goto("/share?d_persona=admin&d_share=text&d_delay=normal", {
      waitUntil: "domcontentloaded",
    });
    await expectSharePage(page);
    await page.getByTestId("system-share-submit").click();
    await page.waitForURL(/\/memos\/console-demo-created-\d+$/, {
      waitUntil: "domcontentloaded",
      timeout: 15_000,
    });
    const notice = page.locator(".system-share-toast");
    await expect(page.getByTestId("system-share-toast-success")).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(() => notice.evaluate((element) => getComputedStyle(element).transform))
      .toBe("none");
    const box = await notice.boundingBox();
    const brand = await page.locator(".nature-site-header .nature-brand-link").boundingBox();
    if (!box || !brand) throw new Error("missing mobile notice or header first row");
    // Fixed top that centres the notice on the first row at this width.
    expect(box.y).toBeGreaterThanOrEqual(20);
    expect(box.y).toBeLessThanOrEqual(24);
    // Linux font metrics measure ~3.53px here; keep the original 4px visual
    // tolerance rather than tightening it without a layout change.
    expect(Math.abs(box.y + box.height / 2 - (brand.y + brand.height / 2))).toBeLessThanOrEqual(4);
  });

  test("keeps a guest share local and preserves the return path for login", async ({ page }) => {
    await clearPendingShare(page);
    await page.goto("/share?d_persona=guest&d_share=text", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("system-share-auth-required")).toBeVisible();
    await expect(page.getByTestId("system-share-auth-required").getByRole("link")).toHaveAttribute(
      "href",
      "/admin/?returnTo=%2Fshare"
    );
    expect(await readPendingIdentity(page)).toBe("00000000-0000-4000-8000-000000000005");
  });

  test("persists an edited clipping URL and keeps a memo edit after refresh", async ({ page }) => {
    await clearPendingShare(page);
    await page.goto("/share?d_persona=admin&d_share=url", {
      waitUntil: "domcontentloaded",
    });
    await expectSharePage(page);
    const editor = page.getByTestId("system-share-memo-editor").locator(".ProseMirror");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText("https://example.com/changed\n\n换成新的剪藏备注");
    await expect
      .poll(() => readPendingText(page), { timeout: 5_000 })
      .toContain("https://example.com/changed");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expectSharePage(page);
    await expect(editor).toContainText("https://example.com/changed");
    await expect(editor).toContainText("换成新的剪藏备注");
    await expect(editor).not.toContainText("https://example.com/reading-note");

    await editor.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText("已经改成普通闪念");
    await expect
      .poll(() => readPendingText(page), { timeout: 5_000 })
      .toContain("已经改成普通闪念");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expectSharePage(page);
    await expect(editor).toContainText("已经改成普通闪念");
    await expect(editor).not.toContainText("#剪藏");
  });

  test("keeps a failed submission in place and retries from the global toast", async ({ page }) => {
    await clearPendingShare(page);
    const submissionId = randomUUID();
    await page.goto(
      `/share?d_persona=admin&d_share=error&d_submission=${submissionId}&d_scene=system-share-error&d_delay=slow`,
      {
        waitUntil: "domcontentloaded",
      }
    );
    await expectSharePage(page);
    const editor = page.getByTestId("system-share-memo-editor").locator(".ProseMirror");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText("重试后仍然保留的编辑内容");
    await expect
      .poll(() => readPendingText(page), { timeout: 5_000 })
      .toContain("重试后仍然保留的编辑内容");
    await page.getByTestId("system-share-submit").click();
    await expect(page.getByTestId("system-share-toast-error")).toBeVisible();
    await expect(page.getByTestId("system-share-toast-error")).toHaveCount(1);
    await page
      .getByTestId("system-share-toast-error")
      .getByRole("button", { name: "重试" })
      .click();
    await expect(page.getByTestId("system-share-toast-progress")).toBeVisible();
    await expect(page.getByTestId("system-share-toast-progress")).toBeFocused();
    await expect(page).toHaveURL(/\/memos\/console-demo-created-\d+$/);
    // Anchor on the destination document itself: a bare `body` locator can resolve
    // to the outgoing document while the navigation is still settling.
    await expect(page.locator('[data-testid="public-site-shell"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator("body")).toContainText("重试后仍然保留的编辑内容");
  });

  test("recovers a lost publish response through the same submission identity", async ({
    page,
  }) => {
    await clearPendingShare(page);
    const submissionId = randomUUID();
    await page.goto(
      `/share?d_persona=admin&d_share=text&d_submission=${submissionId}&d_scene=system-share-response-loss&d_delay=slow`,
      { waitUntil: "domcontentloaded" }
    );
    await expectSharePage(page);
    await page.getByTestId("system-share-submit").click();
    await expect(page.getByTestId("system-share-toast-error")).toContainText("响应丢失");
    await page
      .getByTestId("system-share-toast-error")
      .getByRole("button", { name: "重试" })
      .click();
    await expect(page).toHaveURL(/\/memos\/console-demo-created-\d+$/);
    await expect(page.getByTestId("system-share-toast-success")).toContainText("恢复此前发布", {
      timeout: 15_000,
    });
  });

  test("does not publish a stale confirmation after another share replaces the slot", async ({
    page,
  }) => {
    await clearPendingShare(page);
    await page.goto("/share?d_persona=admin&d_share=text", { waitUntil: "domcontentloaded" });
    await expectSharePage(page);

    const replacement = await page.context().newPage();
    await clearPendingShare(replacement);
    await replacement.goto("/share?d_persona=admin&d_share=file", {
      waitUntil: "domcontentloaded",
    });
    await expectSharePage(replacement);

    await page.getByTestId("system-share-submit").click();
    await expect(page.getByTestId("system-share-toast-error")).toContainText(
      "已被新的系统分享替换"
    );
    await expect(page).toHaveURL(/\/share\?/);
    await replacement.close();
  });

  test("keeps compact mobile publish controls in the first viewport", {
    tag: "@own-viewport",
  }, async ({ page }) => {
    for (const size of [
      { width: 360, height: 740 },
      { width: 393, height: 852 },
    ]) {
      await page.setViewportSize(size);
      await clearPendingShare(page);
      await page.goto(`/share?d_persona=admin&d_share=url&d_submission=${randomUUID()}`, {
        waitUntil: "domcontentloaded",
      });
      await expectSharePage(page);
      await expect(page.locator("body")).toHaveClass(/system-share-body/);
      await expect(page).toHaveTitle("发布 Memo");
      await expect(page.getByTestId("system-share-submit")).toHaveText("发布 Memo");
      await expect(page.getByTestId("system-share-home")).toHaveAttribute("href", "/");
      await expect(page.getByRole("link", { name: "返回首页" })).toHaveCount(1);

      const compact = await readShareLayout(page);
      await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
        "content",
        /interactive-widget=resizes-content/
      );
      const pageHeader = await page.locator(".system-share-page-header").boundingBox();
      const pageTitle = await page.getByRole("heading", { name: "发布 Memo" }).boundingBox();
      expect(pageHeader).not.toBeNull();
      expect(pageTitle).not.toBeNull();
      if (!pageHeader || !pageTitle) throw new Error("Missing compact share page header");
      expect(pageHeader.height).toBeGreaterThanOrEqual(pageTitle.height);
      expect(pageHeader.height).toBeLessThanOrEqual(52);
      expect(compact.editor.height).toBeGreaterThanOrEqual(192);
      expect(compact.editor.height).toBeGreaterThan(192);
      expect(Math.abs(compact.editor.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(compact.editor.right - size.width)).toBeLessThanOrEqual(1);
      expect(compact.editorMeta.top - compact.editor.bottom).toBeGreaterThanOrEqual(3);
      expect(compact.editorMeta.top - compact.editor.bottom).toBeLessThanOrEqual(5);
      expect(compact.submit.bottom).toBeLessThanOrEqual(size.height + 1);
      expect(compact.visibility.bottom).toBeLessThanOrEqual(size.height + 1);
      expect(Math.abs(compact.submit.top - compact.visibility.top)).toBeLessThanOrEqual(1);
      expect(Math.abs(compact.submit.bottom - compact.visibility.bottom)).toBeLessThanOrEqual(1);

      await page.setViewportSize({ width: size.width, height: size.height + 100 });
      await page.reload({ waitUntil: "domcontentloaded" });
      await expectSharePage(page);
      const taller = await readShareLayout(page);
      expect(taller.editor.height).toBeGreaterThan(compact.editor.height + 40);
    }
  });

  test("exposes a public home escape link", async ({ page }) => {
    await clearPendingShare(page);
    await page.goto(`/share?d_persona=admin&d_share=text&d_submission=${randomUUID()}`, {
      waitUntil: "domcontentloaded",
    });
    await expectSharePage(page);
    const homeHref = await page.getByTestId("system-share-home").getAttribute("href");
    expect(homeHref).toBe("/");
    await page.goto(new URL(homeHref ?? "/", page.url()).toString(), {
      waitUntil: "domcontentloaded",
    });
    await expect(page).toHaveTitle("Ivan's Blog");
  });

  test("wraps publish controls only below the compact mobile width", {
    tag: "@own-viewport",
  }, async ({ page }) => {
    for (const [width, shouldWrap] of [
      [320, true],
      [360, false],
      [375, false],
      [393, false],
    ] as const) {
      await page.setViewportSize({ width, height: 852 });
      await clearPendingShare(page);
      await page.goto(`/share?d_persona=admin&d_share=url&d_submission=${randomUUID()}`, {
        waitUntil: "domcontentloaded",
      });
      await expectSharePage(page);
      const layout = await readShareLayout(page);
      const sameRow = Math.abs(layout.submit.top - layout.visibility.top) <= 1;
      expect(sameRow).toBe(!shouldWrap);
      expect(layout.submit.height).toBeGreaterThanOrEqual(44);
      expect(layout.visibility.height).toBeGreaterThanOrEqual(44);
      expect(layout.document.scrollWidth).toBeLessThanOrEqual(layout.document.clientWidth + 1);
    }
  });

  test("uses the mobile edge-to-edge surface without horizontal overflow", {
    tag: "@own-viewport",
  }, async ({ page }) => {
    for (const width of [320, 360, 375, 393, 639]) {
      await page.setViewportSize({ width, height: 852 });
      await clearPendingShare(page);
      await page.goto(`/share?d_persona=admin&d_share=text&d_submission=${randomUUID()}`, {
        waitUntil: "domcontentloaded",
      });
      await expectSharePage(page);
      const layout = await readShareLayout(page);
      const expectedInset = width < 375 ? 12 : 16;
      const attachmentTitle = await page
        .getByTestId("system-share-attachments-title")
        .boundingBox();
      const attachmentPicker = await page.locator(".system-share-file-picker").boundingBox();
      expect(attachmentTitle).not.toBeNull();
      expect(attachmentPicker).not.toBeNull();
      if (!attachmentTitle || !attachmentPicker) {
        throw new Error("Missing attachment title or picker layout");
      }
      expect(attachmentPicker.x).toBeGreaterThanOrEqual(
        attachmentTitle.x + attachmentTitle.width - 1
      );
      expect(attachmentPicker.x + attachmentPicker.width).toBeLessThanOrEqual(
        width - expectedInset + 1
      );
      expect(attachmentPicker.height).toBeGreaterThanOrEqual(44);
      expect(attachmentPicker.width).toBeLessThan(140);
      expect(Math.abs(layout.main.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.main.right - width)).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.form.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.form.right - width)).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.editor.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.editor.right - width)).toBeLessThanOrEqual(1);
      expect(layout.document.scrollWidth).toBeLessThanOrEqual(layout.document.clientWidth + 1);
      const editorLabelLeft = await page
        .getByTestId("system-share-memo-editor-content")
        .locator("span")
        .first()
        .evaluate((element) => element.getBoundingClientRect().left);
      expect(editorLabelLeft).toBeGreaterThanOrEqual(expectedInset - 1);
    }

    for (const size of [
      { width: 768, height: 1024 },
      { width: 1440, height: 1000 },
    ]) {
      await page.setViewportSize(size);
      await page.reload({ waitUntil: "domcontentloaded" });
      await expectSharePage(page);
      const layout = await readShareLayout(page);
      expect(layout.document.scrollWidth).toBeLessThanOrEqual(layout.document.clientWidth + 1);
      expect(layout.form.right - layout.form.left).toBeLessThan(size.width);
      expect(layout.submit.right).toBeGreaterThan(layout.form.left);
      expect(layout.submit.left).toBeLessThan(layout.form.right);
    }
  });

  test("scrolls the document from attachment controls with a native touch gesture", {
    tag: "@own-viewport",
  }, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 568 });
    await clearPendingShare(page);
    await page.goto(`/share?d_persona=admin&d_share=file&d_submission=${randomUUID()}`, {
      waitUntil: "domcontentloaded",
    });
    await expectSharePage(page);

    const editor = page.getByTestId("system-share-memo-editor").locator(".ProseMirror");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText(
      Array.from({ length: 96 }, (_, index) => `滚动回归正文第 ${index + 1} 行`).join("\n")
    );
    await expect.poll(() => readPendingText(page), { timeout: 5_000 }).toContain("第 96 行");
    await expect(page.getByTestId("system-share-files")).toContainText("分享附件.txt");
    await page.getByTestId("system-share-original-toggle").click();
    await expect(page.getByTestId("system-share-original").locator("dl")).toBeVisible();

    const gestureDeltas: number[] = [];
    for (const selector of [
      '[data-testid="system-share-attachments-title"]',
      '[data-testid="system-share-file-row-0"]',
      '[data-testid="system-share-empty-attachments"]',
      ".system-share-file-picker",
    ]) {
      if (selector === '[data-testid="system-share-empty-attachments"]') {
        await page.getByRole("button", { name: "移除 分享附件.txt" }).click();
        await expect(page.getByTestId("system-share-empty-attachments")).toBeVisible();
      }
      const result = await synthesizeTouchScroll(page, selector, 180);
      expect(Math.abs(result.after - result.before)).toBeGreaterThan(0);
      gestureDeltas.push(Math.abs(result.after - result.before));
    }
    expect(Math.max(...gestureDeltas)).toBeGreaterThan(0);

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles([
      {
        name: "触控回归-a.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("附件增删回归 A"),
      },
      {
        name: "触控回归-b.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("附件增删回归 B"),
      },
    ]);
    await expect(page.getByTestId("system-share-files")).toContainText("触控回归-a.txt");
    await expect(page.getByTestId("system-share-files")).toContainText("触控回归-b.txt");
    await page.getByRole("button", { name: "移除 触控回归-a.txt" }).click();
    await page.getByRole("button", { name: "移除 触控回归-b.txt" }).click();
    await expect(page.getByTestId("system-share-empty-attachments")).toBeVisible();

    const layout = await readShareLayout(page);
    expect(layout.bodyOverflow).toEqual({
      overflowX: "clip",
      overflowY: "visible",
      overscrollBehaviorY: "auto",
    });
    expect(layout.editorBody.overflowY).toBe("visible");
    expect(layout.editorBody.overscrollBehaviorY).toBe("auto");
  });
});
