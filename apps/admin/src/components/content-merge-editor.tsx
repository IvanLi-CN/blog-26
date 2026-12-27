import { defaultKeymap, history, historyKeymap, invertedEffects } from "@codemirror/commands";
import {
  getChunks,
  goToNextChunk,
  goToPreviousChunk,
  Chunk as MergeChunk,
  unifiedMergeView,
} from "@codemirror/merge";
import { EditorState, StateEffect, StateField, Text, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, keymap, lineNumbers, WidgetType } from "@codemirror/view";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import type { ContentMergeHandle } from "~/components/content-merge-handle";
import { Button } from "~/components/ui";
import { mergeControlAnnotation, readOnlyMergeExtensions } from "~/editor/merge-editor-readonly";
import { mergeEditorTheme } from "~/editor/merge-editor-theme";

type Chunk = { fromA: number; toA: number; fromB: number; toB: number };

const chooseLocal = StateEffect.define<string>();
const unchooseLocal = StateEffect.define<string>();
const replaceLocalChoices = StateEffect.define<ReadonlySet<string>>();

const remoteDocField = StateField.define<Text>({
  create: () => Text.empty,
  update: (value) => value,
});

const localChoices = StateField.define<Set<string>>({
  create: () => new Set(),
  update(value, transaction) {
    let next = value;
    const hasExplicitChoices = transaction.effects.some((effect) => effect.is(replaceLocalChoices));
    if (transaction.docChanged && !hasExplicitChoices) {
      next = remapLocalChoices(value, transaction, transaction.startState.field(remoteDocField));
    }
    for (const effect of transaction.effects) {
      if (effect.is(chooseLocal)) {
        if (next.has(effect.value)) continue;
        next = new Set(next);
        next.add(effect.value);
      } else if (effect.is(unchooseLocal)) {
        if (!next.has(effect.value)) continue;
        next = new Set(next);
        next.delete(effect.value);
      } else if (effect.is(replaceLocalChoices)) {
        next = new Set(effect.value);
      }
    }
    return next;
  },
});

const localChoicesHistory = invertedEffects.of((transaction) => {
  const effects: StateEffect<unknown>[] = [];
  const previous = transaction.startState.field(localChoices);
  for (const effect of transaction.effects) {
    if (effect.is(chooseLocal) && !previous.has(effect.value))
      effects.push(unchooseLocal.of(effect.value));
    else if (effect.is(unchooseLocal) && previous.has(effect.value))
      effects.push(chooseLocal.of(effect.value));
    else if (effect.is(replaceLocalChoices)) effects.push(replaceLocalChoices.of(previous));
  }
  return effects;
});

function chunkKey(remote: string, local: string) {
  return `${remote}\u0000${local}`;
}

function clampChunkPos(doc: Text, pos: number) {
  return Math.min(Math.max(pos, 0), doc.length);
}

function sliceChunk(doc: Text, from: number, to: number) {
  return doc.sliceString(clampChunkPos(doc, from), clampChunkPos(doc, to));
}

function keyedChunks(chunks: readonly Chunk[], remoteDoc: Text, localDoc: Text) {
  const counts = new Map<string, number>();
  return chunks.map((chunk) => {
    const remoteSlice = sliceChunk(remoteDoc, chunk.fromA, chunk.toA);
    const localSlice = sliceChunk(localDoc, chunk.fromB, chunk.toB);
    const content = chunkKey(remoteSlice, localSlice);
    const ordinal = counts.get(content) ?? 0;
    counts.set(content, ordinal + 1);
    return { chunk, content, key: `${content}\u0000${ordinal}`, remoteSlice, localSlice };
  });
}

function remapLocalChoices(chosen: ReadonlySet<string>, transaction: Transaction, remote: Text) {
  if (chosen.size === 0) return new Set<string>();
  const oldDoc = transaction.startState.doc;
  const newDoc = transaction.newDoc;
  const oldChunks = keyedChunks(getChunks(transaction.startState)?.chunks ?? [], remote, oldDoc);
  const newChunks = keyedChunks(
    MergeChunk.build(remote, newDoc, { scanLimit: 500 }),
    remote,
    newDoc
  );
  const next = new Set<string>();
  for (const entry of oldChunks) {
    if (!chosen.has(entry.key)) continue;
    const rawFrom = clampChunkPos(oldDoc, entry.chunk.fromB);
    const rawTo = clampChunkPos(oldDoc, entry.chunk.toB);
    const from = transaction.changes.mapPos(rawFrom, 1);
    const to = transaction.changes.mapPos(rawTo, rawFrom === rawTo ? 1 : -1);
    const match = newChunks.find(
      (candidate) =>
        clampChunkPos(newDoc, candidate.chunk.fromB) === from &&
        clampChunkPos(newDoc, candidate.chunk.toB) === to &&
        candidate.content === entry.content
    );
    if (match) next.add(match.key);
  }
  return next;
}

