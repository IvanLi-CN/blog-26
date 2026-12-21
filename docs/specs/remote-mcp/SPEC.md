# Remote MCP 访问

本文件定义 `/mcp` 的持久需求合同。实现覆盖与验证命令记录在 `IMPLEMENTATION.md`；生命周期、兼容性与替换关系记录在 `HISTORY.md`。

## Context and Scope

- Context: `/mcp` 是站外 Agent 访问博客内容的唯一远程 MCP 入口，使用 Streamable HTTP、长期个人访问令牌（PAT）与共享工具目录。
- In scope: 传输方法、逐请求认证、会话身份与生命周期、Origin 校验、scope 过滤、协议版本、错误语义与秘密边界。
- Out of scope: OAuth 2.1 授权服务器、Protected Resource Metadata、AS metadata、动态客户端注册、Client ID Metadata Documents、浏览器 CORS、PAT 过期/轮换与 `/mcp` 请求级限流、多实例会话共享、SSE 断线重放、工具目录与工具语义。

## Terms and Interfaces

- 领域术语以 [GLOSSARY.md](../../../GLOSSARY.md) 为准，包括 **个人访问令牌（PAT）**、**MCP 会话**、**会话绑定** 与 **静态 Bearer**。
- 资源服务器：`/mcp` 本身；它按 PAT scope 暴露工具目录，并记录写调用审计。
- 授权模型：静态 Bearer 扩展，不是 MCP 的 OAuth 2.1 授权规范；取舍见 [ADR 0054](../../adr/0054-mcp-static-bearer-per-request-auth.md)。
- 工具合同：工具目录、能力 scope、审批与审计见 [Internal Tool Layer](../internal-tool-layer/SPEC.md)。

## Requirements

### REQ-RMCP-001 — 单一入口与传输

- `/mcp` MUST 支持 `POST`、`GET` 与 `DELETE`，使用 JSON-RPC 2.0 与 MCP Streamable HTTP。
- 系统 MUST NOT 暴露第二个远程 MCP 入口；其他路径不得接受 MCP JSON-RPC。
- `POST` MUST 接受单个请求、通知或响应；通知与响应成功时 MUST 返回 202。
- `GET` MUST 在已建立会话且提供 SSE 时返回 `text/event-stream`，不提供 SSE 时返回 405；无会话或未知会话按 REQ-RMCP-006 处理。
- `DELETE` MUST 按会话语义处理。
- 客户端 MUST 在 `Accept` 中同时声明 `application/json` 与 `text/event-stream`。

### REQ-RMCP-002 — 逐请求认证

- 每个 `/mcp` 请求 MUST 携带有效的 `Authorization: Bearer <PAT>`，包括 `initialize`、`GET`、`DELETE` 与通知。
- 服务端 MUST 按令牌哈希解析 PAT，并拒绝未知、已撤销或前缀不匹配的令牌。
- 服务端 MUST NOT 回落到会话缓存的权限；MUST NOT 提供允许会话认证的兼容开关。
- PAT MUST 保持长期有效；本期 MUST NOT 增加过期时间或自动轮换。
- PAT 的 scope MUST 在创建时确定，MUST NOT 在会话中被改写或扩大。

### REQ-RMCP-003 — 认证错误

- 在 Origin 校验通过后，缺失令牌 MUST 返回 401，并带 `WWW-Authenticate: Bearer realm="mcp"`。
- 无效或已撤销令牌 MUST 返回 401，并带 `WWW-Authenticate: Bearer realm="mcp", error="invalid_token"`。
- 401 响应体 MUST 是 JSON-RPC 错误；请求体可解析时 MUST 带原 `id`，否则 `id` 为 `null`。
- 认证失败 MUST NOT 创建会话；`initialize` 失败后会话计数 MUST 保持不变。
- 401 响应 MUST 带 `Cache-Control: no-store`，且 MUST NOT 包含令牌、哈希或内部异常文本。
- 认证与会话解析 MUST 在 Origin 校验通过后执行；未通过 Origin 的请求按 REQ-RMCP-007 返回 403。
- 认证依赖的内部错误 MUST 返回 500 JSON-RPC 错误，MUST NOT 伪装为 401。

