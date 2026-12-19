---
name: blog
description: Operate Ivan's Blog through its remote MCP endpoint at https://console.ivanli.cc/mcp — posts, projects, memos, Style Playbook drafts, comments, tags, media, search, and the site's AI tools. Use when a task reads, drafts, publishes, or archives that blog's content, or when diagnosing its MCP auth, scope, session, or tool errors.
---

# 博客 MCP

工具集合、描述与字段规则由连接本身提供：`tools/list` 返回当前令牌可用的工具，每个工具自带描述与 `inputSchema`（字段、枚举、上下限、默认值、必填）。本文不重复它们，只写元数据不携带的部分——怎么连、scope 怎么选、状态与可见性、冲突恢复、危险边界。

## 接入

- 入口 `https://console.ivanli.cc/mcp`，唯一入口。`POST` 请求，`GET` 开 SSE，`DELETE` 收会话；每个请求带 `Authorization: Bearer <PAT>`。
- PAT 在 `https://console.ivanli.cc/admin/pats` 签发，明文只出现一次；scope 默认只有 `content.read_public`，之后可在同一页面修改，无需重签。
- 首次 `initialize` 不带 `Mcp-Session-Id`，此后每个请求都带响应返回的会话头和同一个 PAT。
- 状态码、会话生命周期、Origin 与协议版本的处理，全部在 `references/connect.md`。

## 先发现，再调用

1. `tools/list` 拿到工具与 `inputSchema`，按 schema 组参数，不要凭记忆拼字段。
2. 需要的工具不在列表里，就是该 PAT 没有对应 scope：换工具，或到 `https://console.ivanli.cc/admin/pats` 给这个 PAT 补上 scope 后重试；工具不在列表里时重试本身无意义。
3. 结果是 `{"status":"ok","data":…}` 或 `{"status":"error","error":{code,message,details?}}`；`details` 常带可恢复信息（冲突项、越界字段），先读它再决定下一步。

## 状态与可见性

- 没有硬删除：撤下用取消发布，留档用归档，恢复公开必须重新发布。
- PAT 默认只有 `content.read_public`，只看到公开集。带 `content.read_private` 时能读草稿、未发布与已归档内容：`*.list` 与 `*.get` 用 `includeDrafts` / `includeArchived` 分别控制（默认都是 `false`），`search.query` 需要显式 `visibility: "all"`，标签、Playbook 与评论目标可见性跟随。`content.read_private` 要求 `content.read_public` 作为前置，`content.write` / `content.publish` / `content.history` 要求 `content.read_private` 作为前置；缺前置的旧令牌不会自动补权。
- 没有 `content.read_private` 时读不到自己刚建的草稿，`*.get` 返回 `NOT_FOUND`；回读可走 `revision.*`（需 `content.history` 且通过 `content.read_private` 前置）。
- 改名走 `slugTo`；旧路径没有重定向。

## 冲突与幂等

- `CONFLICT` 多数表示手上的版本旧了：重新读，在最新版本上重做；改名撞名是例外，重试同一目标不会成功。丢掉 `baseHash`、`expectedRevision` 或幂等键硬覆盖，等于覆盖别人的改动。
- 评论的 `submissionKey` 让重试不产生第二条。

## 检索

`search.query` 两档：`keyword` 确定、免费、可复现；`rag` 混合召回与重排。语义档可能降级，响应会说明实际生效的模式——照实报告，关键词结果不能当作语义检索结果。

## 危险动作

- 写 scope 就是预授权：没有二次确认，只有审计。给令牌前先确认这是有意的委托。
- 标签改名是全局迁移并动公开 URL；配置写入能关掉站点助手、改检索质量门槛。这两类只给明确需要的人。
- 评论审核是对人的判断，批量通过等于放弃判断。媒体没有删除工具，上传即长期公开。

## 参考

| 文件 | 用途 |
| --- | --- |
| `references/connect.md` | 传输、认证、会话与错误矩阵，十一个 scope 的含义 |
| `references/self-check.md` | 客户端配置与 curl 三步自检 |
| `references/content.md` | 可见性、slug、草稿回读 |
| `references/search.md` | 模式选择与降级表述 |
| `references/playbook.md` | 对象种类、基线断言、批次与回滚 |
| `references/operations.md` | 评论、标签、媒体、配置、AI 的边界 |
