import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ContentTaskProgress } from "@/lib/admin-api-client";
import { ContentTaskProgressCard } from "./content-task-progress";

const baseTask: ContentTaskProgress["task"] = {
  id: "story-task",
  kind: "sync",
  source: "content-repo",
  operation: "push",
  origin: "manual",
  status: "running",
  phase: "uploading",
  total: 3,
  processed: 2,
  failed: 0,
  skipped: 0,
  blocked: 0,
  conflicts: 0,
  mediaTotal: 4,
  mediaProcessed: 2,
  mediaFailed: 0,
  currentPath: "blog/content-repo-sync.md",
  percent: 67,
  startedAt: Date.UTC(2026, 10, 24, 9, 0, 0),
  finishedAt: null,
  cancelRequested: false,
  error: null,
};

const running: ContentTaskProgress = {
  task: baseTask,
  items: [
    {
      path: "blog/content-repo-sync.md",
      contentId: "post-1",
      kind: "post",
      status: "running",
      reason: null,
      error: null,
      mediaTotal: 2,
      mediaProcessed: 1,
      mediaFailed: 0,
      retryable: false,
      updatedAt: baseTask.startedAt + 30_000,
    },
    {
      path: "blog/merge-demo.md",
      contentId: "post-2",
      kind: "post",
      status: "skipped",
      reason: "attachment-changed",
      error: null,
      mediaTotal: 1,
      mediaProcessed: 0,
      mediaFailed: 0,
      retryable: true,
      updatedAt: baseTask.startedAt + 20_000,
    },
    {
      path: "blog/repo-batch.md",
      contentId: "post-3",
      kind: "post",
      status: "success",
      reason: null,
      error: null,
      mediaTotal: 1,
      mediaProcessed: 1,
      mediaFailed: 0,
      retryable: false,
      updatedAt: baseTask.startedAt + 10_000,
    },
  ],
  result: null,
};

const partial: ContentTaskProgress = {
  task: {
    ...baseTask,
    status: "failed",
    phase: "failed",
    total: 4,
    processed: 3,
    failed: 1,
    skipped: 1,
    percent: 100,
    finishedAt: baseTask.startedAt + 90_000,
    error: "GitHub 请求失败 (403)",
  },
  items: [
    ...running.items,
    {
      path: "blog/remote-only.md",
      contentId: "post-3",
      kind: "post",
      status: "failed",
      reason: null,
      error: "认证失败：令牌没有该仓库写权限（模拟）",
      mediaTotal: 0,
      mediaProcessed: 0,
      mediaFailed: 0,
      retryable: true,
      updatedAt: baseTask.startedAt + 90_000,
    },
  ],
  result: { outcome: "failed", counts: { success: 1, failed: 1, skipped: 1 } },
};

const complete: ContentTaskProgress = {
  task: {
    ...baseTask,
    status: "success",
    phase: "success",
    processed: 3,
    mediaProcessed: 4,
    percent: 100,
    finishedAt: baseTask.startedAt + 60_000,
    currentPath: null,
  },
  items: running.items.map((item) => ({
    ...item,
    status: "success",
    mediaProcessed: item.mediaTotal,
  })),
  result: {
    outcome: "pushed",
    commit: "0f1e2d3c4b5a69788796a5b4c3d2e1f001122334",
    repository: "IvanLi-CN/blog-contents",
  },
};

const legacy: ContentTaskProgress = {
  task: {
    ...baseTask,
    status: "success",
    phase: "success",
    total: 12,
    processed: 0,
    percent: 100,
    currentPath: null,
    finishedAt: baseTask.startedAt + 60_000,
  },
  items: [],
  result: null,
};

const longList: ContentTaskProgress = {
  task: {
    ...baseTask,
    total: 14,
    processed: 3,
    percent: 21,
    mediaTotal: 14,
    mediaProcessed: 3,
    currentPath: "blog/long-list-03.md",
  },
  items: Array.from({ length: 14 }, (_, index) => ({
    path: `blog/long-list-${String(index).padStart(2, "0")}.md`,
    contentId: `post-long-${index}`,
    kind: "post" as const,
    status:
      index < 3 ? ("success" as const) : index === 3 ? ("running" as const) : ("pending" as const),
    reason: null,
    error: null,
    mediaTotal: 1,
    mediaProcessed: index < 3 ? 1 : 0,
    mediaFailed: 0,
    retryable: false,
    updatedAt: baseTask.startedAt,
  })),
  result: null,
};

const meta = {
  title: "Admin/Content Task Progress",
  component: ContentTaskProgressCard,
  tags: ["autodocs"],
  decorators: [
    (Story) => (
      <div
        data-visual-evidence-surface
        className="box-border inline-block bg-background p-6 text-foreground"
      >
        <div data-visual-evidence-target className="max-w-3xl">
          <Story />
        </div>
      </div>
    ),
  ],
  args: {
    progress: running,
    repository: "IvanLi-CN/blog-contents",
    onCancel: () => undefined,
    onRetry: () => undefined,
  },
} satisfies Meta<typeof ContentTaskProgressCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Running: Story = {};
/** The same panel inside the content-repository card, without Card chrome. */
export const Embedded: Story = { args: { embedded: true } };
/** A long attempt set inside the repository card: ten rows visible, the rest scrolls. */
export const LongList: Story = { args: { progress: longList, embedded: true } };
export const PartialFailure: Story = { args: { progress: partial } };
export const Complete: Story = { args: { progress: complete } };
export const Legacy: Story = { args: { progress: legacy } };
