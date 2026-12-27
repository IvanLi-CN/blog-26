import { defaultKeymap, history, historyKeymap, invertedEffects } from "@codemirror/commands";
import { search, searchKeymap } from "@codemirror/search";
import { EditorState, type Range, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
  WidgetType,
} from "@codemirror/view";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { adjustPlaybookJsonInsert } from "@/lib/playbook/merge-regions";
import type { ContentMergeHandle } from "~/components/content-merge-handle";
import { Badge, Button } from "~/components/ui";
import { contentLanguageExtension } from "~/editor/merge-editor-language";
import { mergeControlAnnotation, readOnlyMergeExtensions } from "~/editor/merge-editor-readonly";
import { mergeEditorTheme } from "~/editor/merge-editor-theme";

export type MergeRegion =
  | { kind: "stable"; text: string }
  | {
      kind: "conflict";
      base: string;
      local: string;
      remote: string;
      field?: string | null;
      format?: "json";
    };

type Side = "local" | "base" | "remote";
export type MergeSide = Side;
type Pane = "local" | "result" | "remote";

const PANE_LABEL: Record<Pane, string> = { local: "内容库", result: "合并结果", remote: "远端" };
const PANE_HINT: Record<Pane, string> = {
  local: "只读 · 内容库版本",
  result: "可编辑 · 保存这一栏",
  remote: "只读 · 仓库版本",
};
const SIDE_LABEL: Record<Side, string> = { local: "内容库", base: "基线", remote: "远端" };
const DECISION_LABEL: Record<Side, string> = {
  local: "采用内容库",
  base: "采用基线",
  remote: "采用远端",
};
const DEFAULT_DECISION_SIDES: readonly Side[] = ["local", "base", "remote"];

/** Blank block used to keep the reference panes in step with the result pane. */
class RowSpacer extends WidgetType {
  constructor(private readonly height: number) {
    super();
  }

  override eq(other: WidgetType) {
    return other instanceof RowSpacer && other.height === this.height;
  }

  override toDOM() {
    const block = document.createElement("div");
    block.className = "cm-row-spacer";
    block.style.height = `${this.height}px`;
    return block;
  }

  override get estimatedHeight() {
    return this.height;
  }

  ignoreEvent() {
    return false;
  }
}

interface Decision {
  side: Side;
  /** Exact text inserted into the result pane, including synthetic line breaks. */
  insert?: string;
}

const setDecision = StateEffect.define<{ index: number; side: Side; insert?: string }>();
const clearDecision = StateEffect.define<number>();

/** Decisions live in editor state so undo reverts the decision with its text. */
const decisionsField = StateField.define<Map<number, Decision>>({
  create: () => new Map(),
  update(value, transaction) {
    let next = value;
    for (const effect of transaction.effects) {
      if (effect.is(setDecision)) {
        next = new Map(next);
        next.set(effect.value.index, {
          side: effect.value.side,
          insert: effect.value.insert,
        });
      } else if (effect.is(clearDecision)) {
        next = new Map(next);
        next.delete(effect.value);
      }
    }
    return next;
  },
});

const decisionHistory = invertedEffects.of((transaction) => {
  const effects: StateEffect<unknown>[] = [];
  const previous = transaction.startState.field(decisionsField);
  for (const effect of transaction.effects) {
    if (effect.is(setDecision)) {
      const prior = previous.get(effect.value.index);
      effects.push(
        prior
          ? setDecision.of({ index: effect.value.index, side: prior.side, insert: prior.insert })
          : clearDecision.of(effect.value.index)
      );
    } else if (effect.is(clearDecision)) {
      const prior = previous.get(effect.value);
      if (prior)
        effects.push(
          setDecision.of({ index: effect.value, side: prior.side, insert: prior.insert })
        );
    }
  }
  return effects;
});

interface Span {
  index: number;
  from: number;
  to: number;
}

/** Preserve the line break that follows a zero-width insertion into line text. */
function insertForSpan(text: string, span: Span, value: string) {
  if (!value || span.to > span.from) return value;
  const atLineStart = span.from === 0 || text[span.from - 1] === "\n";
  const next = span.from < text.length ? text[span.from] : undefined;
  let insert = value;
  if (!atLineStart) {
    if (insert.endsWith("\n") && next === "\n") insert = insert.slice(0, -1);
    insert = `\n${insert}`;
  }
  if (!insert.endsWith("\n") && next !== undefined && next !== "\n") insert = `${insert}\n`;
  return insert;
}

