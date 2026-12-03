# Memo 排版规范 主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。单次任务流水账不放这里，规范正文仍以 `./SPEC.md` 为准。

## Lifecycle / Compatibility

- 2026-12-02: Introduced as the contract for the Memo card, reading surface, and WYSIWYG scale. Article, Playbook, clipping source/translation, and admin article-editor typography remain outside the contract.
- 2026-12-02: Implemented the shared scale behind `variant="memo"` and `src/styles/memo-typography.css`; article and clipping source/translation surfaces remain on `variant="article"`.

## Replacements / Background

- The Memo card title/excerpt already carried the intended compact public reading voice; the detail page and Crepe editor had drifted to larger, lighter heading scales. This topic makes the card the anchor and completes the Markdown element set used by the other Memo surfaces.
- This is a reversible CSS-and-variant change, so no ADR was created.

## Related Changes

- None.

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
