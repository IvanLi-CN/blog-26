# Internal Tool Layer Implementation

Status: not started. The contract is [SPEC.md](./SPEC.md); this file maps the planned implementation slices and their verification. It does not add requirements.

## Planned slices

| Slice | Scope | Requirements | Verification |
| --- | --- | --- | --- |
| Catalog core | Tool descriptor, zod input schema, result envelope, error codes, surface metadata | `REQ-ITL-001`, `REQ-ITL-002` | `VER-ITL-001` |
| Principals and scopes | Frontend principal resolution, PAT scopes, capability checks, ownership | `REQ-ITL-003` | `VER-ITL-002` |
| Content lifecycle | `archivedAt` migration, publish/unpublish/archive/restore, list/search/RAG filters | `REQ-ITL-004`, `REQ-ITL-005`, `REQ-ITL-006`, `REQ-ITL-008` | `VER-ITL-003` |
| Configuration | Masked reads, write-only secrets, diff previews | `REQ-ITL-007` | `VER-ITL-004` |
| Search and AI tools | `search.query`, `ai.*`, metering attribution and rate limits | `REQ-ITL-009`, `REQ-ITL-010`, `REQ-ITL-020` | `VER-ITL-005` |
| Approval and audit | Challenge storage, one-time execution, idempotency, audit table and pruning | `REQ-ITL-011`, `REQ-ITL-012`, `REQ-ITL-018` | `VER-ITL-006` |
| Command box | Shared client, three entries, natural-language options, `>` commands, `?` handoff | `REQ-ITL-013`, `REQ-ITL-014`, `REQ-ITL-015` | `VER-ITL-007`, `VER-ITL-008` |
| MCP adapter | Tool filtering by scope, Streamable HTTP sessions, structured errors | `REQ-ITL-016` | `VER-ITL-009` |
| Security hardening | Forbidden tools, injection handling, cache and static-artifact checks | `REQ-ITL-019` | `VER-ITL-010` |

## Integration points

- Domain services remain authoritative: `content-search`, `playbook-actions`, `content-authority-writer`, `site-features`, `search-policy`, `tag-groups`, `llm-settings`, `admin-ai-usage`.
- The command execution API is a tRPC `tools` route; AI search reuses the existing search page and SSE; the assistant keeps Pi Harness orchestration.
- MCP remains a transport adapter over the same catalog and does not become an internal bus.
- The static and SSR frontends share one command-box client; writes execute against the runtime with the current frontend session.

## Open work

Implementation, migrations, and verification are not started. No implementation detail in this file overrides [SPEC.md](./SPEC.md).
