import { describe, expect, test } from "bun:test";
import { EditorState, Transaction } from "@codemirror/state";
import { readOnlyMergeExtensions } from "./merge-editor-readonly";

describe("readOnlyMergeExtensions", () => {
  test("rejects direct input while allowing undo, redo and programmatic changes", () => {
    const state = EditorState.create({ doc: "abc", extensions: readOnlyMergeExtensions() });
    const input = state.update({
      changes: { from: 0, insert: "x" },
      annotations: Transaction.userEvent.of("input.type"),
    });
    const undo = state.update({
      changes: { from: 0, insert: "x" },
      annotations: Transaction.userEvent.of("undo"),
    });
    const redo = state.update({
      changes: { from: 0, insert: "x" },
      annotations: Transaction.userEvent.of("redo"),
    });
    const programmatic = state.update({ changes: { from: 0, insert: "x" } });
    expect(input.changes.empty).toBe(true);
    expect(undo.changes.empty).toBe(false);
    expect(redo.changes.empty).toBe(false);
    expect(programmatic.changes.empty).toBe(false);
  });
});
