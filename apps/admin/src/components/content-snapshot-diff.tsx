import { diffComm } from "node-diff3";
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { Badge, Disclosure } from "~/components/ui";
import { formatDateTime } from "~/pages/helpers";

export interface ContentSnapshotDiffProps {
  before: unknown;
  after: unknown;
  changeKind: string;
}

type FieldStatus = "added" | "removed" | "changed" | "unchanged";

interface FieldEntry {
  key: string;
  status: FieldStatus;
  before: unknown;
  after: unknown;
}

const FIELD_LABELS: Record<string, string> = {
  slug: "Slug",
  title: "标题",
  excerpt: "摘要",
  body: "正文",
  publishDate: "发布时间",
  updateDate: "更新时间",
  draft: "草稿",
  public: "公开",
  archivedAt: "归档时间",
  category: "分类",
  tags: "标签",
  author: "作者",
  image: "封面图",
  metadata: "元数据",
  kind: "类型",
  path: "路径",
  contentHash: "内容指纹",
  revision: "对象修订号",
  files: "文件",
};

/** Field order that matches how an editor reads a content snapshot. */
const FIELD_ORDER = [
  "title",
  "slug",
  "excerpt",
  "body",
  "tags",
  "category",
  "author",
  "image",
  "publishDate",
  "updateDate",
  "draft",
  "public",
  "archivedAt",
  "metadata",
  "kind",
  "path",
  "revision",
  "contentHash",
  "files",
];

/** Snapshot numbers that are epoch milliseconds in these fields. */
const DATE_FIELDS = new Set(["publishDate", "updateDate", "archivedAt"]);

const STATUS_LABELS: Record<FieldStatus, string> = {
  added: "新增",
  removed: "删除",
  changed: "修改",
  unchanged: "未变化",
};

const STATUS_TONES = {
  added: "success",
  removed: "danger",
  changed: "warning",
  unchanged: "muted",
} as const;

const CONTEXT_LINES = 3;

type DiffLineKind = "context" | "add" | "remove" | "skip";

interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function fieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? key;
}

function fieldRank(key: string): number {
  const index = FIELD_ORDER.indexOf(key);
  return index === -1 ? FIELD_ORDER.length : index;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || !left || !right) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length && left.every((item, index) => deepEqual(item, right[index]))
    );
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) =>
      deepEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])
    )
  );
}

function valueText(key: string, value: unknown): string {
  if (value === null || value === undefined) return "（无）";
  if (typeof value === "boolean") {
    if (key === "draft") return value ? "草稿" : "非草稿";
    if (key === "public") return value ? "公开" : "未公开";
    return value ? "是" : "否";
  }
  if (typeof value === "number") {
    return DATE_FIELDS.has(key) ? formatDateTime(value) : String(value);
  }
  if (typeof value === "string") return value.length > 0 ? value : "（空）";
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value.length === 0 ? "（空）" : value.join("、");
  }
  return JSON.stringify(value, null, 2) ?? String(value);
}

/**
 * Line diff over the two snapshots of one field. Unchanged runs far from a
 * change collapse into a counted row, so a long body stays scannable.
 */
function textLines(before: string, after: string): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const run of diffComm(before.split("\n"), after.split("\n"))) {
    if ("common" in run && run.common) {
      for (const text of run.common) lines.push({ kind: "context", text });
      continue;
    }
    if ("buffer1" in run) {
      for (const text of run.buffer1) lines.push({ kind: "remove", text });
      for (const text of run.buffer2) lines.push({ kind: "add", text });
    }
  }
  if (!lines.some((line) => line.kind !== "context")) return lines;

  const keep = new Array(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.kind === "context") return;
    const start = Math.max(0, index - CONTEXT_LINES);
    const end = Math.min(lines.length - 1, index + CONTEXT_LINES);
    for (let cursor = start; cursor <= end; cursor += 1) keep[cursor] = true;
  });

  const collapsed: DiffLine[] = [];
  let skipped = 0;
  lines.forEach((line, index) => {
    if (keep[index]) {
      if (skipped > 0) {
        collapsed.push({ kind: "skip", text: `⋯ ${skipped} 行未变化` });
        skipped = 0;
      }
      collapsed.push(line);
      return;
    }
    skipped += 1;
  });
  if (skipped > 0) collapsed.push({ kind: "skip", text: `⋯ ${skipped} 行未变化` });
  return collapsed;
}

function mergeFields(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null
): FieldEntry[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys]
    .sort((left, right) => fieldRank(left) - fieldRank(right) || left.localeCompare(right))
    .map((key) => {
      const inBefore = before !== null && Object.hasOwn(before, key);
      const inAfter = after !== null && Object.hasOwn(after, key);
      const left = before?.[key];
      const right = after?.[key];
      const status: FieldStatus = !inAfter
        ? "removed"
        : !inBefore
          ? "added"
          : deepEqual(left, right)
            ? "unchanged"
            : "changed";
      return { key, status, before: left, after: right };
    });
}

