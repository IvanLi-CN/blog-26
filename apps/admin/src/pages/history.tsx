import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { History, RefreshCcw } from "lucide-react";
import { useEffect, useState } from "react";
import {
  adminApi,
  type ContentHistoryDetailDto,
  type ContentHistoryItemDto,
} from "@/lib/admin-api-client";
import { DateRangePicker, type DateRangeValue } from "~/components/date-range-picker";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeBlock,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  EmptyState,
  FieldLabel,
  Input,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui";
import { formatDateTime, getErrorMessage, PageHeader } from "~/pages/helpers";

const DOMAIN_LABELS: Record<string, string> = {
  post: "文章",
  project: "项目",
  memo: "Memo",
  playbook_topic: "Playbook 主题",
  playbook_project: "Playbook 项目",
  playbook_policy: "Playbook 策略",
};

const CHANGE_LABELS: Record<string, string> = {
  create: "创建",
  update: "更新",
  publish: "发布",
  unpublish: "取消发布",
  archive: "归档",
  restore: "恢复",
  delete: "删除",
  repo_pull: "仓库拉取",
  repo_remote_delete: "仓库删除",
  create_draft: "新建草稿",
  update_draft: "更新草稿",
  withdraw: "撤回草稿",
  publish_batch: "批次发布",
  pull: "拉取",
  rollback: "回滚",
};

const ACTOR_LABELS: Record<string, string> = {
  admin: "管理员",
  mcp: "MCP",
  assistant: "助手",
  command: "命令",
  system: "系统",
};

const PAGE_SIZE = 30;

function label(map: Record<string, string>, value: string) {
  return map[value] ?? value;
}

function formatPayload(value: unknown) {
  if (value === null || value === undefined) return "（无）";
  return JSON.stringify(value, null, 2);
}

