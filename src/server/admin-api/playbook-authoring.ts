import { isPlaybookObjectKind, type PlaybookObjectKind } from "@/lib/playbook/authoring";
import { isPlaybookSourceAbort, type PlaybookSourceControl } from "@/lib/playbook/source-snapshot";
import { adminRevisionContext } from "@/server/services/content-revision-service";
import {
  getPlaybookActionService,
  type PlaybookActionError,
  type PlaybookActionResult,
  type PlaybookActionService,
  type PlaybookActor,
  type PlaybookStatusInput,
  toPlaybookActionError,
} from "@/server/services/playbook-actions";

const OBJECT_PATH = /^\/playbook\/objects\/([^/]+)\/([^/]+)(?:\/(move|resources|preview))?$/u;
const EVENT_STREAM_ACCEPT = /text\/event-stream/iu;
const HEARTBEAT_MS = 2_000;

interface PlaybookRouteResult {
  status: number;
  body: unknown;
}

function json(data: unknown, status = 200, resHeaders?: Headers) {
  const headers = new Headers(resHeaders);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), { status, headers });
}

function errorStatus(error: PlaybookActionError): number {
  switch (error.code) {
    case "validation":
      return 400;
    case "not-found":
      return 404;
    case "base-conflict":
      return 409;
    case "unconfigured":
    case "unavailable":
      return 503;
    default:
      return 502;
  }
}

function errorOf(error: PlaybookActionError): PlaybookRouteResult {
  return { status: errorStatus(error), body: { error } };
}

function resultOf<T>(result: PlaybookActionResult<T>): PlaybookRouteResult {
  if (!result.ok) return errorOf(result.error);
  return { status: 200, body: result.value };
}

function parseKind(value: string | undefined): PlaybookObjectKind | null {
  return isPlaybookObjectKind(value) ? value : null;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function invalidJsonResult(): PlaybookRouteResult {
  return errorOf({ code: "validation", message: "Request body must be a JSON object" });
}

function methodNotSupported(): PlaybookRouteResult {
  return { status: 405, body: { error: { code: "METHOD_NOT_SUPPORTED" } } };
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function optionalResources(
  value: unknown
): Array<{ path: string; text?: string; base64?: string }> | undefined {
  if (!Array.isArray(value)) return undefined;
  const resources: Array<{ path: string; text?: string; base64?: string }> = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.path !== "string") continue;
    resources.push({
      path: record.path,
      ...(typeof record.text === "string" ? { text: record.text } : {}),
      ...(typeof record.base64 === "string" ? { base64: record.base64 } : {}),
    });
  }
  return resources;
}

function textFrom(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function resolutionsFrom(
  value: unknown
): Array<{ conflictId: string; choice: "local" | "remote" }> | undefined {
  if (!Array.isArray(value)) return undefined;
  const resolutions: Array<{ conflictId: string; choice: "local" | "remote" }> = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.conflictId !== "string") continue;
    if (record.choice !== "local" && record.choice !== "remote") continue;
    resolutions.push({ conflictId: record.conflictId, choice: record.choice });
  }
  return resolutions.length > 0 ? resolutions : undefined;
}

function baseHashFrom(value: Record<string, unknown>, url: URL): string | null | undefined {
  if (typeof value.baseHash === "string") return value.baseHash;
  return url.searchParams.get("baseHash");
}

function baseCommitFrom(value: Record<string, unknown>, url: URL): string | null | undefined {
  if (typeof value.baseCommit === "string") return value.baseCommit;
  return url.searchParams.get("baseCommit");
}

function normalizePath(subPath: string) {
  return subPath.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
}

function matchesPlaybookRoute(pathname: string) {
  return (
    pathname === "/playbook/objects" ||
    pathname === "/playbook/publish" ||
    pathname === "/playbook/pull" ||
    pathname === "/playbook/diff" ||
    pathname === "/playbook/mirror/retry" ||
    pathname === "/playbook/rollback" ||
    pathname === "/playbook/status" ||
    OBJECT_PATH.test(pathname)
  );
}

function wantsEventStream(request: Request) {
  return EVENT_STREAM_ACCEPT.test(request.headers.get("accept") ?? "");
}

