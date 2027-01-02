import { afterEach, describe, expect, test } from "bun:test";
import { createProxyHandler } from "../../edge-functions/_lib/proxy.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function context(
  request: Request,
  backendOrigin = "https://backend.example.test",
  extraEnv: Record<string, string> = {}
) {
  return {
    request,
    env: {
      BLOG_BACKEND_ORIGIN: backendOrigin,
      EDGEONE_PUBLIC_FALLBACK_SECRET: "edge-secret",
      ...extraEnv,
    },
  };
}

describe("EdgeOne Makers API proxy", () => {
  test("forwards public requests without browser identity headers", async () => {
    let upstreamRequest: Request | undefined;
    globalThis.fetch = (async (input) => {
      upstreamRequest = input instanceof Request ? input : new Request(input);
      return new Response("ok", {
        status: 201,
        headers: { "set-cookie": "session=updated; Path=/; HttpOnly" },
      });
    }) as typeof fetch;

    const response = await createProxyHandler()(
      context(
        new Request("https://ivanli.cc/api/public/comments?slug=hello", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer leaked-token",
            cookie: "session=existing",
            "remote-email": "admin@example.com",
          },
          body: '{"body":"hello"}',
        })
      )
    );

    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(upstreamRequest?.url).toBe(
      "https://backend.example.test/api/public/comments?slug=hello"
    );
    expect(upstreamRequest?.method).toBe("POST");
    expect(upstreamRequest?.headers.get("cookie")).toBeNull();
    expect(upstreamRequest?.headers.get("authorization")).toBeNull();
    expect(upstreamRequest?.headers.get("remote-email")).toBeNull();
    expect(upstreamRequest?.headers.get("x-edgeone-public-fallback")).toBe("edge-secret");
    expect(upstreamRequest?.headers.get("x-forwarded-host")).toBe("ivanli.cc");
    expect(upstreamRequest?.headers.get("x-forwarded-proto")).toBe("https");
    expect(await upstreamRequest?.text()).toBe('{"body":"hello"}');
  });

  test("forwards client cancellation to the backend", async () => {
    let upstreamSignal: AbortSignal | undefined;
    globalThis.fetch = (async (input) => {
      upstreamSignal = input instanceof Request ? input.signal : undefined;
      return new Response("ok");
    }) as typeof fetch;
    const controller = new AbortController();
    const request = new Request("https://ivanli.cc/api/health", { signal: controller.signal });
    controller.abort();

    await createProxyHandler()(context(request));

    expect(upstreamSignal?.aborted).toBe(true);
  });

  test("strips a configured SSO identity header on public fallback requests", async () => {
    let upstreamRequest: Request | undefined;
    globalThis.fetch = (async (input) => {
      upstreamRequest = input instanceof Request ? input : new Request(input);
      return new Response("ok");
    }) as typeof fetch;

    await createProxyHandler()(
      context(
        new Request("https://ivanli.cc/api/health", {
          headers: { "x-sso-email": "admin@example.com" },
        }),
        "https://backend.example.test",
        { SSO_EMAIL_HEADER_NAME: "X-SSO-Email" }
      )
    );

    expect(upstreamRequest?.headers.get("x-sso-email")).toBeNull();
  });

  const hostCases: Array<{
    name: string;
    requestHost: string;
    env: Record<string, string>;
    isPublic: boolean;
  }> = [
    {
      name: "strips identity for the default public host",
      requestHost: "ivanli.cc",
      env: {},
      isPublic: true,
    },
    {
      name: "preserves identity for a non-public host",
      requestHost: "backend.example.test",
      env: {},
      isPublic: false,
    },
    {
      name: "honors a configured PUBLIC_HOST override",
      requestHost: "preview.example.test",
      env: { PUBLIC_HOST: "preview.example.test" },
      isPublic: true,
    },
    {
      name: "leaves the default host non-public when PUBLIC_HOST is overridden",
      requestHost: "ivanli.cc",
      env: { PUBLIC_HOST: "preview.example.test" },
      isPublic: false,
    },
  ];

  for (const { name, requestHost, env, isPublic } of hostCases) {
    test(name, async () => {
      let upstreamRequest: Request | undefined;
      globalThis.fetch = (async (input) => {
        upstreamRequest = input instanceof Request ? input : new Request(input);
        return new Response("ok", {
          headers: { "set-cookie": "session=test; Path=/" },
        });
      }) as typeof fetch;

      const response = await createProxyHandler()(
        context(
          new Request(`https://${requestHost}/api/health`, {
            headers: {
              authorization: "Bearer token",
              cookie: "session=existing",
              "remote-email": "admin@example.com",
            },
          }),
          "https://backend.example.test",
          env
        )
      );

      expect(response.headers.get("set-cookie")).toBe(isPublic ? null : "session=test; Path=/");
      expect(upstreamRequest?.headers.get("cookie")).toBe(isPublic ? null : "session=existing");
      expect(upstreamRequest?.headers.get("authorization")).toBe(isPublic ? null : "Bearer token");
      expect(upstreamRequest?.headers.get("remote-email")).toBe(
        isPublic ? null : "admin@example.com"
      );
      expect(upstreamRequest?.headers.get("x-edgeone-public-fallback")).toBe(
        isPublic ? "edge-secret" : null
      );
      expect(upstreamRequest?.headers.get("x-forwarded-host")).toBe(requestHost);
    });
  }

  test("returns a generic gateway failure when the upstream configuration is invalid", async () => {
    const response = await createProxyHandler()(
      context(new Request("https://ivanli.cc/api/health"), "http://internal.example.test")
    );

    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("Bad Gateway");
  });

  test("does not expose upstream failures", async () => {
    globalThis.fetch = (async () => {
      throw new Error("private upstream address");
    }) as typeof fetch;

    const response = await createProxyHandler()(context(new Request("https://ivanli.cc/mcp")));

    expect(response.status).toBe(502);
    expect(await response.text()).toBe("Bad Gateway");
  });
});
