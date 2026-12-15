import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";

import { History, RefreshCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { adminApi, type ContentHistoryItemDto } from "@/lib/admin-api-client";
import { DateRangePicker } from "~/components/date-range-picker";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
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
import {
  ACTOR_LABELS,
  CHANGE_LABELS,
  DOMAIN_LABELS,
  type HistorySearch,
  historyRange,
  historySearchKey,
  label,
  normalizeHistorySearch,
  useHistorySearch,
} from "~/pages/history-shared";

const PAGE_SIZE = 30;

export function HistoryPage() {
  const navigate = useNavigate();
  const search = useHistorySearch();
  const [slugInput, setSlugInput] = useState(search.slug ?? "");
  const range = historyRange(search);

  const applySearch = useCallback(
    (patch: Partial<HistorySearch>) => {
      void navigate({
        to: "/history",
        search: normalizeHistorySearch({ ...search, ...patch }),
        replace: true,
      });
    },
    [navigate, search]
  );

  // The slug filter applies while typing; the query string keeps every filter shareable.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = slugInput.trim();
      if (next === (search.slug ?? "")) return;
      applySearch({ slug: next || undefined });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [applySearch, search.slug, slugInput]);
  // Browser navigation replaces the filter; typing keeps its own trailing spaces.
  useEffect(() => {
    setSlugInput((current) =>
      current.trim() === (search.slug ?? "") ? current : (search.slug ?? "")
    );
  }, [search.slug]);

  const scrollKey = `admin-history-scroll:${historySearchKey(search)}`;
  // Save on the way out: a scroll listener would record the zero position of the next page.
  const rememberScroll = () => {
    window.sessionStorage.setItem(scrollKey, String(window.scrollY));
  };

  const list = useInfiniteQuery({
    queryKey: [
      "content-history",
      search.domain ?? null,
      search.changeKind ?? null,
      search.slug ?? null,
      search.from ?? null,
      search.to ?? null,
    ],
    queryFn: ({ pageParam }) =>
      adminApi.listContentHistory({
        domain: search.domain,
        changeKind: search.changeKind,
        slug: search.slug,
        from: search.from,
        to: search.to,
        limit: PAGE_SIZE,
        cursor: pageParam ?? undefined,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    // Returning from a detail page must reuse the loaded pages, not refetch page one.
    staleTime: 60_000,
  });

  const restoredScroll = useRef(false);
  useEffect(() => {
    if (restoredScroll.current || !list.data) return;
    restoredScroll.current = true;
    const saved = window.sessionStorage.getItem(scrollKey);
    if (!saved) return;
    window.sessionStorage.removeItem(scrollKey);
    const top = Number(saved);
    if (!Number.isFinite(top) || top <= 0) return;
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => window.scrollTo({ top }))
    );
  }, [list.data, scrollKey]);

  const items: ContentHistoryItemDto[] = list.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="space-y-4" data-history-search={JSON.stringify(search)}>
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
            <Select
              value={search.domain ?? "all"}
              onValueChange={(value) =>
                applySearch({ domain: value === "all" ? undefined : value })
              }
              aria-label="内容域"
            >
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
            <Select
              value={search.changeKind ?? "all"}
              onValueChange={(value) =>
                applySearch({ changeKind: value === "all" ? undefined : value })
              }
              aria-label="变更类型"
            >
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
            <DateRangePicker
              value={range}
              onChange={(next) => applySearch({ from: next?.start, to: next?.end })}
              ariaLabel="时间范围"
            />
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
          ) : items.length === 0 ? (
            list.isError ? (
              <Alert tone="danger">{getErrorMessage(list.error)}</Alert>
            ) : (
              <EmptyState
                title="没有匹配的修订"
                description="最近三十天内没有符合筛选条件的变更。"
              />
            )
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
                        <Button asChild size="sm" variant="outline">
                          <Link
                            to="/history/$revisionId"
                            params={{ revisionId: item.id }}
                            search={search}
                            onClick={rememberScroll}
                          >
                            <History className="size-4" />
                            详情
                          </Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {list.isError && items.length > 0 ? (
            <Alert tone="danger">{getErrorMessage(list.error)}</Alert>
          ) : null}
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
    </div>
  );
}