function adoptRemoteChunk(view: EditorView, remote: Text, chunk: Chunk) {
  const oldKeyed = keyedChunks(getChunks(view.state)?.chunks ?? [], remote, view.state.doc);
  const oldChosen = view.state.field(localChoices);
  const from = clampChunkPos(view.state.doc, chunk.fromB);
  const to = clampChunkPos(view.state.doc, chunk.toB);
  const remoteFrom = clampChunkPos(remote, chunk.fromA);
  const remoteTo = clampChunkPos(remote, chunk.toA);
  const changes = {
    from,
    to,
    insert: remote.sliceString(remoteFrom, remoteTo),
  };
  const nextState = view.state.update({
    changes,
    annotations: mergeControlAnnotation.of(true),
  }).state;
  const newKeyed = keyedChunks(
    MergeChunk.build(remote, nextState.doc, { scanLimit: 500 }),
    remote,
    nextState.doc
  );
  const newChosen = new Set<string>();
  const adoptedIndex = oldKeyed.findIndex(
    (entry) => entry.chunk.fromB === chunk.fromB && entry.chunk.toB === chunk.toB
  );
  let nextIndex = 0;
  for (let oldIndex = 0; oldIndex < oldKeyed.length; oldIndex += 1) {
    if (oldIndex === adoptedIndex) continue;
    const oldEntry = oldKeyed[oldIndex];
    if (!oldEntry) continue;
    while (nextIndex < newKeyed.length && newKeyed[nextIndex]?.content !== oldEntry.content)
      nextIndex += 1;
    const newEntry = newKeyed[nextIndex];
    if (!newEntry) continue;
    if (oldChosen.has(oldEntry.key)) newChosen.add(newEntry.key);
    nextIndex += 1;
  }
  view.dispatch({
    changes,
    effects: replaceLocalChoices.of(newChosen),
    annotations: mergeControlAnnotation.of(true),
  });
}

class ChunkControls extends WidgetType {
  constructor(
    private readonly chunk: Chunk,
    private readonly remote: Text,
    private readonly key: string,
    private readonly remoteSlice: string,
    private readonly localSlice: string,
    private readonly chosenLocal: boolean
  ) {
    super();
  }

  override eq(other: WidgetType) {
    return (
      other instanceof ChunkControls &&
      other.chunk.fromB === this.chunk.fromB &&
      other.key === this.key &&
      other.remoteSlice === this.remoteSlice &&
      other.localSlice === this.localSlice &&
      other.chosenLocal === this.chosenLocal
    );
  }

  override ignoreEvent() {
    return false;
  }

  override toDOM() {
    const row = document.createElement("div");
    row.className =
      "cm-merge-actions mb-1 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-2 py-1 shadow-sm";
    row.style.display = "inline-flex";
    row.style.width = "fit-content";
    row.style.maxWidth = "100%";
    const label = document.createElement("span");
    label.textContent = this.chosenLocal ? "这一处差异 · 已采用内容库" : "这一处差异";
    label.className = "text-[11px] font-medium text-foreground";
    row.appendChild(label);
    const keepLocal = document.createElement("button");
    keepLocal.type = "button";
    keepLocal.textContent = "采用内容库";
    keepLocal.className = this.chosenLocal
      ? "cursor-pointer rounded-md border border-primary/60 bg-primary/20 px-2 py-0.5 text-[11px] font-medium text-foreground"
      : "cursor-pointer rounded-md border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted/70";
    keepLocal.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const view = (event.currentTarget as HTMLElement).closest(".cm-editor") as HTMLElement | null;
      const target = view ? EditorView.findFromDOM(view) : null;
      target?.dispatch({
        effects: chooseLocal.of(this.key),
      });
    });
    row.appendChild(keepLocal);
    const takeRemote = document.createElement("button");
    takeRemote.type = "button";
    takeRemote.textContent = "采用远端";
    takeRemote.className =
      "cursor-pointer rounded-md border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-primary/20";
    takeRemote.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const view = (event.currentTarget as HTMLElement).closest(".cm-editor") as HTMLElement | null;
      const target = view ? EditorView.findFromDOM(view) : null;
      if (target) adoptRemoteChunk(target, this.remote, this.chunk);
    });
    row.appendChild(takeRemote);
    return row;
  }
}

function controlsLayer(remote: Text) {
  return EditorView.decorations.compute(["doc", localChoices], (state) => {
    const chosen = state.field(localChoices);
    const chunks = keyedChunks(getChunks(state)?.chunks ?? [], remote, state.doc);
    return Decoration.set(
      chunks.map(({ chunk, key, remoteSlice, localSlice }) =>
        Decoration.widget({
          widget: new ChunkControls(chunk, remote, key, remoteSlice, localSlice, chosen.has(key)),
          side: -1,
          block: true,
        }).range(chunk.fromB)
      ),
      true
    );
  });
}

