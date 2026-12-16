import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { ChevronDown, ChevronRight, FileMinus2, FilePlus2, FileText, Folder } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "~/components/ui";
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

/** Change kinds that removed the content, so a null after side is a real deletion. */
function isDeletionChange(changeKind: string) {
  return changeKind === "delete" || changeKind === "repo_remote_delete";
}

/**
 * Short status shared by the file tree and the selected-file header.
 *
 * A null after side is a deletion only when the revision deleted the content; an
 * update whose live row is gone simply has no successor state to compare.
 */
export function revisionDocumentStatus(file: RevisionDocumentView, changeKind: string): string {
  if (file.before === null && file.after !== null) return "新增";
  if (file.before !== null && file.after === null)
    return isDeletionChange(changeKind) ? "删除" : "修改";
  return file.changed ? "修改" : "未变化";
}

const STATUS_TONE: Record<string, string> = {
  新增: "text-success",
  删除: "text-destructive",
  修改: "text-primary",
  未变化: "text-muted-foreground",
};

type RevisionTreeNode = {
  type: "dir" | "file";
  name: string;
  path: string;
  children: RevisionTreeNode[];
  file?: RevisionDocumentView;
};

/** Build the directory tree for a revision's file set, in tree order. */
function buildRevisionTree(documents: RevisionDocumentView[]): RevisionTreeNode[] {
  const roots: RevisionTreeNode[] = [];
  const index = new Map<string, RevisionTreeNode>();
  for (const file of documents) {
    const segments = file.path.split("/").filter(Boolean);
    let children = roots;
    let prefix = "";
    segments.forEach((segment, position) => {
      prefix = prefix ? `${prefix}/${segment}` : segment;
      const last = position === segments.length - 1;
      let node = index.get(prefix);
      if (!node) {
        node = {
          type: last ? "file" : "dir",
          name: segment,
          path: prefix,
          children: [],
          file: last ? file : undefined,
        };
        index.set(prefix, node);
        children.push(node);
      } else if (last) {
        node.file = file;
        // A path can be both a document and a directory prefix; the folder view
        // keeps its children reachable and renders the file as its first row.
        if (node.children.length === 0) node.type = "file";
      } else if (node.type === "file") {
        node.type = "dir";
      }
      children = node.children;
    });
  }
  const sort = (nodes: RevisionTreeNode[]) => {
    nodes.sort((left, right) =>
      left.type === right.type
        ? left.name.localeCompare(right.name, "en", { numeric: true })
        : left.type === "dir"
          ? -1
          : 1
    );
    for (const node of nodes) sort(node.children);
  };
  sort(roots);
  return roots;
}

type RevisionTreeRow = { node: RevisionTreeNode; depth: number };

function flattenRevisionTree(
  nodes: RevisionTreeNode[],
  collapsed: Set<string>,
  depth = 0,
  out: RevisionTreeRow[] = []
) {
  for (const node of nodes) {
    out.push({ node, depth });
    if (node.type !== "dir") continue;
    if (collapsed.has(node.path)) continue;
    if (node.file) out.push({ node: { ...node, type: "file" }, depth: depth + 1 });
    flattenRevisionTree(node.children, collapsed, depth + 1, out);
  }
  return out;
}

/**
 * File tree shown in the app-shell route sidebar, mirroring the content merge
 * page: navigation stays the default, and this revision's files become the
 * second sidebar mode.
 */
export function RevisionFileTree({
  documents,
  changeKind,
  selectedPath,
  onSelect,
}: {
  documents: RevisionDocumentView[];
  /** The revision's change kind decides whether a vanished after side is a deletion. */
  changeKind: string;
  selectedPath: string;
  onSelect: (path: string) => void;
}) {
  const tree = useMemo(() => buildRevisionTree(documents), [documents]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const rows = useMemo(() => flattenRevisionTree(tree, collapsed), [tree, collapsed]);
  const changed = documents.filter((file) => file.changed).length;

  if (documents.length === 0) {
    return <p className="px-1 text-xs text-muted-foreground">这条修订没有文件。</p>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="content-revision-file-tree">
      <div className="flex shrink-0 items-center justify-between gap-2 px-1 pb-2 text-xs text-muted-foreground">
        <span>{documents.length} 个文件</span>
        <span>{changed} 个有差异</span>
      </div>
      <div className="admin-scrollbar min-h-0 flex-1 overflow-y-auto">
        {rows.map(({ node, depth }) => {
          if (node.type === "dir") {
            const open = !collapsed.has(node.path);
            return (
              <Button
                key={node.path}
                type="button"
                variant="row"
                aria-expanded={open}
                className="gap-1.5 rounded-none px-2 text-xs font-medium"
                style={{ height: 36, paddingLeft: 6 + depth * 12 }}
                title={node.path}
                onClick={() =>
                  setCollapsed((current) => {
                    const next = new Set(current);
                    if (next.has(node.path)) next.delete(node.path);
                    else next.add(node.path);
                    return next;
                  })
                }
              >
                {open ? (
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{node.name}</span>
              </Button>
            );
          }
          const file = node.file;
          if (!file) return null;
          const status = revisionDocumentStatus(file, changeKind);
          const selected = file.path === selectedPath;
          return (
            <Button
              key={`${node.path}:file`}
              type="button"
              variant="row"
              aria-current={selected ? "true" : undefined}
              className={`gap-1.5 rounded-none px-2 text-xs${selected ? " bg-primary/12 text-primary" : ""}`}
              style={{ height: 36, paddingLeft: 6 + depth * 12 + 18 }}
              title={file.path}
              data-file-path={file.path}
              onClick={() => onSelect(file.path)}
            >
              {status === "新增" ? (
                <FilePlus2 className="size-3.5 shrink-0 text-muted-foreground" />
              ) : status === "删除" ? (
                <FileMinus2 className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <FileText className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">{node.name}</span>
              <span className={`ml-auto shrink-0 pr-2 text-[10px] ${STATUS_TONE[status] ?? ""}`}>
                {status}
              </span>
            </Button>
          );
        })}
      </div>
    </div>
  );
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
        className={cn(
          "h-[min(72vh,46rem)] min-h-[20rem] rounded-2xl border border-border/58 bg-code-surface text-xs",
          // The merge view has no height of its own, so split mode scrolls the host.
          mode === "split" ? "overflow-auto" : "overflow-hidden"
        )}
      />
    </div>
  );
}

/**
 * One selected file. The sidebar tree owns file selection; this view never
 * concatenates files and never renders a synthetic placeholder for binaries.
 */
export function ContentRevisionDocumentView({
  file,
  changeKind,
  fallbackOnly,
}: {
  file: RevisionDocumentView;
  changeKind: string;
  fallbackOnly: boolean;
}) {
  const deleteKind = isDeletionChange(changeKind);
  const unavailable = fallbackOnly && !deleteKind && file.before !== null && file.after === null;

  if (file.binary) {
    return (
      <p className="rounded-2xl border border-border/58 bg-code-surface px-4 py-3 text-xs text-muted-foreground">
        二进制文件只能按 sha256 比较，不提供文本差异。
      </p>
    );
  }

  if (unavailable) {
    return (
      <div className="space-y-2">
        <p className="text-xs leading-5 text-muted-foreground">
          当前内容状态不可用；以下只显示该修订保存的内容。
        </p>
        <DocumentPane text={file.before ?? ""} />
      </div>
    );
  }

  return <ContentRevisionDiff beforeText={file.before} afterText={file.after} />;
}
