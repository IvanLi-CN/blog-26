"use client";

/**
 * Milkdown 编辑器组件
 *
 * 完全按照旧项目的方式实现，使用 @milkdown/crepe
 */

import { editorViewCtx, parserCtx, serializerCtx } from "@milkdown/core";
import { Crepe, CrepeFeature } from "@milkdown/crepe";
import { Slice } from "@milkdown/prose/model";
import { TextSelection } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { EditorChangeMeta } from "@/editor/editor-change";
import { PROGRAMMATIC_EDITOR_CHANGE, USER_EDITOR_CHANGE } from "@/editor/editor-change";
import { processInlineImagesCompat } from "@/lib/image-processing";
import { rewriteApiFilesUrlsToRelative } from "@/lib/persisted-paths";
import { toPublicAssetUrl } from "@/lib/public-runtime-url";
import { isInlineTagName, isPartOfUrlHash } from "@/lib/tag-parser";
import { isExternalUrl, resolveRelativePath } from "../../utils/path-resolver";
import { isTagCompletionBlocked } from "./milkdown-tag-completion";

import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "@/styles/milkdown-nature.css";

// 基于标签页的编辑器实例管理
const editorInstances = new Map<string, Crepe>();
const initializingEditors = new Set<string>();

// 调试开关与轻量日志函数
// removed development-only logging helpers

function labelCrepeInternalFields(root: HTMLElement, editorId: string, ariaLabel?: string) {
  const editor = root.querySelector<HTMLElement>('[contenteditable="true"]');
  if (editor && ariaLabel) editor.setAttribute("aria-label", ariaLabel);
  const linkInput = root.querySelector<HTMLInputElement>(
    'input.input-area[placeholder="Paste link..."]'
  );
  if (!linkInput) return;
  linkInput.setAttribute("aria-label", "链接地址");
  linkInput.setAttribute("name", `${editorId}-link-url`);
}

// 预处理内容，将 frontmatter 转换为 YAML 代码块
function preprocessFrontmatterForEditor(content: string): string {
  // 处理 frontmatter
  const frontmatterRegex = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/;
  const frontmatterMatch = content.match(frontmatterRegex);

  if (frontmatterMatch) {
    const frontmatter = frontmatterMatch[1];
    const bodyContent = frontmatterMatch[2];

    // 将 frontmatter 转换为 YAML 代码块
    const processedContent = `\`\`\`yaml\n${frontmatter}\n\`\`\`\n\n${bodyContent}`;

    // removed verbose log

    return processedContent;
  }

  return content;
}

// 后处理内容，将 YAML 代码块转换回 frontmatter
function postprocessContentFromEditor(content: string): string {
  // 匹配开头的 YAML 代码块
  const yamlCodeBlockRegex = /^```yaml\n([\s\S]*?)\n```\n\n([\s\S]*)$/;
  const yamlMatch = content.match(yamlCodeBlockRegex);

  if (yamlMatch) {
    const yamlContent = yamlMatch[1];
    const bodyContent = yamlMatch[2];

    // 转换回 frontmatter 格式
    const processedContent = `---\n${yamlContent}\n---\n${bodyContent}`;

    // removed verbose log

    return processedContent;
  }

  return content;
}

type FrontmatterHandlingMode = "document" | "body-only";

function normalizeEditorMarkdown(
  markdown: string,
  articlePath: string,
  frontmatterHandling: FrontmatterHandlingMode
) {
  const processedMarkdown =
    frontmatterHandling === "document" ? postprocessContentFromEditor(markdown) : markdown;
  const persistedMarkdownFilePath =
    articlePath.length > 0 ? articlePath.replace(/^\/+/, "") : "__unknown__.md";

  return rewriteApiFilesUrlsToRelative(processedMarkdown, persistedMarkdownFilePath).content;
}

// 编辑器实例接口
export interface MilkdownEditorRef {
  processInlineImages: (content: string) => Promise<string>;
  getMarkdown: () => string;
  setMarkdown: (content: string) => void;
}

