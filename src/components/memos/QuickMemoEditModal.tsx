"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { processInlineImagesCompat } from "@/lib/image-processing";
import { cn } from "../../lib/utils";
import { MilkdownEditor, type MilkdownEditorRef } from "./MilkdownEditor";

export interface QuickMemoEditValues {
  content: string;
  isPublic: boolean;
}

type QuickMemoEditorMode = "wysiwyg" | "source" | "split";

const QUICK_MEMO_EDITOR_MODES: Array<{ value: QuickMemoEditorMode; label: string }> = [
  { value: "wysiwyg", label: "WYSIWYG" },
  { value: "source", label: "源码" },
  { value: "split", label: "双栏" },
];

const SPLIT_MIN_VIEWPORT_WIDTH = 1400;

function useCanUseSplitEditor() {
  const query = `(min-width: ${SPLIT_MIN_VIEWPORT_WIDTH}px)`;
  const [canUseSplit, setCanUseSplit] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches
  );

  useEffect(() => {
    const media = window.matchMedia(query);
    const handleChange = () => setCanUseSplit(media.matches);
    handleChange();
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, [query]);

  return canUseSplit;
}

export interface QuickMemoEditModalProps {
  open: boolean;
  onClose: () => void;
  onSave?: (values: QuickMemoEditValues) => Promise<void>;
  memoTitle?: string;
  initialContent?: string;
  initialIsPublic?: boolean;
  articlePath?: string;
  contentSource?: "local";
  isLoading?: boolean;
  isSaving?: boolean;
  errorMessage?: string;
  tagSuggestions?: string[];
}

