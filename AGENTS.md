# Repository Guidelines

## Project Structure

Source lives under `src/`, shared UI under `src/components/`, libraries under `src/lib/`, server code under `src/server/`, the public Astro app under `site/`, the admin SPA under `apps/admin/`, scripts under `scripts/`, and E2E tests under `tests/e2e/`.

## Build, Test, and Development

- Install dependencies with `bun install`.
- Start the dev stack with `bun run dev`.
- Build with `bun run build` and serve with `bun run start`.
- Lint and format with `bun run check` / `bun run fix`.
- Use `bun run migrate`, `bun run seed`, `bun run dev-db:reset`, and `bun run test-env:reset` for database workflows.

### Ports and Env

- Default gateway port: `25090`.
- In worktrees, choose a free alternate `PORT` before starting services.
- Export `DB_PATH` and `LOCAL_CONTENT_BASE_PATH` before running sync, dev, or test flows.
- The project now uses only the local filesystem content root; no remote content-source service should be started or documented.

## Testing

- Unit and integration tests: `bun run test`
- E2E tests: `bun run test:e2e`
- Reset test data first with `bun run test-env:reset` when needed.

## Verification

- Set `ADMIN_EMAIL` when a flow requires admin access.
- Prefer the dev login API for manual local verification: `POST /api/dev/login`.
- Avoid introducing proxy-based auth shortcuts that mask authorization regressions.

## Public UI

- Before changing any user-facing surface, including the console, read [UX.md](UX.md) for the global interaction contract (feedback and state, waiting, navigation continuity, input and editing, controls and touch targets, accessibility).
- Before changing public layouts, containers, or controls, also read [DESIGN.md](DESIGN.md) for visual language, the responsive detail in [Nature UI Spec](docs/specs/nature-front-ui/SPEC.md#44-responsive-control-and-code-density), and [ADR 0003](docs/adr/0003-public-mobile-content-stream.md). Feature specs refine these shared contracts; the ownership boundary is defined in UX.md. Validate the changed surface at mobile and desktop sizes.

## Storybook and Web Demo

- Page-level evidence uses the build-time Web Demo artifact and the shipped product routes. Do not add a separate demo route or copy a page into Storybook.
- Live and Web Demo builds are separate artifacts. A query string, `localStorage`, or another browser-side switch must not enable Demo mode in the live artifact.
- Storybook is limited to reusable components, fragments, and focused state/interaction coverage. A new page-level Story is prohibited when the official-route Web Demo can provide the page evidence.
- A complete Web Demo must include the shared Inspector: scene, persona, network, data, simulated actions, shareable state, and recent in-memory mutations. A static route without these controls is incomplete evidence infrastructure.
- Existing page Stories do not establish precedent. Do not recreate the deleted page Stories; update the Web Demo route and its browser evidence instead.
- Any exceptional fallback must be documented in the owning Spec and ADR before code is added, and is only valid when no stable Web Demo source exists.

## Admin UI Library

- All shipped `apps/admin/src` product code must use the local primitives exported by `apps/admin/src/components/ui.tsx` for basic interactions, including buttons, fields, selectors, dialogs, tabs, disclosure, menus, and related controls. Extend the local layer before adding a missing capability.
- Product pages and business components must not declare equivalent native controls, hand-written interaction roles, or direct `@radix-ui/*`/`vaul` imports. Native DOM for these controls belongs in the shared implementation module; third-party editor internals remain the dependency's responsibility.
- `bun run check` runs `scripts/check-admin-ui-controls.ts`; use `bun run test:admin-ui` for the focused boundary regression suite. Do not weaken the scan with broad production-directory exemptions.

## Agent Skills

- Agent-facing skill documents live under `skills/`. `skills/blog-mcp/` explains the remote MCP endpoint for outside agents and does not replace [docs/mcp-http.md](docs/mcp-http.md). It is self-contained: the tool inventory and input schemas come from `tools/list`, and the references add only what those cannot express.

## Commits

- Use Conventional Commits in English.
- Run `bun run check` and relevant tests before asking for review.
