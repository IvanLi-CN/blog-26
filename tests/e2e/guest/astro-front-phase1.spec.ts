import { expect, type Page, test } from "@playwright/test";

async function gotoWithTheme(page: Page, route: string, theme: "light" | "dark" | "system") {
  await page.goto(route, { waitUntil: "domcontentloaded" });
  await page.evaluate((value) => localStorage.setItem("theme", value), theme);
  await page.reload({ waitUntil: "domcontentloaded" });
}

async function readToggleVisualState(page: Page) {
  return page.evaluate(() => {
    const read = (label: string) => {
      const button = Array.from(document.querySelectorAll<HTMLButtonElement>("button[title]")).find(
        (candidate) => candidate.title === label
      );
      if (!button) return null;

      const styles = getComputedStyle(button);
      return {
        ariaPressed: button.getAttribute("aria-pressed"),
        backgroundColor: styles.backgroundColor,
        color: styles.color,
      };
    };

    return {
      light: read("Light"),
      dark: read("Dark"),
      auto: read("Auto"),
    };
  });
}

async function expectThemeState(
  page: Page,
  preference: "light" | "dark" | "system",
  resolved: "light" | "dark"
) {
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-ui-preference", preference);
  await expect(html).toHaveAttribute("data-ui-theme", resolved);
  await expect(html).toHaveAttribute("data-theme", resolved);
  await expect
    .poll(async () =>
      page.evaluate(() => ({
        storedTheme: localStorage.getItem("theme"),
        colorScheme: document.documentElement.style.colorScheme,
        hasDark: document.documentElement.classList.contains("dark"),
      }))
    )
    .toEqual({
      storedTheme: preference,
      colorScheme: resolved,
      hasDark: resolved === "dark",
    });
}

async function readPageAtmosphere(page: Page) {
  return page.evaluate(() => {
    const shell = document.querySelector<HTMLElement>('[data-testid="public-site-shell"]');
    const content = document.querySelector<HTMLElement>(".nature-content-layer");
    const ambient = document.querySelector<HTMLElement>(".nature-ambient");
    if (!shell || !content || !ambient) throw new Error("Public atmosphere layers are missing");

    const rootStyles = getComputedStyle(document.documentElement);
    const shellStyles = getComputedStyle(shell);
    const atmosphereStyles = getComputedStyle(shell, "::before");
    return {
      htmlBackgroundImage: rootStyles.backgroundImage,
      htmlBackgroundColor: rootStyles.backgroundColor,
      shellIsolation: shellStyles.isolation,
      atmospherePosition: atmosphereStyles.position,
      atmosphereInset: [
        atmosphereStyles.top,
        atmosphereStyles.right,
        atmosphereStyles.bottom,
        atmosphereStyles.left,
      ],
      atmosphereZIndex: atmosphereStyles.zIndex,
      atmosphereImage: atmosphereStyles.backgroundImage,
      contentZIndex: getComputedStyle(content).zIndex,
      ambientZIndex: getComputedStyle(ambient).zIndex,
      maxScroll: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
    };
  });
}

