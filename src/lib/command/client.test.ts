import { afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { executeTool, listTools } from "./client";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = originalFetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("executeTool posts the documented batch envelope and unwraps the result", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    return jsonResponse([
      { result: { data: { status: "ok", data: { id: "memo-1", slug: "memo-1" } } } },
    ]);
  }) as typeof fetch;

  const result = await executeTool("memo.create", { body: "hello" }, { clientRequestId: "req-1" });

  expect(result).toEqual({ status: "ok", data: { id: "memo-1", slug: "memo-1" } });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toContain("/api/trpc/tools.execute?batch=1");
  expect(requests[0]?.init?.method).toBe("POST");
  expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
    "0": { name: "memo.create", input: { body: "hello" }, clientRequestId: "req-1" },
  });
});

test("executeTool maps tRPC errors to the tool error envelope", async () => {
  globalThis.fetch = (async () =>
    jsonResponse(
      [
        {
          error: {
            message: "权限不足",
            code: "FORBIDDEN",
            data: { code: "FORBIDDEN", httpStatus: 403 },
          },
        },
      ],
      403
    )) as unknown as typeof fetch;

  const result = await executeTool("post.publish", { slug: "arch" });

  expect(result).toEqual({
    status: "error",
    error: { code: "FORBIDDEN", message: "权限不足" },
  });
});

test("listTools requests authorized command descriptors", async () => {
  const requests: string[] = [];
  const descriptor = {
    name: "memo.create",
    title: "Create memo",
    description: "Create a draft memo",
    inputJsonSchema: { type: "object" },
    capabilities: ["content.write"],
    approval: "none" as const,
    readOnly: false,
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return jsonResponse([{ result: { data: [descriptor] } }]);
  }) as typeof fetch;

  const tools = await listTools();

  expect(tools).toEqual([descriptor]);
  expect(requests[0]).toContain("/api/trpc/tools.list?batch=1&input=");
});
