import { describe, expect, test } from "bun:test";
import { toggleComment } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mergeControlAnnotation, readOnlyMergeExtensions } from "./merge-editor-readonly";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

describe("readOnlyMergeExtensions", () => {
  test("rejects direct input and unannotated commands while allowing undo, redo and merge controls", () => {
    const state = EditorState.create({ doc: "abc", extensions: readOnlyMergeExtensions() });
    const input = state.update({
      changes: { from: 0, insert: "x" },
      annotations: Transaction.userEvent.of("input.type"),
    });
    const command = state.update({ changes: { from: 0, insert: "x" } });
    const undo = state.update({
      changes: { from: 0, insert: "x" },
      annotations: Transaction.userEvent.of("undo"),
    });
    const redo = state.update({
      changes: { from: 0, insert: "x" },
      annotations: Transaction.userEvent.of("redo"),
    });
    const mergeControl = state.update({
      changes: { from: 0, insert: "x" },
      annotations: mergeControlAnnotation.of(true),
    });
    expect(input.changes.empty).toBe(true);
    expect(command.changes.empty).toBe(true);
    expect(undo.changes.empty).toBe(false);
    expect(redo.changes.empty).toBe(false);
    expect(mergeControl.changes.empty).toBe(false);
  });

  test("blocks keymap comment commands that omit userEvent", () => {
    const parent = document.createElement("div");
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "hello",
        extensions: [markdown(), ...readOnlyMergeExtensions()],
      }),
    });
    try {
      expect(view.dom.classList.contains("cm-readonly-merge")).toBe(true);
      expect(toggleComment(view)).toBe(true);
      expect(view.state.doc.toString()).toBe("hello");
    } finally {
      view.destroy();
      parent.remove();
    }
  });
});
