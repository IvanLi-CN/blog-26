"use client";

import { memo, useId, useMemo } from "react";
import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { remarkHeadingAnchors } from "@/lib/markdown-outline";
import { removeInlineTags } from "@/lib/tag-parser";
import { CodeBlock, ImageLightbox } from "./markdown/components";
import { ClientMermaidRenderer } from "./markdown/components/ClientMermaidRenderer";
// 导入自定义插件和组件
import { rehypeImageOptimization, rehypeResponsiveTables } from "./markdown/plugins";
import type { MarkdownRendererProps } from "./markdown/types";
import {
  cleanMarkdownContent,
  defaultUrlTransform,
  extractTextContent,
  getVariantConfig,
  isExternalUrl,
  isSameSiteUrl,
  mergeClassNames,
  publicSiteUrlTransform,
} from "./markdown/utils";
import ResponsiveWatermarkedVideo from "./ResponsiveWatermarkedVideo";

// 基于默认配置扩展允许的 HTML 标签，用于支持受限的原始 HTML 渲染
const markdownSanitizeSchema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    src: [...(defaultSchema.protocols?.src ?? []), "data"],
  },
  tagNames: [
    ...(defaultSchema.tagNames || []),
    // 额外允许的语义标签
    "kbd",
    "sub",
    "sup",
    "mark",
    // 表格相关标签（部分数据表以原始 HTML 形式存储）
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
  ],
  attributes: {
    ...defaultSchema.attributes,
    // 允许基础表格布局属性与样式类名
    a: [...(defaultSchema.attributes?.a || []), "id"],
    li: [...(defaultSchema.attributes?.li || []), "id"],
    details: [...(defaultSchema.attributes?.details || []), "open"],
    mark: [...(defaultSchema.attributes?.mark || []), "className"],
    table: [...(defaultSchema.attributes?.table || []), "className"],
    thead: [...(defaultSchema.attributes?.thead || []), "className"],
    tbody: [...(defaultSchema.attributes?.tbody || []), "className"],
    tfoot: [...(defaultSchema.attributes?.tfoot || []), "className"],
    tr: [...(defaultSchema.attributes?.tr || []), "className"],
    th: [...(defaultSchema.attributes?.th || []), "className", "colspan", "rowspan", "align"],
    td: [...(defaultSchema.attributes?.td || []), "className", "colspan", "rowspan", "align"],
    kbd: [...(defaultSchema.attributes?.kbd || []), "className"],
    sub: [...(defaultSchema.attributes?.sub || []), "className"],
    sup: [...(defaultSchema.attributes?.sup || []), "className"],
  },
};

// 导入必要的样式
import "katex/dist/katex.min.css";
import "@/styles/markdown-code.css";

function getMarkdownLinkBehavior(href: string | undefined, nofollow = false) {
  if (!href) {
    return {};
  }

  if (!isExternalUrl(href) || isSameSiteUrl(href)) {
    return {};
  }

  return {
    target: "_blank",
    rel: nofollow ? "nofollow noopener noreferrer" : "noopener noreferrer",
  };
}

/** remark-gfm already prefixes footnotes with user-content-; sanitize adds a second prefix. */
function normalizeFootnoteAnchorId(id: string | undefined) {
  if (!id) return id;
  return id.startsWith("user-content-user-content-") ? id.slice("user-content-".length) : id;
}

function scopeFootnoteAnchorId(id: string | undefined, prefix: string) {
  const normalized = normalizeFootnoteAnchorId(id);
  return normalized?.startsWith("user-content-") ? `${prefix}${normalized}` : normalized;
}

function scopeFootnoteHref(href: string | undefined, prefix: string) {
  return href?.startsWith("#user-content-") ? `#${prefix}${href.slice(1)}` : href;
}

/**
 * Markdown 渲染器组件
 *
 * 功能特性：
 * - 支持 GitHub Flavored Markdown (GFM)
 * - 数学公式渲染 (KaTeX)
 * - 代码语法高亮
 * - 代码块折叠功能
 * - 图片灯箱效果
 * - Mermaid 图表渲染
 * - 响应式表格
 * - XSS 安全防护
 */