export interface ContentMergeEditorProps {
  /** Document kept in the content library. */
  localText: string;
  /** Document currently stored in the repository. */
  remoteText: string;
  onReady?: (handle: ContentMergeHandle) => void;
  /** When true, the document can only change through conflict controls. */
  readOnly?: boolean;
  /** Rendered at the far right of the operation row. */
  trailing?: ReactNode;
}

/**
 * Unified merge view: the editable buffer is the local document, the reference
 * document is the repository version. Every difference carries its own visible
 * control row inside the document; the toolbar only navigates and takes a
 * whole-file version.
 */
export function ContentMergeEditor({
  localText,
  remoteText,
  onReady,
  readOnly = false,
  trailing,
}: ContentMergeEditorProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const [chunks, setChunks] = useState({ count: 0, index: 0 });

  useEffect(() => {
    const parent = host.current;
    if (!parent) return undefined;
    const remote = Text.of(remoteText.split(/\r?\n/u));
    const track = (editor: EditorView) => {
      const list = getChunks(editor.state)?.chunks ?? [];
      const head = editor.state.selection.main.head;
      const found = list.findIndex((chunk) => head <= chunk.toB);
      setChunks({ count: list.length, index: found === -1 ? list.length - 1 : found });
    };
    const next = new EditorView({
      parent,
      state: EditorState.create({
        doc: localText,
        extensions: [
          lineNumbers(),
          remoteDocField.init(() => remote),
          localChoices,
          localChoicesHistory,
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          ...(readOnly ? readOnlyMergeExtensions() : []),
          controlsLayer(remote),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet || update.transactions.length)
              track(update.view);
          }),
          unifiedMergeView({
            original: remoteText,
            mergeControls: false,
            collapseUnchanged: { margin: 3, minSize: 4 },
          }),
        ],
      }),
    });
    next.dispatch({ effects: StateEffect.appendConfig.of(mergeEditorTheme) });
    view.current = next;
    onReadyRef.current?.({
      getText: () => next.state.doc.toString(),
      pending: () => {
        const list = keyedChunks(getChunks(next.state)?.chunks ?? [], remote, next.state.doc);
        const chosen = next.state.field(localChoices);
        const unresolved = list.filter((entry) => !chosen.has(entry.key)).length;
        return { unresolved, total: list.length };
      },
    });
    track(next);
    return () => {
      next.destroy();
      view.current = null;
    };
  }, [localText, remoteText, readOnly]);

  function replaceWholeDocument(text: string, markLocal = false) {
    const editor = view.current;
    if (!editor) return;
    const changes = { from: 0, to: editor.state.doc.length, insert: text };
    if (!markLocal) {
      editor.dispatch({
        changes,
        effects: replaceLocalChoices.of(new Set()),
        annotations: mergeControlAnnotation.of(true),
      });
      return;
    }
    const nextState = editor.state.update({
      changes,
      annotations: mergeControlAnnotation.of(true),
    }).state;
    const remote = Text.of(remoteText.split(/\r?\n/u));
    const chunks = keyedChunks(
      MergeChunk.build(remote, nextState.doc, { scanLimit: 500 }),
      remote,
      nextState.doc
    );
    editor.dispatch({
      changes,
      effects: replaceLocalChoices.of(new Set(chunks.map((entry) => entry.key))),
      annotations: mergeControlAnnotation.of(true),
    });
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          aria-label="上一处冲突"
          title="上一处冲突"
          onClick={() => view.current && goToPreviousChunk(view.current)}
        >
          ‹
        </Button>
        <span className="min-w-10 text-center text-xs text-muted-foreground" aria-live="polite">
          {chunks.count ? chunks.index + 1 : 0}/{chunks.count}
        </span>
        <Button
          size="sm"
          variant="outline"
          aria-label="下一处冲突"
          title="下一处冲突"
          onClick={() => view.current && goToNextChunk(view.current)}
        >
          ›
        </Button>
        <Button size="sm" variant="outline" onClick={() => replaceWholeDocument(localText, true)}>
          整篇回到内容库
        </Button>
        <Button size="sm" variant="outline" onClick={() => replaceWholeDocument(remoteText)}>
          整篇采用远端
        </Button>
        <span className="flex-1" />
        {trailing}
      </div>
      <div
        ref={host}
        data-testid="content-merge-editor"
        className="max-h-[28rem] overflow-auto rounded-2xl bg-code-surface text-xs"
      />
    </div>
  );
}
