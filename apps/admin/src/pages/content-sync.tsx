import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  BookOpen,
  ChevronDown,
  Download,
  GitMerge,
  PauseCircle,
  PlayCircle,
  RefreshCcw,
  Sparkles,
  Upload,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  adminApi,
  type ContentTaskSummary,
  type PlaybookContentSyncStatus,
  type PlaybookSyncState,
  type UnifiedContentSyncStatus,
  type VectorizationStats,
} from "@/lib/admin-api-client";
import { CONTENT_REPO_MAX_BATCH_CONTENTS } from "@/lib/content-repo/config";
import {
  ContentTaskProgressCard,
  contentTaskOperationLabel,
  contentTaskPhaseLabel,
  contentTaskStatusLabel,
  contentTaskStatusTone,
  githubCommitUrl,
  isContentTaskActive,
  readTaskResult,
  shortSha,
  useContentRepoTaskMonitor,
} from "~/components/content-task-progress";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Disclosure,
  Select,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui";
import { formatCount, formatDateTime, getErrorMessage, PageHeader } from "~/pages/helpers";

function compactEdition(value?: string | null) {
  if (!value) return "-";
  return value.length > 24 ? `${value.slice(0, 12)}…${value.slice(-8)}` : value;
}

type PlaybookSnapshotView = {
  edition?: string | null;
  editionDigest?: string | null;
  contentHash?: string | null;
  repository?: string | null;
  ref?: string | null;
  commit?: string | null;
  generatedAt?: string | null;
  source?: { releaseId?: string | null; tag?: string | null } | null;
};

export type PlaybookStatusView = {
  adopted: boolean;
  state?: PlaybookSyncState;
  sourceStatus?: string | null;
  repository?: string | null;
  ref?: string | null;
  adoptedAt?: number | null;
  current?: PlaybookSnapshotView | null;
  previous?: PlaybookSnapshotView | null;
  lexical?: { status: string; count: number };
  semantic?: { status: string; lastError?: string | null };
  lastCheckAt?: number | null;
  lastSuccessAt?: number | null;
};

type PlaybookTaskView = UnifiedContentSyncStatus["tasks"]["items"][number];

const PLAYBOOK_STATE_LABELS: Record<PlaybookSyncState, string> = {
  unconfigured: "未配置",
  current: "当前",
  checking: "检查中",
  stale: "过时",
  failed: "失败",
  invalid: "无效快照",
  unavailable: "不可用",
};

function playbookStateTone(state?: PlaybookSyncState) {
  if (state === "current") return "success" as const;
  if (state === "checking" || state === "stale") return "warning" as const;
  if (state === "failed" || state === "invalid") return "danger" as const;
  return "outline" as const;
}

function taskTone(status?: string) {
  if (status === "failed") return "danger" as const;
  if (status === "running" || status === "queued") return "warning" as const;
  if (status === "success" || status === "unchanged") return "success" as const;
  return "outline" as const;
}

function displayValue(value?: string | null) {
  return value || "不可用";
}

function displayMetric(value?: number | null) {
  return value === undefined || value === null ? "—" : formatCount(value);
}

/** A terminal failure the browser has not shown yet reopens the task panel. */
const CONTENT_TASK_FAILURE_SEEN_KEY = "admin-content-task-failure-seen";
const CONTENT_TASK_TERMINAL_STATUSES: Record<string, true> = {
  success: true,
  unchanged: true,
  failed: true,
  cancelled: true,
  interrupted: true,
};
const CONTENT_TASK_ACTION_COOLDOWN_MS = 1500;

/**
 * A short lock after a task transition or action keeps the one-second task poll
 * from exposing a stale idle state that allows a second start or cancel click.
 */
export function useActionCooldown(durationMs: number) {
  const [coolingDown, setCoolingDown] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const restart = useCallback(() => {
    setCoolingDown(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCoolingDown(false), durationMs);
  }, [durationMs]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    []
  );
  return { coolingDown, restart };
}

export function readSeenFailureTaskId() {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(CONTENT_TASK_FAILURE_SEEN_KEY);
  } catch {
    return null;
  }
}

export function rememberFailureTaskId(taskId: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CONTENT_TASK_FAILURE_SEEN_KEY, taskId);
  } catch {
    // A blocked storage write must not break the task panel.
  }
}

/**
 * The action that started the running task becomes its cancel button; every
 * other action keeps its label and stays disabled by the caller.
 */
function RepoActionSlot({
  operation,
  task,
  cancelling,
  coolingDown,
  onCancel,
  children,
}: {
  operation: "push" | "pull" | "merge";
  task: ContentTaskSummary | null;
  cancelling: boolean;
  coolingDown: boolean;
  onCancel: (taskId: string) => void;
  children: ReactNode;
}) {
  if (task?.operation !== operation) return <>{children}</>;
  return (
    <Button
      size="sm"
      variant="destructive"
      disabled={cancelling || coolingDown || task.cancelRequested}
      onClick={() => onCancel(task.id)}
      data-testid="content-task-cancel"
    >
      <PauseCircle className="size-4" />
      {task.cancelRequested ? "取消中" : "取消任务"}
    </Button>
  );
}

/**
 * The task panel opens while a task runs and folds once it finishes, except for
 * a failure the browser has not shown yet: that one reopens on the next visit.
 * Callers invoke this only when the focused task id or status changed, so a
 * manual collapse survives polling within the same task.
 */
