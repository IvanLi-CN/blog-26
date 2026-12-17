# 首次接通自检

## 客户端配置

任何支持静态 Header 的 MCP 客户端都能用。令牌从环境变量注入，不要写进仓库。

Claude Code（项目 `.mcp.json`）：

```json
{
  "mcpServers": {
    "blog": {
      "type": "http",
      "url": "https://console.ivanli.cc/mcp",
      "headers": { "Authorization": "Bearer ${BLOG_PAT}" }
    }
  }
}
```

Codex（客户端配置的 `mcp_servers` 表）：

```toml
[mcp_servers.blog]
url = "https://console.ivanli.cc/mcp"
bearer_token_env_var = "BLOG_PAT"
```

客户端必须在每个请求上复用同一个 Authorization。只在 `initialize` 认证的旧实现会在下一个请求得到 401——服务端没有会话认证回退。

## curl 三步

```bash
BASE=https://console.ivanli.cc/mcp
INIT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
Q='Content-Type: application/json'
A='Accept: application/json, text/event-stream'
PAT="${BLOG_PAT:?请先设置 BLOG_PAT}"

# 1. 无令牌必须 401
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$BASE" -H "$Q" -H "$A" -d "$INIT"

# 2. 初始化并取会话
curl -sS -D headers.txt -o /dev/null -X POST "$BASE" \
  -H "Authorization: Bearer $PAT" -H "$Q" -H "$A" \
  -H 'MCP-Protocol-Version: 2025-11-25' -d "$INIT"
SID=$(sed -n 's/^[Mm]cp-[Ss]ession-[Ii]d: //p' headers.txt | tr -d '\r')

# 3. 列工具，读描述与 schema
curl -sS -X POST "$BASE" \
  -H "Authorization: Bearer $PAT" -H "Mcp-Session-Id: $SID" -H "$Q" -H "$A" \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
```

响应可能是 `application/json`，也可能是 `text/event-stream`（每行 `data: {...}`），两种都正常。第 2 步拿到的会话头就是后续每个请求的身份路由，不是授权凭据。
