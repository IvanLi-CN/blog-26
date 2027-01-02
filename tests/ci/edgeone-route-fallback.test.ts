import { afterEach, describe, expect, test } from "bun:test";
import { onRequest as routeFallbackOnRequest } from "../../edge-functions/_content/routes/[[default]].js";
import { createPublicRouteFallback } from "../../edge-functions/_lib/public-route-fallback.js";

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
});

function stubTimeoutTimer() {
  let callback: (() => void) | undefined;
  let delay: number | undefined;
  let cleared = false;
  globalThis.setTimeout = ((fn: () => void, timeout?: number) => {
    callback = fn;
    delay = timeout;
    return 1;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = (() => {
    cleared = true;
    callback = undefined;
  }) as unknown as typeof clearTimeout;
  return {
    fire: () => callback?.(),
    delay: () => delay,
    wasCleared: () => cleared,
  };
}

function context(request: Request, extraEnv: Record<string, string> = {}) {
  return {
    request,
    env: {
      BLOG_BACKEND_ORIGIN: "https://backend.example.test",
      EDGEONE_PUBLIC_FALLBACK_SECRET: "edge-secret",
      ...extraEnv,
    },
  };
}

describe("EdgeOne public route fallback", () => {
  test("maps a missing post route JSON to the live public route endpoint", async () => {
    let upstreamRequest: Request | undefined;
    globalThis.fetch = (async (input) => {
      upstreamRequest = input instanceof Request ? input : new Request(input);
      return new Response(JSON.stringify({ kind: "post", data: {} }), {
        status: 200,
        headers: {
          "cache-control": "public, max-age=3600",
          "content-type": "application/json; charset=utf-8",
          "set-cookie": "session=leaked; Path=/",
        },
      });
    }) as typeof fetch;

    const response = await routeFallbackOnRequest(
      context(
        new Request("https://ivanli.cc/_content/routes/posts/new-slug.json", {
          headers: {
            accept: "application/json",
            authorization: "Bearer leaked-token",
            cookie: "session=existing",
            "remote-email": "admin@example.com",
            "x-edgeone-public-fallback": "spoofed",
          },
        })
      )
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.json()).toEqual({ kind: "post", data: {} });
    expect(upstreamRequest?.url).toBe(
      "https://backend.example.test/api/public/page?path=%2Fposts%2Fnew-slug"
    );
    expect(upstreamRequest?.method).toBe("GET");
    expect(upstreamRequest?.headers.get("cookie")).toBeNull();
    expect(upstreamRequest?.headers.get("authorization")).toBeNull();
    expect(upstreamRequest?.headers.get("remote-email")).toBeNull();
    expect(upstreamRequest?.headers.get("x-edgeone-public-fallback")).toBe("edge-secret");
    expect(upstreamRequest?.headers.get("x-forwarded-host")).toBe("ivanli.cc");
    expect(upstreamRequest?.headers.get("x-forwarded-proto")).toBe("https");
  });

  test("preserves upstream UTF-8 body bytes", async () => {
    const payload = JSON.stringify({ kind: "post", data: { title: "中文 + 空格" } });
    globalThis.fetch = (async () =>
      new Response(payload, {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      })) as typeof fetch;

    const response = await routeFallbackOnRequest(
      context(new Request("https://ivanli.cc/_content/routes/posts/utf8.json"))
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe(payload);
  });

  test("maps index and encoded tag paths without losing path semantics", async () => {
    const upstreamPaths: string[] = [];
    globalThis.fetch = (async (input) => {
      const request = input instanceof Request ? input : new Request(input);
      upstreamPaths.push(new URL(request.url).searchParams.get("path") ?? "");
      return Response.json({ kind: "notFound", data: {} });
    }) as typeof fetch;

    const handler = createPublicRouteFallback();
    await handler(context(new Request("https://ivanli.cc/_content/routes/index.json")));
    await handler(
      context(new Request("https://ivanli.cc/_content/routes/tags/USB-C%20PD%20+%20PPS.json"))
    );
    await handler(
      context(new Request("https://ivanli.cc/_content/routes/tags/USB-C%2520PD%2520+%2520PPS.json"))
    );
    await handler(
      context(
        new Request("https://ivanli.cc/_content/routes/tags/USB-C%2520PD%2520%252B%2520PPS.json")
      )
    );
    await handler(
      context(new Request("https://ivanli.cc/_content/routes/tags/Literal%2520%25252B.json"))
    );
    await handler(
      context(new Request("https://ivanli.cc/_content/routes/tags/%25e4%25b8%25ad.json"))
    );
    await handler(
      context(
        new Request("https://ivanli.cc/_content/routes/tags/USB-C%2520PD%2520%252b%2520PPS.json")
      )
    );
    await handler(
      context(
        new Request(
          "https://ivanli.cc/_content/routes/tags/Hardware/Component/OperationalAmplifier.json"
        )
      )
    );

    expect(upstreamPaths).toEqual([
      "/",
      "/tags/USB-C%20PD%20+%20PPS",
      "/tags/USB-C%20PD%20+%20PPS",
      "/tags/USB-C%20PD%20%2B%20PPS",
      "/tags/Literal%20%252B",
      "/tags/%e4%b8%ad",
      "/tags/USB-C%20PD%20%2b%20PPS",
      "/tags/Hardware/Component/OperationalAmplifier",
    ]);
  });

  test("supports a configured public base path", async () => {
    const upstreamPaths: string[] = [];
    globalThis.fetch = (async (input) => {
      const request = input instanceof Request ? input : new Request(input);
      upstreamPaths.push(new URL(request.url).searchParams.get("path") ?? "");
      return Response.json({ kind: "post", data: {} });
    }) as typeof fetch;

    const handler = createPublicRouteFallback();
    const response = await handler(
      context(new Request("https://ivanli.cc/blog/_content/routes/posts/new-slug.json"), {
        PUBLIC_SITE_BASE_PATH: "/blog/",
      })
    );
    const homeResponse = await handler(
      context(new Request("https://ivanli.cc/blog/_content/routes/index.json"), {
        PUBLIC_SITE_BASE_PATH: "/blog/",
      })
    );

    expect(response.status).toBe(200);
    expect(homeResponse.status).toBe(200);
    expect(upstreamPaths).toEqual(["/posts/new-slug", "/"]);
  });

  test("rejects invalid routes, non-public hosts, and non-GET methods without touching upstream", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return Response.json({ kind: "notFound", data: {} });
    }) as typeof fetch;

    const handler = createPublicRouteFallback();
    const invalidRequests = [
      new Request("https://ivanli.cc/_content/routes/api/foo.json"),
      new Request("https://ivanli.cc/_content/routes/posts/..%2Fadmin.json"),
      new Request("https://ivanli.cc/_content/routes/posts/foo/bar.json"),
      new Request("https://ivanli.cc/_content/routes/posts/foo.txt"),
      new Request("https://preview.example.test/_content/routes/posts/foo.json"),
    ];
    for (const request of invalidRequests) {
      const response = await handler(context(request));
      expect(response.status).toBe(404);
    }

    const postResponse = await handler(
      context(new Request("https://ivanli.cc/_content/routes/posts/foo.json", { method: "POST" }))
    );
    expect(postResponse.status).toBe(405);
    expect(postResponse.headers.get("allow")).toBe("GET, HEAD");
    expect(fetchCalls).toBe(0);
  });

  test("maps upstream 404 and 5xx responses to 502 instead of leaking not-found", async () => {
    for (const status of [404, 500, 503]) {
      globalThis.fetch = (async () => new Response("upstream error", { status })) as typeof fetch;
      const response = await createPublicRouteFallback()(
        context(new Request("https://ivanli.cc/_content/routes/posts/missing.json"))
      );
      expect(response.status).toBe(502);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe("Bad Gateway");
    }
  });

  test("maps network errors and timeouts to 502", async () => {
    globalThis.fetch = (async () => {
      throw new Error("upstream unavailable");
    }) as typeof fetch;
    const networkResponse = await createPublicRouteFallback()(
      context(new Request("https://ivanli.cc/_content/routes/posts/offline.json"))
    );
    expect(networkResponse.status).toBe(502);

    let abortObserved = false;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const request = input instanceof Request ? input : new Request(input);
      const { promise, reject } = Promise.withResolvers<Response>();
      request.signal.addEventListener("abort", () => {
        abortObserved = true;
        reject(new DOMException("Aborted", "AbortError"));
      });
      return promise;
    }) as typeof fetch;
    const timer = stubTimeoutTimer();
    const pending = createPublicRouteFallback()(
      context(new Request("https://ivanli.cc/_content/routes/posts/slow.json"), {
        EDGEONE_PUBLIC_FALLBACK_TIMEOUT_MS: "50",
      })
    );
    expect(timer.delay()).toBe(50);
    expect(abortObserved).toBe(false);
    timer.fire();
    const timeoutResponse = await pending;
    expect(timeoutResponse.status).toBe(502);
    expect(abortObserved).toBe(true);
    expect(timer.wasCleared()).toBe(true);
  });

  test("keeps the timeout active while reading the upstream body", async () => {
    globalThis.fetch = (async () => {
      const body = new ReadableStream({
        pull() {
          // Leave the stream pending to model headers arriving before a stalled body.
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const timer = stubTimeoutTimer();
    let settled = false;
    const pending = createPublicRouteFallback()(
      context(new Request("https://ivanli.cc/_content/routes/posts/stalled-body.json"), {
        EDGEONE_PUBLIC_FALLBACK_TIMEOUT_MS: "50",
      })
    ).then((response) => {
      settled = true;
      return response;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(timer.delay()).toBe(50);
    expect(settled).toBe(false);
    expect(timer.wasCleared()).toBe(false);
    timer.fire();
    const response = await pending;
    expect(response.status).toBe(502);
    expect(timer.wasCleared()).toBe(true);
  });

  test("honors a configured PUBLIC_HOST override", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return Response.json({ kind: "post", data: {} });
    }) as typeof fetch;

    const handler = createPublicRouteFallback();
    const allowed = await handler(
      context(new Request("https://preview.example.test/_content/routes/posts/foo.json"), {
        PUBLIC_HOST: "preview.example.test",
      })
    );
    expect(allowed.status).toBe(200);
    expect(fetchCalls).toBe(1);

    const rejected = await handler(
      context(new Request("https://ivanli.cc/_content/routes/posts/foo.json"), {
        PUBLIC_HOST: "preview.example.test",
      })
    );
    expect(rejected.status).toBe(404);
    expect(fetchCalls).toBe(1);
  });

  test("strips a client-supplied fallback header when no shared secret is configured", async () => {
    let upstreamRequest: Request | undefined;
    globalThis.fetch = (async (input) => {
      upstreamRequest = input instanceof Request ? input : new Request(input);
      return Response.json({ kind: "post", data: {} });
    }) as typeof fetch;

    const response = await createPublicRouteFallback()(
      context(
        new Request("https://ivanli.cc/_content/routes/posts/new-slug.json", {
          headers: { "x-edgeone-public-fallback": "spoofed" },
        }),
        { EDGEONE_PUBLIC_FALLBACK_SECRET: "   " }
      )
    );

    expect(response.status).toBe(200);
    expect(upstreamRequest?.headers.get("x-edgeone-public-fallback")).toBeNull();
  });

  test("supports HEAD without returning the upstream body", async () => {
    let upstreamMethod: string | undefined;
    globalThis.fetch = (async (input) => {
      const request = input instanceof Request ? input : new Request(input);
      upstreamMethod = request.method;
      return Response.json({ kind: "post", data: {} });
    }) as typeof fetch;

    const response = await createPublicRouteFallback()(
      context(
        new Request("https://ivanli.cc/_content/routes/posts/new-slug.json", { method: "HEAD" })
      )
    );

    expect(response.status).toBe(200);
    expect(upstreamMethod).toBe("GET");
    expect(await response.text()).toBe("");
  });
});
