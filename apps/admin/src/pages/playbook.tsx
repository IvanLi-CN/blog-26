import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { load as loadYaml } from "js-yaml";
import { ArrowRightLeft, FolderTree, History, Plus, Save, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  adminApi,
  type PlaybookCreateRequest,
  type PlaybookMergeChoice,
  type PlaybookMergeConflict,
  type PlaybookObjectDetail,
  type PlaybookObjectKind,
  type PlaybookObjectSummary,
  type PlaybookPreviewView,
  type PlaybookPublishResult,
  type PlaybookResourceView,
  type PlaybookSourceProgress,
  type PlaybookStatusResult,
} from "@/lib/admin-api-client";
import { ContentTextDiff } from "~/components/content-text-diff";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  ConfirmDialog,
  Disclosure,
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
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "~/components/ui";
import { formatDateTime, getErrorMessage, PageHeader } from "~/pages/helpers";
import { effectiveProjectRecord, PlaybookProjectRecordPanel } from "./playbook-record-panel";

const KIND_ORDER: PlaybookObjectKind[] = ["topic", "project", "policy"];

export const PLAYBOOK_KIND_LABELS: Record<PlaybookObjectKind, string> = {
  topic: "主题",
  project: "项目实践",
  policy: "规则",
};

const KIND_GROUP_DESCRIPTIONS: Record<PlaybookObjectKind, string> = {
  topic: "Topic 正文与分类",
  project: "项目实践快照",
  policy: "Policy Skill 指令与资源",
};

const OPERATION_LABELS: Record<string, string> = {
  create: "新建",
  update: "修改",
  delete: "删除",
  move: "移动",
};

const DRAFT_STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  pushed: "已推送",
  adopted: "已采用",
  conflict: "冲突",
  "upstream-failed": "上游失败",
  superseded: "已失效",
  deleted: "已删除",
};

export type PlaybookPreviewMode = "public" | "full" | "draft";

function kindLabel(kind: string) {
  return PLAYBOOK_KIND_LABELS[kind as PlaybookObjectKind] ?? kind;
}

function shortIdentity(value: string | null | undefined) {
  if (!value) return "—";
  return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
}

function visibilityTone(visibility: string) {
  if (visibility === "public") return "success" as const;
  if (visibility === "private") return "warning" as const;
  return "outline" as const;
}

function visibilityLabel(visibility: string) {
  if (visibility === "public") return "公开";
  if (visibility === "private") return "私有";
  return "未知";
}

export function parsePlaybookDocument(text: string): {
  frontmatter?: Record<string, unknown>;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text);
  if (!match) return { body: text };
  const parsed: unknown = loadYaml(match[1] ?? "");
  const frontmatter =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  return { frontmatter, body: text.slice(match[0].length) };
}

