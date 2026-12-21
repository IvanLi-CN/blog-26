import { useQuery } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { useEffect, useState } from "react";
import { adminApi, type PlaybookObjectDetail } from "@/lib/admin-api-client";
import { Alert, Button, FieldLabel, Input, Select, Textarea } from "~/components/ui";

type RecordValue = Record<string, unknown>;

/** The draft record wins so the panel and its raw JSON show the same value. */
export function effectiveProjectRecord(detail: PlaybookObjectDetail): RecordValue | null {
  const recordFile = detail.draftFiles?.find((file) => file.path.endsWith(".json"));
  if (recordFile?.text) {
    try {
      const parsed: unknown = JSON.parse(recordFile.text);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
        return parsed as RecordValue;
    } catch {
      /* Malformed drafts are surfaced by validation; fall back to the source record. */
    }
  }
  return detail.source?.record ?? null;
}

export function PlaybookProjectRecordPanel({
  detail,
  pending,
  onSave,
}: {
  detail: PlaybookObjectDetail;
  pending: boolean;
  onSave?: (record: RecordValue) => void;
}) {
  const tagsQuery = useQuery({
    queryKey: ["admin-tags-overview"],
    queryFn: adminApi.getTagsOverview,
    staleTime: 60_000,
  });
  const tagSuggestions = (tagsQuery.data?.tagSummaries ?? []).map((tag) => tag.name);
  const record = effectiveProjectRecord(detail) ?? {};
  const [project, setProject] = useState(typeof record.project === "string" ? record.project : "");
  const [description, setDescription] = useState(
    typeof record.description === "string" ? record.description : ""
  );
  const [source, setSource] = useState(typeof record.source === "string" ? record.source : "");
  const [catalogVisibility, setCatalogVisibility] = useState(
    record.catalog_visibility === "public" || record.catalog_visibility === "private"
      ? record.catalog_visibility
      : ""
  );
  const [sourceVisibility, setSourceVisibility] = useState(
    record.source_visibility === "public" || record.source_visibility === "private"
      ? record.source_visibility
      : ""
  );
  const [stack, setStack] = useState(JSON.stringify(record.stack ?? {}, null, 2));
  const insights =
    record.insights && typeof record.insights === "object" && !Array.isArray(record.insights)
      ? (record.insights as RecordValue)
      : {};
  const [tags, setTags] = useState(
    Array.isArray(insights.tags)
      ? insights.tags.filter((tag) => typeof tag === "string").join(", ")
      : ""
  );
  const [error, setError] = useState<string | null>(null);
  const recordJson = JSON.stringify(record);

  useEffect(() => {
    const value = JSON.parse(recordJson) as RecordValue;
    const nextInsights =
      value.insights && typeof value.insights === "object" && !Array.isArray(value.insights)
        ? (value.insights as RecordValue)
        : {};
    setProject(typeof value.project === "string" ? value.project : "");
    setDescription(typeof value.description === "string" ? value.description : "");
    setSource(typeof value.source === "string" ? value.source : "");
    setCatalogVisibility(
      value.catalog_visibility === "public" || value.catalog_visibility === "private"
        ? value.catalog_visibility
        : ""
    );
    setSourceVisibility(
      value.source_visibility === "public" || value.source_visibility === "private"
        ? value.source_visibility
        : ""
    );
    setStack(JSON.stringify(value.stack ?? {}, null, 2));
    setTags(
      Array.isArray(nextInsights.tags)
        ? nextInsights.tags.filter((tag) => typeof tag === "string").join(", ")
        : ""
    );
    setError(null);
  }, [recordJson]);

  if (detail.kind !== "project") return null;

  const submit = () => {
    let stackValue: unknown;
    try {
      stackValue = JSON.parse(stack || "{}");
    } catch {
      setError("stack 必须是合法 JSON");
      return;
    }
    setError(null);
    if (!catalogVisibility || !sourceVisibility) {
      setError("目录可见性与来源可见性必须显式选择");
      return;
    }
    onSave?.({
      project,
      description,
      source,
      catalog_visibility: catalogVisibility,
      source_visibility: sourceVisibility,
      stack: stackValue,
      insights: {
        ...insights,
        tags: tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
      },
    });
  };

  return (
    <div className="space-y-3 rounded-2xl border border-border/50 p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">项目记录</h3>
        <span className="text-xs text-muted-foreground">slug 与生成记录由系统维护</span>
      </div>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <FieldLabel>项目名</FieldLabel>
          <Input
            value={project}
            aria-label="项目记录项目名"
            onChange={(event) => setProject(event.target.value)}
          />
        </div>
        <div>
          <FieldLabel>来源 URL</FieldLabel>
          <Input
            value={source}
            aria-label="项目记录来源 URL"
            onChange={(event) => setSource(event.target.value)}
          />
        </div>
        <div>
          <FieldLabel>目录可见性</FieldLabel>
          <Select
            value={catalogVisibility}
            onValueChange={(value) =>
              setCatalogVisibility(value === "public" || value === "private" ? value : "")
            }
          >
            <option value="">未设置</option>
            <option value="public">公开</option>
            <option value="private">私有</option>
          </Select>
        </div>
        <div>
          <FieldLabel>来源可见性</FieldLabel>
          <Select
            value={sourceVisibility}
            onValueChange={(value) =>
              setSourceVisibility(value === "public" || value === "private" ? value : "")
            }
          >
            <option value="">未设置</option>
            <option value="public">公开</option>
            <option value="private">私有</option>
          </Select>
        </div>
      </div>
      <div>
        <FieldLabel>简介</FieldLabel>
        <Input
          value={description}
          aria-label="项目记录简介"
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <div>
        <FieldLabel>标签（逗号分隔，来自共享标签集合）</FieldLabel>
        <Input
          value={tags}
          aria-label="项目记录标签"
          list="playbook-project-tag-options"
          onChange={(event) => setTags(event.target.value)}
        />
        <datalist id="playbook-project-tag-options">
          {tagSuggestions.map((tag) => (
            <option key={tag} value={tag} />
          ))}
        </datalist>
        <p className="mt-1 text-xs text-muted-foreground">
          项目标签只写入记录 insights.tags；正文 Taxonomy 不再声明标签。
        </p>
      </div>
      <div>
        <FieldLabel>技术栈 JSON</FieldLabel>
        <Textarea
          value={stack}
          rows={6}
          aria-label="项目记录技术栈"
          onChange={(event) => setStack(event.target.value)}
        />
      </div>
      <Button size="sm" disabled={pending || !onSave} onClick={submit}>
        <Save className="size-4" />
        保存项目记录
      </Button>
    </div>
  );
}
