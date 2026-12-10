import { expect, type Locator, type Page, test } from "@playwright/test";
import { migratedProjectSlugs } from "../../fixtures/project-content";

async function gotoWithTheme(page: Page, route: string, theme: "light" | "dark" | "system") {
  await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
  await page.addInitScript(() => {
    const scopedWindow = window as Window & { __naturePageLoadReady?: boolean };
    if (scopedWindow.__naturePageLoadReady) return;
    scopedWindow.__naturePageLoadReady = false;
    document.addEventListener("astro:page-load", () => {
      scopedWindow.__naturePageLoadReady = true;
    });
  });
  await page.goto(route, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const scopedWindow = window as Window & { __naturePageLoadReady?: boolean };
    return scopedWindow.__naturePageLoadReady === true;
  });
}

async function readTimelineEntries(items: Locator) {
  return items.evaluateAll((entries) =>
    entries.map((entry) => ({
      kind: entry.querySelector<HTMLElement>("[data-timeline-kind]")?.dataset.timelineKind ?? null,
      date: entry.querySelector("time")?.getAttribute("datetime") ?? null,
      href:
        entry
          .querySelector<HTMLAnchorElement>(".nature-timeline-card h2 a, a[href*='/memos/']")
          ?.getAttribute("href") ?? null,
    }))
  );
}

async function readTypeDateGaps(items: Locator) {
  return items.evaluateAll((entries) =>
    entries.map((entry) => {
      const icon = entry.querySelector<HTMLElement>('[data-testid="timeline-type-icon"]');
      const date = entry.querySelector("time");
      if (!icon || !date) return null;
      return date.getBoundingClientRect().left - icon.getBoundingClientRect().right;
    })
  );
}

