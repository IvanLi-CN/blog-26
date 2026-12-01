---
status: accepted
---

# 站内工具能力由传输无关的工具目录统一提供

## Decision

站内操作能力在 `src/server/tools/` 定义一次，包含名称、描述、输入 schema、所需能力、只读/审批属性、可用 surface 与执行函数。远程 MCP、站内知识助手和公开站命令框通过适配器消费同一目录：MCP 适配为 Streamable HTTP 工具，助手适配为 Pi `defineTool`，命令框通过 tRPC `tools` 路由执行。MCP 只是外部传输，不再充当内部调用总线。

输入 schema 以 zod 为唯一来源，适配器转换为 MCP input schema 与 Pi/TypeBox 所需的 JSON Schema。结果统一为 `ok`、`approval_required` 或 `error` 包络，适配器只负责包装，不解释领域语义。领域服务继续拥有内容、搜索、Playbook、配置、评论与用量的实际规则。

## Alternatives

- **复用 `/mcp` 作为内部总线**：需要为助手和命令框伪造 PAT 或管理员上下文；携带 Streamable HTTP 会话开销；结果只有 text JSON，无法直接表达命令框需要的结构化实体与导航命令；写工具粒度也不适合交互式确认。
- **维持三套实现**：现状已经出现 `site_search` 与 `search_content` 的重复，继续分叉会让权限、错误和计量持续漂移。

## Consequences

- 工具层必须保持薄封装；新增能力先落在领域服务，再登记到目录。
- 每个适配器负责 schema 转换、结果包络与错误映射；新增消费面不需要复制业务逻辑。
- 工具目录成为能力、审批与审计的唯一登记点，权限矩阵可以被集中测试。
- MCP 可以独立重构工具名与 scope，而不会影响助手和命令框的内部调用。
