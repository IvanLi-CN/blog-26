import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, within } from "@testing-library/react";
import type {
  AdminAiUsageOverview,
  AdminUsersResponse,
  PersonalAccessTokenListRow,
  UnifiedContentSyncStatus,
} from "@/lib/admin-api-client";
import {
  cancelWebDemoRequests,
  dispatchWebDemoAction,
  getWebDemoSceneOptions,
} from "@/lib/web-demo-runtime";
import { PlaybookSyncStatusDetails } from "../pages/content-sync";
import { setupAdminDemoApiMocks } from "./mock-admin-api";

GlobalRegistrator.register({ url: "http://localhost" });
const clock = Date.now;
let restoreClock: (() => void) | undefined;

function scene(query = "d_scene=admin-dashboard") {
  window.history.replaceState(
    null,
    "",
    `http://localhost/admin/content-sync?${query}&d_delay=custom&d_delay_ms=0`
  );
}
function api(path: string, init?: RequestInit) {
  return window.fetch(`http://localhost/api/admin/${path}`, init);
}
async function usage(query: string) {
  const response = await api(`ai-usage?${query}`);
  expect(response.status).toBe(200);
  return (await response.json()) as AdminAiUsageOverview;
}

beforeEach(() => {
  scene();
  document.documentElement.dataset.webDemoBuild = "true";
  setupAdminDemoApiMocks();
  dispatchWebDemoAction("reset-state", "Reset test state");
});
afterEach(() => {
  restoreClock?.();
  restoreClock = undefined;
  dispatchWebDemoAction("reset-state", "Reset test state");
  cancelWebDemoRequests();
  cleanup();
});