test.describe("Nature frontend public coverage", () => {
  test("core public routes render under the Nature shell", async ({ page }) => {
    const routes = [
      { path: "/", heading: /Ivan's Blog/ },
      { path: "/posts", heading: "文章" },
      { path: "/memos", heading: "Memos" },
      { path: "/tags", heading: "浏览所有标签" },
      { path: "/search", heading: "搜索内容" },
      { path: "/about", heading: /你好，我是 Ivan/ },
      { path: "/projects", heading: "项目" },
    ] as const;

    for (const route of routes) {
      await gotoWithTheme(page, route.path, "light");
      await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "light");
      await expect(page.getByRole("heading", { name: route.heading })).toBeVisible();
    }
  });

  test("public shell persists across client-side navigation without losing theme", async ({
    page,
  }) => {
    await gotoWithTheme(page, "/", "dark");

    const publicShell = page.getByTestId("public-site-shell");
    await expect(publicShell).toBeVisible();
    const shellInstanceId = await page.locator("html").getAttribute("data-public-session-id");

    expect(shellInstanceId).toBeTruthy();
    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
    await expect(page.locator("html")).toHaveAttribute(
      "data-public-session-id",
      shellInstanceId ?? ""
    );

    const mainNavigation = page.getByRole("navigation", { name: "Main navigation" });

    await mainNavigation.getByRole("link", { name: "文章", exact: true }).click();
    await expect(page).toHaveURL(/\/posts\/$/);
    await expect(page.getByRole("heading", { name: "文章" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "data-public-session-id",
      shellInstanceId ?? ""
    );

    await mainNavigation.getByRole("link", { name: "标签", exact: true }).click();
    await expect(page).toHaveURL(/\/tags\/$/);
    await expect(page.getByRole("heading", { name: "浏览所有标签" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "data-public-session-id",
      shellInstanceId ?? ""
    );

    const firstTag = page.locator('a[href^="/tags/"]').first();
    await firstTag.click();
    await expect(page).toHaveURL(/\/tags\//);
    await expect(page.locator("main h1").first()).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "data-public-session-id",
      shellInstanceId ?? ""
    );
    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
  });

  test("detail routes and tag drill-down remain navigable", async ({ page }) => {
    await gotoWithTheme(page, "/posts/hello-world", "light");
    await expect(page.locator("main h1").first()).toHaveText("Hello World");

    await gotoWithTheme(page, "/memos/local-memo", "light");
    await expect(page.locator("main h1").first()).toHaveText("Local Memo");
    await expect(page.getByRole("heading", { name: "Local Memo", exact: true })).toHaveCount(1);

    await gotoWithTheme(page, "/tags", "light");
    const firstTag = page.locator('a[href^="/tags/"]').first();
    await expect(firstTag).toBeVisible();
    await firstTag.click();
    await expect(page).toHaveURL(/\/tags\//);
    await expect(page.locator("main h1").first()).toBeVisible();

    await gotoWithTheme(page, "/projects/kaisoumail", "light");
    await expect(page.locator("main h1").first()).toHaveText("KaisouMail");
    await expect(page.getByRole("heading", { name: "公开入口" })).toBeVisible();

    await gotoWithTheme(page, "/projects/loadlynx", "dark");
    await expect(page.locator("main h1").first()).toHaveText("LoadLynx");
    const poster = page.locator(".project-poster");
    const posterImage = poster.locator("img");
    const posterPicture = poster.locator("picture[data-themed-project-picture]");
    const socialPreview = page.locator(".project-social-preview");
    const socialPreviewImage = page.locator(".project-social-preview img");
    await expect(posterImage).toHaveCount(1);
    await expect(posterImage).toHaveAttribute("src", /loadlynx-dark-960\.webp$/);
    await expect(posterImage).toHaveAttribute("srcset", /loadlynx-dark-480\.webp 480w/);
    await expect(poster.locator('source[type="image/avif"]')).toHaveAttribute(
      "srcset",
      /loadlynx-dark-480\.avif 480w/
    );
    await expect(posterImage).toHaveAttribute("loading", "eager");
    await expect(posterImage).toHaveAttribute("fetchpriority", "high");
    await expect(poster).toHaveCSS("aspect-ratio", "4 / 5");
    await expect(posterPicture).toHaveAttribute("data-project-poster-theme", "dark");
    await expect
      .poll(() =>
        poster.evaluate((element) => {
          const picture = element.querySelector<HTMLPictureElement>(
            "[data-themed-project-picture]"
          );
          const placeholder = picture?.dataset.darkPlaceholder;
          return Boolean(placeholder && element.getAttribute("style")?.includes(placeholder));
        })
      )
      .toBe(true);
    await expect(socialPreview.locator('source[type="image/avif"]')).toHaveAttribute(
      "srcset",
      /loadlynx-dark-640\.avif 640w/
    );
    await expect(socialPreview.locator('source[type="image/webp"]')).toHaveAttribute(
      "srcset",
      /loadlynx-dark-640\.webp 640w/
    );
    await expect(socialPreviewImage).toHaveAttribute("src", /loadlynx-dark-1280\.webp$/);
    await expect(socialPreviewImage).toHaveAttribute("srcset", /loadlynx-dark-640\.webp 640w/);
    await expect(socialPreviewImage).toHaveAttribute(
      "sizes",
      "(min-width: 1328px) 52.5rem, (min-width: 1200px) calc(70vw - 5.625rem), (min-width: 1024px) calc(100vw - 28rem), (min-width: 640px) calc(100vw - 6rem), calc(100vw - 2rem)"
    );
    await expect(socialPreviewImage).toHaveAttribute("width", "1280");
    await expect(socialPreviewImage).toHaveAttribute("height", "640");
    await expect
      .poll(() =>
        socialPreviewImage.evaluate(
          (image: HTMLImageElement) => image.complete && image.naturalWidth > 0
        )
      )
      .toBe(true);
    await page.evaluate(() => {
      document.documentElement.dataset.uiTheme = "light";
    });
    await expect(posterImage).toHaveAttribute("src", /loadlynx-light-960\.webp$/);
    await expect(posterImage).toHaveAttribute("srcset", /loadlynx-light-480\.webp 480w/);
    await expect(posterPicture).toHaveAttribute("data-project-poster-theme", "light");
    await expect
      .poll(() =>
        poster.evaluate((element) => {
          const picture = element.querySelector<HTMLPictureElement>(
            "[data-themed-project-picture]"
          );
          const placeholder = picture?.dataset.lightPlaceholder;
          return Boolean(placeholder && element.getAttribute("style")?.includes(placeholder));
        })
      )
      .toBe(true);
    await expect(socialPreview.locator('source[type="image/avif"]')).toHaveAttribute(
      "srcset",
      /loadlynx-light-640\.avif 640w/
    );
    await expect(socialPreview.locator('source[type="image/webp"]')).toHaveAttribute(
      "srcset",
      /loadlynx-light-640\.webp 640w/
    );
    await expect(socialPreviewImage).toHaveAttribute("src", /loadlynx-light-1280\.webp$/);
    await expect(page.getByRole("heading", { name: "项目概览" })).toHaveCount(0);

    await gotoWithTheme(page, "/projects/octo-rill", "light");
    const octoSocialPreview = page.locator(".project-social-preview");
    const octoSocialPreviewImage = octoSocialPreview.locator("img");
    await expect(octoSocialPreview.locator('source[type="image/avif"]')).toHaveAttribute(
      "srcset",
      /octo-rill-light-640\.avif 640w/
    );
    await expect(octoSocialPreview.locator('source[type="image/webp"]')).toHaveAttribute(
      "srcset",
      /octo-rill-light-640\.webp 640w/
    );
    await expect(octoSocialPreviewImage).toHaveAttribute("src", /octo-rill-light-1280\.webp$/);
    await expect(octoSocialPreviewImage).toHaveAttribute("width", "1280");
    await expect(octoSocialPreviewImage).toHaveAttribute("height", "640");
    await expect(octoSocialPreviewImage).toHaveAttribute(
      "sizes",
      "(min-width: 1328px) 52.5rem, (min-width: 1200px) calc(70vw - 5.625rem), (min-width: 1024px) calc(100vw - 28rem), (min-width: 640px) calc(100vw - 6rem), calc(100vw - 2rem)"
    );
    await expect(octoSocialPreview).toHaveCSS("aspect-ratio", "2 / 1");
    await expect
      .poll(() =>
        octoSocialPreviewImage.evaluate(
          (image: HTMLImageElement) => image.complete && image.naturalWidth > 0
        )
      )
      .toBe(true);
    await expect(page.locator(".project-poster img[data-project-poster-image]")).toHaveAttribute(
      "src",
      /octo-rill-light-960\.webp$/
    );
    await expect(
      page.locator(".project-poster picture[data-themed-project-picture]")
    ).toHaveAttribute("data-project-poster-theme", "light");

    await page.evaluate(() => {
      document.documentElement.setAttribute("data-ui-theme", "dark");
    });
    await expect(octoSocialPreviewImage).toHaveAttribute("src", /octo-rill-dark-1280\.webp$/);
    await expect(octoSocialPreviewImage).toHaveAttribute("srcset", /octo-rill-dark-640\.webp 640w/);
    await expect(octoSocialPreview.locator('source[type="image/avif"]')).toHaveAttribute(
      "srcset",
      /octo-rill-dark-640\.avif 640w/
    );
    await expect(octoSocialPreview.locator('source[type="image/webp"]')).toHaveAttribute(
      "srcset",
      /octo-rill-dark-640\.webp 640w/
    );
    await expect(page.locator(".project-poster img[data-project-poster-image]")).toHaveAttribute(
      "src",
      /octo-rill-dark-960\.webp$/
    );
    await expect(
      page.locator(".project-poster picture[data-themed-project-picture]")
    ).toHaveAttribute("data-project-poster-theme", "dark");

    await gotoWithTheme(page, "/projects/token-ne", "light");
    const tokenNePoster = page.locator(".project-poster");
    const tokenNePosterImage = tokenNePoster.locator("img[data-project-poster-image]");
    const tokenNePosterPicture = tokenNePoster.locator("picture[data-themed-project-picture]");
    await expect(tokenNePosterImage).toHaveCount(1);
    await expect(tokenNePosterImage).toHaveAttribute("src", /token-ne-light-960\.webp$/);
    await expect(tokenNePosterPicture).toHaveAttribute("data-project-poster-theme", "light");
    await expect(tokenNePoster).toHaveCSS("aspect-ratio", "4 / 5");
    await expect(page.getByRole("heading", { name: "Token ne" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "为什么不是日志分析" })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "设计理念：网关是计量的唯一事实入口" })
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "架构：一条请求怎么走" })).toBeVisible();
    await expect(page.locator(".project-social-preview")).toHaveCount(1);
    await expect(page.locator(".project-social-preview img")).toHaveAttribute(
      "src",
      /token-ne-light-1280\.webp$/
    );
    await page.evaluate(() => {
      document.documentElement.dataset.uiTheme = "dark";
    });
    await expect(tokenNePosterImage).toHaveAttribute("src", /token-ne-dark-960\.webp$/);
    await expect(tokenNePosterPicture).toHaveAttribute("data-project-poster-theme", "dark");
  });

  test("new project media selects the matching light and dark variants", async ({ page }) => {
    const themedMedia = [
      { slug: "token-ne", selector: ".project-poster", width: 960 },
      { slug: "token-ne", selector: ".project-social-preview", width: 1280 },
      { slug: "kaisoumail", selector: ".project-poster", width: 960 },
      { slug: "kaisoumail", selector: ".project-social-preview", width: 1280 },
      { slug: "octo-rill", selector: ".project-poster", width: 960 },
      { slug: "octo-rill", selector: ".project-social-preview", width: 1280 },
      { slug: "paste-preset", selector: ".project-poster", width: 960 },
      { slug: "paste-preset", selector: ".project-social-preview", width: 1280 },
      { slug: "spoti-bind", selector: ".project-poster", width: 960 },
      { slug: "spoti-bind", selector: ".project-social-preview", width: 1280 },
      { slug: "isolappurr-usb-hub", selector: ".project-poster", width: 960 },
      { slug: "isolappurr-usb-hub", selector: ".project-social-preview", width: 1280 },
      { slug: "mains-aegis", selector: ".project-poster", width: 960 },
      { slug: "mains-aegis", selector: ".project-social-preview", width: 1280 },
      { slug: "tuckmark", selector: ".project-poster", width: 960 },
      { slug: "tuckmark", selector: ".project-social-preview", width: 1280 },
      { slug: "xp", selector: ".project-poster", width: 960 },
      { slug: "xp", selector: ".project-social-preview", width: 1280 },
      { slug: "dockrev", selector: ".project-poster", width: 960 },
    ] as const;

    for (const media of themedMedia) {
      await gotoWithTheme(page, `/projects/${media.slug}`, "light");
      const image = page.locator(`${media.selector} img`).first();
      await expect(image).toHaveAttribute(
        "src",
        new RegExp(`${media.slug}-light-${media.width}\\.webp$`)
      );

      await page.evaluate(() => {
        document.documentElement.dataset.uiTheme = "dark";
      });
      await expect(image).toHaveAttribute(
        "src",
        new RegExp(`${media.slug}-dark-${media.width}\\.webp$`)
      );
    }

    const singleMedia = [{ slug: "dockrev", selector: ".project-social-preview" }] as const;

    for (const media of singleMedia) {
      await gotoWithTheme(page, `/projects/${media.slug}`, "light");
      const image = page.locator(`${media.selector} img`).first();
      await expect(image).toHaveAttribute("src", new RegExp(`${media.slug}-1280\\.webp$`));
      await expect(image).toHaveAttribute("srcset", new RegExp(`${media.slug}-640\\.webp 640w`));

      await page.evaluate(() => {
        document.documentElement.dataset.uiTheme = "dark";
      });
      await expect(image).toHaveAttribute("src", new RegExp(`${media.slug}-1280\\.webp$`));
    }
  });

  test("themed project placeholders match the active theme before media loads", async ({
    page,
  }) => {
    await page.route(/\/projects\/(posters|social)\/xp-(light|dark)-/, (route) => route.abort());
    await gotoWithTheme(page, "/projects/xp/", "dark");

    const placeholders = await page.evaluate(() => {
      const poster = document.querySelector(".project-poster");
      const posterPreview = poster?.querySelector(".project-poster-preview");
      const posterPicture = poster?.querySelector("picture[data-themed-project-picture]");
      const social = document.querySelector(".project-social-preview");
      const socialPicture = social?.querySelector("picture[data-themed-project-social-picture]");

      return {
        poster: {
          expected: posterPicture?.getAttribute("data-dark-placeholder") ?? "",
          actual: posterPreview ? getComputedStyle(posterPreview).backgroundImage : "",
        },
        social: {
          expected: socialPicture?.getAttribute("data-dark-placeholder") ?? "",
          actual: social ? getComputedStyle(social).backgroundImage : "",
        },
      };
    });

    expect(placeholders.poster.expected).not.toBe("");
    expect(placeholders.poster.actual).toContain(placeholders.poster.expected);
    expect(placeholders.social.expected).not.toBe("");
    expect(placeholders.social.actual).toContain(placeholders.social.expected);
  });

  test("project catalog keeps each domain within the card-density contract", async ({ page }) => {
    await gotoWithTheme(page, "/projects", "light");

    await expect(page.getByText("17 个公开项目", { exact: true })).toBeVisible();
    await expect(page.getByText("6 个产品领域", { exact: true })).toBeVisible();

    const expectedGroups = [
      { title: "开发工具", count: 3 },
      { title: "效率工具", count: 2 },
      { title: "Web 产品", count: 2 },
      { title: "硬件产品", count: 3 },
      { title: "设备控制", count: 3 },
      { title: "运维工具", count: 4 },
    ] as const;
    const panel = page.locator(".projects-domain-stack.nature-surface");
    await expect(panel).toHaveCount(1);
    const sections = panel.locator(":scope > .projects-domain-section");
    await expect(sections).toHaveCount(expectedGroups.length);
    const dividerContent = await sections
      .nth(1)
      .evaluate((section) => getComputedStyle(section, "::before").getPropertyValue("content"));
    expect(dividerContent).not.toBe("none");

    for (const [index, group] of expectedGroups.entries()) {
      const section = sections.nth(index);
      await expect(section.getByRole("heading", { name: group.title, exact: true })).toBeVisible();
      await expect(section.locator(".projects-poster-card")).toHaveCount(group.count);
      await expect(section.locator(".projects-domain-count")).toHaveText(`${group.count} 项`);
    }
    await expect(page.getByRole("heading", { name: "Oidrune", exact: true })).toBeVisible();

    const projectImages = page.locator(".projects-poster-card img");
    await expect(projectImages).toHaveCount(17);
    await expect(projectImages.first()).toHaveAttribute("loading", "eager");
    await expect(projectImages.first()).toHaveAttribute("fetchpriority", "high");
    await expect(projectImages.nth(1)).toHaveAttribute("loading", "lazy");

    await gotoWithTheme(page, "/", "light");
    await expect(page.getByRole("heading", { name: "精选项目 (6)", exact: true })).toBeVisible();
  });

  test("homepage featured cards align project identities and theme-aware logos", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await gotoWithTheme(page, "/", "light");

    const cards = page.getByTestId("featured-project-card");
    await expect(cards).toHaveCount(6);
    await expect(page.locator('[data-logo-state="available"]')).toHaveCount(5);
    const wideTokenNeLinks = page
      .locator('[data-testid="featured-project-card"][data-project-slug="token-ne"]')
      .locator("[data-project-external-links]");
    await expect(wideTokenNeLinks).toHaveAttribute("data-ready", "true");
    await expect(wideTokenNeLinks).toHaveAttribute("data-compact", "false");
    await expect(wideTokenNeLinks.locator(".project-external-link-label").first()).toBeVisible();

    const loadLynxCard = page.locator(
      '[data-testid="featured-project-card"][data-project-slug="loadlynx"]'
    );
    await expect(loadLynxCard).toHaveAttribute("data-logo-state", "missing");
    await expect(loadLynxCard.locator("[data-featured-project-logo]")).toHaveCount(0);
    await expect(
      page.locator('[data-featured-project-logo][data-logo-variant="watermark"]')
    ).toHaveCount(5);

    const tokenNeCard = page.locator(
      '[data-testid="featured-project-card"][data-project-slug="token-ne"]'
    );
    const tokenNeLogo = tokenNeCard.locator(
      '[data-featured-project-logo][data-logo-variant="inline"]'
    );
    const tokenNeTitle = tokenNeCard.locator("h3");
    const [logoBox, titleBox] = await Promise.all([
      tokenNeLogo.boundingBox(),
      tokenNeTitle.boundingBox(),
    ]);
    expect(logoBox).not.toBeNull();
    expect(titleBox).not.toBeNull();
    if (!logoBox || !titleBox) throw new Error("Featured project identity row is not measurable");
    expect(
      Math.abs(logoBox.y + logoBox.height / 2 - (titleBox.y + titleBox.height / 2))
    ).toBeLessThan(12);
    await expect(
      tokenNeCard.locator('[data-featured-project-logo][data-logo-variant="watermark"]')
    ).toHaveAttribute("aria-hidden", "true");
    await expect(
      tokenNeCard.locator('[data-featured-project-logo][data-logo-variant="watermark"]')
    ).toHaveCSS("opacity", "0.09");

    const spotiCard = page.locator(
      '[data-testid="featured-project-card"][data-project-slug="spoti-bind"]'
    );
    await expect(
      spotiCard.locator('[data-featured-project-logo][data-logo-kind="mask"]').first()
    ).toHaveCSS("color", "rgb(23, 130, 67)");
    await page.locator("html").evaluate((element) => element.setAttribute("data-ui-theme", "dark"));
    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
    await expect(
      tokenNeCard.locator('[data-featured-project-logo][data-logo-variant="watermark"]')
    ).toHaveCSS("opacity", "0.12");
    await expect(
      spotiCard.locator('[data-featured-project-logo][data-logo-kind="mask"]').first()
    ).toHaveCSS("color", "rgb(101, 213, 150)");

    const kaisouInlineLogo = page
      .locator('[data-testid="featured-project-card"][data-project-slug="kaisoumail"]')
      .locator('[data-featured-project-logo][data-logo-variant="inline"]');
    await expect(kaisouInlineLogo.locator(".featured-project-logo-light")).toBeHidden();
    await expect(kaisouInlineLogo.locator(".featured-project-logo-dark")).toBeVisible();
  });

  test("homepage featured links adapt at mobile widths without overflow", async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await gotoWithTheme(page, "/", "light");

    for (const width of [393, 320]) {
      await page.setViewportSize({ width, height: 852 });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const pageWidth = document.documentElement.clientWidth;
            return document.documentElement.scrollWidth <= pageWidth;
          })
        )
        .toBe(true);
      await expect(
        page.locator('[data-featured-project-logo][data-logo-variant="watermark"]:visible')
      ).toHaveCount(0);

      const featuredAllLink = page.getByRole("link", { name: "查看全部项目" });
      await expect(featuredAllLink).toBeVisible();
      if (width === 320) {
        await expect(featuredAllLink.locator(".featured-projects-all-label")).toBeHidden();
        const allLinkBox = await featuredAllLink.boundingBox();
        expect(allLinkBox).not.toBeNull();
        if (!allLinkBox) throw new Error("Featured projects all-link is not measurable");
        expect(allLinkBox.width).toBeGreaterThanOrEqual(44);
        expect(allLinkBox.height).toBeGreaterThanOrEqual(44);
      } else {
        await expect(featuredAllLink.locator(".featured-projects-all-label")).toBeVisible();
      }

      const tokenNeLinks = page
        .locator('[data-testid="featured-project-card"][data-project-slug="token-ne"]')
        .locator("[data-project-external-links]");
      await expect(tokenNeLinks).toHaveAttribute("data-ready", "true");
      await expect(tokenNeLinks.locator("[data-project-external-link]")).toHaveCount(2);
      await expect(tokenNeLinks.locator("[data-project-external-link]").first()).toHaveAttribute(
        "aria-label",
        "Demo"
      );
      await expect(tokenNeLinks.locator("[data-project-external-link]").first()).toHaveAttribute(
        "target",
        "_blank"
      );

      if (width === 320) {
        await expect(tokenNeLinks).toHaveAttribute("data-compact", "true");
        const iconTargets = tokenNeLinks.locator("[data-project-external-link]");
        const targetBoxes = await iconTargets.evaluateAll((links) =>
          links.map((link) => ({
            width: link.getBoundingClientRect().width,
            height: link.getBoundingClientRect().height,
          }))
        );
        expect(
          targetBoxes.every(({ width: targetWidth, height }) => targetWidth >= 44 && height >= 44)
        ).toBe(true);
      }
    }
  });

  test("SpotiBind exposes its catalog metadata", async ({ page }) => {
    await gotoWithTheme(page, "/projects/spoti-bind", "light");

    await expect(page.getByRole("heading", { name: "SpotiBind", exact: true })).toBeVisible();
    await expect(
      page.locator('a[href="https://github.com/IvanLi-CN/spoti-bind"]').first()
    ).toBeVisible();
    await expect(page.getByText("Event Tap API", { exact: true })).toBeVisible();
  });

  test("project wall separates detail navigation from available quick links", async ({ page }) => {
    await gotoWithTheme(page, "/projects", "light");

    const tokenNeCard = page.locator(".projects-poster-card").filter({
      has: page.locator('a[href="/projects/token-ne/"]'),
    });
    await expect(tokenNeCard.locator(".projects-poster-link")).toHaveAttribute(
      "href",
      "/projects/token-ne/"
    );
    await expect(tokenNeCard.getByRole("link", { name: "Demo" })).toHaveAttribute(
      "target",
      "_blank"
    );
    await expect(tokenNeCard.getByRole("link", { name: "开源仓库" })).toHaveAttribute(
      "target",
      "_blank"
    );
    await expect(
      tokenNeCard.locator(".project-external-link-icon.nature-button-ghost")
    ).toHaveCount(2);
    await expect(
      tokenNeCard.locator(".project-external-link-icon.nature-button-outline")
    ).toHaveCount(0);
    await expect(tokenNeCard.locator(".project-external-link-icon").first()).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)"
    );
    await expect(tokenNeCard.locator(".project-external-links")).toHaveCSS("opacity", "0.48");
    const posterVisual = tokenNeCard.locator(".projects-poster-visual");
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    const restingVisualTop = await posterVisual.evaluate(
      (element) => element.getBoundingClientRect().top
    );
    await tokenNeCard.hover();
    await expect(tokenNeCard.locator(".project-external-links")).toHaveCSS("opacity", "1");
    await expect(posterVisual).toHaveCSS("transition-property", "transform");
    await expect
      .poll(() => posterVisual.evaluate((element) => element.getBoundingClientRect().top))
      .toBeLessThan(restingVisualTop - 1);
    const [gridTop, posterTop] = await Promise.all([
      tokenNeCard.evaluate((element) => {
        const grid = element.closest(".projects-domain-grid");
        if (!grid) throw new Error("Project card is outside its scroll grid");
        return grid.getBoundingClientRect().top;
      }),
      tokenNeCard
        .locator(".project-runtime-panel, .projects-poster-link:not([hidden]) .project-poster")
        .first()
        .evaluate((element) => element.getBoundingClientRect().top),
    ]);
    expect(posterTop).toBeGreaterThanOrEqual(gridTop - 0.5);
    await expect(tokenNeCard.getByRole("link", { name: "Demo" })).toHaveCount(1);
    await expect(tokenNeCard.locator(".projects-poster-summary-link")).toHaveAttribute(
      "title",
      "AI 编程代理的 Token 用量与成本观测网关。"
    );
    await expect(tokenNeCard.locator(".projects-poster-summary")).toHaveCSS(
      "white-space",
      "nowrap"
    );
    await expect(tokenNeCard.locator(".projects-poster-summary")).toHaveCSS(
      "text-overflow",
      "ellipsis"
    );
    await tokenNeCard.locator(".projects-poster-summary-link").focus();
    await expect(tokenNeCard.locator(".projects-poster-summary")).toHaveCSS(
      "white-space",
      "normal"
    );
    await expect(tokenNeCard.locator(".projects-poster-summary")).toHaveCSS("overflow", "visible");
    await expect(tokenNeCard.locator(".projects-poster-heading")).toHaveCSS("display", "flex");
  });

  test("handwritten detail keeps sidebar entry order and omits generic fallback cards", async ({
    page,
  }) => {
    await gotoWithTheme(page, "/projects/token-ne", "light");

    await expect(page.locator(".project-detail-sidebar")).toBeVisible();
    await expect(page.locator(".project-detail-sidebar .project-external-links a")).toHaveCount(2);
    await expect(
      page.locator(".project-detail-sidebar .project-external-links a").nth(0)
    ).toHaveAccessibleName("Demo");
    await expect(
      page.locator(".project-detail-sidebar .project-external-links a").nth(1)
    ).toHaveAccessibleName("开源仓库");
    await expect(page.getByRole("heading", { name: "项目概览" })).toHaveCount(0);
    await expect(page.locator(".project-toc a")).toHaveCount(5);
    await expect(page.locator(".project-handwritten .hand-section")).toHaveCount(5);
  });

  test("mobile handwritten diagrams fit and Agent VM keeps its content", async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });

    for (const slug of ["token-ne", "agent-vm"]) {
      await gotoWithTheme(page, `/projects/${slug}/`, "light");
      const image = page.locator(".project-handwritten .hand-diagram-light");
      await expect(image).toBeVisible();
      const currentSrc = await image.evaluate(
        (element) => (element as HTMLImageElement).currentSrc
      );
      expect(currentSrc).toContain(`${slug}-handwritten-mobile-light.svg`);
      const scroll = page.locator(".project-handwritten .hand-diagram-scroll");
      const [scrollWidth, clientWidth] = await scroll.evaluate((element) => [
        element.scrollWidth,
        element.clientWidth,
      ]);
      expect(scrollWidth).toBe(clientWidth);
      await expect(page.locator(".project-handwritten .hand-diagram-hint")).toHaveCount(0);
    }

    await gotoWithTheme(page, "/projects/agent-vm/", "light");
    await expect(page.getByRole("heading", { name: /租约是一等公民/ })).toBeVisible();
    await expect(page.locator(".project-handwritten .hand-diagram-light")).toHaveAttribute(
      "alt",
      "Agent VM 手绘架构"
    );
    await expect(page.locator(".project-handwritten .hand-section")).toHaveCount(5);
  });

  test("post cards fill the single-column list at 671px", async ({ page }) => {
    await page.setViewportSize({ width: 671, height: 900 });
    await gotoWithTheme(page, "/posts/", "light");

    const card = page.locator("[data-testid=post-card]").first();
    const row = card.locator("xpath=..");
    const cardBox = await card.boundingBox();
    const rowBox = await row.boundingBox();

    expect(cardBox).not.toBeNull();
    expect(rowBox).not.toBeNull();
    expect(cardBox?.width).toBe(rowBox?.width);
    expect(cardBox?.x).toBe(rowBox?.x);
  });

  test("project TOC fits six entries without an internal scrollbar", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 620 });
    await gotoWithTheme(page, "/projects/flux-purr", "light");
    await expect(page.locator(".project-toc a")).toHaveCount(6);

    const tocState = await page.locator(".project-toc").evaluate((toc) => {
      const list = toc.querySelector("ol");
      const link = toc.querySelector("a");
      if (!list || !link) throw new Error("Project TOC list is missing");
      return {
        canScroll: toc.scrollHeight > toc.clientHeight,
        maxHeight: Number.parseFloat(getComputedStyle(toc).maxHeight),
      };
    });

    expect(tocState.canScroll).toBe(false);
    expect(tocState.maxHeight).toBeGreaterThan(0);
    expect(tocState.maxHeight).toBeLessThanOrEqual(32 * 16);
  });

  test("desktop project sidebar clears the public header without outer scrolling", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoWithTheme(page, "/projects/token-ne", "light");
    await expect
      .poll(() =>
        page.evaluate(() =>
          Number.parseFloat(
            getComputedStyle(document.documentElement)
              .getPropertyValue("--public-header-visible-height")
              .trim()
          )
        )
      )
      .toBeGreaterThan(0);
    await page.evaluate(() => window.scrollTo(0, 320));

    const desktopGeometry = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>("[data-public-header]");
      const sidebar = document.querySelector<HTMLElement>(".project-detail-sidebar");
      if (!header || !sidebar) throw new Error("Project detail layout is missing");

      const headerRect = header.getBoundingClientRect();
      const sidebarRect = sidebar.getBoundingClientRect();
      return {
        headerBottom: headerRect.bottom,
        sidebarTop: sidebarRect.top,
        visibleHeaderHeight: Number.parseFloat(
          getComputedStyle(document.documentElement)
            .getPropertyValue("--public-header-visible-height")
            .trim()
        ),
        sidebarSurface: (() => {
          const style = getComputedStyle(sidebar);
          return {
            backgroundColor: style.backgroundColor,
            backgroundImage: style.backgroundImage,
            boxShadow: style.boxShadow,
            backdropFilter: style.backdropFilter,
          };
        })(),
        sidebarPanels: [...sidebar.querySelectorAll<HTMLElement>(".nature-panel")].map((panel) => {
          const style = getComputedStyle(panel);
          return {
            backgroundImage: style.backgroundImage,
            boxShadow: style.boxShadow,
            backdropFilter: style.backdropFilter,
          };
        }),
      };
    });

    expect(desktopGeometry.visibleHeaderHeight).toBeGreaterThan(0);
    expect(desktopGeometry.sidebarTop).toBeGreaterThanOrEqual(desktopGeometry.headerBottom + 15.5);
    expect(desktopGeometry.sidebarTop).toBeGreaterThanOrEqual(
      desktopGeometry.visibleHeaderHeight + 15.5
    );
    expect(desktopGeometry.sidebarSurface).toEqual({
      backgroundColor: "rgba(0, 0, 0, 0)",
      backgroundImage: "none",
      boxShadow: "none",
      backdropFilter: "none",
    });
    expect(desktopGeometry.sidebarPanels.length).toBeGreaterThan(0);
    for (const panel of desktopGeometry.sidebarPanels) {
      expect(panel.backgroundImage).toContain("linear-gradient");
      expect(panel.boxShadow).toBe("none");
      expect(panel.backdropFilter).toBe("none");
    }

    await page.setViewportSize({ width: 1280, height: 620 });
    await gotoWithTheme(page, "/projects/token-ne", "light");
    await expect
      .poll(() =>
        page.evaluate(() =>
          Number.parseFloat(
            getComputedStyle(document.documentElement)
              .getPropertyValue("--public-header-visible-height")
              .trim()
          )
        )
      )
      .toBeGreaterThan(0);
    await page.evaluate(() => window.scrollTo(0, 600));
    await expect(page.locator(".project-toc")).toBeVisible();
    await expect(page.locator(".project-detail-comments > section")).toBeVisible();
    const shortViewportState = await page.evaluate(() => {
      const sidebar = document.querySelector<HTMLElement>(".project-detail-sidebar");
      const toc = document.querySelector<HTMLElement>(".project-toc");
      const comments = document.querySelector<HTMLElement>(".project-detail-comments > section");
      if (!sidebar || !toc || !comments) throw new Error("Project detail sidebar is missing");
      return {
        viewportHeight: window.innerHeight,
        sidebarOverflowY: getComputedStyle(sidebar).overflowY,
        sidebarCanScroll: sidebar.scrollHeight > sidebar.clientHeight,
        tocOverflowY: getComputedStyle(toc).overflowY,
        tocMaxHeight: Number.parseFloat(getComputedStyle(toc).maxHeight),
        commentsOverflowY: getComputedStyle(comments).overflowY,
        commentsMaxHeight: getComputedStyle(comments).maxHeight,
      };
    });

    expect(shortViewportState.viewportHeight).toBe(620);
    expect(shortViewportState.sidebarOverflowY).toBe("visible");
    expect(shortViewportState.sidebarCanScroll).toBe(false);
    expect(shortViewportState.tocOverflowY).toBe("auto");
    expect(shortViewportState.tocMaxHeight).toBeGreaterThan(0);
    expect(shortViewportState.tocMaxHeight).toBeLessThanOrEqual(32 * 16);
    expect(shortViewportState.commentsOverflowY).toBe("auto");
    expect(shortViewportState.commentsMaxHeight).toBe("none");

    await page.setViewportSize({ width: 1280, height: 480 });
    await gotoWithTheme(page, "/projects/token-ne", "light");
    await expect(page.locator(".project-toc")).toBeVisible();
    await expect(page.locator(".project-detail-comments > section")).toBeVisible();
    const tinyViewportState = await page.evaluate(() => {
      const sidebar = document.querySelector<HTMLElement>(".project-detail-sidebar");
      const toc = document.querySelector<HTMLElement>(".project-toc");
      const comments = document.querySelector<HTMLElement>(".project-detail-comments > section");
      if (!sidebar || !toc || !comments) throw new Error("Project detail sidebar is missing");
      return {
        sidebarPosition: getComputedStyle(sidebar).position,
        sidebarOverflowY: getComputedStyle(sidebar).overflowY,
        tocOverflowY: getComputedStyle(toc).overflowY,
        tocMaxHeight: getComputedStyle(toc).maxHeight,
        commentsOverflowY: getComputedStyle(comments).overflowY,
        commentsMaxHeight: getComputedStyle(comments).maxHeight,
      };
    });

    expect(tinyViewportState).toEqual({
      sidebarPosition: "static",
      sidebarOverflowY: "visible",
      tocOverflowY: "visible",
      tocMaxHeight: "none",
      commentsOverflowY: "visible",
      commentsMaxHeight: "none",
    });

    await page.setViewportSize({ width: 1024, height: 768 });
    await gotoWithTheme(page, "/projects/token-ne", "light");
    await expect(page.locator(".project-detail-sidebar")).toHaveCSS("position", "static");
  });

  test("migrated detail renders project-specific MDX content", async ({ page }) => {
    await gotoWithTheme(page, "/projects/kaisoumail", "light");

    await expect(page.getByRole("heading", { name: "项目概览" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "临时邮箱控制面" })).toBeVisible();
  });

  test("all migrated detail routes render their compiled body and TOC targets", async ({
    page,
  }) => {
    for (const slug of migratedProjectSlugs) {
      await gotoWithTheme(page, `/projects/${slug}`, "light");

      const body = page.locator("article.project-mdx-content:not(.project-catalog-fallback)");
      await expect(body, `${slug} should render MDX instead of fallback`).toHaveCount(1);
      expect(await body.locator("h2").count(), `${slug} should have an H2`).toBeGreaterThan(0);

      const tocTargets = await page
        .locator(".project-toc a")
        .evaluateAll((links) =>
          links
            .map((link) => link.getAttribute("href"))
            .filter((href): href is string => Boolean(href))
        );
      for (const href of tocTargets) {
        const targetId = href.startsWith("#") ? href.slice(1) : href;
        expect(
          await page.evaluate((id) => document.getElementById(id) !== null, targetId),
          `${slug} TOC target ${href}`
        ).toBe(true);
      }
    }
  });

  test("social preview selects the 640w candidate at the lg boundary", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 720 });
    await gotoWithTheme(page, "/projects/octo-rill", "light");

    const socialPreviewImage = page.locator(".project-social-preview img");
    await expect
      .poll(() => socialPreviewImage.evaluate((image: HTMLImageElement) => image.currentSrc))
      .toMatch(/octo-rill-light-640\.(avif|webp)$/);
  });

  test("remaining project posters preserve progressive media delivery", async ({ page }) => {
    await gotoWithTheme(page, "/projects", "light");

    const posters = page.locator(".project-poster");
    const posterImages = page.locator("img[data-project-poster-image]");
    const lazyPosters = page.locator('img[data-project-poster-image][loading="lazy"]');
    const kaisouPoster = posters
      .filter({ has: page.getByRole("img", { name: "KaisouMail 项目海报" }) })
      .first();
    const kaisouImage = kaisouPoster.locator("img[data-project-poster-image]");

    await expect(posterImages).toHaveCount(17);
    await expect(lazyPosters).toHaveCount(16);
    await expect(kaisouPoster.locator(".project-poster-preview")).toBeVisible();
    await expect(kaisouPoster.locator(".project-poster-copy")).toHaveCount(0);
    await expect(kaisouPoster.locator(".project-poster-scrim")).toHaveCount(0);
    await expect(kaisouPoster.locator('source[type="image/avif"]')).toHaveAttribute(
      "srcset",
      /kaisoumail-light-480\.avif 480w/
    );
    await expect(kaisouPoster.locator('source[type="image/webp"]')).toHaveAttribute(
      "srcset",
      /kaisoumail-light-480\.webp 480w/
    );
    await expect(kaisouImage).toHaveAttribute("src", /kaisoumail-light-960\.webp$/);
    await expect(kaisouImage).toHaveClass(/is-loaded/);
    await expect(
      posters.filter({ has: page.locator(".project-poster-media") }).locator(".project-poster-copy")
    ).toHaveCount(0);

    const themedPoster = page
      .getByRole("link", { name: "查看 IsolaRail 项目案例" })
      .locator(".project-poster");
    await expect(themedPoster.locator(".project-poster-copy")).toHaveCount(0);
    await expect(themedPoster.locator(".project-poster-scrim")).toHaveCount(0);
  });

  test("empty runtime BaseURLs keep the three selected project posters", async ({ page }) => {
    await page.setViewportSize({ width: 1780, height: 1071 });
    const runtimeRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/public/metrics/v1/")) runtimeRequests.push(request.url());
    });
    await gotoWithTheme(page, "/projects", "light");

    const runtimeEnabled = [
      process.env.PUBLIC_TOKEN_NE_METRICS_BASE_URL,
      process.env.PUBLIC_TAVILY_HIKARI_METRICS_BASE_URL,
      process.env.PUBLIC_OCTO_RILL_METRICS_BASE_URL,
    ].every(Boolean);
    if (!runtimeEnabled) {
      await expect(page.locator(".project-runtime-panel")).toHaveCount(0);
      for (const slug of ["token-ne", "tavily-hikari", "octo-rill"]) {
        const card = page.locator(`.projects-poster-card:has(a[href="/projects/${slug}/"])`);
        await expect(card.locator(".project-poster")).toHaveCount(1);
      }
      expect(runtimeRequests).toEqual([]);
      return;
    }

    const forbiddenLabels = [
      "成功率",
      "P95",
      "代理状态",
      "实例状态",
      "最近同步",
      "上次全量",
      "Mock",
    ];
    const cards = {
      tokenNe: page.locator('.projects-poster-card:has(a[href="/projects/token-ne/"])'),
      hikari: page.locator('.projects-poster-card:has(a[href="/projects/tavily-hikari/"])'),
      octo: page.locator('.projects-poster-card:has(a[href="/projects/octo-rill/"])'),
    } as const;

    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "light");
    await expect
      .poll(() =>
        page
          .locator(".project-runtime-panel")
          .evaluateAll((panels) =>
            panels.map((panel) =>
              getComputedStyle(panel).getPropertyValue("--runtime-panel-rgb").trim()
            )
          )
      )
      .toEqual(["232, 242, 250", "230, 240, 249", "229, 242, 235"]);

    for (const card of Object.values(cards)) {
      await expect(card.locator(".project-runtime-panel")).toHaveCount(1);
      await expect(card.locator("[data-runtime-project-logo]")).toHaveCount(1);
      await expect(card.locator(".runtime-panel-atmosphere")).toHaveCount(1);
      await expect(card.locator(".runtime-panel-art-stage")).toHaveCount(1);
      await expect(card.locator("img[data-runtime-background]")).toHaveCount(1);
      await expect(card.locator(".runtime-panel-art-stage svg")).toHaveCount(0);
      await expect(card.locator("[data-runtime-fallback-poster]")).toHaveCount(1);
      await expect(card.locator("[data-runtime-fallback-poster]")).toBeHidden();
      await expect(
        card.locator(".runtime-panel-art-stage img:not([data-runtime-background])")
      ).toHaveCount(0);
      const cardText = await card.innerText();
      for (const label of forbiddenLabels) expect(cardText).not.toContain(label);
      await expect(card.locator(".project-runtime-panel")).toHaveCSS("aspect-ratio", "4 / 5");
      await expect(card.locator(".project-runtime-panel")).toHaveCSS("border-radius", "25.6px");
      await expect
        .poll(() =>
          card.locator(".project-runtime-panel").evaluate((panel) => {
            const panelBounds = panel.getBoundingClientRect();
            const art = panel.querySelector(".runtime-panel-art-stage");
            const artBounds = art?.getBoundingClientRect();
            if (!art || !artBounds) return false;
            return (
              getComputedStyle(art).position === "absolute" &&
              artBounds.left >= panelBounds.left - 0.5 &&
              artBounds.top >= panelBounds.top - 0.5 &&
              artBounds.right <= panelBounds.right + 0.5 &&
              artBounds.bottom <= panelBounds.bottom + 0.5
            );
          })
        )
        .toBe(true);
      await expect
        .poll(() =>
          card.locator(".runtime-sparkline").evaluateAll((sparklines) =>
            sparklines.every((sparkline) => {
              const sparklineBounds = sparkline.getBoundingClientRect();
              const canvas = sparkline.querySelector("canvas");
              if (!canvas) return false;
              const canvasBounds = canvas.getBoundingClientRect();
              return (
                canvasBounds.left >= sparklineBounds.left - 0.5 &&
                canvasBounds.top >= sparklineBounds.top - 0.5 &&
                canvasBounds.right <= sparklineBounds.right + 0.5 &&
                canvasBounds.bottom <= sparklineBounds.bottom + 0.5
              );
            })
          )
        )
        .toBe(true);
      await expect
        .poll(() =>
          card.locator(".runtime-metric").evaluateAll((metrics) =>
            metrics.every((metric) => {
              const value = metric.querySelector<HTMLElement>(".runtime-metric-value");
              const unit = metric.querySelector<HTMLElement>(".runtime-metric-unit");
              const chart = metric.querySelector<HTMLElement>(".runtime-sparkline");
              const label = metric.querySelector<HTMLElement>(".runtime-metric-label");
              if (!value || !chart || !label) return false;
              const metricBounds = metric.getBoundingClientRect();
              const chartBounds = chart.getBoundingClientRect();
              const chartStyle = getComputedStyle(chart);
              const labelStyle = getComputedStyle(label);
              const valueStyle = getComputedStyle(value);
              const anchor = unit ?? value;
              const isBarChart = chart.classList.contains("runtime-sparkline--bars");
              return (
                chartStyle.position === "absolute" &&
                Number(chartStyle.zIndex) < Number(labelStyle.zIndex) &&
                Number(chartStyle.zIndex) < Number(valueStyle.zIndex) &&
                chartBounds.left <= metricBounds.left + 1.5 &&
                (isBarChart
                  ? chartBounds.top >= metricBounds.top + 35 &&
                    chartBounds.top < metricBounds.bottom &&
                    chartBounds.bottom >= metricBounds.bottom - 0.5
                  : chartBounds.top <= metricBounds.top + 1.5) &&
                chartBounds.right >= metricBounds.right - 0.5 &&
                anchor.getBoundingClientRect().bottom <= metricBounds.bottom + 0.5
              );
            })
          )
        )
        .toBe(true);
    }

    await expect(cards.tokenNe.locator("[data-runtime-project-logo] img")).toHaveCount(2);
    await expect(cards.tokenNe.locator(".runtime-project-logo-name")).toHaveText("Token ne");
    await expect(cards.tokenNe.locator("[data-runtime-project-logo] img").first()).toHaveAttribute(
      "src",
      /token-ne-product-mark/
    );
    await expect(cards.hikari.locator("[data-runtime-project-logo] img")).toHaveCount(2);
    await expect(cards.hikari.locator("[data-runtime-project-logo] img").first()).toHaveAttribute(
      "src",
      /tavily-hikari-lockup-/
    );
    await expect(cards.octo.locator("[data-runtime-project-logo] img")).toHaveCount(2);
    await expect(cards.octo.locator("[data-runtime-project-logo] img").first()).toHaveAttribute(
      "src",
      /octo-rill-wordmark-/
    );

    await expect
      .poll(() =>
        cards.tokenNe.locator(".runtime-metric").evaluateAll((metrics) => {
          const heights = metrics.map((metric) => metric.getBoundingClientRect().height);
          return (
            metrics.every((metric) => getComputedStyle(metric).minHeight === "0px") &&
            heights.every((height) => height > 0 && height <= 80)
          );
        })
      )
      .toBe(true);

    await expect(cards.tokenNe).toContainText("实时 Token/分钟");
    await expect(cards.tokenNe).toContainText("并行调用数");
    await expect(cards.tokenNe).toContainText("今日 Token 消耗量");
    await expect(cards.tokenNe.locator(".runtime-metric-unit")).toHaveCount(0);
    await expect(cards.tokenNe.locator(".runtime-sparkline")).toHaveCount(3);
    await expect(cards.tokenNe.locator(".runtime-sparkline .uplot")).toHaveCount(3);
    await expect(cards.tokenNe.locator('[data-runtime-chart-mode="area"]')).toHaveCount(3);
    await expect(cards.tokenNe.locator('[aria-label*="面积趋势图"]')).toHaveCount(3);
    await expect(cards.tokenNe.locator(".runtime-metric-value").nth(0)).toHaveText("793.76K");
    await expect(cards.tokenNe.locator(".runtime-metric-value").nth(2)).toHaveText("2.11B");
    await expect(
      cards.tokenNe.locator('.runtime-sparkline[aria-label^="今日 Token 消耗量"]')
    ).toHaveAttribute("data-runtime-chart-placement", "right");
    await expect(
      cards.tokenNe.locator('.runtime-sparkline[data-runtime-range="today"]')
    ).toHaveAttribute("data-runtime-point-count", "25");
    await expect(
      cards.tokenNe.locator('.runtime-sparkline[data-runtime-range="today"]')
    ).toHaveAttribute("data-runtime-future-count", "8");
    await expect(cards.tokenNe.locator(".runtime-activity-cell")).toHaveCount(90);
    await expect(cards.tokenNe.locator(".runtime-activity-slot--empty")).toHaveCount(8);
    await expect(cards.tokenNe.locator(".runtime-chart-axis")).toHaveCount(0);
    await expect(cards.hikari).toContainText("今日请求次数");
    await expect(cards.hikari).toContainText("今日积分消耗量");
    await expect(cards.hikari).toContainText("本月积分消耗量");
    await expect(cards.hikari).toContainText("积分总量");
    await expect(cards.hikari.locator(".runtime-sparkline")).toHaveCount(4);
    await expect(cards.hikari.locator(".runtime-sparkline .uplot")).toHaveCount(4);
    await expect(cards.hikari.locator('[data-runtime-chart-variant="bars"]')).toHaveCount(2);
    await expect(cards.hikari.locator('[data-runtime-chart-variant="bars"] .uplot')).toHaveCount(2);
    await expect(cards.hikari.locator('[data-runtime-chart-mode="bars"]')).toHaveCount(2);
    await expect(cards.hikari.locator('[data-runtime-chart-mode="area"]')).toHaveCount(2);
    await expect(
      cards.hikari.locator('[data-runtime-chart-variant="bars"][aria-label^="本月积分消耗量"]')
    ).toHaveCount(1);
    await expect(
      cards.hikari.locator('[data-runtime-chart-variant="bars"][aria-label^="积分总量"]')
    ).toHaveCount(1);
    await expect(cards.hikari.locator('[data-runtime-chart-variant="line"]')).toHaveCount(2);
    await expect(cards.hikari.locator(".runtime-metric-value").nth(2)).toHaveText("1.59K");
    await expect(cards.hikari.locator(".runtime-metric-value").nth(3)).toHaveText("21K");
    await expect
      .poll(() =>
        cards.hikari.locator(".runtime-metric").evaluateAll((metrics) => {
          const heights = metrics.map((metric) => metric.getBoundingClientRect().height);
          return (
            metrics.every((metric) => getComputedStyle(metric).minHeight === "0px") &&
            heights[2] > heights[0] &&
            Math.max(...heights) <= 85
          );
        })
      )
      .toBe(true);
    await expect(
      cards.hikari.locator('.runtime-sparkline[data-runtime-range="today"]')
    ).toHaveCount(2);
    await expect(
      cards.hikari.locator('.runtime-sparkline[data-runtime-range="today"]').first()
    ).toHaveAttribute("data-runtime-future-count", "8");
    await expect(cards.hikari.locator(".runtime-activity-cell")).toHaveCount(90);
    await expect(cards.hikari.locator(".runtime-activity-slot--empty")).toHaveCount(8);
    await expect(cards.hikari.locator(".runtime-chart-axis")).toHaveCount(0);
    for (const card of [cards.tokenNe, cards.hikari]) {
      await expect
        .poll(() =>
          card.locator(".runtime-activity-grid").evaluate((grid) => {
            const cells = Array.from(grid.children) as HTMLElement[];
            return {
              weekCount: grid.getAttribute("data-week-count"),
              weekdayCount: grid.getAttribute("data-weekday-count"),
              maxWeek: Math.max(
                ...cells.map((cell) => Number(cell.style.getPropertyValue("--runtime-week")))
              ),
              weekdayCountFromCells: new Set(
                cells.map((cell) => cell.style.getPropertyValue("--runtime-weekday"))
              ).size,
              gridColumnCount: new Set(cells.map((cell) => getComputedStyle(cell).gridColumn)).size,
              gridRowCount: new Set(cells.map((cell) => getComputedStyle(cell).gridRow)).size,
            };
          })
        )
        .toEqual({
          weekCount: "14",
          weekdayCount: "7",
          maxWeek: 14,
          weekdayCountFromCells: 7,
          gridColumnCount: 14,
          gridRowCount: 7,
        });
    }
    await expect(cards.octo).toContainText("去重仓库数");
    await expect(cards.octo).toContainText("压力值");
    await expect(cards.octo.locator(".runtime-sparkline")).toHaveCount(2);
    await expect(cards.octo.locator(".runtime-sparkline .uplot")).toHaveCount(2);
    await expect(cards.octo.locator(".runtime-freshness-grid")).toHaveCount(1);
    await expect(cards.octo.locator(".runtime-freshness-cell")).toHaveCount(501);
    await expect(cards.octo.locator(".runtime-freshness-list")).toHaveCount(0);
    await expect
      .poll(async () => {
        const [tokenNeActivityHeight, hikariActivityHeight, octoFreshnessHeight] =
          await Promise.all([
            cards.tokenNe
              .locator(".runtime-activity-grid")
              .evaluate((grid) => grid.getBoundingClientRect().height),
            cards.hikari
              .locator(".runtime-activity-grid")
              .evaluate((grid) => grid.getBoundingClientRect().height),
            cards.octo
              .locator(".runtime-freshness-grid")
              .evaluate((grid) => grid.getBoundingClientRect().height),
          ]);
        return (
          octoFreshnessHeight > tokenNeActivityHeight && octoFreshnessHeight > hikariActivityHeight
        );
      })
      .toBe(true);
    await expect
      .poll(() =>
        cards.octo
          .locator(".runtime-freshness-cell")
          .evaluateAll((cells) => cells.slice(0, 8).map((cell) => cell.dataset.statusCode))
      )
      .toEqual(["0", "1", "1", "0", "0", "0", "1", "0"]);
    await expect
      .poll(() =>
        cards.octo
          .locator(".runtime-freshness-cell")
          .evaluateAll((cells) => cells.slice(-8).map((cell) => cell.dataset.statusCode))
      )
      .toEqual(["1", "0", "2", "1", "0", "0", "0", "0"]);

    const lastTokenNePoint = cards.tokenNe.locator(
      '.runtime-activity-cell[data-date="2026-09-27"]'
    );
    const activityGridHeightBeforeTooltip = await cards.tokenNe
      .locator(".runtime-activity-grid")
      .evaluate((grid) => grid.getBoundingClientRect().height);
    await lastTokenNePoint.focus();
    await expect(lastTokenNePoint).toBeFocused();
    const runtimeTooltip = page.getByRole("tooltip");
    await expect(runtimeTooltip).toBeVisible();
    await expect(runtimeTooltip).toContainText("2026-09-27");
    await expect(runtimeTooltip).toContainText("Token 消耗量");
    await expect(runtimeTooltip).toContainText("2.12B Token");
    await expect
      .poll(() =>
        cards.tokenNe
          .locator(".runtime-activity-grid")
          .evaluate((grid) => grid.getBoundingClientRect().height)
      )
      .toBe(activityGridHeightBeforeTooltip);
    await lastTokenNePoint.click();
    await expect(page).toHaveURL(/\/projects\/?$/);

    await page.setViewportSize({ width: 1048, height: 933 });
    await gotoWithTheme(page, "/projects", "dark");
    await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");
    await expect
      .poll(() =>
        page
          .locator(".project-runtime-panel")
          .evaluateAll((panels) =>
            panels.map((panel) =>
              getComputedStyle(panel).getPropertyValue("--runtime-panel-rgb").trim()
            )
          )
      )
      .toEqual(["16, 35, 52", "18, 38, 58", "18, 43, 43"]);
    const narrowTokenNeValue = cards.tokenNe.locator("[data-runtime-value]").first();
    await expect(narrowTokenNeValue).toHaveText("793.76K");
    await expect(narrowTokenNeValue).toHaveAttribute("data-runtime-value-truncated", "true");
    await expect(narrowTokenNeValue).not.toContainText("...");
    await narrowTokenNeValue.hover();
    const narrowValueTooltip = cards.tokenNe.locator("[data-runtime-value-tooltip]").first();
    await expect(narrowValueTooltip).toBeVisible();
    await expect(narrowValueTooltip).toHaveText("793.76K");
    await expect(narrowValueTooltip).toHaveCSS("position", "absolute");

    await page.setViewportSize({ width: 393, height: 852 });
    await gotoWithTheme(page, "/projects", "dark");
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
        )
      )
      .toBe(true);
    await expect(page.locator(".project-runtime-panel")).toHaveCount(3);
    await expect(page.locator(".project-runtime-panel").first()).toHaveCSS("border-radius", "14px");
  });

  test("project poster preserves its fallback when image delivery fails", async ({ page }) => {
    await page.route(/\/projects\/posters\/kaisoumail-light-(480|960)\.(avif|webp)$/, (route) =>
      route.abort()
    );
    await gotoWithTheme(page, "/projects/kaisoumail", "light");

    const poster = page.locator(".project-poster");
    const image = poster.locator("img[data-project-poster-image]");
    await expect(poster.locator(".project-poster-fallback")).toBeVisible();
    await expect(poster.locator(".project-poster-copy")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "KaisouMail" })).toBeVisible();
    await expect(image).toHaveClass(/is-error/);
  });

  test("project poster disables the reveal transition for reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await gotoWithTheme(page, "/projects/kaisoumail", "dark");

    await expect(page.locator(".project-poster-image")).toHaveCSS("transition-duration", "0s");
  });

  test("Oidrune fallback poster follows the active color theme", async ({ page }) => {
    const readPosterTheme = () =>
      page.locator(".project-poster").evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          surface: style.getPropertyValue("--project-poster-surface-rgb").trim(),
          mark: style.getPropertyValue("--project-poster-mark-rgb").trim(),
          background: style.backgroundImage,
        };
      });

    await gotoWithTheme(page, "/projects/oidrune", "light");
    await expect(page.locator(".project-poster-fallback")).toBeVisible();
    await expect.poll(readPosterTheme).toMatchObject({
      surface: "236, 242, 237",
      mark: "36, 53, 45",
    });

    await gotoWithTheme(page, "/projects/oidrune", "dark");
    await page.evaluate(() => {
      document.documentElement.dataset.uiTheme = "dark";
    });
    await expect.poll(readPosterTheme).toMatchObject({
      surface: "22, 32, 27",
      mark: "255, 255, 255",
    });
  });

  test("mobile detail reading measure does not apply a second horizontal gutter", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoWithTheme(page, "/posts/hello-world", "light");

    const detailContainer = page.locator(".nature-detail-container");
    const readingMeasure = detailContainer.locator(":scope > .nature-reading-measure");
    const [containerBounds, readingBounds, horizontalPadding] = await Promise.all([
      detailContainer.boundingBox(),
      readingMeasure.boundingBox(),
      detailContainer.evaluate((element) => {
        const style = getComputedStyle(element);
        return Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      }),
    ]);

    expect(containerBounds).not.toBeNull();
    expect(readingBounds).not.toBeNull();
    expect(
      Math.abs((readingBounds?.width ?? 0) - ((containerBounds?.width ?? 0) - horizontalPadding))
    ).toBeLessThanOrEqual(1);
  });

  test("mobile search entry still redirects correctly", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoWithTheme(page, "/", "light");

    const shellInstanceId = await page.locator("html").getAttribute("data-public-session-id");
    const searchEntry = page.getByTestId("command-box-trigger-icon");
    await expect(searchEntry).toBeVisible();
    await searchEntry.click();
    const searchInput = page.getByTestId("command-box-input");
    await expect(searchInput).toBeVisible();
    await searchInput.fill("Vue");
    await searchInput.press("Enter");

    await expect(page).toHaveURL(/\/search\/?\?q=Vue(?:&mode=rag)?$/);
    await expect(page.getByRole("heading", { name: "搜索内容" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "data-public-session-id",
      shellInstanceId ?? ""
    );
  });

  test("mobile search keeps visible header navigation on a second aligned row", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await gotoWithTheme(page, "/search/?q=SSH", "light");

    const headerSurface = page.locator(".nature-site-header .nature-surface");
    const mainContainer = page.locator("main .nature-container:visible").first();
    const mobileNavigation = page.getByRole("navigation", { name: "Main navigation" });
    const brand = page.getByRole("link", { name: "Ivan's Blog" });

    await expect(headerSurface).toBeVisible();
    await expect(mainContainer).toBeVisible();
    await expect(mobileNavigation).toBeVisible();
    const articleNavigationLink = mobileNavigation.getByRole("link", {
      name: "文章",
      exact: true,
    });
    await expect(articleNavigationLink).toBeVisible();
    await expect(articleNavigationLink.locator("svg")).toHaveCount(1);
    await expect(page.locator('summary[aria-label="打开导航"]')).toHaveCount(0);

    const [headerBounds, mainBounds, navigationBounds, brandBounds] = await Promise.all([
      headerSurface.boundingBox(),
      mainContainer.boundingBox(),
      mobileNavigation.boundingBox(),
      brand.boundingBox(),
    ]);

    expect(headerBounds).not.toBeNull();
    expect(mainBounds).not.toBeNull();
    expect(navigationBounds).not.toBeNull();
    expect(brandBounds).not.toBeNull();
    expect(Math.abs((headerBounds?.x ?? 0) - (mainBounds?.x ?? 0))).toBeLessThanOrEqual(1);
    expect(Math.abs((headerBounds?.width ?? 0) - (mainBounds?.width ?? 0))).toBeLessThanOrEqual(1);
    expect(navigationBounds?.y ?? 0).toBeGreaterThanOrEqual(
      brandBounds?.y ?? 0 + (brandBounds?.height ?? 0)
    );

    await expect(page.getByRole("button", { name: "Auto" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "RSS Feed" })).toBeVisible();
  });

  test("medium header distributes navigation across the available row", async ({ page }) => {
    for (const width of [640, 772, 1023]) {
      await page.setViewportSize({ width, height: width === 772 ? 599 : 800 });
      await gotoWithTheme(page, "/posts/code-block-fixture", "dark");

      const headerSurface = page.locator(".nature-site-header .nature-surface");
      const brand = page.getByRole("link", { name: "Ivan's Blog" });
      const navigation = page.getByRole("navigation", { name: "Main navigation" });
      const navigationList = navigation.locator("ul");
      const tools = page.locator(".nature-header-tools");
      const [headerBounds, brandBounds, navigationBounds, listBounds, toolsBounds, navMetrics] =
        await Promise.all([
          headerSurface.boundingBox(),
          brand.boundingBox(),
          navigation.boundingBox(),
          navigationList.boundingBox(),
          tools.boundingBox(),
          navigation.evaluate((nav) => {
            const list = nav.querySelector("ul");
            if (!list) return null;
            const links = [...list.querySelectorAll("a")].map((link) => {
              const rect = link.getBoundingClientRect();
              const styles = getComputedStyle(link);
              const horizontalInsets =
                Number.parseFloat(styles.paddingLeft) +
                Number.parseFloat(styles.paddingRight) +
                Number.parseFloat(styles.borderLeftWidth) +
                Number.parseFloat(styles.borderRightWidth);
              return {
                left: rect.left,
                right: rect.right,
                contentWidth: rect.width - horizontalInsets,
              };
            });
            return {
              gaps: links.slice(1).map((link, index) => link.left - links[index].right),
              averageContentWidth:
                links.reduce((total, link) => total + link.contentWidth, 0) / links.length,
            };
          }),
        ]);

      expect(headerBounds).not.toBeNull();
      expect(brandBounds).not.toBeNull();
      expect(navigationBounds).not.toBeNull();
      expect(listBounds).not.toBeNull();
      expect(toolsBounds).not.toBeNull();
      expect(navMetrics).not.toBeNull();

      const brandCenter = (brandBounds?.y ?? 0) + (brandBounds?.height ?? 0) / 2;
      const toolsCenter = (toolsBounds?.y ?? 0) + (toolsBounds?.height ?? 0) / 2;
      expect(Math.abs(brandCenter - toolsCenter)).toBeLessThanOrEqual(1);
      expect(navigationBounds?.y ?? 0).toBeGreaterThan(
        (brandBounds?.y ?? 0) + (brandBounds?.height ?? 0)
      );
      expect(
        Math.abs((listBounds?.x ?? 0) - ((navigationBounds?.x ?? 0) + 16))
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(
          (navigationBounds?.x ?? 0) +
            (navigationBounds?.width ?? 0) -
            ((listBounds?.x ?? 0) + (listBounds?.width ?? 0)) -
            16
        )
      ).toBeLessThanOrEqual(1);
      expect(listBounds?.width ?? 0).toBeLessThan(navigationBounds?.width ?? 0);
      const headerRight = (headerBounds?.x ?? 0) + (headerBounds?.width ?? 0);
      const toolsRight = (toolsBounds?.x ?? 0) + (toolsBounds?.width ?? 0);
      const navigationRight = (navigationBounds?.x ?? 0) + (navigationBounds?.width ?? 0);
      expect(toolsRight).toBeLessThanOrEqual(headerRight + 1);
      expect(navigationRight).toBeLessThanOrEqual(headerRight + 1);
      const gaps = navMetrics?.gaps ?? [];
      const averageContentWidth = navMetrics?.averageContentWidth ?? 0;
      expect(gaps).toHaveLength(4);
      expect(averageContentWidth).toBeGreaterThan(0);
      expect(gaps[0] ?? 0).toBeGreaterThanOrEqual(16);
      for (const gap of gaps) {
        expect(gap).toBeCloseTo(gaps[0] ?? 0, 0);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth
        )
      ).toBe(false);
    }
  });

  test("desktop header tools share a 36px visual frame", async ({ page }) => {
    for (const width of [1024, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await gotoWithTheme(page, "/posts/code-block-fixture", "dark");

      const toolHeights = await page.evaluate(() =>
        [
          ".nature-header-search",
          ".nature-header-tools > .nature-icon-button",
          ".nature-header-tools .nature-header-theme-toggle",
          ".nature-header-tools .nature-mobile-theme-trigger",
        ].flatMap((selector) =>
          [...document.querySelectorAll<HTMLElement>(selector)]
            .map((element) => ({
              element,
              height: element.getBoundingClientRect().height,
            }))
            .filter(
              ({ element, height }) => getComputedStyle(element).display !== "none" && height > 0
            )
            .map(({ height }) => height)
        )
      );

      expect(toolHeights.length).toBeGreaterThanOrEqual(3);
      for (const height of toolHeights) expect(height).toBeCloseTo(36, 0);
    }
  });

  test("mobile header keeps the RSS control touch-sized", async ({ page }) => {
    await page.setViewportSize({ width: 438, height: 852 });
    await gotoWithTheme(page, "/search/?q=SSH", "light");

    const rssLink = page.getByRole("link", { name: "RSS Feed" });
    await expect(rssLink).toBeVisible();
    await expect(rssLink).toHaveCSS("width", "44px");
    await expect(rssLink).toHaveCSS("height", "44px");
  });

  test("mobile public header scroll follows document movement and settles at endpoints", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await gotoWithTheme(page, "/memos", "light");

    const header = page.locator("[data-public-header]");
    await expect(header).toHaveAttribute("data-public-header-state", "expanded");

    const initialHeight = await header.evaluate(
      (element) => element.getBoundingClientRect().height
    );
    expect(initialHeight).toBeGreaterThan(0);

    const firstScroll = Math.min(
      48,
      Math.max(
        1,
        await page.evaluate(() => document.documentElement.scrollHeight - innerHeight - 1)
      )
    );
    await page.evaluate((scrollY) => window.scrollTo(0, scrollY), firstScroll);
    await expect
      .poll(() => header.getAttribute("data-public-header-offset"))
      .toBe(`${Math.max(initialHeight - firstScroll, 0)}`);

    const collapseScroll = Math.min(
      Math.ceil(initialHeight * 1.2),
      await page.evaluate(() => document.documentElement.scrollHeight - innerHeight - 1)
    );
    await page.evaluate((scrollY) => window.scrollTo(0, scrollY), collapseScroll);
    await expect(header).toHaveAttribute("data-public-header-state", "collapsed");
    await expect(header).toHaveAttribute("data-public-header-offset", "0");
    await expect
      .poll(() => header.evaluate((element) => element.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(0);
    expect(await header.evaluate((element) => element.getBoundingClientRect().top)).toBeCloseTo(
      -initialHeight,
      0
    );

    const firstNavigationLink = header.getByRole("link", { name: "文章", exact: true });
    await firstNavigationLink.focus();
    await expect(header).toHaveAttribute("data-public-header-state", "expanded");
    await expect(firstNavigationLink).not.toHaveAttribute("tabindex", "-1");

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(header).toHaveAttribute("data-public-header-state", "expanded");
  });

  test("mobile header keeps a focused control visible during collapse", async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await gotoWithTheme(page, "/memos", "light");

    const header = page.locator("[data-public-header]");
    const firstNavigationLink = header.getByRole("link", { name: "文章", exact: true });
    await firstNavigationLink.focus();

    const headerHeight = await header.evaluate((element) => element.getBoundingClientRect().height);
    const maxScroll = await page.evaluate(
      () => document.documentElement.scrollHeight - innerHeight - 1
    );
    await page.evaluate(
      (scrollY) => window.scrollTo(0, scrollY),
      Math.min(Math.ceil(headerHeight * 1.2), maxScroll)
    );

    await expect(header).toHaveAttribute("data-public-header-state", "expanded");
    await expect(firstNavigationLink).toBeFocused();
    await expect(firstNavigationLink).not.toHaveAttribute("tabindex", "-1");
  });

  test("mobile header settles only after touch release", async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await gotoWithTheme(page, "/memos", "light");

    const header = page.locator("[data-public-header]");
    const initialHeight = await header.evaluate(
      (element) => element.getBoundingClientRect().height
    );
    await page.evaluate(() => window.dispatchEvent(new Event("touchstart")));
    const firstTouchScroll = Math.ceil(initialHeight * 0.3);
    await page.evaluate((scrollY) => window.scrollTo(0, scrollY), firstTouchScroll);
    await page.evaluate((scrollY) => window.scrollTo(0, scrollY), firstTouchScroll - 5);
    await page.waitForTimeout(180);

    await expect(header).toHaveAttribute("data-public-header-state", "partial");
    await expect(header).toHaveAttribute(
      "data-public-header-offset",
      `${initialHeight - firstTouchScroll + 5}`
    );
    await expect.poll(() => header.getAttribute("data-public-header-settling")).toBeNull();

    await page.evaluate(() => window.dispatchEvent(new Event("touchend")));
    await expect(header).toHaveAttribute("data-public-header-state", "expanded");
  });

  test("mobile header honors reduced motion and remeasures its height", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 393, height: 852 });
    await gotoWithTheme(page, "/memos", "light");

    const header = page.locator("[data-public-header]");
    await expect
      .poll(() => header.evaluate((element) => getComputedStyle(element).transitionProperty))
      .toBe("none");

    const initialHeight = await header.getAttribute("data-public-header-height");
    expect(initialHeight).toBeTruthy();
    await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>("[data-public-header]");
      if (header) header.style.minHeight = "180px";
    });
    await expect
      .poll(() => header.getAttribute("data-public-header-height"))
      .not.toBe(initialHeight);
  });

  test("public header resets on client navigation and stays untouched on desktop", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await gotoWithTheme(page, "/memos", "dark");

    const mobileHeader = page.locator("[data-public-header]");
    const maxScroll = await page.evaluate(
      () => document.documentElement.scrollHeight - innerHeight - 1
    );
    await page.evaluate((scrollY) => window.scrollTo(0, scrollY), Math.min(220, maxScroll));
    await expect(mobileHeader).toHaveAttribute("data-public-header-state", "collapsed");

    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "文章", exact: true })
      .click();
    await expect(page).toHaveURL(/\/posts\/$/);
    await expect(page.locator("[data-public-header]")).toHaveAttribute(
      "data-public-header-state",
      "expanded"
    );

    await page.setViewportSize({ width: 1024, height: 768 });
    await gotoWithTheme(page, "/posts", "dark");
    const desktopHeader = page.locator("[data-public-header]");
    await expect(desktopHeader).toBeVisible();
    await expect(desktopHeader).toHaveAttribute("data-public-header-state", "expanded");
    await expect(desktopHeader).toHaveCSS("top", "0px");
    await expect(desktopHeader).not.toHaveAttribute("data-public-header-offset");
  });

  test("mobile search exposes its results region in the first viewport", async ({ page }) => {
    await page.setViewportSize({ width: 438, height: 852 });
    await gotoWithTheme(page, "/search/?q=SSH", "light");

    const resultsRegion = page.locator("[data-search-island] [data-search-results-region]");
    const firstResult = resultsRegion.locator(":scope > *").first();
    await expect(resultsRegion).toBeVisible();
    await expect(firstResult).toBeVisible();

    const bounds = await firstResult.boundingBox();
    expect(bounds).not.toBeNull();
    // The three-way search mode control adds one compact row before results.
    expect(bounds?.y ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(520);
  });

  test("mobile search avoids repeating its page purpose", async ({ page }) => {
    await page.setViewportSize({ width: 438, height: 852 });
    await gotoWithTheme(page, "/search/?q=SSH", "light");

    const redundantKicker = page.locator(
      "[data-search-island] [data-search-query-panel] .nature-kicker"
    );
    await expect(redundantKicker).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "搜索内容" })).toBeVisible();
  });

  test("mobile search removes the redundant no-results summary", async ({ page }) => {
    await page.setViewportSize({ width: 438, height: 852 });
    await gotoWithTheme(page, "/search/?q=SSH", "light");

    const queryPanel = page.locator("[data-search-island] [data-search-query-panel]");
    const redundantSummary = queryPanel.getByText("还没有找到「SSH」", { exact: true });
    await expect(redundantSummary).toHaveCount(1);
    await expect(redundantSummary).toBeHidden();
    await expect(page.getByRole("heading", { name: "没有找到相关内容" })).toBeVisible();
  });

  test("query stays visible while the search island is waiting to hydrate", async ({ page }) => {
    let releaseSearchIsland: (() => void) | undefined;
    let markSearchIslandRequested: (() => void) | undefined;
    const searchIslandGate = new Promise<void>((resolve) => {
      releaseSearchIsland = resolve;
    });
    const searchIslandRequested = new Promise<void>((resolve) => {
      markSearchIslandRequested = resolve;
    });

    await page.route(/\/_astro\/PublicRouter\.[^/]+\.js$/, async (route) => {
      markSearchIslandRequested?.();
      await searchIslandGate;
      await route.continue();
    });

    try {
      await page.addInitScript(() => localStorage.setItem("theme", "light"));
      await page.goto("/search/?q=SSH%20%E6%8E%92%E9%9A%9C", {
        waitUntil: "commit",
      });
      await searchIslandRequested;

      const bootstrap = page.locator("[data-search-bootstrap]");
      const islandHost = page.locator("[data-search-island]");
      const routerIsland = page.locator('astro-island[component-url*="PublicRouter"]');
      await expect(bootstrap).toBeVisible();
      await expect(islandHost).toBeHidden();
      await expect(page.getByRole("textbox", { name: "搜索关键词" })).toHaveCount(1);
      await expect(page.getByRole("textbox", { name: "搜索关键词" })).toHaveValue("SSH 排障");
      await expect(bootstrap.getByLabel("搜索结果加载中")).toBeVisible();
      await expect(bootstrap.getByText("正在检索「SSH 排障」")).toBeVisible();
      await expect(bootstrap.getByText("等待输入关键词")).toBeHidden();
      await expect(bootstrap.getByText("输入关键词开始搜索")).toBeHidden();

      await routerIsland.dispatchEvent("public-search:error");
      await expect(page.getByRole("alert")).toContainText("搜索组件暂时没有加载完成");
      await expect(page.getByRole("alert")).toContainText("SSH 排障");
      await expect(page.getByRole("button", { name: "刷新重试" })).toBeVisible();
      await expect(bootstrap.getByLabel("搜索结果加载中")).toBeHidden();

      releaseSearchIsland?.();
      await expect(routerIsland).toHaveAttribute("data-search-ready", "true");
      await expect(bootstrap).toBeHidden();
      await expect(islandHost).toBeVisible();
      await expect(page.getByRole("textbox", { name: "搜索关键词" })).toHaveValue("SSH 排障");

      await page.goto("/search/?q=%20%20", { waitUntil: "commit" });
      await expect(page.locator('astro-island[component-url*="PublicRouter"]')).toHaveAttribute(
        "data-search-ready",
        "true"
      );
      await expect(page.locator("[data-search-bootstrap]")).toBeHidden();
      await expect(page.getByText("等待输入关键词")).toBeVisible();
      await expect(page.getByText("输入关键词开始搜索")).toBeVisible();
    } finally {
      releaseSearchIsland?.();
    }
  });

  test("public mobile density stays compact without shrinking touch targets", async ({ page }) => {
    for (const width of [393, 375, 360, 359, 320]) {
      await page.setViewportSize({
        width,
        height: width === 393 ? 852 : width === 320 ? 700 : 800,
      });

      for (const route of ["/", "/memos", "/posts", "/search", "/projects"]) {
        await gotoWithTheme(page, route, "dark");
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth > document.documentElement.clientWidth
          )
        ).toBe(false);
      }

      await gotoWithTheme(page, "/memos", "dark");
      const metrics = await page.evaluate(() => {
        const root = document.documentElement;
        const header = document.querySelector<HTMLElement>(
          ".nature-site-header-frame > .nature-surface"
        );
        const card = document.querySelector<HTMLElement>(".nature-timeline-card");
        const typeIcon = document.querySelector<HTMLElement>('[data-testid="timeline-type-icon"]');
        const navLabels = Array.from(
          document.querySelectorAll<HTMLElement>(".nature-nav-link-label")
        );
        const navTargets = Array.from(
          document.querySelectorAll<HTMLElement>(".nature-nav-link")
        ).map((target) => target.getBoundingClientRect());
        const nav = document.querySelector<HTMLElement>(".nature-site-header-frame nav");
        const navBounds = nav?.getBoundingClientRect();
        const viewportWidth = root.clientWidth;
        const edgeSelectors = [
          ".nature-site-header-frame > .nature-surface",
          "main > .nature-container",
          "footer .nature-container > .nature-surface",
        ];
        const shellEdges = edgeSelectors.map((selector) => {
          const element = document.querySelector<HTMLElement>(selector);
          const bounds = element?.getBoundingClientRect();

          return bounds
            ? { left: bounds.left, right: viewportWidth - bounds.right }
            : { left: -1, right: -1 };
        });

        return {
          hasRequiredElements: Boolean(header && card && typeIcon),
          headerRadius: header ? Number.parseFloat(getComputedStyle(header).borderRadius) : 0,
          cardWidth: card?.getBoundingClientRect().width ?? 0,
          typeIconWidth: typeIcon?.getBoundingClientRect().width ?? 0,
          visibleNavLabels: navLabels.filter((label) => getComputedStyle(label).display !== "none")
            .length,
          shellEdges,
          navTargets: navTargets.map(({ width: targetWidth, height }) => ({
            width: targetWidth,
            height,
          })),
          navSpacing:
            navBounds && navTargets.length > 0
              ? {
                  left: navTargets[0].left - navBounds.left,
                  between: navTargets
                    .slice(1)
                    .map((target, index) => target.left - navTargets[index].right),
                  right: navBounds.right - navTargets[navTargets.length - 1].right,
                }
              : null,
          navListOverflow: nav
            ? (nav.querySelector("ul")?.scrollWidth ?? 0) -
              (nav.querySelector("ul")?.clientWidth ?? 0)
            : 0,
        };
      });

      expect(metrics.hasRequiredElements).toBe(true);
      expect(metrics.headerRadius).toBeLessThanOrEqual(16);
      for (const edges of metrics.shellEdges) {
        const expectedEdge = width <= 375 ? 8 : 12;
        expect(edges.left).toBeCloseTo(expectedEdge, 0);
        expect(edges.right).toBeCloseTo(expectedEdge, 0);
      }
      expect(metrics.navTargets).toHaveLength(5);
      for (const target of metrics.navTargets) {
        expect(target.width).toBeGreaterThanOrEqual(44);
        expect(target.height).toBeGreaterThanOrEqual(44);
      }

      expect(metrics.navSpacing).not.toBeNull();
      expect(metrics.navListOverflow).toBeLessThanOrEqual(1);
      const navSpacing = metrics.navSpacing;
      if (width >= 360) {
        expect(navSpacing?.left ?? 0).toBeCloseTo(16, 0);
        expect(navSpacing?.right ?? 0).toBeCloseTo(16, 0);
      } else {
        expect(navSpacing?.left ?? 0).toBeCloseTo(navSpacing?.right ?? 0, 0);
        expect(navSpacing?.left ?? 0).toBeGreaterThanOrEqual(12);
      }

      if (width < 360) {
        expect(metrics.visibleNavLabels).toBe(0);
        expect(metrics.typeIconWidth).toBeGreaterThanOrEqual(20);
        expect(metrics.cardWidth).toBeGreaterThanOrEqual(250);
        const spacing = navSpacing;
        const reference = spacing?.left ?? 0;
        expect(Math.abs((spacing?.right ?? reference) - reference)).toBeLessThanOrEqual(1);
        for (const gap of spacing?.between ?? []) {
          expect(Math.abs(gap - reference)).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  test("home and memos switch from desktop timelines to mobile content streams", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1200 });

    await gotoWithTheme(page, "/", "light");
    const homeTimeline = page.getByTestId("home-timeline");
    await expect(homeTimeline).toBeVisible();
    await expect(homeTimeline.getByTestId("timeline-item").first()).toBeVisible();
    await expect(homeTimeline.getByTestId("timeline-node").first()).toBeVisible();
    await expect(homeTimeline.getByTestId("timeline-connector").first()).toBeVisible();
    expect(await homeTimeline.getByTestId("timeline-item").count()).toBeGreaterThan(1);
    await expect(
      homeTimeline.getByTestId("timeline-type-label").filter({ hasText: "文章" }).first()
    ).toBeVisible();
    await expect(
      homeTimeline.getByTestId("timeline-type-label").filter({ hasText: "闪念" }).first()
    ).toBeVisible();
    const desktopHomeEntries = await readTimelineEntries(homeTimeline.getByTestId("timeline-item"));
    expect(desktopHomeEntries.every((entry) => entry.kind && entry.date && entry.href)).toBe(true);

    const desktopNodeMetrics = await homeTimeline
      .getByTestId("timeline-node")
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return {
            kind: node.getAttribute("data-timeline-kind"),
            width: rect.width,
            height: rect.height,
            border: style.border,
            borderRadius: style.borderRadius,
            backgroundColor: style.backgroundColor,
            backgroundImage: style.backgroundImage,
            boxShadow: style.boxShadow,
          };
        })
      );
    expect(desktopNodeMetrics.map((node) => node.kind)).toEqual(
      expect.arrayContaining(["post", "memo"])
    );
    const desktopReference = desktopNodeMetrics[0];
    expect(desktopReference).toBeTruthy();
    for (const node of desktopNodeMetrics) {
      expect(Math.abs(node.width - node.height)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(node.width - (desktopReference?.width ?? node.width))).toBeLessThanOrEqual(
        0.5
      );
      expect(node.border).not.toBe("none");
      expect(Number.parseFloat(node.borderRadius)).toBeGreaterThanOrEqual(node.width / 2);
      expect(node.backgroundColor !== "rgba(0, 0, 0, 0)" || node.backgroundImage !== "none").toBe(
        true
      );
      expect(node.boxShadow).not.toBe("none");
    }

    await gotoWithTheme(page, "/memos", "light");
    const memosTimeline = page.getByTestId("memos-timeline");
    await expect(memosTimeline).toBeVisible();
    await expect(memosTimeline.getByTestId("memo-card").first()).toBeVisible();
    await expect(memosTimeline.getByTestId("timeline-node").first()).toBeVisible();
    const desktopMemo = memosTimeline.getByTestId("memo-card").first();
    await expect(desktopMemo.getByTestId("timeline-date-icon")).toBeVisible();
    await expect(desktopMemo.getByTestId("timeline-type-icon")).toBeHidden();
    const memoCount = await memosTimeline.getByTestId("memo-card").count();
    expect(memoCount).toBeGreaterThan(0);
    const desktopMemoEntries = await readTimelineEntries(memosTimeline.getByTestId("memo-card"));
    expect(desktopMemoEntries.every((entry) => entry.kind && entry.date && entry.href)).toBe(true);
    if (memoCount > 1) {
      await expect(memosTimeline.getByTestId("timeline-connector").first()).toBeVisible();
    } else {
      await expect(memosTimeline.getByTestId("timeline-connector")).toHaveCount(0);
    }

    await page.setViewportSize({ width: 393, height: 852 });
    await gotoWithTheme(page, "/", "light");
    const mobileTimeline = page.getByTestId("home-timeline");
    const mobileNodes = mobileTimeline.getByTestId("timeline-node");
    await expect(mobileNodes.first()).toBeHidden();
    await expect(mobileTimeline.getByTestId("timeline-connector").first()).toBeHidden();
    await expect(mobileTimeline.getByTestId("timeline-type-icon").first()).toBeVisible();
    await expect(mobileTimeline.getByTestId("timeline-type-label").first()).toBeHidden();
    const mobileHomeEntries = await readTimelineEntries(
      mobileTimeline.getByTestId("timeline-item")
    );
    expect(mobileHomeEntries).toEqual(desktopHomeEntries);
    const firstMobileItem = mobileTimeline.getByTestId("timeline-item").first();
    const hiddenTypeLabel = await firstMobileItem.getByTestId("timeline-type-label").textContent();
    await expect(firstMobileItem.getByTestId("timeline-accessible-type")).toHaveText(
      hiddenTypeLabel?.trim() ?? ""
    );
    expect(await firstMobileItem.ariaSnapshot()).toContain(hiddenTypeLabel?.trim() ?? "");

    const mobileHomeTypeDateGaps = await readTypeDateGaps(
      mobileTimeline.getByTestId("timeline-item")
    );
    expect(mobileHomeTypeDateGaps.length).toBe(mobileHomeEntries.length);
    for (const gap of mobileHomeTypeDateGaps) {
      expect(gap).not.toBeNull();
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(9);
    }

    await gotoWithTheme(page, "/memos", "light");
    const mobileMemosTimeline = page.getByTestId("memos-timeline");
    const mobileMemoEntries = await readTimelineEntries(
      mobileMemosTimeline.getByTestId("memo-card")
    );
    expect(mobileMemoEntries).toEqual(desktopMemoEntries);
    const mobileMemoTypeDateGaps = await readTypeDateGaps(
      mobileMemosTimeline.getByTestId("memo-card")
    );
    expect(mobileMemoTypeDateGaps.length).toBe(mobileMemoEntries.length);
    for (const gap of mobileMemoTypeDateGaps) {
      expect(gap).not.toBeNull();
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(9);
    }
    await expect(mobileMemosTimeline.getByTestId("timeline-node").first()).toBeHidden();
    await expect(mobileMemosTimeline.getByTestId("timeline-connector").first()).toBeHidden();
    const mobileMemo = mobileMemosTimeline.getByTestId("memo-card").first();
    await expect(mobileMemo.getByTestId("timeline-type-icon")).toBeVisible();
    await expect(mobileMemo.getByTestId("timeline-date-icon")).toBeHidden();
    await expect(mobileMemo.getByTestId("timeline-accessible-type")).toHaveText("闪念");
    expect(await mobileMemo.ariaSnapshot()).toContain("闪念");
  });

  test.describe("system theme and reduced motion", () => {
    test("public shell resolves dark theme when motion is reduced", async ({ page }) => {
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await gotoWithTheme(page, "/", "system");

      await expect(page.locator("html")).toHaveAttribute("data-ui-preference", "system");
      await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "dark");

      const media = await page.evaluate(() => ({
        prefersDark: window.matchMedia("(prefers-color-scheme: dark)").matches,
        prefersReducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      }));

      expect(media.prefersDark).toBe(true);
      expect(media.prefersReducedMotion).toBe(true);
      await expect(page.getByRole("heading", { name: /Ivan's Blog/ })).toBeVisible();
      const panelTransitionDurationMs = await page
        .locator(".nature-panel")
        .first()
        .evaluate((panel) =>
          Math.max(
            ...getComputedStyle(panel)
              .transitionDuration.split(",")
              .map((duration) => {
                const value = duration.trim();
                const numericValue = Number.parseFloat(value);
                return value.endsWith("ms") ? numericValue : numericValue * 1000;
              })
          )
        );
      expect(panelTransitionDurationMs).toBeLessThanOrEqual(0.01);
    });
  });

  test("non-production tooling routes return 404 in production gateway", async ({ request }) => {
    for (const route of ["/theme-test", "/test-editor", "/demo-integration", "/demo-memo-card"]) {
      const response = await request.get(route);
      expect(response.status(), route).toBe(404);
    }
  });
});
