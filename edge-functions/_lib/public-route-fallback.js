import {
  buildUpstreamRequest,
  isPublicHost,
  resolveUpstreamOrigin,
  stripPublicResponseIdentity,
  unavailableResponse,
} from "./proxy.js";

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 15000;
const MIN_TIMEOUT_MS = 50;
const ROUTE_PREFIX = "/_content/routes/";
const STATIC_ROUTE_SEGMENTS = new Set([
  "about",
  "posts",
  "memos",
  "tags",
  "projects",
  "playbook",
  "search",
  "404",
]);

function normalizeBasePath(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || raw === "/") return "";
  const withLeadingSlash = raw.startsWith("/") ? raw : `/${raw}`;
  const normalized = withLeadingSlash.replace(/\/+$/u, "");
  return normalized === "/" ? "" : normalized;
}

function validEncodedSegment(segment) {
  if (!segment) return false;
  let decoded;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return false;
  }
  return Boolean(
    decoded &&
      decoded !== "." &&
      decoded !== ".." &&
      !decoded.includes("/") &&
      !decoded.includes("\\") &&
      !hasControlCharacter(decoded)
  );
}

function hasControlCharacter(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function resolvePublicRoutePath(request, env) {
  const pathname = new URL(request.url).pathname;
  const basePath = normalizeBasePath(env?.PUBLIC_SITE_BASE_PATH);
  const prefix = `${basePath}${ROUTE_PREFIX}`;
  if (!pathname.startsWith(prefix) || !pathname.endsWith(".json")) return null;

  const raw = pathname.slice(prefix.length, -".json".length);
  if (!raw || raw.startsWith("/") || raw.endsWith("/")) return null;
  if (raw === "index") return "/";

  const segments = raw.split("/");
  if (!segments.every(validEncodedSegment)) return null;

  const [first] = segments;
  if (segments.length === 1) {
    if (!STATIC_ROUTE_SEGMENTS.has(first)) return null;
  } else if (first === "posts" || first === "memos" || first === "projects") {
    if (segments.length !== 2) return null;
  } else if (first !== "tags" && first !== "playbook") {
    return null;
  }

  return `/${raw}`;
}

function resolveTimeoutMs(env) {
  const raw = Number(env?.EDGEONE_PUBLIC_FALLBACK_TIMEOUT_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, raw));
}

function notFoundResponse() {
  return new Response("Not Found", {
    status: 404,
    headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
  });
}

function methodNotAllowedResponse() {
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { allow: "GET, HEAD", "cache-control": "no-store" },
  });
}

async function discardBody(response) {
  if (!response.body) return;
  try {
    await response.body.cancel();
  } catch {
    /* The response is already being discarded. */
  }
}

function sanitizeSuccessResponse(response, isHead) {
  const stripped = stripPublicResponseIdentity(response);
  const headers = new Headers(stripped.headers);
  headers.set("cache-control", "no-store");
  if (isHead) {
    void discardBody(stripped);
    return new Response(null, { status: 200, headers });
  }
  return new Response(stripped.body, { status: 200, headers });
}

export function createPublicRouteFallback(envKey = "BLOG_BACKEND_ORIGIN") {
  return async function handlePublicRouteFallback(context) {
    const { request, env = {} } = context;
    if (!isPublicHost(request, env)) return notFoundResponse();

    const publicPath = resolvePublicRoutePath(request, env);
    if (!publicPath) return notFoundResponse();
    if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowedResponse();

    const upstream = resolveUpstreamOrigin(env?.[envKey]);
    if (!upstream) return unavailableResponse();

    const incoming = new URL(request.url);
    const targetUrl = new URL("/api/public/page", incoming);
    targetUrl.searchParams.set("path", publicPath);

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (request.signal?.aborted) controller.abort();
    else request.signal?.addEventListener?.("abort", onAbort, { once: true });

    const timeoutMs = resolveTimeoutMs(env);
    const timer =
      typeof setTimeout === "function" ? setTimeout(() => controller.abort(), timeoutMs) : null;

    try {
      const rewritten = new Request(targetUrl, {
        method: "GET",
        headers: request.headers,
        signal: controller.signal,
      });
      const upstreamRequest = buildUpstreamRequest(rewritten, upstream, env);
      const response = await fetch(upstreamRequest);
      if (response.status !== 200) {
        await discardBody(response);
        return unavailableResponse();
      }
      return sanitizeSuccessResponse(response, request.method === "HEAD");
    } catch {
      return unavailableResponse();
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener?.("abort", onAbort);
    }
  };
}