interface MilkdownEditorProps {
  content: string;
  onChange: (content: string, meta?: EditorChangeMeta) => void;
  placeholder?: string;
  className?: string;
  "data-testid"?: string;
  // 图片上传处理函数
  onImageUpload?: (file: File) => Promise<string>;
  // 编辑器唯一标识符
  editorId?: string;
  // 文章路径，用于正确解析相对图片路径
  articlePath?: string;
  // 内容源类型，用于正确的图片路径转换
  contentSource?: "local";
  readOnly?: boolean;
  frontmatterHandling?: FrontmatterHandlingMode;
  ariaLabel?: string;
  blockHandleOffset?: number;
  /** Shared tag collection suggestions for inline `#tag` completion. */
  tagSuggestions?: string[];
}

// Mirrors the inline tag grammar in tag-parser.ts so the popup only offers
// tags that can survive a later save as `#tag`.
const TAG_QUERY_BEFORE_CARET =
  /(?:^|[^A-Za-z0-9_\-./+&%#])#((?:[\w\u4e00-\u9fff-]+(?:\/[\w\u4e00-\u9fff-]*)*)?)$/u;

/**
 * Inline `#tag` completion for memo bodies. The popup lives on `document.body`
 * so it escapes editor scrollers and modal overflow; selection is replaced in
 * the ProseMirror document so the saved markdown contains the chosen tag.
 */
function attachTagSuggestionPopup(
  root: HTMLElement,
  getView: () => EditorView | null,
  getSuggestions: () => string[],
  getEnabled: () => boolean
) {
  const popup = document.createElement("div");
  popup.className = "milkdown-tag-suggestions";
  popup.setAttribute("role", "listbox");
  popup.setAttribute("aria-label", "标签建议");
  popup.hidden = true;
  document.body.appendChild(popup);

  let items: string[] = [];
  let activeIndex = 0;
  let replaceRange: { from: number; to: number } | null = null;
  let lastQuery = "";
  let currentQuery = "";
  let dismissedQuery: string | null = null;
  let suppressUntil = 0;

  const hide = () => {
    popup.hidden = true;
    popup.replaceChildren();
    items = [];
    activeIndex = 0;
    replaceRange = null;
    lastQuery = "";
    currentQuery = "";
  };

  const insert = (tag: string) => {
    const view = getView();
    if (!view || view.composing || !getEnabled() || !replaceRange) return;
    const text = `#${tag}`;
    const tr = view.state.tr.insertText(text, replaceRange.from, replaceRange.to);
    tr.setSelection(TextSelection.create(tr.doc, replaceRange.from + text.length));
    view.dispatch(tr.scrollIntoView());
    suppressUntil = Date.now() + 200;
    hide();
    root.querySelector<HTMLElement>(".ProseMirror")?.focus();
  };

  const render = () => {
    popup.replaceChildren();
    for (const [index, tag] of items.entries()) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "milkdown-tag-suggestions-item";
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", index === activeIndex ? "true" : "false");
      option.textContent = tag;
      option.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        insert(tag);
      });
      popup.appendChild(option);
    }
    popup
      .querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  };

  const update = () => {
    if (!getEnabled() || Date.now() < suppressUntil) {
      hide();
      return;
    }
    const view = getView();
    if (view?.composing) {
      hide();
      return;
    }
    const selection = window.getSelection();
    if (
      !view ||
      !selection ||
      selection.rangeCount === 0 ||
      !selection.isCollapsed ||
      !root.contains(document.activeElement)
    ) {
      hide();
      return;
    }
    const { from } = view.state.selection;
    const $from = view.state.doc.resolve(from);
    if (isTagCompletionBlocked($from)) {
      hide();
      return;
    }
    const textBefore = view.state.doc.textBetween($from.start(), from, "\n", "\uFFFC");
    const match = TAG_QUERY_BEFORE_CARET.exec(textBefore);
    if (!match) {
      dismissedQuery = null;
      hide();
      return;
    }
    const matchFrom = from - (match[1]?.length ?? 0) - 1;
    if (isPartOfUrlHash(textBefore, matchFrom - $from.start())) {
      hide();
      return;
    }
    const textAfter = view.state.doc.textBetween(from, $from.end(), "\n", "\uFFFC");
    const trailing = /^[\w\u4e00-\u9fff/-]*/u.exec(textAfter)?.[0] ?? "";
    const replaceTo = from + trailing.length;
    const codeMark = Object.values(view.state.schema.marks).find((mark) => mark.spec.code === true);
    if (codeMark && view.state.doc.rangeHasMark(matchFrom, replaceTo, codeMark)) {
      hide();
      return;
    }
    const query = (match[1] ?? "").toLowerCase();
    if (dismissedQuery !== null && dismissedQuery !== query) dismissedQuery = null;
    if (dismissedQuery === query) {
      hide();
      return;
    }
    currentQuery = query;
    if (query !== lastQuery) {
      lastQuery = query;
      activeIndex = 0;
    }
    const filtered = getSuggestions()
      .filter((tag) => isInlineTagName(tag) && tag.toLowerCase().includes(query))
      .sort((left, right) => {
        const leftStarts = left.toLowerCase().startsWith(query) ? 0 : 1;
        const rightStarts = right.toLowerCase().startsWith(query) ? 0 : 1;
        return leftStarts - rightStarts || left.localeCompare(right, "zh-Hans-CN");
      })
      .slice(0, 8);
    if (filtered.length === 0) {
      hide();
      return;
    }
    items = filtered;
    activeIndex = Math.min(activeIndex, items.length - 1);
    replaceRange = { from: matchFrom, to: replaceTo };
    render();
    const coords = view.coordsAtPos(from);
    popup.hidden = false;
    popup.style.left = `${Math.max(8, Math.min(coords.left, window.innerWidth - 280))}px`;
    popup.style.top = `${Math.min(coords.bottom + 4, window.innerHeight - 260)}px`;
  };

  let updateTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleUpdate = () => {
    clearTimeout(updateTimer);
    updateTimer = setTimeout(update, 0);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (popup.hidden || event.isComposing || event.keyCode === 229 || !getEnabled()) return;
    if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      activeIndex = (activeIndex + 1) % items.length;
      render();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      activeIndex = (activeIndex - 1 + items.length) % items.length;
      render();
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      insert(items[activeIndex] ?? "");
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismissedQuery = currentQuery;
      hide();
    }
  };

  const onSelectionChange = () => {
    if (root.contains(document.activeElement)) scheduleUpdate();
    else hide();
  };

  const onScroll = (event: Event) => {
    const target = event.target;
    if (target instanceof Node && popup.contains(target)) return;
    scheduleUpdate();
  };

  const onCompositionStart = () => hide();
  const onCompositionEnd = () => scheduleUpdate();

  root.addEventListener("input", scheduleUpdate, true);
  root.addEventListener("keyup", scheduleUpdate, true);
  root.addEventListener("keydown", onKeyDown, true);
  root.addEventListener("compositionstart", onCompositionStart, true);
  root.addEventListener("compositionend", onCompositionEnd, true);
  root.addEventListener("focusout", scheduleUpdate, true);
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("resize", scheduleUpdate);
  window.addEventListener("scroll", onScroll, true);

  return {
    hide,
    detach: () => {
      clearTimeout(updateTimer);
      root.removeEventListener("input", scheduleUpdate, true);
      root.removeEventListener("keyup", scheduleUpdate, true);
      root.removeEventListener("keydown", onKeyDown, true);
      root.removeEventListener("compositionstart", onCompositionStart, true);
      root.removeEventListener("compositionend", onCompositionEnd, true);
      root.removeEventListener("focusout", scheduleUpdate, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("scroll", onScroll, true);
      popup.remove();
    },
  };
}