### REQ-RMCP-004 — 会话身份绑定

- `initialize` 在没有 `Mcp-Session-Id` 且令牌有效时 MUST 创建新会话，并在响应中返回 `Mcp-Session-Id`。
- 会话记录 MUST 绑定创建它的 `tokenId`；后续请求 MUST 携带同一个令牌。
- 携带另一个有效令牌发起非 `DELETE` 请求访问已知会话 MUST 返回 404，且 MUST NOT 终止原会话或泄露其存在。
- 跨令牌 `DELETE` 的行为由 REQ-RMCP-006 定义，MUST NOT 通过状态码泄露会话存在性。
- `Mcp-Session-Id` MUST 只用于定位传输状态，MUST NOT 作为身份或授权凭据。
- 令牌撤销后，绑定该令牌的会话 MUST 在下次请求时被终止；认证失败的令牌与绑定令牌不匹配时 MUST NOT 终止会话。

### REQ-RMCP-005 — 会话生命周期

- 会话 MUST 有绝对寿命、空闲寿命与全局数量上限；默认值分别为 24 小时、30 分钟与 1000。
- 三个限制 MUST 可通过 `MCP_SESSION_MAX_AGE_MS`、`MCP_SESSION_IDLE_TTL_MS` 与 `MCP_SESSION_MAX_COUNT` 配置。
- 过期会话 MUST 被关闭并从存储中移除；后续请求 MUST 返回 404。
- 达到数量上限时，新的 `initialize` MUST 返回 503；已有会话 MUST NOT 被静默淘汰。
- 会话 ID MUST 使用加密安全的随机值，MUST NOT 出现在 URL、日志、审计或错误文本中。

### REQ-RMCP-006 — 会话错误语义

- 认证通过后，携带任意 `Mcp-Session-Id` 的 `initialize` MUST 返回 404；客户端 MUST 去掉该头后重新初始化。
- 认证通过但缺少会话的非 `initialize` 请求 MUST 返回 400。
- 非 `DELETE` 请求遇到未知、已终止或不属于当前令牌的会话 MUST 返回 404。
- `DELETE` 关闭当前令牌自己的会话 MUST 返回 200 或 204；对未知、已终止或不属于当前令牌的会话 MUST 返回 204，不得通过状态码区分其是否存在。
- 会话错误 MUST 使用 JSON-RPC 错误体，MUST NOT 中断传输或返回 HTML。

### REQ-RMCP-007 — Origin 校验

- 服务端 MUST 在认证与会话解析之前校验 `Origin`；即使令牌或会话同时无效，不可信 `Origin` MUST 返回 403。
- 请求带 `Origin` 且不在可信集合内时，服务端 MUST 返回 403。
- 请求不带 `Origin` 时 MUST 放行；命令行与服务端客户端不发送该头。
- 可信集合 MUST 由请求自身 origin、`SITE_URL`、`PUBLIC_SITE_URL` 与 `PUBLIC_CORS_ALLOWED_ORIGINS` 组成，并按规范化后的 origin 精确匹配。
- 本期 MUST NOT 返回 CORS 响应头或处理浏览器预检；`OPTIONS /mcp` MAY 返回 405。
- 403 响应体 MUST 是 JSON-RPC 错误，`id` MUST 为 `null`（不回显请求 `id`），且 MUST NOT 包含令牌、哈希或内部异常文本。

### REQ-RMCP-008 — Scope 与工具授权