function sseEvent(encoder: TextEncoder, event: string, data: unknown) {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Streams one Playbook action: an immediate `progress` event, periodic SSE heartbeats, then
 * `result` or a structured `error`. The HTTP status stays 200 because the first byte was sent
 * before the action outcome is known; failures travel as an `error` event.
 */
function streamPlaybookResponse(
  request: Request,
  resHeaders: Headers | undefined,
  execute: (control: PlaybookSourceControl) => Promise<PlaybookRouteResult | null>
): Response {
  const encoder = new TextEncoder();
  const executionController = new AbortController();
  const executionSignal = AbortSignal.any([request.signal, executionController.signal]);
  let cancelled = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let abortHandler: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        if (cancelled || request.signal.aborted) return;
        controller.enqueue(sseEvent(encoder, event, data));
      };
      const finish = () => {
        clearInterval(heartbeat);
        if (abortHandler) request.signal.removeEventListener("abort", abortHandler);
        try {
          controller.close();
        } catch {
          // The client may have cancelled between the final event and close.
        }
      };
      abortHandler = () => {
        cancelled = true;
        executionController.abort(request.signal.reason);
        finish();
      };
      request.signal.addEventListener("abort", abortHandler, { once: true });
      send("progress", { phase: "revision" });
      heartbeat = setInterval(() => {
        if (cancelled || request.signal.aborted) return;
        controller.enqueue(encoder.encode(": heartbeat\n\n"));
      }, HEARTBEAT_MS);
      void execute({
        signal: executionSignal,
        onProgress: (progress) => send("progress", progress),
      })
        .then((result) => {
          if (!result) {
            send("error", {
              error: { code: "not-found", message: "Unknown admin Playbook route" },
            });
            return;
          }
          send(result.status >= 400 ? "error" : "result", result.body);
        })
        .catch((error: unknown) => {
          if (cancelled || request.signal.aborted) return;
          send("error", { error: toPlaybookActionError(error) });
        })
        .finally(finish);
    },
    cancel() {
      cancelled = true;
      executionController.abort(new DOMException("Playbook stream cancelled", "AbortError"));
      clearInterval(heartbeat);
      if (abortHandler) request.signal.removeEventListener("abort", abortHandler);
    },
  });
  const headers = new Headers(resHeaders);
  headers.set("content-type", "text/event-stream; charset=utf-8");
  headers.set("cache-control", "no-store, no-transform");
  headers.set("x-accel-buffering", "no");
  return new Response(stream, { status: 200, headers });
}

/**
 * Administrator authoring surface for Playbook objects.
 *
 * Authorization stays in `handleAdminApiRequest`; this handler receives the
 * resolved administrator actor and delegates all content rules to the action
 * service so REST and MCP share one validation boundary.
 */
export async function handlePlaybookAuthoringRequest(
  request: Request,
  subPath: string,
  actor: PlaybookActor,
  options: {
    service?: PlaybookActionService;
    resHeaders?: Headers;
  } = {}
): Promise<Response | null> {
  const service = options.service ?? getPlaybookActionService();
  const pathname = normalizePath(subPath);
  if (wantsEventStream(request) && matchesPlaybookRoute(pathname))
    return streamPlaybookResponse(request, options.resHeaders, (control) =>
      executePlaybookRoute(request, pathname, actor, service, control)
    );
  const result = await executePlaybookRoute(request, pathname, actor, service, {});
  return result ? json(result.body, result.status, options.resHeaders) : null;
}

