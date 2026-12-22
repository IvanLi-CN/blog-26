import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { WandSparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { adminApi, type TagDescriptionsResponse } from "@/lib/admin-api-client";
import { type LlmModelSource, toBuiltinLlmModelOptions } from "@/lib/llm-models";
import { normalizeTagPath } from "@/lib/tag-directory";
import type { TagGroup } from "@/types/tag-groups";
import { LlmModelPicker } from "~/components/llm-model-picker";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  FieldLabel,
  Input,
  Textarea,
} from "~/components/ui";
import { getErrorMessage, PageHeader } from "~/pages/helpers";

function dormantTagKey(tag: string): string {
  return normalizeTagPath(tag) || tag.trim();
}

export function TagsPage() {
  const queryClient = useQueryClient();
  const overviewQuery = useQuery({
    queryKey: ["admin-tags-overview"],
    queryFn: adminApi.getTagsOverview,
  });
  const descriptionsQuery = useQuery({
    queryKey: ["admin-tag-descriptions"],
    queryFn: adminApi.getTagDescriptions,
  });
  const [descriptionDraft, setDescriptionDraft] = useState<Record<string, string>>({});
  const dirtyDescriptionsRef = useRef(new Set<string>());
  const [pendingDescriptionTags, setPendingDescriptionTags] = useState<Set<string>>(
    () => new Set()
  );
  const [pendingDormantTagKeys, setPendingDormantTagKeys] = useState<Set<string>>(() => new Set());
  const [descriptionErrors, setDescriptionErrors] = useState<Record<string, string>>({});
  const clearDescriptionError = (tag: string) => {
    setDescriptionErrors((current) => {
      if (!(tag in current)) return current;
      const next = { ...current };
      delete next[tag];
      return next;
    });
  };
  const setDescriptionPending = (tag: string, pending: boolean) => {
    setPendingDescriptionTags((current) => {
      const next = new Set(current);
      if (pending) next.add(tag);
      else next.delete(tag);
      return next;
    });
  };
  const setDormantRemovalPending = (tag: string, pending: boolean) => {
    const key = dormantTagKey(tag);
    setPendingDormantTagKeys((current) => {
      const next = new Set(current);
      if (pending) next.add(key);
      else next.delete(key);
      return next;
    });
  };
  useEffect(() => {
    const server = descriptionsQuery.data?.descriptions ?? {};
    setDescriptionDraft((current) => {
      const next: Record<string, string> = {};
      for (const [tag, value] of Object.entries(server)) {
        next[tag] = dirtyDescriptionsRef.current.has(tag) ? (current[tag] ?? value) : value;
      }
      for (const [tag, value] of Object.entries(current)) {
        if (dirtyDescriptionsRef.current.has(tag) && !(tag in next)) next[tag] = value;
      }
      return next;
    });
  }, [descriptionsQuery.data]);
  const descriptionMutation = useMutation({
    mutationFn: adminApi.saveTagDescription,
    onMutate: (variables) => {
      setDescriptionPending(variables.tag, true);
      clearDescriptionError(variables.tag);
    },
    onSuccess: (_data, variables) => {
      setDescriptionDraft((current) => {
        if ((current[variables.tag] ?? "") === variables.description) {
          dirtyDescriptionsRef.current.delete(variables.tag);
        }
        return current;
      });
      clearDescriptionError(variables.tag);
      setNotice("标签描述已保存。\n公开标签详情会展示该描述。");
      queryClient.invalidateQueries({ queryKey: ["admin-tag-descriptions"] });
    },
    onError: (error, variables) => {
      if (variables) {
        setDescriptionErrors((current) => ({
          ...current,
          [variables.tag]: getErrorMessage(error),
        }));
      }
    },
    onSettled: (_data, _error, variables) => {
      if (variables) setDescriptionPending(variables.tag, false);
    },
  });
  const removeDormantMutation = useMutation({
    mutationFn: adminApi.removeDormantTagEnhancement,
    onMutate: (tag) => {
      setDormantRemovalPending(tag, true);
    },
    onSuccess: (_data, tag) => {
      const key = dormantTagKey(tag);
      dirtyDescriptionsRef.current.delete(key);
      dirtyDescriptionsRef.current.delete(tag);
      setDescriptionDraft((current) => {
        if (!(key in current) && !(tag in current)) return current;
        const next = { ...current };
        delete next[key];
        delete next[tag];
        return next;
      });
      clearDescriptionError(key);
      clearDescriptionError(tag);
      queryClient.setQueryData<TagDescriptionsResponse>(["admin-tag-descriptions"], (current) => {
        if (!current) return current;
        const descriptions = { ...current.descriptions };
        delete descriptions[key];
        delete descriptions[tag];
        return {
          ...current,
          descriptions,
          dormant: current.dormant.filter((row) => row.id !== tag && dormantTagKey(row.id) !== key),
        };
      });
      setNotice("已清理休眠的标签增强信息。");
      queryClient.invalidateQueries({ queryKey: ["admin-tag-descriptions"] });
    },
    onSettled: (_data, _error, tag) => {
      if (tag) setDormantRemovalPending(tag, false);
    },
  });
  const [targetGroups, setTargetGroups] = useState("8");
  const [model, setModel] = useState("");
  const [modelSource, setModelSource] = useState<LlmModelSource>("upstream");
  const [draftJson, setDraftJson] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const builtinModelOptions = useMemo(() => toBuiltinLlmModelOptions(), []);
  const upstreamModelsQuery = useQuery({
    queryKey: ["admin-llm-models", "upstream"],
    queryFn: () => adminApi.getLlmModels("upstream"),
    enabled: modelSource === "upstream",
    retry: false,
  });

  useEffect(() => {
    if (!overviewQuery.data) return;
    setDraftJson(JSON.stringify(overviewQuery.data.groups, null, 2));
    setModel(overviewQuery.data.initialModel ?? "");
  }, [overviewQuery.data]);

  useEffect(() => {
    if (modelSource !== "builtin") return;
    if (model && !builtinModelOptions.some((option) => option.id === model)) {
      setModel("");
    }
  }, [builtinModelOptions, model, modelSource]);

  const organizeMutation = useMutation({
    mutationFn: () =>
      adminApi.organizeTags({
        targetGroups: Number(targetGroups) || undefined,
        model: model || undefined,
        persist: false,
      }),
    onSuccess: (data) => {
      if (data.data?.groups) {
        setDraftJson(JSON.stringify(data.data.groups, null, 2));
      }
      setNotice(data.data?.notes ?? "AI 已返回新的分组建议。\n记得检查 JSON 后再保存。");
    },
  });

  const saveMutation = useMutation({
    mutationFn: (groups: TagGroup[]) => adminApi.saveTagGroups(groups),
    onSuccess: () => {
      setNotice("标签分组已保存。\n公开站下一次读取配置时会拿到最新结果。");
      queryClient.invalidateQueries({ queryKey: ["admin-tags-overview"] });
    },
  });

  const descriptionTags = useMemo(
    () =>
      Array.from(
        new Set([
          ...(overviewQuery.data?.tagSummaries ?? []).map((tag) => tag.name),
          ...Object.keys(descriptionsQuery.data?.descriptions ?? {}),
        ])
      ).sort((a, b) => a.localeCompare(b)),
    [overviewQuery.data?.tagSummaries, descriptionsQuery.data?.descriptions]
  );

  const ungroupedTags = useMemo(() => {
    const grouped = new Set((overviewQuery.data?.groups ?? []).flatMap((group) => group.tags));
    return (overviewQuery.data?.tagSummaries ?? []).filter((tag) => !grouped.has(tag.name));
  }, [overviewQuery.data]);

  function handleSave() {
    try {
      const parsed = JSON.parse(draftJson) as TagGroup[];
      saveMutation.mutate(parsed);
    } catch (error) {
      setNotice(`JSON 解析失败：${getErrorMessage(error)}`);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="标签分组"
        description="整理标签分组，保存后用于公开站归类展示。"
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => organizeMutation.mutate()}
              disabled={organizeMutation.isPending}
            >
              <WandSparkles className="size-4" />
              {organizeMutation.isPending ? "生成中" : "AI 重新分组"}
            </Button>
            <Button onClick={handleSave} disabled={saveMutation.isPending}>
              保存分组
            </Button>
          </>
        }
      />

      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {overviewQuery.error ? (
        <Alert tone="danger">{getErrorMessage(overviewQuery.error)}</Alert>
      ) : null}
      {organizeMutation.error ? (
        <Alert tone="danger">{getErrorMessage(organizeMutation.error)}</Alert>
      ) : null}
      {saveMutation.error ? (
        <Alert tone="danger">{getErrorMessage(saveMutation.error)}</Alert>
      ) : null}
      {Object.entries(descriptionErrors).map(([tag, message]) => (
        <Alert key={tag} tone="danger">
          {tag}：{message}
        </Alert>
      ))}
      {descriptionsQuery.error ? (
        <Alert tone="danger">{getErrorMessage(descriptionsQuery.error)}</Alert>
      ) : null}
      {removeDormantMutation.error ? (
        <Alert tone="danger">{getErrorMessage(removeDormantMutation.error)}</Alert>
      ) : null}

      <Card>
        <CardContent className="grid gap-4 p-5 lg:grid-cols-[180px_360px_minmax(0,1fr)]">
          <div>
            <FieldLabel>目标分组数</FieldLabel>
            <Input value={targetGroups} onChange={(event) => setTargetGroups(event.target.value)} />
          </div>
          <div>
            <LlmModelPicker
              source={modelSource}
              onSourceChange={setModelSource}
              onRefreshUpstream={() => {
                void upstreamModelsQuery.refetch();
              }}
              value={model}
              onValueChange={setModel}
              models={
                modelSource === "builtin"
                  ? builtinModelOptions
                  : (upstreamModelsQuery.data?.models ?? [])
              }
              isLoading={modelSource === "upstream" && upstreamModelsQuery.isLoading}
              error={
                modelSource === "upstream" && upstreamModelsQuery.error
                  ? getErrorMessage(upstreamModelsQuery.error)
                  : null
              }
              preferredCapability="chat"
            />
          </div>
          <div className="text-sm text-muted-foreground">
            当前标签总数：
            <span className="ml-1 font-medium text-foreground">
              {overviewQuery.data?.tagSummaries.length ?? 0}
            </span>
            <span className="mx-2">·</span>
            已配置分组：
            <span className="ml-1 font-medium text-foreground">
              {overviewQuery.data?.groups.length ?? 0}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>标签描述</CardTitle>
          <CardDescription>
            描述属于标签增强信息，只影响公开展示，不改变标签身份、成员或计数。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {descriptionsQuery.isLoading ? (
            <p className="text-sm text-muted-foreground">正在加载标签描述…</p>
          ) : descriptionsQuery.error ? (
            <p className="text-sm text-muted-foreground">无法读取标签描述。</p>
          ) : (
            <div className="max-h-[320px] space-y-2 overflow-auto pr-1">
              {descriptionTags.map((tag) => {
                const pending = pendingDescriptionTags.has(tag);
                const dormantPending = pendingDormantTagKeys.has(dormantTagKey(tag));
                return (
                  <div key={tag} className="flex flex-wrap items-center gap-2">
                    <code className="min-w-[160px] text-xs text-muted-foreground">{tag}</code>
                    <Input
                      className="min-w-[240px] flex-1"
                      value={descriptionDraft[tag] ?? ""}
                      disabled={!descriptionsQuery.data || pending || dormantPending}
                      onChange={(event) => {
                        dirtyDescriptionsRef.current.add(tag);
                        setDescriptionDraft((current) => ({
                          ...current,
                          [tag]: event.target.value,
                        }));
                      }}
                      placeholder="Markdown 描述（可留空）"
                    />
                    <Button
                      size="sm"
                      disabled={!descriptionsQuery.data || pending || dormantPending}
                      onClick={() =>
                        descriptionMutation.mutate({
                          tag,
                          description: descriptionDraft[tag] ?? "",
                        })
                      }
                    >
                      {pending ? "保存中" : "保存"}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>未关联标签的增强信息</CardTitle>
          <CardDescription>
            当前没有任何内容引用、但仍保留图标/分组/描述的标签。它们不会出现在公开页或推荐中；如需清理请手动处理内容或增强信息。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {descriptionsQuery.isLoading ? (
            <p className="text-sm text-muted-foreground">正在加载休眠增强信息…</p>
          ) : descriptionsQuery.error ? (
            <p className="text-sm text-muted-foreground">无法读取休眠增强信息。</p>
          ) : (descriptionsQuery.data?.dormant ?? []).length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {(descriptionsQuery.data?.dormant ?? []).map((row) => (
                <div key={row.id} className="flex items-center gap-1.5">
                  <Badge tone="muted">
                    {row.id}
                    {row.categoryTitle ? ` · ${row.categoryTitle}` : ""}
                  </Badge>
                  {row.icon ? (
                    <span className="text-xs text-muted-foreground">{row.icon}</span>
                  ) : null}
                  {row.description ? (
                    <span
                      className="max-w-[220px] truncate text-xs text-muted-foreground"
                      title={row.description}
                    >
                      {row.description}
                    </span>
                  ) : null}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={
                      removeDormantMutation.isPending ||
                      pendingDescriptionTags.has(dormantTagKey(row.id))
                    }
                    onClick={() => {
                      const details = [row.categoryTitle, row.icon, row.description]
                        .filter(Boolean)
                        .join(" · ");
                      const message = `清理休眠增强信息“${row.id}”${details ? `（${details}）` : ""}？`;
                      if (
                        typeof window === "undefined" ||
                        typeof window.confirm !== "function" ||
                        window.confirm(message)
                      ) {
                        removeDormantMutation.mutate(row.id);
                      }
                    }}
                  >
                    清理
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">没有休眠的增强信息。</p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 xl:grid-cols-[360px_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>当前分组预览</CardTitle>
            <CardDescription>只读概览，便于快速检查覆盖情况。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {(overviewQuery.data?.groups ?? []).map((group) => (
              <div
                key={group.key}
                className="rounded-3xl bg-muted/46 p-4 shadow-inner shadow-shadow-inset"
              >
                <div className="font-medium">{group.title}</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {group.tags.slice(0, 16).map((tag) => (
                    <Badge key={tag} tone="outline">
                      {tag}
                    </Badge>
                  ))}
                  {group.tags.length > 16 ? (
                    <Badge tone="muted">+{group.tags.length - 16}</Badge>
                  ) : null}
                </div>
              </div>
            ))}

            {ungroupedTags.length > 0 ? (
              <div className="rounded-3xl border border-dashed border-border/70 bg-muted/30 p-4">
                <div className="font-medium">未分组标签</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {ungroupedTags.slice(0, 20).map((tag) => (
                    <Badge key={tag.name} tone="warning">
                      {tag.name}
                    </Badge>
                  ))}
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>可编辑 JSON</CardTitle>
            <CardDescription>检查分组内容，调整后保存。</CardDescription>
          </CardHeader>
          <CardContent>
            <Textarea
              className="min-h-[620px] font-mono text-xs"
              value={draftJson}
              onChange={(event) => setDraftJson(event.target.value)}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
