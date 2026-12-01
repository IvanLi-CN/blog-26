import type { MiddlewareHandler } from "astro";
import { hasTrustedPublicOrigin } from "@/lib/public-cors";

const IMMUTABLE_ASSET_PATH = /\.(?:avif|css|gif|ico|jpeg|jpg|js|map|png|svg|webp|woff2?)$/i;

export const onRequest: MiddlewareHandler = async ({ request, url }, next) => {
  const isApiMutation =
    process.env.BLOG_BUILD_TARGET === "console" &&
    url.pathname.startsWith("/api/") &&
    !["GET", "HEAD", "OPTIONS"].includes(request?.method ?? "GET");
  if (isApiMutation && !hasTrustedPublicOrigin(request)) {
    return new Response(JSON.stringify({ error: "请求来源不受信任" }), {
      status: 403,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  const response = await next();
  if (process.env.BLOG_BUILD_TARGET !== "console") return response;

  const headers = new Headers(response.headers);
  const pathname = url.pathname;
  const isPrivateAssetPath =
    (pathname.startsWith("/api/") && !pathname.startsWith("/api/public/assets/")) ||
    pathname.startsWith("/_internal/");
  if (
    response.status < 400 &&
    !isPrivateAssetPath &&
    (pathname.startsWith("/_astro/") || IMMUTABLE_ASSET_PATH.test(pathname))
  ) {
    headers.set("cache-control", "public, max-age=31536000, immutable");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  // Handlers own an explicit cache policy (cacheable runtime config, SSE streams with
  // no-transform). The middleware only supplies the private-by-default header and adds
  // `private` to an explicit no-store response, which keeps identity-bearing payloads
  // non-shared without overriding cacheability the handler chose.
  const explicitCacheControl = response.headers.get("cache-control");
  const directives = new Set(
    (explicitCacheControl ?? "").split(",").map((directive) => directive.trim().toLowerCase())
  );
  if (!explicitCacheControl) headers.set("cache-control", "private, no-store");
  else if (directives.has("no-store") && !directives.has("private"))
    headers.set("cache-control", `${explicitCacheControl}, private`);
  if (!headers.has("x-robots-tag")) headers.set("x-robots-tag", "noindex, nofollow");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};
