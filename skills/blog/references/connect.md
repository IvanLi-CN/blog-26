# 连接与认证

## 端点

- `https://console.ivanli.cc/mcp`，唯一入口。`POST` 承载请求，`GET` 打开 SSE，`DELETE` 关闭会话。
- 请求头：`Authorization: Bearer <PAT>`、`Content-Type: application/json`、`Accept: application/json, text/event-stream`。
- 首次 `initialize` 不带 `Mcp-Session-Id`，响应头返回它；此后每个请求都带上该头和同一个 PAT。
- 带 `MCP-Protocol-Version: 2025-11-25`。缺失时按 `2025-03-26` 处理，不支持的值返回 400。
- 浏览器直连不可用：没有 CORS 头与预检响应；也没有 OAuth 发现端点，`.well-known` 与 `oauth` 路径全为 404。

## Origin

- 不带 `Origin` 的请求（命令行、服务端客户端）放行。
- 带 `Origin` 且不在可信集（请求自身 origin、`SITE_URL`、`PUBLIC_SITE_URL`、`PUBLIC_CORS_ALLOWED_ORIGINS`）返回 403，且这项判定发生在令牌校验之前。

## 认证错误

| 情形 | 响应 |
| --- | --- |
| 缺失令牌（没有 `Authorization` 头） | 401 + `WWW-Authenticate: Bearer realm="mcp"` |
| 格式错、未知、已撤销、前缀不符的令牌 | 401 + `WWW-Authenticate: Bearer realm="mcp", error="invalid_token"` |
| 认证依赖内部故障 | 500，不伪装成 401 |

401 与 403 的响应体都是 JSON-RPC 错误并带 `Cache-Control: no-store`；失败的 `initialize` 不创建会话；响应与日志不含令牌、哈希或完整会话 ID。

## 会话矩阵

| 情形 | 响应 |
| --- | --- |
| 无会话头、令牌有效 | 建立会话，响应带 `Mcp-Session-Id` |
| `initialize` 带了任意会话头 | 404，去掉该头重试 |
| 非 `initialize` 请求缺会话头 | 400 |
| 会话未知、过期、因令牌撤销被终止、或属于别的令牌 | 404，不区分原因 |
| 会话数达到上限 | 503，已有会话不受影响 |
| `DELETE` 关闭自己的会话 | 200 或 204；重复、未知、他人的会话一律 204 |

会话是单实例内存状态：绝对寿命 24 小时、空闲 30 分钟、全局上限 1000（`MCP_SESSION_MAX_AGE_MS`、`MCP_SESSION_IDLE_TTL_MS`、`MCP_SESSION_MAX_COUNT`），不跨实例共享，SSE 断线不重放。

## 十一个 scope

scope 决定 `tools/list` 返回什么，也是签发令牌时唯一要人工判断的部分。默认只有 `content.read_public`。能力前置关系：`content.read_private` 需要 `content.read_public`；`content.write`、`content.publish`、`content.history` 需要 `content.read_private`。缺前置的旧令牌不会自动补权。

| scope | 覆盖的操作 |
| --- | --- |
| `content.read_public` | 读公开内容、标签、媒体、Playbook 公开投影；检索；列评论 |
| `content.read_private` | 读草稿、未发布与已归档内容（含 Playbook 非公开投影、标签与评论目标）；草稿/归档需显式查询参数 |
| `content.write` | 建草稿、改内容与 Playbook 草稿；需要 `content.read_private` |
| `content.publish` | 发布、取消发布、归档、恢复，以及 Playbook 批次发布、合并、撤回、回滚；需要 `content.read_private` |
| `content.history` | 读修订历史，含草稿、已归档内容与 Playbook 对象的正文；需要 `content.read_private` |
| `comment.create` | 以自己身份创建评论 |
| `comment.moderate` | 编辑、审核、归档任意评论 |
| `config.read` | 读站点功能、检索策略、助手配额、LLM 分层、标签分组（密钥始终脱敏） |
| `config.write` | 上述配置的写入，以及标签改名与分组 |
| `media.upload` | 上传图片 |
| `ai.invoke` | 问答、摘要、翻译、改写、标签建议 |

越权工具没有注册，而不是被拒绝：调用返回 HTTP 200 的 JSON-RPC `-32602`，不是 403。想知道自己有什么，看 `tools/list`。

## 限额

- `/mcp` 没有请求级限流；AI 工具的 PAT 级调用限额仍由工具层执行，触发 `RATE_LIMITED` 时停下。
- MCP 调用不进入交互式审批：写 scope 即预授权，但每次变更仍写审计与内容修订。
