import { afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type React from "react";
import type {
  PlaybookObjectDetail,
  PlaybookObjectSummary,
  PlaybookPreviewView,
  PlaybookPublishResult,
  PlaybookSourceProgress,
  PlaybookStatusResult,
} from "@/lib/admin-api-client";
import {
  PlaybookBatchPanel,
  PlaybookObjectMetaPanel,
  PlaybookPreviewPanel,
  PlaybookStatusPanel,
  type PlaybookTab,
  PlaybookTree,
  PlaybookWorkspace,
  type PlaybookWorkspaceProps,
} from "./playbook";
import { PlaybookProjectRecordPanel } from "./playbook-record-panel";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

afterEach(() => {
  cleanup();
});

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  client.setQueryData(["admin-tags-overview"], {
    groups: [],
    tagSummaries: [],
    tagIcons: {},
    categoryIcons: {},
    initialModel: null,
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const now = Date.now();

function summary(overrides: Partial<PlaybookObjectSummary> = {}): PlaybookObjectSummary {
  return {
    key: "topic:delivery",
    kind: "topic",
    slug: "delivery",
    path: "skills/style-playbook/references/topics/delivery/TOPIC.md",
    visibility: "public",
    baseHash: "hash-delivery",
    baseCommit: "commit-source",
    draft: null,
    ...overrides,
  };
}

type PlaybookDraftView = NonNullable<PlaybookObjectSummary["draft"]>;

function draft(overrides: Partial<PlaybookDraftView> = {}): PlaybookDraftView {
  return {
    key: "topic:delivery",
    kind: "topic",
    slug: "delivery",
    effectiveSlug: "delivery",
    operation: "update",
    targetSlug: null,
    baseHash: "hash-delivery",
    baseCommit: "commit-source",
    status: "draft",
    commit: null,
    pushedHash: null,
    error: null,
    actor: "admin-1",
    source: "admin",
    updatedAt: now,
    ...overrides,
  };
}

function detail(overrides: Partial<PlaybookObjectDetail> = {}): PlaybookObjectDetail {
  return {
    ...summary({ draft: draft() }),
    draft: draft(),
    source: {
      commit: "commit-source",
      frontmatter: { slug: "delivery", token: "可靠交付" },
      body: "# Topic: 可靠交付\n\n稳定发布。",
      record: null,
      files: [],
      resources: [
        {
          path: "skills/style-playbook/references/topics/delivery/assets/checklist.md",
          relativePath: "assets/checklist.md",
          mime: "text/markdown",
          kind: "text",
          size: 12,
          sha256: "sha",
          text: "# Checklist\n",
          base64: null,
        },
      ],
    },
    draftFiles: null,
    documentText: "---\nslug: delivery\n---\n\n正文",
    sourceDocumentText: null,
    draftDocumentText: "---\nslug: delivery\n---\n\n正文",
    ...overrides,
  };
}

function preview(overrides: Partial<PlaybookPreviewView> = {}): PlaybookPreviewView {
  return {
    key: "policy:private-policy",
    kind: "policy",
    slug: "private-policy",
    visibility: "private",
    baseHash: "hash-private",
    baseCommit: "commit-source",
    public: null,
    full: {
      title: "Private Policy",
      description: "Internal",
      preamble: "Internal instructions.",
      sections: [],
      resources: [],
    },
    publicError: null,
    draft: null,
    ...overrides,
  };
}

function publishResult(): PlaybookPublishResult {
  return {
    batchId: "batch-123",
    status: "published",
    commit: "commit-456",
    objects: [
      {
        key: "topic:delivery",
        kind: "topic",
        slug: "delivery",
        operation: "update",
        status: "pushed",
        baseHash: "hash-delivery",
        baseCommit: "commit-source",
        commit: "commit-456",
        hash: "hash-new",
        error: null,
      },
    ],
    error: null,
  };
}

function status(overrides: Partial<PlaybookStatusResult> = {}): PlaybookStatusResult {
  return {
    drafts: [draft()],
    batches: [
      {
        batch: {
          id: "batch-123",
          actor: "admin-1",
          source: "admin",
          status: "published",
          commit: "commit-456",
          errorCode: null,
          error: null,
          createdAt: now,
          completedAt: now,
          durationMs: 20,
        },
        items: [],
      },
    ],
    audits: [
      {
        id: "audit-1",
        batchId: "batch-123",
        actor: "admin-1",
        source: "admin",
        action: "publish",
        kind: "topic",
        slug: "delivery",
        result: "success",
        baseHash: "hash-delivery",
        commit: "commit-456",
        errorCode: null,
        error: null,
        reason: null,
        startedAt: now,
        finishedAt: now,
        durationMs: 20,
      },
    ],
    mirrorRetryable: 0,
    sourceError: null,
    adopted: {
      provider: "github",
      repository: "IvanLi-CN/style-playbook-skills",
      ref: "main",
      commit: "a".repeat(40),
      contentHash: "b".repeat(64),
      adoptedAt: now,
      checkedAt: now,
    },
    drift: { state: "none", candidateCommit: "a".repeat(40), checkedAt: now, message: null },
    ...overrides,
  };
}

function conflictResult(): PlaybookPublishResult {
  const conflict = {
    id: "topic:delivery|topic.md|body||9",
    key: "topic:delivery",
    kind: "topic",
    slug: "delivery",
    path: "skills/style-playbook/references/topics/delivery/TOPIC.md",
    target: "body" as const,
    field: null,
    section: "Definition",
    base: "可靠交付定义。",
    remote: "远端定义。",
    local: "本地定义。",
    baseLine: 9,
    remoteLine: 9,
    localLine: 9,
  };
  const item = {
    key: "topic:delivery",
    kind: "topic" as const,
    slug: "delivery",
    operation: "update" as const,
    status: "conflict" as const,
    baseHash: "hash-delivery",
    baseCommit: "commit-source",
    commit: null,
    hash: null,
    error: {
      code: "base-conflict" as const,
      message: "Playbook merge conflict",
      conflicts: [conflict],
    },
  };
  return {
    batchId: "batch-conflict",
    status: "conflict",
    commit: null,
    objects: [item],
    error: { code: "base-conflict", message: "Playbook merge conflict", conflicts: [conflict] },
  };
}

function playbookTab(overrides: Partial<PlaybookTab> = {}): PlaybookTab {
  return {
    id: "topic:delivery",
    key: "topic:delivery",
    kind: "topic",
    slug: "delivery",
    label: "topic:delivery",
    content: "---\nslug: delivery\n---\n\n正文",
    contentKind: "markdown",
    mode: "source",
    dirty: false,
    ...overrides,
  };
}

function workspaceProps(overrides: Partial<PlaybookWorkspaceProps> = {}): PlaybookWorkspaceProps {
  return {
    objects: [summary()],
    status: status(),
    detail: detail(),
    preview: preview(),
    tabs: [playbookTab()],
    activeTabId: "topic:delivery",
    setTabs: () => undefined,
    setActiveTabId: () => undefined,
    checkedKeys: ["topic:delivery"],
    previewMode: "public",
    loading: false,
    detailLoading: false,
    previewLoading: false,
    pending: false,
    error: null,
    publishResult: null,
    resolutions: {},
    onOpen: () => undefined,
    onToggleCheck: () => undefined,
    onContentChange: () => undefined,
    onModeChange: () => undefined,
    onPreviewModeChange: () => undefined,
    onSave: () => undefined,
    onMove: () => undefined,
    onDelete: () => undefined,
    onSaveRecord: () => undefined,
    onPublish: () => undefined,
    onResolve: () => undefined,
    onCreate: () => undefined,
    onWriteResource: () => undefined,
    onDeleteResource: () => undefined,
    onUploadAsset: async () => ({}),
    onRefresh: () => undefined,
    documentSearch: (tab) =>
      tab ? `/admin/playbook?key=${encodeURIComponent(tab.key)}` : "/admin/playbook",
    ...overrides,
  };
}

describe("PlaybookTree", () => {
  test("renders the shared file browser and expands object groups", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { getAllByText, getByText, queryAllByText } = render(
      <QueryClientProvider client={client}>
        <PlaybookTree
          objects={[
            summary({ draft: draft() }),
            summary({
              key: "policy:private-policy",
              kind: "policy",
              slug: "private-policy",
              visibility: "private",
              draft: null,
            }),
          ]}
          selectedKey="topic:delivery"
          onSelect={() => undefined}
          onRefresh={() => undefined}
        />
      </QueryClientProvider>
    );

    expect(getByText("文件浏览器")).toBeTruthy();
    expect(getAllByText("主题").length).toBeGreaterThan(0);
    expect(getAllByText("规则").length).toBeGreaterThan(0);

    const groupRow = () =>
      [...document.querySelectorAll("[data-tree-row]")].find((row) =>
        row.textContent?.includes("主题")
      );
    fireEvent.click(groupRow()!.querySelector("button")!);
    expect(getAllByText("delivery").length).toBeGreaterThan(0);
    expect(getAllByText("公开").length).toBeGreaterThan(0);
    fireEvent.click(groupRow()!.querySelector("button")!);
    expect(queryAllByText("delivery").length).toBe(0);
  });
});

describe("PlaybookWorkspace", () => {
  test("renders the empty state when no objects are available", () => {
    const consoleError = console.error;
    console.error = () => undefined;
    try {
      const { getAllByText, getByRole } = renderWithQuery(
        <PlaybookWorkspace {...workspaceProps({ objects: [], tabs: [], activeTabId: null })} />
      );
      expect(getAllByText("还没有可用的执念对象").length).toBeGreaterThan(0);
      expect(getByRole("button", { name: "面板" })).toBeTruthy();
    } finally {
      console.error = consoleError;
    }
  });

  test("surfaces the missing adopted version in the status panel", () => {
    const consoleError = console.error;
    console.error = () => undefined;
    try {
      const payload: PlaybookStatusResult = {
        ...status(),
        adopted: null,
        drift: { state: "unknown", candidateCommit: null, checkedAt: null, message: null },
      };
      const { getByText } = render(<PlaybookStatusPanel status={payload} />);
      expect(getByText(/尚未采用任何执念版本/)).toBeTruthy();
    } finally {
      console.error = consoleError;
    }
  });

  test("renders an error banner", () => {
    const { getByText } = renderWithQuery(
      <PlaybookWorkspace {...workspaceProps({ objects: [], error: "上游读取失败" })} />
    );
    expect(getByText("上游读取失败")).toBeTruthy();
  });

  test("renders the editor surface", () => {
    const { getAllByText, getByLabelText, getByTestId } = renderWithQuery(
      <PlaybookWorkspace {...workspaceProps({ publishResult: publishResult() })} />
    );
    expect(getByTestId("workspace-surface")).toBeTruthy();
    expect(getByLabelText("Markdown source editor")).toBeTruthy();
    expect(getAllByText("topic:delivery").length).toBeGreaterThan(0);
    expect(getAllByText("Source").length).toBe(1);
    expect(getAllByText("对照").length).toBe(1);
  });

  test("renders streamed source read progress", () => {
    const cases: Array<{ progress: PlaybookSourceProgress; label: string }> = [
      { progress: { phase: "revision" }, label: "正在解析源库修订…" },
      { progress: { phase: "tree" }, label: "正在读取源库目录…" },
      { progress: { phase: "files", done: 12, total: 63 }, label: "正在读取源库文件 12/63…" },
      { progress: { phase: "parse", done: 3, total: 5 }, label: "正在解析对象 3/5…" },
    ];
    for (const entry of cases) {
      const { getByText, unmount } = renderWithQuery(
        <PlaybookWorkspace {...workspaceProps({ sourceProgress: entry.progress })} />
      );
      expect(getByText(entry.label)).toBeTruthy();
      unmount();
    }

    const { container, unmount } = renderWithQuery(<PlaybookWorkspace {...workspaceProps()} />);
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("");
    unmount();
  });
});

describe("PlaybookObjectMetaPanel", () => {
  test("shows object identity, base identity, metadata, and resources", () => {
    const { getByText } = renderWithQuery(
      <PlaybookObjectMetaPanel
        detail={detail()}
        pending={false}
        onSaveRecord={() => undefined}
        onWriteResource={() => undefined}
        onDeleteResource={() => undefined}
      />
    );
    expect(getByText("topic:delivery")).toBeTruthy();
    expect(getByText(/base commit-source/)).toBeTruthy();
    expect(getByText("主题")).toBeTruthy();
    expect(getByText("assets/checklist.md")).toBeTruthy();
  });
});

describe("PlaybookProjectRecordPanel", () => {
  test("prefers the draft record and allows a new project draft", () => {
    const project = detail({
      kind: "project",
      key: "project:alpha",
      slug: "alpha",
      path: "skills/style-playbook/references/projects/alpha.md",
      source: {
        commit: "commit-source",
        frontmatter: { slug: "alpha" },
        body: "# Alpha",
        record: {
          slug: "alpha",
          project: "Alpha",
          description: "old",
          source: "https://example.com/alpha",
          catalog_visibility: "public",
          source_visibility: "public",
          stack: {},
        },
        files: [],
        resources: [],
      },
      draftFiles: [
        {
          path: "skills/style-playbook/references/data/projects/alpha.json",
          size: 10,
          sha256: "sha",
          text: JSON.stringify({
            slug: "alpha",
            project: "Alpha",
            description: "draft",
            source: "https://example.com/alpha",
            catalog_visibility: "private",
            source_visibility: "public",
            stack: { runtime: "Bun" },
          }),
          base64: null,
        },
      ],
    });
    const { getByLabelText, getByText } = renderWithQuery(
      <PlaybookProjectRecordPanel detail={project} pending={false} onSave={() => undefined} />
    );
    expect((getByLabelText("项目记录简介") as HTMLInputElement).value).toBe("draft");
    expect(getByText("项目记录")).toBeTruthy();
  });

  test("does not invent visibility for a record that omits it", () => {
    const project = detail({
      kind: "project",
      key: "project:alpha",
      slug: "alpha",
      path: "skills/style-playbook/references/projects/alpha.md",
      source: {
        commit: "commit-source",
        frontmatter: { slug: "alpha" },
        body: "# Alpha",
        record: null,
        files: [],
        resources: [],
      },
    });
    const saved: Array<Record<string, unknown>> = [];
    const { getByText, getByLabelText } = renderWithQuery(
      <PlaybookProjectRecordPanel
        detail={project}
        pending={false}
        onSave={(record) => saved.push(record)}
      />
    );
    fireEvent.click(getByText("保存项目记录"));
    expect(saved).toEqual([]);
    expect(getByText("目录可见性与来源可见性必须显式选择")).toBeTruthy();
    expect(getByLabelText("项目记录项目名")).toBeTruthy();
  });
});

describe("PlaybookPreviewPanel", () => {
  test("hides private objects from the public projection but not from the full snapshot", () => {
    const { getByText, rerender } = render(
      <PlaybookPreviewPanel
        preview={preview()}
        mode="public"
        loading={false}
        onModeChange={() => undefined}
      />
    );
    expect(getByText("该对象不在当前公共投影中（私有或尚未发布）。")).toBeTruthy();

    rerender(
      <PlaybookPreviewPanel
        preview={preview()}
        mode="full"
        loading={false}
        onModeChange={() => undefined}
      />
    );
    expect(getByText("Private Policy")).toBeTruthy();
    expect(getByText("Internal instructions.")).toBeTruthy();
  });

  test("renders draft markdown only in the draft view", () => {
    const { getByText, rerender } = render(
      <PlaybookPreviewPanel
        preview={preview({
          draft: {
            title: "Private Policy",
            markdown: "# 草稿正文",
            visibility: "private",
            updatedAt: now,
          },
        })}
        mode="public"
        loading={false}
        onModeChange={() => undefined}
      />
    );
    expect(() => getByText("# 草稿正文")).toThrow();

    rerender(
      <PlaybookPreviewPanel
        preview={preview({
          draft: {
            title: "Private Policy",
            markdown: "# 草稿正文",
            visibility: "private",
            updatedAt: now,
          },
        })}
        mode="draft"
        loading={false}
        onModeChange={() => undefined}
      />
    );
    expect(getByText("# 草稿正文")).toBeTruthy();
  });
});

describe("PlaybookBatchPanel and status", () => {
  test("renders batch identity and per-object results", () => {
    const { getAllByText, getByText } = render(
      <PlaybookBatchPanel
        checkedKeys={[]}
        publishing={false}
        result={publishResult()}
        resolutions={{}}
        onPublish={() => undefined}
        onResolve={() => undefined}
      />
    );
    expect(getByText("batch-123")).toBeTruthy();
    expect(getAllByText("commit-456").length).toBeGreaterThan(0);
    expect(getAllByText("topic:delivery").length).toBeGreaterThan(0);
    expect(getByText("已推送")).toBeTruthy();
  });

  test("shows structured conflicts and resolves them before republishing", () => {
    const onResolve = mock(() => undefined);
    const onPublish = mock(() => undefined);
    const { getByTestId, getByText, getByRole } = render(
      <PlaybookBatchPanel
        checkedKeys={["topic:delivery"]}
        publishing={false}
        result={conflictResult()}
        resolutions={{}}
        onPublish={onPublish}
        onResolve={onResolve}
      />
    );
    expect(getByTestId("playbook-conflicts")).toBeTruthy();
    expect(getByText("Definition")).toBeTruthy();
    expect(getByText("本地定义。")).toBeTruthy();
    expect(getByText("远端定义。")).toBeTruthy();
    fireEvent.click(getByRole("button", { name: "远端" }));
    expect(onResolve).toHaveBeenCalledWith("topic:delivery|topic.md|body||9", "remote");
    fireEvent.click(getByText("按选择重新发布"));
    expect(onPublish).toHaveBeenCalled();
  });

  test("renders drafts, batches, and audits from the status payload", () => {
    const { getByText } = render(<PlaybookStatusPanel status={status()} />);
    expect(getByText("修改")).toBeTruthy();
    expect(getByText("batch-123")).toBeTruthy();
    expect(getByText("发布")).toBeTruthy();
    expect(getByText("已采用版本")).toBeTruthy();
  });

  test("shows upstream drift without replacing the adopted identity", () => {
    const drifted: PlaybookStatusResult = {
      ...status(),
      drift: {
        state: "stale",
        candidateCommit: "d".repeat(40),
        checkedAt: now,
        message: null,
      },
    };
    const { getByText } = render(<PlaybookStatusPanel status={drifted} />);
    expect(getByText("已采用版本")).toBeTruthy();
    expect(getByText(/IvanLi-CN\/style-playbook-skills@aaaaaaaa/)).toBeTruthy();
    expect(getByText(/dddddddd/)).toBeTruthy();
    expect(getByText(/最近检查/)).toBeTruthy();
    expect(getByText(/已采用内容未改变/)).toBeTruthy();
  });

  test("shows when the last check could not determine upstream", () => {
    const payload: PlaybookStatusResult = {
      ...status(),
      drift: { state: "unknown", candidateCommit: null, checkedAt: now, message: null },
    };
    const { getByText } = render(<PlaybookStatusPanel status={payload} />);
    expect(getByText(/未能确定上游版本/)).toBeTruthy();
  });

  test("does not claim a missing adopted version before status loads", () => {
    const { queryByText } = render(<PlaybookStatusPanel status={null} />);
    expect(queryByText(/尚未采用任何执念版本/)).toBeNull();
  });

  test("translates the unconfigured source error", () => {
    const { getByText, queryByText } = render(
      <PlaybookStatusPanel
        status={status({ sourceError: "STYLE_PLAYBOOK_GITHUB_TOKEN is not configured" })}
      />
    );
    expect(getByText(/尚未配置执念源库凭据/)).toBeTruthy();
    expect(queryByText("STYLE_PLAYBOOK_GITHUB_TOKEN is not configured")).toBeNull();
  });
});
