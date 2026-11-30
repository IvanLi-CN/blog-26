# Public Site Self-Hosted Font Payload History

## Lifecycle / Compatibility

- The public site no longer depends on a third-party font stylesheet; existing HTML routes, snapshots, caches, and PWA behavior are unchanged.
- The change fixes a latent typography defect: public styles referenced undefined `--font-body`, `--font-display`, and `--font-heading` tokens, so body and most headings previously fell back to system fonts.

## Replacements / Background

- The previous `site/layouts/BaseLayout.astro` head loaded `fonts.googleapis.com` synchronously for every public page. That stylesheet was render-blocking; `display=swap` only governed font-file swapping, not the CSS request.
- The external stylesheet requested only weights 400/500/700 while public CSS uses 450 through 800, so several weights were synthesized.
- `AssistantRouteLayout` imports `BaseLayout`, so `/chat` was also affected even though its own styles contained no additional CDN reference.

## Related Changes

- The accepted approach is build-time self-hosting of the complete upstream unicode-range slices, not content-scanned subsetting. This keeps future posts, memos, clippings, search excerpts, and UI copy covered without another font build.
- EdgeOne Makers full-artifact upload is accepted; the platform has no file-level incremental deployment for this upload path.

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
