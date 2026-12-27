import { defaultKeymap, history, historyKeymap, invertedEffects } from "@codemirror/commands";
import { getChunks, Chunk as MergeChunk, MergeView } from "@codemirror/merge";
import { search, searchKeymap } from "@codemirror/search";
import { RangeSet, StateEffect, StateField, Text, Transaction } from "@codemirror/state";
import { EditorView, GutterMarker, gutter, highlightActiveLine, keymap } from "@codemirror/view";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ContentMergeHandle } from "~/components/content-merge-handle";
import { Button } from "~/components/ui";
import { contentLanguageExtension } from "~/editor/merge-editor-language";
import { mergeControlAnnotation, readOnlyMergeExtensions } from "~/editor/merge-editor-readonly";
import { mergeEditorTheme } from "~/editor/merge-editor-theme";

type Chunk = { fromA: number; toA: number; fromB: number; toB: number };

const chooseLocalChunk = StateEffect.define<string>();
const unchooseLocalChunk = StateEffect.define<string>();
const replaceLocalChoices = StateEffect.define<ReadonlySet<string>>();
const setRemoteDoc = StateEffect.define<Text>();

const remoteDocField = StateField.define<Text>({
  create: () => Text.empty,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setRemoteDoc)) return effect.value;
    }
    return value;
  },
});

const localChoicesField = StateField.define<Set<string>>({
  create: () => new Set(),
  update(value, transaction) {
    let next = value;
    const hasExplicitChoices = transaction.effects.some((effect) => effect.is(replaceLocalChoices));
    const oldRemote = transaction.startState.field(remoteDocField);
    let newRemote = oldRemote;
    let remoteChanged = false;
    for (const effect of transaction.effects) {
      if (effect.is(setRemoteDoc)) {
        newRemote = effect.value;
        remoteChanged = true;
      }
    }
    if ((transaction.docChanged || remoteChanged) && !hasExplicitChoices) {
      next = remapLocalChoices(value, transaction, oldRemote, newRemote);
    }
    for (const effect of transaction.effects) {
      if (effect.is(chooseLocalChunk)) {
        if (next.has(effect.value)) continue;
        next = new Set(next);
        next.add(effect.value);
      } else if (effect.is(unchooseLocalChunk)) {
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
  const previous = transaction.startState.field(localChoicesField);
  for (const effect of transaction.effects) {
    if (effect.is(chooseLocalChunk) && !previous.has(effect.value))
      effects.push(unchooseLocalChunk.of(effect.value));
    else if (effect.is(unchooseLocalChunk) && previous.has(effect.value))
      effects.push(chooseLocalChunk.of(effect.value));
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
    const content = chunkKey(
      sliceChunk(remoteDoc, chunk.fromA, chunk.toA),
      sliceChunk(localDoc, chunk.fromB, chunk.toB)
    );
    const ordinal = counts.get(content) ?? 0;
    counts.set(content, ordinal + 1);
    return { chunk, content, key: `${content}\u0000${ordinal}` };
  });
}

function remapLocalChoices(
  chosen: ReadonlySet<string>,
  transaction: Transaction,
  oldRemote: Text,
  newRemote: Text
) {
  if (chosen.size === 0) return new Set<string>();
  const oldDoc = transaction.startState.doc;
  const newDoc = transaction.newDoc;
  const oldChunks = keyedChunks(getChunks(transaction.startState)?.chunks ?? [], oldRemote, oldDoc);
  const newChunks = keyedChunks(
    MergeChunk.build(newRemote, newDoc, { scanLimit: 500 }),
    newRemote,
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

class ChunkAction extends GutterMarker {
  constructor(
    private readonly chosenLocal: boolean,
    private readonly keepLocal: () => void,
    private readonly adopt: () => void
  ) {
    super();
  }

  override toDOM() {
    const wrap = document.createElement("span");
    wrap.className = "inline-flex gap-0.5 pr-1";
    const local = document.createElement("button");
    local.type = "button";
    local.title = this.chosenLocal ? "已采用内容库" : "采用内容库的这一块";
    local.textContent = "本";
    local.className = this.chosenLocal
      ? "cursor-pointer rounded border border-primary/60 bg-primary/20 px-1 text-[10px] leading-4 text-foreground"
      : "cursor-pointer rounded border border-border bg-card px-1 text-[10px] leading-4 text-foreground hover:bg-muted";
    local.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.keepLocal();
    });
    wrap.appendChild(local);
    const remote = document.createElement("button");
    remote.type = "button";
    remote.title = "采用远端的这一块";
    remote.textContent = "←";
    remote.className =
      "cursor-pointer rounded border border-border bg-card px-1 text-[10px] leading-4 text-foreground hover:bg-muted";
    remote.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.adopt();
    });
    wrap.appendChild(remote);
    return wrap;
  }

  override eq() {
    return false;
  }
}

class PushLocalAction extends GutterMarker {
  constructor(private readonly run: () => void) {
    super();
  }

  override toDOM() {
    const button = document.createElement("button");
    button.type = "button";
    button.title = "把内容库的这一块写回远端";
    button.textContent = "→";
    button.className =
      "mr-1 cursor-pointer rounded border border-border bg-card px-1 text-[10px] leading-4 text-foreground hover:bg-muted";
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.run();
    });
    return button;
  }

  override eq() {
    return false;
  }
}