function paneText(
  region: Extract<MergeRegion, { kind: "conflict" }>,
  pane: Pane,
  decision?: Decision
) {
  if (pane === "result") return decision ? region[decision.side] : region.local;
  return region[pane];
}

function conflictSpans(
  text: string,
  regions: MergeRegion[],
  pane: Pane,
  decisions: Map<number, Decision>
): Span[] {
  const spans: Span[] = [];
  let cursor = 0;
  regions.forEach((region, index) => {
    if (region.kind === "stable") {
      const found = region.text ? text.indexOf(region.text, cursor) : -1;
      if (found !== -1) cursor = found + region.text.length;
      return;
    }
    const decision = decisions.get(index);
    const rawValue = paneText(region, pane, decision);
    let value = pane === "result" && decision?.insert !== undefined ? decision.insert : rawValue;
    let from = value ? text.indexOf(value, cursor) : -1;
    if (from === -1 && value && pane === "result" && decision?.insert !== undefined) {
      const fallback = rawValue;
      const fallbackFrom = fallback ? text.indexOf(fallback, cursor) : -1;
      if (fallbackFrom !== -1) {
        value = fallback;
        from = fallbackFrom;
      }
    }
    if (!value) {
      spans.push({ index, from: cursor, to: cursor });
      return;
    }
    if (from === -1) return;
    cursor = from + value.length;
    spans.push({ index, from, to: cursor });
  });
  return spans;
}

function conflictReplacement(
  text: string,
  span: Span,
  region: Extract<MergeRegion, { kind: "conflict" }>,
  side: Side
) {
  if (region.format === "json" && !region[side].trim()) {
    const removed = text.slice(span.from, span.to);
    const after = text.slice(span.to).replace(/^\s+/u, "");
    const hasFollowing =
      after.length > 0 &&
      !after.startsWith("}") &&
      !after.startsWith("]") &&
      !after.startsWith(",");
    if (!hasFollowing && !removed.replace(/\s+$/u, "").endsWith(",")) {
      const before = text.slice(0, span.from);
      const comma = /,(\s*)$/u.exec(before);
      if (comma) {
        const commaFrom = before.length - comma[0].length;
        const keep = before.slice(commaFrom + 1).replace(/[ \t]+$/u, "");
        return { from: commaFrom, to: span.to, insert: keep };
      }
    }
  }
  const without = text.slice(0, span.from) + text.slice(span.to);
  let value = region[side];
  const zeroWidthSide = region.local === "" || region.remote === "";
  if (region.format === "json") {
    value = zeroWidthSide
      ? adjustPlaybookJsonInsert({
          text: without,
          from: span.from,
          to: span.from,
          value,
          region,
        })
      : adjustPlaybookJsonInsert({
          text,
          from: span.from,
          to: span.to,
          value,
          region,
        });
  }
  const zeroWidthConflict = zeroWidthSide || region.base === "";
  const insert =
    span.to === span.from || zeroWidthConflict
      ? insertForSpan(without, { index: span.index, from: span.from, to: span.from }, value)
      : value;
  return { from: span.from, to: span.to, insert };
}

function ordinalsOf(regions: MergeRegion[]) {
  const ordinals = new Map<number, number>();
  let ordinal = 0;
  regions.forEach((region, index) => {
    if (region.kind !== "conflict") return;
    ordinal += 1;
    ordinals.set(index, ordinal);
  });
  return ordinals;
}

function ConflictActions({
  ordinal,
  decision,
  sides,
  onDecide,
}: {
  ordinal: number;
  decision: Side | null;
  sides: readonly Side[];
  onDecide: (side: Side) => void;
}) {
  return (
    <div className="inline-flex h-8 w-fit max-w-full items-center gap-2 rounded-lg border border-border bg-card px-2 shadow-sm">
      <span className="text-[11px] font-semibold text-foreground">冲突 {ordinal}</span>
      <Badge tone={decision ? "success" : "warning"}>{decision ? "已解决" : "未解决"}</Badge>
      {sides.map((side) => (
        <Button
          key={side}
          size="sm"
          title={DECISION_LABEL[side]}
          variant={decision === side ? "default" : "outline"}
          onClick={() => onDecide(side)}
        >
          {SIDE_LABEL[side]}
        </Button>
      ))}
    </div>
  );
}

