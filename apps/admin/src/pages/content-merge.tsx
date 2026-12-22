import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FileMinus2,
  FilePlus2,
  FileText,
  Folder,
  GitMerge,
  Paperclip,
  RefreshCcw,
  Save,
  StickyNote,
  Upload,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AdminApiError,
  adminApi,
  type ContentRepoActionPayload,
  type ContentRepoCheckPayload,
  type ContentRepoDiffPayload,
  type ContentRepoSyncItem,
  type ContentTaskItem,
  type PlaybookDiffFileText,
  type PlaybookDiffItem,
  type PlaybookDiffResult,
} from "@/lib/admin-api-client";
import type { PlaybookMergeChoice } from "@/lib/playbook/merge";
import { buildPlaybookMergeRegions, derivePlaybookResolutions } from "@/lib/playbook/merge-regions";
import { useAppShellSidebar } from "~/components/app-shell";
import { ContentMediaCompare } from "~/components/content-media-compare";
import { ContentMergeEditor } from "~/components/content-merge-editor";
import type { ContentMergeHandle } from "~/components/content-merge-handle";
import { ContentSplitMerge } from "~/components/content-split-merge";
import {
  CONTENT_TASK_ITEM_LABELS,
  ContentTaskProgressCard,
  contentTaskItemTone,
  isContentTaskActive,
  useContentRepoTaskMonitor,
} from "~/components/content-task-progress";
import { ContentThreeWayMerge, type MergeSide } from "~/components/content-three-way-merge";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Disclosure,
  EmptyState,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Separator,
  Spinner,
} from "~/components/ui";
import { getErrorMessage, PageHeader } from "~/pages/helpers";

const STATE_LABEL: Record<ContentRepoSyncItem["state"], string> = {
  synced: "已同步",
  "to-push": "待推送",
  "to-pull": "待拉取",
  "remote-new": "远端新增",
  "remote-deleted": "远端删除",
  "merge-conflict": "需要合并",
};

export type MergeSource = "blog" | "playbook";

const PLAYBOOK_DECISION_SIDES: readonly MergeSide[] = ["local", "remote"];

function playbookSyncItem(item: PlaybookDiffItem, path = item.path): ContentRepoSyncItem {
  return {
    path,
    contentId: item.key,
    kind: "post",
    state: item.state,
    localHash: item.localHash,
    baselineHash: item.baselineHash,
    remoteSha: item.remoteHash,
    baselineSha: item.baselineHash,
    changedMedia: [],
    missingMedia: [],
  };
}

function playbookSyncItems(diff: PlaybookDiffResult): ContentRepoSyncItem[] {
  return diff.items.flatMap((item) => {
    const paths = item.files.length > 0 ? item.files.map((file) => file.path) : [item.path];
    return [...new Set(paths)].map((path) => playbookSyncItem(item, path));
  });
}

export type FileRow = {
  key: string;
  path: string;
  label: "文章" | "闪念" | "附件" | "执念";
  item: ContentRepoSyncItem;
  media?: { path: string; missing: boolean };
};

/** One row per file, flattened in directory-tree order. */
function buildFileRows(items: ContentRepoSyncItem[]): FileRow[] {
  const rows = new Map<string, FileRow>();
  for (const item of items) {
    if (rows.has(item.path)) continue;
    rows.set(item.path, {
      key: item.path,
      path: item.path,
      label: item.kind === "memo" ? "闪念" : "文章",
      item,
    });
  }
  for (const item of items) {
    for (const mediaPath of [...item.missingMedia, ...item.changedMedia]) {
      if (rows.has(mediaPath)) continue;
      rows.set(mediaPath, {
        key: mediaPath,
        path: mediaPath,
        label: "附件",
        item,
        media: { path: mediaPath, missing: item.missingMedia.includes(mediaPath) },
      });
    }
  }
  return [...rows.values()].sort((left, right) =>
    left.path.localeCompare(right.path, "en", { numeric: true })
  );
}

function rowNeedsAttention(row: FileRow) {
  if (row.media) return true;
  return row.item.state !== "synced";
}

function useInView<T extends HTMLElement>(enabled: boolean) {
  const ref = useRef<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !enabled || !ref.current) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { rootMargin: "300px" }
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [enabled, seen]);
  return { ref, seen };
}

function VirtualList<T>({
  items,
  height,
  rowHeight = 38,
  render,
}: {
  items: T[];
  height: number;
  rowHeight?: number;
  render: (item: T, index: number) => ReactNode;
}) {
  const [scrollTop, setScrollTop] = useState(0);
  const overscan = 6;
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const visible = Math.ceil(height / rowHeight) + overscan * 2;
  const slice = items.slice(start, start + visible);
  return (
    <div
      className="overflow-auto"
      style={{ height }}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
    >
      <div style={{ height: items.length * rowHeight, position: "relative" }}>
        <div style={{ transform: `translateY(${start * rowHeight}px)` }}>
          {slice.map((item, index) => render(item, start + index))}
        </div>
      </div>
    </div>
  );
}

const STATUS_ICON: Record<ContentRepoSyncItem["state"], typeof Check> = {
  synced: Check,
  "to-push": Upload,
  "to-pull": Download,
  "remote-new": FilePlus2,
  "remote-deleted": FileMinus2,
  "merge-conflict": GitMerge,
};

const STATUS_TONE: Record<ContentRepoSyncItem["state"], string> = {
  synced: "text-success",
  "to-push": "text-primary",
  "to-pull": "text-accent-foreground",
  "remote-new": "text-warning",
  "remote-deleted": "text-destructive",
  "merge-conflict": "text-destructive",
};

const STATUS_ORDER: ContentRepoSyncItem["state"][] = [
  "merge-conflict",
  "to-pull",
  "to-push",
  "remote-new",
  "remote-deleted",
  "synced",
];

function StatusChip({
  status,
  count,
  title,
}: {
  status: ContentRepoSyncItem["state"];
  count?: number;
  title?: string;
}) {
  const Icon = STATUS_ICON[status];
  return (
    <span
      className={`inline-flex items-center gap-1 text-[10px] leading-none font-medium ${STATUS_TONE[status]}`}
      title={title ?? STATE_LABEL[status]}
    >
      <Icon className="shrink-0" style={{ width: 12, height: 12 }} />
      {typeof count === "number" && count > 0 ? (
        <span className="tabular-nums">{count}</span>
      ) : null}
    </span>
  );
}