function ValueLine({ kind, text }: { kind: "add" | "remove"; text: string }) {
  return (
    <div
      className={cn(
        "flex gap-2 rounded-xl px-3 py-2 text-xs leading-5",
        kind === "add" ? "bg-success/11 text-success" : "bg-destructive/11 text-destructive"
      )}
    >
      <span aria-hidden className="select-none">
        {kind === "add" ? "+" : "−"}
      </span>
      <span className="min-w-0 whitespace-pre-wrap break-all">{text}</span>
    </div>
  );
}

function LineDiff({ before, after, label }: { before: string; after: string; label: string }) {
  const lines = useMemo(() => textLines(before, after), [before, after]);
  return (
    <section
      aria-label={`${label}差异`}
      className="max-h-[60vh] overflow-auto rounded-2xl border border-border/58 bg-code-surface"
    >
      <div className="min-w-full py-1 font-mono text-xs leading-6">
        {lines.map((line, index) =>
          line.kind === "skip" ? (
            <div key={index} className="px-3 py-1 text-muted-foreground/72">
              {line.text}
            </div>
          ) : (
            <div
              key={index}
              className={cn(
                "flex gap-3 px-3",
                line.kind === "add" && "bg-success/12 text-success",
                line.kind === "remove" && "bg-destructive/12 text-destructive",
                line.kind === "context" && "text-foreground/88"
              )}
            >
              <span aria-hidden className="w-3 shrink-0 select-none opacity-70">
                {line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " "}
              </span>
              <span className="min-w-0 whitespace-pre-wrap break-all">{line.text || " "}</span>
            </div>
          )
        )}
      </div>
    </section>
  );
}

function FieldDiff({ field }: { field: FieldEntry }) {
  const beforeText = valueText(field.key, field.before);
  const afterText = valueText(field.key, field.after);
  const multiline =
    field.status === "changed" && (beforeText.includes("\n") || afterText.includes("\n"));

  return (
    <section className="space-y-2 border-t border-border/50 pt-4 first:border-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">{fieldLabel(field.key)}</h3>
        <Badge tone={STATUS_TONES[field.status]}>{STATUS_LABELS[field.status]}</Badge>
        <span className="font-mono text-xs text-muted-foreground">{field.key}</span>
      </div>
      {multiline ? (
        <LineDiff before={beforeText} after={afterText} label={fieldLabel(field.key)} />
      ) : (
        <div className="grid gap-1">
          {field.status !== "added" ? <ValueLine kind="remove" text={beforeText} /> : null}
          {field.status !== "removed" ? <ValueLine kind="add" text={afterText} /> : null}
        </div>
      )}
    </section>
  );
}

function FieldGrid({ fields, side }: { fields: FieldEntry[]; side: "before" | "after" }) {
  return (
    <dl className="grid gap-2 sm:grid-cols-2">
      {fields.map((field) => (
        <div key={field.key} className="min-w-0 rounded-xl bg-muted/40 px-3 py-2">
          <dt className="text-xs text-muted-foreground">{fieldLabel(field.key)}</dt>
          <dd className="mt-1 whitespace-pre-wrap break-all font-mono text-xs">
            {valueText(field.key, field[side])}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Field-level comparison of two revision snapshots. A long text or structured
 * value renders as a line diff; a short scalar renders as a two-line change.
 */
export function ContentSnapshotDiff({ before, after, changeKind }: ContentSnapshotDiffProps) {
  const beforeRecord = isRecord(before) ? before : null;
  const afterRecord = isRecord(after) ? after : null;
  const fields = useMemo(() => mergeFields(beforeRecord, afterRecord), [beforeRecord, afterRecord]);

  if (!beforeRecord && !afterRecord) {
    return <p className="text-sm text-muted-foreground">这条修订没有可比较的内容状态。</p>;
  }

  const deleteKind = changeKind === "delete" || changeKind === "repo_remote_delete";
  if (beforeRecord && !afterRecord && !deleteKind) {
    return (
      <div className="space-y-3">
        <p className="text-xs leading-5 text-muted-foreground">
          当前内容状态不可用，无法生成差异；以下是该修订保存的变更前字段。
        </p>
        <FieldGrid fields={fields} side="before" />
      </div>
    );
  }

  const changed = fields.filter((field) => field.status !== "unchanged");
  const unchanged = fields.filter((field) => field.status === "unchanged");
  const count = (status: FieldStatus) =>
    changed.reduce((total, field) => total + (field.status === status ? 1 : 0), 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {count("added") > 0 ? <Badge tone="success">新增 {count("added")}</Badge> : null}
        {count("removed") > 0 ? <Badge tone="danger">删除 {count("removed")}</Badge> : null}
        {count("changed") > 0 ? <Badge tone="warning">修改 {count("changed")}</Badge> : null}
        <span className="text-xs text-muted-foreground">{changed.length} 个字段有差异</span>
      </div>

      {changed.length === 0 ? (
        <p className="text-sm text-muted-foreground">变更前后内容一致，没有字段差异。</p>
      ) : (
        <div className="space-y-4">
          {changed.map((field) => (
            <FieldDiff key={field.key} field={field} />
          ))}
        </div>
      )}

      {unchanged.length > 0 ? (
        <Disclosure
          summary={`未变化的 ${unchanged.length} 个字段`}
          summaryClassName="text-xs"
          className="border-t border-border/50 pt-3"
        >
          <FieldGrid fields={unchanged} side="after" />
        </Disclosure>
      ) : null}
    </div>
  );
}