describe("Web Demo business contracts without Chromium", () => {
  for (const [query, label] of [
    ["admin-dashboard", "当前"],
    ["admin-sync-unindexed", "当前"],
    ["admin-sync-outdated", "过时"],
    ["admin-sync-failed", "失败"],
    ["admin-sync-failed&d_data=empty", "无效快照"],
    ["admin-sync-disabled", "不可用"],
    ["admin-sync-unconfigured", "未配置"],
  ]) {
    test(`renders real adapter Playbook scene ${query} as ${label}`, async () => {
      scene(`d_scene=${query}`);
      const response = await api("content-sync/status");
      expect(response.status).toBe(200);
      const status = (await response.json()) as UnifiedContentSyncStatus;
      const view = render(
        <PlaybookSyncStatusDetails playbook={status.playbook} rag={status.rag} />
      );
      expect(
        within(view.getByTestId("playbook-sync-status")).getByText(label, { exact: true })
      ).toBeTruthy();
      expect(view.getByTestId("playbook-source-identity").textContent).toContain(
        "IvanLi-CN/style-playbook-skills"
      );
      for (const text of ["当前 commit", "当前 content hash", "上一快照"]) {
        expect(view.getByTestId("playbook-sync-status").textContent).toContain(text);
      }
    });
  }

  test("content repository task adapter exposes progress without owner fields", async () => {
    scene("d_scene=admin-repo-partial");
    const list = await (await api("content-sync/tasks?source=content-repo")).json();
    expect(list.items[0]).toMatchObject({ source: "content-repo", status: "failed" });
    const progress = await (await api(`content-sync/tasks/${list.items[0].id}/progress`)).json();
    expect(progress.items.length).toBeGreaterThan(0);
    expect(JSON.stringify(progress)).not.toContain("ownerId");
    expect(JSON.stringify(progress)).not.toContain("ownerToken");
    const retry = await (
      await api(`content-repo/tasks/${list.items[0].id}/retry`, { method: "POST" })
    ).json();
    expect(retry).toMatchObject({ status: "started", taskId: list.items[0].id, operation: "push" });
  });

  test("preserves edited demo Playbook objects when pulling local resolutions", async () => {
    const jsonHeaders = { "content-type": "application/json" };
    const topicBody = "# Topic: Testing\n\n本地编辑内容。\n";
    expect(
      (
        await api("playbook/objects/topic/testing", {
          method: "PATCH",
          headers: jsonHeaders,
          body: JSON.stringify({ body: topicBody }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await api("playbook/publish", {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ objects: [{ kind: "topic", slug: "testing" }] }),
        })
      ).status
    ).toBe(200);
    const topicDiff = await (await api("playbook/diff")).json();
    const topicItem = topicDiff.items.find(
      (entry: { key: string }) => entry.key === "topic:testing"
    );
    expect(topicItem?.state).toBe("merge-conflict");
    expect(topicItem?.files?.[0]?.local).toContain("本地编辑内容");
    const topicPull = await api("playbook/pull", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        objects: [
          {
            kind: "topic",
            slug: "testing",
            resolutions: [{ conflictId: topicItem.conflicts[0].id, choice: "local" }],
          },
        ],
      }),
    });
    expect(topicPull.status).toBe(200);
    const topicPullBody = await topicPull.json();
    expect(["unchanged", "merged"]).toContain(topicPullBody.status);
    expect(topicPullBody.conflicts).toEqual([]);
    const topicAfterDiff = await (await api("playbook/diff")).json();
    expect(
      topicAfterDiff.items.find((entry: { key: string }) => entry.key === "topic:testing")
    ).toMatchObject({ state: "to-push", conflicts: [] });
    const topicDetail = await (await api("playbook/objects/topic/testing")).json();
    expect(topicDetail.source.body).toContain("本地编辑内容");

    const alphaDetail = await (await api("playbook/objects/project/alpha")).json();
    const alphaBody = String(alphaDetail.source.body).replace(
      "一个用于演示的项目实践快照，镜像失败不阻塞阅读。",
      "用户编辑后的本地内容。"
    );
    expect(alphaBody).toContain("用户编辑后的本地内容");
    await api("playbook/objects/project/alpha", {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ body: alphaBody }),
    });
    await api("playbook/publish", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ objects: [{ kind: "project", slug: "alpha" }] }),
    });
    const alphaDiff = await (await api("playbook/diff")).json();
    const alphaItem = alphaDiff.items.find(
      (entry: { key: string }) => entry.key === "project:alpha"
    );
    expect(alphaItem?.files?.[0]?.local).toContain("用户编辑后的本地内容");
    const alphaPull = await api("playbook/pull", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        objects: [
          {
            kind: "project",
            slug: "alpha",
            resolutions: [{ conflictId: alphaItem.conflicts[0].id, choice: "local" }],
          },
        ],
      }),
    });
    expect(alphaPull.status).toBe(200);
    const alphaPullBody = await alphaPull.json();
    expect(["unchanged", "merged"]).toContain(alphaPullBody.status);
    expect(alphaPullBody.conflicts).toEqual([]);
    const alphaAfterDiff = await (await api("playbook/diff")).json();
    expect(
      alphaAfterDiff.items.find((entry: { key: string }) => entry.key === "project:alpha")
    ).toMatchObject({ state: "to-push", conflicts: [] });
    const alphaAfter = await (await api("playbook/objects/project/alpha")).json();
    expect(alphaAfter.source.body).toContain("用户编辑后的本地内容");
  });

  test("clears the delete draft when a deleted demo Playbook object is restored", async () => {
    const jsonHeaders = { "content-type": "application/json" };
    const deleted = await api("playbook/objects/project/alpha", { method: "DELETE" });
    expect(deleted.status).toBe(200);
    const published = await api("playbook/publish", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ objects: [{ kind: "project", slug: "alpha" }] }),
    });
    expect(published.status).toBe(200);
    const diff = await (await api("playbook/diff")).json();
    const item = diff.items.find((entry: { key: string }) => entry.key === "project:alpha");
    expect(item).toMatchObject({ state: "merge-conflict" });
    const conflictId = item.conflicts[0].id as string;
    expect(conflictId).toBe("project:alpha|deleted");
    const pulled = await api("playbook/pull", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        objects: [
          {
            kind: "project",
            slug: "alpha",
            resolutions: [{ conflictId, choice: "remote" }],
          },
        ],
      }),
    });
    expect(pulled.status).toBe(200);
    expect((await pulled.json()).status).toBe("merged");
    const detail = await (await api("playbook/objects/project/alpha")).json();
    expect(detail.draft).toBeNull();
    expect(detail.draftDocumentText).toBeNull();
    const status = await (await api("playbook/status")).json();
    expect(status.drafts.some((draft: { key: string }) => draft.key === "project:alpha")).toBe(
      false
    );
  });

  test("exposes the merge batch scene on the canonical merge routes", () => {
    for (const pathname of [
      "/admin/content-sync/blog/merge",
      "/admin/content-sync/playbook/merge",
      "/admin/content-merge",
    ]) {
      expect(getWebDemoSceneOptions(pathname, "admin").map((option) => option.value)).toContain(
        "admin-merge-batch"
      );
    }
  });

  test("denies the real admin adapter status endpoint to guests", async () => {
    scene("d_persona=guest");
    const response = await api("content-sync/status");
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("管理员权限");
  });

  test("keeps daily values stable across ranges and applies user/status grouping", async () => {
    const month = await usage("range=30d");
    expect(month.trend).toHaveLength(30);
    const from = month.trend.at(-3)!.day;
    const to = month.trend.at(-1)!.day;
    const custom = await usage(`range=custom&from=${from}&to=${to}`);
    expect(custom.trend).toHaveLength(3);
    expect(custom.trend).toEqual(month.trend.slice(-3));
    const grouped = await usage("range=7d&groupBy=user");
    expect(grouped.groups.some((group) => group.label === "Rui Reader")).toBe(true);
    const missing = await usage("range=7d&groupBy=user&status=missing");
    expect(missing.details.length).toBeGreaterThan(0);
    expect(missing.details.every((detail) => detail.status === "missing")).toBe(true);
    expect(missing.groups.length).toBeGreaterThan(0);
  });

  test("policy writes persist and quota reset changes only its target user", async () => {
    const policy = await (await api("ai-usage/policy")).json();
    const updated = { ...policy, tokenHourlyLimit: 1200000 };
    const saved = await api("ai-usage/policy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(updated),
    });
    expect(saved.status).toBe(200);
    expect(await (await api("ai-usage/policy")).json()).toEqual(updated);
    const before = (await (await api("users")).json()) as AdminUsersResponse;
    const rui = before.users.find((user) => user.id === "demo-user-rui")!;
    const ming = before.users.find((user) => user.id === "demo-user-ming")!;
    const reset = await api("users/demo-user-ming/quota-reset", { method: "POST" });
    expect(reset.status).toBe(200);
    const after = (await (await api("users")).json()) as AdminUsersResponse;
    expect(after.users.find((user) => user.id === rui.id)).toEqual(rui);
    const restored = after.users.find((user) => user.id === ming.id)!;
    expect(restored.quota.cycleId).not.toBe(ming.quota.cycleId);
    expect(restored.quota).toMatchObject({
      tokenHour: 0,
      tokenWeek: 0,
      questionHour: 0,
      questionWeek: 0,
    });
    expect(restored.quotaStatus).toBe("available");
  });

  test("manual project checks enter running state and expose completed manual history", async () => {
    let now = clock();
    const mocked = spyOn(Date, "now").mockImplementation(() => now);
    restoreClock = () => mocked.mockRestore();
    const historyBefore = await (await api("project-status/history")).json();
    expect((await api("project-status/trigger", { method: "POST" })).status).toBe(202);
    expect((await (await api("project-status/overview")).json()).activeRun).not.toBeNull();
    expect((await api("project-status/trigger", { method: "POST" })).status).toBe(409);
    now += 2000;
    expect((await (await api("project-status/overview")).json()).activeRun).toBeNull();
    const historyAfter = await (await api("project-status/history")).json();
    expect(historyAfter.runs.length).toBe(historyBefore.runs.length);
    expect(historyBefore.runs[0].triggeredBy).toBe("scheduler");
    expect(historyAfter.runs[0]).toMatchObject({ triggeredBy: "manual", status: "partial" });
  });

  test("PAT list filters revoked rows and revoke is idempotent", async () => {
    const active = (await (await api("pats")).json()) as PersonalAccessTokenListRow[];
    expect(active.map((row) => row.token.id)).toEqual(["pat-1"]);

    const all = (await (
      await api("pats?includeRevoked=true")
    ).json()) as PersonalAccessTokenListRow[];
    expect(all.map((row) => row.token.id).sort()).toEqual(["pat-1", "pat-2"]);

    const first = await api("pats/pat-1/revoke", { method: "POST" });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ success: true });
    const afterFirst = (await (
      await api("pats?includeRevoked=true")
    ).json()) as PersonalAccessTokenListRow[];
    const revokedAt = afterFirst.find((row) => row.token.id === "pat-1")?.token.revokedAt;
    expect(revokedAt).not.toBeNull();

    const second = await api("pats/pat-1/revoke", { method: "POST" });
    expect(second.status).toBe(200);
    const afterSecond = (await (
      await api("pats?includeRevoked=true")
    ).json()) as PersonalAccessTokenListRow[];
    expect(afterSecond.find((row) => row.token.id === "pat-1")?.token.revokedAt).toBe(revokedAt);
    expect((await (await api("pats")).json()) as PersonalAccessTokenListRow[]).toHaveLength(0);

    const missing = await api("pats/missing-token/revoke", { method: "POST" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: "NOT_FOUND" } });

    dispatchWebDemoAction("reset-state", "Reset test state");
    const reset = (await (await api("pats")).json()) as PersonalAccessTokenListRow[];
    expect(reset.map((row) => row.token.id)).toEqual(["pat-1"]);
    expect(reset[0]?.token.revokedAt).toBeNull();
  });

  test("PAT scope validation rejects malformed, unknown, and missing-prerequisite scopes", async () => {
    const headers = { "content-type": "application/json" };
    const create = (body: unknown) =>
      api("pats", { method: "POST", headers, body: JSON.stringify(body) });

    expect((await create({ label: "bad array", scopes: "content.write" })).status).toBe(400);
    expect((await create({ label: "unknown", scopes: ["bogus.scope"] })).status).toBe(400);
    expect(
      (await create({ label: "missing", scopes: ["content.read_public", "content.write"] })).status
    ).toBe(400);

    const valid = await create({
      label: "valid",
      scopes: ["content.read_public", "content.read_private"],
    });
    expect(valid.status).toBe(200);
    dispatchWebDemoAction("reset-state", "Reset test state");
  });
});