export const MarkdownRenderer = memo<MarkdownRendererProps>(
  ({
    content,
    className,
    variant = "article",
    surface = "public",
    enableMath,
    enableMermaid,
    enableCodeFolding,
    maxCodeLines,
    previewCodeLines,
    enableImageLightbox,
    articlePath,
    contentSource = "local",
    publicMediaContext,
    publicAssetVersion,
    removeTags = false,
    rewritePublicSitePaths = false,
    mapContentUrl,
    headingAnchorPrefix,
    instanceId,
    nofollowExternalLinks = false,
  }) => {
    const reactId = useId();
    const generatedPrefix = useMemo(
      () => `md-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}-`,
      [reactId]
    );
    const footnotePrefix = useMemo(
      () => (instanceId ? `md-${instanceId.replace(/[^a-zA-Z0-9_-]/g, "")}-` : generatedPrefix),
      [instanceId, generatedPrefix]
    );

    // 获取变体配置
    const variantConfig = useMemo(() => getVariantConfig(variant), [variant]);

    // 合并配置选项
    const config = useMemo(
      () => ({
        enableMath: enableMath ?? variantConfig.enableMath,
        enableMermaid: enableMermaid ?? variantConfig.enableMermaid,
        enableCodeFolding: enableCodeFolding ?? variantConfig.enableCodeFolding,
        maxCodeLines: maxCodeLines ?? variantConfig.maxCodeLines,
        previewCodeLines: previewCodeLines ?? variantConfig.previewCodeLines,
        enableImageLightbox: enableImageLightbox ?? variantConfig.enableImageLightbox,
      }),
      [
        enableMath,
        enableMermaid,
        enableCodeFolding,
        maxCodeLines,
        previewCodeLines,
        enableImageLightbox,
        variantConfig,
      ]
    );

    // 处理内容
    const processedContent = useMemo(() => {
      if (!content?.trim()) return "";

      let processed = cleanMarkdownContent(content);
      if (removeTags) {
        processed = removeInlineTags(processed);
      }

      return processed;
    }, [content, removeTags]);

    // 配置 remark 插件
    const remarkPlugins = useMemo(() => {
      const plugins: unknown[] = [];

      // 数学应优先于 GFM，避免下划线、管道等在数学环境中被 GFM 误解析
      if (config.enableMath) {
        plugins.push([remarkMath, { singleDollarTextMath: variant !== "memo" }]);
      }

      plugins.push(remarkGfm);
      if (headingAnchorPrefix)
        plugins.push([remarkHeadingAnchors, { prefix: headingAnchorPrefix }]);

      return plugins;
    }, [config.enableMath, headingAnchorPrefix, variant]);

    // 配置 rehype 插件
    const rehypePlugins = useMemo(() => {
      const plugins: unknown[] = [];

      // 先解析原始 HTML，再进行安全过滤，保证后续插件只在已净化的节点上工作
      plugins.push(rehypeRaw);
      plugins.push([rehypeSanitize, markdownSanitizeSchema]);

      // 响应式表格（需要在其他插件之前）
      plugins.push(rehypeResponsiveTables);

      // 图片优化
      plugins.push([
        rehypeImageOptimization,
        {
          enableLazyLoading: true,
          enableLightbox: config.enableImageLightbox,
          articlePath,
          contentSource,
          publicMediaContext,
          publicAssetVersion,
          mapContentUrl,
        },
      ]);

      // 数学公式支持
      if (config.enableMath) {
        plugins.push([
          rehypeKatex,
          {
            strict: "ignore",
            throwOnError: false,
          },
        ]);
      }

      // 代码高亮
      plugins.push(rehypeHighlight);

      // 代码折叠：改由 React 组件 CodeBlock 负责
      // 如果同时启用 rehype 插件与组件，会出现重复按钮。
      // 因此这里不再注入 rehypeCollapsibleCode。

      return plugins;
    }, [config, articlePath, contentSource, publicMediaContext, publicAssetVersion, mapContentUrl]);

    const urlTransform = useMemo(() => {
      const safeTransform = rewritePublicSitePaths ? publicSiteUrlTransform : defaultUrlTransform;
      return (url: string) => safeTransform(mapContentUrl ? mapContentUrl(url) : url);
    }, [rewritePublicSitePaths, mapContentUrl]);

    // 自定义组件映射
    const components = useMemo<Components>(() => {
      // The Memo variant owns its typography in memo-typography.css so
      // article surfaces keep their established spacing classes unchanged.
      const articleOnly = (className: string) => (variant === "memo" ? undefined : className);

      return {
        // 代码块处理
        code({ children, className, ...props }) {
          const match = /language-(\w+)/.exec(className || "");
          const language = match ? match[1] : undefined;
          const isInline = !match;

          // 内联代码
          if (isInline) {
            return (
              <code className="rounded-md px-1.5 py-0.5 font-mono text-sm" {...props}>
                {children}
              </code>
            );
          }

          // Mermaid 图表
          if (config.enableMermaid && language === "mermaid") {
            return <ClientMermaidRenderer chart={extractTextContent(children)} />;
          }

          // 普通代码块 - 保持原始 children 以保留语法高亮结构
          return (
            <CodeBlock
              language={language}
              enableFolding={config.enableCodeFolding}
              maxLines={config.maxCodeLines}
              previewLines={config.previewCodeLines}
              className={className}
              {...props}
            >
              {children}
            </CodeBlock>
          );
        },

        // 图片处理
        img({ src, alt, ...props }) {
          return (
            <ImageLightbox
              src={String(src || "")}
              alt={alt}
              enableLightbox={config.enableImageLightbox}
              {...props}
            />
          );
        },

        video({ poster, children, ...props }) {
          const rawProps = props as Record<string, unknown>;
          return (
            <ResponsiveWatermarkedVideo
              poster={typeof poster === "string" ? poster : undefined}
              posterA={
                typeof rawProps["data-watermark-poster-a"] === "string"
                  ? rawProps["data-watermark-poster-a"]
                  : undefined
              }
              posterB={
                typeof rawProps["data-watermark-poster-b"] === "string"
                  ? rawProps["data-watermark-poster-b"]
                  : undefined
              }
              {...props}
            >
              {children}
            </ResponsiveWatermarkedVideo>
          );
        },

        // 标题样式
        h1: ({ children, id }) => (
          <h1
            id={headingAnchorPrefix ? id : undefined}
            className={articleOnly(
              "mt-8 mb-6 font-heading text-3xl font-semibold tracking-[-0.04em] text-[color:var(--nature-text)] first:mt-0"
            )}
          >
            {children}
          </h1>
        ),
        h2: ({ children, id }) => (
          <h2
            id={
              id === "user-content-footnote-label"
                ? scopeFootnoteAnchorId(id, footnotePrefix)
                : headingAnchorPrefix
                  ? id
                  : undefined
            }
            className={articleOnly(
              "mt-8 mb-4 font-heading text-2xl font-semibold tracking-[-0.03em] text-[color:var(--nature-text)] first:mt-0"
            )}
          >
            {children}
          </h2>
        ),
        h3: ({ children, id }) => (
          <h3
            id={headingAnchorPrefix ? id : undefined}
            className={articleOnly(
              "mt-6 mb-3 font-heading text-xl font-semibold tracking-[-0.02em] text-[color:var(--nature-text)] first:mt-0"
            )}
          >
            {children}
          </h3>
        ),
        h4: ({ children, id }) => (
          <h4
            id={headingAnchorPrefix ? id : undefined}
            className={articleOnly(
              "mt-6 mb-3 text-lg font-semibold text-[color:var(--nature-text)] first:mt-0"
            )}
          >
            {children}
          </h4>
        ),
        h5: ({ children, id }) => (
          <h5
            id={headingAnchorPrefix ? id : undefined}
            className={articleOnly(
              "mt-4 mb-2 text-base font-semibold text-[color:var(--nature-text)] first:mt-0"
            )}
          >
            {children}
          </h5>
        ),
        h6: ({ children, id }) => (
          <h6
            id={headingAnchorPrefix ? id : undefined}
            className={articleOnly(
              "mt-4 mb-2 text-sm font-semibold text-[color:var(--nature-text-soft)] first:mt-0"
            )}
          >
            {children}
          </h6>
        ),

        // 段落样式
        p: ({ children }) => (
          <p className={articleOnly("mb-4 leading-8 text-[color:var(--nature-text)]")}>
            {children}
          </p>
        ),

        // 列表样式
        ul: ({ children }) => (
          <ul
            className={articleOnly(
              "my-4 list-outside list-disc space-y-1 pl-6 text-[color:var(--nature-text)]"
            )}
          >
            {children}
          </ul>
        ),
        ol: ({ children }) => (
          <ol
            className={articleOnly(
              "my-4 list-outside list-decimal space-y-1 pl-6 text-[color:var(--nature-text)]"
            )}
          >
            {children}
          </ol>
        ),
        li: ({ children, id, className }) => (
          <li
            id={
              normalizeFootnoteAnchorId(id)?.startsWith("user-content-fn-")
                ? scopeFootnoteAnchorId(id, footnotePrefix)
                : normalizeFootnoteAnchorId(id)
            }
            className={className}
          >
            {children}
          </li>
        ),

        // 引用样式
        blockquote: ({ children }) => (
          <blockquote
            className={articleOnly(
              "my-5 rounded-[var(--nature-radius-sm)] border border-[rgba(var(--nature-accent-rgb),0.22)] bg-[rgba(var(--nature-highlight-rgb),0.26)] px-4 py-4 italic text-[color:var(--nature-text-soft)] sm:px-5 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
            )}
          >
            {children}
          </blockquote>
        ),

        // 链接样式
        a: ({ href, children, id, className, ...props }) => {
          const { node: _node, ...anchorProps } = props;
          const isFootnote =
            anchorProps["data-footnote-ref"] !== undefined ||
            anchorProps["data-footnote-backref"] !== undefined;
          const scopedHref = isFootnote ? scopeFootnoteHref(href, footnotePrefix) : href;
          const scopedId = isFootnote
            ? scopeFootnoteAnchorId(id, footnotePrefix)
            : normalizeFootnoteAnchorId(id);
          const describedBy = isFootnote
            ? scopeFootnoteAnchorId(
                typeof anchorProps["aria-describedby"] === "string"
                  ? anchorProps["aria-describedby"]
                  : undefined,
                footnotePrefix
              )
            : anchorProps["aria-describedby"];
          return (
            <a
              {...anchorProps}
              id={scopedId}
              href={scopedHref}
              aria-describedby={describedBy}
              {...getMarkdownLinkBehavior(scopedHref, nofollowExternalLinks)}
              className={mergeClassNames(
                "nature-link-inline break-words underline decoration-[rgba(var(--nature-accent-rgb),0.35)] underline-offset-4",
                className
              )}
            >
              {children}
            </a>
          );
        },

        // 分割线样式
        hr: () => <hr className={articleOnly("my-8 border-none nature-divider")} />,

        // 预格式化文本
        pre: ({ children, className, ...props }) => (
          <pre className={mergeClassNames(articleOnly("my-4"), className)} {...props}>
            {children}
          </pre>
        ),
      };
    }, [config, footnotePrefix, headingAnchorPrefix, nofollowExternalLinks, variant]);

    // 如果没有内容，显示占位符
    if (!processedContent.trim()) {
      return <div className="nature-faint py-8 text-center italic">暂无内容</div>;
    }

    return (
      <div
        className={mergeClassNames(variantConfig.baseClassName, className)}
        data-markdown-surface={surface}
      >
        <ReactMarkdown
          remarkPlugins={remarkPlugins as never[]}
          rehypePlugins={rehypePlugins as never[]}
          components={components}
          urlTransform={urlTransform}
        >
          {processedContent}
        </ReactMarkdown>
      </div>
    );
  }
);

MarkdownRenderer.displayName = "MarkdownRenderer";

export default MarkdownRenderer;
