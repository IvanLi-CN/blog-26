import { describe, expect, it } from "bun:test";
import { matchPublicRoute, shouldHandlePublicLink } from "../../site/lib/public-route";
import { isAsyncPublicRouteKind } from "../../site/lib/public-route-skeleton";
import { trimRouteEdition, trimRouteSnapshot } from "../../site/lib/route-data-utils";
import { SITE } from "../../src/config/site";
import { getClippingWebDemoMemo } from "../../src/lib/clipping-web-demo";
import type { PublicSnapshot } from "../../src/public-site/snapshot";
import { makePublicBundle } from "./playbook-fixture";

describe("public client routes", () => {
  it("keeps verified raw bundle bytes out of every Playbook page payload", () => {
    const { edition } = makePublicBundle();
    const rawFiles = { catalog: "catalog-proof".repeat(1000), search: "search-proof".repeat(1000) };
    for (const field of ["rawFiles", "legacyRawFiles"] as const) {
      const source = { ...edition, [field]: rawFiles };
      for (const path of ["", "topics/delivery", "projects/blog-26", "policies/safe-release"]) {
        const payload = trimRouteEdition(source, path);
        expect(payload).not.toHaveProperty(field);
        expect(JSON.stringify(payload)).not.toContain("catalog-proof");
        expect(payload?.edition).toEqual(source.edition);
        expect(source[field]).toBe(rawFiles);
      }
    }
  });
  it("keeps Playbook search bodies in the edition-bound search source, not page payloads", () => {
    const { edition } = makePublicBundle();
    expect(edition.search.documents.length).toBeGreaterThan(0);
    for (const path of ["", "topics/delivery", "policies/safe-release", "projects/blog-26"]) {
      const payload = trimRouteEdition(edition, path);
      expect(payload?.search.documents).toEqual([]);
      expect(payload?.edition).toEqual(edition.edition);
    }
    expect(edition.search.documents.length).toBeGreaterThan(0);
  });
  it("does not preload unvisited clipping bodies into another route's bootstrap", () => {
    const memo = getClippingWebDemoMemo();
    if (!memo.clipping) throw new Error("Clipping fixture must include its reading projection");
    const snapshot: PublicSnapshot = {
      generatedAt: "2026-10-08T00:00:00Z",
      site: SITE,
      stats: { totalPosts: 0, categories: [] },
      posts: [],
      memos: [memo],
      relatedPosts: {},
      clippingArticles: {
        [memo.slug]: {
          reading: memo.clipping,
          source: "Unvisited source",
          translation: "Unvisited translation",
        },
      },
      tags: {
        summaries: [],
        groups: [],
        categoryIcons: {},
        tagIconMap: {},
        tagIconSvgMap: {},
        timelines: {},
      },
    };
    for (const kind of ["home", "posts", "memos", "memo", "tag"])
      expect(JSON.stringify(trimRouteSnapshot(snapshot, kind, "/posts/"))).not.toContain(
        "Unvisited"
      );
    expect(snapshot.clippingArticles?.[memo.slug]?.source).toBe("Unvisited source");
  });
  it("matches all shipped public route families without consuming service or asset URLs", () => {
    const routes = {
      "/": "home",
      "/posts/": "posts",
      "/posts/code-block-fixture/": "post",
      "/projects/": "projects",
      "/projects/xp/": "project",
      "/tags/": "tags",
      "/tags/Hardware%2FMemos/": "tag",
      "/tags/HTTP%2F1.1/": "tag",
      "/posts/release-1.0/": "post",
      "/memos/": "memos",
      "/memos/local-memo/": "memo",
      "/search/": "search",
      "/playbook/": "playbook",
      "/playbook/policies/safe-release/": "playbookDetail",
      "/playbook/editions/v3.0.0/100/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/policies/safe-release/":
        "playbookDetail",
      "/about/": "about",
      "/missing/": "notFound",
    } as const;
    for (const [path, kind] of Object.entries(routes))
      expect(matchPublicRoute(path)?.kind).toBe(kind);
    expect(
      matchPublicRoute(
        "/playbook/editions/v3.0.0/100/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/policies/safe-release/"
      )?.params
    ).toMatchObject({
      path: "policies/safe-release",
      editionTag: "v3.0.0",
      editionReleaseId: "100",
      editionDigest: "a".repeat(64),
    });
    for (const path of [
      "/api/public/page",
      "/admin/posts",
      "/mcp",
      "/_astro/client.js",
      "/_content/routes/posts.json",
      "/feed.xml",
      "/tags/code/feed.xml",
    ])
      expect(matchPublicRoute(path)).toBeNull();
    expect(matchPublicRoute("/posts/bad%zz")?.kind).toBe("notFound");
  });
  it("matches base-path static routes and root-relative Console routes", () => {
    const previousBasePath = process.env.PUBLIC_SITE_BASE_PATH;
    const previousSiteUrl = process.env.PUBLIC_SITE_URL;
    try {
      delete process.env.PUBLIC_SITE_URL;
      process.env.PUBLIC_SITE_BASE_PATH = "/blog";
      expect(matchPublicRoute("/blog/")?.kind).toBe("home");
      expect(matchPublicRoute("/blog/posts/new-slug")?.kind).toBe("post");
      expect(matchPublicRoute("/posts/new-slug")).toBeNull();

      delete process.env.PUBLIC_SITE_BASE_PATH;
      expect(matchPublicRoute("/")?.kind).toBe("home");
      expect(matchPublicRoute("/posts/new-slug")?.kind).toBe("post");
    } finally {
      if (previousBasePath === undefined) delete process.env.PUBLIC_SITE_BASE_PATH;
      else process.env.PUBLIC_SITE_BASE_PATH = previousBasePath;
      if (previousSiteUrl === undefined) delete process.env.PUBLIC_SITE_URL;
      else process.env.PUBLIC_SITE_URL = previousSiteUrl;
    }
  });
  it("maps only data-backed public routes to page-level navigation skeletons", () => {
    for (const kind of [
      "home",
      "posts",
      "post",
      "projects",
      "project",
      "tags",
      "tag",
      "memos",
      "memo",
      "playbook",
      "playbookDetail",
      "search",
    ] as const)
      expect(isAsyncPublicRouteKind(kind)).toBe(true);
    expect(isAsyncPublicRouteKind("about")).toBe(false);
    expect(isAsyncPublicRouteKind("notFound")).toBe(false);
    expect(isAsyncPublicRouteKind(null)).toBe(false);
  });
  it("preserves native external, download, modifier and same-document fragment behavior", () => {
    const current = new URL("https://example.com/posts/one/");
    const event = {
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
    };
    const link = (href: string, attributes: string[] = [], target = "") =>
      ({
        href: new URL(href, current).href,
        target,
        hasAttribute: (key: string) => attributes.includes(key),
      }) as HTMLAnchorElement;
    expect(shouldHandlePublicLink(event, link("/posts/two/"), current)).toBe(true);
    for (const anchor of [
      link("https://elsewhere.com/posts/two/"),
      link("#body"),
      link("/api/file"),
      link("/posts/two/", ["download"]),
      link("/posts/two/", [], "_blank"),
      link("/posts/two/", ["data-astro-reload"]),
    ])
      expect(shouldHandlePublicLink(event, anchor, current)).toBe(false);
    for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey", "defaultPrevented"])
      expect(shouldHandlePublicLink({ ...event, [key]: true }, link("/posts/two/"), current)).toBe(
        false
      );
    expect(shouldHandlePublicLink({ ...event, button: 1 }, link("/posts/two/"), current)).toBe(
      false
    );
  });
});
