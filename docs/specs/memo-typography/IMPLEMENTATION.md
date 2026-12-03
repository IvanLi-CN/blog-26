# Memo 排版规范 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: implemented
- Lifecycle: active
- Catalog note: Shared Memo scale is wired; computed-style E2E covers desktop, 393px, 320px, and the article regression; owner visual confirmation remains.

## Implementation Coverage

- Requirement coverage:
  - `REQ-MEMO-TYPO-001` / `REQ-MEMO-TYPO-005`: `src/styles/memo-typography.css`, `MarkdownRenderer` `variant="memo"`, and memo-only variant switches in `site/components/pages/memo.tsx`, `site/components/PublicMemoAuthoring.tsx`, `src/components/memos/ClippingDetail.tsx`, and `apps/admin/src/pages/preview.tsx`.
  - `REQ-MEMO-TYPO-002`: `site/components/MemoCard.tsx`, the Console live card, the home timeline Memo entry, and the tag Memo entry use `.memo-title` / `.memo-excerpt`.
  - `REQ-MEMO-TYPO-003`: `.memo-prose` element rules and the Memo detail page title.
  - `REQ-MEMO-TYPO-004`: Milkdown/Crepe typography overrides are scoped to the public Memo editor surfaces; editor controls and surface geometry remain Crepe's.
  - `REQ-MEMO-TYPO-006`: the scale is viewport-independent; no responsive override is emitted.
- Verification commands: `bun test src/components/common/MarkdownRenderer.test.tsx`; `PLAYWRIGHT_DISABLE_WEBSERVER=1 BASE_URL=http://localhost:25090 bunx playwright test tests/e2e/admin/memos/memo-typography.spec.ts --project=admin`; `bun run web-demo:build`; `bun run check`.
- Rollout facts: one shared stylesheet and one variant; article, Playbook, and clipping source/translation remain on `variant="article"`.

## Coverage / rollout summary

- 当前尚未记录额外 rollout 事实。

## Remaining Gaps

- Author-preview Memo body inherits the Memo scale but its self-hosted public fonts are not loaded by the admin SPA; it falls back to the system serif/sans stack.

## Related Changes

- Visual evidence: owner-confirmed Web Demo captures stored under `./assets/`.

## References

- `./SPEC.md`
- `./HISTORY.md`