// 转换图片路径用于编辑器显示
function convertImagePathForEditor(
  imagePath: string,
  articlePath: string = "",
  contentSource: "local" = "local"
): string {
  // 从文章路径推断文章目录
  const articleDir = articlePath.startsWith("/")
    ? articlePath.substring(1).split("/").slice(0, -1).join("/") +
      (articlePath.includes("/") ? "/" : "")
    : "";
  // 如果已经是完整的 URL、base64图片或已经是文件代理路径，直接返回
  if (
    imagePath &&
    (isExternalUrl(imagePath) ||
      imagePath.startsWith("data:") ||
      imagePath.startsWith("/api/files/"))
  ) {
    return imagePath;
  }

  // 如果是相对路径，转换为对应内容源的文件代理路径
  if (imagePath) {
    // 使用路径解析逻辑
    const resolvedPath = resolveRelativePath(imagePath, articleDir);

    // 根据内容源使用对应的文件代理路径
    return toPublicAssetUrl(`/api/files/${contentSource}/${resolvedPath}`) ?? imagePath;
  }

  return imagePath;
}

// 预处理内容，转换图片路径
function preprocessContentForEditor(
  content: string,
  articlePath: string = "",
  contentSource: "local" = "local"
): string {
  // 处理图片路径
  const imageRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;

  return content.replace(imageRegex, (_match, alt, src) => {
    // 使用实际的文章路径来确定目录
    const convertedSrc = convertImagePathForEditor(src, articlePath, contentSource);
    // removed verbose log
    return `![${alt}](${convertedSrc})`;
  });
}