function splitList(value: string) {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function PlaybookTree({
  objects,
  selectedKey,
  checkedKeys,
  onSelect,
  onToggleCheck,
}: {
  objects: PlaybookObjectSummary[];
  selectedKey: string | null;
  checkedKeys: string[];
  onSelect: (key: string) => void;
  onToggleCheck: (key: string) => void;
}) {
  const grouped = KIND_ORDER.map((kind) => ({
    kind,
    entries: objects.filter((object) => object.kind === kind),
  })).filter((group) => group.entries.length > 0);
  const draftKeys = objects.filter((object) => object.draft !== null).map((object) => object.key);

  return (
    <Card className="min-w-0" data-testid="playbook-tree">
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <FolderTree className="size-4 text-primary" />
            对象树
          </CardTitle>
          <Badge tone="outline">{objects.length} 个对象</Badge>
        </div>
        <CardDescription>勾选带草稿的对象，组成一个发布批次。</CardDescription>
        <Button
          variant="quiet"
          size="sm"
          disabled={draftKeys.length === 0}
          onClick={() =>
            draftKeys
              .filter((key) => !checkedKeys.includes(key))
              .forEach((key) => {
                onToggleCheck(key);
              })
          }
        >
          全选有草稿对象
        </Button>
      </CardHeader>
      <CardContent className="space-y-4 pt-4">
        {grouped.map((group) => (
          <section key={group.kind} className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {PLAYBOOK_KIND_LABELS[group.kind]}
              </h3>
              <span className="text-xs text-muted-foreground">{group.entries.length}</span>
            </div>
            {group.entries.map((object) => {
              const checked = checkedKeys.includes(object.key);
              return (
                <div key={object.key} className="flex items-center gap-2">
                  <Checkbox
                    checked={checked}
                    disabled={!object.draft}
                    aria-label={`选择 ${object.key}`}
                    onCheckedChange={() => onToggleCheck(object.key)}
                  />
                  <Button
                    variant={selectedKey === object.key ? "secondary" : "quiet"}
                    size="content"
                    className="min-w-0 flex-1 justify-between gap-2"
                    aria-pressed={selectedKey === object.key}
                    onClick={() => onSelect(object.key)}
                  >
                    <span className="min-w-0 truncate text-left">{object.slug}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {object.draft ? (
                        <Badge tone="default">
                          {OPERATION_LABELS[object.draft.operation] ?? object.draft.operation}
                        </Badge>
                      ) : null}
                      <Badge tone={visibilityTone(object.visibility)}>
                        {visibilityLabel(object.visibility)}
                      </Badge>
                    </span>
                  </Button>
                </div>
              );
            })}
          </section>
        ))}
        {objects.length === 0 ? (
          <p className="px-1 text-sm text-muted-foreground">当前筛选下还没有 Playbook 对象。</p>
        ) : null}
        <p className="px-1 text-xs text-muted-foreground">
          {KIND_GROUP_DESCRIPTIONS.topic} · {KIND_GROUP_DESCRIPTIONS.project} ·{" "}
          {KIND_GROUP_DESCRIPTIONS.policy}
        </p>
      </CardContent>
    </Card>
  );
}

export function PlaybookCreatePanel({
  pending,
  onCreate,
}: {
  pending: boolean;
  onCreate: (input: PlaybookCreateRequest) => void;
}) {
  const [kind, setKind] = useState<PlaybookObjectKind>("topic");
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [categories, setCategories] = useState("");
  const [relatedProjects, setRelatedProjects] = useState("");
  const [primaryTopic, setPrimaryTopic] = useState("");
  const [description, setDescription] = useState("");
  const [source, setSource] = useState("");
  const [body, setBody] = useState("");

  const submit = () => {
    const initialBody = body.trim() || `# ${title || slug}\n\n`;
    if (kind === "project") {
      onCreate({
        kind,
        slug,
        body: initialBody,
        record: {
          project: title,
          source,
          catalog_visibility: visibility,
          source_visibility: visibility,
        },
      });
      return;
    }
    if (kind === "topic") {
      onCreate({
        kind,
        slug,
        body: initialBody,
        frontmatter: {
          catalog_visibility: visibility,
          catalog_categories: splitList(categories),
          related_projects: splitList(relatedProjects),
          routing: [{ group: "general", match: [slug] }],
        },
      });
      return;
    }
    onCreate({
      kind,
      slug,
      body: initialBody,
      frontmatter: {
        name: title,
        description,
        visibility,
        primary_topic: primaryTopic,
        policy_dependencies: [],
      },
    });
  };

  return (
    <Disclosure
      className="rounded-3xl border border-border/58 bg-card/72 px-4 py-3"
      summary={
        <span className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
          <Plus className="size-4" />
          新建对象草稿
        </span>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <FieldLabel>类型</FieldLabel>
            <Select value={kind} onValueChange={(value) => setKind(value as PlaybookObjectKind)}>
              <option value="topic">主题</option>
              <option value="project">项目实践</option>
              <option value="policy">规则</option>
            </Select>
          </div>
          <div>
            <FieldLabel>Slug</FieldLabel>
            <Input value={slug} onChange={(event) => setSlug(event.target.value)} />
          </div>
          <div>
            <FieldLabel>
              {kind === "policy" ? "名称" : kind === "project" ? "项目名" : "主题词"}
            </FieldLabel>
            <Input value={title} onChange={(event) => setTitle(event.target.value)} />
          </div>
          <div>
            <FieldLabel>可见性</FieldLabel>
            <Select
              value={visibility}
              onValueChange={(value) => setVisibility(value as "public" | "private")}
            >
              <option value="public">公开</option>
              <option value="private">私有</option>
            </Select>
          </div>
          {kind === "topic" ? (
            <>
              <div>
                <FieldLabel>分类（逗号分隔）</FieldLabel>
                <Input value={categories} onChange={(event) => setCategories(event.target.value)} />
              </div>
              <div>
                <FieldLabel>关联项目（逗号分隔）</FieldLabel>
                <Input
                  value={relatedProjects}
                  onChange={(event) => setRelatedProjects(event.target.value)}
                />
              </div>
            </>
          ) : null}
          {kind === "policy" ? (
            <>
              <div>
                <FieldLabel>主主题</FieldLabel>
                <Input
                  value={primaryTopic}
                  onChange={(event) => setPrimaryTopic(event.target.value)}
                />
              </div>
              <div>
                <FieldLabel>简介</FieldLabel>
                <Input
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>
            </>
          ) : null}
          {kind === "project" ? (
            <div className="sm:col-span-2">
              <FieldLabel>来源 URL</FieldLabel>
              <Input value={source} onChange={(event) => setSource(event.target.value)} />
            </div>
          ) : null}
        </div>
        <div>
          <FieldLabel>正文</FieldLabel>
          <Textarea
            value={body}
            rows={5}
            placeholder={`# ${title || slug || "标题"}`}
            onChange={(event) => setBody(event.target.value)}
          />
        </div>
        <Button size="sm" disabled={pending || !slug.trim() || !title.trim()} onClick={submit}>
          <Plus className="size-4" />
          创建草稿
        </Button>
      </div>
    </Disclosure>
  );
}

export function PlaybookResourcesPanel({
  resources,
  pending,
  onWrite,
  onDelete,
}: {
  resources: PlaybookResourceView[];
  pending: boolean;
  onWrite: (input: { path: string; text: string }) => void;
  onDelete: (path: string) => void;
}) {
  const [selectedPath, setSelectedPath] = useState("");
  const [value, setValue] = useState("");
  const [newPath, setNewPath] = useState("");
  const selected = resources.find((resource) => resource.relativePath === selectedPath) ?? null;

  useEffect(() => {
    if (selected) setValue(selected.text ?? "");
  }, [selected]);

  return (
    <div className="space-y-3" data-testid="playbook-resources">
      <FieldLabel>资源文件</FieldLabel>
      <div className="space-y-1.5">
        {resources.length === 0 ? (
          <p className="text-sm text-muted-foreground">这个对象还没有资源文件。</p>
        ) : null}
        {resources.map((resource) => (
          <div key={resource.path} className="flex items-center gap-2">
            <Button
              variant={selectedPath === resource.relativePath ? "secondary" : "quiet"}
              size="content"
              className="min-w-0 flex-1 justify-start"
              onClick={() => setSelectedPath(resource.relativePath)}
            >
              <span className="truncate">{resource.relativePath}</span>
              <Badge tone="outline">{resource.kind}</Badge>
            </Button>
            <Button
              variant="bare"
              size="icon"
              aria-label={`删除资源 ${resource.relativePath}`}
              disabled={pending}
              onClick={() => onDelete(resource.relativePath)}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ))}
      </div>
      {selected ? (
        <div className="space-y-2">
          <FieldLabel>{selected.relativePath}</FieldLabel>
          {selected.text === null ? (
            <Alert tone="warning">二进制资源只显示摘要，修改请重新上传文本。</Alert>
          ) : (
            <Textarea
              value={value}
              rows={6}
              onChange={(event) => setValue(event.target.value)}
              aria-label={`资源内容 ${selected.relativePath}`}
            />
          )}
          <Button
            size="sm"
            disabled={pending || selected.text === null}
            onClick={() => onWrite({ path: selected.relativePath, text: value })}
          >
            <Save className="size-4" />
            保存资源
          </Button>
        </div>
      ) : null}
      <div className="flex gap-2">
        <Input
          value={newPath}
          placeholder="assets/notes.md"
          aria-label="新资源路径"
          onChange={(event) => setNewPath(event.target.value)}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={pending || !newPath.trim()}
          onClick={() => {
            onWrite({ path: newPath.trim(), text: "" });
            setNewPath("");
          }}
        >
          新增
        </Button>
      </div>
    </div>
  );
}

export function PlaybookObjectPanel({
  detail,
  documentText,
  error,
  pending,
  onDocumentTextChange,
  onSave,
  onMove,
  onDelete,
  onSaveRecord,
  onWriteResource,
  onDeleteResource,
}: {
  detail: PlaybookObjectDetail | null;
  documentText: string;
  error: string | null;
  pending: boolean;
  onDocumentTextChange: (text: string) => void;
  onSave: () => void;
  onMove: (toSlug: string) => void;
  onDelete: () => void;
  onSaveRecord: (record: Record<string, unknown>) => void;
  onWriteResource: (input: { path: string; text: string }) => void;
  onDeleteResource: (path: string) => void;
}) {
  const [moveTarget, setMoveTarget] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  if (!detail) {
    return (
      <Card data-testid="playbook-object">
        <CardContent className="pt-6">
          <EmptyState
            title="选择一个 Playbook 对象"
            description="从左侧对象树选择主题、项目实践或规则，查看源文件、草稿与发布身份。"
          />
        </CardContent>
      </Card>
    );
  }

  const sourceText = detail.sourceDocumentText;
  const draftText = detail.draftDocumentText;
  const hasDiff = Boolean(sourceText && draftText && sourceText !== draftText);

  return (
    <Card className="min-w-0" data-testid="playbook-object">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <span className="truncate">{detail.key}</span>
          <Badge tone="outline">{kindLabel(detail.kind)}</Badge>
          <Badge tone={visibilityTone(detail.visibility)}>
            {visibilityLabel(detail.visibility)}
          </Badge>
          {detail.draft ? (
            <Badge tone={detail.draft.status === "conflict" ? "danger" : "default"}>
              {DRAFT_STATUS_LABELS[detail.draft.status] ?? detail.draft.status}
            </Badge>
          ) : (
            <Badge tone="outline">无草稿</Badge>
          )}
        </CardTitle>
        <CardDescription className="font-mono text-xs">
          {detail.path} · base {shortIdentity(detail.baseCommit)} · hash{" "}
          {shortIdentity(detail.baseHash)}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 pt-4">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {detail.draft?.error ? <Alert tone="danger">{detail.draft.error}</Alert> : null}
        {hasDiff ? (
          <ContentTextDiff
            left={sourceText ?? ""}
            right={draftText ?? ""}
            leftLabel="上游源文件"
            rightLabel="当前草稿"
          />
        ) : null}
        <div>
          <FieldLabel>源文件编辑</FieldLabel>
          <Textarea
            variant="editor"
            className="min-h-72 rounded-2xl bg-input-surface"
            value={documentText}
            aria-label="Playbook 源文件"
            onChange={(event) => onDocumentTextChange(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={pending} onClick={onSave}>
            <Save className="size-4" />
            保存草稿
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => setConfirmOpen(true)}
          >
            <Trash2 className="size-4" />
            标记删除
          </Button>
        </div>
        <div className="flex gap-2">
          <Input
            value={moveTarget}
            placeholder="新 slug"
            aria-label="移动目标 slug"
            onChange={(event) => setMoveTarget(event.target.value)}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={pending || !moveTarget.trim()}
            onClick={() => {
              onMove(moveTarget.trim());
              setMoveTarget("");
            }}
          >
            <ArrowRightLeft className="size-4" />
            移动
          </Button>
        </div>
        <PlaybookProjectRecordPanel detail={detail} pending={pending} onSave={onSaveRecord} />
        {effectiveProjectRecord(detail) ? (
          <Disclosure summary="项目记录 JSON">
            <pre className="max-h-64 overflow-auto rounded-2xl bg-muted/46 p-3 text-xs">
              {JSON.stringify(effectiveProjectRecord(detail), null, 2)}
            </pre>
          </Disclosure>
        ) : null}
        <Disclosure summary="前置元数据">
          <pre className="max-h-64 overflow-auto rounded-2xl bg-muted/46 p-3 text-xs">
            {JSON.stringify(detail.source?.frontmatter ?? {}, null, 2)}
          </pre>
        </Disclosure>
        {detail.kind !== "project" ? (
          <PlaybookResourcesPanel
            resources={detail.source?.resources ?? []}
            pending={pending}
            onWrite={onWriteResource}
            onDelete={onDeleteResource}
          />
        ) : null}
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="标记删除对象"
          description={`删除草稿将移除 ${detail.key}；发布后才会写入上游。`}
          destructive
          confirmLabel="标记删除"
          onConfirm={onDelete}
        />
      </CardContent>
    </Card>
  );
}

export function PlaybookPreviewPanel({
  preview,
  mode,
  loading,
  onModeChange,
}: {
  preview: PlaybookPreviewView | null;
  mode: PlaybookPreviewMode;
  loading: boolean;
  onModeChange: (mode: PlaybookPreviewMode) => void;
}) {
  const document = mode === "public" ? preview?.public : mode === "full" ? preview?.full : null;
  const draft = mode === "draft" ? (preview?.draft ?? null) : null;

  return (
    <Card data-testid="playbook-preview">
      <CardHeader>
        <CardTitle className="text-base">预览边界</CardTitle>
        <CardDescription>公共投影面向访客；完整快照与草稿仅管理员可见。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        <Tabs value={mode} onValueChange={(value) => onModeChange(value as PlaybookPreviewMode)}>
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="public">公共投影</TabsTrigger>
            <TabsTrigger value="full">完整快照</TabsTrigger>
            <TabsTrigger value="draft">草稿</TabsTrigger>
          </TabsList>
          <TabsContent value="public" className="mt-3 space-y-2">
            <Badge tone={preview?.public ? "success" : "outline"}>
              {preview?.public ? "访客可见" : "公共投影不可见"}
            </Badge>
            {preview?.publicError ? <Alert tone="danger">{preview.publicError}</Alert> : null}
            {!loading && !preview?.public && !preview?.publicError ? (
              <Alert tone="warning">该对象不在当前公共投影中（私有或尚未发布）。</Alert>
            ) : null}
          </TabsContent>
          <TabsContent value="full" className="mt-3 space-y-2">
            <Badge tone="default">仅管理员</Badge>
          </TabsContent>
          <TabsContent value="draft" className="mt-3 space-y-2">
            <Badge tone="warning">草稿仅管理员可见</Badge>
          </TabsContent>
        </Tabs>
        {loading ? <Skeleton className="h-40" /> : null}
        {document ? (
          <div className="space-y-2">
            <h3 className="text-lg font-semibold">{document.title}</h3>
            {document.description ? (
              <p className="text-sm text-muted-foreground">{document.description}</p>
            ) : null}
            {document.preamble ? (
              <pre className="whitespace-pre-wrap rounded-2xl bg-muted/36 p-3 text-sm leading-6">
                {document.preamble}
              </pre>
            ) : null}
            {document.sections.map((section) => (
              <Disclosure
                key={section.id}
                className="rounded-2xl border border-border/50 px-3 py-2"
                summary={section.title}
                defaultOpen
              >
                <pre className="whitespace-pre-wrap text-sm leading-6">{section.markdown}</pre>
              </Disclosure>
            ))}
            {document.resources.map((resource) => (
              <Disclosure
                key={resource.path}
                className="rounded-2xl border border-border/50 px-3 py-2"
                summary={resource.path}
              >
                <pre className="whitespace-pre-wrap text-sm leading-6">
                  {resource.text ?? "二进制资源"}
                </pre>
              </Disclosure>
            ))}
          </div>
        ) : null}
        {draft ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <h3 className="text-lg font-semibold">{draft.title}</h3>
              <Badge tone={visibilityTone(draft.visibility)}>
                {visibilityLabel(draft.visibility)}
              </Badge>
            </div>
            <pre className="whitespace-pre-wrap rounded-2xl bg-muted/36 p-3 text-sm leading-6">
              {draft.markdown}
            </pre>
          </div>
        ) : null}
        {!loading && mode === "draft" && !draft ? (
          <p className="text-sm text-muted-foreground">当前对象没有草稿。</p>
        ) : null}
        {!loading && mode === "full" && !document ? (
          <p className="text-sm text-muted-foreground">完整快照中还没有可预览的内容。</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

const CONFLICT_TARGET_LABELS: Record<PlaybookMergeConflict["target"], string> = {
  frontmatter: "前置字段",
  body: "正文章节",
  file: "文件",
};

function conflictLabel(conflict: PlaybookMergeConflict): string {
  if (conflict.target === "frontmatter") return `${conflict.field ?? "frontmatter"}（前置字段）`;
  if (conflict.target === "body") return conflict.section ?? "正文";
  return conflict.path;
}

function conflictPosition(conflict: PlaybookMergeConflict): string {
  const parts = [
    conflict.baseLine === null ? null : `基准 L${conflict.baseLine}`,
    conflict.remoteLine === null ? null : `远端 L${conflict.remoteLine}`,
    conflict.localLine === null ? null : `本地 L${conflict.localLine}`,
  ].filter((part): part is string => part !== null);
  const location = parts.length > 0 ? parts.join(" · ") : conflict.path;
  return `${CONFLICT_TARGET_LABELS[conflict.target]} · ${location}`;
}

function ConflictValue({ value }: { value: string | null }) {
  return (
    <pre className="max-h-28 max-w-72 overflow-auto whitespace-pre-wrap break-words text-xs">
      {value ?? "—"}
    </pre>
  );
}

export function PlaybookBatchPanel({
  checkedKeys,
  publishing,
  result,
  resolutions,
  onPublish,
  onResolve,
}: {
  checkedKeys: string[];
  publishing: boolean;
  result: PlaybookPublishResult | null;
  resolutions: Record<string, PlaybookMergeChoice>;
  onPublish: () => void;
  onResolve: (conflictId: string, choice: PlaybookMergeChoice) => void;
}) {
  const conflictGroups = (result?.objects ?? [])
    .map((item) => ({ item, conflicts: item.error?.conflicts ?? [] }))
    .filter((entry) => entry.conflicts.length > 0);
  const conflictCount = conflictGroups.reduce((total, entry) => total + entry.conflicts.length, 0);
  return (
    <Card data-testid="playbook-batch">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Send className="size-4 text-primary" />
          发布批次
        </CardTitle>
        <CardDescription>同一批 Draft 通过一个提交发布，保留批次、提交与对象身份。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="outline">{checkedKeys.length} 个对象</Badge>
          <Button size="sm" disabled={publishing || checkedKeys.length === 0} onClick={onPublish}>
            <Send className="size-4" />
            发布选中对象
          </Button>
        </div>
        {result ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge
                tone={
                  result.status === "published"
                    ? "success"
                    : result.status === "conflict"
                      ? "warning"
                      : "danger"
                }
              >
                {result.status}
              </Badge>
              <span className="text-muted-foreground">批次</span>
              <code className="font-mono text-xs">{result.batchId}</code>
              <span className="text-muted-foreground">提交</span>
              <code className="font-mono text-xs">{shortIdentity(result.commit)}</code>
            </div>
            {result.error ? <Alert tone="danger">{result.error.message}</Alert> : null}
            {conflictGroups.length > 0 ? (
              <div className="space-y-3" data-testid="playbook-conflicts">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="warning">{conflictCount} 个冲突</Badge>
                  <span className="text-xs text-muted-foreground">
                    选择采用本地草稿或远端内容后重新发布；整批对象仍一次提交。
                  </span>
                  <Button size="sm" disabled={publishing} onClick={onPublish}>
                    按选择重新发布
                  </Button>
                </div>
                {conflictGroups.map((group) => (
                  <div key={group.item.key} className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-mono text-xs">{group.item.key}</span>
                      <Badge tone="outline">{group.item.operation}</Badge>
                    </div>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>字段 / 章节</TableHead>
                          <TableHead>基准</TableHead>
                          <TableHead>远端</TableHead>
                          <TableHead>本地草稿</TableHead>
                          <TableHead>采用</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {group.conflicts.map((conflict) => (
                          <TableRow key={conflict.id}>
                            <TableCell className="align-top">
                              <div className="font-medium">{conflictLabel(conflict)}</div>
                              <div className="text-xs text-muted-foreground">
                                {conflictPosition(conflict)}
                              </div>
                            </TableCell>
                            <TableCell className="align-top">
                              <ConflictValue value={conflict.base} />
                            </TableCell>
                            <TableCell className="align-top">
                              <ConflictValue value={conflict.remote} />
                            </TableCell>
                            <TableCell className="align-top">
                              <ConflictValue value={conflict.local} />
                            </TableCell>
                            <TableCell className="align-top">
                              <div className="flex gap-1">
                                <Button
                                  size="sm"
                                  variant={
                                    (resolutions[conflict.id] ?? "local") === "local"
                                      ? "secondary"
                                      : "outline"
                                  }
                                  aria-pressed={(resolutions[conflict.id] ?? "local") === "local"}
                                  onClick={() => onResolve(conflict.id, "local")}
                                >
                                  本地
                                </Button>
                                <Button
                                  size="sm"
                                  variant={
                                    resolutions[conflict.id] === "remote" ? "secondary" : "outline"
                                  }
                                  aria-pressed={resolutions[conflict.id] === "remote"}
                                  onClick={() => onResolve(conflict.id, "remote")}
                                >
                                  远端
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ))}
              </div>
            ) : null}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>对象</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>base</TableHead>
                  <TableHead>commit</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.objects.map((item) => (
                  <TableRow key={item.key}>
                    <TableCell className="font-mono text-xs">{item.key}</TableCell>
                    <TableCell>
                      <Badge tone={item.status === "pushed" ? "success" : "warning"}>
                        {item.status}
                      </Badge>
                      {item.error ? (
                        <p className="mt-1 text-xs text-destructive">{item.error.message}</p>
                      ) : null}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {shortIdentity(item.baseHash)} / {shortIdentity(item.baseCommit)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {shortIdentity(item.commit)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function PlaybookStatusPanel({ status }: { status: PlaybookStatusResult | null }) {
  return (
    <Card data-testid="playbook-status">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <History className="size-4 text-primary" />
          草稿与历史
        </CardTitle>
        <CardDescription>草稿状态、批次与审计记录均来自服务端持久状态。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        {status === null ? null : status.adopted ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone="outline">已采用版本</Badge>
            <span className="font-mono text-xs">
              {status.adopted.repository}@{shortIdentity(status.adopted.commit)}
            </span>
            <span className="text-xs text-muted-foreground">
              {status.adopted.ref} · {formatDateTime(status.adopted.adoptedAt)}
            </span>
          </div>
        ) : (
          <Alert tone="warning">
            尚未采用任何 Playbook 版本，对象树不可用。请在内容同步页执行一次 Playbook 同步。
          </Alert>
        )}
        {status?.drift.state === "stale" ? (
          <Alert tone="warning">
            上游候选 {shortIdentity(status.drift.candidateCommit)} 尚未采用
            {status.drift.checkedAt ? `（最近检查 ${formatDateTime(status.drift.checkedAt)}）` : ""}
            ；已采用内容未改变。
          </Alert>
        ) : null}
        {status?.adopted && status.drift.state === "unknown" ? (
          <Alert>
            最近一次同步检查未能确定上游版本
            {status.drift.checkedAt ? `（最近检查 ${formatDateTime(status.drift.checkedAt)}）` : ""}
            ；已采用内容不受影响。
          </Alert>
        ) : null}
        {status?.sourceError ? <Alert tone="warning">{status.sourceError}</Alert> : null}
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            草稿
          </h3>
          {status && status.drafts.length > 0 ? (
            status.drafts.map((draft) => (
              <div key={draft.key} className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone="outline">{OPERATION_LABELS[draft.operation] ?? draft.operation}</Badge>
                <span className="font-mono text-xs">{draft.key}</span>
                <span className="text-xs text-muted-foreground">
                  {DRAFT_STATUS_LABELS[draft.status] ?? draft.status} · {draft.source} ·{" "}
                  {formatDateTime(draft.updatedAt)}
                </span>
              </div>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">暂无草稿。</p>
          )}
        </div>
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            最近批次
          </h3>
          {status && status.batches.length > 0 ? (
            status.batches.map((batch) => (
              <div key={batch.batch.id} className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone={batch.batch.status === "published" ? "success" : "warning"}>
                  {batch.batch.status}
                </Badge>
                <code className="font-mono text-xs">{batch.batch.id}</code>
                <span className="text-xs text-muted-foreground">
                  {batch.items.length} 项 · {shortIdentity(batch.batch.commit)} ·{" "}
                  {formatDateTime(batch.batch.createdAt)}
                </span>
              </div>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">还没有发布批次。</p>
          )}
        </div>
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            审计
          </h3>
          {status && status.audits.length > 0 ? (
            status.audits.slice(0, 8).map((audit) => (
              <div key={audit.id} className="flex flex-wrap items-center gap-2 text-xs">
                <Badge tone="outline">{audit.action}</Badge>
                <span className="font-mono">
                  {audit.kind ? `${audit.kind}:${audit.slug}` : "batch"}
                </span>
                <span className="text-muted-foreground">
                  {audit.result} · {audit.actor} · {formatDateTime(audit.finishedAt)}
                </span>
                {audit.error ? <span className="text-destructive">{audit.error}</span> : null}
              </div>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">暂无审计记录。</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export interface PlaybookWorkspaceProps {
  objects: PlaybookObjectSummary[];
  status: PlaybookStatusResult | null;
  detail: PlaybookObjectDetail | null;
  preview: PlaybookPreviewView | null;
  selectedKey: string | null;
  checkedKeys: string[];
  documentText: string;
  previewMode: PlaybookPreviewMode;
  loading: boolean;
  detailLoading: boolean;
  previewLoading: boolean;
  pending: boolean;
  error: string | null;
  publishResult: PlaybookPublishResult | null;
  sourceProgress?: PlaybookSourceProgress | null;
  resolutions: Record<string, PlaybookMergeChoice>;
  onSelect: (key: string) => void;
  onToggleCheck: (key: string) => void;
  onDocumentTextChange: (text: string) => void;
  onPreviewModeChange: (mode: PlaybookPreviewMode) => void;
  onSave: () => void;
  onMove: (toSlug: string) => void;
  onDelete: () => void;
  onSaveRecord: (record: Record<string, unknown>) => void;
  onPublish: () => void;
  onResolve: (conflictId: string, choice: PlaybookMergeChoice) => void;
  onCreate: (input: PlaybookCreateRequest) => void;
  onWriteResource: (input: { path: string; text: string }) => void;
  onDeleteResource: (path: string) => void;
}

export function PlaybookWorkspace(props: PlaybookWorkspaceProps) {
  return (
    <div className="space-y-4">
      <PageHeader
        title="Style Playbook"
        description="对象树、源文件草稿、公共/私有预览边界，以及批次发布身份。跨来源同步仍由内容同步页负责。"
        actions={<Badge tone="outline">仅管理员</Badge>}
      />
      <p
        className={props.sourceProgress ? "text-xs text-muted-foreground" : "sr-only"}
        aria-live="polite"
      >
        {props.sourceProgress ? describeSourceProgress(props.sourceProgress) : ""}
      </p>
      {props.error ? <Alert tone="danger">{props.error}</Alert> : null}
      {props.loading && props.objects.length === 0 ? (
        <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
        </div>
      ) : props.objects.length === 0 ? (
        <>
          <EmptyState
            title="还没有可用的 Playbook 对象"
            description="对象树只读取已采用的 Playbook 版本；具体原因与下一步见下方草稿与历史。"
          />
          <PlaybookStatusPanel status={props.status} />
        </>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
          <div className="space-y-3">
            <PlaybookTree
              objects={props.objects}
              selectedKey={props.selectedKey}
              checkedKeys={props.checkedKeys}
              onSelect={props.onSelect}
              onToggleCheck={props.onToggleCheck}
            />
            <PlaybookCreatePanel pending={props.pending} onCreate={props.onCreate} />
          </div>
          <div className="min-w-0 space-y-4">
            {props.detailLoading ? <Skeleton className="h-96" /> : null}
            <PlaybookObjectPanel
              detail={props.detail}
              documentText={props.documentText}
              error={props.error}
              pending={props.pending}
              onDocumentTextChange={props.onDocumentTextChange}
              onSave={props.onSave}
              onMove={props.onMove}
              onDelete={props.onDelete}
              onSaveRecord={props.onSaveRecord}
              onWriteResource={props.onWriteResource}
              onDeleteResource={props.onDeleteResource}
            />
            <PlaybookPreviewPanel
              preview={props.preview}
              mode={props.previewMode}
              loading={props.previewLoading}
              onModeChange={props.onPreviewModeChange}
            />
            <PlaybookBatchPanel
              checkedKeys={props.checkedKeys}
              publishing={props.pending}
              result={props.publishResult}
              resolutions={props.resolutions}
              onPublish={props.onPublish}
              onResolve={props.onResolve}
            />
            <PlaybookStatusPanel status={props.status} />
          </div>
        </div>
      )}
    </div>
  );
}

function parseSelectedKey(key: string | null): { kind: PlaybookObjectKind; slug: string } | null {
  if (!key) return null;
  const index = key.indexOf(":");
  if (index <= 0) return null;
  const kind = key.slice(0, index);
  if (!KIND_ORDER.includes(kind as PlaybookObjectKind)) return null;
  return { kind: kind as PlaybookObjectKind, slug: key.slice(index + 1) };
}

function describeSourceProgress(progress: PlaybookSourceProgress): string {
  switch (progress.phase) {
    case "revision":
      return "正在解析源库修订…";
    case "tree":
      return "正在读取源库目录…";
    case "files":
      return `正在读取源库文件 ${progress.done}/${progress.total}…`;
    case "parse":
      return `正在解析对象 ${progress.done}/${progress.total}…`;
  }
}

const SOURCE_PHASE_ORDER = ["revision", "tree", "files", "parse"] as const;

/** Keep the visible stage monotonic and avoid per-file announcement churn. */
function isNoteworthyProgress(
  previous: PlaybookSourceProgress,
  next: PlaybookSourceProgress
): boolean {
  if (previous.phase !== next.phase) return true;
  if (!("done" in previous) || !("done" in next)) return false;
  return next.done === next.total || next.done <= 1 || next.done - previous.done >= 5;
}

function mergeSourceProgress(entries: PlaybookSourceProgress[]): PlaybookSourceProgress | null {
  let best: PlaybookSourceProgress | null = null;
  for (const entry of entries) {
    if (!best) {
      best = entry;
      continue;
    }
    const rank = SOURCE_PHASE_ORDER.indexOf(entry.phase);
    const bestRank = SOURCE_PHASE_ORDER.indexOf(best.phase);
    if (rank > bestRank) best = entry;
    else if (rank === bestRank && "done" in entry && "done" in best && entry.done > best.done)
      best = entry;
  }
  return best;
}

export function PlaybookPage() {
  const queryClient = useQueryClient();
  const [selectedKey, setSelectedKey] = useState<string | null>(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("key")
  );
  const [checkedKeys, setCheckedKeys] = useState<string[]>([]);
  const [documentText, setDocumentText] = useState("");
  const [previewMode, setPreviewMode] = useState<PlaybookPreviewMode>("public");
  const [publishResult, setPublishResult] = useState<PlaybookPublishResult | null>(null);
  const [resolutions, setResolutions] = useState<Record<string, PlaybookMergeChoice>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [progressByQuery, setProgressByQuery] = useState<Record<string, PlaybookSourceProgress>>(
    {}
  );
  const trackProgress = (query: string) => (progress: PlaybookSourceProgress) =>
    setProgressByQuery((current) => {
      const previous = current[query];
      if (previous && !isNoteworthyProgress(previous, progress)) return current;
      return { ...current, [query]: progress };
    });

  const objectsQuery = useQuery({
    queryKey: ["playbook-authoring", "objects"],
    queryFn: () => adminApi.listPlaybookObjects({}, trackProgress("objects")),
  });
  const objects = objectsQuery.data?.objects ?? [];
  const selected = objects.find((object) => object.key === selectedKey) ?? null;
  const selection = parseSelectedKey(selected?.key ?? null);

  useEffect(() => {
    if (!objectsQuery.isSuccess) return;
    if (selectedKey && !objects.some((object) => object.key === selectedKey)) setSelectedKey(null);
  }, [objects, objectsQuery.isSuccess, selectedKey]);

  useEffect(() => {
    const available = new Set(objects.filter((object) => object.draft).map((object) => object.key));
    setCheckedKeys((current) => current.filter((key) => available.has(key)));
  }, [objects]);

  const detailQuery = useQuery({
    queryKey: ["playbook-authoring", "object", selection?.kind, selection?.slug],
    queryFn: () =>
      adminApi.getPlaybookObject(
        selection?.kind ?? "topic",
        selection?.slug ?? "",
        trackProgress("detail")
      ),
    enabled: Boolean(selection),
  });
  const detail = selection ? (detailQuery.data ?? null) : null;

  useEffect(() => {
    setDocumentText(detail?.documentText ?? "");
  }, [detail?.documentText]);

  useEffect(() => {
    if (detail?.visibility === "private") setPreviewMode("full");
  }, [detail?.visibility]);

  const previewQuery = useQuery({
    queryKey: ["playbook-authoring", "preview", selection?.kind, selection?.slug],
    queryFn: () =>
      adminApi.previewPlaybookObject(
        selection?.kind ?? "topic",
        selection?.slug ?? "",
        trackProgress("preview")
      ),
    enabled: Boolean(selection),
  });

  const statusQuery = useQuery({
    queryKey: ["playbook-authoring", "status"],
    queryFn: () => adminApi.getPlaybookAuthoringStatus({ limit: 20 }, trackProgress("status")),
  });

  useEffect(() => {
    setProgressByQuery((current) => {
      const fetching = {
        objects: objectsQuery.isFetching,
        detail: detailQuery.isFetching,
        preview: previewQuery.isFetching,
        status: statusQuery.isFetching,
      };
      const next = { ...current };
      let changed = false;
      for (const [query, active] of Object.entries(fetching))
        if (!active && next[query]) {
          delete next[query];
          changed = true;
        }
      return changed ? next : current;
    });
  }, [
    objectsQuery.isFetching,
    detailQuery.isFetching,
    previewQuery.isFetching,
    statusQuery.isFetching,
  ]);

  const sourceProgress = mergeSourceProgress(Object.values(progressByQuery));

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["playbook-authoring"] });
  };

  const run = async (fn: () => Promise<unknown>) => {
    setActionError(null);
    setActionPending(true);
    try {
      await fn();
      await refresh();
    } catch (error) {
      setActionError(getErrorMessage(error));
    } finally {
      setActionPending(false);
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!selection) return null;
      const parsed = parsePlaybookDocument(documentText);
      const frontmatter = { ...parsed.frontmatter };
      if (selection.kind === "project") {
        delete frontmatter.catalog_visibility;
        delete frontmatter.source_visibility;
      }
      return adminApi.updatePlaybookObject(selection.kind, selection.slug, {
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
        frontmatter,
        body: parsed.body,
      });
    },
    onSuccess: async () => {
      setActionError(null);
      await refresh();
    },
    onError: (error) => setActionError(getErrorMessage(error)),
  });

  const pending =
    actionPending ||
    saveMutation.isPending ||
    objectsQuery.isFetching ||
    previewQuery.isFetching ||
    statusQuery.isFetching;

  const toggleCheck = (key: string) => {
    setCheckedKeys((current) =>
      current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]
    );
  };

  const create = (input: PlaybookCreateRequest) =>
    void run(async () => {
      const created = await adminApi.createPlaybookObject(input);
      await refresh();
      setSelectedKey(created.key);
    });

  const move = (toSlug: string) =>
    void run(async () => {
      if (!selection) return;
      const moved = await adminApi.movePlaybookObject(selection.kind, selection.slug, {
        toSlug,
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
      });
      await refresh();
      setSelectedKey(moved.key);
    });

  const remove = () =>
    void run(async () => {
      if (!selection) return;
      await adminApi.deletePlaybookObject(selection.kind, selection.slug, {
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
      });
      setSelectedKey(null);
    });

  const saveRecord = (record: Record<string, unknown>) =>
    void run(async () => {
      if (!selection) return;
      await adminApi.updatePlaybookObject(selection.kind, selection.slug, {
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
        record,
      });
    });

  const publish = () =>
    void run(async () => {
      const entries = checkedKeys
        .map((key) => {
          const parsed = parseSelectedKey(key);
          return parsed ? { key, ...parsed } : null;
        })
        .filter(
          (entry): entry is { key: string; kind: PlaybookObjectKind; slug: string } =>
            entry !== null
        );
      if (entries.length === 0) return;
      const result = await adminApi.publishPlaybook({
        objects: entries.map((entry) => ({
          ...entry,
          resolutions: (
            publishResult?.objects.find((item) => item.key === entry.key)?.error?.conflicts ?? []
          ).map((conflict) => ({
            conflictId: conflict.id,
            choice: resolutions[conflict.id] ?? "local",
          })),
        })),
      });
      setPublishResult(result);
      if (result.status === "published") {
        setCheckedKeys([]);
        setResolutions({});
      }
    });

  const resolve = (conflictId: string, choice: PlaybookMergeChoice) =>
    setResolutions((current) => ({ ...current, [conflictId]: choice }));

  const writeResource = (input: { path: string; text: string }) =>
    void run(async () => {
      if (!selection) return;
      await adminApi.writePlaybookResource(selection.kind, selection.slug, {
        path: input.path,
        text: input.text,
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
      });
    });

  const deleteResource = (path: string) =>
    void run(async () => {
      if (!selection) return;
      await adminApi.deletePlaybookResource(selection.kind, selection.slug, {
        path,
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
      });
    });

  return (
    <PlaybookWorkspace
      objects={objects}
      status={statusQuery.data ?? null}
      detail={detail}
      preview={previewQuery.data ?? null}
      selectedKey={selected?.key ?? null}
      checkedKeys={checkedKeys}
      documentText={documentText}
      previewMode={previewMode}
      loading={objectsQuery.isLoading}
      detailLoading={detailQuery.isLoading}
      previewLoading={previewQuery.isLoading}
      pending={pending}
      error={
        actionError ??
        (objectsQuery.isError ? getErrorMessage(objectsQuery.error) : null) ??
        (detailQuery.isError ? getErrorMessage(detailQuery.error) : null)
      }
      publishResult={publishResult}
      sourceProgress={sourceProgress}
      resolutions={resolutions}
      onSelect={setSelectedKey}
      onToggleCheck={toggleCheck}
      onDocumentTextChange={setDocumentText}
      onPreviewModeChange={setPreviewMode}
      onSave={() => saveMutation.mutate()}
      onMove={move}
      onDelete={remove}
      onSaveRecord={saveRecord}
      onPublish={publish}
      onResolve={resolve}
      onCreate={create}
      onWriteResource={writeResource}
      onDeleteResource={deleteResource}
    />
  );
}