- `tools/list` MUST 只返回当前 PAT scope 覆盖且满足能力前置关系的工具。
- 未覆盖的工具 MUST NOT 被注册或可调用。
- 调用未注册或未授权工具 MUST 返回 HTTP 200 的 JSON-RPC 错误（SDK `-32602`），且 MUST NOT 泄露工具细节；本期不返回 FORBIDDEN 包络。
- 本期 MUST NOT 使用 HTTP 403 `insufficient_scope` 挑战；该语义保留给未来的 OAuth step-up。
- 写工具 MUST 继续以 scope 预授权并记录审计；审计 MUST NOT 包含正文、令牌或会话 ID。
- PAT 的 `content.read_private`、`content.write`、`content.publish` 与 `content.history` 在会话与请求认证中 MUST 按能力前置关系生效；缺少前置的旧令牌 MUST fail closed，且不因迁移自动获得前置权限。

### REQ-RMCP-009 — 协议版本与内容协商

- 服务端 MUST 使用 MCP SDK 的版本协商；`initialize` 返回协商后的协议版本。
- 后续请求的 `MCP-Protocol-Version` MUST 被校验；缺失时服务端 SHOULD 按 `2025-03-26` 处理；不支持的值 MUST 返回 400。
- 测试、健康探针与文档示例 MUST 使用 `2025-11-25` 作为目标版本。
- 响应 MUST 使用 `application/json` 或 `text/event-stream`，并符合 Streamable HTTP 的消息顺序。

### REQ-RMCP-010 — 秘密与可观测性

- 日志、审计、错误响应与 URL MUST NOT 包含原始 PAT、令牌哈希或完整会话 ID。
- `lastUsedAt` MUST 最多每 60 秒为同一令牌写入一次，避免逐请求写库。
- 认证失败 MAY 被计数或记录主体类型，但 MUST NOT 记录令牌材料。
- 会话创建、终止、过期与容量拒绝 SHOULD 可观测，且不包含秘密。

### REQ-RMCP-011 — 客户端兼容声明

- 所有客户端 MUST 在每个请求上发送 Bearer；只在 `initialize` 认证的客户端不符合本规范。
- 服务端 MUST NOT 为这类客户端提供会话认证回退。
- 文档 MUST 明确说明该兼容性要求，并给出静态 Header 配置示例。
- 合并前 MUST 用至少一个真实 MCP 客户端验证逐请求 Header 行为。

### REQ-RMCP-012 — 明确不实现 OAuth

- 系统 MUST NOT 实现 `/.well-known/oauth-protected-resource`、`/.well-known/oauth-authorization-server`、`/oauth/authorize`、`/oauth/token`、`/oauth/register` 或 `/oauth/revoke`。
- 系统 MUST NOT 返回 `resource_metadata` 或 `insufficient_scope` 挑战。
- 上述路径 MUST 返回 404，避免被误认为已支持 OAuth。
- 未来接入 OAuth 时 MUST 以新的 ADR 与 Spec 变更定义，并与现有 PAT 路径共存。

## Verification

### VER-RMCP-001 — 传输方法

- Method: 用 POST 发送 `initialize`、`tools/list`、`tools/call` 与通知；用 GET 打开 SSE；用 DELETE 关闭会话；检查 `Accept` 与内容类型。
- covers: `REQ-RMCP-001`
- Pass condition: 方法、状态码与 JSON-RPC 包络符合 Streamable HTTP；不存在第二个 MCP 入口。

### VER-RMCP-002 — 认证矩阵

- Method: 覆盖无令牌、错误前缀、未知令牌、已撤销令牌、有效只读令牌、有效写令牌；对 `initialize`、`tools/list`、`tools/call`、`GET` 与 `DELETE` 分别执行。
- covers: `REQ-RMCP-002`, `REQ-RMCP-003`
- Pass condition: 无令牌与失效令牌均为 401 且头正确；认证依赖失败返回 500，不伪装为 401；失败 initialize 不增加会话；有效令牌按 scope 工作；响应不含秘密。

### VER-RMCP-003 — 会话绑定

- Method: 用令牌 A 初始化，再用令牌 B 发起非 `DELETE` 请求、无令牌请求、令牌 A 请求分别访问同一会话；撤销令牌 A 后再次访问。
- covers: `REQ-RMCP-004`
- Pass condition: 令牌 B 的非 `DELETE` 请求返回 404 且不终止原会话；无令牌返回 401；令牌 A 正常；撤销后返回 401 并终止会话。

