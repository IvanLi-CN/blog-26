import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type {
  ContentTaskItem,
  ContentTaskSummary,
  PlaybookDiffResult,
  PlaybookStatusResult,
  UnifiedContentSyncStatus,
} from "@/lib/admin-api-client";
import { adminApi } from "@/lib/admin-api-client";
import {
  ContentTaskProgressCard,
  contentTaskReasonLabel,
  useContentRepoTaskMonitor,
} from "~/components/content-task-progress";
import {
  ContentSyncActions,
  derivePlaybookSourceCardView,
  PlaybookStatusDetails,
  PlaybookSyncStatusDetails,
  RagCoverageGrid,
  readSeenFailureTaskId,
  rememberFailureTaskId,
  SyncSourceCard,
  shouldClearPlaybookCheckFailure,
  shouldOpenContentTaskPanel,
  shouldRememberFailureTask,
  useActionCooldown,
  useFailureMemory,
  VectorizationStatsGrid,
} from "./content-sync";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

function delay(ms: number) {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

afterEach(() => {
  cleanup();
});

describe("VectorizationStatsGrid", () => {
  test("renders readable vectorization metrics instead of raw response data", () => {
    const { getByTestId, getByText } = render(
      <VectorizationStatsGrid
        stats={{
          indexed: 12,
          outdated: 3,
          unindexed: 4,
          lastIndexedAt: "2026-09-27T04:00:00.000Z",
          model: "BAAI/bge-m3",
          dim: 1024,
        }}
      />
    );

    expect(getByTestId("vectorization-stats")).toBeTruthy();
    expect(getByText("已索引")).toBeTruthy();
    expect(getByText("待处理")).toBeTruthy();
    expect(getByText("需更新")).toBeTruthy();
    expect(getByText("最近更新")).toBeTruthy();
    expect(getByText("12")).toBeTruthy();
    expect(getByText("3")).toBeTruthy();
    expect(getByText("4")).toBeTruthy();
    expect(getByText(/2026/)).toBeTruthy();
  });
});

describe("Playbook sync controls", () => {
  const playbook = {
    name: "playbook" as const,
    type: "playbook" as const,
    adopted: true,
    current: {
      edition: "a".repeat(64),
      sourceReleaseId: "100",
      sourceTag: "v3.0.0",
      generatedAt: "2026-10-13T23:34:40.000Z",
    },
    previous: null,
    lexical: { status: "ready", count: 3 },
    semantic: { model: "text-embedding-3-small", total: 3, ready: 2, pending: 1, failed: 0 },
    history: [
      {
        id: "sync-1",
        status: "success",
        operation: "sync",
        message: "ok",
        data: null,
        createdAt: Date.now(),
      },
    ],
    editions: [
      {
        edition: "a".repeat(64),
        sourceReleaseId: "100",
        sourceTag: "v3.0.0",
        generatedAt: "2026-10-13T23:34:40.000Z",
      },
    ],
  };

  test("renders adopted edition and semantic recovery counts", () => {
    const { getByText } = render(<PlaybookStatusDetails playbook={playbook} />);
    expect(getByText("已采用")).toBeTruthy();
    expect(getByText(/2 ready/)).toBeTruthy();
    expect(getByText(/1 条记录/)).toBeTruthy();
  });

  test("renders the dynamic sync state, source identity, snapshots, and failure reason", () => {
    const currentHash = "c".repeat(64);
    const previousHash = "d".repeat(64);
    const { getAllByText, getByTestId, getByText } = render(
      <PlaybookSyncStatusDetails
        playbook={{
          adopted: true,
          state: "failed",
          sourceStatus: "failed",
          repository: "IvanLi-CN/style-playbook-skills",
          ref: "main",
          adoptedAt: Date.now(),
          current: {
            editionDigest: currentHash,
            contentHash: currentHash,
            commit: "a".repeat(40),
            ref: "main",
            source: { releaseId: "100", tag: "v2.4.3" },
          },
          previous: {
            editionDigest: previousHash,
            contentHash: previousHash,
            commit: "b".repeat(40),
            ref: "main",
          },
          lexical: { status: "ready", count: 80 },
          semantic: { status: "failed", lastError: "GitHub 检查失败" },
          lastCheckAt: Date.now(),
          lastSuccessAt: Date.now(),
        }}
      />
    );

    expect(getByTestId("playbook-sync-status")).toBeTruthy();
    expect(getByTestId("playbook-source-identity").textContent).toContain(
      "IvanLi-CN/style-playbook-skills"
    );
    expect(getByText("失败")).toBeTruthy();
    expect(getByText("GitHub 检查失败")).toBeTruthy();
    expect(getAllByText(currentHash)).toHaveLength(2);
    expect(getByText(previousHash)).toBeTruthy();
  });

  test("fires Playbook refresh and disables all actions while busy", () => {
    let refreshed = false;
    const { getByRole, rerender } = render(
      <ContentSyncActions
        busy={false}
        syncing={false}
        playbookSyncing={false}
        vectorizing={false}
        cancelling={false}
        onSync={() => undefined}
        onPlaybookSync={() => {
          refreshed = true;
        }}
        onVectorize={() => undefined}
        onCancel={() => undefined}
      />
    );
    fireEvent.click(getByRole("button", { name: /检查执念远端/ }));
    expect(refreshed).toBe(true);
    rerender(
      <ContentSyncActions
        busy
        syncing={false}
        playbookSyncing
        vectorizing={false}
        cancelling={false}
        onSync={() => undefined}
        onPlaybookSync={() => undefined}
        onVectorize={() => undefined}
        onCancel={() => undefined}
      />
    );
    expect(getByRole("button", { name: /检查执念远端/ }).hasAttribute("disabled")).toBe(true);
  });
});

describe("RAG coverage", () => {
  test("shows six parent metrics, differentiates unavailable and true zero", () => {
    const { getByText, rerender } = render(
      <RagCoverageGrid
        stats={{ total: 1, indexed: 0, unindexed: 1, outdated: 0, failed: 0, coverage: 0 }}
      />
    );
    expect(getByText("总量")).toBeTruthy();
    expect(getByText("未索引")).toBeTruthy();
    expect(getByText("失败")).toBeTruthy();
    expect(getByText("0.0%")).toBeTruthy();
    rerender(
      <RagCoverageGrid
        available={false}
        stats={{
          total: 1,
          indexed: null,
          unindexed: null,
          outdated: null,
          failed: null,
          coverage: null,
        }}
      />
    );
    expect(getByText("覆盖率").nextElementSibling?.textContent).toBe("—");
  });
});

describe("content task progress card", () => {
  const task = (overrides: Partial<ContentTaskSummary> = {}): ContentTaskSummary => ({
    id: "task-1",
    kind: "content-repo",
    source: "content-repo",
    operation: "push",
    origin: "manual",
    status: "running",
    phase: "uploading",
    total: 4,
    processed: 2,
    failed: 1,
    skipped: 1,
    blocked: 0,
    conflicts: 0,
    mediaTotal: 3,
    mediaProcessed: 1,
    mediaFailed: 0,
    currentPath: "blog/running.md",
    percent: 50,
    startedAt: Date.now() - 60_000,
    finishedAt: null,
    cancelRequested: false,
    error: null,
    ...overrides,
  });
  const item = (overrides: Partial<ContentTaskItem> = {}): ContentTaskItem => ({
    path: "blog/running.md",
    contentId: "content-1",
    kind: "post",
    status: "running",
    reason: null,
    error: null,
    mediaTotal: 2,
    mediaProcessed: 1,
    mediaFailed: 0,
    retryable: false,
    updatedAt: Date.now(),
    ...overrides,
  });

  test("renders a running task with Chinese labels, counts and the current path", () => {
    const { getByTestId, getAllByTestId, getByText } = render(
      <ContentTaskProgressCard
        progress={{
          task: task(),
          items: [item(), item({ path: "blog/failed.md", status: "failed", error: "认证失败" })],
          result: null,
        }}
        onCancel={() => undefined}
      />
    );
    expect(getByTestId("content-task-status").textContent).toBe("进行中");
    expect(getByTestId("content-task-description").textContent).toContain("推送");
    expect(getByTestId("content-task-percent").textContent).toBe("50%");
    expect(getByTestId("content-task-progress-bar").getAttribute("role")).toBe("progressbar");
    expect(getByTestId("content-task-metrics").textContent).toContain("2/4");
    expect(getAllByTestId("content-task-item").length).toBe(2);
    expect(getByText("认证失败")).toBeTruthy();
    expect(getByTestId("content-task-cancel")).toBeTruthy();
  });

  test("shows every recorded item with Chinese reasons", () => {
    const { getByTestId, getAllByTestId } = render(
      <ContentTaskProgressCard
        progress={{
          task: task({
            status: "failed",
            phase: "failed",
            finishedAt: Date.now(),
            error: "网络错误",
          }),
          items: [
            item({ path: "blog/ok.md", status: "success", mediaProcessed: 2 }),
            item({ path: "blog/skip.md", status: "skipped", reason: "attachment-changed" }),
            item({ path: "blog/block.md", status: "blocked", reason: "claim-required" }),
            item({ path: "blog/fail.md", status: "failed", error: "权限不足" }),
          ],
          result: null,
        }}
      />
    );
    expect(getByTestId("content-task-status").textContent).toBe("失败");
    expect(getByTestId("content-task-result").textContent).toContain("网络错误");
    const statuses = getAllByTestId("content-task-item-status").map((node) => node.textContent);
    expect(statuses).toEqual(["成功", "跳过", "需处理", "失败"]);
    expect(getByTestId("content-task-items").textContent).toContain("附件已变化");
    expect(getByTestId("content-task-items").textContent).toContain("需要显式认领");
  });

  test("filters every recorded row and retries retryable items", () => {
    const retried: string[] = [];
    const { getByTestId, getAllByTestId } = render(
      <ContentTaskProgressCard
        progress={{
          task: task({ status: "cancelled", phase: "cancelled", finishedAt: Date.now() }),
          items: [
            item({ path: "blog/a.md", status: "success" }),
            item({
              path: "blog/b.md",
              status: "skipped",
              reason: "missing-local-content",
              retryable: true,
            }),
            item({ path: "blog/c.md", status: "failed", retryable: true }),
          ],
          result: { operation: "push", outcome: "cancelled", commits: ["a".repeat(40)] },
        }}
        onRetry={(taskId) => retried.push(taskId)}
      />
    );
    expect(getAllByTestId("content-task-item").length).toBe(3);
    fireEvent.click(getByTestId("content-task-filter-failed"));
    expect(getAllByTestId("content-task-item").length).toBe(1);
    expect(getAllByTestId("content-task-item-status")[0].textContent).toBe("失败");
    fireEvent.click(getByTestId("content-task-retry"));
    expect(retried).toEqual(["task-1"]);
  });

  test("renders the commit link only for a valid repository identity", () => {
    const commit = "0f1e2d3c4b5a69788796a5b4c3d2e1f001122334";
    const { getByTestId } = render(
      <ContentTaskProgressCard
        progress={{
          task: task({ status: "success", phase: "success", percent: 100, finishedAt: Date.now() }),
          items: [],
          result: {
            operation: "push",
            outcome: "pushed",
            repository: "IvanLi-CN/blog-contents",
            commit,
          },
        }}
      />
    );
    expect(getByTestId("content-task-result").textContent).toContain("推送完成");
    expect(getByTestId("content-task-commit-link").getAttribute("href")).toBe(
      `https://github.com/IvanLi-CN/blog-contents/commit/${commit}`
    );
    // No item rows: a legacy task explains why it has no per-item detail.
    expect(getByTestId("content-task-items-empty").textContent).toContain("没有逐项记录");
  });

  test("explains unchanged, interrupted and legacy outcomes", () => {
    const { getByTestId, rerender } = render(
      <ContentTaskProgressCard
        progress={{
          task: task({ status: "unchanged", phase: "unchanged", finishedAt: Date.now() }),
          items: [item({ status: "unchanged" })],
          result: null,
        }}
      />
    );
    expect(getByTestId("content-task-result").textContent).toContain("未产生提交");
    rerender(
      <ContentTaskProgressCard
        progress={{
          task: task({ status: "interrupted", phase: "interrupted", finishedAt: Date.now() }),
          items: [item({ path: "blog/x.md", status: "pending", retryable: true })],
          result: null,
        }}
      />
    );
    expect(getByTestId("content-task-result").textContent).toContain("任务中断");
    rerender(
      <ContentTaskProgressCard
        progress={{
          task: task({ status: "success", phase: "success", finishedAt: Date.now() }),
          items: [],
          result: null,
        }}
      />
    );
    expect(getByTestId("content-task-items-empty").textContent).toContain("逐项进度上线之前");
  });

  test("shows an indeterminate bar before the total is known", () => {
    const { getByTestId } = render(
      <ContentTaskProgressCard
        progress={{
          task: task({ percent: null, total: 0, processed: 0 }),
          items: [],
          result: null,
        }}
      />
    );
    const bar = getByTestId("content-task-progress-bar");
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(bar.getAttribute("data-state")).toBe("indeterminate");
    expect(getByTestId("content-task-percent").textContent).toBe("进度未知");
  });

  test("tells an empty diff apart from a task that failed before seeding", () => {
    const { getByTestId, rerender } = render(
      <ContentTaskProgressCard
        progress={{
          task: task({
            status: "unchanged",
            phase: "unchanged",
            total: 0,
            processed: 0,
            finishedAt: Date.now(),
          }),
          items: [],
          result: null,
        }}
      />
    );
    expect(getByTestId("content-task-items-empty").textContent).toContain("候选为空");
    rerender(
      <ContentTaskProgressCard
        progress={{
          task: task({
            status: "failed",
            phase: "failed",
            total: 0,
            processed: 0,
            finishedAt: Date.now(),
            error: "认证失败",
          }),
          items: [],
          result: null,
        }}
      />
    );
    expect(getByTestId("content-task-items-empty").textContent).toContain("在生成逐项记录前结束");
  });

  test("explains a filter whose rows disappeared within the same task", () => {
    const shared = { task: task({ status: "failed", phase: "failed", finishedAt: Date.now() }) };
    const view = render(
      <ContentTaskProgressCard
        progress={{
          ...shared,
          items: [item({ path: "blog/a.md", status: "failed" }), item({ path: "blog/b.md" })],
          result: null,
        }}
      />
    );
    fireEvent.click(view.getByTestId("content-task-filter-failed"));
    expect(view.getAllByTestId("content-task-item").length).toBe(1);
    view.rerender(
      <ContentTaskProgressCard
        progress={{
          ...shared,
          items: [item({ path: "blog/a.md" }), item({ path: "blog/b.md" })],
          result: null,
        }}
      />
    );
    expect(view.getByTestId("content-task-items-filter-empty").textContent).toContain(
      "当前筛选没有匹配"
    );
  });
});

describe("content task panel lifecycle", () => {
  test("action cooldown locks, restarts and releases", async () => {
    function Probe() {
      const { coolingDown, restart } = useActionCooldown(1000);
      return (
        <div>
          <span data-testid="cooldown">{coolingDown ? "cooling" : "ready"}</span>
          <button type="button" onClick={restart}>
            restart
          </button>
        </div>
      );
    }
    const view = render(<Probe />);
    expect(view.getByTestId("cooldown").textContent).toBe("ready");
    fireEvent.click(view.getByText("restart"));
    expect(view.getByTestId("cooldown").textContent).toBe("cooling");
    // A second action restarts the deadline: still locked past the first one.
    await act(async () => {
      await delay(400);
    });
    fireEvent.click(view.getByText("restart"));
    await act(async () => {
      await delay(700);
    });
    expect(view.getByTestId("cooldown").textContent).toBe("cooling");
    await waitFor(() => expect(view.getByTestId("cooldown").textContent).toBe("ready"), {
      timeout: 3000,
    });
  });

  test("records a shown failure once so the next visit folds it", () => {
    window.localStorage.clear();
    rememberFailureTaskId("task-failed");
    expect(readSeenFailureTaskId()).toBe("task-failed");
    expect(
      shouldOpenContentTaskPanel({
        taskId: "task-failed",
        status: "failed",
        previous: null,
        seenFailureTaskId: readSeenFailureTaskId(),
      })
    ).toBe(false);
    window.localStorage.clear();
  });

  test("remembers a failure only when its panel was visible", () => {
    const base = { status: "failed", panelOpen: true, configured: true, alreadySeen: false };
    expect(shouldRememberFailureTask(base)).toBe(true);
    expect(shouldRememberFailureTask({ ...base, panelOpen: false })).toBe(false);
    expect(shouldRememberFailureTask({ ...base, configured: false })).toBe(false);
    expect(shouldRememberFailureTask({ ...base, status: "success" })).toBe(false);
    expect(shouldRememberFailureTask({ ...base, alreadySeen: true })).toBe(false);
    expect(shouldRememberFailureTask({ ...base, status: "interrupted" })).toBe(true);
  });

  test("writes the failure marker only while the panel is on screen", () => {
    window.localStorage.clear();
    type Props = { panelOpen: boolean; configured: boolean; status: string };
    const { rerender } = renderHook(
      (props: Props) => useFailureMemory({ taskId: "task-live", ...props }),
      { initialProps: { panelOpen: false, configured: true, status: "failed" } }
    );
    expect(readSeenFailureTaskId()).toBeNull();
    rerender({ panelOpen: true, configured: false, status: "failed" });
    expect(readSeenFailureTaskId()).toBeNull();
    rerender({ panelOpen: true, configured: true, status: "success" });
    expect(readSeenFailureTaskId()).toBeNull();
    rerender({ panelOpen: true, configured: true, status: "failed" });
    expect(readSeenFailureTaskId()).toBe("task-live");
    window.localStorage.clear();
  });

  test("opens while a task runs and folds once it finishes", () => {
    expect(
      shouldOpenContentTaskPanel({
        taskId: "task-a",
        status: "running",
        previous: null,
        seenFailureTaskId: null,
      })
    ).toBe(true);
    expect(
      shouldOpenContentTaskPanel({
        taskId: "task-a",
        status: "success",
        previous: null,
        seenFailureTaskId: null,
      })
    ).toBe(false);
  });

  test("reopens an unseen failure but not one this browser already showed", () => {
    const failed = { taskId: "task-failed", status: "failed", previous: null };
    expect(shouldOpenContentTaskPanel({ ...failed, seenFailureTaskId: null })).toBe(true);
    expect(shouldOpenContentTaskPanel({ ...failed, seenFailureTaskId: "task-failed" })).toBe(false);
  });

  test("a running task that fails reopens despite a manual collapse", () => {
    expect(
      shouldOpenContentTaskPanel({
        taskId: "task-b",
        status: "interrupted",
        previous: { id: "task-b", status: "running" },
        seenFailureTaskId: "task-b",
      })
    ).toBe(true);
    expect(
      shouldOpenContentTaskPanel({
        taskId: "task-b",
        status: "success",
        previous: { id: "task-b", status: "running" },
        seenFailureTaskId: null,
      })
    ).toBe(false);
  });
});

describe("SyncSourceCard", () => {
  test("renders source identity, counts and actions", () => {
    const { getByTestId, getByText } = render(
      <SyncSourceCard
        testId="source-card"
        title="执念"
        category="Topic · 项目实践 · Policy"
        statusLabel="待处理 1"
        statusTone="warning"
        repository="IvanLi-CN/style-playbook-skills"
        refName="main"
        libraryLabel="内容库（权威）"
        libraryValue="42 个对象"
        libraryMeta="当前 commit 9a8b7c6"
        remoteLabel="Git 远端"
        remoteValue="f4e5d6a"
        remoteMeta="最近检查 12-21 10:12"
        counts={[{ label: "待拉取", value: 1, tone: "warn" }]}
        actions={<button type="button">拉取远端（1）</button>}
      />
    );
    expect(getByTestId("source-card").textContent).toContain(
      "IvanLi-CN/style-playbook-skills @ main"
    );
    expect(getByText("42 个对象")).toBeTruthy();
    expect(getByText("待拉取")).toBeTruthy();
    expect(getByText("拉取远端（1）")).toBeTruthy();
  });

  test("shows unknown counts and unconfigured repositories without implying zero or current", () => {
    const { getByTestId, queryByText } = render(
      <SyncSourceCard
        testId="source-card"
        title="文章与闪念"
        category="文章 · 闪念 · 附件"
        statusLabel="状态不可用"
        statusTone="outline"
        repository={null}
        refName={null}
        configured={false}
        libraryLabel="内容库（权威）"
        libraryValue="42 条"
        libraryMeta="当前基线 —"
        remoteLabel="Git 远端"
        remoteValue="—"
        remoteMeta="尚未检查远端"
        counts={[
          { label: "一致", value: "—" },
          { label: "待拉取", value: "—" },
        ]}
        actions={null}
      />
    );
    expect(getByTestId("source-card").textContent).toContain("仓库未配置");
    expect(getByTestId("source-card").textContent).toContain("当前基线 —");
    expect(getByTestId("source-card").textContent).not.toContain("@ null");
    expect(getByTestId("source-card").textContent).not.toMatch(/(^|\D)0(\D|$)/u);
    expect(queryByText("0")).toBeNull();
  });

  test("uses a source-specific unconfigured label", () => {
    const { getByTestId } = render(
      <SyncSourceCard
        testId="playbook-card"
        title="执念"
        category="Topic · 项目实践 · Policy"
        statusLabel="未配置"
        statusTone="outline"
        repository={null}
        refName={null}
        configured={false}
        unconfiguredLabel="执念源库未配置"
        libraryLabel="内容库（权威）"
        libraryValue="—"
        libraryMeta="当前基线 —"
        remoteLabel="Git 远端"
        remoteValue="—"
        remoteMeta="尚未检查远端"
        counts={[]}
        actions={null}
      />
    );
    expect(getByTestId("playbook-card").textContent).toContain("执念源库未配置");
  });

  test("formats a missing ref without leaking null", () => {
    const { getByTestId } = render(
      <SyncSourceCard
        testId="source-card"
        title="执念"
        category="Topic · 项目实践 · Policy"
        statusLabel="未知"
        statusTone="outline"
        repository="IvanLi-CN/style-playbook-skills"
        refName={null}
        libraryLabel="内容库（权威）"
        libraryValue="— 个对象"
        libraryMeta="当前 commit —"
        remoteLabel="Git 远端"
        remoteValue="—"
        remoteMeta="最近检查 -"
        counts={[]}
        actions={null}
      />
    );
    expect(getByTestId("source-card").textContent).toContain("IvanLi-CN/style-playbook-skills @ -");
  });

  test("prefers the unconfigured label over stale repository metadata", () => {
    const { getByTestId, queryByText } = render(
      <SyncSourceCard
        testId="source-card"
        title="执念"
        category="Topic · 项目实践 · Policy"
        statusLabel="未配置"
        statusTone="outline"
        repository="IvanLi-CN/style-playbook-skills"
        refName="main"
        configured={false}
        unconfiguredLabel="执念源库未配置"
        libraryLabel="内容库（权威）"
        libraryValue="— 个对象"
        libraryMeta="当前 commit —"
        remoteLabel="Git 远端"
        remoteValue="—"
        remoteMeta="最近检查 -"
        counts={[]}
        actions={null}
      />
    );
    expect(getByTestId("source-card").textContent).toContain("执念源库未配置");
    expect(queryByText(/style-playbook-skills @ main/u)).toBeNull();
  });
});

describe("derivePlaybookSourceCardView", () => {
  test("keeps missing page data unknown instead of zero or a current commit", () => {
    const view = derivePlaybookSourceCardView({
      data: {
        sources: [],
        playbook: {
          adopted: true,
          state: "current",
          repository: null,
          ref: null,
          current: null,
          lastCheckAt: null,
        },
        tasks: { items: [], total: 0 },
      } as unknown as UnifiedContentSyncStatus,
      playbookAuthoring: {
        data: {
          mirrorRetryable: undefined,
          drift: { state: "unknown", candidateCommit: null, checkedAt: null },
        } as unknown as PlaybookStatusResult,
        isLoading: false,
        error: null,
      },
      playbookDiff: {
        data: { counts: {} } as unknown as PlaybookDiffResult,
        isLoading: false,
        isFetching: false,
        error: null,
      },
    });
    expect(view.libraryValue).toBe("— 个对象");
    expect(view.libraryMeta).toContain("当前 commit —");
    expect(view.libraryMeta).not.toContain("0");
    expect(view.remoteValue).toBe("—");
    expect(view.counts.map((entry) => entry.label)).toEqual([
      "待拉取",
      "待推送",
      "镜像待处理",
      "需合并",
      "远端新增",
      "远端删除",
      "一致",
    ]);
    expect(view.counts.every((entry) => entry.value === "—")).toBe(true);
    expect(view.playbookStatus.label).toBe("未知");
    expect(view.playbookPullable).toBeUndefined();
  });

  test("keeps partial Playbook diff counts unknown instead of consistent", () => {
    const view = derivePlaybookSourceCardView({
      data: {
        sources: [],
        playbook: {
          adopted: true,
          state: "current",
          repository: null,
          ref: null,
          current: null,
          lastCheckAt: null,
        },
        tasks: { items: [], total: 0 },
      } as unknown as UnifiedContentSyncStatus,
      playbookAuthoring: {
        data: {
          mirrorRetryable: 0,
          drift: { state: "none", candidateCommit: null, checkedAt: null },
        } as unknown as PlaybookStatusResult,
        isLoading: false,
        error: null,
      },
      playbookDiff: {
        data: { counts: { "to-pull": 2, "remote-new": 1 } } as unknown as PlaybookDiffResult,
        isLoading: false,
        isFetching: false,
        error: null,
      },
    });
    expect(view.playbookPullable).toBeUndefined();
    expect(view.playbookStatus).toEqual({ label: "未知", tone: "outline" });
  });

  test("marks an unconfigured Playbook source before rendering stale metadata", () => {
    const view = derivePlaybookSourceCardView({
      data: {
        sources: [],
        playbook: {
          adopted: true,
          state: "unconfigured",
          repository: "IvanLi-CN/style-playbook-skills",
          ref: "main",
          current: null,
          lastCheckAt: null,
        },
        tasks: { items: [], total: 0 },
      } as unknown as UnifiedContentSyncStatus,
      playbookAuthoring: { isLoading: false, error: null },
      playbookDiff: {
        data: { counts: {} } as unknown as PlaybookDiffResult,
        isLoading: false,
        isFetching: false,
        error: null,
      },
    });
    expect(view.configured).toBe(false);
    expect(view.playbookStatus).toEqual({ label: "未配置", tone: "outline" });
  });

  test("keeps a disabled Playbook source distinct from an unconfigured repository", () => {
    const view = derivePlaybookSourceCardView({
      data: {
        sources: [{ name: "playbook", enabled: false }],
        playbook: {
          adopted: true,
          state: "unavailable",
          repository: "IvanLi-CN/style-playbook-skills",
          ref: "main",
          current: null,
          lastCheckAt: null,
        },
        tasks: { items: [], total: 0 },
      } as unknown as UnifiedContentSyncStatus,
      playbookEnabled: false,
      playbookAuthoring: { isLoading: false, error: null },
      playbookDiff: {
        data: undefined,
        isLoading: false,
        isFetching: false,
        error: null,
      },
    });
    expect(view.configured).toBe(true);
    expect(view.playbookStatus).toEqual({ label: "同步停用", tone: "outline" });
  });

  test("surfaces a failed check instead of keeping a stale consistent status", () => {
    const view = derivePlaybookSourceCardView({
      data: {
        sources: [],
        playbook: {
          adopted: true,
          state: "current",
          repository: null,
          ref: null,
          current: null,
          lastCheckAt: null,
        },
        tasks: { items: [], total: 0 },
      } as unknown as UnifiedContentSyncStatus,
      playbookAuthoring: {
        data: {
          mirrorRetryable: 0,
          drift: { state: "none", candidateCommit: null, checkedAt: null },
        } as unknown as PlaybookStatusResult,
        isLoading: false,
        error: null,
      },
      playbookDiff: {
        data: { counts: { synced: 1 } } as unknown as PlaybookDiffResult,
        isLoading: false,
        isFetching: false,
        error: null,
      },
      checkFailure: "network down",
    });
    expect(view.playbookStatus).toEqual({ label: "检查失败", tone: "danger" });
  });

  test("clears a stale Playbook check failure only on successful terminal status", () => {
    expect(shouldClearPlaybookCheckFailure("current")).toBe(true);
    expect(shouldClearPlaybookCheckFailure("stale")).toBe(true);
    expect(shouldClearPlaybookCheckFailure("checking")).toBe(false);
    expect(shouldClearPlaybookCheckFailure("failed")).toBe(false);
    expect(shouldClearPlaybookCheckFailure(undefined)).toBe(false);
  });
});

describe("content task progress labels and polling gate", () => {
  test("labels missing library content with the content-library term", () => {
    expect(contentTaskReasonLabel("missing-local-content")).toBe("缺少内容库内容");
  });

  test("skips task polling while the monitor is disabled", async () => {
    const spy = spyOn(adminApi, "getContentSyncTasks").mockResolvedValue({
      items: [],
      total: 0,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useContentRepoTaskMonitor({ enabled }),
      { wrapper, initialProps: { enabled: false } }
    );
    await act(async () => {
      await delay(0);
    });
    expect(spy).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    spy.mockRestore();
  });
});