class ConflictPanel extends WidgetType {
  private root: Root | null = null;

  constructor(
    private readonly index: number,
    private readonly ordinal: number,
    private readonly decision: Side | null,
    private readonly sides: readonly Side[],
    private readonly onDecide: (index: number, side: Side) => void
  ) {
    super();
  }

  override eq(other: WidgetType) {
    return (
      other instanceof ConflictPanel &&
      other.index === this.index &&
      other.ordinal === this.ordinal &&
      other.decision === this.decision &&
      other.sides.join(",") === this.sides.join(",")
    );
  }

  override ignoreEvent() {
    return true;
  }

  override toDOM() {
    const host = document.createElement("div");
    host.className = "cm-conflict-panel";
    this.root = createRoot(host);
    this.root.render(
      <ConflictActions
        ordinal={this.ordinal}
        decision={this.decision}
        sides={this.sides}
        onDecide={(side) => this.onDecide(this.index, side)}
      />
    );
    return host;
  }

  override destroy() {
    this.root?.unmount();
    this.root = null;
  }
}

function decisionPanels(
  regions: MergeRegion[],
  onDecide: (index: number, side: Side) => void,
  sides: readonly Side[]
) {
  const ordinals = ordinalsOf(regions);
  return EditorView.decorations.compute(["doc", decisionsField], (state) => {
    const decisions = state.field(decisionsField);
    const spans = conflictSpans(state.doc.toString(), regions, "result", decisions);
    return Decoration.set(
      spans
        .filter((span) => !decisions.has(span.index))
        .map((span) =>
          Decoration.widget({
            widget: new ConflictPanel(
              span.index,
              ordinals.get(span.index) ?? span.index + 1,
              null,
              sides,
              onDecide
            ),
            side: -1,
            block: true,
          }).range(span.from)
        ),
      true
    );
  });
}

const conflictMarks = (regions: MergeRegion[], pane: Pane, panelHeight: number) =>
  EditorView.decorations.compute(["doc", decisionsField], (state) => {
    const decisions = state.field(decisionsField);
    const decorations: Range<Decoration>[] = [];
    for (const span of conflictSpans(state.doc.toString(), regions, pane, decisions)) {
      if (span.to > span.from) {
        decorations.push(Decoration.mark({ class: "cm-merge-conflict" }).range(span.from, span.to));
      }
      if (pane !== "result" && !decisions.has(span.index)) {
        decorations.push(
          Decoration.widget({
            widget: new RowSpacer(panelHeight),
            side: -1,
            block: true,
          }).range(span.from)
        );
      }
    }
    return Decoration.set(decorations, true);
  });

/**
 * Three-way conflict resolution: local and remote are read-only references, the
 * middle pane is the editable result that gets saved. Decisions and their text
 * changes share one transaction, so undo reverts both and the panel returns.
 */
