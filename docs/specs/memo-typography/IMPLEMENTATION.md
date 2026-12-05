# Memo 排版规范 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: in progress
- Lifecycle: active
- Catalog note: Shared Memo scale is wired; owner visual confirmation remains. There is no dedicated computed-style E2E for this topic in the current tree.

## Implementation Coverage

- Requirement coverage:
  - `REQ-MEMO-TYPO-001` / `REQ-MEMO-TYPO-005`: `src/styles/memo-typography.css`, `MarkdownRenderer` `variant="memo"`, and memo-only variant switches in `site/components/pages/memo.tsx`, `site/components/PublicMemoAuthoring.tsx`, `src/components/memos/ClippingDetail.tsx`, and `apps/admin/src/pages/preview.tsx`.
  - `REQ-MEMO-TYPO-002`: `site/components/MemoCard.tsx`, the Console live card, the home timeline Memo entry, and the tag Memo entry use `.memo-title` / `.memo-excerpt`; both tokens resolve to the shared mainstream system sans stack (`--font-content`) from `src/styles/content-typography.css`, with `--font-content-display` as an alias.
  - `REQ-MEMO-TYPO-003`: `.memo-prose` element rules and the Memo detail page title.
  - `REQ-MEMO-TYPO-004`: Milkdown/Crepe typography overrides are scoped to the public Memo editor surfaces; editor controls and surface geometry remain Crepe's.
  - `REQ-MEMO-TYPO-006`: the scale is viewport-independent; no responsive override is emitted.
- Verification commands: `bun test src/components/common/MarkdownRenderer.test.tsx`; `bun run web-demo:build`; `bun run check`.
- Rollout facts: one shared stylesheet and one variant; article, Playbook, and clipping source/translation remain on `variant="article"`.

## Coverage / rollout summary

- 当前尚未记录额外 rollout 事实。

## Remaining Gaps

- None. Content faces are browser-provided by design, so the admin preview and the public reading surface share the same font stacks without loading the public payload.

## Related Changes

- Visual evidence: owner-confirmed Web Demo captures stored under `./assets/`.

## References

- `./SPEC.md`
- `./HISTORY.md`