### VER-RMCP-004 — 会话生命周期

- Method: 用短 TTL 配置覆盖空闲过期、绝对过期与容量上限；检查 transport 关闭、404 与 503。
- covers: `REQ-RMCP-005`
- Pass condition: 过期会话被移除并返回 404；达到上限时新 initialize 返回 503；已有会话不受影响；会话 ID 不出现在日志。

### VER-RMCP-005 — 会话错误

- Method: 覆盖带 session ID 的 initialize、无 session 的非 initialize、未知 session 的非 DELETE 请求、重复 DELETE、跨令牌 DELETE。
- covers: `REQ-RMCP-006`
- Pass condition: 状态码分别为 404、400、404、204、204；DELETE 不以状态码泄露会话是否存在；错误体为 JSON-RPC 且不中断传输。

### VER-RMCP-006 — Origin

- Method: 发送缺失 Origin、可信 Origin、不可信 Origin、`Origin: null` 与 OPTIONS 预检；不可信用例同时覆盖无令牌、无效令牌与未知会话。
- covers: `REQ-RMCP-007`
- Pass condition: 缺失放行；可信放行；不可信与 null 返回 403，即使令牌或会话同时无效；不返回 CORS 头；OPTIONS 为 405 或其他非成功状态。

### VER-RMCP-007 — Scope

- Method: 用只读、非公开只读、写、发布、配置、AI、空 scope 以及缺少前置的旧 PAT 列出并调用工具；调用未授权工具。
- covers: `REQ-RMCP-008`
- Pass condition: 列表严格过滤并拒绝缺前置的写/发布/历史工具；未授权调用返回 HTTP 200 JSON-RPC 错误（SDK `-32602`）且不泄露工具细节；写调用有审计且无秘密。

### VER-RMCP-008 — 协议版本

- Method: 用 `2025-11-25`、`2025-06-18`、`2025-03-26`、缺失头与不支持的值发起请求。
- covers: `REQ-RMCP-009`
- Pass condition: 支持版本正常协商；缺失按 2025-03-26 处理；不支持返回 400；响应内容类型正确。

### VER-RMCP-009 — 秘密与写入节流

- Method: 检查认证失败、会话创建/终止、审计与 `lastUsedAt`；在 60 秒内重复请求同一令牌。
- covers: `REQ-RMCP-010`
- Pass condition: 日志与错误无令牌/哈希/完整会话 ID；`lastUsedAt` 最多每 60 秒更新一次。

### VER-RMCP-010 — OAuth 缺席

- Method: 请求所有 OAuth 发现与授权路径；检查 401 头中不存在 `resource_metadata`。
- covers: `REQ-RMCP-012`
- Pass condition: 所有 OAuth 路径返回 404；401/403 不含 OAuth 挑战；文档声明静态 Bearer 扩展。

### VER-RMCP-011 — 真实客户端

- Method: 用至少一个真实 MCP 客户端以静态 Header 配置连接，执行 initialize、tools/list、一次读调用与一次写调用；抓取每个 HTTP 请求的 Authorization。
- covers: `REQ-RMCP-011`
- Pass condition: 每个请求都带 Bearer；会话复用正常；撤销令牌后下一次请求失败；无需兼容开关。

## Related ADRs

- [工具调用使用能力 scope 与 AI 变更审批](../../adr/0049-capability-scopes-and-ai-mutation-approval.md)
- [MCP 使用静态 PAT Bearer 并逐请求认证](../../adr/0054-mcp-static-bearer-per-request-auth.md)

## References

- [实现状态](./IMPLEMENTATION.md)
- [主题历史](./HISTORY.md)
- [内部工具层与命令框](../internal-tool-layer/SPEC.md)
- [GLOSSARY.md](../../../GLOSSARY.md)
- [MCP Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- [MCP Transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