/** Side-by-side comparison; both panes stay editable and the local pane is the result. */
export function ContentSplitMerge({
  localText,
  remoteText,
  onReady,
  readOnly = false,
  trailing,
}: {
  localText: string;
  remoteText: string;
  onReady?: (handle: ContentMergeHandle) => void;
  readOnly?: boolean;
  trailing?: ReactNode;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<MergeView | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const trackRef = useRef<() => void>(() => undefined);
  const [chunks, setChunks] = useState({ count: 0, index: 0 });

  useEffect(() => {
    const parent = host.current;
    if (!parent) return undefined;
    const openChunks = () => (view.current ? (getChunks(view.current.b.state)?.chunks ?? []) : []);

    const refresh = () => {
      view.current?.a.dispatch({});
      view.current?.b.dispatch({});
    };

    const adoptChunk = (chunk: Chunk) => {
      const merge = view.current;
      if (!merge) return;
      const oldKeyed = keyedChunks(openChunks(), merge.a.state.doc, merge.b.state.doc);
      const oldChosen = merge.b.state.field(localChoicesField);
      const from = clampChunkPos(merge.b.state.doc, chunk.fromB);
      const to = clampChunkPos(merge.b.state.doc, chunk.toB);
      const remoteFrom = clampChunkPos(merge.a.state.doc, chunk.fromA);
      const remoteTo = clampChunkPos(merge.a.state.doc, chunk.toA);
      const changes = {
        from,
        to,
        insert: merge.a.state.sliceDoc(remoteFrom, remoteTo),
      };
      const nextState = merge.b.state.update({
        changes,
        annotations: mergeControlAnnotation.of(true),
      }).state;
      const newKeyed = keyedChunks(
        MergeChunk.build(merge.a.state.doc, nextState.doc, { scanLimit: 500 }),
        merge.a.state.doc,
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
      merge.b.dispatch({
        changes,
        effects: replaceLocalChoices.of(newChosen),
        annotations: mergeControlAnnotation.of(true),
      });
    };

    const localGutter = gutter({
      class: "cm-chunk-actions",
      markers: (pane) => {
        const merge = view.current;
        if (!merge) return RangeSet.empty;
        const chosen = pane.state.field(localChoicesField);
        return RangeSet.of(
          keyedChunks(openChunks(), merge.a.state.doc, merge.b.state.doc).map(({ chunk, key }) =>
            new ChunkAction(
              chosen.has(key),
              () => {
                view.current?.b.dispatch({ effects: chooseLocalChunk.of(key) });
                trackRef.current();
              },
              () => adoptChunk(chunk)
            ).range(pane.state.doc.lineAt(Math.min(chunk.fromB, pane.state.doc.length)).from)
          ),
          true
        );
      },
    });

    const remoteGutter = gutter({
      class: "cm-chunk-push",
      markers: (pane) =>
        RangeSet.of(
          openChunks().map((chunk) =>
            new PushLocalAction(() => {
              const merge = view.current;
              if (!merge) return;
              const oldRemoteDoc = merge.a.state.doc;
              const oldLocalDoc = merge.b.state.doc;
              const oldKeyed = keyedChunks(openChunks(), oldRemoteDoc, oldLocalDoc);
              const oldChosen = merge.b.state.field(localChoicesField);
              const remoteFrom = clampChunkPos(oldRemoteDoc, chunk.fromA);
              const remoteTo = clampChunkPos(oldRemoteDoc, chunk.toA);
              const localFrom = clampChunkPos(oldLocalDoc, chunk.fromB);
              const localTo = clampChunkPos(oldLocalDoc, chunk.toB);
              const changes = {
                from: remoteFrom,
                to: remoteTo,
                insert: oldLocalDoc.sliceString(localFrom, localTo),
              };
              const nextRemoteState = merge.a.state.update({
                changes,
                annotations: mergeControlAnnotation.of(true),
              }).state;
              const newKeyed = keyedChunks(
                MergeChunk.build(nextRemoteState.doc, oldLocalDoc, { scanLimit: 500 }),
                nextRemoteState.doc,
                oldLocalDoc
              );
              const pushedIndex = oldKeyed.findIndex(
                (entry) => entry.chunk.fromA === chunk.fromA && entry.chunk.toA === chunk.toA
              );
              const newChosen = new Set<string>();
              let nextIndex = 0;
              for (let oldIndex = 0; oldIndex < oldKeyed.length; oldIndex += 1) {
                if (oldIndex === pushedIndex) continue;
                const oldEntry = oldKeyed[oldIndex];
                if (!oldEntry) continue;
                while (
                  nextIndex < newKeyed.length &&
                  newKeyed[nextIndex]?.content !== oldEntry.content
                )
                  nextIndex += 1;
                const newEntry = newKeyed[nextIndex];
                if (!newEntry) continue;
                if (oldChosen.has(oldEntry.key)) newChosen.add(newEntry.key);
                nextIndex += 1;
              }
              merge.a.dispatch({
                changes,
                annotations: mergeControlAnnotation.of(true),
              });
              merge.b.dispatch({
                effects: [setRemoteDoc.of(merge.a.state.doc), replaceLocalChoices.of(newChosen)],
                annotations: Transaction.addToHistory.of(false),
              });
              refresh();
            }).range(pane.state.doc.lineAt(Math.min(chunk.fromA, pane.state.doc.length)).from)
          ),
          true
        ),
    });

    const next = new MergeView({
      parent,
      a: {
        doc: remoteText,
        extensions: [
          highlightActiveLine(),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          search({ top: true }),
          contentLanguageExtension(),
          ...(readOnly ? readOnlyMergeExtensions() : []),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            if (update.transactions.some((tr) => tr.annotation(mergeControlAnnotation))) return;
            const target = view.current?.b;
            if (!target) return;
            target.dispatch({
              effects: setRemoteDoc.of(update.state.doc),
              annotations: Transaction.addToHistory.of(false),
            });
          }),
        ],
      },
      b: {
        doc: localText,
        extensions: [
          highlightActiveLine(),
          remoteDocField.init(() => Text.of(remoteText.split(/\r?\n/u))),
          localChoicesField,
          localChoicesHistory,
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          search({ top: true }),
          contentLanguageExtension(),
          ...(readOnly ? readOnlyMergeExtensions() : []),
        ],
      },
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3 },
    });
    view.current = next;
    onReadyRef.current?.({
      getText: () => next.b.state.doc.toString(),
      pending: () => {
        const list = keyedChunks(openChunks(), next.a.state.doc, next.b.state.doc);
        const chosen = next.b.state.field(localChoicesField);
        const unresolved = list.filter((entry) => !chosen.has(entry.key)).length;
        return { unresolved, total: list.length };
      },
    });
    next.a.dispatch({ effects: StateEffect.appendConfig.of(mergeEditorTheme) });
    next.b.dispatch({ effects: StateEffect.appendConfig.of(mergeEditorTheme) });
    next.b.dispatch({ effects: StateEffect.appendConfig.of(localGutter) });
    next.a.dispatch({ effects: StateEffect.appendConfig.of(remoteGutter) });

    const track = () => {
      const list = openChunks();
      const head = next.b.state.selection.main.head;
      const found = list.findIndex((chunk) => head <= chunk.toB);
      setChunks({ count: list.length, index: found === -1 ? list.length - 1 : found });
    };
    trackRef.current = track;
    track();
    next.b.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet || update.transactions.length) track();
        })
      ),
    });
    return () => {
      next.destroy();
      view.current = null;
    };
  }, [localText, remoteText, readOnly]);

  function replaceLocal(text: string, markLocal = false) {
    const editor = view.current?.b;
    const merge = view.current;
    if (!editor || !merge) return;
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
    const chunks = MergeChunk.build(merge.a.state.doc, nextState.doc, { scanLimit: 500 });
    const keys = keyedChunks(chunks, merge.a.state.doc, nextState.doc).map((entry) => entry.key);
    editor.dispatch({
      changes,
      effects: replaceLocalChoices.of(new Set(keys)),
      annotations: mergeControlAnnotation.of(true),
    });
  }

  function jump(direction: 1 | -1) {
    const editor = view.current?.b;
    if (!editor) return;
    const list = getChunks(editor.state)?.chunks ?? [];
    if (!list.length) return;
    const head = editor.state.selection.main.head;
    const target =
      direction > 0
        ? (list.find((chunk) => chunk.fromB > head) ?? list[0])
        : ([...list].reverse().find((chunk) => chunk.fromB < head) ?? list[list.length - 1]);
    editor.dispatch({
      selection: { anchor: target.fromB },
      effects: EditorView.scrollIntoView(target.fromB, { y: "center" }),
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
          onClick={() => jump(-1)}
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
          onClick={() => jump(1)}
        >
          ›
        </Button>
        <Button size="sm" variant="outline" onClick={() => replaceLocal(localText, true)}>
          整篇回到内容库
        </Button>
        <Button size="sm" variant="outline" onClick={() => replaceLocal(remoteText)}>
          整篇采用远端
        </Button>
        <span className="flex-1" />
        {trailing}
      </div>
      <div
        ref={host}
        data-testid="content-split-merge"
        className="max-h-[32rem] overflow-auto rounded-2xl bg-code-surface text-xs"
      />
    </div>
  );
}
