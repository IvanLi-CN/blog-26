# Remote MCP 实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。

## Current Status

- Implementation: in progress
- Lifecycle: active
- Catalog note: 工具目录、内容库写入与 Streamable HTTP 会话已落地；逐请求认证、会话绑定、Origin 校验、会话生命周期、404/204 语义与 `lastUsedAt` 节流已实现；MCP HTTP E2E、官方 SDK smoke（7 pass）与 OAuth 缺席检查均已通过。

## Implementation Coverage

- Requirement coverage: `REQ-RMCP-002`–`REQ-RMCP-007` 与 `REQ-RMCP-010`（除 SHOULD 观测项）由 `src/server/mcp-http.ts`、`src/server/mcp.ts`、`src/server/mcp-auth-context.ts` 与 `src/server/services/personal-access-tokens.ts` 覆盖；`REQ-RMCP-001`/`REQ-RMCP-009` 的传输与版本协商由 MCP SDK 提供；`REQ-RMCP-008` 的 scope 过滤由 `src/server/tools/adapters/mcp.ts` 与 `src/server/tools/register/index.ts` 提供；`REQ-RMCP-012` 由路由缺席保证，`VER-RMCP-010` 已通过（六条 OAuth 路径均 404；匿名 `/mcp` 401 头不含 `resource_metadata`）；`REQ-RMCP-011` 已覆盖：官方 SDK smoke 在 Linux x86_64 上 7 pass。
- 工具目录：`src/server/tools/register/index.ts` 是唯一注册点；MCP 适配器 `src/server/tools/adapters/mcp.ts` 只做 schema 与包络转换。
- 内容写入：MCP 调用通过共享工具目录与内容库写入；工具创建的行使用 `createdVia: "tool"`，当前工具路径不写 `updatedVia`；内容仓库镜像由同步流水线生成，不由 MCP 请求触发。
- 写入格式：工具创建与更新直接写入内容库，不经过旧的 MCP Markdown 格式化或 frontmatter 修复路径；列表不返回 frontmatter 诊断。
- 会话：`Mcp-Session-Id` 只定位传输状态；会话绑定 `tokenId`；每个请求重新校验 PAT；撤销令牌、空闲/绝对过期与容量上限按 SPEC 处理。
- Verification commands: `bun run check`；`bun test src/server/mcp-http.test.ts src/server/services/content-search.test.ts src/server/tools/adapters/mcp.test.ts src/server/services/personal-access-tokens.test.ts`（33 pass，43 skip）；`WEB_PORT=25990 BASE_URL=http://localhost:25990 PLAYWRIGHT_TEST_PROJECT=mcp bunx playwright test tests/e2e/mcp/memo-create.spec.ts --project=mcp`（1 pass）；`RUN_MCP_TESTS=1 MCP_PORT=25110 bun test tests/mcp/sdk-smoke.test.ts`（7 pass，Linux x86_64 / agent-vm，2026-12-04）；OAuth 缺席检查：`/.well-known/oauth-protected-resource`、`/.well-known/oauth-authorization-server`、`/oauth/authorize`、`/oauth/token`、`/oauth/register`、`/oauth/revoke` 均 404，匿名 `/mcp` initialize 返回 401 且 `WWW-Authenticate: Bearer realm="mcp"`。
- Rollout facts: 单实例进程内会话；无 OAuth、CORS、请求级 `/mcp` 限流或多实例共享；PAT 级 AI 调用限额仍由工具层执行。

## Coverage / rollout summary

- 现有 MCP 客户端必须改为在每个请求携带静态 Header；`HISTORY.md` 记录的 Codex initialize-only 行为会在升级后失效。接入后工具调用、内容写入、`createdVia: "tool"` 标记与审计链路可用。
- 认证加固已在传输层实现；gateway 健康探针断言匿名 `initialize` 返回 401，并用带正确前缀的未知 PAT 走 DB/PAT 解析；认证依赖失败返回 500 使探针失败。
- MCP HTTP E2E、官方 SDK smoke 与 OAuth 缺席检查均已通过；`HISTORY.md` 记录的 Codex initialize-only 行为不能作为回退依据。

## Remaining Gaps

- 会话创建、终止、过期与容量拒绝的可观测事件未单独记录；`REQ-RMCP-010` 的 SHOULD 观测项仍开放。
- 健康探针只覆盖认证与 PAT/DB 负向路径，不构造 transport 或注册工具目录；transport/catalog 由单元与 E2E 覆盖。未配置探针 PAT 时，所有有效 PAT 被拒绝（如前缀或迁移错误）仍可能报告健康。
- 无 OAuth 2.1 授权服务器、Protected Resource Metadata、AS metadata、动态注册或 CIMD；这是 `SPEC.md` 的明确边界。
- 无 `/mcp` 请求级限流、无浏览器 CORS、无多实例会话共享、无 SSE 断线重放；PAT 级 AI 调用限额由工具层执行。

## Related Changes

- PR #596

## References

- `./SPEC.md`
- `./HISTORY.md`
