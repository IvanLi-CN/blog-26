import { afterEach, describe, expect, test } from "bun:test";
import { AdminApiError, adminApi, type PlaybookSourceProgress } from "./admin-api-client";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function stubFetch(create: () => Response): RequestInit[] {
  const requests: RequestInit[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(init ?? {});
    return create();
  }) as typeof fetch;
  return requests;
}

describe("admin Playbook stream client", () => {
  test("aggregates progress split across chunks and ignores heartbeats", async () => {
    const requests = stubFetch(() =>
      sseResponse([
        'event: progress\ndata: {"phase":"fi',
        'les","done":1,"total":2}\n\n: heartbeat\n\n',
        'event: progress\ndata: {"phase":"parse","done":2,"total":2}\n\n',
        'event: result\ndata: {"objects":[]}\n\n',
      ])
    );
    const progress: PlaybookSourceProgress[] = [];

    const result = await adminApi.listPlaybookObjects({}, (entry) => progress.push(entry));

    expect(result).toEqual({ objects: [] });
    expect(progress).toEqual([
      { phase: "files", done: 1, total: 2 },
      { phase: "parse", done: 2, total: 2 },
    ]);
    expect(new Headers(requests[0]?.headers).get("accept")).toBe("text/event-stream");
  });

  test("maps an error event to a typed admin error", async () => {
    stubFetch(() =>
      sseResponse([
        'event: progress\ndata: {"phase":"revision"}\n\n',
        'event: error\ndata: {"error":{"code":"upstream","message":"GitHub tree read failed"}}\n\n',
      ])
    );

    const failure = await adminApi.listPlaybookObjects({}).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AdminApiError);
    if (!(failure instanceof AdminApiError)) throw new Error("Expected AdminApiError");
    expect(failure.code).toBe("upstream");
    expect(failure.message).toBe("GitHub tree read failed");
  });

  test("falls back to plain JSON responses", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ objects: [] }), {
          headers: { "content-type": "application/json; charset=utf-8" },
        })
    );

    expect(await adminApi.listPlaybookObjects({})).toEqual({ objects: [] });
  });
});
