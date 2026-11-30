import { isPlaybookObjectKind, type PlaybookObjectKind } from "@/lib/playbook/authoring";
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
      return 503;
    default:
      return 502;
  }
}

function errorResponse(error: PlaybookActionError, resHeaders?: Headers) {
  return json({ error }, errorStatus(error), resHeaders);
}

function resultResponse<T>(result: PlaybookActionResult<T>, resHeaders?: Headers) {
  if (!result.ok) return errorResponse(result.error, resHeaders);
  return json(result.value, 200, resHeaders);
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

function invalidJsonResponse(resHeaders?: Headers) {
  return errorResponse(
    { code: "validation", message: "Request body must be a JSON object" },
    resHeaders
  );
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
  const resHeaders = options.resHeaders;
  const url = new URL(request.url);
  const pathname = subPath.replace(/\/+/g, "/").replace(/\/$/, "") || "/";

  if (pathname === "/playbook/objects") {
    if (request.method === "GET") {
      try {
        const kind = parseKind(url.searchParams.get("kind") ?? undefined);
        if (url.searchParams.has("kind") && !kind) {
          return errorResponse({ code: "validation", message: "Unknown Playbook object kind" });
        }
        const objects = await service.list(kind ? { kind } : {});
        return json({ objects }, 200, resHeaders);
      } catch (error) {
        return errorResponse(toPlaybookActionError(error), resHeaders);
      }
    }
    if (request.method === "POST") {
      const body = await readJsonBody(request);
      if (!body) return invalidJsonResponse(resHeaders);
      const kind = parseKind(textFrom(body.kind));
      if (!kind)
        return errorResponse({ code: "validation", message: "Unknown Playbook object kind" });
      return resultResponse(
        await service.create({
          actor,
          kind,
          slug: textFrom(body.slug) ?? "",
          frontmatter: optionalRecord(body.frontmatter),
          body: textFrom(body.body) ?? "",
          record: optionalRecord(body.record),
          resources: optionalResources(body.resources),
        }),
        resHeaders
      );
    }
    return json({ error: { code: "METHOD_NOT_SUPPORTED" } }, 405, resHeaders);
  }

  if (pathname === "/playbook/publish") {
    if (request.method !== "POST") return json({ error: { code: "METHOD_NOT_SUPPORTED" } }, 405);
    const body = await readJsonBody(request);
    if (!body) return invalidJsonResponse(resHeaders);
    const entries = Array.isArray(body.objects) ? body.objects : [];
    const objects = entries.map((entry) => {
      const record = optionalRecord(entry) ?? {};
      return {
        kind: textFrom(record.kind) as PlaybookObjectKind,
        slug: textFrom(record.slug) ?? "",
        resolutions: resolutionsFrom(record.resolutions),
      };
    });
    const result = await service.publish({ actor, objects });
    return json(result, 200, resHeaders);
  }

  if (pathname === "/playbook/status") {
    if (request.method !== "GET") return json({ error: { code: "METHOD_NOT_SUPPORTED" } }, 405);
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
      return json(await service.status(input), 200, resHeaders);
    } catch (error) {
      return errorResponse(toPlaybookActionError(error), resHeaders);
    }
  }

  const match = OBJECT_PATH.exec(pathname);
  if (!match) return null;
  const kind = parseKind(match[1]);
  if (!kind) return errorResponse({ code: "not-found", message: "Unknown Playbook object kind" });
  const slug = decodeURIComponent(match[2] ?? "");
  const section = match[3] ?? "";
  const body = request.method === "GET" ? {} : await readJsonBody(request);
  if (!body) return invalidJsonResponse(resHeaders);

  if (!section) {
    if (request.method === "GET")
      return resultResponse(await service.get({ kind, slug }), resHeaders);
    if (request.method === "PATCH") {
      return resultResponse(
        await service.update({
          actor,
          kind,
          slug,
          baseHash: baseHashFrom(body, url),
          baseCommit: baseCommitFrom(body, url),
          frontmatter: optionalRecord(body.frontmatter),
          body: textFrom(body.body),
          record: optionalRecord(body.record),
        }),
        resHeaders
      );
    }
    if (request.method === "DELETE") {
      return resultResponse(
        await service.delete({
          actor,
          kind,
          slug,
          baseHash: baseHashFrom(body, url),
          baseCommit: baseCommitFrom(body, url),
        }),
        resHeaders
      );
    }
    return json({ error: { code: "METHOD_NOT_SUPPORTED" } }, 405, resHeaders);
  }

  if (section === "move") {
    if (request.method !== "POST") return json({ error: { code: "METHOD_NOT_SUPPORTED" } }, 405);
    return resultResponse(
      await service.move({
        actor,
        kind,
        slug,
        toSlug: textFrom(body.toSlug) ?? "",
        baseHash: baseHashFrom(body, url),
        baseCommit: baseCommitFrom(body, url),
      }),
      resHeaders
    );
  }

  if (section === "preview") {
    if (request.method !== "GET") return json({ error: { code: "METHOD_NOT_SUPPORTED" } }, 405);
    return resultResponse(await service.preview({ kind, slug }), resHeaders);
  }

  if (request.method === "GET") {
    const resourcePath = url.searchParams.get("path");
    if (resourcePath)
      return resultResponse(
        await service.readResource({ actor, kind, slug, path: resourcePath }),
        resHeaders
      );
    return resultResponse(await service.listResources({ actor, kind, slug }), resHeaders);
  }
  if (request.method === "PUT" || request.method === "POST") {
    const resourcePath = textFrom(body.path);
    if (!resourcePath)
      return errorResponse({ code: "validation", message: "Playbook resource path is required" });
    return resultResponse(
      await service.writeResource({
        actor,
        kind,
        slug,
        baseHash: baseHashFrom(body, url),
        baseCommit: baseCommitFrom(body, url),
        path: resourcePath,
        text: textFrom(body.text),
        base64: textFrom(body.base64),
      }),
      resHeaders
    );
  }
  if (request.method === "DELETE") {
    const resourcePath = url.searchParams.get("path") ?? textFrom(body.path);
    if (!resourcePath)
      return errorResponse({ code: "validation", message: "Playbook resource path is required" });
    return resultResponse(
      await service.deleteResource({
        actor,
        kind,
        slug,
        baseHash: baseHashFrom(body, url),
        baseCommit: baseCommitFrom(body, url),
        path: resourcePath,
      }),
      resHeaders
    );
  }
  return json({ error: { code: "METHOD_NOT_SUPPORTED" } }, 405, resHeaders);
}