export function QuickMemoEditModal({
  open,
  onClose,
  onSave,
  memoTitle,
  initialContent,
  initialIsPublic = true,
  articlePath,
  contentSource = "local",
  isLoading = false,
  isSaving = false,
  errorMessage,
  tagSuggestions,
}: QuickMemoEditModalProps) {
  const editorRef = useRef<MilkdownEditorRef>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const dialogPanelRef = useRef<HTMLDivElement>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement>(null);
  const sourceLineNumbersRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const returnScrollYRef = useRef<number | null>(null);
  const [content, setContent] = useState(initialContent ?? "");
  const [isPublic, setIsPublic] = useState(initialIsPublic);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [mode, setMode] = useState<QuickMemoEditorMode>("wysiwyg");
  const canUseSplit = useCanUseSplitEditor();

  const sourceLineNumbers = useMemo(
    () =>
      mode === "wysiwyg"
        ? []
        : Array.from({ length: Math.max(content.split("\n").length, 1) }, (_, index) => index + 1),
    [content, mode]
  );

  // 根据平台确定快捷键提示
  const shortcutKey = useMemo(() => {
    if (typeof navigator === "undefined") return "Ctrl";
    return navigator.platform.toUpperCase().includes("MAC") ? "⌘" : "Ctrl";
  }, []);

  // 模态框打开时，同步外部初始值
  useEffect(() => {
    if (!open) return;
    setContent(initialContent ?? "");
    setIsPublic(initialIsPublic);
  }, [open, initialContent, initialIsPublic]);

  // 关闭模态框时重置本地提交状态
  useEffect(() => {
    if (!open) {
      setIsSubmitting(false);
      setMode("wysiwyg");
    }
  }, [open]);

  useEffect(() => {
    if (!canUseSplit && mode === "split") {
      setMode("wysiwyg");
    }
  }, [canUseSplit, mode]);

  const handleClose = useCallback(() => {
    if (isSaving || isSubmitting) return;
    onClose();
  }, [isSaving, isSubmitting, onClose]);

  useEffect(() => {
    if (!open) return;

    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleClose();
      }
    };

    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [open, handleClose]);

  useLayoutEffect(() => {
    if (!open) return;
    returnScrollYRef.current = window.scrollY;
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const returnScrollY = returnScrollYRef.current;
      if (returnScrollY !== null && window.scrollY !== returnScrollY) {
        window.scrollTo(0, returnScrollY);
      }
      returnScrollYRef.current = null;
      returnFocusRef.current?.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (isLoading) {
      dialogPanelRef.current?.focus({ preventScroll: true });
      return;
    }

    let attempts = 0;
    let frame = 0;
    const focusEditor = () => {
      const editor = containerRef.current;
      const focusTarget =
        mode === "wysiwyg"
          ? editor?.querySelector<HTMLElement>(".ProseMirror")
          : sourceTextareaRef.current;
      if (focusTarget) {
        focusTarget.focus({ preventScroll: true });
        return;
      }
      attempts += 1;
      if (attempts < 40) {
        frame = requestAnimationFrame(focusEditor);
      } else {
        dialogPanelRef.current?.focus({ preventScroll: true });
      }
    };
    frame = requestAnimationFrame(focusEditor);
    return () => cancelAnimationFrame(frame);
  }, [open, isLoading, mode]);

  const readLatestMarkdown = useCallback(() => {
    if (mode !== "wysiwyg") return content;
    try {
      return editorRef.current?.getMarkdown() ?? content;
    } catch {
      return content;
    }
  }, [content, mode]);

  const handleModeChange = useCallback(
    (nextMode: QuickMemoEditorMode) => {
      if (nextMode === mode) return;
      setContent(readLatestMarkdown());
      setMode(nextMode);
    },
    [mode, readLatestMarkdown]
  );

  const handleSourceScroll = useCallback(() => {
    if (sourceTextareaRef.current && sourceLineNumbersRef.current) {
      sourceLineNumbersRef.current.scrollTop = sourceTextareaRef.current.scrollTop;
    }
  }, []);

  const handleSubmit = useCallback(
    async (event?: React.FormEvent) => {
      event?.preventDefault();
      if (!onSave || isSaving || isSubmitting) return;

      let latestContent = content;
      if (mode === "wysiwyg") {
        try {
          latestContent = editorRef.current?.getMarkdown() ?? content;
        } catch {
          // The editor ref may not be ready while the loading state is changing.
        }
      }
      if (!latestContent.trim()) return;

      let didSaveSucceed = false;
      setIsSubmitting(true);
      try {
        let processedContent = latestContent.trim();

        if (editorRef.current) {
          processedContent = await editorRef.current.processInlineImages(processedContent);
        }

        processedContent = await processInlineImagesCompat(
          processedContent,
          contentSource,
          articlePath || memoTitle || "__unknown__.md",
          "relative"
        );

        await onSave({
          content: processedContent,
          isPublic,
        });
        didSaveSucceed = true;
      } catch (error) {
        console.error("快速编辑保存失败:", error);
      } finally {
        setIsSubmitting(false);
      }

      if (didSaveSucceed) {
        onClose();
      }
    },
    [
      articlePath,
      content,
      contentSource,
      isPublic,
      isSaving,
      isSubmitting,
      mode,
      memoTitle,
      onClose,
      onSave,
    ]
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        void handleSubmit();
      }
    },
    [handleSubmit]
  );

  const handleDialogKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const panel = dialogPanelRef.current;
    if (!panel) return;
    const focusable = Array.from(
      panel.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])'
      )
    ).filter((element) => element.getClientRects().length > 0);
    if (focusable.length === 0) {
      event.preventDefault();
      panel.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !panel.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }, []);

  const saving = isSaving || isSubmitting;
  const disableActions = saving || isLoading;
  const showSkeleton = isLoading && !content;

  const sourceEditor = (
    <div className="quick-memo-edit-source" data-testid="quick-memo-edit-source-pane">
      <div ref={sourceLineNumbersRef} className="quick-memo-edit-source-lines" aria-hidden="true">
        {sourceLineNumbers.map((lineNumber) => (
          <div key={lineNumber}>{lineNumber}</div>
        ))}
      </div>
      <textarea
        ref={sourceTextareaRef}
        className="quick-memo-edit-source-textarea"
        data-testid="quick-memo-edit-source"
        aria-label="Memo Markdown 源码"
        value={content}
        placeholder="更新这条闪念..."
        spellCheck={false}
        wrap="off"
        onChange={(event) => setContent(event.target.value)}
        onScroll={handleSourceScroll}
      />
    </div>
  );

  if (!open) {
    return null;
  }

  return (
    <div
      className="nature-modal quick-memo-edit-modal z-50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-memo-edit-title"
      aria-describedby="quick-memo-edit-context"
      data-testid="quick-memo-edit-modal"
      onKeyDown={handleDialogKeyDown}
    >
      <button
        type="button"
        className="nature-modal-backdrop"
        aria-label="关闭快速编辑"
        onClick={handleClose}
      />
      <div
        ref={dialogPanelRef}
        className="nature-modal-panel quick-memo-edit-panel"
        data-testid="quick-memo-edit-panel"
        data-editor-mode={mode}
        data-visual-evidence-target
        tabIndex={-1}
      >
        <div className="quick-memo-edit-header" data-testid="quick-memo-edit-header">
          <div className="min-w-0">
            <h3 id="quick-memo-edit-title" className="quick-memo-edit-title">
              编辑 Memo
            </h3>
            <p id="quick-memo-edit-context" className="quick-memo-edit-context">
              {memoTitle ? `正在编辑：${memoTitle}` : "正在编辑当前 Memo"}
            </p>
          </div>
          <div className="quick-memo-edit-header-controls">
            <fieldset className="quick-memo-edit-modes">
              <legend className="quick-memo-edit-visually-hidden">编辑模式</legend>
              {QUICK_MEMO_EDITOR_MODES.map((editorMode) => {
                const splitUnavailable = editorMode.value === "split" && !canUseSplit;
                return (
                  <button
                    key={editorMode.value}
                    type="button"
                    className="quick-memo-edit-mode"
                    aria-pressed={mode === editorMode.value}
                    aria-describedby={splitUnavailable ? "quick-memo-split-width-hint" : undefined}
                    data-testid={`quick-memo-mode-${editorMode.value}`}
                    disabled={disableActions || splitUnavailable}
                    title={
                      splitUnavailable
                        ? `屏幕宽度不足，双栏需要至少 ${SPLIT_MIN_VIEWPORT_WIDTH}px 宽的窗口`
                        : undefined
                    }
                    onClick={() => handleModeChange(editorMode.value)}
                  >
                    {editorMode.label}
                  </button>
                );
              })}
            </fieldset>
            {!canUseSplit ? (
              <span id="quick-memo-split-width-hint" className="quick-memo-edit-visually-hidden">
                双栏需要至少 {SPLIT_MIN_VIEWPORT_WIDTH}px 宽的窗口
              </span>
            ) : null}
            <button
              type="button"
              className="nature-icon-button quick-memo-edit-close"
              aria-label="关闭快速编辑"
              onClick={handleClose}
              disabled={saving}
            >
              <span aria-hidden="true">✕</span>
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} className="quick-memo-edit-form">
          <div
            className="quick-memo-edit-body"
            data-testid="quick-memo-edit-body"
            data-editor-mode={mode}
          >
            <section
              ref={containerRef}
              className={cn("quick-memo-edit-container", showSkeleton && "animate-pulse")}
              data-testid="quick-memo-edit-container"
              data-editor-mode={mode}
            >
              {showSkeleton ? (
                <div className="quick-memo-edit-skeleton" />
              ) : mode === "split" ? (
                <div className="quick-memo-edit-split" data-testid="quick-memo-edit-split">
                  <div className="quick-memo-edit-split-pane">{sourceEditor}</div>
                  <div
                    className="quick-memo-edit-split-pane quick-memo-edit-preview-pane"
                    data-testid="quick-memo-edit-split-preview"
                  >
                    <MilkdownEditor
                      ref={editorRef}
                      content={content}
                      onChange={() => undefined}
                      placeholder="更新这条闪念..."
                      articlePath={articlePath ?? memoTitle ?? ""}
                      contentSource={contentSource}
                      editorId="quick-memo-edit-preview"
                      className="quick-memo-edit-editor quick-memo-edit-preview-editor"
                      data-testid="quick-memo-edit-preview"
                      readOnly
                    />
                  </div>
                </div>
              ) : mode === "source" ? (
                sourceEditor
              ) : (
                <MilkdownEditor
                  ref={editorRef}
                  content={content}
                  onChange={setContent}
                  placeholder="更新这条闪念..."
                  articlePath={articlePath ?? memoTitle ?? ""}
                  contentSource={contentSource}
                  editorId="quick-memo-edit"
                  className="quick-memo-edit-editor"
                  data-testid="quick-memo-edit-editor"
                  tagSuggestions={tagSuggestions}
                />
              )}
            </section>

            {errorMessage && (
              <div className="nature-alert nature-alert-error quick-memo-edit-error" role="alert">
                <span className="text-lg">!</span>
                <span>{errorMessage}</span>
              </div>
            )}
          </div>

          <footer className="quick-memo-edit-footer" data-testid="quick-memo-edit-footer">
            <div className="quick-memo-edit-footer-content">
              <div className="quick-memo-edit-footer-meta">
                <span aria-live="polite">{content.length} 字符</span>
                <span>{shortcutKey}+Enter 保存</span>
              </div>

              <div className="quick-memo-edit-footer-controls">
                <label
                  className={cn(
                    "quick-memo-edit-visibility",
                    disableActions ? "cursor-not-allowed" : "cursor-pointer"
                  )}
                >
                  <span className="quick-memo-edit-visibility-label">
                    {isPublic ? "公开发布" : "私有保存"}
                  </span>
                  <span
                    className="quick-memo-edit-switch-hitbox"
                    data-testid="quick-memo-edit-switch-hitbox"
                  >
                    <input
                      type="checkbox"
                      data-testid="quick-memo-visibility-input"
                      className="nature-switch-input peer quick-memo-edit-switch-input"
                      checked={isPublic}
                      onChange={(event) => setIsPublic(event.target.checked)}
                      disabled={disableActions}
                    />
                    <span
                      data-testid="quick-memo-visibility-switch"
                      className="nature-switch pointer-events-none"
                      data-state={isPublic ? "checked" : "unchecked"}
                      aria-disabled={disableActions ? "true" : "false"}
                    />
                  </span>
                </label>

                <div className="quick-memo-edit-actions">
                  <button
                    type="button"
                    className="nature-button nature-button-ghost quick-memo-edit-action"
                    onClick={handleClose}
                    disabled={saving}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="nature-button nature-button-primary quick-memo-edit-action"
                    disabled={disableActions || !content.trim()}
                  >
                    {saving && <span className="nature-spinner h-4 w-4" />}
                    {saving ? "保存中..." : "保存更改"}
                  </button>
                </div>
              </div>
            </div>
          </footer>
        </form>
      </div>
    </div>
  );
}
