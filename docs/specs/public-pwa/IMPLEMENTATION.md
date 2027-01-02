# Public Blog Logo Assets and Online-First PWA Implementation

## Current Status

- Implementation: implemented
- Lifecycle: active
- Catalog note: Public-only install metadata and online-first caching.

## Implementation Coverage

- Requirement coverage: `REQ-PWA-001` and `REQ-PWA-002` are implemented by the approved brand masters, deterministic icon generator, and asset verifier. `REQ-PWA-003` and `REQ-PWA-004` are implemented by the public Astro manifest and theme-color synchronization, including system color-scheme changes. `REQ-PWA-005` and `REQ-PWA-006` are implemented by the Bun gateway cache policy and generated EdgeOne route configuration, which rejects unclassified non-error HTML outputs, groups nested tag feed XML under one revalidation rule separate from tag HTML paths, keeps the top-level Memo feed exact so it cannot shadow Memo HTML routes, groups selected root-level static filenames by prefix and keeps the remaining root files exact, excludes dynamic `/api`, `/admin`, and `/mcp` paths, groups static `_content/routes/*` JSON under the shared `/_content/*` revalidation rule while the fallback function sets its own `no-store` response, keeps Post, Memo, and project HTML rules ahead of overlapping asset rules, stays within the 30-rule platform limit, and applies immutable caching only to digest-qualified install asset directories. The generator checks representative API, gateway, and admin paths against every generated rule. The release workflow verifies that staged EdgeOne static files match the packaged site output by path and SHA-256, excluding EdgeOne-specific functions/config, and that `edgeone-dist/edgeone.json` matches generated cache rules; it also runs media-manifest/quota checks against the final directory. `REQ-PWA-007` is covered by source, asset, manifest, cache-policy, EdgeOne artifact tests, and the icon preview.
- Repeatable checks: `bun run test:public-pwa`, `bun run verify:public-pwa`, `bun run check`, and `bun run site:build`.
- Base-path build check: run `bun run site:build` with `PUBLIC_SITE_BASE_PATH` set to the deployment prefix, and with the repository's normal `DB_PATH`, `LOCAL_CONTENT_BASE_PATH`, and `CONTENT_SOURCES=local` build environment.
- Browser check: inspect the root and base-path manifests and icon URLs; change the OS color scheme while system theme is selected, toggle light/dark themes, and navigate between Astro pages; verify public HTML, versioned assets, stable assets, and API, `/mcp`, and admin response cache headers.
## Coverage / rollout summary

- Public install metadata and generated icons are available at build time. Browsing and content remain online-first; no Service Worker or offline-reading behavior is included.
- Stable frontend releases publish the verified static artifact to EdgeOne Makers and attach the site archive and checksum to the matching frontend GitHub Release.

## Remaining Gaps

- No in-scope implementation gaps remain.

## Related Changes

- None.

## References

- `./SPEC.md`
- `./HISTORY.md`

Playbook edition-qualified category indexes and detail pages are classified with the same short-lived HTML policy as their current-edition counterparts. The artifact validator inherits the mainline edition namespace classification. Root and base-path regression checks verify that this adds no EdgeOne header rules and preserves the 30-rule limit.
