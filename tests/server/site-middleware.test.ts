import { afterEach, describe, expect, test } from "bun:test";
import { onRequest } from "../../site/middleware";

function applyMiddleware(url: string, next: () => Promise<Response>) {
  return onRequest({ url: new URL(url) } as Parameters<typeof onRequest>[0], next);
}

afterEach(() => {
  delete process.env.BLOG_BUILD_TARGET;
});

describe("console response cache policy", () => {
  test("keeps admin preview assets private", async () => {
    process.env.BLOG_BUILD_TARGET = "console";
    const response = await applyMiddleware(
      "https://console.example.test/api/admin/preview/assets/post/draft/abc123/cover.webp",
      async () => new Response("private asset")
    );

    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  test("keeps public media assets cacheable", async () => {
    process.env.BLOG_BUILD_TARGET = "console";
    const response = await applyMiddleware(
      "https://console.example.test/api/public/assets/post/public/abc123/cover.webp",
      async () => new Response("public asset")
    );

    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  test("keeps file API assets private", async () => {
    process.env.BLOG_BUILD_TARGET = "console";
    const response = await applyMiddleware(
      "https://console.example.test/api/files/local/drafts/private.webp",
      async () => new Response("private file")
    );

    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  test("keeps an explicit non-immutable cache policy", async () => {
    process.env.BLOG_BUILD_TARGET = "console";
    const response = await applyMiddleware(
      "https://console.example.test/feed.xml",
      async () => new Response("<rss />", { headers: { "cache-control": "public, max-age=3600" } })
    );

    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  test("adds private to an identity-bearing no-store response", async () => {
    process.env.BLOG_BUILD_TARGET = "console";
    const response = await applyMiddleware(
      "https://console.example.test/api/public/page",
      async () => new Response("[]", { headers: { "cache-control": "no-store" } })
    );

    expect(response.headers.get("cache-control")).toBe("no-store, private");
  });

  test("preserves no-transform from streamed API responses", async () => {
    process.env.BLOG_BUILD_TARGET = "console";
    const response = await applyMiddleware(
      "https://console.example.test/api/admin/playbook/objects",
      async () =>
        new Response("event: progress\n\n", {
          headers: {
            "cache-control": "no-store, no-transform",
            "content-type": "text/event-stream; charset=utf-8",
            "x-accel-buffering": "no",
          },
        })
    );

    expect(response.headers.get("cache-control")).toBe("no-store, no-transform, private");
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
});