test.describe("Astro public front (phase 1)", () => {
  test("renders migrated public routes and islands", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: /Ivan's Blog/i })).toBeVisible();
    await expect(page.getByRole("link", { name: "浏览文章" })).toBeVisible();

    await page.goto("/posts", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "文章" })).toBeVisible();
    await expect(page.locator('a[href="/posts/hello-world/"]').first()).toBeVisible();

    await page.goto("/posts/hello-world", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Hello World" }).first()).toBeVisible();
    await expect(page.getByText("Feedback")).toBeVisible();
    await expect(page.getByRole("heading", { name: "评论", exact: true })).toBeVisible();
    await expect(page.getByText("暂无评论")).toBeVisible();

    await page.goto("/memos", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Memos" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Local Memo", exact: true })).toBeVisible();

    await page.goto("/memos/local-memo", {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByRole("heading", { name: "Local Memo" }).first()).toBeVisible();

    await page.goto("/tags", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "浏览所有标签" })).toBeVisible();
    await expect(page.getByRole("link", { name: /intro/i })).toBeVisible();

    await page.goto("/tags/intro", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "intro", exact: true })).toBeVisible();
    await expect(page.locator('a[href="/posts/hello-world/"]').first()).toBeVisible();

    await page.goto("/search?q=Hello", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "搜索内容" })).toBeVisible();
    await expect(page.locator('a[href="/posts/hello-world/"]').first()).toBeVisible();

    await page.goto("/projects", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "项目" })).toBeVisible();
    await expect(page.getByRole("link", { name: "KaisouMail", exact: true })).toBeVisible();

    await page.goto("/projects/kaisoumail", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "KaisouMail" }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "项目概览" })).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "临时邮箱与域名控制面", exact: true })
    ).toBeVisible();
  });

  test("serves feed, sitemap, and public APIs through the gateway", async ({ request }) => {
    const feed = await request.get("/feed.xml");
    expect(feed.ok()).toBeTruthy();
    expect(feed.headers()["content-type"]).toContain("application/xml");
    expect(await feed.text()).toContain("<rss");

    const rss = await request.get("/rss.xml");
    expect(rss.ok()).toBeTruthy();
    expect(await rss.text()).toContain("<rss");

    const memoFeed = await request.get("/memos/feed.xml");
    expect(memoFeed.ok()).toBeTruthy();
    expect(await memoFeed.text()).toContain("<rss");

    const tagFeed = await request.get("/tags/intro/feed.xml");
    expect(tagFeed.ok()).toBeTruthy();
    expect(await tagFeed.text()).toContain("<rss");

    const sitemap = await request.get("/sitemap.xml");
    expect(sitemap.ok()).toBeTruthy();
    expect(await sitemap.text()).toContain("/posts/hello-world");
    expect(await sitemap.text()).toContain("/projects/kaisoumail");

    const robots = await request.get("/robots.txt");
    expect(robots.ok()).toBeTruthy();
    expect(await robots.text()).toContain("Sitemap:");

    const watermark = await request.get("/watermark-ivanli.svg");
    expect(watermark.ok()).toBeTruthy();
    expect(watermark.headers()["content-type"]).toContain("image/svg+xml");
    expect(await watermark.text()).toContain("ivanli.cc");

    const auth = await request.get("/api/public/auth/me");
    expect(auth.ok()).toBeTruthy();
    expect(await auth.json()).toBeNull();

    const search = await request.get("/api/public/search?q=Hello&topK=10");
    expect(search.ok()).toBeTruthy();
    expect(await search.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ slug: "hello-world", type: "post" })])
    );

    const comments = await request.get("/api/public/comments?slug=hello-world&page=1&limit=10");
    expect(comments.ok()).toBeTruthy();
    expect(await comments.json()).toEqual(
      expect.objectContaining({
        comments: expect.any(Array),
        totalPages: expect.any(Number),
      })
    );

    const toggle = await request.post("/api/public/reactions/toggle", {
      data: {
        targetType: "post",
        targetId: "hello-world",
        emoji: "👍",
      },
    });
    expect(toggle.ok()).toBeTruthy();
    expect(await toggle.json()).toEqual(
      expect.objectContaining({ reacted: expect.any(Boolean), count: expect.any(Number) })
    );

    const reactions = await request.get(
      "/api/public/reactions?targetType=post&targetId=hello-world"
    );
    expect(reactions.ok()).toBeTruthy();
    expect(await reactions.json()).toEqual(
      expect.objectContaining({
        reactions: expect.any(Array),
      })
    );
  });

  test("shows the stored light theme in the toggle before hydration finishes", async ({ page }) => {
    let resume = () => {
      // Assigned synchronously by the Promise constructor.
    };
    const released = new Promise<void>((resolve) => {
      resume = resolve;
    });
    await page.route(/PublicRouter\..*\.js$/, async (route) => {
      await released;
      await route.continue();
    });
    await page.addInitScript(() => localStorage.setItem("theme", "light"));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    try {
      await expectThemeState(page, "light", "light");
      await expect(page.locator('astro-island[component-url*="PublicRouter"]')).toHaveAttribute(
        "ssr",
        ""
      );

      await expect
        .poll(async () => readToggleVisualState(page))
        .toEqual({
          light: expect.objectContaining({
            ariaPressed: "false",
            backgroundColor: "rgba(124, 169, 139, 0.16)",
            color: "rgb(78, 126, 96)",
          }),
          dark: expect.objectContaining({
            ariaPressed: "false",
            backgroundColor: "rgba(0, 0, 0, 0)",
          }),
          auto: expect.objectContaining({
            ariaPressed: "false",
            backgroundColor: "rgba(0, 0, 0, 0)",
          }),
        });
    } finally {
      resume();
    }

    await expect(page.getByRole("button", { name: "Light" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByRole("button", { name: "Auto" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  test("keeps dark theme across Astro public page navigation", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await gotoWithTheme(page, "/", "dark");
    await expectThemeState(page, "dark", "dark");

    await page.goto("/posts", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "文章" })).toBeVisible();
    await expectThemeState(page, "dark", "dark");

    await page.goto("/memos", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Memos" })).toBeVisible();
    await expectThemeState(page, "dark", "dark");

    expect(pageErrors).not.toContain("UI is not defined");
  });

  test("keeps the A atmosphere fixed across route length, theme, and scroll position", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const samples = new Map<string, Awaited<ReturnType<typeof readPageAtmosphere>>>();

    for (const theme of ["light", "dark"] as const) {
      await gotoWithTheme(page, "/", theme);
      const home = await readPageAtmosphere(page);
      expect(home.htmlBackgroundImage).not.toContain("gradient");
      expect(home.shellIsolation).toBe("isolate");
      expect(home.atmospherePosition).toBe("fixed");
      expect(home.atmosphereInset).toEqual(["0px", "0px", "0px", "0px"]);
      expect(home.atmosphereZIndex).toBe("-1");
      expect(home.contentZIndex).toBe("1");
      expect(home.ambientZIndex).toBe("0");
      expect(home.atmosphereImage).toContain("gradient");
      samples.set(`${theme}:home`, home);

      await page.goto("/posts/hello-world", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "Hello World" }).first()).toBeVisible();
      const longPage = await readPageAtmosphere(page);
      expect(longPage.maxScroll).toBeGreaterThan(0);
      expect(longPage.atmosphereImage).toBe(home.atmosphereImage);

      for (const ratio of [0, 0.5, 1]) {
        await page.evaluate((scrollRatio) => {
          const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          window.scrollTo(0, Math.round(maxScroll * scrollRatio));
        }, ratio);
        const scrolled = await readPageAtmosphere(page);
        expect(scrolled.atmosphereImage).toBe(home.atmosphereImage);
        expect(scrolled.atmospherePosition).toBe("fixed");
      }
      samples.set(`${theme}:long`, longPage);
    }

    expect(samples.get("light:home")?.atmosphereImage).not.toBe(
      samples.get("dark:home")?.atmosphereImage
    );
    expect(samples.get("light:long")?.atmosphereImage).not.toBe(
      samples.get("dark:long")?.atmosphereImage
    );
  });

  test.describe("system theme follows dark OS across Astro public page navigation", () => {
    test.use({ colorScheme: "dark" });

    test("keeps resolved dark state on home, posts, and memos", async ({ page }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));

      await gotoWithTheme(page, "/", "system");
      await expectThemeState(page, "system", "dark");

      await page.goto("/posts", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "文章" })).toBeVisible();
      await expectThemeState(page, "system", "dark");

      await page.goto("/memos", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "Memos" })).toBeVisible();
      await expectThemeState(page, "system", "dark");

      expect(pageErrors).not.toContain("UI is not defined");
    });

    test("updates resolved theme and theme-color when the OS preference changes", async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await gotoWithTheme(page, "/", "system");
      await expectThemeState(page, "system", "light");

      const initialThemeColor = await page
        .locator('meta[name="theme-color"]')
        .getAttribute("content");
      await expect
        .poll(() =>
          page.evaluate(() => {
            const meta = document.querySelector('meta[name="theme-color"]');
            const background = getComputedStyle(document.documentElement)
              .getPropertyValue("--nature-bg")
              .trim();
            return meta?.content === background;
          })
        )
        .toBe(true);

      await page.emulateMedia({ colorScheme: "dark" });
      await expectThemeState(page, "system", "dark");
      await expect
        .poll(() => page.locator('meta[name="theme-color"]').getAttribute("content"))
        .not.toBe(initialThemeColor);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const meta = document.querySelector('meta[name="theme-color"]');
            const background = getComputedStyle(document.documentElement)
              .getPropertyValue("--nature-bg")
              .trim();
            return meta?.content === background;
          })
        )
        .toBe(true);
    });
  });
});
