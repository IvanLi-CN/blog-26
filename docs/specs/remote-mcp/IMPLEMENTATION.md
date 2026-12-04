# Remote MCP 实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。

## Current Status

- Implementation: in progress
- Lifecycle: active
- Catalog note: 工具目录、内容来源与 Streamable HTTP 会话已落地；逐请求认证、会话绑定、Origin 校验、会话生命周期与 404 语义仍待实现。

## Implementation Coverage

- Requirement coverage: `REQ-RMCP-001` 由 `src/server/mcp-http.ts` 与 MCP SDK 覆盖；`REQ-RMCP-002`–`REQ-RMCP-007`、`REQ-RMCP-009`–`REQ-RMCP-011` 尚未满足，当前实现仍按 `initialize` 缓存身份；`REQ-RMCP-008` 的 scope 过滤已落地；`REQ-RMCP-012` 的不实现 OAuth 边界已成立。
- 工具目录：`src/server/tools/register/index.ts` 是唯一注册点；MCP 适配器 `src/server/tools/adapters/mcp.ts` 只做 schema 与包络转换。
- 内容写入：MCP 调用通过共享工具目录与内容库写入；工具创建的行使用 `createdVia: "tool"`，当前工具路径不写 `updatedVia`；内容仓库镜像由同步流水线生成，不由 MCP 请求触发。
- 写入格式：工具创建与更新直接写入内容库，不经过旧的 MCP Markdown 格式化或 frontmatter 修复路径；列表不返回 frontmatter 诊断。
- 会话：当前实现按 `Mcp-Session-Id` 复用 transport，并在会话上缓存 PAT 身份；这与 `SPEC.md` 的逐请求认证与令牌绑定冲突，待移除。
- Verification commands: `bun run check`；`bun test src/server/mcp-http.test.ts src/server/tools/adapters/mcp.test.ts`；`RUN_MCP_TESTS=1 MCP_PORT=25110 bun test tests/mcp`；`bunx playwright test -c tests/e2e/mcp memo-create.spec.ts`；`DB_PATH=./test-data/sqlite.db LOCAL_CONTENT_BASE_PATH=./test-data/local CONTENT_SOURCES=local PUBLIC_SITE_URL=http://127.0.0.1:25110 bun run build`。
- Rollout facts: 单实例进程内会话；无 OAuth、CORS、请求级 `/mcp` 限流或多实例共享；PAT 级 AI 调用限额仍由工具层执行。

## Coverage / rollout summary

- 现有 MCP 客户端以静态 Header 接入；工具调用、内容写入、`createdVia: "tool"` 标记与审计链路可用。
- 认证加固是当前候选变更；合并前需要更新 `mcp-http.test.ts`、`tests/mcp`、`tests/e2e/mcp` 与 gateway 健康探针。
- 真实客户端是否在每个请求携带 Authorization 仍需验证；`HISTORY.md` 记录的 Codex initialize-only 行为不能作为回退依据。

## Remaining Gaps

- 逐请求 PAT 校验、会话绑定、Origin 403、会话 TTL/上限、非 `DELETE` 请求的未知或已终止会话 404 与 `DELETE` 的 204 语义、`lastUsedAt` 60 秒节流均未实现。
- 健康探针仍以匿名 `initialize` 与匿名 `DELETE` 判断可用性，加固后需改为 401 断言或注入探针令牌。
- 测试与 gateway 健康探针仍发送 `2025-03-26`；需按 `REQ-RMCP-009` 迁移到 `2025-11-25`。
- 无 OAuth 2.1 授权服务器、Protected Resource Metadata、AS metadata、动态注册或 CIMD；这是 `SPEC.md` 的明确边界。
- 无 `/mcp` 请求级限流、无浏览器 CORS、无多实例会话共享、无 SSE 断线重放；PAT 级 AI 调用限额由工具层执行。
- 真实客户端逐请求 Header 验证尚未执行。

## Related Changes

- None

## References

- `./SPEC.md`
- `./HISTORY.md`
