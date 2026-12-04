---
status: accepted
---

# MCP 使用静态 PAT Bearer 并逐请求认证

## 背景

`/mcp` 是远程 Agent 访问博客内容的入口，使用 Streamable HTTP、长期个人访问令牌（PAT）与工具能力 scope。MCP 授权规范把授权列为可选；HTTP 实现支持授权时 SHOULD 遵循 OAuth 2.1，并明确要求每个请求都校验、且 `MCP Servers MUST NOT use sessions for authentication`。项目没有 OAuth 授权服务器，也没有短期 access token 与 refresh token 的发放链路。

当前实现为了兼容只在 `initialize` 带凭据的客户端，把 PAT 身份缓存在会话上。这使 `Mcp-Session-Id` 成为认证凭据：撤销 PAT 不会终止已建立会话，泄露的会话 ID 可继承完整权限，`/mcp` 也没有 Origin 校验与会话生命周期。规范同时要求终止的会话返回 404，而当前实现返回 400。

## 决定

- 继续使用长期 PAT 作为唯一远程凭据；本期不实现 OAuth 2.1 授权服务器、Protected Resource Metadata、AS metadata、动态客户端注册或 Client ID Metadata Documents。
- 每个 `/mcp` 请求独立校验 PAT；`initialize`、`GET`、`DELETE` 与通知都不例外。
- 会话只做传输路由，绑定创建它的 `tokenId`；非 `DELETE` 请求遇到跨令牌、未知或已终止会话返回 404，`DELETE` 对未知或非自有会话返回 204，不泄露存在性。
- Origin 校验先于认证与会话解析；请求带 `Origin` 且不可信时返回 403，缺失 Origin 的 CLI 与服务端请求放行。
- 会话增加绝对寿命、空闲寿命与数量上限；过期即关闭，达到上限时拒绝新会话。
- 本期不做浏览器 CORS、`/mcp` 请求级限流、PAT 过期/轮换、多实例共享会话或 SSE 断线重放；这些是明确的残余缺口。
- 对外表述固定为“静态 Bearer 扩展”，不声称符合 MCP 的 OAuth 2.1 授权规范。

## 后果

- 只在 `initialize` 认证的客户端会失效；客户端必须在每个请求带 Bearer。规范本就要求如此，不提供兼容开关。
- 撤销 PAT 立即生效；会话 ID 泄露不再等于凭据泄露；会话数量与内存占用有界。
- `docs/specs/remote-mcp/`、`REQ-ITL-016`、`docs/mcp-http.md`、`GLOSSARY.md` 与 MCP 测试需随实现同步更新。
- 未来接入 OAuth 时可以与 PAT 并存，不需要迁移已有令牌；届时应新增 ADR 与 Spec 变更。

## 考虑的替代方案

- **现在就实现 OAuth 2.1 授权服务器**：能获得标准发现、逐客户端同意与 step-up，但需要授权码、PKCE、同意页、刷新轮换与 audience 校验，超出本次“只加固”的范围；本 ADR 不否定未来再做。
- **保留 initialize-only 会话认证**：客户端体验最好，但直接违反规范的 MUST NOT，撤销与泄露问题无法关闭。
- **外部 IdP 作为授权服务器**：减少自建密码学，但 `resource`、动态注册与 `code_challenge_methods_supported` 支持不齐，仍需逐项兼容性验证。
- **短期 access token + refresh token**：能缩小泄露窗口，但需要授权服务器与轮换；长期 PAT 已满足当前客户端，先保留。

## 参考

- [Remote MCP Spec](../specs/remote-mcp/SPEC.md)
- [工具调用使用能力 scope 与 AI 变更审批](./0049-capability-scopes-and-ai-mutation-approval.md)
- [MCP Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- [MCP Transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
