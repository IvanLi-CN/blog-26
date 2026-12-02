# Public Site Self-Hosted Font Payload Implementation

## Current Status

- Implementation: implemented and merged into the public build pipeline; EdgeOne preview and production deployment verification pending
- Lifecycle: active
- Catalog note: Public-only font delivery; no runtime font CDN.

## Implementation Coverage

- `REQ-FONT-001` is implemented by removing the three Google Fonts `<link>` elements from `site/layouts/BaseLayout.astro` and by `verify:public-fonts`, which rejects `fonts.googleapis.com` and `fonts.gstatic.com` in generated CSS and built artifacts.
- `REQ-FONT-002` and `REQ-FONT-003` are implemented by `scripts/build-public-fonts.ts`, which copies all 202 `unicode-range` slices from `@fontsource-variable/noto-sans-sc` and `@fontsource-variable/noto-serif-sc` without content scanning.
- `REQ-FONT-004` is implemented by generating `src/generated/public-fonts/` from installed npm packages; the directory is ignored by git and rebuilt by `public:fonts`.
- `REQ-FONT-005` is implemented by inserting `public:fonts` into `site:build`, `console:build`, and `scripts/build-web-demo.ts`; `prepare-backend-dist.sh` removes the build-only font directory from the backend artifact.
- `REQ-FONT-006` is implemented by importing `src/styles/public-fonts.css` in `BaseLayout.astro` and by the Vite `assetsInlineLimit` rule that keeps `.woff2` files external.
- `REQ-FONT-007` and `REQ-FONT-008` are implemented by defining `--font-body`, `--font-display`, and `--font-heading` in `src/styles/public-fonts.css` while retaining the existing system fallback stack.
- `REQ-FONT-009` is accepted operationally: the full font payload increases `site-dist` by about 10.5 MB and adds 202 files; EdgeOne Makers receives the complete artifact.
- `REQ-FONT-010` and `REQ-FONT-011` remain release gates and scope boundaries; no implementation change is needed unless preview deployment fails.

## Repeatable Checks

- `bun run public:fonts` regenerates 202 slices and `fonts.css`.
- `bun run verify:public-fonts` compares every generated face with the source `unicode.json` and scans `site-dist` or `console-dist` for forbidden hosts.
- `bun run check` covers Biome plus the admin UI and token boundaries.
- `bun run site:build` covers the public static build and all existing asset verifiers.
- `bun run console:build` covers the Console server build.
- `tests/e2e/clipping-web-demo.ts` fails the Demo run on any external font host. The live site's zero-request, computed-family, and blocked-`.woff2` first-paint checks are manual browser passes; they have no automated test yet.

## Measured Facts

- 202 WOFF2 slices, 10,285 KiB payload; `fonts.css` is 196,229 bytes raw and about 62 KB gzip.
- `site-dist` grows from about 45.5 MB to about 56 MB; the standalone site ZIP grows from about 17 MB to about 28 MB.
- Homepage transfers 19 slices, about 59 KiB; the sampled article page transfers 20 slices, about 218 KiB.
- The full header consumes 1211px of content on macOS and 1213px on linux/amd64 at the Noto metrics, so the compact header engages at a 1266px container; the previous 1253px threshold assumed the system fallback's narrower text.
- Font generation takes about 0.25 seconds on the current workstation.

## Remaining Gaps

- Production EdgeOne deployment of the same frozen static artifact has not been exercised in this session.
- Web Demo ZIP deploy to the `preview` environment remains a release gate because the combined artifact may exceed the documented 25 MB direct-upload file limit.

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../../adr/0047-self-hosted-public-font-payload.md`