export function shouldOpenContentTaskPanel(input: {
  taskId: string;
  status: string;
  previous: { id: string; status: string } | null;
  seenFailureTaskId: string | null;
}) {
  const terminal = CONTENT_TASK_TERMINAL_STATUSES[input.status] === true;
  const failure = input.status === "failed" || input.status === "interrupted";
  if (input.previous?.id !== input.taskId)
    return !terminal || (failure && input.seenFailureTaskId !== input.taskId);
  return !terminal || failure;
}

/** A failure is remembered only once its panel was actually on screen. */
export function shouldRememberFailureTask(input: {
  status: string;
  panelOpen: boolean;
  configured: boolean;
  alreadySeen: boolean;
}) {
  if (!input.panelOpen || !input.configured) return false;
  if (input.status !== "failed" && input.status !== "interrupted") return false;
  return !input.alreadySeen;
}

/** Writes the failure marker only while its panel is on screen. */
export function useFailureMemory(input: {
  taskId: string | null;
  status: string | null;
  panelOpen: boolean;
  configured: boolean;
}) {
  const { taskId, status, panelOpen, configured } = input;
  useEffect(() => {
    if (!taskId || !status) return;
    const shouldRemember = shouldRememberFailureTask({
      status,
      panelOpen,
      configured,
      alreadySeen: readSeenFailureTaskId() === taskId,
    });
    if (!shouldRemember) return;
    rememberFailureTaskId(taskId);
  }, [taskId, status, panelOpen, configured]);
}