/** Live task item for one repository path, rendered as the card's status chip. */
export function FileTaskChip({ item }: { item: ContentTaskItem }) {
  const label = CONTENT_TASK_ITEM_LABELS[item.status];
  const media = item.mediaTotal > 0 ? `附件 ${item.mediaProcessed}/${item.mediaTotal}` : null;
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1.5 text-[11px] leading-none"
      data-testid="file-card-task-status"
      data-task-item-status={item.status}
      title={item.error ?? item.reason ?? label}
    >
      <Badge tone={contentTaskItemTone(item.status)}>{label}</Badge>
      {media ? <span className="tabular-nums text-muted-foreground">{media}</span> : null}
    </span>
  );
}

function FileStatusMarker({ row, conflicts }: { row: FileRow; conflicts: number | null }) {
  if (row.media) return <StatusChip status="merge-conflict" title="二进制文件存在冲突" />;
  if (row.item.state === "merge-conflict")
    return <StatusChip status="merge-conflict" count={conflicts ?? undefined} />;
  if (row.item.state === "synced") return <StatusChip status="synced" title="无冲突" />;
  return <StatusChip status={row.item.state} />;
}

function dirStatusSummary(
  node: TreeNode,
  conflicts: Record<string, number>,
  saved: (row: FileRow) => boolean
) {
  const counts = new Map<ContentRepoSyncItem["state"], number>();
  const walk = (current: TreeNode) => {
    if (current.type === "file" && current.row) {
      const row = current.row;
      if (saved(row)) {
        counts.set("synced", (counts.get("synced") ?? 0) + 1);
        return;
      }
      if (row.media) {
        counts.set("merge-conflict", (counts.get("merge-conflict") ?? 0) + 1);
        return;
      }
      if (row.item.state === "merge-conflict") {
        const count = conflicts[row.path] ?? 1;
        counts.set("merge-conflict", (counts.get("merge-conflict") ?? 0) + count);
        return;
      }
      counts.set(row.item.state, (counts.get(row.item.state) ?? 0) + 1);
      return;
    }
    for (const child of current.children) walk(child);
  };
  walk(node);
  return counts;
}

