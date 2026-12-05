# Public Site Self-Hosted Font Payload Implementation

## Current Status

- Implementation: implemented and merged into the public build pipeline; EdgeOne preview and production deployment verification pending
- Lifecycle: active
- Catalog note: Public-only font delivery; no runtime font CDN.

## Implementation Coverage

- `REQ-FONT-001` is implemented by removing the three Google Fonts `<link>` elements from `site/layouts/BaseLayout.astro` and by `verify:public-fonts`, which rejects `fonts.googleapis.com` and `fonts.gstatic.com` in generated CSS and built artifacts.
- `REQ-FONT-002` and `REQ-FONT-003` are implemented by `scripts/build-public-fonts.ts`, which copies all 202 `unicode-range` slices from `@fontsource-variable/noto-sans-sc` and `@fontsource-variable/noto-serif-sc` without content scanning. Static chrome uses LXGW WenKai (body, nav, brand) as a committed 1,005-codepoint subset including printable ASCII, Noto Sans SC (site headings) from the generated payload, and M PLUS 1 Code (code) from the local Fontsource package. Rendered content prose and titles use the browser font stack; content code uses M PLUS 1 Code.
- `REQ-FONT-004` is implemented by generating `src/generated/public-fonts/` from installed npm packages; the directory is ignored by git and rebuilt by `public:fonts`. The LXGW subset is a committed static asset under `src/assets/fonts/lxgw-subset/` with 500/700 WOFF2 files (220/218 KiB); it is regenerated with `pyftsubset` from `@fontsource/lxgw-wenkai` over printable ASCII plus the static-chrome characters collected from the built routes. M PLUS 1 Code comes from `@fontsource-variable/m-plus-1-code`.
- `REQ-FONT-005` is implemented by inserting `public:fonts` into `site:build`, `console:build`, and `scripts/build-web-demo.ts`; `prepare-backend-dist.sh` removes the build-only font directory from the backend artifact. The published license texts are `public/fonts/OFL-1.1.txt`, `public/fonts/LXGW-WenKai-OFL.txt`, and `public/fonts/M-PLUS-1-CODE-OFL.txt`.
- `REQ-FONT-006` is implemented by importing `src/styles/public-fonts.css` in `BaseLayout.astro` and by the Vite `assetsInlineLimit` rule that keeps `.woff2` files external.
- `REQ-FONT-007` and `REQ-FONT-008` are implemented by defining `--font-body` (LXGW WenKai), `--font-display` / `--font-heading` (Noto Sans SC) in `src/styles/public-fonts.css`, and `--font-code` (M PLUS 1 Code), `--font-content`, `--font-content-display` in `src/styles/content-typography.css`, while retaining the system fallback stacks.
- `REQ-FONT-012` is implemented by the `.content-typography` utility and the article, Memo, clipping, comment, search, assistant, and admin-preview surfaces that consume it. Static pages, site chrome, and UI controls keep the static tokens (`--font-body` / `--font-display`).
- `REQ-FONT-013` is implemented by `--font-code` (`M PLUS 1 Code Variable`), which also backs Tailwind's `--font-mono`; the public code blocks, Memo editor, assistant, and admin editor consume it. The Web Demo Inspector uses the system UI/monospace stacks instead. Regenerate the LXGW subset when static copy changes; uncovered characters fall back to Noto.
- `REQ-FONT-009` is accepted operationally: the Noto payload increases `site-dist` by about 10.5 MB and adds 202 files; the LXGW subset adds 约 439 KiB（449 KB）/2 files and M PLUS 1 Code adds 2.43 MB（2,378 KiB）/119 files. EdgeOne Makers receives the complete artifact.
- `REQ-FONT-010` and `REQ-FONT-011` remain release gates and scope boundaries; no implementation change is needed unless preview deployment fails.

## Repeatable Checks

- `bun run public:fonts` regenerates 202 slices and `fonts.css`.
- `bun run verify:public-fonts` compares every generated face with the source `unicode.json` and scans `site-dist` or `console-dist` for forbidden hosts.
- `bun run check` covers Biome plus the admin UI and token boundaries.
- `bun run site:build` covers the public static build and all existing asset verifiers; `bun run web-demo:build` covers the standalone Demo and its font-host gate.
- `bun run console:build` covers the Console server build.
- The LXGW subset is regenerated manually with `pyftsubset` from `@fontsource/lxgw-wenkai`; the character set is printable ASCII plus the static-chrome characters collected from the built routes.
- `tests/e2e/clipping-web-demo.ts` fails the Demo run on any external font host. The live site's zero-request, computed-family, and blocked-`.woff2` first-paint checks are manual browser passes; no automated test exists.

## Measured Facts

- Noto: 202 WOFF2 slices, 10,285 KiB payload; `fonts.css` is 196,229 bytes raw and about 62 KB gzip.
- LXGW WenKai: 2 WOFF2 slices (500/700), 约 439 KiB（449 KB）; the committed subset covers 1,005 codepoints including printable ASCII.
- M PLUS 1 Code: 119 Fontsource slices, 2.43 MB（2,378 KiB） total; the browser fetches only matching slices.
- The `/projects/` page transferred 969 KB of fonts: Noto 486 KB, LXGW 449 KB, M PLUS 1 Code 34 KB.
- The full header fits on one 63px row at viewports 1266–1440 (header surfaces 1218–1280) at the LXGW metrics: brand 172px, navigation 380px, tools 593px with the search form (205px with the search link), and no surface overflow.
- Font generation takes about 0.25 seconds on the current workstation.
- Content prose and titles resolve to the browser content stack; only static chrome and content code request payload slices (Noto / M PLUS 1 Code), so a content page no longer downloads Noto payload slices for its prose.

## Remaining Gaps

- The site-dist/ZIP growth after the M PLUS 1 Code switch is pending a fresh measurement; the per-family payload sizes are recorded above.

- The content/static split is implemented locally; the next production deployment must verify content computed families and that content prose/title characters do not trigger Noto slices; content code may trigger M PLUS 1 Code slices.
- The LXGW subset is a fixed static asset; new static copy outside the 1,005-codepoint set falls back to Noto until the subset is regenerated.
- Web Demo ZIP deploy to the `preview` environment remains a release gate because the combined artifact may exceed the documented 25 MB direct-upload file limit.

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../../adr/0047-self-hosted-public-font-payload.md`
