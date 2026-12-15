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
  content: "正文",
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
  media: "媒体",
  attachments: "附件",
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

function isPrimitive(value: unknown): boolean {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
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

/** Metadata is stored as a JSON string; decode it so its fields compare as fields. */
function decodeStructured(key: string, value: unknown): unknown {
  if (key !== "metadata" || typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? parsed : value;
  } catch {
    return value;
  }
}

function scalarText(key: string, value: unknown): string {
  if (value === null || value === undefined) return "（无）";
  if (typeof value === "boolean") {
    if (key === "draft") return value ? "草稿" : "非草稿";
    if (key === "public") return value ? "公开" : "未公开";
    return value ? "是" : "否";
  }
  if (typeof value === "number") {
    return DATE_FIELDS.has(key) ? formatDateTime(value) : String(value);
  }
  if (typeof value === "string") {
    if (DATE_FIELDS.has(key) && value.trim()) return formatDateTime(value);
    return value.length > 0 ? value : "（空）";
  }
  return "";
}

function primitiveKey(value: unknown): string {
  return typeof value + ":" + String(value);
}

/** Items present in the source but not covered by the target's counts. */
function multisetDelta(source: unknown[], target: unknown[]): unknown[] {
  const counts = new Map<string, number>();
  for (const item of target) {
    const key = primitiveKey(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const delta: unknown[] = [];
  for (const item of source) {
    const key = primitiveKey(item);
    const remaining = counts.get(key) ?? 0;
    if (remaining > 0) counts.set(key, remaining - 1);
    else delta.push(item);
  }
  return delta;
}

/**
 * Line diff over the two snapshots of one text field. Unchanged runs far from
 * a change collapse into a counted row, so a long body stays scannable.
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
  before: Record<string, unknown>,
  after: Record<string, unknown>
): FieldEntry[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .sort((left, right) => fieldRank(left) - fieldRank(right) || left.localeCompare(right))
    .map((key) => {
      const inBefore = Object.hasOwn(before, key);
      const inAfter = Object.hasOwn(after, key);
      const left = before[key];
      const right = after[key];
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

/** One value as labeled rows and lists; never serialized as JSON text. */
function StructuredValue({
  value,
  fieldKey,
  depth,
}: {
  value: unknown;
  fieldKey: string;
  depth: number;
}) {
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return <span className="text-xs text-muted-foreground">（空）</span>;
    return (
      <dl className="grid gap-1.5">
        {entries.map(([key, item]) => (
          <div key={key} className="min-w-0">
            <dt className="text-[0.7rem] text-muted-foreground">
              {fieldLabel(key)} <span className="font-mono">{key}</span>
            </dt>
            <dd className="mt-0.5 min-w-0">
              <StructuredValue value={item} fieldKey={key} depth={depth + 1} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-xs text-muted-foreground">（空）</span>;
    return (
      <ul className="grid gap-1">
        {value.map((item, index) => (
          <li key={index} className="min-w-0 border-l border-border/40 pl-2">
            <StructuredValue value={item} fieldKey={fieldKey} depth={depth + 1} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <span className="whitespace-pre-wrap break-all font-mono text-xs">
      {scalarText(fieldKey, value)}
    </span>
  );
}

function ValueDiff({
  fieldKey,
  status,
  before,
  after,
  depth,
}: {
  fieldKey: string;
  status: FieldStatus;
  before: unknown;
  after: unknown;
  depth: number;
}) {
  if (status === "added" || status === "removed") {
    const value = decodeStructured(fieldKey, status === "added" ? after : before);
    return (
      <StructuredBlock
        kind={status === "added" ? "add" : "remove"}
        value={value}
        fieldKey={fieldKey}
        depth={depth}
      />
    );
  }

  const left = decodeStructured(fieldKey, before);
  const right = decodeStructured(fieldKey, after);

  if (isRecord(left) && isRecord(right)) {
    return <ObjectDiff before={left} after={right} depth={depth} />;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return <ArrayDiff before={left} after={right} fieldKey={fieldKey} depth={depth} />;
  }
  if (isRecord(right) && left === null) {
    return <ObjectDiff before={{}} after={right} depth={depth} />;
  }
  if (isRecord(left) && right === null) {
    return <ObjectDiff before={left} after={{}} depth={depth} />;
  }
  if (Array.isArray(right) && left === null) {
    return <ArrayDiff before={[]} after={right} fieldKey={fieldKey} depth={depth} />;
  }
  if (Array.isArray(left) && right === null) {
    return <ArrayDiff before={left} after={[]} fieldKey={fieldKey} depth={depth} />;
  }
  if (isRecord(left) || isRecord(right) || Array.isArray(left) || Array.isArray(right)) {
    return (
      <div className="grid gap-1">
        <StructuredBlock kind="remove" value={left} fieldKey={fieldKey} depth={depth} />
        <StructuredBlock kind="add" value={right} fieldKey={fieldKey} depth={depth} />
      </div>
    );
  }

  const leftText = scalarText(fieldKey, left);
  const rightText = scalarText(fieldKey, right);
  if (leftText.includes("\n") || rightText.includes("\n")) {
    return <LineDiff before={leftText} after={rightText} label={fieldLabel(fieldKey)} />;
  }
  return (
    <div className="grid gap-1">
      <ValueLine kind="remove" text={leftText} />
      <ValueLine kind="add" text={rightText} />
    </div>
  );
}

function StructuredBlock({
  kind,
  value,
  fieldKey,
  depth,
}: {
  kind: "add" | "remove";
  value: unknown;
  fieldKey: string;
  depth: number;
}) {
  if (isRecord(value) || Array.isArray(value)) {
    return (
      <div
        className={cn("rounded-xl px-3 py-2", kind === "add" ? "bg-success/9" : "bg-destructive/9")}
      >
        <StructuredValue value={value} fieldKey={fieldKey} depth={depth} />
      </div>
    );
  }
  return <ValueLine kind={kind} text={scalarText(fieldKey, value)} />;
}

function ObjectDiff({
  before,
  after,
  depth,
}: {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  depth: number;
}) {
  const entries = mergeFields(before, after);
  const changed = entries.filter((entry) => entry.status !== "unchanged");
  const unchanged = entries.length - changed.length;
  return (
    <div className={cn("space-y-3", depth > 0 && "border-l border-border/40 pl-3")}>
      {changed.map((entry) => (
        <div key={entry.key} className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium">{fieldLabel(entry.key)}</span>
            <Badge tone={STATUS_TONES[entry.status]}>{STATUS_LABELS[entry.status]}</Badge>
            <span className="font-mono text-[0.7rem] text-muted-foreground">{entry.key}</span>
          </div>
          <ValueDiff
            fieldKey={entry.key}
            status={entry.status}
            before={entry.before}
            after={entry.after}
            depth={depth + 1}
          />
        </div>
      ))}
      {unchanged > 0 ? (
        <p className="text-xs text-muted-foreground">另有 {unchanged} 个字段未变化</p>
      ) : null}
    </div>
  );
}

function identityOf(item: unknown, index: number): string {
  if (isRecord(item)) {
    const raw = item.path ?? item.key ?? item.slug ?? item.id;
    if (typeof raw === "string" && raw.length > 0) return raw;
  }
  return "#" + index;
}

function ArrayDiff({
  before,
  after,
  fieldKey,
  depth,
}: {
  before: unknown[];
  after: unknown[];
  fieldKey: string;
  depth: number;
}) {
  const primitive = before.every(isPrimitive) && after.every(isPrimitive);
  if (primitive) {
    const removed = multisetDelta(before, after);
    const added = multisetDelta(after, before);
    if (removed.length === 0 && added.length === 0) {
      return <p className="text-xs text-muted-foreground">条目相同，仅顺序变化。</p>;
    }
    return (
      <div className="grid gap-1">
        {removed.map((item, index) => (
          <ValueLine key={"remove-" + index} kind="remove" text={scalarText(fieldKey, item)} />
        ))}
        {added.map((item, index) => (
          <ValueLine key={"add-" + index} kind="add" text={scalarText(fieldKey, item)} />
        ))}
      </div>
    );
  }

  const beforeItems = new Map(before.map((item, index) => [identityOf(item, index), item]));
  const afterItems = new Map(after.map((item, index) => [identityOf(item, index), item]));
  const keys = [...new Set([...beforeItems.keys(), ...afterItems.keys()])];
  return (
    <div className={cn("space-y-3", depth > 0 && "border-l border-border/40 pl-3")}>
      {keys.map((key) => {
        const left = beforeItems.get(key);
        const right = afterItems.get(key);
        const status: FieldStatus = !afterItems.has(key)
          ? "removed"
          : !beforeItems.has(key)
            ? "added"
            : deepEqual(left, right)
              ? "unchanged"
              : "changed";
        if (status === "unchanged") return null;
        return (
          <div key={key} className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs">{key}</span>
              <Badge tone={STATUS_TONES[status]}>{STATUS_LABELS[status]}</Badge>
            </div>
            <ValueDiff
              fieldKey={fieldKey}
              status={status}
              before={left}
              after={right}
              depth={depth + 1}
            />
          </div>
        );
      })}
    </div>
  );
}

function FieldDiff({ field }: { field: FieldEntry }) {
  return (
    <section className="space-y-2 border-t border-border/50 pt-4 first:border-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">{fieldLabel(field.key)}</h3>
        <Badge tone={STATUS_TONES[field.status]}>{STATUS_LABELS[field.status]}</Badge>
        <span className="font-mono text-xs text-muted-foreground">{field.key}</span>
      </div>
      <ValueDiff
        fieldKey={field.key}
        status={field.status}
        before={field.before}
        after={field.after}
        depth={0}
      />
    </section>
  );
}

function FieldGrid({ fields, side }: { fields: FieldEntry[]; side: "before" | "after" }) {
  return (
    <dl className="grid gap-2 sm:grid-cols-2">
      {fields.map((field) => (
        <div key={field.key} className="min-w-0 rounded-xl bg-muted/40 px-3 py-2">
          <dt className="text-xs text-muted-foreground">{fieldLabel(field.key)}</dt>
          <dd className="mt-1 min-w-0">
            <StructuredValue
              value={decodeStructured(field.key, field[side])}
              fieldKey={field.key}
              depth={1}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Field-level comparison of two revision snapshots. Objects compare key by key
 * and arrays item by item; only free text renders as a line diff.
 */
export function ContentSnapshotDiff({ before, after, changeKind }: ContentSnapshotDiffProps) {
  const beforeRecord = isRecord(before) ? before : null;
  const afterRecord = isRecord(after) ? after : null;
  const fields = useMemo(
    () => mergeFields(beforeRecord ?? {}, afterRecord ?? {}),
    [beforeRecord, afterRecord]
  );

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