export function PlaybookSyncStatusDetails({
  playbook,
  task,
  rag,
}: {
  playbook: PlaybookStatusView;
  task?: PlaybookTaskView;
  rag?: UnifiedContentSyncStatus["rag"];
}) {
  const state = playbook.state ?? "unavailable";
  const current = playbook.current;
  const previous = playbook.previous;
  const ragSource = rag?.bySource.find((row) => row.source === "playbook");
  const ragContents = ragSource?.contents;

  return (
    <div className="space-y-5" data-testid="playbook-sync-status">
      <div className="flex flex-col gap-4 border-b border-border/50 pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">Playbook 同步状态</span>
            <Badge tone={playbookStateTone(state)}>{PLAYBOOK_STATE_LABELS[state]}</Badge>
            <Badge tone={playbook.adopted ? "success" : "outline"}>
              {playbook.adopted ? "内容已采用" : "内容未采用"}
            </Badge>
          </div>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">来源状态</dt>
              <dd className="mt-1 font-medium text-foreground">
                {displayValue(playbook.sourceStatus)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">词法索引</dt>
              <dd className="mt-1 font-medium text-foreground">
                {playbook.lexical
                  ? `${playbook.lexical.status} · ${formatCount(playbook.lexical.count)} 项`
                  : "不可用"}
              </dd>
            </div>
          </dl>
        </div>
        <dl className="grid shrink-0 gap-1 text-left text-xs text-muted-foreground sm:text-right">
          <div>
            <dt className="inline">最近检查：</dt>{" "}
            <dd className="inline">{formatDateTime(playbook.lastCheckAt)}</dd>
          </div>
          <div>
            <dt className="inline">最近成功：</dt>{" "}
            <dd className="inline">{formatDateTime(playbook.lastSuccessAt)}</dd>
          </div>
        </dl>
      </div>

      <section className="space-y-3" data-testid="playbook-source-identity">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h4 className="text-sm font-medium">来源身份</h4>
          <p className="text-xs text-muted-foreground">固定到同一 GitHub commit</p>
        </div>
        <dl className="grid min-w-0 gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">仓库</dt>
            <dd className="mt-1 break-words font-mono text-xs font-medium text-foreground">
              {displayValue(playbook.repository)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Ref</dt>
            <dd className="mt-1 break-words font-mono text-xs font-medium text-foreground">
              {displayValue(playbook.ref)}
            </dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-xs text-muted-foreground">当前 commit</dt>
            <dd className="mt-1 min-w-0 rounded-lg bg-background/45 px-3 py-2 font-mono text-xs font-medium leading-5 text-foreground break-all">
              {displayValue(current?.commit)}
            </dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-xs text-muted-foreground">当前 content hash</dt>
            <dd className="mt-1 min-w-0 rounded-lg bg-background/45 px-3 py-2 font-mono text-xs font-medium leading-5 text-foreground break-all">
              {displayValue(current?.contentHash ?? current?.editionDigest)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Release / tag</dt>
            <dd className="mt-1 break-words font-medium text-foreground">
              {displayValue(current?.source?.releaseId)} / {displayValue(current?.source?.tag)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">采用时间</dt>
            <dd className="mt-1 font-medium text-foreground">
              {formatDateTime(playbook.adoptedAt)}
            </dd>
          </div>
        </dl>
      </section>

      <section
        className="space-y-3 border-t border-border/50 pt-4"
        aria-labelledby="playbook-snapshots-heading"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h4 id="playbook-snapshots-heading" className="text-sm font-medium">
            快照对比
          </h4>
          <p className="text-xs text-muted-foreground">用于确认当前采用内容与上一版来源</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 sm:divide-x sm:divide-border/50">
          {(
            [
              ["当前快照", current],
              ["上一快照", previous],
            ] as const
          ).map(([label, snapshot], index) => (
            <div className={`min-w-0 ${index === 1 ? "sm:pl-4" : "sm:pr-4"}`} key={label}>
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="mt-1 break-all font-mono text-xs font-medium leading-5 text-foreground">
                {displayValue(snapshot?.editionDigest ?? snapshot?.contentHash)}
              </p>
              <dl className="mt-2 grid gap-x-3 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="inline">commit：</dt>
                  <dd className="inline break-all font-mono">{displayValue(snapshot?.commit)}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="inline">ref：</dt>
                  <dd className="inline break-words font-mono">{displayValue(snapshot?.ref)}</dd>
                </div>
              </dl>
            </div>
          ))}
        </div>
      </section>

      <section
        className="space-y-3 border-t border-border/50 pt-4"
        aria-labelledby="playbook-semantic-heading"
        data-testid="playbook-semantic-projection"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="playbook-semantic-heading" className="text-sm font-medium">
            语义投影
          </h4>
          <Badge tone={taskTone(playbook.semantic?.status)}>
            {displayValue(playbook.semantic?.status)}
          </Badge>
        </div>
        <p className="break-words text-sm text-foreground">
          模型：<span className="font-medium">{displayValue(rag?.identity.model)}</span>
        </p>
        <dl className="grid grid-cols-3 gap-3 border-t border-border/50 pt-3 text-sm">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">ready</dt>
            <dd className="mt-1 font-semibold tabular-nums">
              {displayMetric(ragContents?.indexed)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">pending</dt>
            <dd className="mt-1 font-semibold tabular-nums">
              {displayMetric(ragContents?.unindexed)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">failed</dt>
            <dd className="mt-1 font-semibold tabular-nums">
              {displayMetric(ragContents?.failed)}
            </dd>
          </div>
        </dl>
        {playbook.semantic?.lastError && (
          <p className="break-words text-sm text-destructive">{playbook.semantic.lastError}</p>
        )}
      </section>

      {task && (
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border/50 pt-4 text-sm"
          data-testid="playbook-sync-task"
        >
          <span className="font-medium">最近同步任务</span>
          <Badge tone={taskTone(task.status)}>{task.status}</Badge>
          <span className="text-muted-foreground">
            {task.phase} · {task.processed}/{task.total} · 失败 {task.failed}
          </span>
          {task.error && <span className="break-words text-destructive">{task.error}</span>}
        </div>
      )}
    </div>
  );
}

export function PlaybookStatusDetails({ playbook }: { playbook: PlaybookContentSyncStatus }) {
  return (
    <dl className="grid min-w-0 gap-x-5 gap-y-3 text-sm text-muted-foreground sm:grid-cols-2">
      <div className="min-w-0 space-y-1">
        <dt className="text-xs">内容采用</dt>
        <dd className="font-medium text-foreground">{playbook.adopted ? "已采用" : "未采用"}</dd>
      </div>
      <div className="min-w-0 space-y-1">
        <dt className="text-xs">词法索引</dt>
        <dd className="font-medium text-foreground">
          {playbook.lexical.status} · {formatCount(playbook.lexical.count)} 项
        </dd>
      </div>
      <div className="min-w-0 space-y-1">
        <dt className="text-xs">语义投影</dt>
        <dd className="flex flex-wrap gap-x-2 gap-y-1 font-medium text-foreground">
          <span>{formatCount(playbook.semantic.ready)} ready</span>
          <span>{formatCount(playbook.semantic.pending)} pending</span>
          <span>{formatCount(playbook.semantic.failed)} failed</span>
        </dd>
      </div>
      <div className="min-w-0 space-y-1">
        <dt className="text-xs">模型</dt>
        <dd className="truncate font-medium text-foreground" title={playbook.semantic.model}>
          {playbook.semantic.model}
        </dd>
      </div>
      <div className="min-w-0 space-y-1 sm:col-span-2">
        <dt className="text-xs">当前 edition</dt>
        <dd
          className="truncate font-mono text-xs font-medium text-foreground"
          title={playbook.current?.edition ?? undefined}
        >
          {compactEdition(playbook.current?.edition)}
        </dd>
      </div>
      <div className="min-w-0 space-y-1 sm:col-span-2">
        <dt className="text-xs">历史</dt>
        <dd className="font-medium text-foreground">
          {formatCount(playbook.editions.length)} 个已知 edition ·{" "}
          {formatCount(playbook.history.length)} 条记录
        </dd>
      </div>
    </dl>
  );
}

export function ContentSyncActions({
  busy,
  syncing,
  playbookSyncing,
  vectorizing,
  cancelling,
  onSync,
  onPlaybookSync,
  onVectorize,
  onCancel,
}: {
  busy: boolean;
  syncing: boolean;
  playbookSyncing: boolean;
  vectorizing: boolean;
  cancelling: boolean;
  onSync: () => void;
  onPlaybookSync: () => void;
  onVectorize: () => void;
  onCancel: () => void;
}) {
  return (
    <>
      <Button variant="outline" onClick={onSync} disabled={busy}>
        {syncing ? <Spinner /> : <PlayCircle className="size-4" />}
        触发同步
      </Button>
      <Button variant="outline" onClick={onPlaybookSync} disabled={busy}>
        {playbookSyncing ? <Spinner /> : <BookOpen className="size-4" />}
        刷新 Playbook
      </Button>
      <Button variant="secondary" onClick={onVectorize} disabled={busy}>
        {vectorizing ? <Spinner /> : <Sparkles className="size-4" />}
        全量向量化
      </Button>
      <Button variant="destructive" onClick={onCancel} disabled={busy}>
        {cancelling ? <Spinner /> : <PauseCircle className="size-4" />}
        取消
      </Button>
    </>
  );
}

export function RagCoverageGrid({
  stats,
  available = true,
}: {
  stats: UnifiedContentSyncStatus["rag"]["contents"];
  available?: boolean;
}) {
  const metrics = [
    ["总量", stats.total],
    ["已索引", available ? stats.indexed : null],
    ["未索引", available ? stats.unindexed : null],
    ["过时", available ? stats.outdated : null],
    ["失败", available ? stats.failed : null],
    [
      "覆盖率",
      available && stats.coverage !== null ? `${(stats.coverage * 100).toFixed(1)}%` : null,
    ],
  ] as const;
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="rag-coverage">
      {metrics.map(([label, value]) => (
        <div className="min-w-0 rounded-2xl bg-muted/46 p-3" key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums">
            {value === null ? "—" : typeof value === "number" ? formatCount(value) : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ContentSyncPage() {
  const queryClient = useQueryClient();
  const [source, setSource] = useState<"all" | "blog" | "playbook">("all");
  const [edition, setEdition] = useState<"current" | "previous">("current");
  const statusQuery = useQuery({
    queryKey: ["content-sync", source, edition],
    queryFn: () => adminApi.getContentSyncStatus({ source, edition }),
    refetchInterval: 5000,
  });
  const logsQuery = useQuery({
    queryKey: ["content-sync", "logs"],
    queryFn: () => adminApi.getContentSyncLogs({ limit: 20 }),
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["content-sync"] });
  };
  const sync = useMutation({
    mutationFn: (target: "local" | "playbook") => adminApi.triggerContentSync({ source: target }),
    onSuccess: refresh,
  });
  const index = useMutation({
    mutationFn: (mode: "repair" | "rebuild") => adminApi.triggerRagIndex(source, mode),
    onSuccess: refresh,
  });
  const cancel = useMutation({ mutationFn: adminApi.cancelContentTask, onSuccess: refresh });
  const repo = useContentRepoTaskMonitor();
  const focusTask = repo.progress?.task ?? null;
  const runningTask = focusTask && isContentTaskActive(focusTask) ? focusTask : null;
  const { coolingDown, restart: restartCooldown } = useActionCooldown(
    CONTENT_TASK_ACTION_COOLDOWN_MS
  );
  const [taskPanelOpen, setTaskPanelOpen] = useState(true);
  const taskLifecycle = useRef<{ id: string; status: string } | null>(null);
  const [pushConfirmOpen, setPushConfirmOpen] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<"all" | "content-repo" | "sync">("all");
  const refreshRepo = async () => {
    await queryClient.invalidateQueries({ queryKey: ["content-repo"] });
  };
  const repoAction = useMutation({
    mutationFn: (operation: "push" | "pull" | "merge") =>
      operation === "push"
        ? adminApi.pushContentRepo({ all: true })
        : operation === "pull"
          ? adminApi.pullContentRepo()
          : adminApi.mergeContentRepo(),
    onSuccess: async (result) => {
      restartCooldown();
      if (result.status === "started") await refreshRepo();
    },
  });
  const cancelRepo = useMutation({
    mutationFn: adminApi.cancelContentTask,
    onSuccess: async () => {
      restartCooldown();
      await refreshRepo();
    },
  });
  const retryRepo = useMutation({
    mutationFn: adminApi.retryContentRepoTask,
    onSuccess: async () => {
      restartCooldown();
      await refreshRepo();
    },
  });
  // A running task opens the panel; a finished one folds unless it is a failure
  // the browser has not shown yet. Manual collapse survives polling within the
  // same task id, so only a task id or status change moves the panel here.
  useEffect(() => {
    if (!focusTask) return;
    const previous = taskLifecycle.current;
    taskLifecycle.current = { id: focusTask.id, status: focusTask.status };
    if (previous?.id === focusTask.id && previous.status === focusTask.status) return;
    if (previous) restartCooldown();
    setTaskPanelOpen(
      shouldOpenContentTaskPanel({
        taskId: focusTask.id,
        status: focusTask.status,
        previous,
        seenFailureTaskId: readSeenFailureTaskId(),
      })
    );
  }, [focusTask, restartCooldown]);

  const data = statusQuery.data;
  const repoStatus = useQuery({
    queryKey: ["content-repo", "status"],
    queryFn: adminApi.getContentRepoStatus,
  });
  const repoConfigured = repoStatus.data?.configured === true;
  // Only a panel that is actually on screen counts as showing the failure:
  // the card, and with it the panel, disappears when the status query fails.
  useFailureMemory({
    taskId: focusTask?.id ?? null,
    status: focusTask?.status ?? null,
    panelOpen: taskPanelOpen,
    configured: repoConfigured,
  });
  const repoCheck = useQuery({
    queryKey: ["content-repo", "check"],
    queryFn: adminApi.checkContentRepo,
  });
  const repoCounts = repoCheck.data?.counts ?? {};
  const focusResult = repo.progress ? readTaskResult(repo.progress.result) : null;
  const focusCommit = focusResult?.commit ?? focusResult?.commits?.at(-1) ?? null;
  const focusCommitUrl = focusCommit
    ? githubCommitUrl(repoStatus.data?.repository, focusCommit)
    : null;
  const repoPending =
    (repoCounts["merge-conflict"] ?? 0) +
    (repoCounts["to-pull"] ?? 0) +
    (repoCounts["to-push"] ?? 0) +
    (repoCounts["remote-new"] ?? 0) +
    (repoCounts["remote-deleted"] ?? 0);
  const active = data?.tasks.items.filter((task) => task.finishedAt === null) ?? [];
  const latestPlaybookSync = data?.tasks.items.find(
    (task) => task.kind === "sync" && task.source === "playbook"
  );
  // The status payload pages tasks without a source filter, so content-repo
  // tasks are merged in from their own summary query before filtering here.
  const allHistoryTasks = [
    ...(data?.tasks.items ?? []),
    ...repo.tasks.filter(
      (task) => !(data?.tasks.items ?? []).some((existing) => existing.id === task.id)
    ),
  ].sort((left, right) => right.startedAt - left.startedAt);
  const historyTasks = allHistoryTasks.filter((task) =>
    historyFilter === "all"
      ? true
      : historyFilter === "content-repo"
        ? task.source === "content-repo"
        : task.source !== "content-repo"
  );
  const count = (value?: number | null) =>
    value === undefined || value === null ? "—" : formatCount(value);
  return (
    <div className="space-y-6">
      <PageHeader
        title="内容同步"
        description="内容同步面：内容源提供内容，内容仓库是数据库的对等副本；两者角色不同。"
        actions={
          <>
            <Button variant="outline" onClick={refresh}>
              <RefreshCcw className="size-4" />
              刷新
            </Button>
            <Button
              variant="outline"
              disabled={
                sync.isPending ||
                active.some((task) => task.kind === "sync" && task.source === "local")
              }
              onClick={() => sync.mutate("local")}
            >
              <PlayCircle className="size-4" />
              同步本地内容
            </Button>
            <Button
              variant="outline"
              disabled={
                sync.isPending ||
                active.some((task) => task.kind === "sync" && task.source === "playbook") ||
                data?.sources.find((item) => item.name === "playbook")?.enabled === false
              }
              onClick={() => sync.mutate("playbook")}
            >
              <BookOpen className="size-4" />
              刷新 Playbook
            </Button>
          </>
        }
      />
      <section className="space-y-1" data-testid="content-sync-surfaces">
        <h2 className="text-sm font-semibold text-foreground">内容同步面</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          内容源（本地内容、Style
          Playbook）提供可被数据库采用的内容。内容仓库不是内容源，而是数据库的对等副本：它承载双向差异与同步任务，不参与访客阅读、搜索或快照构建。
        </p>
      </section>
      {repoStatus.data?.configured ? (
        <Card data-testid="content-repo-quick-actions">
          <CardHeader>
            <CardTitle>内容仓库（对等副本）</CardTitle>
            <CardDescription>
              数据库的对等副本，不是内容源 · {repoStatus.data.repository ?? "-"} ·{" "}
              {repoStatus.data.ref ?? "-"} · 共 {repoPending} 个文件需要处理
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ["merge-conflict", "需要合并"],
                  ["to-pull", "待拉取"],
                  ["to-push", "待推送"],
                  ["remote-new", "远端新增"],
                  ["remote-deleted", "远端删除"],
                ] as const
              ).map(([state, label]) =>
                (repoCounts[state] ?? 0) > 0 ? (
                  <Badge key={state} tone={state === "merge-conflict" ? "danger" : "warning"}>
                    {label} {repoCounts[state]}
                  </Badge>
                ) : null
              )}
              {repoPending === 0 ? (
                <span className="text-sm text-muted-foreground">已一致</span>
              ) : null}
              <span className="flex-1" />
              <Button asChild variant="outline" size="sm">
                <Link to="/content-merge">打开差异与合并</Link>
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <RepoActionSlot
                operation="push"
                task={runningTask}
                cancelling={cancelRepo.isPending}
                coolingDown={coolingDown}
                onCancel={cancelRepo.mutate}
              >
                <Button
                  size="sm"
                  disabled={
                    repo.busy ||
                    repoAction.isPending ||
                    coolingDown ||
                    (repoCounts["to-push"] ?? 0) === 0
                  }
                  onClick={() => {
                    repoAction.reset();
                    setPushConfirmOpen(true);
                  }}
                  data-testid="content-repo-push-all"
                >
                  <Upload className="size-4" />
                  推送全部（{repoCounts["to-push"] ?? 0}）
                </Button>
              </RepoActionSlot>
              <RepoActionSlot
                operation="pull"
                task={runningTask}
                cancelling={cancelRepo.isPending}
                coolingDown={coolingDown}
                onCancel={cancelRepo.mutate}
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    repo.busy ||
                    repoAction.isPending ||
                    coolingDown ||
                    (repoCounts["to-pull"] ?? 0) === 0
                  }
                  onClick={() => repoAction.mutate("pull")}
                  data-testid="content-repo-pull-all"
                >
                  <Download className="size-4" />
                  拉取全部（{repoCounts["to-pull"] ?? 0}）
                </Button>
              </RepoActionSlot>
              <RepoActionSlot
                operation="merge"
                task={runningTask}
                cancelling={cancelRepo.isPending}
                coolingDown={coolingDown}
                onCancel={cancelRepo.mutate}
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    repo.busy ||
                    repoAction.isPending ||
                    coolingDown ||
                    (repoCounts["merge-conflict"] ?? 0) === 0
                  }
                  onClick={() => repoAction.mutate("merge")}
                  data-testid="content-repo-merge-all"
                >
                  <GitMerge className="size-4" />
                  合并全部（{repoCounts["merge-conflict"] ?? 0}）
                </Button>
              </RepoActionSlot>
              {focusTask ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={taskPanelOpen}
                  onClick={() => setTaskPanelOpen((current) => !current)}
                  data-testid="content-task-panel-toggle"
                >
                  <ChevronDown
                    className={`size-4 transition-transform ${taskPanelOpen ? "" : "-rotate-90"}`}
                  />
                  {taskPanelOpen ? "收起任务" : "查看任务"}
                </Button>
              ) : null}
              {repo.busy ? (
                <span className="text-xs text-muted-foreground">
                  内容仓库任务在途：同类操作需要等待其结束或取消。
                </span>
              ) : null}
              {!focusTask ? null : (
                <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <Badge tone={contentTaskStatusTone(focusTask.status)}>
                    {contentTaskStatusLabel(focusTask.status)}
                  </Badge>
                  {!taskPanelOpen && focusTask.status === "success" && focusCommit ? (
                    <>
                      <span>提交</span>
                      {focusCommitUrl ? (
                        <a
                          className="font-mono underline decoration-primary/40 underline-offset-2 hover:text-primary"
                          href={focusCommitUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          data-testid="content-task-panel-commit"
                        >
                          {shortSha(focusCommit)}
                        </a>
                      ) : (
                        <code className="font-mono">{shortSha(focusCommit)}</code>
                      )}
                    </>
                  ) : null}
                  {!taskPanelOpen &&
                  (focusTask.status === "failed" || focusTask.status === "interrupted") ? (
                    <span>展开查看失败原因</span>
                  ) : null}
                </span>
              )}
            </div>
            {repoAction.data && repoAction.data.status !== "started" ? (
              <Alert tone="warning">
                {repoAction.data.status === "busy"
                  ? "已有内容仓库任务在途，已附着到在途任务或等待其结束。"
                  : (repoAction.data.message ?? `未开始：${repoAction.data.status}`)}
              </Alert>
            ) : null}
            {repoAction.error && !(pushConfirmOpen && repoAction.variables === "push") ? (
              <Alert tone="danger">{getErrorMessage(repoAction.error)}</Alert>
            ) : null}
            {(cancelRepo.error || retryRepo.error) && (
              <Alert tone="danger">{getErrorMessage(cancelRepo.error ?? retryRepo.error)}</Alert>
            )}
            {repo.progress && taskPanelOpen ? (
              <ContentTaskProgressCard
                embedded
                key={repo.progress.task.id}
                progress={repo.progress}
                repository={repoStatus.data?.repository ?? null}
                retrying={retryRepo.isPending}
                onRetry={(taskId) => retryRepo.mutate(taskId)}
              />
            ) : null}
            {!repo.progress && repo.tasksLoading ? (
              <Alert>
                <Spinner /> 读取内容仓库任务…
              </Alert>
            ) : null}
            {!repo.progress && !repo.tasksLoading && repo.total === 0 ? (
              <div data-testid="content-task-empty">
                <Alert>
                  尚无内容仓库任务。推送、拉取与自动合并会创建持久任务；检查是只读的，不创建任务。
                </Alert>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
      <ConfirmDialog
        open={pushConfirmOpen}
        onOpenChange={setPushConfirmOpen}
        title="推送全部内容"
        description={`将按仓库路径稳定顺序分块，每批最多 ${CONTENT_REPO_MAX_BATCH_CONTENTS} 项；每个包含实际待推送内容的批次形成一个提交，提交数取决于待推送项落在哪些批次。当前有 ${repoCounts["to-push"] ?? 0} 项待推送。远端 ref 更新后不可回滚。`}
        error={repoAction.error ? getErrorMessage(repoAction.error) : undefined}
        confirmLabel="开始推送"
        confirmPending={repoAction.isPending}
        confirmPendingLabel="开始中"
        onConfirm={async () => {
          await repoAction.mutateAsync("push");
        }}
      />
      {repo.progressError ? (
        <Alert tone="danger">{getErrorMessage(repo.progressError)}</Alert>
      ) : null}
      {statusQuery.isLoading ? (
        <Alert>
          <Spinner /> 读取内容与索引状态…
        </Alert>
      ) : statusQuery.error ? (
        <Alert tone="danger">
          状态读取失败：{getErrorMessage(statusQuery.error)}。数值不可得，请重试刷新。
        </Alert>
      ) : null}
      {[
        { key: "sync", error: sync.error },
        { key: "index", error: index.error },
        { key: "cancel", error: cancel.error },
      ]
        .filter((item) => item.error)
        .map(({ key, error }) => (
          <Alert key={key} tone="danger">
            {getErrorMessage(error)}
          </Alert>
        ))}
      {sync.data?.queued && (
        <div data-testid="content-sync-queued">
          <Alert>同步任务已加入持久队列；当前状态会随任务进度刷新，页面无需等待请求完成。</Alert>
        </div>
      )}
      {index.data?.results
        .filter((result) => result.error)
        .map((result) => (
          <Alert key={result.source} tone="danger">
            {result.source}：{result.error}
          </Alert>
        ))}
      {data && !active.length ? <Alert>当前没有活跃任务；刷新只读取状态。</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          title="已注册源"
          value={count(data?.summary.registeredSources)}
          description="local 与 Playbook"
        />
        <MetricCard
          title="启用源"
          value={count(data?.summary.enabledSources)}
          description="实际同步配置；停用保留缓存"
        />
        <MetricCard
          title="总内容量"
          value={count(data?.summary.total)}
          description="当前采用的唯一内容，含本地 project"
        />
        <MetricCard
          title="累计同步"
          value={count(data?.summary.totalSyncs)}
          description={
            data?.summary.trackingSince
              ? `自 ${formatDateTime(data.summary.trackingSince)} 记录；此前未知`
              : "累计记录起点未知"
          }
        />
      </div>
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <Card data-testid="content-sources">
          <CardHeader>
            <CardTitle>内容源</CardTitle>
            <CardDescription>
              内容源提供内容，数据库采用后供阅读与搜索；内容仓库不在这一列。收录数量与 RAG
              总量不同，章节、资源和上一版不重复收录。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {data?.sources.map((item) => {
              const ragSource = data.rag.bySource.find(
                (row) => row.source === (item.name === "local" ? "blog" : "playbook")
              );
              return (
                <div key={item.name} className="min-w-0 space-y-3 rounded-2xl bg-muted/46 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium">{item.name}</span>
                    <Badge tone={item.enabled ? "success" : "outline"}>
                      {item.enabled ? "同步启用" : "同步停用"}
                    </Badge>
                  </div>
                  <div className="text-sm">
                    已收录 {count(item.total)} 项
                    {item.name === "playbook"
                      ? ` · ${data.playbook.adopted ? "内容已采用 · 词法就绪" : "未采用"}`
                      : ""}
                  </div>
                  {ragSource && source !== "all" && source === ragSource.source && (
                    <p className="text-sm text-muted-foreground">
                      本次 RAG 范围：{count(ragSource.contents.indexed)}/
                      {count(ragSource.contents.total)} 项完整索引
                    </p>
                  )}
                  {item.name === "playbook" ? (
                    <PlaybookSyncStatusDetails
                      playbook={data.playbook}
                      task={latestPlaybookSync}
                      rag={data.rag}
                    />
                  ) : (
                    <Disclosure className="text-sm text-muted-foreground" summary="身份与最近记录">
                      <dl className="mt-3 space-y-2">
                        <div>
                          <dt>最近检查</dt>
                          <dd>{formatDateTime(item.lastCheckAt)}</dd>
                        </div>
                        <div>
                          <dt>最近成功同步</dt>
                          <dd>{formatDateTime(item.lastSuccessAt)}</dd>
                        </div>
                      </dl>
                    </Disclosure>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>RAG 索引覆盖</CardTitle>
            <CardDescription>
              主卡按唯一公开内容；全部预期分块有效才算已索引。本地 project 不计入。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <fieldset aria-label="RAG 范围" className="flex flex-wrap gap-2">
                {(
                  [
                    ["all", "全部"],
                    ["blog", "博客"],
                    ["playbook", "Playbook"],
                  ] as const
                ).map(([value, label]) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant={source === value ? "default" : "outline"}
                    className="rounded-full!"
                    aria-pressed={source === value}
                    onClick={() => {
                      setSource(value);
                      setEdition("current");
                    }}
                  >
                    {label}
                  </Button>
                ))}
              </fieldset>
              {source === "playbook" && (
                <label
                  htmlFor="content-sync-playbook-edition"
                  className="flex items-center gap-2 text-sm"
                >
                  版本
                  <Select
                    id="content-sync-playbook-edition"
                    aria-label="Playbook 版本"
                    value={edition}
                    onValueChange={(value) => setEdition(value as typeof edition)}
                  >
                    <option value="current">当前版</option>
                    <option value="previous">上一版详情</option>
                  </Select>
                </label>
              )}
            </div>
            {data?.rag.reason && (
              <Alert tone="warning">
                {data.rag.reason === "embedding-unconfigured"
                  ? "Embedding 未配置；覆盖状态不可得。"
                  : data.rag.reason === "snapshot-unavailable"
                    ? "所选 Playbook 快照不可用。"
                    : "RAG 覆盖状态暂不可用，请稍后刷新。"}
              </Alert>
            )}
            {data?.rag.incompleteSources.length ? (
              <div data-testid="rag-incomplete">
                <Alert tone="warning">
                  RAG 覆盖不足：{data.rag.incompleteSources.join("、")} 尚未完成可用索引。
                </Alert>
              </div>
            ) : null}
            {data && (
              <>
                <RagCoverageGrid
                  stats={data.rag.contents}
                  available={data.rag.available && !data.rag.missingSources.length}
                />
                <Disclosure summary="分块与投影详情" className="text-sm">
                  <div className="mt-4 space-y-3">
                    <RagCoverageGrid
                      stats={data.rag.chunks}
                      available={data.rag.available && !data.rag.missingSources.length}
                    />
                    <dl className="space-y-2 text-muted-foreground">
                      <div>
                        <dt>模型</dt>
                        <dd className="break-all">{data.rag.identity.model || "未配置"}</dd>
                      </div>
                      <div>
                        <dt>配置指纹</dt>
                        <dd className="break-all font-mono text-xs">
                          {data.rag.identity.fingerprint}
                        </dd>
                      </div>
                      <div>
                        <dt>最近索引</dt>
                        <dd>{formatDateTime(data.rag.lastIndexedAt)}</dd>
                      </div>
                      <div>
                        <dt>绑定 edition</dt>
                        <dd className="break-all font-mono text-xs">
                          {data.rag.identity.playbook?.edition ?? "不适用"}
                        </dd>
                      </div>
                    </dl>
                    {data.rag.details
                      .filter((row) => row.error)
                      .map((row) => (
                        <p key={row.id} className="break-words text-destructive">
                          {row.slug}：{row.error}
                        </p>
                      ))}
                  </div>
                </Disclosure>
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={index.isPending || !data?.rag.available || edition === "previous"}
                onClick={() => index.mutate("repair")}
              >
                <Sparkles className="size-4" />
                补建缺失 / 过时 / 失败
              </Button>
              <Button
                variant="outline"
                disabled={index.isPending || !data?.rag.available || edition === "previous"}
                onClick={() => index.mutate("rebuild")}
              >
                重建所选来源全部分块
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              内容采用无需等待索引完成；补建保留有效分块。任务取消保留已成功部分。
            </p>
            {data && (
              <p className="text-xs text-muted-foreground">
                搜索策略状态：
                {data.policy.rag.available ? "RAG 可用" : (data.policy.rag.reason ?? "未知")}
              </p>
            )}
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>任务与历史</CardTitle>
          <CardDescription>
            持久来源任务；内容仓库的推送、拉取与自动合并按操作类型区分，RAG 准备单独记录。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <fieldset
            className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
            aria-label="任务筛选"
          >
            {(
              [
                ["all", "全部"],
                ["content-repo", "内容仓库"],
                ["sync", "内容源"],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                size="sm"
                variant={historyFilter === value ? "default" : "outline"}
                className="rounded-full!"
                aria-pressed={historyFilter === value}
                onClick={() => setHistoryFilter(value)}
                data-testid={`content-task-history-filter-${value}`}
              >
                {label}
              </Button>
            ))}
          </fieldset>
          {historyTasks.map((task) => {
            const repoTask = task.source === "content-repo";
            const historyOperation =
              task.operation &&
              (task.operation === "push" || task.operation === "pull" || task.operation === "merge")
                ? task.operation
                : null;
            return (
              <div
                key={task.id}
                className={`min-w-0 rounded-2xl p-4 ${
                  repoTask ? "bg-primary/8 ring-1 ring-primary/24" : "bg-muted/46"
                }`}
                data-testid="content-task-history-row"
                data-source={task.source}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-medium">
                      {repoTask
                        ? historyOperation
                          ? `内容仓库 · ${contentTaskOperationLabel(historyOperation)}`
                          : "内容仓库"
                        : `${task.source} · ${task.kind === "rag" ? "RAG 索引" : "内容同步"}`}
                    </span>
                    <Badge tone={contentTaskStatusTone(task.status)}>
                      {contentTaskStatusLabel(task.status)}
                    </Badge>
                    <span className="text-sm tabular-nums text-muted-foreground">
                      {contentTaskPhaseLabel(task.phase)} · {task.processed}/{task.total} · 失败{" "}
                      {task.failed}
                    </span>
                  </div>
                  {task.finishedAt === null && (
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={
                        (repoTask ? cancelRepo.isPending : cancel.isPending) || task.cancelRequested
                      }
                      onClick={() =>
                        repoTask ? cancelRepo.mutate(task.id) : cancel.mutate(task.id)
                      }
                    >
                      <PauseCircle className="size-4" />
                      {task.cancelRequested ? "取消中" : "取消此任务"}
                    </Button>
                  )}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {formatDateTime(task.startedAt)} · {task.origin}
                  {task.currentPath ? ` · ${task.currentPath}` : ""}
                </p>
                {task.error && <p className="mt-2 text-sm text-destructive">{task.error}</p>}
                <Disclosure className="mt-2 text-xs text-muted-foreground" summary="任务身份">
                  <p className="mt-2 break-all font-mono">{task.id}</p>
                </Disclosure>
              </div>
            );
          })}
          {historyTasks.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {historyFilter === "all"
                ? "暂无持久任务记录；此前累计未知。"
                : "当前筛选下没有任务；切换到“全部”查看其他来源。"}
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>按类型统计</CardTitle>
          <CardDescription>当前采用的唯一内容。</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {Object.entries(data?.content.byType ?? {}).map(([type, total]) => (
              <div key={type}>
                <dt className="text-sm text-muted-foreground">{type}</dt>
                <dd className="font-semibold">{count(total)}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>最近日志</CardTitle>
          <CardDescription>日志不计入累计同步。</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {logsQuery.error ? (
            <Alert tone="danger">日志读取失败</Alert>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>时间</TableHead>
                  <TableHead>来源</TableHead>
                  <TableHead>操作</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>消息</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logsQuery.data?.map((log) => (
                  <TableRow key={log.id}>
                    <TableCell>{formatDateTime(log.createdAt)}</TableCell>
                    <TableCell>{log.sourceName}</TableCell>
                    <TableCell>{log.operation}</TableCell>
                    <TableCell>{log.status}</TableCell>
                    <TableCell>{log.message}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function VectorizationStatsGrid({ stats }: { stats: VectorizationStats }) {
  const items = [
    { label: "已索引", value: stats.indexed, tone: "text-success" },
    { label: "待处理", value: stats.unindexed, tone: "text-warning" },
    { label: "需更新", value: stats.outdated, tone: "text-secondary" },
    { label: "最近更新", value: formatDateTime(stats.lastIndexedAt), tone: "text-foreground" },
  ] as const;

  return (
    <dl className="grid gap-3 sm:grid-cols-2" data-testid="vectorization-stats">
      {items.map((item) => (
        <div
          key={item.label}
          className="rounded-2xl bg-muted/46 p-3 shadow-inner shadow-shadow-inset"
        >
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className={`mt-1 font-semibold ${item.tone}`}>
            {typeof item.value === "number" ? formatCount(item.value) : item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function MetricCard({
  title,
  value,
  description,
}: {
  title: string;
  value: string;
  description: string;
}) {
  return (
    <Card>
      <CardContent className="space-y-2 p-5">
        <div className="text-sm text-muted-foreground">{title}</div>
        <div className="text-3xl font-semibold">{value}</div>
        <div className="text-sm text-muted-foreground">{description}</div>
      </CardContent>
    </Card>
  );
}
