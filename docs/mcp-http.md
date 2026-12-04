# MCP HTTP Server (Streamable HTTP)

The authoritative contract is [docs/specs/remote-mcp/SPEC.md](specs/remote-mcp/SPEC.md). Current implementation status is recorded in [docs/specs/remote-mcp/IMPLEMENTATION.md](specs/remote-mcp/IMPLEMENTATION.md).

> Contract status: in progress. Every request carries a PAT; sessions are bound to the creating token and expire; Origin is validated before authentication and session resolution. Official SDK smoke and the real-client check required by REQ-RMCP-011 passed on Linux x86_64; session-observability SHOULD and health-probe scope remain open.

## Run

```bash
DB_PATH=./dev-data/sqlite.db \
LOCAL_CONTENT_BASE_PATH=./dev-data/local \
PORT=25110 \
bun run gateway:dev
```

## Endpoints

- MCP entry: `POST/GET/DELETE http://localhost:${PORT:-25090}/mcp`
- Health check: `GET /api/health`

## Environment

- `PORT`
- `DB_PATH`
- `LOCAL_CONTENT_BASE_PATH`
- `ADMIN_EMAIL` for admin-authenticated write flows
- `MCP_SESSION_MAX_AGE_MS` (default `86400000`)
- `MCP_SESSION_IDLE_TTL_MS` (default `1800000`)
- `MCP_SESSION_MAX_COUNT` (default `1000`)
- `SITE_URL`, `PUBLIC_SITE_URL`, `PUBLIC_CORS_ALLOWED_ORIGINS` for the trusted Origin set

Content writes are owned by the shared tool catalog and the content library; see [Content Writes](#content-writes).

## Authentication

- Every request, including `initialize`, `GET`, and `DELETE`, must send `Authorization: Bearer <PAT>`.
- Missing token returns 401 with `WWW-Authenticate: Bearer realm="mcp"`.
- Invalid or revoked token returns 401 with `WWW-Authenticate: Bearer realm="mcp", error="invalid_token"`.
- Authentication dependency failures return 500; they are not reported as invalid tokens.
- PATs are long-lived and scoped at creation. Revocation takes effect on the next request.
- The session ID is never an authentication credential; there is no initialize-only fallback.
- OAuth discovery and authorization endpoints are intentionally not implemented.

Client configuration for Claude Code / Cursor:

```json
{
  "mcpServers": {
    "blog": {
      "type": "http",
      "url": "https://blog.ivanli.cc/mcp",
      "headers": {
        "Authorization": "Bearer blog-pat-..."
      }
    }
  }
}
```

Codex CLI uses TOML:

```toml
[mcp_servers.blog]
url = "https://blog.ivanli.cc/mcp"
http_headers = { Authorization = "Bearer blog-pat-..." }
```

## Sessions

- The first request must call `initialize` with a valid PAT and without `Mcp-Session-Id`.
- The response returns `Mcp-Session-Id`; later requests send both the session ID and the same PAT.
- A session is bound to the token that created it. A different valid token receives 404 on non-DELETE requests and does not terminate the session.
- Revoking the bound token terminates the session on its next request.
- Sessions expire after 24 hours absolute or 30 minutes idle. Expired sessions return 404. When the 1000-session cap is reached, new sessions receive 503 and existing sessions are kept.
- `DELETE /mcp` closes the caller's session. Repeating DELETE, deleting an unknown session, or deleting a session owned by another token returns 204.
- `initialize` with any `Mcp-Session-Id` returns 404; retry without the header.
- A non-initialize request with a valid token but no session returns 400.

## Origin

- A request without `Origin` is allowed for CLI and server clients.
- An `Origin` outside the trusted set returns 403.
- `Origin` is checked before authentication and session resolution; an untrusted `Origin` returns 403 even when the token or session is also invalid.
- The trusted set is the request origin plus `SITE_URL`, `PUBLIC_SITE_URL`, and `PUBLIC_CORS_ALLOWED_ORIGINS`, compared by normalized origin.
- Browser CORS and preflight are not supported; `OPTIONS /mcp` returns 401 without a PAT and 400 with one, never a CORS preflight response.

## Protocol

- Clients send `MCP-Protocol-Version` after initialization. The SDK negotiates supported versions.
- Missing version is treated as `2025-03-26`; an unsupported value returns 400.
- Tests, health probes, and examples use `2025-11-25`.
- Responses use `application/json` or `text/event-stream` per Streamable HTTP.

## Tools

Tools come from the shared catalog and are filtered by PAT scope.

- Content: `post.*`, `project.*`, `memo.*` with `list`, `get`, `create`, `update`, `publish`, `unpublish`, `archive`, and `restore`.
- Search: `search.query`.
- Tags: `tag.list`, `tag.set_group`, `tag.rename`.
- Configuration: `config.site_features.*`, `config.search.*`, `config.assistant_quota.*`, `config.llm.*`, `config.tag_groups.*`.
- Comments: `comment.list`, `comment.create`, `comment.update`, `comment.moderate`, `comment.archive`.
- Playbook: `playbook.list`, `playbook.get`, `playbook.create_draft`, `playbook.update_draft`, `playbook.publish_batch`, `playbook.withdraw`, `playbook.pull`, `playbook.rollback`.
- Media: `media.upload`, `media.list`.
- AI: `ai.ask`, `ai.summarize`, `ai.translate`, `ai.rewrite`, `ai.tag_suggest`.

Calling a tool outside the token scope is rejected because the tool is not registered: the server returns an HTTP 200 JSON-RPC error (`-32602`, "Tool <name> not found") rather than the shared envelope. This build does not return an HTTP 403 `insufficient_scope` challenge.

## Content Writes

Content mutations go through the shared tool catalog and the content library. The MCP transport does not write Markdown files or trigger content-repository sync directly.

- Tool-created rows store `createdVia: "tool"`; the current tool path does not write `updatedVia`.
- The content library persists the authored body and database projections; the content repository mirror is produced by the content sync pipeline.
- The catalog has no hard-delete tool; lifecycle operations are publish, unpublish, archive, and restore.

## Limits

- Sessions are in-memory and single-instance; there is no cross-instance sharing or SSE replay.
- There is no per-request `/mcp` rate limit; the existing PAT-level AI invocation limit still applies. Browser CORS is not supported.
- There is no OAuth 2.1 authorization server or discovery metadata.
- `/api/health` checks the MCP auth gate and PAT/DB resolution; it does not initialize a transport or exercise the tool catalog.
