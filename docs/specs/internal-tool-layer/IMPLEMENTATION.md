# Internal Tool Layer Implementation

Status: implemented for the catalog, MCP adapter (catalog/scope/envelope + transport auth), command box, content lifecycle, configuration, search, AI, and approval slices; official MCP SDK smoke and the remaining gaps below stay open. The contract is [SPEC.md](./SPEC.md); this file records what shipped, how it was verified, and the remaining gaps. It does not add or change requirements.

## Implemented slices

| Slice | Scope | Files | Requirements | Verification |
| --- | --- | --- | --- | --- |
| Catalog core | Descriptor, zod input schema, result envelope, error codes, surfaces, registry | `src/server/tools/{types,registry,result,digest,capabilities}.ts` | `REQ-ITL-001`, `REQ-ITL-002` | `src/server/tools/registry.test.ts` |
| Principals and scopes | Frontend principal, PAT scopes, capability checks | `src/server/tools/capabilities.ts`, `src/server/services/personal-access-tokens.ts`, `apps/admin/src/pages/pats.tsx` | `REQ-ITL-003` | `capabilities.test.ts`, `personal-access-tokens.test.ts` |
| Content lifecycle | Archive column, transitions, archived exclusion in lists/search/RAG/tags, drafts remain drafts | `src/server/tools/register/content.ts`, `src/server/services/content-tool-service.ts`, `src/server/services/tag-content.ts`, Drizzle migrations | `REQ-ITL-004`, `REQ-ITL-006`, `REQ-ITL-008` | `register/{content,comment,media}.test.ts`, `services/content-search.test.ts` |
| Playbook | Draft, update, batch publish, withdraw with base-hash conflicts | `src/server/tools/register/playbook.ts` | `REQ-ITL-005` | `register/playbook.test.ts` |
| Tags | `tag.list` visibility aggregation, `tag.set_group` group moves, and `tag.rename` identity plus descendant renames across posts, projects, and memos with metadata moved in one transaction | `src/server/tools/register/tag.ts`, `src/server/services/tag-rename-service.ts` | `REQ-ITL-007` | `register/{tag,tag-rename}.test.ts` |
| Configuration | Masked reads, Console-only secrets, secret-free approval previews | `src/server/tools/register/config.ts` | `REQ-ITL-007` | `register/config.test.ts` |
| Search and AI | `search.query`, `ai.*`, metering attribution, PAT AI limits | `src/server/tools/register/{search,ai}.ts`, `src/server/services/ai-tool-service.ts` | `REQ-ITL-009`, `REQ-ITL-010`, `REQ-ITL-020` | `register/{search,ai}.test.ts` |
| Assistant tools and approvals | Catalog toolset wired into Pi, principal/surface scoping, persisted challenges, confirm/cancel endpoint, in-conversation approval card | `src/server/tools/adapters/pi.ts`, `src/server/assistant/{pi-answer,approvals,runtime,api,service}.ts`, `src/lib/{assistant-contracts,assistant-storage}.ts`, `site/components/{AssistantApprovalCard,KnowledgeAssistant}.tsx` | `REQ-ITL-010`, `REQ-ITL-011` | `adapters/{adapters,pi}.test.ts`, `assistant/{pi-answer,approvals}.test.ts`, `tests/components/KnowledgeAssistant.test.tsx` |
| Approval and audit | One-time challenges, five-minute TTL, idempotency, lazy 90-day audit retention, expired-approval cleanup, and a replay window for consumed approvals | `src/server/tools/{approval-store,audit-store,idempotency-store}.ts` | `REQ-ITL-011`, `REQ-ITL-012`, `REQ-ITL-018` | `registry.test.ts`, `approval-store.test.ts` |
| Command box | Shared component for header, mobile entry, and `/search`; tiered key/Chinese/English matching, curated commands, approval preview, assistant handoff | `src/components/search/CommandBox.tsx`, `command-options.ts`, `src/lib/command/{match,contracts}.ts`, `site/layouts/BaseLayout.astro` | `REQ-ITL-013`, `REQ-ITL-014`, `REQ-ITL-015`, `REQ-ITL-017` | `command-options.test.ts`, `src/lib/command/match.test.ts`, `CommandBox.test.tsx`, `tests/e2e/web-demo/command-box.spec.ts` |
| MCP adapter | Catalog-only registration, scope filtering, canonical names, envelope and `isError`; per-request PAT auth, token-bound sessions, Origin, TTL/cap | `src/server/tools/adapters/mcp.ts`, `src/server/mcp.ts`, `src/server/mcp-http.ts` | `REQ-ITL-016` (transport auth implemented; HTTP E2E passed, SDK smoke pending) | `adapters/mcp.test.ts`, `mcp-http.test.ts` |
| Security hardening | No `ai.web_search`, no hard delete, no secret echo, live/Demo isolation | catalog descriptors, adapters, `src/lib/web-demo-fetch.ts` | `REQ-ITL-019` | `registry.test.ts`, `tests/lib/web-demo-fetch.test.ts` |

