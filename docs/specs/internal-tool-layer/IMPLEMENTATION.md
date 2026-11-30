# Internal Tool Layer Implementation

Status: implemented for the catalog, MCP, command box, content lifecycle, configuration, search, AI, approval, and audit slices. The contract is [SPEC.md](./SPEC.md); this file records what shipped, how it was verified, and the remaining gaps. It does not add or change requirements.

## Implemented slices

| Slice | Scope | Files | Requirements | Verification |
| --- | --- | --- | --- | --- |
| Catalog core | Descriptor, zod input schema, result envelope, error codes, surfaces, registry | `src/server/tools/{types,registry,result,digest,capabilities}.ts` | `REQ-ITL-001`, `REQ-ITL-002` | `src/server/tools/registry.test.ts` |
| Principals and scopes | Frontend principal, PAT scopes, capability checks | `src/server/tools/capabilities.ts`, `src/server/services/personal-access-tokens.ts`, `apps/admin/src/pages/pats.tsx` | `REQ-ITL-003` | `capabilities.test.ts`, `personal-access-tokens.test.ts` |
| Content lifecycle | Archive column, transitions, archived exclusion in lists/search/RAG/tags, drafts remain drafts | `src/server/tools/register/content.ts`, `src/server/services/content-tool-service.ts`, `src/server/services/tag-content.ts`, Drizzle migrations | `REQ-ITL-004`, `REQ-ITL-006`, `REQ-ITL-008` | `register/{content,comment,media}.test.ts`, `services/content-search.test.ts` |
| Playbook | Draft, update, batch publish, withdraw with base-hash conflicts | `src/server/tools/register/playbook.ts` | `REQ-ITL-005` | `register/playbook.test.ts` |
| Tags | `tag.list` visibility aggregation and `tag.set_group` group moves | `src/server/tools/register/tag.ts` | `REQ-ITL-007` | `register/tag.test.ts` |
| Configuration | Masked reads, write-only secrets, diff previews | `src/server/tools/register/config.ts` | `REQ-ITL-007` | `register/config.test.ts` |
| Search and AI | `search.query`, `ai.*`, metering attribution, PAT AI limits | `src/server/tools/register/{search,ai}.ts`, `src/server/services/ai-tool-service.ts` | `REQ-ITL-009`, `REQ-ITL-010`, `REQ-ITL-020` | `register/{search,ai}.test.ts` |
| Assistant tools and approvals | Catalog toolset wired into Pi, principal/surface scoping, persisted challenges, confirm/cancel endpoint, in-conversation approval card | `src/server/tools/adapters/pi.ts`, `src/server/assistant/{pi-answer,approvals,runtime,api,service}.ts`, `src/lib/{assistant-contracts,assistant-storage}.ts`, `site/components/{AssistantApprovalCard,KnowledgeAssistant}.tsx` | `REQ-ITL-010`, `REQ-ITL-011` | `adapters/{adapters,pi}.test.ts`, `assistant/{pi-answer,approvals}.test.ts`, `tests/components/KnowledgeAssistant.test.tsx` |
| Approval and audit | One-time challenges, five-minute TTL, idempotency, audit rows and pruning | `src/server/tools/{approval-store,audit-store,idempotency-store}.ts` | `REQ-ITL-011`, `REQ-ITL-012`, `REQ-ITL-018` | `registry.test.ts` |
| Command box | Shared component for header, mobile entry, and `/search`; options, curated commands, approval preview, assistant handoff | `src/components/search/CommandBox.tsx`, `command-options.ts`, `src/lib/command/*`, `site/layouts/BaseLayout.astro` | `REQ-ITL-013`, `REQ-ITL-014`, `REQ-ITL-015`, `REQ-ITL-017` | `CommandBox.test.tsx`, `tests/e2e/web-demo/command-box.spec.ts` |
| MCP adapter | Catalog-only registration, scope filtering, canonical names, envelope and `isError` | `src/server/tools/adapters/mcp.ts`, `src/server/mcp.ts`, `src/server/mcp-http.ts` | `REQ-ITL-016` | `adapters/mcp.test.ts`, `mcp-http.test.ts` |
| Security hardening | No `ai.web_search`, no hard delete, no secret echo, live/Demo isolation | catalog descriptors, adapters, `src/lib/web-demo-fetch.ts` | `REQ-ITL-019` | `registry.test.ts`, `tests/lib/web-demo-fetch.test.ts` |

## Integration points

- `src/server/tools/register/index.ts` is the single registration point. MCP (`adapters/mcp.ts`), the assistant adapter (`adapters/pi.ts`), and the command route (`routers/tools.ts`) read the same registry.
- `tools.list` returns `{ name, title, description, inputJsonSchema, capabilities, approval, readOnly }` for authorized `command` descriptors. `src/lib/command/contracts.ts` mirrors that payload as `CommandToolDescriptor`; the client no longer filters a non-existent `surfaces` field because the route already filters the surface.
- Public command-box writes go through `webDemoFetch` with `private, no-store` responses. Demo intercepts `tools.list` and `tools.execute` only inside the Demo build; the live artifact keeps the real tRPC route.
- Archived memos are excluded from the tag aggregation alongside posts, so tag counts, tag timelines, and tag-based reading match list/search/RAG visibility.
- The assistant uses the catalog directly: `createPiTools` exposes read/search/AI tools to readers and write/config tools to administrators, `search.query` supplies site evidence with numbered citations, and `web_search` stays an internal Pi step. `ai.web_search` is not in the catalog.

## Verification

Commands run from the repository root:

| Command | Result |
| --- | --- |
| `bun run check` | Pass; Biome reports pre-existing warnings only, Admin UI and semantic-token checks pass |
| `bun test src/server/tools src/server/routers/tools.test.ts src/server/mcp-http.test.ts src/server/services/personal-access-tokens.test.ts src/server/services/content-search.test.ts src/lib/command src/components/search tests/lib/web-demo-fetch.test.ts` | 154 pass, 43 skip, 0 fail |
| `bun test --isolate src/server/tools src/server/routers/tools.test.ts src/server/mcp-http.test.ts src/server/services/personal-access-tokens.test.ts src/server/services/content-search.test.ts src/lib/command src/components/search tests/lib/web-demo-fetch.test.ts tests/components/KnowledgeAssistant.test.tsx` | 209 pass, 43 skip, 0 fail |
| `bun test src/server/assistant` | 27 pass, 0 fail |
| `bun test --isolate src/server/assistant` | 33 pass, 0 fail |
| `bun run web-demo:build` | Success; static and console artifacts built |
| `WEB_DEMO_TEST_URL=http://127.0.0.1:<port> bunx playwright test --config tests/e2e/web-demo/playwright.config.ts command-box.spec.ts` | 4 pass on the 1440×1000 desktop viewport and 4 pass on the 393×852 mobile viewport |

The command-box browser spec covers visitor/reader/admin principals, the three natural-language options, curated `>` commands, the publish approval preview and confirmation, Enter-to-RAG-search, and the `Cmd/Ctrl+K` entry. It writes screenshots per viewport.

## Remaining gaps

- `tag.rename` is not exposed. The site has no domain operation that renames a tag identity across content frontmatter, the code-defined project `techTags`, the `tags` metadata table, and tag groups; doing it in the tool layer would desynchronize references. `tag.list` and `tag.set_group` are implemented and verified. Adding `tag.rename` requires a content-rewrite service outside this integration task.
- The main `bun run test:e2e` suite has no focused command-box project; the browser evidence uses the Web Demo suite instead. Running the full project suite was therefore not the verification path for this feature.
