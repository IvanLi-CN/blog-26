import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";

import { ArrowLeft, FilePlus2 } from "lucide-react";
import { useMemo, useState } from "react";
import { AdminApiError, adminApi } from "@/lib/admin-api-client";
import { useAppShellSidebar } from "~/components/app-shell";
import {
  ContentRevisionDocumentView,
  RevisionFileTree,
  revisionDocumentStatus,
} from "~/components/content-revision-diff";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  Disclosure,
  EmptyState,
  Skeleton,
} from "~/components/ui";
import { formatDateTime, getErrorMessage, PageHeader } from "~/pages/helpers";
import {
  ACTOR_LABELS,
  CHANGE_LABELS,
  DOMAIN_LABELS,
  label,
  useHistorySearch,
} from "~/pages/history-shared";

/** A missing record is a documented outcome, not a failure to report as an error. */
function isMissingRevision(error: unknown) {
  return error instanceof AdminApiError && (error.status === 404 || error.code === "NOT_FOUND");
}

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
  const missing = detail.isError && isMissingRevision(detail.error);
  const revision = detail.data;
  const documents = useMemo(() => revision?.documents ?? [], [revision]);
  const defaultPath = documents.find((file) => file.changed)?.path ?? documents[0]?.path ?? "";
  const [selectedPath, setSelectedPath] = useState("");
  const activePath = documents.some((file) => file.path === selectedPath)
    ? selectedPath
    : defaultPath;
  const selected = documents.find((file) => file.path === activePath) ?? null;
  const fallbackOnly = !documents.some((file) => file.after !== null);

  const sidebarPanel = useMemo(
    () =>
      revision && documents.length > 0
        ? {
            label: "修订文件",
            description: `${revision.slug} · 第 ${revision.revision} 条`,
            preferredMode: "route" as const,
            content: (
              <RevisionFileTree
                documents={documents}
                changeKind={revision.changeKind}
                selectedPath={activePath}
                onSelect={setSelectedPath}
              />
            ),
          }
        : null,
    [revision, documents, activePath]
  );
  useAppShellSidebar(sidebarPanel);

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
              <>
                {revision.before ? (
                  <Button asChild {...(revision.after ? { variant: "outline" as const } : {})}>
                    <a
                      href={`/admin/posts/editor?revision=${encodeURIComponent(revision.id)}&side=before`}
                    >
                      <FilePlus2 className="size-4" />
                      以变更前快照新建草稿
                    </a>
                  </Button>
                ) : null}
                {revision.after ? (
                  <Button asChild>
                    <a
                      href={`/admin/posts/editor?revision=${encodeURIComponent(revision.id)}&side=after`}
                    >
                      <FilePlus2 className="size-4" />
                      以变更后快照新建草稿
                    </a>
                  </Button>
                ) : null}
              </>
            ) : null}
          </>
        }
      />

      {detail.isPending ? (
        <Skeleton className="h-64 w-full" />
      ) : missing ? (
        <EmptyState title="修订不存在" description="该记录可能已超过保留期。" />
      ) : detail.isError ? (
        <Alert tone="danger">{getErrorMessage(detail.error)}</Alert>
      ) : revision ? (
        <Card className="overflow-hidden">
          <div className="flex flex-col gap-2 border-b border-border/50 bg-muted/20 px-6 py-4 lg:px-5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Badge tone="outline">{label(CHANGE_LABELS, revision.changeKind)}</Badge>
              <span className="text-sm tabular-nums">{formatDateTime(revision.createdAt)}</span>
              <span aria-hidden className="text-xs text-muted-foreground">
                ·
              </span>
              <span className="text-sm">{label(ACTOR_LABELS, revision.actorKind)}</span>
              <span aria-hidden className="text-xs text-muted-foreground">
                ·
              </span>
              <span className="font-mono text-xs">{revision.surface}</span>
              {revision.tool ? (
                <span className="font-mono text-xs text-muted-foreground">{revision.tool}</span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {revision.actorId ? (
                <span className="break-all font-mono">{revision.actorId}</span>
              ) : null}
              {revision.batchId ? (
                <span className="break-all font-mono">批次 {revision.batchId}</span>
              ) : null}
              {revision.requestId ? (
                <span className="break-all font-mono">请求 {revision.requestId}</span>
              ) : null}
              {revision.approvalId ? (
                <span className="break-all font-mono">审批 {revision.approvalId}</span>
              ) : null}
              <span className="font-mono" title={revision.contentHash}>
                指纹 {revision.contentHash.slice(0, 12)}
              </span>
            </div>
          </div>

          {revision.reason ? (
            <div className="border-b border-border/50 px-6 py-3 lg:px-5">
              <div className="text-xs text-muted-foreground">更改原因</div>
              <p className="mt-1 whitespace-pre-wrap text-sm">{revision.reason}</p>
            </div>
          ) : null}

          <CardContent className="space-y-5 py-5">
            {revision.payloadUnavailable ? (
              <Alert tone="warning">
                修订正文不可用：payload
                文件记录缺失或摘要不符。元数据仍可读，正文不会用其他字节替代。
              </Alert>
            ) : null}
            {revision.afterUnavailable ? (
              <Alert tone="warning">
                变更后状态不可用：下一条修订的 payload 文件记录缺失或摘要不符。
              </Alert>
            ) : null}
            <div className="space-y-2">
              {selected ? (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="min-w-0 break-all font-mono text-xs font-medium">
                      {selected.path}
                    </h2>
                    <Badge tone="outline">
                      {revisionDocumentStatus(selected, revision.changeKind)}
                    </Badge>
                  </div>
                  <ContentRevisionDocumentView
                    file={selected}
                    changeKind={revision.changeKind}
                    fallbackOnly={fallbackOnly}
                  />
                </>
              ) : (
                <p className="text-sm text-muted-foreground">这条修订没有可比较的内容文档。</p>
              )}
            </div>

            {revision.media.length > 0 ? (
              <Disclosure
                summary={`媒体引用 ${revision.media.length} 项`}
                summaryClassName="text-xs"
              >
                <ul className="space-y-2">
                  {revision.media.map((entry) => (
                    <li
                      key={`${entry.role}:${entry.path}`}
                      className="flex flex-wrap items-center gap-2 text-xs"
                    >
                      <Badge tone={entry.available ? "success" : "danger"}>
                        {entry.available ? "可用" : "缺失"}
                      </Badge>
                      <span className="font-mono break-all">{entry.path}</span>
                      <span className="text-muted-foreground">
                        {entry.role}
                        {entry.sha256 ? ` · ${entry.sha256.slice(0, 12)}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </Disclosure>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <EmptyState title="修订不存在" description="该记录可能已超过保留期。" />
      )}
    </div>
  );
}