export const MilkdownEditor = forwardRef<MilkdownEditorRef, MilkdownEditorProps>(
  (
    {
      content,
      onChange,
      placeholder = "开始写作...",
      className = "",
      "data-testid": dataTestId,
      onImageUpload,
      editorId = "default",
      articlePath = "",
      contentSource = "local",
      readOnly = false,
      frontmatterHandling = "body-only",
      ariaLabel,
      blockHandleOffset,
      tagSuggestions,
    },
    ref
  ) => {
    const editorRef = useRef<HTMLDivElement>(null);
    const crepeRef = useRef<Crepe | null>(null);
    const lastContentRef = useRef<string>(content);
    const initialContentRef = useRef<string>(content);
    const onImageUploadRef = useRef(onImageUpload);
    const onChangeRef = useRef(onChange);
    const readOnlyRef = useRef(readOnly);
    const tagSuggestionsRef = useRef(tagSuggestions ?? []);
    const tagSuggestionHideRef = useRef<(() => void) | null>(null);
    const accessibilityObserverRef = useRef<MutationObserver | null>(null);
    const isUpdatingRef = useRef<boolean>(false); // 防止循环更新的标志
    const markdownUpdateVersionRef = useRef(0);
    const isEditorReadyRef = useRef(false);

    // 处理内联图片上传 - 与 UniversalEditor 相同的逻辑
    const processInlineImages = async (content: string): Promise<string> => {
      return processInlineImagesCompat(
        content,
        contentSource,
        articlePath || "__unknown__.md",
        "relative"
      );
    };

    const getMarkdown = () => {
      const crepe = crepeRef.current;
      if (!crepe) return lastContentRef.current;

      let markdown = lastContentRef.current;
      try {
        crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          const serialize = ctx.get(serializerCtx);
          markdown = normalizeEditorMarkdown(
            serialize(view.state.doc),
            articlePath,
            frontmatterHandling
          );
        });
      } catch {
        return lastContentRef.current;
      }

      return markdown;
    };

    const setMarkdown = (nextContent: string) => {
      const updateVersion = ++markdownUpdateVersionRef.current;
      const crepe = crepeRef.current;
      if (!crepe) {
        lastContentRef.current = nextContent;
        return;
      }

      const frontmatterProcessed =
        frontmatterHandling === "document"
          ? preprocessFrontmatterForEditor(nextContent)
          : nextContent;
      const processedContent = preprocessContentForEditor(
        frontmatterProcessed,
        articlePath,
        contentSource
      );

      isUpdatingRef.current = true;
      let didUpdateContent = false;
      try {
        crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          const parser = ctx.get(parserCtx);
          const doc = parser(processedContent);
          if (!doc) return;

          const { state } = view;
          const tr = state.tr.replace(0, state.doc.content.size, new Slice(doc.content, 0, 0));
          const docSize = tr.doc.content.size;
          const clampPosition = (position: number) => Math.max(0, Math.min(position, docSize));
          tr.setSelection(
            TextSelection.create(
              tr.doc,
              clampPosition(state.selection.from),
              clampPosition(state.selection.to)
            )
          );
          view.dispatch(tr);
          didUpdateContent = true;
        });
      } catch (error) {
        console.error("❌ [MilkdownEditor] 内容更新失败:", error);
      }

      if (didUpdateContent) {
        lastContentRef.current = nextContent;
      }
      setTimeout(() => {
        if (markdownUpdateVersionRef.current === updateVersion) {
          isUpdatingRef.current = false;
        }
      }, 100);
    };

    // 暴露给外部的方法
    useImperativeHandle(ref, () => ({
      processInlineImages,
      getMarkdown,
      setMarkdown,
    }));

    // 更新 onImageUpload 引用
    useEffect(() => {
      onImageUploadRef.current = onImageUpload;
    }, [onImageUpload]);

    useEffect(() => {
      readOnlyRef.current = readOnly;
    }, [readOnly]);

    // 同步最新的 onChange 到 ref（避免把 onChange 放入初始化副作用依赖）
    useEffect(() => {
      onChangeRef.current = onChange;
    }, [onChange]);

    // 初始化编辑器
    useEffect(() => {
      if (!editorRef.current) return;
      if (crepeRef.current) return; // 如果已经有编辑器实例，直接返回

      let cancelled = false;
      let slashMenuPortal: HTMLDivElement | null = null;
      let tagSuggestionHandle: ReturnType<typeof attachTagSuggestionPopup> | null = null;

      // 检查是否已经有这个 editorId 的实例
      if (editorInstances.has(editorId)) {
        // removed warn
        // 移除旧实例，重新创建以确保正确挂载
        const oldInstance = editorInstances.get(editorId);
        if (oldInstance) {
          try {
            oldInstance.destroy();
          } catch (_error) {
            // removed warn
          }
        }
        editorInstances.delete(editorId);
      }

      // Crepe mounts its block-edit slash menu inside the editor DOM, where
      // any overflow-hidden ancestor (editor scrollers, modal panels) clips
      // it. Host it in a body-level portal instead so the menu can escape
      // those containers.
      if (!readOnlyRef.current) {
        slashMenuPortal = document.createElement("div");
        slashMenuPortal.className = "milkdown milkdown-slash-portal";
        document.body.appendChild(slashMenuPortal);
      }
      const menuPortal = slashMenuPortal;

      const initEditor = async () => {
        try {
          initializingEditors.add(editorId);
          // removed log

          // 预处理内容，转换 frontmatter 和图片路径
          const frontmatterProcessed =
            frontmatterHandling === "document"
              ? preprocessFrontmatterForEditor(initialContentRef.current)
              : initialContentRef.current;
          const processedContent = preprocessContentForEditor(
            frontmatterProcessed,
            articlePath,
            contentSource
          );

          // 创建 Crepe 编辑器实例
          if (!editorRef.current) return;
          const crepe = new Crepe({
            root: editorRef.current,
            defaultValue: processedContent,
            features: {
              // 启用所有主要功能以获得完整的 WYSIWYG 体验
              [CrepeFeature.Cursor]: true,
              [CrepeFeature.ListItem]: true,
              [CrepeFeature.LinkTooltip]: true,
              [CrepeFeature.ImageBlock]: true,
              [CrepeFeature.BlockEdit]: !readOnlyRef.current,
              [CrepeFeature.Placeholder]: true,
              [CrepeFeature.Toolbar]: !readOnlyRef.current,
              [CrepeFeature.CodeMirror]: true,
              [CrepeFeature.Table]: true,
              [CrepeFeature.Latex]: false, // 暂时禁用 LaTeX 以简化
            },
            featureConfigs: {
              [CrepeFeature.Placeholder]: {
                text: placeholder,
              },
              ...(menuPortal || blockHandleOffset !== undefined
                ? {
                    [CrepeFeature.BlockEdit]: {
                      ...(menuPortal
                        ? {
                            slashMenu: {
                              root: menuPortal,
                              floatingUIOptions: { strategy: "fixed" as const },
                            },
                          }
                        : {}),
                      ...(blockHandleOffset !== undefined
                        ? { blockHandle: { getOffset: () => blockHandleOffset } }
                        : {}),
                    },
                  }
                : {}),
              [CrepeFeature.ImageBlock]: {
                onUpload: async (file: File) => {
                  // removed log

                  if (onImageUploadRef.current) {
                    try {
                      const result = await onImageUploadRef.current(file);
                      // removed log
                      return result;
                    } catch (error) {
                      console.error("❌ [MilkdownEditor] 图片上传失败:", error);
                      // 返回 data URL 作为备选
                      return URL.createObjectURL(file);
                    }
                  } else {
                    // 如果没有上传函数，返回 data URL
                    return URL.createObjectURL(file);
                  }
                },
              },
            },
          });

          if (cancelled) {
            try {
              crepe.destroy();
            } catch {
              // ignore
            }
            return;
          }

          // 监听内容变化
          crepe.on((listener) => {
            listener.markdownUpdated((_, markdown) => {
              // 防止循环更新：如果正在更新中，跳过
              if (isUpdatingRef.current) {
                // removed log
                return;
              }

              // 后处理内容，将 YAML 代码块转换回 frontmatter
              const processedMarkdown =
                frontmatterHandling === "document"
                  ? postprocessContentFromEditor(markdown)
                  : markdown;
              const persistedMarkdownFilePath =
                typeof articlePath === "string" && articlePath.length > 0
                  ? articlePath.replace(/^\/+/, "")
                  : "__unknown__.md";
              const persistedMarkdown = rewriteApiFilesUrlsToRelative(
                processedMarkdown,
                persistedMarkdownFilePath
              ).content;

              // 超强防护机制：多重检查避免无限循环
              const currentContent = lastContentRef.current;
              const isSameContent = currentContent === persistedMarkdown;

              // 检查内容是否完全相同
              if (isSameContent) {
                // removed log
                return;
              }

              // 检查去除空白字符后是否相同
              const currentTrimmed = currentContent.trim();
              const processedTrimmed = processedMarkdown.trim();
              if (currentTrimmed === processedTrimmed) {
                // removed log
                return;
              }

              // 检查长度差异是否过小（可能是格式化差异）
              const lengthDiff = Math.abs(currentContent.length - processedMarkdown.length);
              if (lengthDiff <= 3 && currentTrimmed === processedTrimmed) {
                // removed log
                return;
              }

              // 设置更新标志，防止循环
              isUpdatingRef.current = true;

              // 更新最后内容引用，防止后续循环
              lastContentRef.current = persistedMarkdown;
              const updateVersion = ++markdownUpdateVersionRef.current;
              const changeMeta =
                isEditorReadyRef.current && !readOnlyRef.current
                  ? USER_EDITOR_CHANGE
                  : PROGRAMMATIC_EDITOR_CHANGE;

              // removed log

              // 异步调用 onChange，然后重置标志
              setTimeout(() => {
                if (markdownUpdateVersionRef.current !== updateVersion) return;
                onChangeRef.current(persistedMarkdown, changeMeta);
                isUpdatingRef.current = false;
              }, 0);
            });
          });

          // 创建编辑器
          await crepe.create();
          crepe.setReadonly(readOnlyRef.current);

          if (cancelled) {
            try {
              crepe.destroy();
            } catch {
              // ignore
            }
            return;
          }

          crepeRef.current = crepe;
          lastContentRef.current = initialContentRef.current;
          isEditorReadyRef.current = true;
          labelCrepeInternalFields(editorRef.current, editorId, ariaLabel);
          if (editorRef.current) {
            tagSuggestionHandle = attachTagSuggestionPopup(
              editorRef.current,
              () => crepeRef.current?.editor.action((ctx) => ctx.get(editorViewCtx)) ?? null,
              () => tagSuggestionsRef.current,
              () => !readOnlyRef.current
            );
            tagSuggestionHideRef.current = tagSuggestionHandle.hide;
          }
          accessibilityObserverRef.current?.disconnect();
          accessibilityObserverRef.current = new MutationObserver(() => {
            if (editorRef.current) {
              labelCrepeInternalFields(editorRef.current, editorId, ariaLabel);
            }
          });
          accessibilityObserverRef.current.observe(editorRef.current, {
            childList: true,
            subtree: true,
          });

          // 保存到实例管理器
          editorInstances.set(editorId, crepe);
          // removed log
        } catch (error) {
          console.error(`❌ [MilkdownEditor] 编辑器 ${editorId} 初始化失败:`, error);
        } finally {
          initializingEditors.delete(editorId);
        }
      };

      initEditor();

      return () => {
        cancelled = true;
        markdownUpdateVersionRef.current += 1;
        // A new effect instance must not inherit a gate from an invalidated callback.
        isUpdatingRef.current = false;
        initializingEditors.delete(editorId);
        accessibilityObserverRef.current?.disconnect();
        accessibilityObserverRef.current = null;

        const instance = crepeRef.current ?? editorInstances.get(editorId) ?? null;
        if (instance) {
          // removed log
          try {
            instance.destroy();
          } catch {
            // ignore
          }
        }

        crepeRef.current = null;
        isEditorReadyRef.current = false;
        tagSuggestionHandle?.detach();
        tagSuggestionHideRef.current = null;
        slashMenuPortal?.remove();
        // 从实例管理器中移除
        editorInstances.delete(editorId);
      };
    }, [
      articlePath,
      editorId,
      contentSource,
      placeholder,
      frontmatterHandling,
      ariaLabel,
      blockHandleOffset,
    ]);

    useEffect(() => {
      tagSuggestionsRef.current = tagSuggestions ?? [];
    }, [tagSuggestions]);

    useEffect(() => {
      crepeRef.current?.setReadonly(readOnly);
      if (readOnly) tagSuggestionHideRef.current?.();
    }, [readOnly]);

    // 处理外部内容变化 - 修复无限循环
    useEffect(() => {
      if (crepeRef.current && lastContentRef.current !== content && !isUpdatingRef.current) {
        try {
          // removed log

          // 超强防护：检查内容是否真的不同
          const currentContent = lastContentRef.current;
          const isSameContent = currentContent === content;
          const isSameTrimmed = currentContent.trim() === content.trim();

          if (isSameContent || isSameTrimmed) {
            // removed log
            return;
          }

          // 设置更新标志
          isUpdatingRef.current = true;

          // 预处理内容，转换 frontmatter 和图片路径
          const frontmatterProcessed =
            frontmatterHandling === "document" ? preprocessFrontmatterForEditor(content) : content;
          const processedContent = preprocessContentForEditor(
            frontmatterProcessed,
            articlePath,
            contentSource
          );

          // 使用 Milkdown 的 action API 来设置内容，并保持光标位置
          let didUpdateContent = false;
          crepeRef.current.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            const parser = ctx.get(parserCtx);
            const doc = parser(processedContent);

            if (!doc) {
              return;
            }

            const { state } = view;
            const { from, to } = state.selection;
            const slice = new Slice(doc.content, 0, 0);
            const tr = state.tr.replace(0, state.doc.content.size, slice);
            const docSize = tr.doc.content.size;
            const clampPosition = (position: number) => Math.max(0, Math.min(position, docSize));

            const nextSelection = TextSelection.create(
              tr.doc,
              clampPosition(from),
              clampPosition(to)
            );

            view.dispatch(tr.setSelection(nextSelection));
            didUpdateContent = true;
          });

          if (didUpdateContent) {
            lastContentRef.current = content;
          }

          // removed log

          // 延迟重置标志
          setTimeout(() => {
            isUpdatingRef.current = false;
          }, 100);
        } catch (error) {
          console.error("❌ [MilkdownEditor] 内容更新失败:", error);
          isUpdatingRef.current = false;
        }
      }
    }, [content, articlePath, contentSource, frontmatterHandling]);

    return (
      <div ref={editorRef} className={`milkdown-editor ${className}`} data-testid={dataTestId} />
    );
  }
);

MilkdownEditor.displayName = "MilkdownEditor";
