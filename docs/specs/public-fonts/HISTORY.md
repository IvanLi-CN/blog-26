# Public Site Self-Hosted Font Payload History

## Lifecycle / Compatibility

- The public site no longer depends on a third-party font stylesheet; existing HTML routes, snapshots, caches, and PWA behavior are unchanged.
- The change fixes a latent typography defect: public styles referenced undefined `--font-body`, `--font-display`, and `--font-heading` tokens, so body and most headings previously fell back to system fonts.

## Replacements / Background

- The previous `site/layouts/BaseLayout.astro` head loaded `fonts.googleapis.com` synchronously for every public page. That stylesheet was render-blocking; `display=swap` only governed font-file swapping, not the CSS request.
- The external stylesheet requested only weights 400/500/700 while public CSS uses 450 through 800, so several weights were synthesized.
- `AssistantRouteLayout` imports `BaseLayout`, so `/chat` was also affected even though its own styles contained no additional CDN reference.

## Related Changes

- The accepted approach is build-time self-hosting of the complete upstream Noto unicode-range slices; content is never scanned or subset. The static chrome subset is a fixed asset collected only from static routes, so future content remains covered by the browser stack and static UI copy falls back to Noto until the subset is regenerated.
- Static chrome uses LXGW WenKai (body, nav, brand), Noto Sans SC (headings), and M PLUS 1 Code (code); the LXGW subset is committed with its OFL text, and M PLUS 1 Code is a local Fontsource dependency. Noto Serif SC remains a display fallback.
- Content prose and titles moved to the reader's browser font stack (`--font-content` / `--font-content-display`); the self-hosted payload now serves static chrome and content code (M PLUS 1 Code). Content prose no longer requests Noto payload slices for its own characters; content code requests M PLUS 1 Code slices.
- EdgeOne Makers full-artifact upload is accepted; the platform has no file-level incremental deployment for this upload path.

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