function FileCard({
  row,
  diffKey,
  getDiff,
  decisionSides,
  saveEnabled = true,
  readOnly = false,
  mode,
  onModeChange,
  onCount,
  onSave,
  onAdopt,
  onMerge,
  onPull,
  onAccept,
  onRemove,
  busy,
  selected,
  onSelectChange,
  taskItem,
  taskBusy,
}: {
  row: FileRow;
  diffKey: string;
  getDiff: (path: string) => Promise<ContentRepoDiffPayload>;
  decisionSides?: readonly MergeSide[];
  saveEnabled?: boolean;
  readOnly?: boolean;
  mode: "inline" | "split" | "three";
  onModeChange: (mode: "inline" | "split" | "three") => void;
  onCount: (path: string, count: number) => void;
  onSave: (path: string, text: string) => void;
  onAdopt: (path: string, media: string) => void;
  onMerge: (path: string) => void;
  onPull: (path: string) => void;
  onAccept: (path: string) => void;
  onRemove: (path: string) => void;
  busy: boolean;
  selected?: boolean;
  onSelectChange?: (selected: boolean) => void;
  taskItem?: ContentTaskItem;
  taskBusy?: boolean;
}) {
  const { ref, seen } = useInView<HTMLDivElement>(true);
  const handle = useRef<ContentMergeHandle | null>(null);
  const [confirm, setConfirm] = useState<{ text: string; unresolved: number } | null>(null);

  const diff = useQuery({
    queryKey: ["content-repo", "diff", diffKey, row.path],
    queryFn: () => getDiff(row.path),
    enabled: seen && !row.media,
  });
  const media = useQuery({
    queryKey: ["content-repo", "media", row.item.path, row.media?.path],
    queryFn: () => adminApi.getContentRepoMedia(row.item.path),
    enabled: seen && Boolean(row.media),
  });

  useEffect(() => {
    if (diff.data?.status !== "ready") return;
    const conflicts =
      (diff.data.conflictingFields?.length ?? 0) +
      (diff.data.bodyConflicts ?? 0) +
      (diff.data.fileConflicts ?? 0);
    onCount(row.path, conflicts);
  }, [diff.data, onCount, row.path]);

  const mediaItems = (media.data?.items ?? []).filter((item) => item.path === row.media?.path);

  return (
    <div ref={ref}>
      <Card
        data-testid={`file-card-${row.path}`}
        data-task-item-status={taskItem?.status}
        data-task-busy={taskBusy ? "true" : undefined}
      >
        <CardHeader className="flex-row items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            {onSelectChange ? (
              <Checkbox
                className="mt-0.5 size-5"
                aria-label={`选择 ${row.path}`}
                checked={selected ?? false}
                onCheckedChange={(value) => onSelectChange(value === true)}
                data-testid={`file-card-select-${row.path}`}
              />
            ) : null}
            <div className="min-w-0 space-y-2">
              <CardTitle className="flex min-w-0 items-center gap-2 text-base">
                <FileText className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 break-all">{row.path}</span>
              </CardTitle>
              {taskItem ? <FileTaskChip item={taskItem} /> : null}
            </div>
          </div>
          {!row.media && saveEnabled ? (
            <Popover
              open={Boolean(confirm)}
              onOpenChange={(open) => {
                if (!open) setConfirm(null);
              }}
            >
              <PopoverTrigger asChild>
                <Button
                  size="lg"
                  disabled={diff.data?.status !== "ready" || taskBusy}
                  onClick={() => {
                    const text = handle.current?.getText();
                    const unresolved = handle.current?.pending().unresolved ?? 0;
                    if (text === undefined) return;
                    if (unresolved > 0) {
                      setConfirm({ text, unresolved });
                      return;
                    }
                    onSave(row.path, text);
                  }}
                >
                  <Save />
                  保存
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 space-y-3">
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">
                    仍有 {confirm?.unresolved ?? 0} 处冲突未解决
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {readOnly
                      ? "请先逐项选择内容库或远端，全部裁决后再保存。"
                      : "保存会把当前合并结果写入内容库；未裁决的部分保持内容库窗格的现有内容。"}
                  </p>
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setConfirm(null)}>
                    取消
                  </Button>
                  {!readOnly ? (
                    <Button
                      size="sm"
                      onClick={() => {
                        if (!confirm) return;
                        onSave(row.path, confirm.text);
                        setConfirm(null);
                      }}
                    >
                      继续保存
                    </Button>
                  ) : null}
                </div>
              </PopoverContent>
            </Popover>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-4">
          {row.media ? (
            media.isLoading ? (
              <Spinner />
            ) : mediaItems.length ? (
              <ContentMediaCompare
                items={mediaItems}
                busy={busy}
                onAdopt={(mediaPath) => onAdopt(row.item.path, mediaPath)}
              />
            ) : (
              <EmptyState title="附件暂不可预览" description="远端没有提供这个文件的可读版本。" />
            )
          ) : diff.isLoading ? (
            <Spinner />
          ) : (
            <ContentRepoDiffView
              diff={diff.data}
              mode={mode}
              onModeChange={onModeChange}
              decisionSides={decisionSides}
              readOnly={readOnly}
              onReady={(next) => {
                handle.current = next;
              }}
            />
          )}
          {!row.media &&
          (row.item.state === "merge-conflict" ||
            row.item.state === "to-pull" ||
            row.item.state === "remote-new" ||
            row.item.state === "remote-deleted") ? (
            <>
              <Separator />
              <div className="flex flex-wrap gap-2">
                {!row.media && !readOnly && row.item.state === "merge-conflict" ? (
                  <Button disabled={taskBusy} onClick={() => onMerge(row.path)}>
                    尝试自动合并
                  </Button>
                ) : null}
                {!row.media && row.item.state === "to-pull" ? (
                  <Button disabled={taskBusy} onClick={() => onPull(row.path)}>
                    拉取到内容库
                  </Button>
                ) : null}
                {!row.media && row.item.state === "remote-new" ? (
                  <Button disabled={taskBusy} onClick={() => onAccept(row.path)}>
                    接受远端新增
                  </Button>
                ) : null}
                {!row.media && row.item.state === "remote-deleted" ? (
                  <Button
                    variant="destructive"
                    disabled={taskBusy}
                    onClick={() => onRemove(row.path)}
                  >
                    确认远端删除
                  </Button>
                ) : null}
                {taskBusy ? (
                  <span className="self-center text-xs text-muted-foreground">
                    该路径在任务中处理中，操作已暂停。
                  </span>
                ) : null}
              </div>
            </>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

function TextPane({ title, text }: { title: string; text: string | null | undefined }) {
  return (
    <div className="min-w-0 space-y-2">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
      <pre className="max-h-80 overflow-auto rounded-2xl bg-muted/46 p-3 text-xs leading-relaxed whitespace-pre-wrap break-words">
        {text ?? "（无内容）"}
      </pre>
    </div>
  );
}

export function ContentRepoDiffView({
  diff,
  onReady,
  mode,
  onModeChange,
  decisionSides,
  readOnly = false,
}: {
  diff: ContentRepoDiffPayload | undefined;
  onReady?: (handle: ContentMergeHandle) => void;
  mode: "inline" | "split" | "three";
  onModeChange: (mode: "inline" | "split" | "three") => void;
  decisionSides?: readonly MergeSide[];
  readOnly?: boolean;
}) {
  if (!diff) return null;
  if (diff.status !== "ready")
    return <Alert tone="warning">{diff.message ?? "差异暂不可用"}</Alert>;
  const modeSwitcher = (
    <div className="ml-auto flex flex-wrap items-center gap-2">
      {(
        [
          ["inline", "行内"],
          ["split", "双栏"],
          ["three", "三路"],
        ] as const
      ).map(([value, label]) => (
        <Button
          key={value}
          size="sm"
          variant={mode === value ? "default" : "outline"}
          aria-pressed={mode === value}
          onClick={() => onModeChange(value)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
  return (
    <div className="space-y-3" data-testid="content-repo-diff">
      {mode === "inline" ? (
        <ContentMergeEditor
          localText={diff.localText ?? ""}
          remoteText={diff.remoteText ?? ""}
          onReady={onReady}
          readOnly={readOnly}
          trailing={modeSwitcher}
        />
      ) : mode === "split" ? (
        <ContentSplitMerge
          localText={diff.localText ?? ""}
          remoteText={diff.remoteText ?? ""}
          onReady={onReady}
          readOnly={readOnly}
          trailing={modeSwitcher}
        />
      ) : (
        <ContentThreeWayMerge
          regions={diff.regions ?? []}
          localText={diff.localText ?? ""}
          remoteText={diff.remoteText ?? ""}
          onReady={onReady}
          trailing={modeSwitcher}
          sides={decisionSides}
          readOnly={readOnly}
        />
      )}
      <Disclosure summary="基线（共同祖先）">
        <div className="mt-2">
          <TextPane title="基线" text={diff.baseText} />
        </div>
      </Disclosure>
      {diff.mergedText ? <TextPane title="合并预览" text={diff.mergedText} /> : null}
    </div>
  );
}

function actionSummary(result: ContentRepoActionPayload) {
  const parts = [result.status];
  if (result.merged?.length) parts.push(`已合并 ${result.merged.length}`);
  if (result.paths?.length) parts.push(`已处理 ${result.paths.length}`);
  if (result.conflicts?.length) parts.push(`冲突 ${result.conflicts.length}`);
  if (result.message) parts.push(result.message);
  return parts.join(" · ");
}

type TreeNode = {
  type: "dir" | "file";
  name: string;
  path: string;
  children: TreeNode[];
  row?: FileRow;
};

/** Build the directory tree from file rows, in tree order. */
function buildTree(rows: FileRow[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const index = new Map<string, TreeNode>();
  for (const row of rows) {
    const segments = row.path.split("/");
    let children = roots;
    let prefix = "";
    segments.forEach((segment, position) => {
      prefix = prefix ? `${prefix}/${segment}` : segment;
      const last = position === segments.length - 1;
      let node = index.get(prefix);
      if (!node) {
        node = {
          type: last ? "file" : "dir",
          name: segment,
          path: prefix,
          children: [],
          row: last ? row : undefined,
        };
        index.set(prefix, node);
        children.push(node);
      } else if (last) {
        node.type = "file";
        node.row = row;
      }
      children = node.children;
    });
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((left, right) =>
      left.type === right.type
        ? left.name.localeCompare(right.name, "en", { numeric: true })
        : left.type === "dir"
          ? -1
          : 1
    );
    for (const node of nodes) sort(node.children);
  };
  sort(roots);
  return roots;
}

function collectDirPaths(nodes: TreeNode[], out: string[] = []) {
  for (const node of nodes) {
    if (node.type === "dir") {
      out.push(node.path);
      collectDirPaths(node.children, out);
    }
  }
  return out;
}

type FlatNode = { node: TreeNode; depth: number };

function flattenTree(nodes: TreeNode[], expanded: Set<string>, depth = 0, out: FlatNode[] = []) {
  for (const node of nodes) {
    out.push({ node, depth });
    if (node.type === "dir" && expanded.has(node.path))
      flattenTree(node.children, expanded, depth + 1, out);
  }
  return out;
}

function DirRow({
  node,
  depth,
  open,
  onToggle,
  statuses,
}: {
  node: TreeNode;
  depth: number;
  open: boolean;
  onToggle: () => void;
  statuses: Map<ContentRepoSyncItem["state"], number>;
}) {
  return (
    <Button
      variant="row"
      onClick={onToggle}
      className="flex w-full items-center gap-1.5 rounded-none px-2 text-left text-xs font-medium hover:bg-muted/50"
      style={{ height: 36, paddingLeft: 6 + depth * 12 }}
      title={node.path}
      aria-expanded={open}
    >
      {open ? (
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <Folder className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{node.name}</span>
      <span className="ml-auto flex shrink-0 items-center gap-2 pr-2">
        {STATUS_ORDER.map((status) =>
          (statuses.get(status) ?? 0) > 0 ? (
            <StatusChip key={status} status={status} count={statuses.get(status)} />
          ) : null
        )}
      </span>
    </Button>
  );
}

function FileTreeRow({
  row,
  depth,
  conflicts,
  saved,
  onSelect,
}: {
  row: FileRow;
  depth: number;
  conflicts: number | null;
  saved: boolean;
  onSelect: () => void;
}) {
  const name = row.path.split("/").pop() ?? row.path;
  const Icon = row.media ? Paperclip : row.item.kind === "memo" ? StickyNote : FileText;
  return (
    <Button
      variant="row"
      onClick={onSelect}
      className="flex w-full items-center gap-1.5 rounded-none px-2 text-left text-xs hover:bg-muted/50"
      style={{ height: 36, paddingLeft: 6 + depth * 12 + 18 }}
      title={row.path}
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate text-foreground">{name}</span>
      <span className="ml-auto flex shrink-0 items-center gap-2 pr-2">
        {saved ? (
          <span title="已保存到内容库" className="text-success">
            <Check className="size-4" />
          </span>
        ) : (
          <FileStatusMarker row={row} conflicts={conflicts} />
        )}
      </span>
    </Button>
  );
}

/** Only document rows with a content id can be selected; media rows cannot. */
export function eligibleContentIds(rows: FileRow[], state: ContentRepoSyncItem["state"]) {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.media || row.item.state !== state || !row.item.contentId) continue;
    ids.add(row.item.contentId);
  }
  return [...ids];
}

/** Selection survives a refresh only for ids that still have actionable work. */
export function pruneActionableSelection(
  selected: Iterable<string>,
  items: ContentRepoSyncItem[]
): Set<string> {
  const actionable = new Set<string>();
  for (const item of items) {
    if (!item.contentId) continue;
    if (item.state === "to-push" || item.state === "to-pull" || item.state === "merge-conflict")
      actionable.add(item.contentId);
  }
  const next = new Set<string>();
  for (const id of selected) if (actionable.has(id)) next.add(id);
  return next;
}

interface SavedMark {
  contentHash: string;
  remoteSha: string | null;
}

export function ContentMergePage({
  embedded = false,
  source = "blog",
}: {
  embedded?: boolean;
  source?: MergeSource;
} = {}) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<"inline" | "split" | "three">("inline");
  const [conflicts, setConflicts] = useState<Record<string, number>>({});
  const [saved, setSaved] = useState<Record<string, SavedMark>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [snapshot, setSnapshot] = useState<ContentRepoSyncItem[] | null>(null);
  const pendingPlaybookResolutions = useRef<
    Map<
      string,
      {
        remoteHash: string | null;
        baselineHash: string | null;
        localHash: string | null;
        choices: Map<string, PlaybookMergeChoice>;
      }
    >
  >(new Map());
  /** Selection stores content ids: repository paths are not content identities. */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const repo = useContentRepoTaskMonitor({ limit: 4, enabled: source === "blog" });

  const status = useQuery({
    queryKey: ["content-repo", "status", source],
    queryFn: adminApi.getContentRepoStatus,
    enabled: source === "blog",
  });
  const check = useQuery({
    queryKey: ["content-repo", "check", source],
    queryFn: async (): Promise<ContentRepoCheckPayload> => {
      if (source === "playbook") {
        try {
          const diff = await adminApi.getPlaybookDiff();
          return {
            status: "checked",
            repository: diff.repository,
            ref: diff.ref,
            commit: diff.commit,
            items: playbookSyncItems(diff),
            counts: diff.counts,
            playbookDiff: diff,
          };
        } catch (error) {
          const code = error instanceof AdminApiError ? error.code : null;
          return {
            status: code === "unconfigured" ? "unconfigured" : "failed",
            repository: null,
            ref: null,
            message: getErrorMessage(error),
          };
        }
      }
      return adminApi.checkContentRepo();
    },
  });

  useEffect(() => {
    if (!snapshot && check.data?.items) setSnapshot(check.data.items);
  }, [check.data, snapshot]);

  useEffect(() => {
    const items = check.data?.playbookDiff?.items;
    if (!items) return;
    const current = new Map(items.map((item) => [item.key, item]));
    for (const [key, pending] of pendingPlaybookResolutions.current) {
      const item = current.get(key);
      if (
        !item ||
        item.remoteHash !== pending.remoteHash ||
        item.baselineHash !== pending.baselineHash ||
        item.localHash !== pending.localHash
      )
        pendingPlaybookResolutions.current.delete(key);
    }
  }, [check.data]);

  const liveItems = useMemo(
    () => new Map((check.data?.items ?? []).map((item) => [item.path, item])),
    [check.data]
  );
  const rows = useMemo(() => {
    const sourceItems =
      source === "playbook"
        ? (check.data?.items ?? (check.data?.status === "checked" ? (snapshot ?? []) : []))
        : (snapshot ?? []);
    const base = buildFileRows(sourceItems).map((row) =>
      source === "playbook" && !row.media ? { ...row, label: "执念" as const } : row
    );
    return base.map((row) => {
      const live = liveItems.get(row.item.path);
      if (!live) return row;
      return { ...row, item: { ...row.item, state: live.state } };
    });
  }, [check.data, snapshot, liveItems, source]);
  const actionable = rows.filter(rowNeedsAttention);
  const tree = useMemo(() => buildTree(rows), [rows]);
  const flatTree = useMemo(() => flattenTree(tree, expanded), [tree, expanded]);

  useEffect(() => {
    const dirs = collectDirPaths(tree);
    if (!dirs.length) return;
    setExpanded((current) => {
      const next = new Set(current);
      for (const dir of dirs) next.add(dir);
      return next;
    });
  }, [tree]);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["content-repo"] }),
      queryClient.invalidateQueries({ queryKey: ["playbook"] }),
    ]);
  };
  const configured =
    source === "playbook" ? check.data?.status === "checked" : Boolean(status.data?.configured);
  const repository =
    source === "playbook" ? (check.data?.repository ?? null) : (status.data?.repository ?? null);
  const refName = source === "playbook" ? (check.data?.ref ?? null) : (status.data?.ref ?? null);
  const playbookDiff = check.data?.playbookDiff;
  const findPlaybookEntry = useCallback(
    (path: string): { item: PlaybookDiffItem; file: PlaybookDiffFileText } | null => {
      for (const item of playbookDiff?.items ?? []) {
        const file = item.files.find((entry) => entry.path === path);
        if (file) return { item, file };
        if (item.path === path && item.files.length === 0)
          return { item, file: { path, local: null, remote: null, base: null, regions: [] } };
      }
      return null;
    },
    [playbookDiff]
  );
  const playbookConflictPaths = useMemo(
    () =>
      new Set(
        (playbookDiff?.items ?? []).flatMap((item) =>
          item.conflicts.map((conflict) => conflict.path)
        )
      ),
    [playbookDiff]
  );
  const getDiff = useCallback(
    async (path: string): Promise<ContentRepoDiffPayload> => {
      if (source !== "playbook") return adminApi.getContentRepoDiff(path);
      const entry = findPlaybookEntry(path);
      if (!entry) return { status: "unavailable", path, message: "未找到执念对象" };
      const { item, file } = entry;
      if (item.files.length === 0 && item.state !== "synced")
        return { status: "unavailable", path, message: "该对象没有可合并的文本差异" };
      const fileConflicts = item.conflicts.filter(
        (conflict) => conflict.path === file.path && conflict.target === "file"
      );
      return {
        status: "ready",
        path,
        state: item.state,
        localText: file.local,
        remoteText: file.remote,
        baseText: file.base,
        regions: file.regions,
        conflictingFields: item.conflicts
          .filter((conflict) => conflict.path === file.path && conflict.target === "frontmatter")
          .map((conflict) => conflict.field ?? "frontmatter"),
        bodyConflicts: item.conflicts.filter(
          (conflict) => conflict.path === file.path && conflict.target === "body"
        ).length,
        fileConflicts: fileConflicts.length,
      };
    },
    [findPlaybookEntry, source]
  );
  const onSuccess = async (result: ContentRepoActionPayload) => {
    setNotice(actionSummary(result));
    await refresh();
  };
  const onError = (error: unknown) => setNotice(getErrorMessage(error));

  const adoptMedia = useMutation({
    mutationFn: (input: { path: string; media: string }) => adminApi.adoptRemoteMedia(input),
    onSuccess: async (result) => {
      setNotice(
        result.status === "saved"
          ? `已采用远端附件：${result.mediaPath ?? ""}`
          : (result.message ?? result.status)
      );
      await refresh();
    },
    onError,
  });
  const resolve = useMutation({
    mutationFn: async (input: {
      path: string;
      text: string;
      remoteSha: string | null;
    }): Promise<{
      status: string;
      path: string;
      contentId?: string;
      contentHash?: string;
      message?: string;
    }> => {
      if (source === "playbook") {
        const entry = findPlaybookEntry(input.path);
        if (!entry) return { status: "failed", path: input.path, message: "未找到执念对象" };
        const { item, file } = entry;
        const fileConflicts = item.conflicts.filter((conflict) => conflict.path === file.path);
        if (fileConflicts.length === 0)
          return { status: "failed", path: input.path, message: "该文件没有可裁决冲突" };
        const regions = file.regions.length
          ? file.regions
          : buildPlaybookMergeRegions({
              localText: file.local,
              remoteText: file.remote,
              baseText: file.base,
              conflicts: fileConflicts,
            });
        const derived = derivePlaybookResolutions(regions, input.text);
        const unresolvedInFile = fileConflicts.filter((conflict) => !derived.has(conflict.id));
        if (unresolvedInFile.length > 0)
          return {
            status: "failed",
            path: input.path,
            message: "请先逐项选择内容库或远端，再保存该文件",
          };
        const existing = pendingPlaybookResolutions.current.get(item.key);
        const pending =
          existing &&
          existing.remoteHash === item.remoteHash &&
          existing.baselineHash === item.baselineHash &&
          existing.localHash === item.localHash
            ? existing.choices
            : new Map<string, PlaybookMergeChoice>();
        for (const conflict of fileConflicts) {
          pending.set(conflict.id, derived.get(conflict.id) as PlaybookMergeChoice);
        }
        pendingPlaybookResolutions.current.set(item.key, {
          remoteHash: item.remoteHash,
          baselineHash: item.baselineHash,
          localHash: item.localHash,
          choices: pending,
        });
        const conflictIds = [...new Set(item.conflicts.map((conflict) => conflict.id))];
        const unresolved = item.conflicts.filter((conflict) => !pending.has(conflict.id));
        if (unresolved.length > 0) {
          const paths = [...new Set(unresolved.map((conflict) => conflict.path))];
          return {
            status: "pending",
            path: input.path,
            contentId: item.key,
            message: `已记录该文件裁决；还需处理 ${paths.length} 个冲突文件：${paths.join("、")}`,
          };
        }
        const resolutions = conflictIds.map((conflictId) => ({
          conflictId,
          choice: pending.get(conflictId) as PlaybookMergeChoice,
        }));
        const result = await adminApi.pullPlaybook({
          objects: [{ kind: item.kind, slug: item.slug, resolutions }],
        });
        if (result.status === "merged" && result.conflicts.length === 0)
          pendingPlaybookResolutions.current.delete(item.key);
        if (result.status === "unchanged") pendingPlaybookResolutions.current.delete(item.key);
        const remaining = result.conflicts.length;
        const status = result.status === "merged" && remaining === 0 ? "saved" : result.status;
        const conflictMessage =
          remaining === 0
            ? (result.error?.message ?? "执念拉取冲突")
            : `仍有 ${remaining} 个对象存在冲突`;
        return {
          status,
          path: input.path,
          contentId: item.key,
          message:
            result.status === "merged" && remaining === 0
              ? `已合并并写入内容库${result.revision ? `（revision ${result.revision}）` : ""}`
              : result.status === "merged"
                ? `已写入内容库，但仍有 ${remaining} 个对象存在冲突`
                : result.status === "unchanged"
                  ? "没有可合入变更"
                  : result.status === "failed"
                    ? `执念拉取失败：${result.error?.message ?? "请重试"}`
                    : conflictMessage,
        };
      }
      return adminApi.resolveContentRepo({ path: input.path, text: input.text });
    },
    onSuccess: async (result, input) => {
      if (source === "playbook") {
        setNotice(result.message ?? result.status);
        if (result.status === "pending" || result.status === "failed") return;
        await refresh();
        return;
      }
      if (result.status !== "saved") {
        setNotice(result.message ?? result.status);
        return;
      }
      if (result.contentHash) {
        setSaved((current) => ({
          ...current,
          [input.path]: { contentHash: result.contentHash as string, remoteSha: input.remoteSha },
        }));
      }
      await refresh();
      if (configured) {
        if (!result.contentId) {
          setNotice(`已保存到内容库，但无法确定内容 ID，未推送：${result.path}`);
          return;
        }
        setNotice(`已保存到内容库，正在推送到仓库：${result.path}`);
        push.mutate({ ids: [result.contentId] });
        return;
      }
      setNotice(`已保存到内容库（内容仓库未配置，未推送）：${result.path}`);
    },
    onError,
  });
  const pullPlaybookAction = async (keys: string[] = []): Promise<ContentRepoActionPayload> => {
    if (keys.length === 0) {
      return { status: "failed", message: "未选择执念对象" };
    }
    const objects = keys
      .map((key) => playbookDiff?.items.find((item) => item.key === key))
      .filter((item): item is PlaybookDiffItem => Boolean(item))
      .map((item) => ({ kind: item.kind, slug: item.slug }));
    if (objects.length === 0) {
      return { status: "failed", message: "未找到执念对象" };
    }
    const result = await adminApi.pullPlaybook({ objects });
    const remaining = result.conflicts.length;
    const conflictMessage =
      remaining === 0
        ? (result.error?.message ?? "执念拉取冲突")
        : `仍有 ${remaining} 个对象存在冲突`;
    return {
      status: result.status,
      message:
        result.status === "merged" && remaining === 0
          ? `已拉取并写入内容库${result.revision ? `（revision ${result.revision}）` : ""}`
          : result.status === "merged"
            ? `已写入内容库，但仍有 ${remaining} 个对象存在冲突`
            : result.status === "unchanged"
              ? "没有可拉取变更"
              : result.status === "failed"
                ? `执念拉取失败：${result.error?.message ?? "请重试"}`
                : conflictMessage,
    };
  };
  const merge = useMutation({
    mutationFn: (input: { ids?: string[] }) =>
      source === "playbook" ? pullPlaybookAction(input.ids) : adminApi.mergeContentRepo(input),
    onSuccess: async (result) => {
      await onSuccess(result);
      if (result.status === "started") setNotice("自动合并任务已开始，进度见上方任务卡片。");
    },
    onError,
  });
  const push = useMutation({
    mutationFn: (input: { ids?: string[] }) =>
      source === "playbook"
        ? Promise.resolve({
            status: "failed" as const,
            operation: "push" as const,
            message: "执念请在执念工作区发布",
          })
        : adminApi.pushContentRepo(input),
    onSuccess: async (result, input) => {
      if (source === "playbook") {
        setNotice("执念内容请在执念工作区发布；此处不执行推送。");
        return;
      }
      const path = input.ids?.[0] ?? "";
      if (result.status === "started")
        setNotice(`已保存到内容库，推送已开始：${path}（任务 ${result.taskId ?? "-"}）`);
      else setNotice(`已保存到内容库，推送未开始：${result.message ?? result.status}`);
      await refresh();
    },
    onError: (error) => setNotice(`已保存到内容库，推送失败：${getErrorMessage(error)}`),
  });
  const pull = useMutation({
    mutationFn: (input: { ids?: string[] }) =>
      source === "playbook" ? pullPlaybookAction(input.ids) : adminApi.pullContentRepo(input),
    onSuccess: async (result) => {
      await onSuccess(result);
      if (result.status === "started") setNotice("拉取任务已开始，进度见上方任务卡片。");
    },
    onError,
  });
  const accept = useMutation({
    mutationFn: (input: { paths?: string[] }) => {
      if (source !== "playbook") return adminApi.acceptRemoteContent(input);
      const keys = (input.paths ?? [])
        .map((path) => findPlaybookEntry(path)?.item.key)
        .filter((key): key is string => Boolean(key));
      return pullPlaybookAction(keys);
    },
    onSuccess,
    onError,
  });
  const remove = useMutation({
    mutationFn: (input: { paths?: string[] }) => {
      if (source !== "playbook") return adminApi.removeRemoteDeletedContent(input);
      const keys = (input.paths ?? [])
        .map((path) => findPlaybookEntry(path)?.item.key)
        .filter((key): key is string => Boolean(key));
      return pullPlaybookAction(keys);
    },
    onSuccess,
    onError,
  });
  const cancelRepo = useMutation({
    mutationFn: adminApi.cancelContentTask,
    onSuccess: refresh,
  });
  const retryRepo = useMutation({
    mutationFn: adminApi.retryContentRepoTask,
    onSuccess: refresh,
  });

  const isSavedRow = useCallback(
    (row: FileRow) =>
      Boolean(
        saved[row.path] &&
          saved[row.path].contentHash ===
            (liveItems.get(row.item.path)?.localHash ?? row.item.localHash) &&
          saved[row.path].remoteSha === row.item.remoteSha
      ),
    [liveItems, saved]
  );

  const onCount = (path: string, count: number) =>
    setConflicts((current) => (current[path] === count ? current : { ...current, [path]: count }));

  const pruneSelection = useCallback((items: ContentRepoSyncItem[]) => {
    setSelected((current) => {
      const next = pruneActionableSelection(current, items);
      return next.size === current.size ? current : next;
    });
  }, []);

  const resync = useCallback(async () => {
    pendingPlaybookResolutions.current.clear();
    const result = await check.refetch();
    const items = result.data?.items;
    if (items) {
      setSnapshot(items);
      const byPath = new Map(items.map((item) => [item.path, item]));
      setSaved((current) => {
        const next: Record<string, SavedMark> = {};
        for (const [path, mark] of Object.entries(current)) {
          const item = byPath.get(path);
          if (!item) continue;
          if (item.remoteSha !== mark.remoteSha) continue;
          if (item.localHash && item.localHash !== mark.contentHash) continue;
          next[path] = mark;
        }
        return next;
      });
      pruneSelection(items);
    }
    if (source === "blog") await status.refetch();
    await queryClient.invalidateQueries({ queryKey: ["content-repo", "diff"] });
  }, [check, pruneSelection, queryClient, source, status]);

  /** Task item per repository path; only an active task may disable file actions. */
  const taskItems = useMemo(() => {
    const map = new Map<string, ContentTaskItem>();
    const progress = source === "blog" ? repo.progress : undefined;
    if (!progress || !isContentTaskActive(progress.task)) return map;
    for (const item of progress.items) map.set(item.path, item);
    return map;
  }, [repo.progress, source]);
  const repoProgress = source === "blog" ? repo.progress : undefined;
  const repoBusy = source === "blog" && repo.busy;

  const pushableIds = source === "blog" ? eligibleContentIds(rows, "to-push") : [];
  const pullableIds = eligibleContentIds(rows, "to-pull");
  const mergeableIds = source === "blog" ? eligibleContentIds(rows, "merge-conflict") : [];
  const selectedCount = selected.size;
  const batchBusy = repoBusy || push.isPending || pull.isPending || merge.isPending;

  const toggleSelected = (contentId: string, next: boolean) =>
    setSelected((current) => {
      const values = new Set(current);
      if (next) values.add(contentId);
      else values.delete(contentId);
      return values;
    });

  const selectAll = (ids: string[]) => {
    setSelected((current) => {
      const values = new Set(current);
      for (const id of ids) values.add(id);
      return values;
    });
  };

  const runBatch = (operation: "push" | "pull" | "merge") => {
    const ids = [...selected];
    if (!ids.length) return;
    if (operation === "push") {
      if (source === "blog") push.mutate({ ids });
      return;
    }
    if (operation === "merge" && source === "playbook") {
      setNotice("执念冲突请在文件卡片逐项裁决后保存。");
      return;
    } else if (operation === "pull") pull.mutate({ ids });
    else merge.mutate({ ids });
  };

  const sidebarPanel = useMemo(
    () => ({
      label: source === "playbook" ? "执念" : "内容仓库",
      description: `${repository ?? "-"} · ${refName ?? "-"}`,
      preferredMode: "route" as const,
      content: (
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between gap-2 px-1 pb-2">
            <span className="text-xs text-muted-foreground">待处理 {actionable.length}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void resync()}
              disabled={check.isFetching}
            >
              {check.isFetching ? <Spinner /> : <RefreshCcw />}
              重新同步
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">
            {check.isLoading ? (
              <Spinner />
            ) : rows.length === 0 ? (
              <EmptyState title="没有内容" description="内容库为空，或尚未建立基线。" />
            ) : (
              <VirtualList
                items={flatTree}
                height={Math.min(flatTree.length * 36 + 4, 620)}
                rowHeight={36}
                render={({ node, depth }) => {
                  if (node.type === "dir" && !node.row) {
                    return (
                      <DirRow
                        key={node.path}
                        node={node}
                        depth={depth}
                        open={expanded.has(node.path)}
                        statuses={dirStatusSummary(node, conflicts, isSavedRow)}
                        onToggle={() =>
                          setExpanded((current) => {
                            const next = new Set(current);
                            if (next.has(node.path)) next.delete(node.path);
                            else next.add(node.path);
                            return next;
                          })
                        }
                      />
                    );
                  }
                  const row = node.row;
                  if (!row) return null;
                  return (
                    <FileTreeRow
                      key={row.path}
                      row={row}
                      depth={depth}
                      conflicts={conflicts[row.path] ?? null}
                      saved={Boolean(
                        saved[row.path] &&
                          saved[row.path].contentHash ===
                            (liveItems.get(row.item.path)?.localHash ?? row.item.localHash) &&
                          saved[row.path].remoteSha === row.item.remoteSha
                      )}
                      onSelect={() =>
                        document
                          .querySelector(`[data-testid="file-card-${CSS.escape(row.path)}"]`)
                          ?.scrollIntoView({ block: "start", behavior: "smooth" })
                      }
                    />
                  );
                }}
              />
            )}
          </div>
        </div>
      ),
    }),
    [
      actionable.length,
      check.isFetching,
      check.isLoading,
      conflicts,
      expanded,
      flatTree,
      liveItems,
      isSavedRow,
      refName,
      repository,
      resync,
      rows,
      saved,
      source,
    ]
  );
  useAppShellSidebar(sidebarPanel);

  return (
    <div className="space-y-6">
      {embedded ? null : (
        <PageHeader
          title={source === "playbook" ? "执念差异与合并" : "内容差异与合并"}
          description={
            source === "playbook"
              ? "按文件处理内容库与执念远端的差异；保存到内容库后才算解决冲突。"
              : "按文件处理内容库与内容仓库的差异；保存到内容库后才算解决冲突。"
          }
        />
      )}

      {notice ? <Alert tone="default">{notice}</Alert> : null}
      {check.data?.status === "unconfigured" ? (
        <Alert tone="warning">
          {source === "playbook"
            ? "执念仓库未配置：缺少 STYLE_PLAYBOOK_GITHUB_TOKEN，编辑与阅读不受影响。"
            : "内容仓库未配置：缺少 CONTENT_REPO_TOKEN，编辑与阅读不受影响。"}
        </Alert>
      ) : null}
      {check.data?.status === "failed" ? (
        <Alert tone="danger">{check.data.message ?? "检查内容仓库失败"}</Alert>
      ) : null}

      {repoProgress ? (
        <ContentTaskProgressCard
          progress={repoProgress}
          repository={repository}
          title={`内容仓库${repoProgress.task.operation === "push" ? "推送" : repoProgress.task.operation === "pull" ? "拉取" : repoProgress.task.operation === "merge" ? "自动合并" : ""}任务`}
          cancelling={cancelRepo.isPending}
          retrying={retryRepo.isPending}
          onCancel={(taskId) => cancelRepo.mutate(taskId)}
          onRetry={(taskId) => retryRepo.mutate(taskId)}
          onSelectPath={(path) =>
            document
              .querySelector(`[data-testid="file-card-${CSS.escape(path)}"]`)
              ?.scrollIntoView({ block: "start", behavior: "smooth" })
          }
        />
      ) : null}
      {repoProgress?.task.finishedAt !== null && repoProgress ? (
        <div data-testid="content-merge-remaining">
          <Alert>
            任务结束后仍有 {actionable.length} 个文件待处理。
            {actionable.length ? " 剩余入口：" : ""}
            {actionable.slice(0, 6).map((row) => (
              <a
                key={row.path}
                href={`#file-card-${row.path}`}
                className="ml-1 text-primary underline decoration-primary/40 underline-offset-2"
                onClick={(event) => {
                  event.preventDefault();
                  document
                    .querySelector(`[data-testid="file-card-${CSS.escape(row.path)}"]`)
                    ?.scrollIntoView({ block: "start", behavior: "smooth" });
                }}
              >
                {row.path}
              </a>
            ))}
            {actionable.length > 6 ? ` 等 ${actionable.length} 项` : null}
          </Alert>
        </div>
      ) : null}

      <Card data-testid="content-merge-batch-toolbar">
        <CardContent className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium tabular-nums">已选 {selectedCount} 项</span>
            <span className="flex-1" />
            {source === "blog" ? (
              <Button
                size="sm"
                variant="outline"
                disabled={batchBusy || pushableIds.length === 0}
                onClick={() => selectAll(pushableIds)}
                data-testid="content-merge-select-push"
              >
                全选待推送（{pushableIds.length}）
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={batchBusy || pullableIds.length === 0}
              onClick={() => selectAll(pullableIds)}
              data-testid="content-merge-select-pull"
            >
              全选待拉取（{pullableIds.length}）
            </Button>
            {source === "blog" ? (
              <Button
                size="sm"
                variant="outline"
                disabled={batchBusy || mergeableIds.length === 0}
                onClick={() => selectAll(mergeableIds)}
                data-testid="content-merge-select-merge"
              >
                全选可合并（{mergeableIds.length}）
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={selectedCount === 0}
              onClick={() => setSelected(new Set())}
              data-testid="content-merge-clear"
            >
              清除
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {source === "blog" ? (
              <Button
                size="sm"
                disabled={batchBusy || selectedCount === 0}
                onClick={() => runBatch("push")}
                data-testid="content-merge-push-selected"
              >
                <Upload className="size-4" />
                推送所选
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={batchBusy || selectedCount === 0}
              onClick={() => runBatch("pull")}
              data-testid="content-merge-pull-selected"
            >
              <Download className="size-4" />
              拉取所选
            </Button>
            {source === "blog" ? (
              <Button
                size="sm"
                variant="outline"
                disabled={batchBusy || selectedCount === 0}
                onClick={() => runBatch("merge")}
                data-testid="content-merge-merge-selected"
              >
                <GitMerge className="size-4" />
                自动合并所选
              </Button>
            ) : null}
            {repoBusy ? (
              <span className="text-xs text-muted-foreground">
                内容仓库任务在途：批量操作暂停，等待任务结束后可重试。
              </span>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <div className="space-y-4">
        {actionable.length === 0 ? (
          <EmptyState
            title="没有待处理文件"
            description={
              source === "playbook" ? "内容库与执念远端一致。" : "内容库与内容仓库一致。"
            }
          />
        ) : (
          actionable.map((row) => {
            const contentId = row.item.contentId;
            const taskItem = taskItems.get(row.path);
            return (
              <FileCard
                key={`${row.path}|${row.item.remoteSha ?? "-"}|${row.item.localHash ?? "-"}|${row.item.baselineSha ?? "-"}`}
                row={row}
                diffKey={
                  source === "playbook"
                    ? `playbook:${row.item.remoteSha ?? "-"}:${row.item.localHash ?? "-"}:${row.item.baselineSha ?? "-"}`
                    : "blog"
                }
                getDiff={getDiff}
                decisionSides={source === "playbook" ? PLAYBOOK_DECISION_SIDES : undefined}
                saveEnabled={source === "blog" || playbookConflictPaths.has(row.path)}
                readOnly={source === "playbook"}
                mode={mode}
                onModeChange={setMode}
                onCount={onCount}
                onSave={(path, text) =>
                  resolve.mutate({ path, text, remoteSha: row.item.remoteSha })
                }
                onAdopt={(path, media) => adoptMedia.mutate({ path, media })}
                onMerge={() => {
                  if (contentId) merge.mutate({ ids: [contentId] });
                }}
                onPull={() => {
                  if (contentId) pull.mutate({ ids: [contentId] });
                }}
                onAccept={(path) => accept.mutate({ paths: [path] })}
                onRemove={(path) => remove.mutate({ paths: [path] })}
                busy={adoptMedia.isPending}
                selected={contentId ? selected.has(contentId) : false}
                onSelectChange={contentId ? (next) => toggleSelected(contentId, next) : undefined}
                taskItem={taskItem}
                taskBusy={
                  Boolean(taskItem) &&
                  repoBusy &&
                  (taskItem?.status === "running" ||
                    taskItem?.status === "pending" ||
                    row.path === repoProgress?.task.currentPath)
                }
              />
            );
          })
        )}
      </div>
    </div>
  );
}