export function ContentThreeWayMerge({
  regions,
  localText,
  remoteText,
  panelHeight = 32,
  sides = DEFAULT_DECISION_SIDES,
  readOnly = false,
  onReady,
  trailing,
}: {
  regions: MergeRegion[];
  localText: string;
  remoteText: string;
  panelHeight?: number;
  /** Decision sides shown in each conflict panel. */
  sides?: readonly Side[];
  readOnly?: boolean;
  onReady?: (handle: ContentMergeHandle) => void;
  trailing?: ReactNode;
}) {
  const hosts = useRef<Record<Pane, HTMLDivElement | null>>({
    local: null,
    result: null,
    remote: null,
  });
  const editors = useRef<Partial<Record<Pane, EditorView>>>({});
  const syncing = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const [status, setStatus] = useState({ solved: 0, total: 0 });
  const [active, setActive] = useState<number | null>(null);

  const texts: Record<Pane, string> = useMemo(
    () => ({ local: localText, result: localText, remote: remoteText }),
    [localText, remoteText]
  );
  const conflictIndexes = useMemo(
    () => regions.flatMap((region, index) => (region.kind === "conflict" ? [index] : [])),
    [regions]
  );
  const sidesKey = sides.join(",");
  const stableSides = useMemo(() => (sidesKey ? (sidesKey.split(",") as Side[]) : []), [sidesKey]);

  const readStatus = useCallback(
    (view: EditorView) => {
      const decisions = view.state.field(decisionsField);
      const unresolved = conflictIndexes.filter((index) => !decisions.has(index));
      setStatus({
        solved: conflictIndexes.length - unresolved.length,
        total: conflictIndexes.length,
      });
    },
    [conflictIndexes]
  );

  const syncScroll = useCallback((source: Pane) => {
    if (syncing.current) return;
    const origin = editors.current[source]?.scrollDOM;
    if (!origin) return;
    syncing.current = true;
    const ratio = origin.scrollTop / Math.max(1, origin.scrollHeight - origin.clientHeight);
    for (const pane of ["local", "result", "remote"] as const) {
      const other = editors.current[pane]?.scrollDOM;
      if (other && other !== origin)
        other.scrollTop = ratio * Math.max(0, other.scrollHeight - other.clientHeight);
    }
    syncing.current = false;
  }, []);

  const decide = useCallback(
    (index: number, side: Side) => {
      const result = editors.current.result;
      const region = regions[index];
      if (!result || !region || region.kind !== "conflict") return;
      const text = result.state.doc.toString();
      const span = conflictSpans(text, regions, "result", result.state.field(decisionsField)).find(
        (candidate) => candidate.index === index
      );
      if (!span) {
        result.dispatch({
          effects: setDecision.of({ index, side }),
          annotations: mergeControlAnnotation.of(true),
        });
        setActive(index);
        return;
      }
      const replacement = conflictReplacement(text, span, region, side);
      result.dispatch({
        changes: replacement,
        effects: setDecision.of({ index, side, insert: replacement.insert }),
        annotations: mergeControlAnnotation.of(true),
      });
      setActive(index);
    },
    [regions]
  );

  function decideAll(side: Side) {
    const result = editors.current.result;
    if (!result) return;
    const initialText = result.state.doc.toString();
    let workingText = initialText;
    let workingDecisions = new Map(result.state.field(decisionsField));
    for (const index of conflictIndexes) {
      const region = regions[index];
      if (!region || region.kind !== "conflict") continue;
      const span = conflictSpans(workingText, regions, "result", workingDecisions).find(
        (candidate) => candidate.index === index
      );
      if (!span) {
        workingDecisions = new Map(workingDecisions);
        workingDecisions.set(index, { side });
        continue;
      }
      const replacement = conflictReplacement(workingText, span, region, side);
      workingText =
        workingText.slice(0, replacement.from) +
        replacement.insert +
        workingText.slice(replacement.to);
      workingDecisions = new Map(workingDecisions);
      workingDecisions.set(index, { side, insert: replacement.insert });
    }
    const effects = conflictIndexes.map((index) => {
      const insert = workingDecisions.get(index)?.insert;
      return setDecision.of({
        index,
        side,
        ...(insert !== undefined ? { insert } : {}),
      });
    });
    const hasChanges = workingText !== initialText;
    if (!hasChanges && effects.length === 0) return;
    result.dispatch({
      ...(hasChanges ? { changes: { from: 0, to: initialText.length, insert: workingText } } : {}),
      effects,
      annotations: mergeControlAnnotation.of(true),
    });
  }

  function jump(direction: 1 | -1) {
    const result = editors.current.result;
    if (!result) return;
    const decisions = result.state.field(decisionsField);
    const unresolved = conflictIndexes.filter((index) => !decisions.has(index));
    if (!unresolved.length) return;
    const currentPosition = active === null ? -1 : unresolved.indexOf(active);
    const next =
      direction > 0
        ? (currentPosition + 1) % unresolved.length
        : (currentPosition - 1 + unresolved.length) % unresolved.length;
    const index = unresolved[next];
    setActive(index);
    for (const pane of ["local", "result", "remote"] as const) {
      const editor = editors.current[pane];
      if (!editor) continue;
      const span = conflictSpans(
        editor.state.doc.toString(),
        regions,
        pane,
        editor.state.field(decisionsField)
      ).find((candidate) => candidate.index === index);
      if (span) editor.dispatch({ effects: EditorView.scrollIntoView(span.from, { y: "center" }) });
    }
  }

  useEffect(() => {
    const created: EditorView[] = [];
    for (const pane of ["local", "result", "remote"] as const) {
      const parent = hosts.current[pane];
      if (!parent) continue;
      const editable = pane === "result";
      const canEdit = editable && !readOnly;
      const view = new EditorView({
        parent,
        state: EditorState.create({
          doc: texts[pane],
          extensions: [
            lineNumbers(),
            EditorView.lineWrapping,
            highlightActiveLine(),
            decisionsField,
            decisionHistory,
            history(),
            keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
            search({ top: true }),
            contentLanguageExtension(),
            mergeEditorTheme,
            ...(editable ? [decisionPanels(regions, decide, stableSides)] : []),
            conflictMarks(regions, pane, panelHeight),
            ...(canEdit ? [] : readOnlyMergeExtensions()),
            EditorView.updateListener.of((update) => {
              if (update.docChanged || update.transactions.length) readStatus(update.view);
            }),
          ],
        }),
      });
      editors.current[pane] = view;
      created.push(view);
      view.scrollDOM.addEventListener("scroll", () => syncScroll(pane));
    }
    const result = editors.current.result;
    if (result) {
      readStatus(result);
      onReadyRef.current?.({
        getText: () => result.state.doc.toString(),
        pending: () => {
          const decisions = result.state.field(decisionsField);
          const total = conflictIndexes.length;
          const solved = conflictIndexes.filter((index) => decisions.has(index)).length;
          return { unresolved: total - solved, total };
        },
      });
    }
    return () => {
      for (const view of created) view.destroy();
      editors.current = {};
    };
  }, [
    conflictIndexes,
    panelHeight,
    regions,
    stableSides,
    readOnly,
    texts,
    decide,
    syncScroll,
    readStatus,
  ]);

  const unresolvedCount = Math.max(0, status.total - status.solved);
  const position = (() => {
    if (!unresolvedCount || active === null) return 0;
    const result = editors.current.result;
    if (!result) return 0;
    const decisions = result.state.field(decisionsField);
    const unresolved = conflictIndexes.filter((index) => !decisions.has(index));
    const at = unresolved.indexOf(active);
    if (at >= 0) return at + 1;
    const next = unresolved.find((index) => index > active);
    return next === undefined ? 1 : unresolved.indexOf(next) + 1;
  })();

  return (
    <div className="space-y-3" data-testid="content-three-way-merge">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          aria-label="上一处冲突"
          title="上一处冲突"
          onClick={() => jump(-1)}
        >
          ‹
        </Button>
        <span className="min-w-10 text-center text-xs text-muted-foreground" aria-live="polite">
          {position}/{unresolvedCount}
        </span>
        <Button
          size="sm"
          variant="outline"
          aria-label="下一处冲突"
          title="下一处冲突"
          onClick={() => jump(1)}
        >
          ›
        </Button>
        <Badge tone={unresolvedCount ? "warning" : "success"}>
          已解决 {status.solved}/{status.total}
        </Badge>
        <Button size="sm" variant="outline" onClick={() => decideAll("local")}>
          整篇采用内容库
        </Button>
        <Button size="sm" variant="outline" onClick={() => decideAll("remote")}>
          整篇采用远端
        </Button>
        <span className="flex-1" />
        {trailing}
      </div>
      <div
        className="overflow-hidden rounded-2xl border border-border bg-code-surface"
        data-testid="content-three-way-panes"
      >
        <div className="grid grid-cols-3 divide-x divide-border border-b border-border bg-muted/40">
          {(["local", "result", "remote"] as const).map((pane) => (
            <div key={pane} className="flex items-center gap-2 px-3 py-1.5">
              <span className="text-[11px] font-semibold text-foreground">{PANE_LABEL[pane]}</span>
              {pane === "result" ? <Badge tone="default">保存这一栏</Badge> : null}
              <span className="ml-auto text-[10px] text-muted-foreground">
                {pane === "result" && readOnly ? "只读 · 冲突裁决后保存这一栏" : PANE_HINT[pane]}
              </span>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-3 divide-x divide-border">
          {(["local", "result", "remote"] as const).map((pane) => (
            <div
              key={pane}
              ref={(element) => {
                hosts.current[pane] = element;
              }}
              className="h-96 overflow-hidden text-xs"
            />
          ))}
        </div>
      </div>
    </div>
  );
}
