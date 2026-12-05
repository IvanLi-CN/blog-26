# Memo 排版规范

> This file is the durable topic requirements contract. Current implementation facts belong in `IMPLEMENTATION.md`; lifecycle and change references belong in `HISTORY.md`.

## Context and Scope

- Context: Memo 卡片、Memo 阅读面与 Memo WYSIWYG 编辑面长期使用不同字号尺度，同一个 Markdown 片段在列表、详情和编辑器中的层级与气质不一致。
- In scope: Memo 卡片标题/摘要、受高度约束的卡片 Markdown 预览、Memo 详情与 Console 作者详情、作者态预览的 Memo 正文、剪藏中的 Memo 自身文字、公开 Memo WYSIWYG 编辑入口，以及它们共用的排版 token。
- Out of scope: 文章、Playbook、剪藏原文/译文、管理端文章编辑器、Memo 卡片预览之外的完整正文阅读、阅读宽度与虚拟列表行为。

## Terms and Interfaces

- **Memo 卡片**: 列表或时间线中承载一条 Memo 的标题、摘要或受高度约束的 Markdown 预览、标签与操作入口的条目；预览用于扫读，不承载完整正文阅读。
- **Memo 阅读面**: 承载 Memo 标题与正文的阅读表面，包括 Memo 详情、作者态预览，以及剪藏中的 Memo 自身文字。
- **Memo WYSIWYG**: 公开 Memo 的快速发布、编辑弹窗、双栏预览和系统分享编辑面。
- Interface: `MarkdownRenderer` 的 `variant="memo"`；共享样式入口 `src/styles/memo-typography.css`。

## Requirements

### REQ-MEMO-TYPO-001

- The system MUST derive **Memo 卡片**、**Memo 阅读面** and **Memo WYSIWYG** typography from one shared token and element-rule source.
- Inputs: Memo title, excerpt, and Markdown body.
- Outputs: identical font family, size, weight, line height, and spacing for every shared element; article, Playbook, and clipping source/translation rendering remain on `variant="article"`.

### REQ-MEMO-TYPO-002

- The **Memo 卡片** MUST render its title at 20px/600 and its excerpt or bounded Markdown preview at 16px/400 in the shared mainstream system sans stack (`--font-content`; `--font-content-display` is an alias) with a 28px line height.
- Inputs: an optional title and optional excerpt/content.
- Outputs: a titleless card renders its excerpt flush against the preceding metadata block; a Markdown preview uses the same Memo scale and is constrained by list height/masking rather than a second typographic scale; long titles wrap without clamping.

### REQ-MEMO-TYPO-003

- The **Memo 阅读面** MUST use the card-anchored scale: page title and h1 20px, h2 18px, h3 16px, h4–h6 14px, all 600 in the shared mainstream system sans stack; body 16px in the same stack with a 28px line height.
- Inputs: Memo Markdown containing headings, paragraphs, lists, quotes, code, tables, images, and rules.
- Outputs: heading spacing of 24/8, 20/6, 16/4, and 12/4–8/4; paragraphs 16px bottom spacing; lists 24px indent and 4px item gap; quotes use the rounded Nature panel; code uses the shared code stack (`--font-code`, M PLUS 1 Code with system mono fallback); tables use 1px `--nature-line` cells with 8/12 padding.

### REQ-MEMO-TYPO-004

- **Memo WYSIWYG** MUST match the **Memo 阅读面** for the same Markdown, while preserving editor-only affordances.
- Inputs: Memo Markdown entered or loaded into Milkdown/Crepe.
- Outputs: heading sizes, weights, margins, paragraph spacing, quote panel, list marker rail, code treatment, and table cells match the reading surface; block handle, selection, focus, slash menu, and save behavior remain intact.

### REQ-MEMO-TYPO-005

- **Memo 阅读面** boundaries MUST remain explicit: clipping Memo text uses the Memo scale; clipped source and translation keep the article scale; the author preview body uses the Memo scale while its admin chrome keeps the admin scale; the admin article editor keeps the admin scale.
- Inputs: clipping detail, author preview route, console authoring detail, admin editor.
- Outputs: no article, Playbook, clipping source/translation, or admin article-editor typography changes.

### REQ-MEMO-TYPO-006

- The Memo scale MUST remain constant across supported viewports.
- Inputs: desktop, 393px, and 320px viewports.
- Outputs: the same 16/28 body and 20/600 title; no secondary mobile scale, no line clamping, and no horizontal overflow introduced by the typography rules.

## Verification

### VER-MEMO-TYPO-001

- Method: `bun test src/components/common/MarkdownRenderer.test.tsx` plus source inspection of the variant mapping.
- covers: `REQ-MEMO-TYPO-001`, `REQ-MEMO-TYPO-005`
- Pass condition: `variant="memo"` renders `memo-prose` without article sizing classes; article surfaces still carry their established classes.

### VER-MEMO-TYPO-002

- Method: browser computed-style check on the Memo list, Memo detail, and Memo WYSIWYG surfaces in light and dark themes.
- covers: `REQ-MEMO-TYPO-002`, `REQ-MEMO-TYPO-003`, `REQ-MEMO-TYPO-004`
- Pass condition: card title/excerpt, detail title/body/headings, and editor headings/body return the same size, weight, and line height; editor quote/list/code rules match the reading surface.

### VER-MEMO-TYPO-003

- Method: regression computed-style check on article, Playbook, and clipping source/translation surfaces.
- covers: `REQ-MEMO-TYPO-005`
- Pass condition: their variant and computed typography are unchanged by this topic.

### VER-MEMO-TYPO-004

- Method: browser checks at 1440px, 393px, and 320px for the Memo list, detail, and quick editor.
- covers: `REQ-MEMO-TYPO-006`
- Pass condition: Memo typography stays constant, no horizontal overflow appears, and editor interactions and dialog height remain stable.

## Related ADRs

- [ADR 0054：内容排版使用浏览器字体，自托管字体只服务静态界面](../../adr/0054-content-uses-browser-fonts.md)

## Visual Evidence

- ![Memo 详情桌面](./assets/memo-detail-desktop.png)

## References

- `./IMPLEMENTATION.md`
- `./HISTORY.md`