## Integration points

- `src/server/tools/register/index.ts` is the single registration point. MCP (`adapters/mcp.ts`), the assistant adapter (`adapters/pi.ts`), and the command route (`routers/tools.ts`) read the same registry.
- `tools.list` returns `{ name, title, description, inputJsonSchema, capabilities, approval, readOnly }` for authorized `command` descriptors. `src/lib/command/contracts.ts` mirrors that payload as `CommandToolDescriptor`; the client no longer filters a non-existent `surfaces` field because the route already filters the surface.
- Public command-box writes go through `webDemoFetch` with `private, no-store` responses. Demo intercepts `tools.list` and `tools.execute` only inside the Demo build; the live artifact keeps the real tRPC route.
- Archived memos are excluded from the tag aggregation alongside posts, so tag counts, tag timelines, and tag-based reading match list/search/RAG visibility.
- The assistant uses the catalog directly: `createPiTools` exposes read/search/AI tools to readers and write/config tools to administrators, `search.query` supplies site evidence with numbered citations, and `web_search` stays an internal Pi step. `ai.web_search` is not in the catalog.

## Visual Evidence

`tests/e2e/web-demo/command-box.spec.ts` builds these states against the official Web Demo artifact through the product routes, then screenshots them at 1440×1000 and 393×852. The committed copies live in [assets](./assets/); the spec regenerates them at `/tmp/command-box-evidence/`.

| State | Desktop | Mobile |
| --- | --- | --- |
| Visitor search: only the AI-search option, Enter navigates to `/search?q=…&mode=rag` | [visitor-search-desktop.png](./assets/visitor-search-desktop.png) | [visitor-search-mobile.png](./assets/visitor-search-mobile.png) |
| Reader search: only the AI-search option | [reader-search-desktop.png](./assets/reader-search-desktop.png) | [reader-search-mobile.png](./assets/reader-search-mobile.png) |
| Admin natural-language input: AI search, create memo, create post | [admin-three-options-desktop.png](./assets/admin-three-options-desktop.png) | [admin-three-options-mobile.png](./assets/admin-three-options-mobile.png) |
| Admin curated `>` commands: publish, archive, site features | [admin-curated-commands-desktop.png](./assets/admin-curated-commands-desktop.png) | [admin-curated-commands-mobile.png](./assets/admin-curated-commands-mobile.png) |
| Admin plain input `后台`: the dashboard command ranks first | [admin-matched-commands-desktop.png](./assets/admin-matched-commands-desktop.png) | [admin-matched-commands-mobile.png](./assets/admin-matched-commands-mobile.png) |
| Admin approval preview for `post.publish`, with confirm and cancel | [admin-approval-preview-desktop.png](./assets/admin-approval-preview-desktop.png) | [admin-approval-preview-mobile.png](./assets/admin-approval-preview-mobile.png) |

The same spec also asserts the `Cmd/Ctrl+K` entry, option counts per principal, plain-input command ranking, and that confirming the preview closes the dialog. Escape returning focus to the trigger is covered by `src/components/search/CommandBox.test.tsx` rather than a capture. The screenshots come from the static Web Demo build only; no SSR or live comparison captures exist, and the live artifact keeps the real tRPC route.

## Verification

Commands run from the repository root:

| Command | Result |
| --- | --- |
| `bun run check` | Pass; Biome reports only pre-existing warnings, Admin UI boundary and semantic-token checks pass |
| `bun test --isolate src/server/tools src/server/routers/tools.test.ts src/server/mcp-http.test.ts src/server/services/personal-access-tokens.test.ts src/server/services/content-search.test.ts src/lib/command src/components/search tests/lib/web-demo-fetch.test.ts tests/components/KnowledgeAssistant.test.tsx` | 182 pass, 43 skip, 0 fail |
| `bun test --isolate src/server/tools/register/tag-rename.test.ts src/server/tools/register/tag.test.ts` | 9 pass, 0 fail |
| `bun test --isolate src/server/assistant` | 33 pass, 0 fail |
| `bun test --isolate src/server/tools/adapters src/server/mcp-http.test.ts src/server/mcp.test.ts` | 19 pass, 0 fail |
| `bun run web-demo:build` | Success; `web-demo-site-dist`, `web-demo-console-site-dist`, and `web-demo-admin-dist` built |
| `WEB_DEMO_TEST_URL=http://127.0.0.1:<port> bunx playwright test --config tests/e2e/web-demo/playwright.config.ts command-box.spec.ts` | 5 pass at 1440×1000 |
| `WEB_DEMO_VIEWPORT=mobile WEB_DEMO_TEST_URL=http://127.0.0.1:<port> bunx playwright test --config tests/e2e/web-demo/playwright.config.ts command-box.spec.ts` | 5 pass at 393×852 |
| `RUN_MCP_TESTS=1 MCP_PORT=<port> bun test tests/mcp/sdk-smoke.test.ts` | 7 pass, 0 fail on linux/amd64 (pre-change; not re-run) |
| `PLAYWRIGHT_TEST_PROJECT=mcp bun run test:e2e:playwright tests/e2e/mcp/memo-create.spec.ts --project=mcp` | 1 pass (current; local macOS gateway) |

> MCP-related rows above are pre-change baselines except the current E2E run. After the per-request PAT auth change, the current targeted result is `bun test src/server/mcp-http.test.ts src/server/services/content-search.test.ts src/server/tools/adapters/mcp.test.ts src/server/services/personal-access-tokens.test.ts` → 33 pass, 43 skip, 0 fail; the MCP HTTP E2E is 1 pass. The official SDK smoke has not been re-run.

## Remaining gaps

- MCP 的逐请求 PAT 认证、会话绑定、Origin 校验、会话 TTL/上限与 404/204 语义已在传输层实现；HTTP E2E 已通过，官方 SDK smoke 尚未执行。合同见 [Remote MCP Spec](../remote-mcp/SPEC.md)，实现状态见 [Remote MCP Implementation](../remote-mcp/IMPLEMENTATION.md)。
- Approval previews carry the tool title and summary plus the validated input, with `config.llm.update` applying a secret-redacting projection. Structured before/after diffs and an explicit impact scope are not implemented; `SPEC.md` records the narrowed preview contract and this gap.
- `tool_audit` and expired `tool_approvals` rows are pruned lazily from the next write path with hourly throttling. Consumed approvals keep their recorded result for a 24-hour replay window; their raw `input` is cleared and `preview` is nulled after execution. The ninety-day audit minimum remains a lower bound, and the AI-usage ninety-day figure remains a read-time detail cutoff.
- Command-box visual evidence covers the static Web Demo at 1440×1000 and 393×852 only. SSR frontend/live parity, the empty state, and keyboard-focus screenshots are not captured, and no automated check asserts absence of horizontal overflow or layout shift; those evidence gaps remain open.
- The enabled MCP SDK smoke (`RUN_MCP_TESTS=1`) needs a linux/amd64 host because its `beforeAll` runs `bun run build`: `scripts/prepare-backend-dist.sh` requires `native/search/search.linux-x64.node`, and `scripts/build-native-search.sh` only builds that N-API module on Linux/x86_64. The last recorded run passed there (7 tests) before the per-request PAT auth change; it has not been re-run. The MCP e2e does not build and previously passed on the Linux VM through the standard Playwright gateway webServer; the current run passed on the local macOS gateway (1 test); its raw helper authenticates `initialize` and sends `notifications/initialized` before tool calls. The macOS host still cannot produce the native search module, so the enabled smoke remains Linux-only. The adapter and `/mcp` HTTP suites cover catalog-only registration, scope filtering, envelopes, `isError`, and structured errors.
- The main `bun run test:e2e` suite has no focused command-box project; the browser evidence uses the Web Demo suite instead. Running the full project suite was therefore not the verification path for this feature.