export function HistoryPage() {
  const [domain, setDomain] = useState("all");
  const [changeKind, setChangeKind] = useState("all");
  const [slugInput, setSlugInput] = useState(
    () => new URLSearchParams(window.location.search).get("slug") ?? ""
  );
  const [slug, setSlug] = useState(slugInput.trim());
  const [range, setRange] = useState<DateRangeValue | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  // The slug filter applies while typing; the URL keeps the current filter shareable.
  useEffect(() => {
    const timer = window.setTimeout(() => setSlug(slugInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [slugInput]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (slug) url.searchParams.set("slug", slug);
    else url.searchParams.delete("slug");
    if (url.href !== window.location.href)
      window.history.replaceState(window.history.state, "", url);
  }, [slug]);

  const list = useInfiniteQuery({
    queryKey: [
      "content-history",
      domain,
      changeKind,
      slug,
      range?.start ?? null,
      range?.end ?? null,
    ],
    queryFn: ({ pageParam }) =>
      adminApi.listContentHistory({
        domain: domain === "all" ? undefined : domain,
        changeKind: changeKind === "all" ? undefined : changeKind,
        slug: slug || undefined,
        from: range?.start,
        to: range?.end,
        limit: PAGE_SIZE,
        cursor: pageParam ?? undefined,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });

  const detail = useQuery({
    queryKey: ["content-history-detail", selected],
    queryFn: () => adminApi.getContentHistoryRevision(selected as string),
    enabled: selected !== null,
  });

  const items: ContentHistoryItemDto[] = list.data?.pages.flatMap((page) => page.items) ?? [];
  const detailData: ContentHistoryDetailDto | undefined = detail.data;

  return (
    <div className="space-y-4">
      <PageHeader
        title="内容修订历史"
        description="最近三十天的内容变更快照。只读，不提供删除或回滚。"
        actions={
          <Button variant="outline" onClick={() => void list.refetch()} disabled={list.isFetching}>
            <RefreshCcw className="size-4" />
            刷新
          </Button>
        }
      />

      <Card>
        <CardHeader className="gap-2">
          <CardTitle className="text-base">筛选</CardTitle>
          <CardDescription>
            按内容域、变更类型、时间范围与 slug 过滤；列表不返回正文。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <FieldLabel>内容域</FieldLabel>
            <Select value={domain} onValueChange={setDomain} aria-label="内容域">
              <option value="all">全部内容域</option>
              {Object.entries(DOMAIN_LABELS).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <FieldLabel>变更类型</FieldLabel>
            <Select value={changeKind} onValueChange={setChangeKind} aria-label="变更类型">
              <option value="all">全部变更类型</option>
              {Object.entries(CHANGE_LABELS).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <FieldLabel>时间范围</FieldLabel>
            <DateRangePicker value={range} onChange={setRange} aria-label="时间范围" />
          </div>
          <div>
            <FieldLabel>Slug</FieldLabel>
            <Input
              value={slugInput}
              onChange={(event) => setSlugInput(event.target.value)}
              placeholder="按 slug 过滤，输入即生效"
              aria-label="slug"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="gap-2">
          <CardTitle className="text-base">修订记录</CardTitle>
          <CardDescription>共加载 {items.length} 条；过期记录由每日清理任务回收。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {list.isPending ? (
            <Skeleton className="h-40 w-full" />
          ) : list.isError ? (
            <Alert tone="danger">{getErrorMessage(list.error)}</Alert>
          ) : items.length === 0 ? (
            <EmptyState title="没有匹配的修订" description="最近三十天内没有符合筛选条件的变更。" />
          ) : (
            <div className="overflow-x-auto admin-scrollbar">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>时间</TableHead>
                    <TableHead>内容域</TableHead>
                    <TableHead>Slug</TableHead>
                    <TableHead>变更</TableHead>
                    <TableHead>来源</TableHead>
                    <TableHead>原因</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {formatDateTime(item.createdAt)}
                      </TableCell>
                      <TableCell>{label(DOMAIN_LABELS, item.domain)}</TableCell>
                      <TableCell className="font-mono text-xs">{item.slug}</TableCell>
                      <TableCell>
                        <Badge tone="outline">{label(CHANGE_LABELS, item.changeKind)}</Badge>
                      </TableCell>
                      <TableCell className="text-sm">
                        {label(ACTOR_LABELS, item.actorKind)}
                        {item.tool ? ` · ${item.tool}` : ""}
                      </TableCell>
                      <TableCell className="max-w-[16rem] truncate text-sm text-muted-foreground">
                        {item.reason ?? "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant="outline" onClick={() => setSelected(item.id)}>
                          <History className="size-4" />
                          详情
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {list.hasNextPage ? (
            <Button
              variant="outline"
              onClick={() => void list.fetchNextPage()}
              disabled={list.isFetchingNextPage}
            >
              加载更多
            </Button>
          ) : null}
        </CardContent>
      </Card>

      <Dialog
        open={selected !== null}
        onOpenChange={(open) => (open ? undefined : setSelected(null))}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>修订详情</DialogTitle>
            <DialogDescription>
              {detailData
                ? `${label(DOMAIN_LABELS, detailData.domain)} · ${detailData.slug} · 第 ${detailData.revision} 条`
                : "读取中"}
            </DialogDescription>
          </DialogHeader>
          {detail.isPending && selected !== null ? (
            <Skeleton className="h-40 w-full" />
          ) : detail.isError ? (
            <Alert tone="danger">{getErrorMessage(detail.error)}</Alert>
          ) : detailData ? (
            <div className="space-y-4">
              <dl className="grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">时间</dt>
                  <dd>{formatDateTime(detailData.createdAt)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">变更</dt>
                  <dd>{label(CHANGE_LABELS, detailData.changeKind)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">来源</dt>
                  <dd>
                    {label(ACTOR_LABELS, detailData.actorKind)} · {detailData.surface}
                    {detailData.tool ? ` · ${detailData.tool}` : ""}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">操作者</dt>
                  <dd>{detailData.actorId ?? "—"}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-muted-foreground">更改原因</dt>
                  <dd className="whitespace-pre-wrap">{detailData.reason ?? "—"}</dd>
                </div>
              </dl>

              {detailData.media.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium">媒体引用</p>
                  <ul className="space-y-1 text-xs">
                    {detailData.media.map((entry) => (
                      <li key={`${entry.role}:${entry.path}`} className="flex items-center gap-2">
                        <Badge tone={entry.available ? "success" : "danger"}>
                          {entry.available ? "可用" : "缺失"}
                        </Badge>
                        <span className="font-mono">{entry.path}</span>
                        <span className="text-muted-foreground">{entry.role}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="grid gap-3 lg:grid-cols-2">
                <div className="space-y-1">
                  <p className="text-sm font-medium">变更前</p>
                  <CodeBlock>{formatPayload(detailData.before)}</CodeBlock>
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-medium">变更后</p>
                  <CodeBlock>{formatPayload(detailData.after)}</CodeBlock>
                </div>
              </div>

              {detailData.before || detailData.after ? (
                <Button variant="outline" asChild>
                  <a href={`/admin/posts/editor?revision=${encodeURIComponent(detailData.id)}`}>
                    {detailData.before
                      ? "以变更前快照新建未保存草稿"
                      : "以变更后快照新建未保存草稿"}
                  </a>
                </Button>
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
