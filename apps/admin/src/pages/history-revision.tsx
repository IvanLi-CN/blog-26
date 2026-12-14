import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";

import { ArrowLeft, FilePlus2 } from "lucide-react";
import { adminApi } from "@/lib/admin-api-client";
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
  EmptyState,
  Skeleton,
} from "~/components/ui";
import { formatDateTime, getErrorMessage, PageHeader } from "~/pages/helpers";
import {
  ACTOR_LABELS,
  CHANGE_LABELS,
  DOMAIN_LABELS,
  formatPayload,
  label,
  useHistorySearch,
} from "~/pages/history-shared";

export function HistoryRevisionPage() {
  const { revisionId } = useParams({ from: "/history/$revisionId" });
  const search = useHistorySearch();

  const detail = useQuery({
    queryKey: ["content-history-detail", revisionId],
    queryFn: () => adminApi.getContentHistoryRevision(revisionId),
    staleTime: 60_000,
    // The record is immutable; a missing id cannot become valid within a retry window.
    retry: false,
  });
  const revision = detail.data;

  return (
    <div className="space-y-4">
      <PageHeader
        title="修订详情"
        description={
          revision
            ? `${label(DOMAIN_LABELS, revision.domain)} · ${revision.slug} · 第 ${revision.revision} 条`
            : "读取修订快照与媒体引用。"
        }
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/history" search={search}>
                <ArrowLeft className="size-4" />
                返回列表
              </Link>
            </Button>
            {revision?.domain === "post" && (revision.before || revision.after) ? (
              <Button asChild>
                <a href={`/admin/posts/editor?revision=${encodeURIComponent(revision.id)}`}>
                  <FilePlus2 className="size-4" />
                  {revision.before ? "以变更前快照新建草稿" : "以变更后快照新建草稿"}
                </a>
              </Button>
            ) : null}
          </>
        }
      />

      {detail.isPending ? (
        <Skeleton className="h-64 w-full" />
      ) : detail.isError ? (
        <Alert tone="danger">{getErrorMessage(detail.error)}</Alert>
      ) : revision ? (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] xl:items-start">
          <div className="min-w-0 space-y-4 xl:sticky xl:top-4">
            <Card>
              <CardHeader className="gap-1">
                <CardTitle className="text-base">变更信息</CardTitle>
                <CardDescription>记录来源与完整内容指纹。</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm">
                <div>
                  <div className="text-xs text-muted-foreground">时间</div>
                  <div className="mt-1">{formatDateTime(revision.createdAt)}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">变更</div>
                  <div className="mt-1">
                    <Badge tone="outline">{label(CHANGE_LABELS, revision.changeKind)}</Badge>
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">来源</div>
                  <div className="mt-1 break-words">
                    {label(ACTOR_LABELS, revision.actorKind)} · {revision.surface}
                    {revision.tool ? ` · ${revision.tool}` : ""}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">操作者</div>
                  <div className="mt-1 break-all font-mono text-xs">{revision.actorId ?? "—"}</div>
                </div>
                {revision.batchId ? (
                  <div>
                    <div className="text-xs text-muted-foreground">批次</div>
                    <div className="mt-1 break-all font-mono text-xs">{revision.batchId}</div>
                  </div>
                ) : null}
                {revision.requestId ? (
                  <div>
                    <div className="text-xs text-muted-foreground">请求</div>
                    <div className="mt-1 break-all font-mono text-xs">{revision.requestId}</div>
                  </div>
                ) : null}
                <div>
                  <div className="text-xs text-muted-foreground">内容指纹</div>
                  <div className="mt-1 break-all font-mono text-xs">{revision.contentHash}</div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="gap-1">
                <CardTitle className="text-base">更改原因</CardTitle>
                <CardDescription>MCP 发起变更时必填；其他入口可省略。</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="whitespace-pre-wrap text-sm">{revision.reason ?? "—"}</p>
              </CardContent>
            </Card>

            {revision.media.length > 0 ? (
              <Card>
                <CardHeader className="gap-1">
                  <CardTitle className="text-base">媒体引用</CardTitle>
                  <CardDescription>快照固定使用的路径与字节摘要。</CardDescription>
                </CardHeader>
                <CardContent>
                  <ul className="space-y-2">
                    {revision.media.map((entry) => (
                      <li key={`${entry.role}:${entry.path}`} className="space-y-1 text-xs">
                        <div className="flex items-center gap-2">
                          <Badge tone={entry.available ? "success" : "danger"}>
                            {entry.available ? "可用" : "缺失"}
                          </Badge>
                          <span className="font-mono break-all">{entry.path}</span>
                        </div>
                        <div className="text-muted-foreground">
                          {entry.role}
                          {entry.sha256 ? ` · ${entry.sha256.slice(0, 12)}` : ""}
                        </div>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            ) : null}
          </div>

          <div className="min-w-0 space-y-4">
            <Card>
              <CardHeader className="gap-1">
                <CardTitle className="text-base">变更前</CardTitle>
                <CardDescription>创建修订没有变更前状态。</CardDescription>
              </CardHeader>
              <CardContent>
                <CodeBlock className="max-h-[70vh] overflow-y-auto">
                  {formatPayload(revision.before)}
                </CodeBlock>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="gap-1">
                <CardTitle className="text-base">变更后</CardTitle>
                <CardDescription>删除修订没有变更后状态。</CardDescription>
              </CardHeader>
              <CardContent>
                <CodeBlock className="max-h-[70vh] overflow-y-auto">
                  {formatPayload(revision.after)}
                </CodeBlock>
              </CardContent>
            </Card>
          </div>
        </div>
      ) : (
        <EmptyState title="修订不存在" description="该记录可能已超过保留期。" />
      )}
    </div>
  );
}
