# Remote MCP Reimplementation History

## Initial Contract

The legacy MCP implementation mixed transport concerns with content write logic and did not distinguish MCP-authored content from ordinary local storage rows. The replacement keeps the endpoint stable while aligning with current Streamable HTTP session semantics and adding a separate authoring-origin marker.

## Codex Client Validation

Real Codex CLI validation showed that some Streamable HTTP clients authenticate the initialized MCP session but may omit authorization on later session-bound tool calls. The `/mcp` session store now carries the PAT-derived auth context with the transport so follow-up requests using the same `Mcp-Session-Id` preserve admin write capability.

## Authorization Hardening

Session-cached authorization kept initialize-only clients working, but it made `Mcp-Session-Id` an authentication credential, left revoked PATs usable for the life of a session, and had no Origin or lifetime controls. [ADR 0054](../../adr/0054-mcp-static-bearer-per-request-auth.md) and [SPEC.md](./SPEC.md) define the replacement: every request carries a PAT, sessions are bound to the token that created them, and the session ID is transport-only. OAuth 2.1 discovery and authorization remain out of scope.

## Authorization Hardening Implementation

The transport now validates a PAT on every request, binds each session to the creating token, validates Origin before authentication, enforces absolute/idle TTL and the session cap, and returns 404/204 without leaking session existence. The gateway health probe asserts the 401 challenge, and the MCP protocol version moved to 2025-11-25. Unit tests cover the auth/session matrix; real-client and E2E verification remain open.

## Live Delete Consistency

Live Codex CLI validation showed that MCP delete tools removed Markdown files but left indexed rows visible until a later database cleanup path. Delete now removes the storage file and the matching `posts` row in the same tool call before triggering sync.

## Markdown Write Formatting

MCP-authored content can arrive from clients as raw Markdown without editor-side normalization. MCP post and memo create/update tools now format the Markdown body server-side before storage so files keep stable spacing for headings, paragraphs, lists, tables, code fences, tasks, and math while preserving frontmatter metadata.

## Frontmatter Guidance

MCP updates are intentionally not a strict content-governance layer. Existing files without YAML frontmatter are repaired with minimal update provenance and indexable metadata, while optional quality metadata is surfaced as warnings and list diagnostics so agents can enrich it without blocking writes.
