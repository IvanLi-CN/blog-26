import { EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/**
 * Read-only editor extensions that keep the editor focusable so undo/redo
 * shortcuts continue to work for conflict decisions and chunk adoptions.
 */
export function readOnlyMergeExtensions() {
  return [
    EditorView.editable.of(false),
    EditorView.contentAttributes.of({ tabindex: "0", "aria-readonly": "true" }),
    EditorState.transactionFilter.of((transaction) => {
      if (!transaction.docChanged) return transaction;
      if (!transaction.annotation(Transaction.userEvent)) return transaction;
      if (transaction.isUserEvent("undo") || transaction.isUserEvent("redo")) return transaction;
      return [];
    }),
  ];
}
