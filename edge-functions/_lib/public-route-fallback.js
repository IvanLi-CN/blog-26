import {
  buildUpstreamRequest,
  isPublicHost,
  resolveUpstreamOrigin,
  stripPublicResponseHeaders,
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

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function encodeRouteSegment(value) {
  try {
    return encodeURIComponent(value).replaceAll("%2B", "+");
  } catch {
    return null;
  }
}

function normalizeRouteSegment(segment) {
  if (!segment) return null;
  const decoded = decodeSegment(segment);
  if (decoded === null) return null;
  const decodedAgain = decodeSegment(decoded);
  // The static client calls encodeURI(route.path), so route paths with percent-
  // encoded characters arrive double-encoded. Undo one layer only when the
  // once-decoded value is itself a canonical route segment. Static filenames
  // keep `+` literal while URL encoding uses `%2B`; both are canonical here.
  const canonicalDecoded = decodedAgain === null ? null : encodeRouteSegment(decodedAgain);
  const canonical =
    canonicalDecoded !== null &&
    canonicalDecoded.toLowerCase() === decoded.toLowerCase().replaceAll("%2b", "+")
      ? decoded
      : segment;
  const actual = decodeSegment(canonical);
  if (
    actual === null ||
    !actual ||
    actual === "." ||
    actual === ".." ||
    actual.includes("/") ||
    actual.includes("\\") ||
    hasControlCharacter(actual)
  ) {
    return null;
  }
  return canonical;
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

  const normalizedSegments = [];
  for (const segment of raw.split("/")) {
    const normalized = normalizeRouteSegment(segment);
    if (!normalized) return null;
    normalizedSegments.push(normalized);
  }

  const [first] = normalizedSegments;
  if (normalizedSegments.length === 1) {
    if (!STATIC_ROUTE_SEGMENTS.has(first)) return null;
  } else if (first === "posts" || first === "memos" || first === "projects") {
    if (normalizedSegments.length !== 2) return null;
  } else if (first !== "tags" && first !== "playbook") {
    return null;
  }

  // Console is built with an empty public base path, so forward the root-relative
  // route path even when the static site is deployed under a base path.
  return `/${normalizedSegments.join("/")}`;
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

function readResponseBody(response, signal) {
  if (!response.body) return Promise.resolve(new Uint8Array());
  const reader = response.body.getReader();
  let onAbort;
  const abortPromise = new Promise((_, reject) => {
    onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });

  return (async () => {
    try {
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await Promise.race([reader.read(), abortPromise]);
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      const body = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return body;
    } catch (error) {
      try {
        await reader.cancel();
      } catch {
        /* The response is already being discarded. */
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  })();
}

function sanitizeSuccessResponse(response, body) {
  const headers = stripPublicResponseHeaders(new Headers(response.headers));
  headers.set("cache-control", "no-store");
  // EdgeOne's Response constructor accepts ArrayBuffer, not Uint8Array; pass the exact byte slice.
  const payload =
    body instanceof Uint8Array
      ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)
      : body;
  return new Response(payload, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function createPublicRouteFallback() {
  return async function handlePublicRouteFallback(context) {
    const { request, env = {} } = context;
    if (!isPublicHost(request, env)) return notFoundResponse();

    const publicPath = resolvePublicRoutePath(request, env);
    if (!publicPath) return notFoundResponse();
    if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowedResponse();

    const upstream = resolveUpstreamOrigin(env?.BLOG_BACKEND_ORIGIN);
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
      if (request.method === "HEAD") {
        await discardBody(response);
        return sanitizeSuccessResponse(response, null);
      }
      const body = await readResponseBody(response, controller.signal);
      return sanitizeSuccessResponse(response, body);
    } catch {
      return unavailableResponse();
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener?.("abort", onAbort);
    }
  };
}
