import { expect, test } from "@playwright/test";
import { E2E_MCP_TEST_PAT_TOKEN, readE2EBaseUrl } from "../runtime";
import {
  callMcpRpc,
  closeMcpSessionIfNeeded,
  initializeMcpSession,
  seedE2EAdminPat,
} from "./helpers";

const BASE_URL = readE2EBaseUrl();
const TEST_PAT = E2E_MCP_TEST_PAT_TOKEN;

function wait(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(url: string, timeoutMs = 30000) {
  const start = Date.now();
  let lastErr: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch (e) {
      lastErr = e;
    }
    await wait(300);
  }
  throw new Error(`Timeout waiting for ${url}: ${String(lastErr || "unknown error")}`);
}

type MemoView = { slug: string; title: string; public: boolean; draft: boolean };

async function findMemoByTitle(title: string) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const listed = await callMcpRpc({
      jsonrpc: "2.0",
      id: `list-${Date.now()}`,
      method: "tools/call",
      params: { name: "memo.list", arguments: { page: 1, limit: 10, search: title } },
    });
    const payload = JSON.parse(listed.result?.content?.[0]?.text || "{}");
    const items: MemoView[] = payload.status === "ok" ? (payload.data?.items ?? []) : [];
    const memo = items.find((item) => item.title?.includes(title));
    if (memo?.slug) return memo;
    await wait(300);
  }
  return undefined;
}

function toolEnvelope(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== "object" || !("content" in result)) return {};
  const content = result.content;
  if (!Array.isArray(content)) return {};
  const block = content.find(
    (item) => item && typeof item === "object" && "type" in item && item.type === "text"
  );
  if (!block || typeof block !== "object" || !("text" in block) || typeof block.text !== "string") {
    return {};
  }
  try {
    return JSON.parse(block.text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

test.beforeAll(async () => {
  test.setTimeout(90_000);
  await waitFor(`${BASE_URL}/api/version`, 60000);
  await seedE2EAdminPat();
  const initialized = await initializeMcpSession(TEST_PAT);
  expect(initialized.error).toBeFalsy();
});

test.afterAll(async () => {
  await closeMcpSessionIfNeeded();
});

test("create and publish a memo via MCP (PAT) then list it", async () => {
  const title = `sdk-e2e-${Date.now()}`;
  const created = await callMcpRpc(
    {
      jsonrpc: "2.0",
      id: "c1",
      method: "tools/call",
      params: {
        name: "memo.create",
        arguments: {
          body: title,
          title,
          tags: [],
          reason: "E2E: verify MCP memo creation records a revision",
        },
      },
    },
    TEST_PAT
  );
  expect(created.error).toBeFalsy();
  expect(created.result?.isError).toBeFalsy();
  const createdEnvelope = toolEnvelope(created.result);
  expect(createdEnvelope.status).toBe("ok");
  const createdMemo = createdEnvelope.data as MemoView | undefined;
  expect(createdMemo?.slug).toBeTruthy();
  if (!createdMemo?.slug) throw new Error("memo.create returned no slug");
  expect(createdMemo).toMatchObject({ draft: true, public: false });

  const published = await callMcpRpc(
    {
      jsonrpc: "2.0",
      id: "c2",
      method: "tools/call",
      params: {
        name: "memo.publish",
        arguments: {
          slug: createdMemo.slug,
          reason: "E2E: verify MCP memo publish records a revision",
        },
      },
    },
    TEST_PAT
  );
  expect(published.error).toBeFalsy();
  expect(published.result?.isError).toBeFalsy();
  expect(toolEnvelope(published.result).status).toBe("ok");

  // The history row is the contract: a change without one is a silent data loss.
  const revisions = await callMcpRpc(
    {
      jsonrpc: "2.0",
      id: "c3",
      method: "tools/call",
      params: { name: "revision.list", arguments: { slug: createdMemo.slug, limit: 10 } },
    },
    TEST_PAT
  );
  expect(revisions.error).toBeFalsy();
  const listEnvelope = toolEnvelope(revisions.result);
  expect(listEnvelope.status).toBe("ok");
  const revisionItems =
    (
      listEnvelope.data as {
        items?: Array<{ changeKind: string; actorKind: string; reason: string | null }>;
      }
    )?.items ?? [];
  expect(revisionItems.map((item) => item.changeKind)).toEqual(
    expect.arrayContaining(["create", "publish"])
  );
  const createRevision = revisionItems.find((item) => item.changeKind === "create");
  expect(createRevision?.actorKind).toBe("mcp");
  expect(createRevision?.reason).toContain("E2E");

  const memo = await findMemoByTitle(title);
  expect(memo?.slug).toBe(createdMemo.slug);
});
