import { Annotation, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** Marks document changes initiated by merge controls rather than direct typing. */
export const mergeControlAnnotation = Annotation.define<boolean>();

/**
 * Read-only editor extensions that keep the editor focusable so undo/redo
 * shortcuts continue to work for conflict decisions and chunk adoptions.
 */
export function readOnlyMergeExtensions() {
  return [
    EditorView.editable.of(false),
    EditorView.editorAttributes.of({ class: "cm-readonly-merge" }),
    EditorView.contentAttributes.of({ tabindex: "0", "aria-readonly": "true" }),
    EditorView.theme({
      "&.cm-readonly-merge .cm-search input[name=replace], &.cm-readonly-merge .cm-search button[name=replace], &.cm-readonly-merge .cm-search button[name=replaceAll], &.cm-readonly-merge .cm-search br":
        { display: "none" },
    }),
    EditorState.transactionFilter.of((transaction) => {
      if (!transaction.docChanged) return transaction;
      if (transaction.annotation(mergeControlAnnotation)) return transaction;
      if (transaction.isUserEvent("undo") || transaction.isUserEvent("redo")) return transaction;
      return [];
    }),
  ];
}