async function executePlaybookRoute(
  request: Request,
  pathname: string,
  actor: PlaybookActor,
  service: PlaybookActionService,
  control: PlaybookSourceControl
): Promise<PlaybookRouteResult | null> {
  const url = new URL(request.url);

  if (pathname === "/playbook/objects") {
    if (request.method === "GET") {
      try {
        const kind = parseKind(url.searchParams.get("kind") ?? undefined);
        if (url.searchParams.has("kind") && !kind) {
          return errorOf({ code: "validation", message: "Unknown Playbook object kind" });
        }
        const objects = await service.list(kind ? { kind } : {}, control);
        return { status: 200, body: { objects } };
      } catch (error) {
        if (isPlaybookSourceAbort(error)) throw error;
        return errorOf(toPlaybookActionError(error));
      }
    }
    if (request.method === "POST") {
      const body = await readJsonBody(request);
      if (!body) return invalidJsonResult();
      const kind = parseKind(textFrom(body.kind));
      if (!kind) return errorOf({ code: "validation", message: "Unknown Playbook object kind" });
      return resultOf(
        await service.create(
          {
            actor,
            kind,
            slug: textFrom(body.slug) ?? "",
            frontmatter: optionalRecord(body.frontmatter),
            body: textFrom(body.body) ?? "",
            record: optionalRecord(body.record),
            resources: optionalResources(body.resources),
          },
          control,
          adminRevisionContext("playbook.create_draft")
        )
      );
    }
    return methodNotSupported();
  }

  if (pathname === "/playbook/publish") {
    if (request.method !== "POST") return methodNotSupported();
    const body = await readJsonBody(request);
    if (!body) return invalidJsonResult();
    const entries = Array.isArray(body.objects) ? body.objects : [];
    const objects = entries.map((entry) => {
      const record = optionalRecord(entry) ?? {};
      return {
        kind: textFrom(record.kind) as PlaybookObjectKind,
        slug: textFrom(record.slug) ?? "",
        resolutions: resolutionsFrom(record.resolutions),
      };
    });
    const result = await service.publish(
      { actor, objects },
      control,
      adminRevisionContext("playbook.publish_batch")
    );
    return { status: 200, body: result };
  }

  if (pathname === "/playbook/rollback") {
    if (request.method !== "POST") return methodNotSupported();
    try {
      return {
        status: 200,
        body: await service.rollback({ actor }, control, adminRevisionContext("playbook.rollback")),
      };
    } catch (error) {
      if (isPlaybookSourceAbort(error)) throw error;
      return errorOf(toPlaybookActionError(error));
    }
  }

  if (pathname === "/playbook/pull") {
    if (request.method !== "POST") return methodNotSupported();
    const body = await readJsonBody(request);
    if (!body) return invalidJsonResult();
    if (body.objects !== undefined && !Array.isArray(body.objects))
      return errorOf({ code: "validation", message: "Playbook pull objects must be an array" });
    const entries = Array.isArray(body.objects) ? body.objects : [];
    const objects = [];
    for (const entry of entries) {
      const record = optionalRecord(entry) ?? {};
      const kind = parseKind(textFrom(record.kind));
      const slug = textFrom(record.slug) ?? "";
      if (!kind || !slug)
        return errorOf({ code: "validation", message: "Unknown Playbook pull object" });
      objects.push({
        kind,
        slug,
        resolutions: resolutionsFrom(record.resolutions),
      });
    }
    try {
      return {
        status: 200,
        body: await service.pull(
          { actor, objects },
          control,
          adminRevisionContext("playbook.pull")
        ),
      };
    } catch (error) {
      if (isPlaybookSourceAbort(error)) throw error;
      return errorOf(toPlaybookActionError(error));
    }
  }

  if (pathname === "/playbook/status") {
    if (request.method !== "GET") return methodNotSupported();
    const kind = parseKind(url.searchParams.get("kind") ?? undefined);
    const input: PlaybookStatusInput = {
      batchId: url.searchParams.get("batchId") ?? undefined,
      kind: kind ?? undefined,
      slug: url.searchParams.get("slug") ?? undefined,
      limit: url.searchParams.get("limit")
        ? Number(url.searchParams.get("limit")) || undefined
        : undefined,
    };
    try {
      return { status: 200, body: await service.status(input, control) };
    } catch (error) {
      if (isPlaybookSourceAbort(error)) throw error;
      return errorOf(toPlaybookActionError(error));
    }
  }

  if (pathname === "/playbook/diff") {
    if (request.method !== "GET") return methodNotSupported();
    try {
      return { status: 200, body: await service.diff(control) };
    } catch (error) {
      if (isPlaybookSourceAbort(error)) throw error;
      return errorOf(toPlaybookActionError(error));
    }
  }

  if (pathname === "/playbook/mirror/retry") {
    if (request.method !== "POST") return methodNotSupported();
    let body: Record<string, unknown> = {};
    const raw = await request.text();
    if (raw.trim() !== "") {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return invalidJsonResult();
        }
        body = parsed as Record<string, unknown>;
      } catch {
        return invalidJsonResult();
      }
    }
    let batchId: string | undefined;
    if (body.batchId !== undefined) {
      if (
        typeof body.batchId !== "string" ||
        body.batchId.length === 0 ||
        body.batchId.length > 200
      )
        return errorOf({
          code: "validation",
          message: "batchId must be a non-empty string up to 200 characters",
        });
      batchId = body.batchId;
    }
    let limit: number | undefined;
    if (body.limit !== undefined) {
      if (
        typeof body.limit !== "number" ||
        !Number.isInteger(body.limit) ||
        body.limit < 1 ||
        body.limit > 20
      )
        return errorOf({
          code: "validation",
          message: "limit must be an integer between 1 and 20",
        });
      limit = body.limit;
    }
    try {
      return {
        status: 200,
        body: await service.retryMirrors({ batchId, limit, actor }),
      };
    } catch (error) {
      if (isPlaybookSourceAbort(error)) throw error;
      return errorOf(toPlaybookActionError(error));
    }
  }

  const match = OBJECT_PATH.exec(pathname);
  if (!match) return null;
  const kind = parseKind(match[1]);
  if (!kind) return errorOf({ code: "not-found", message: "Unknown Playbook object kind" });
  const slug = decodeURIComponent(match[2] ?? "");
  const section = match[3] ?? "";
  const body = request.method === "GET" ? {} : await readJsonBody(request);
  if (!body) return invalidJsonResult();

  if (!section) {
    if (request.method === "GET") return resultOf(await service.get({ kind, slug }, control));
    if (request.method === "PATCH") {
      return resultOf(
        await service.update(
          {
            actor,
            kind,
            slug,
            baseHash: baseHashFrom(body, url),
            baseCommit: baseCommitFrom(body, url),
            frontmatter: optionalRecord(body.frontmatter),
            body: textFrom(body.body),
            record: optionalRecord(body.record),
          },
          control,
          adminRevisionContext("playbook.update_draft")
        )
      );
    }
    if (request.method === "DELETE") {
      return resultOf(
        await service.delete(
          {
            actor,
            kind,
            slug,
            baseHash: baseHashFrom(body, url),
            baseCommit: baseCommitFrom(body, url),
          },
          control,
          adminRevisionContext("playbook.delete")
        )
      );
    }
    return methodNotSupported();
  }

  if (section === "move") {
    if (request.method !== "POST") return methodNotSupported();
    return resultOf(
      await service.move(
        {
          actor,
          kind,
          slug,
          toSlug: textFrom(body.toSlug) ?? "",
          baseHash: baseHashFrom(body, url),
          baseCommit: baseCommitFrom(body, url),
        },
        control,
        adminRevisionContext("playbook.move")
      )
    );
  }

  if (section === "preview") {
    if (request.method !== "GET") return methodNotSupported();
    return resultOf(await service.preview({ kind, slug }, control));
  }

  if (request.method === "GET") {
    const resourcePath = url.searchParams.get("path");
    if (resourcePath)
      return resultOf(
        await service.readResource({ actor, kind, slug, path: resourcePath }, control)
      );
    return resultOf(await service.listResources({ actor, kind, slug }, control));
  }
  if (request.method === "PUT" || request.method === "POST") {
    const resourcePath = textFrom(body.path);
    if (!resourcePath)
      return errorOf({ code: "validation", message: "Playbook resource path is required" });
    return resultOf(
      await service.writeResource(
        {
          actor,
          kind,
          slug,
          baseHash: baseHashFrom(body, url),
          baseCommit: baseCommitFrom(body, url),
          path: resourcePath,
          text: textFrom(body.text),
          base64: textFrom(body.base64),
        },
        control,
        adminRevisionContext("playbook.write_resource")
      )
    );
  }
  if (request.method === "DELETE") {
    const resourcePath = url.searchParams.get("path") ?? textFrom(body.path);
    if (!resourcePath)
      return errorOf({ code: "validation", message: "Playbook resource path is required" });
    return resultOf(
      await service.deleteResource(
        {
          actor,
          kind,
          slug,
          baseHash: baseHashFrom(body, url),
          baseCommit: baseCommitFrom(body, url),
          path: resourcePath,
        },
        control,
        adminRevisionContext("playbook.delete_resource")
      )
    );
  }
  return methodNotSupported();
}
