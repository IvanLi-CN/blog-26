import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui";
import { contentLanguageExtension } from "~/editor/merge-editor-language";
import { mergeEditorTheme } from "~/editor/merge-editor-theme";

type DiffMode = "inline" | "split";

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

/**
 * Pure text diff for one content document, using the same editor, theme and
 * Markdown highlighting as the content merge page. Inline mode is a unified
 * merge view with its controls disabled; split mode is a two-pane merge view
 * with no chunk actions.
 */
export function ContentRevisionDiff({
  beforeText,
  afterText,
  changeKind,
}: {
  beforeText: string | null;
  afterText: string | null;
  changeKind: string;
}) {
  const [mode, setMode] = useState<DiffMode>("inline");
  const host = useRef<HTMLDivElement | null>(null);
  const before = beforeText ?? "";
  const after = afterText ?? "";
  const empty = !beforeText && !afterText;
  const deleteKind = changeKind === "delete" || changeKind === "repo_remote_delete";
  const afterMissing = Boolean(beforeText) && afterText === null && !deleteKind;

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

  if (afterMissing) {
    return (
      <div className="space-y-2" data-testid="content-revision-diff" data-mode="single">
        <p className="text-xs leading-5 text-muted-foreground">
          当前内容状态不可用，无法生成差异；以下为该修订保存的变更前文档。
        </p>
        <DocumentPane text={before} />
      </div>
    );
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
