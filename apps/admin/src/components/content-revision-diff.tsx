import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useEffect, useRef, useState } from "react";
import { Button, FieldLabel, Select } from "~/components/ui";
import { contentLanguageExtension } from "~/editor/merge-editor-language";
import { mergeEditorTheme } from "~/editor/merge-editor-theme";

type DiffMode = "inline" | "split";

export interface RevisionDocumentView {
  path: string;
  before: string | null;
  after: string | null;
  binary: boolean;
  changed: boolean;
}

/** Read-only editor facets; the history viewer never accepts a merge action. */
const readOnly = [EditorState.readOnly.of(true), EditorView.editable.of(false)];

function editorExtensions() {
  return [lineNumbers(), contentLanguageExtension(), mergeEditorTheme, ...readOnly];
}

function DocumentPane({ text }: { text: string }) {
  const host = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const parent = host.current;
    if (!parent) return undefined;
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc: text, extensions: editorExtensions() }),
    });
    return () => view.destroy();
  }, [text]);
  return (
    <div
      ref={host}
      className="h-[min(72vh,46rem)] min-h-[20rem] overflow-hidden rounded-2xl border border-border/58 bg-code-surface text-xs"
    />
  );
}

function documentStatus(document: RevisionDocumentView): string {
  if (document.before === null && document.after !== null) return "新增";
  if (document.before !== null && document.after === null) return "删除";
  return document.changed ? "修改" : "未变化";
}

/**
 * Pure text diff for one file, using the same editor, theme and Markdown
 * highlighting as the content merge page. Inline mode is a unified merge view
 * with its controls disabled; split mode is a two-pane merge view with no chunk
 * actions. A missing side compares against empty text, so an addition or a
 * deletion is still a real diff rather than a synthetic document.
 */
export function ContentRevisionDiff({
  beforeText,
  afterText,
}: {
  beforeText: string | null;
  afterText: string | null;
}) {
  const [mode, setMode] = useState<DiffMode>("inline");
  const host = useRef<HTMLDivElement | null>(null);
  const before = beforeText ?? "";
  const after = afterText ?? "";
  const empty = beforeText === null && afterText === null;

  useEffect(() => {
    const parent = host.current;
    if (!parent || empty) return undefined;
    if (mode === "inline") {
      const view = new EditorView({
        parent,
        state: EditorState.create({
          doc: after,
          extensions: [
            ...editorExtensions(),
            unifiedMergeView({
              original: before,
              mergeControls: false,
              collapseUnchanged: { margin: 3, minSize: 4 },
            }),
          ],
        }),
      });
      return () => view.destroy();
    }
    const view = new MergeView({
      parent,
      a: { doc: before, extensions: editorExtensions() },
      b: { doc: after, extensions: editorExtensions() },
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 4 },
    });
    return () => view.destroy();
  }, [mode, before, after, empty]);

  if (empty) {
    return <p className="text-sm text-muted-foreground">这条修订没有可比较的内容文档。</p>;
  }

  return (
    <div className="space-y-2" data-testid="content-revision-diff" data-mode={mode}>
      <div className="flex flex-wrap items-center gap-2">
        {(["inline", "split"] as const).map((value) => (
          <Button
            key={value}
            size="sm"
            variant={mode === value ? "default" : "outline"}
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
          >
            {value === "inline" ? "行内" : "双栏"}
          </Button>
        ))}
        <span className="ml-auto flex items-center gap-3 text-xs text-muted-foreground">
          <span>
            <span className="text-destructive">−</span> 变更前
          </span>
          <span>
            <span className="text-success">+</span> 变更后
          </span>
        </span>
      </div>
      <div
        ref={host}
        className="h-[min(72vh,46rem)] min-h-[20rem] overflow-hidden rounded-2xl border border-border/58 bg-code-surface text-xs"
      />
    </div>
  );
}

/**
 * One document, one diff. A Playbook revision can pin several files, so the
 * file selector switches between independent diffs instead of concatenating
 * them into one synthetic text.
 */
export function ContentRevisionDocumentSet({
  documents,
  changeKind,
}: {
  documents: RevisionDocumentView[];
  changeKind: string;
}) {
  const fallback = documents.find((document) => document.changed) ?? documents[0];
  const [selectedPath, setSelectedPath] = useState(fallback?.path ?? "");
  const selected = documents.find((document) => document.path === selectedPath) ?? fallback;

  if (!selected) {
    return <p className="text-sm text-muted-foreground">这条修订没有可比较的内容文档。</p>;
  }

  const deleteKind = changeKind === "delete" || changeKind === "repo_remote_delete";
  const anyAfter = documents.some((document) => document.after !== null);
  const unavailable =
    selected.before !== null && selected.after === null && !deleteKind && !anyAfter;
  const changedCount = documents.filter((document) => document.changed).length;

  return (
    <div className="space-y-3" data-testid="content-revision-documents">
      {documents.length > 1 ? (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div className="min-w-0">
            <FieldLabel>文件</FieldLabel>
            <Select value={selected.path} onValueChange={setSelectedPath} aria-label="文件">
              {documents.map((document) => (
                <option key={document.path} value={document.path}>
                  {document.path} · {documentStatus(document)}
                </option>
              ))}
            </Select>
          </div>
          <p className="text-xs text-muted-foreground sm:pb-2">
            {documents.length} 个文件，{changedCount} 个有差异
          </p>
        </div>
      ) : null}
      {unavailable ? (
        <div className="space-y-2">
          <p className="text-xs leading-5 text-muted-foreground">
            当前内容状态不可用；以下只显示该修订保存的内容。
          </p>
          <DocumentPane text={selected.before ?? ""} />
        </div>
      ) : selected.binary ? (
        <p className="rounded-2xl border border-border/58 bg-code-surface px-4 py-3 text-xs text-muted-foreground">
          二进制文件只能按 sha256 比较，不提供文本差异。
        </p>
      ) : (
        <ContentRevisionDiff beforeText={selected.before} afterText={selected.after} />
      )}
    </div>
  );
}
