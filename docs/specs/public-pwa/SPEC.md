# Public Blog Logo Assets and Online-First PWA

## Context and Scope

- Context: the public blog has an approved vector brand mark and needs consistent browser and install icons with browser-native installation metadata.
- In scope: the public Astro site, its brand source files, generated icon assets, manifest, theme color, and public static-response caching in the Bun gateway and EdgeOne Makers artifact.
- Out of scope: `/admin/`, Service Workers, offline pages or reading, article pre-caching, push notifications, background sync, and custom install prompts.

## Terms and Interfaces

- `brand master`: the approved `IB-M17-01` reference image and the exact black-on-transparent `ivan-blog-mark.svg` source.
- `versioned asset`: a public asset whose URL contains a digest derived from the brand source and icon-generation contract.
- `online-first`: the site requires a network connection for navigation and content; regular browser caching may improve repeat visits but does not promise offline access.
- Interface: the build-generated `/site.webmanifest`, compatible `/favicon.ico`, theme-aware favicon and brand assets under `/site-assets/`, and digest-qualified files under `/pwa/`.

## Requirements

### REQ-PWA-001

- The system MUST keep the approved brand master in version control and preserve the SVG path data, black foreground, and transparent background byte-for-byte.
- Inputs: the approved `IB-M17-01` source image and final SVG.
- Outputs: source files under `site/assets/brand/source/` and an unchanged public SVG mark.

### REQ-PWA-002

- The system MUST deterministically derive a transparent adaptive SVG favicon and separate transparent light- and dark-theme ICO favicons, transparent `any` PNG icons at 192 and 512 pixels, opaque `maskable` PNG icons at 192 and 512 pixels, and an opaque 180-pixel Apple touch icon.
- `any` icons MUST use the `#24352d` mark on transparency with the mark width at 72% of the canvas. `maskable` and Apple icons MUST use a `#24352d` mark at 60% width on a solid `#edf4ef` background. The generator MUST NOT bake in rounded corners or shadows.
- The SVG favicon MUST adapt its mark color to the browser color scheme. The light-theme ICO MUST use the dark mark, and the dark-theme ICO MUST use the light mark. The document MUST select the ICO fallback by browser color scheme and prefer the SVG favicon where supported.
- Each generated install asset URL MUST include a digest of the SVG source and generation contract so changed artwork or geometry receives a new URL.
- Inputs: the version-controlled SVG source and fixed icon-generation parameters.
- Outputs: reproducible files under `/public/pwa/<digest>/` and stable compatibility favicons.

### REQ-PWA-003

- The public site MUST publish a build-time Web App Manifest with stable `id`, `start_url`, and `scope` set to the public-site root including the configured Astro base path; `name` and `short_name` MUST be `Ivan's Blog`, and `display` MUST be `standalone`.
- The manifest MUST reference the generated `any` and `maskable` icons with correct dimensions and purposes, and use `#edf4ef` for its background and default theme colors.
- Inputs: the current public-site base path and generated icon version.
- Outputs: a valid `/site.webmanifest` within the public base path.

### REQ-PWA-004

- The public document's `theme-color` MUST track the resolved light or dark theme, including operating-system color-scheme changes while system theme is selected, Astro client-side navigation, and explicit theme changes.
- Inputs: the existing `data-ui-theme` theme state and the active `--nature-bg` value.
- Outputs: a matching `<meta name="theme-color">` value.

### REQ-PWA-005

- Public HTML responses MUST use `Cache-Control: public, max-age=60, must-revalidate`.
- Digest-qualified build assets and install assets under `/pwa/<16-hex-digest>/` MUST use `Cache-Control: public, max-age=31536000, immutable`.
- Manifest, stable favicon, and other unversioned public static assets MUST revalidate using ETag and `Cache-Control: public, max-age=0, must-revalidate`.
- Static route JSON under `/_content/routes/*` MUST receive the unversioned static-asset revalidation policy. Missing route JSON is answered by the public route data fallback function, whose response MUST set `Cache-Control: no-store` itself. The generated EdgeOne configuration MUST NOT add a `Cache-Control` header rule matching `/_content/routes/*` that would override the fallback response.
- The Bun gateway and EdgeOne Makers static artifact MUST implement equivalent public cache boundaries.
- The EdgeOne configuration MUST stay within the platform limit of 30 header rules. Asset rules MUST NOT shadow a matching HTML route; colliding assets must retain revalidation through a more specific rule.
- Edition-qualified Playbook topics, projects, and policies indexes and one-slug detail pages MUST use the same HTML cache policy as current-edition routes.
- The EdgeOne configuration generator MUST fail when a non-error public HTML output has no matching HTML cache rule, including flat `.html` files.
- Inputs: the resolved public static-file path and EdgeOne artifact path.
- Outputs: consistent cache directives for public static responses.

### REQ-PWA-006

- The system MUST NOT add cache directives or change online response semantics for `/api` and its descendants, `/mcp` and its descendants, or `/admin` and its descendants as part of public PWA caching, even when generated static output contains a colliding path.
- Inputs: API, gateway, and admin requests.
- Outputs: their existing response/cache behavior.

### REQ-PWA-007

- The system MUST provide repeatable checks for source identity, icon dimensions/transparency/safe area, manifest root and base-path URLs, theme-color updates, and gateway/EdgeOne cache policy.
- Inputs: the brand source, generated output, built site, and cache-policy implementations.
- Outputs: an explicit pass or failure for each verification boundary.

## Verification

### VER-PWA-001

- Method: source and generated-asset verification.
- covers: `REQ-PWA-001`, `REQ-PWA-002`.
- Pass condition: the master hashes remain fixed; SVG source and public mark are byte-identical; PNG dimensions, alpha behavior, color, safe area, transparent ICO entries, and version URLs match the contract.

### VER-PWA-002

- Method: root and non-root Astro builds plus browser manifest inspection.
- covers: `REQ-PWA-003`.
- Pass condition: the manifest is valid, all icon URLs resolve, and `id`, `start_url`, and `scope` use the correct root for both builds.

### VER-PWA-003

- Method: browser theme toggle and Astro client-side navigation check.
- covers: `REQ-PWA-004`.
- Pass condition: the theme-color value follows light and dark `--nature-bg` values after initial load, OS color-scheme changes in system mode, explicit theme changes, and navigation.

### VER-PWA-004

- Method: gateway HTTP checks and EdgeOne artifact route-policy checks.
- covers: `REQ-PWA-005`, `REQ-PWA-006`.
- Pass condition: HTML, versioned assets, and stable assets receive the prescribed headers; the EdgeOne artifact stays within 30 rules; overlapping HTML and asset paths resolve to the right policy; a matching ETag yields 304; unclassified non-error HTML output is rejected; API, `/mcp`, and admin paths receive no new cache policy; static route JSON receives revalidation while fallback responses keep `no-store`.

### VER-PWA-005

- Method: icon preview and browser installation metadata inspection.
- covers: `REQ-PWA-002`, `REQ-PWA-003`, `REQ-PWA-007`.
- Pass condition: 16, 32, and 48 pixel favicon previews remain legible on light and dark surfaces; 180, 192, and 512 pixel previews remain legible; and the 192/512 maskable marks stay inside the platform safe circle with no baked shape or clipping.

## Related ADRs

- [EdgeOne public route data fallback](../../adr/0063-edgeone-public-route-data-fallback.md)

## Visual Evidence

- ![PWA icon size and mask preview](./assets/icon-preview.png)

## References

- `./IMPLEMENTATION.md`
- `./HISTORY.md`
