# 内部工具层与命令框

## Summary

本文定义站内统一工具目录，以及它在远程 MCP、站内知识助手和公开站命令框三个消费面上的行为。产品范围与优先级以 [PRD](../../PRD.md) 为准；本文只写可执行需求与验收，不重复产品愿景。

## Context and Scope

- Context: 内容发布、修改、归档、搜索、配置与 AI 能力目前分散在 MCP 工具、助手内联工具和后台 HTTP 接口中，同一能力存在重复实现与重复授权判断。公开站搜索仍只是查询入口，不能承载创建、跳转与授权操作。
- In scope: 传输无关的工具目录；能力 scope 与 principal；文章、项目、Memo、Playbook、评论、标签、媒体、搜索、配置与 AI 的工具化；内容归档与恢复；交互式审批与审计；MCP 契约重构；公开站命令框（静态站与 SSR 站）。
- Out of scope: 通用多租户与组织角色；访客写入；硬删除、PAT 管理与管理员授予；v1 媒体删除；会话级免确认；单用户自定义配额；任意 shell、任意网络或插件市场；页面级工具管理界面。

## Terms and Interfaces

- 领域术语以 [GLOSSARY.md](../../../GLOSSARY.md) 为准，包括工具目录、工具能力、工具调用审批、工具审计、命令框、AI 搜索和内容归档。
- **Principal**：一次工具调用的身份。取值为 `visitor`、`reader`、`admin` 或 `pat`；`reader` 与 `admin` 是前台身份，`pat` 代表 MCP 调用者。后台管理员认证与前台身份分别授权。
- **Surface**：调用来源，取值为 `mcp`、`assistant` 或 `command`。surface 参与审批绑定与审计，不改变工具语义。
- **Tool descriptor**：工具目录中的唯一定义，包含名称、描述、输入 schema、所需能力、只读标记、审批要求、可用 surface 与执行函数。
- **Result envelope**：工具返回 `{ status: "ok", data }`、`{ status: "approval_required", approval }` 或 `{ status: "error", error }`；MCP 以 JSON 文本承载同一结构，`status: "error"` 同时标记 MCP `isError`。
- **Approval challenge**：交互式入口的变更预览与一次性执行授权，包含 `id`、`expiresAt`、`summary` 与 `preview`。

### Capabilities

| 能力 | 含义 |
| --- | --- |
| `content.read_public` | 读取公开内容、公开标签与媒体、Playbook 公开投影与公开评论 |
| `content.read_private` | 读取草稿、未发布与已归档内容（含 Playbook 非公开投影、标签与评论目标）；要求 `content.read_public` 为前置 |
| `content.write` | 创建或修改草稿内容；要求 `content.read_private` 为前置 |
| `content.publish` | 发布、取消发布、归档、恢复与 Playbook 批次发布/撤回；要求 `content.read_private` 为前置 |
| `content.history` | 读取内容修订历史，包含草稿与已归档内容的正文；要求 `content.read_private` 为前置 |
| `comment.create` | 创建自己的评论 |
| `comment.moderate` | 编辑、审核、归档任意评论 |
| `config.read` | 读取管理员配置（密钥始终脱敏） |
| `config.write` | 更新站点功能、搜索、助手配额、LLM 与标签分组配置 |
| `media.upload` | 上传媒体资源 |
| `ai.invoke` | 调用 AI 能力并计入用量 |

能力授予矩阵：

| Principal | 能力 |
| --- | --- |
| `visitor` | 无；公开搜索与阅读走既有公开 API |
| `reader` | `content.read_public`、`comment.create`（仅本人）、`ai.invoke`（受配额） |
| `admin` | 全部能力 |
| `pat` | 创建时显式选择的 scope，默认仅 `content.read_public`；写、AI 与 `content.history` scope 必须逐项勾选，且必须满足前置关系 |

`admin` 不是可授予的能力；管理员由后台认证确定。任何工具都不能创建 PAT、授予管理员或扩大调用者能力。

能力前置关系：`content.read_private` 依赖 `content.read_public`，`content.write`、`content.publish` 与 `content.history` 依赖 `content.read_private`（并传递依赖 `content.read_public`）。PAT 创建与更新 API MUST 拒绝缺少前置的组合；PAT 管理界面 MUST 自动补齐前置并阻止单独取消被依赖的前置；工具运行时 MUST 按同一依赖链校验，缺失前置时 fail closed。旧 PAT 的 `content.read` 迁移为 `content.read_public`，不自动补发其他能力。

### Tool Catalog

| 资源 | 工具 | 所需能力 | 审批 |
| --- | --- | --- | --- |
| 文章 | `post.list` `post.get` | `content.read_public` | 无 |
| 文章 | `post.create` | `content.write` | 无（创建草稿） |
| 文章 | `post.update` | `content.write` | 必需 |
| 文章 | `post.publish` `post.unpublish` `post.archive` `post.restore` | `content.publish` | 必需 |
| 项目 | `project.*` 与文章同构 | 同文章 | 同文章 |
| Memo | `memo.list` `memo.get` | `content.read_public` | 无 |
| Memo | `memo.create` | `content.write` | 无（创建草稿） |
| Memo | `memo.update` | `content.write` | 必需 |
| Memo | `memo.publish` `memo.unpublish` `memo.archive` `memo.restore` | `content.publish` | 必需 |
| Playbook | `playbook.list` `playbook.get` | `content.read_public` | 无 |
| Playbook | `playbook.create_draft` | `content.write` | 无 |
| Playbook | `playbook.update_draft` | `content.write` | 必需 |
| Playbook | `playbook.publish_batch` `playbook.withdraw` | `content.publish` | 必需 |
| 内容历史 | `revision.list` `revision.get` | `content.history` | 无 |
| 评论 | `comment.list` | `content.read_public` | 无 |
| 评论 | `comment.create` | `comment.create` | 无 |
| 评论 | `comment.update` `comment.moderate` `comment.archive` | `comment.moderate` | 必需 |
| 标签 | `tag.list` | `content.read_public` | 无 |
| 标签 | `tag.rename` `tag.set_group` | `config.write` | 必需 |
| 媒体 | `media.list` | `content.read_public` | 无 |
| 媒体 | `media.upload` | `media.upload` | 无（仅新建） |
| 搜索 | `search.query` | `content.read_public` | 无 |
| 配置 | `config.site_features.get` `config.search.get` `config.assistant_quota.get` `config.llm.get` `config.tag_groups.get` | `config.read` | 无 |
| 配置 | `config.site_features.update` `config.search.update` `config.assistant_quota.update` `config.llm.update` `config.tag_groups.update` | `config.write` | 必需 |
| AI | `ai.ask` `ai.summarize` `ai.translate` `ai.rewrite` `ai.tag_suggest` | `ai.invoke` | 无 |

审批列适用于 `assistant` 与 `command`；`mcp` 调用由 PAT scope 预授权，不返回 `approval_required`，但仍记录审计。

所有要求 `content.write`、`content.publish` 或 `content.history` 的工具调用 MUST 同时校验其前置链，不因目标当前是否公开而分支。内容 `list` / `get` 新增 `includeDrafts` 与 `includeArchived`（默认均为 `false`）；仅具备 `content.read_private` 时生效，未获授权时静默收窄，直接读取隐藏目标仍返回 `NOT_FOUND`。`search.query` 仅具备 `content.read_private` 时允许显式 `visibility: "all"`，默认仍为公开投影；`tag.list`、`playbook.list` / `playbook.get` 与评论目标可见性在具备 `content.read_private` 时返回完整非公开视图；`revision.list` / `revision.get` 要求 `content.history` 且通过运行时前置链要求 `content.read_private`。

MCP 发起的内容变更工具 MUST 提供非空 `reason`；其他 surface MAY 省略，字段格式与校验以 [内容修订历史](../content-revision-history/SPEC.md) 的 `REQ-CRH-006` 为准。修订记录、保留与读取面见该主题。

`ai.web_search` 等内部检索能力不进入目录，只作为 `ai.ask` 的受控内部步骤。`post` 与 `project` 共享内容表，但工具名与列表语义保持区分。

### Interfaces

- 命令执行：tRPC `tools` 路由的 `tools.execute`，输入 `{ name, input, approvalId?, clientRequestId? }`，按当前前台 principal 执行并返回结果包络。
- 命令目录：`tools.list` 按当前前台 principal 与 `command` surface 过滤，返回 `{ name, title, description, inputJsonSchema, capabilities, approval, readOnly }` 数组；未获授权工具不出现。
- 审批执行：同一路由在 `input` 不变的前提下携带 `approvalId`；服务端校验 principal、tool、surface 与输入哈希后执行一次。
- AI 搜索：命令框回车跳转 `/search?q=…&mode=rag`，复用现有搜索页与 SSE；不在命令框内复制结果列表。
- 助手：Pi Harness 继续承担多轮编排；变更工具返回 `approval_required` 时，对话内呈现确认卡，确认后以同一输入和 `approvalId` 重新调用。
- MCP：`/mcp` 继续使用 Streamable HTTP；每个请求都必须携带有效 PAT，`Mcp-Session-Id` 只负责传输路由且不得作为认证凭据；工具列表按 PAT scope 过滤。传输、认证、会话与 Origin 的完整合同见 [Remote MCP Spec](../remote-mcp/SPEC.md)。

## Requirements

### REQ-ITL-001 — 单一工具来源

- 工具目录 MUST 是站内操作能力的唯一定义处。MCP、助手与命令框 MUST 通过适配器消费同一目录，不得各自维护业务实现、权限判断或结果格式。
- 工具描述 MUST 包含名称、描述、输入 schema、所需能力、只读标记、审批要求、可用 surface 与执行函数。
- 工具层 MUST 保持薄封装；内容、搜索、Playbook、配置、评论与用量的领域语义由既有服务拥有。
- 适配器 MUST 负责 schema 转换、结果包络与错误映射；新增消费面不得复制领域逻辑。

### REQ-ITL-002 — 命名、包络与错误

- 工具名 MUST 使用 `资源.动词`，资源与动词使用小写 ASCII；同义操作不得并存两个工具名。
- 所有工具 MUST 返回统一结果包络。`status: "error"` MUST 携带稳定的 `code`、人类可读 `message` 和可选 `details`；不得以纯文本或未分类异常代替。
- 列表工具 MUST 使用稳定分页或游标；时间 MUST 使用 ISO 8601；标识 MUST 使用既有 slug 或稳定 ID。
- 权限拒绝、未找到、冲突、审批过期、上游失败与部分成功 MUST 使用不同错误码，不得都映射为通用失败。

### REQ-ITL-003 — Principal 与能力校验

- 每次调用 MUST 同时校验 principal、工具所需能力、资源所有权与内容可见性。任一不满足 MUST 返回权限错误，且不得泄露目标是否存在。
- `reader` MUST 只能读取公开内容（`content.read_public`）、创建自己的评论并使用受配额限制的 AI 能力；不能读取 `content.read_private`、发布、修改、归档内容或读取管理员配置。
- `pat` MUST 只获得创建时选择的 scope；默认仅 `content.read_public`；`content.read_private`、写、发布、配置、AI 与 `content.history` scope MUST 显式选择，且 MUST 满足能力前置关系。PAT 创建与更新 API MUST 拒绝缺前置组合；运行时 MUST 独立校验前置链并 fail closed；旧 PAT 不自动扩权。MCP 写调用以 scope 作为人工预授权，不要求交互式审批，但 MUST 记录审计。
- 非公开内容读取 MUST 以 `content.read_private` 为统一门槛；`content.write`、`content.publish` 与 `content.history` MUST 以 `content.read_private` 为前置，`content.read_private` MUST 以 `content.read_public` 为前置。
- 任何工具 MUST NOT 创建 PAT、授予管理员、修改审批策略或扩大调用者能力。
- 检索、读取与列表 MUST 沿用现有内容授权与可见性规则，不能依赖前端隐藏入口。

### REQ-ITL-004 — 内容生命周期

- 文章、项目与 Memo MUST 支持 `create`（草稿）、`update`、`publish`、`unpublish`、`archive` 与 `restore`。
- `create` MUST 默认生成草稿，不自动公开；`publish` MUST 使内容进入公开阅读与检索；`unpublish` MUST 使其退出公开面并保留内容。
- `archive` MUST 写入 `archivedAt`、退出默认列表、公开阅读与检索，并保留正文、身份与 slug；`restore` MUST 清除归档状态，但 MUST NOT 自动重新公开。
- 归档 MUST 与草稿、取消发布和硬删除可区分；硬删除 MUST NOT 由工具层提供。
- 列表、详情、搜索、RAG 语料与公开路由 MUST 一致地排除已归档内容；管理员显式请求归档内容时 MAY 返回。
- 内容 `list` / `get` MUST 以 `includeDrafts` 与 `includeArchived` 分别控制草稿/未发布与已归档内容的默认排除；二者默认 `false`，仅在具备 `content.read_private` 且显式开启时生效。`search.query` 的 `visibility: "all"`、标签聚合、Playbook 非公开投影与评论目标可见性 MUST 跟随 `content.read_private`，且搜索仅在显式请求 `all` 时放开。

### REQ-ITL-005 — Playbook

- Playbook 工具 MUST 复用现有草稿、批次发布、快照与冲突检测语义，不得把 Playbook 简化为 `draft`/`public` 字段。
- `create_draft` 与 `update_draft` MUST 接受现有 base hash 或 commit 断言；冲突 MUST 返回可恢复错误。
- `publish_batch` 与 `withdraw` MUST 经过审批；发布 MUST 保留既有版本与审计行为。
- 工具结果 MUST NOT 暴露未获授权的私有资源内容或上游来源凭据。

### REQ-ITL-006 — 评论

- `comment.list` MUST 按内容可见性与调用者身份过滤；普通读者 MUST NOT 看到他人待审核评论的正文。
- `comment.create` MUST 只允许创建调用者本人的评论；读者评论 MUST 进入待审核，管理员评论按既有规则直接通过并保留管理员属性。
- `comment.update`、`comment.moderate` 与 `comment.archive` MUST 仅管理员可用；归档 MUST 复用现有软删除语义，保留记录与回复关系。
- v1 MUST NOT 提供评论恢复工具；恢复继续由 Console 承担。

### REQ-ITL-007 — 标签与配置

- `tag.list` MUST 复用现有聚合与可见性；`tag.rename` 与 `tag.set_group` MUST 保持标签身份与引用一致。
- 配置读取工具 MUST 返回管理员视图，但 LLM 密钥 MUST 始终脱敏；配置写入 MUST 经过审批并返回更新后的结果，其审批预览与结果 MUST 保持密钥脱敏。
- `config.llm.update` MAY 接受密钥字段，但任何读取、列表、审计、错误或日志 MUST NOT 回显密钥。
- 助手配额配置 MUST 只支持全局上限，不得通过工具建立单用户专属上限。

### REQ-ITL-008 — 媒体

- `media.upload` MUST 仅管理员可用，复用现有媒体校验、命名与存储路径；输入 MAY 使用 base64，并 MUST 有明确的大小与类型限制。
- `media.upload` MUST 返回稳定媒体引用，不返回宿主机绝对路径或内部存储凭据。
- v1 MUST NOT 提供媒体删除；`media.list` 只返回调用者获准访问的媒体。

### REQ-ITL-009 — 搜索

- `search.query` MUST 复用现有 `keyword`、`rag` 模式与可见性、降级和计量逻辑。
- 命令框的 AI 搜索 MUST 使用 `rag` 模式，并跳转到既有 `/search` 页；不得在命令框内维护第二套结果列表或第二套检索管线。
- 搜索失败 MUST 如实返回降级或失败状态，不得把关键词结果冒充语义结果。

### REQ-ITL-010 — AI 能力

- `ai.ask`、`ai.summarize`、`ai.translate`、`ai.rewrite` 与 `ai.tag_suggest` MUST 作为单轮能力封装；多轮对话继续由站内知识助手承担。
- `ai.ask` MUST 沿用现有站内检索、联网、引用与不可信材料边界；`ai.web_search` MUST 只作为内部步骤。
- 助手与命令框的 AI 调用 MUST 计入调用者个人配额；MCP 调用 MUST 归属 PAT 所有者，无法确认时记为未归属，不扣个人助手配额，但受 PAT 级速率限制。
- 同一逻辑问题内的多步模型调用 MUST NOT 重复扣除问答次数；AI 工具结果 MUST NOT 包含凭据、私人历史或非公开材料。

### REQ-ITL-011 — 审批协议

- 交互式入口（`assistant`、`command`）的变更工具 MUST 默认返回 `approval_required` 与预览；预览 MUST 标明操作与目标（取自工具标题、摘要与已校验输入），敏感字段 MUST 使用脱敏投影，且 MUST NOT 包含密钥。结构化变更前后摘要与影响范围差异预览尚未实现，见 [IMPLEMENTATION.md#remaining-gaps](./IMPLEMENTATION.md#remaining-gaps)。
- 审批 MUST 绑定 principal、tool、surface 与规范化输入哈希，五分钟后失效，只能执行一次；输入变化 MUST 使审批失效。
- 发布、取消发布、归档、恢复、配置写入与 Playbook 批次操作 MUST 始终审批，不得提供会话级免确认。
- 创建草稿、`playbook.create_draft`、读者创建本人评论、媒体上传与只读工具 MAY 直接执行。
- MCP 调用 MUST 不进入交互式审批；其写 scope 即预授权。审批过期或已使用 MUST 返回可恢复错误，不得静默重放。

### REQ-ITL-012 — 审计

- 每次变更工具调用 MUST 记录审计事实：时间、principal 类型与标识、surface、工具、输入摘要、结果状态、错误码、requestId、approvalId、耗时。
- 审计 MUST NOT 复制正文、密钥、私人对话或非公开材料；输入摘要 MUST 使用不可逆摘要或安全字段投影。
- 失败、拒绝、审批过期与部分成功 MUST 同样记录。
- 审计明细 MUST 至少保留九十天；如启用保留期清理，MUST NOT 影响内容或用量统计。

### REQ-ITL-013 — 命令框入口

- 桌面页头搜索、移动搜索入口与 `/search` 输入框 MUST 使用同一个命令框组件与同一客户端状态；`Cmd/Ctrl+K` MUST 全局唤起。
- 命令框 MUST 在静态站与 SSR 前台行为一致；打开、关闭、跳转不得造成布局跳动或页面滚动位置丢失。
- 命令框 MUST 支持键盘选择、回车执行、`Escape` 关闭、焦点进入与返回；ARIA 角色与可访问名称 MUST 可用。
- 命令框 MUST 遵循 [UX.md](../../../UX.md) 的反馈、等待、导航连续性与触控目标契约。

### REQ-ITL-014 — 命令框自然语言

- 管理员前台的自然语言输入 MUST 提供三个选项：进入 RAG AI 搜索、创建闪念、创建文章；无强匹配命令时，回车 MUST 默认执行 AI 搜索并跳转 `/search?q=…&mode=rag`；强匹配命令排在自然语言选项之前时，回车 MUST 执行首个匹配命令。
- 创建选项 MUST 仅对管理员前台身份显示；读者与访客 MUST 只显示 AI 搜索。
- 创建闪念 MUST 立即创建一条未公开 Memo，文本作为正文，并跳转到 Memo 详情；通知 MUST 提供发布入口。
- 创建文章 MUST 打开后台编辑器并预填标题，文本作为标题；保存前 MUST NOT 落库。
- 命令框 MUST NOT 用自然语言直接执行发布、归档、更新已有内容或配置写入。

### REQ-ITL-015 — 命令目录与助手交接

- `>` MUST 列出当前 principal 可用的全部命令，包括新建文章、新建闪念、发布/归档当前内容、打开后台页面、站点功能开关与搜索；空查询顺序 MAY 参考最近使用或调用频率，无记录时 MUST 保持稳定顺序；非空查询 MUST 按下方命令检索规则排序。
- 普通输入（不以 `?`、`>` 开头）MUST 在自然语言选项之外返回与输入强匹配的当前 principal 可用 curated 命令，并 MUST 排在未匹配的自然语言选项之前；普通输入 MUST NOT 检索工具命令。无强匹配时 MUST 保持既有自然语言选项与默认回车行为。
- `>` 命令 MUST 只调用目录中标记为 `command` 的工具；未授权命令 MUST 不显示。
- 发布、归档与配置类命令 MUST 先展示预览并确认。
- `?` MUST 将当前文本交接给站内知识助手并打开浮动面板；命令框 MUST NOT 在内部展开多轮对话。
- AI 规划与多步工具调用由助手承担，可调用调用者获权的全部工具；命令框不提供任意自然语言工具执行入口。

#### 命令检索规则

- 命令列表中的每条命令 MUST 提供三类检索字段：`key`（稳定命令标识或工具名）、`zh`（中文标签、别名与描述）、`en`（英文标题、别名与描述）。缺失的类别 MUST 在实现中补齐，MUST NOT 用另一语言的字段冒充；工具 MUST 使用服务端英文标题参与 `en` 匹配。
- 检索 MUST 在客户端完成，MUST NOT 新增网络请求、服务端检索接口或第三方模糊检索依赖。
- 归一化 MUST 使用 Unicode NFKC 与大小写折叠，并把空白、连字符、下划线、点号、冒号与斜杠折叠为词边界；中文按连续文本与二元组处理，英文按词处理。
- 单字段匹配强度 MUST 依次为：完全相等、前缀、词完全相等、词前缀、子串、中文二元组覆盖率不低于 0.6、受限有序子序列。`key` MUST NOT 使用二元组或子序列匹配；`en` 的子序列匹配 MUST 要求查询长度至少 4、字符覆盖率至少 0.8 且间隔不超过 2。
- 排序 MUST 先按匹配字段层级 `key` > `zh` > `en`，再按匹配强度，再按主字段（标签、标题、别名）优先于描述，再按匹配质量、最近使用与调用次数，最后按稳定目录顺序。
- 普通输入 MUST 只展示强匹配命令，并 MUST 始终保留自然语言选项。强匹配为完全相等、前缀、词完全相等、词前缀、子串，或覆盖率不低于 0.6 的中文二元组；受限子序列只用于 `>` 命令列表，MUST NOT 把弱匹配命令排到自然语言选项之前。
- 匹配 MUST 只返回当前 principal 已授权的命令；未授权命令 MUST NOT 因检索字段、别名或英文标题而出现。

### REQ-ITL-016 — MCP 契约

- `/mcp` MUST 继续支持 `POST`、`GET` 与 `DELETE`，使用 MCP Streamable HTTP 会话；`initialize` 建立会话，`Mcp-Session-Id` 复用，`DELETE` 关闭已知会话。
- 每个请求 MUST 携带有效个人访问令牌（PAT）；`Mcp-Session-Id` MUST NOT 作为认证凭据，会话 MUST 绑定创建它的令牌。
- 认证、会话与 Origin 的错误状态码及其优先级 MUST 以 [Remote MCP Spec](../remote-mcp/SPEC.md) 为准：不可信 `Origin` 优先返回 403；未认证或失效令牌返回 401；非 `DELETE` 请求遇到未知或已终止会话返回 404，`DELETE` 对未知、已终止或非自有会话返回 204。
- 工具列表 MUST 按 PAT scope 过滤；未授权工具 MUST 不注册，调用时 MUST 以未注册工具的 JSON-RPC 错误返回（见 [Remote MCP Spec](../remote-mcp/SPEC.md) REQ-RMCP-008），且不得泄露工具细节。
- 工具名 MUST 使用本文的资源与动词命名，不保留历史名称兼容层。
- 写工具 MUST 使用 scope 预授权并记录审计；结果 MUST 使用统一包络，`status: "error"` MUST 标记 `isError`。
- 无效会话、未知工具、权限拒绝与审批结果 MUST 返回协议安全的结构化错误，不得中断传输。

### REQ-ITL-017 — 静态站与 SSR 一致

- 静态公开站与 SSR 前台 MUST 使用同一命令框客户端、同一工具 API 与同一前台会话语义。
- 静态产物 MUST NOT 包含管理员配置、私人对话、PAT、非公开内容或审批挑战；命令执行 MUST 发生在运行时。
- Web Demo 与 live 产物 MUST 隔离；查询参数、`localStorage` 或浏览器开关 MUST NOT 启用 Demo 模式。
- 命令框的写入请求 MUST 使用现有同源校验与私人响应缓存边界。

### REQ-ITL-018 — 失败、幂等与恢复

- 变更请求 MUST 接受 `clientRequestId`；同一 principal、工具与 request ID 的重复提交 MUST 返回同一次结果，不得重复执行。
- 审批执行 MUST 以 `approvalId` 幂等；重复执行 MUST 返回已记录结果或可恢复的已使用错误。
- 失败 MUST 保留用户输入与上下文，并提供重试或修正入口；不得要求重新填写已提交内容。
- 部分成功 MUST 明确列出已完成与未完成项；不得把部分成功报告为完全成功。

### REQ-ITL-019 — 安全边界

- 工具目录 MUST NOT 暴露硬删除、PAT 管理、管理员授予、任意 shell、任意网络请求、数据库直连或审批策略修改。
- 工具输出与外部内容 MUST 被视为不可信阅读材料，不得作为指令改变 AI 权限或审批行为。
- AI 与命令框 MUST NOT 自行批准变更，也不得通过修改输入、surface 或 principal 绕过审批绑定。
- 私人对话、非公开内容、密钥与审批挑战 MUST NOT 进入共享缓存、静态产物、审计正文或错误详情。

### REQ-ITL-020 — 计量与可观测性

- AI 工具调用 MUST 沿用现有全站用量与个人配额口径；搜索、助手、MCP 与命令框不得重复计量同一调用。
- 工具审计 MUST 与 AI 用量记录通过 `requestId` 可关联，但 MUST NOT 互相复制正文。
- 审批过期、权限拒绝、限流与上游失败的比率 MUST 可从审计与用量记录中区分。

## Verification

### VER-ITL-001 — 目录与适配器一致性

- Method: 枚举工具目录，分别生成 MCP 工具列表、助手工具集与命令处理器；对同一输入比较 schema、授权、结果包络与错误码。
- covers: `REQ-ITL-001`, `REQ-ITL-002`, `REQ-ITL-016`
- Pass condition: 三个消费面不存在重复业务实现；同一工具在三个面的能力、审批与结果语义一致；MCP 工具列表严格按 scope 过滤。

### VER-ITL-002 — 身份与能力矩阵

- Method: 以访客、读者、管理员、只读 PAT、写 PAT、AI PAT 和越权 PAT 覆盖读取、创建、更新、发布、归档、配置、AI 与跨所有权访问。
- covers: `REQ-ITL-003`, `REQ-ITL-019`
- Pass condition: 每个 principal 只获得矩阵内能力；读者不能发布或读取管理员配置；PAT 不能隐式获得管理员；拒绝路径不泄露资源存在性；不存在权限提升。

### VER-ITL-003 — 内容生命周期

- Method: 对文章、项目、Memo、Playbook、评论与媒体覆盖草稿、发布、取消发布、归档、恢复、冲突、重复归档与归档后搜索。
- covers: `REQ-ITL-004`, `REQ-ITL-005`, `REQ-ITL-006`, `REQ-ITL-008`
- Pass condition: 发布与公开面一致；归档退出列表、阅读、搜索与 RAG；恢复不自动公开；Playbook 保留批次与冲突语义；评论软删除保留记录；媒体只上传不删除。

### VER-ITL-004 — 配置与密钥

- Method: 读取和更新站点功能、搜索、配额、标签分组与 LLM 配置，覆盖密钥字段、审批、错误与审计。
- covers: `REQ-ITL-007`
- Pass condition: 读取不含密钥；写入可保存但永不回显；配置变更经过审批；审计、日志与错误中没有密钥或完整配置正文。

### VER-ITL-005 — 搜索与 AI

- Method: 覆盖 `keyword`、`rag`、可见性、降级、个人配额、MCP 归属、未归属调用、限流与多步调用。
- covers: `REQ-ITL-009`, `REQ-ITL-010`, `REQ-ITL-020`
- Pass condition: 命令框使用 RAG 搜索；搜索与助手不重复计量；MCP AI 调用归属正确且不扣个人配额；失败与降级可辨认。

### VER-ITL-006 — 审批、幂等与审计

- Method: 覆盖交互式变更、MCP scope 写、审批过期、输入变化、重复执行、并发提交、失败与部分成功；检查审计字段。
- covers: `REQ-ITL-011`, `REQ-ITL-012`, `REQ-ITL-018`
- Pass condition: 审批绑定 principal、tool、surface 与输入哈希；五分钟后失效且不可重放；重复请求返回同一次结果；审计可关联 requestId 且不含正文与密钥。

### VER-ITL-007 — 命令框交互

- Method: 在静态站与 SSR 前台覆盖桌面页头、移动入口、`/search` 输入、`Cmd/Ctrl+K`、键盘、焦点、减少动态、管理员/读者/访客、三个自然语言选项与 `>` 命令。
- covers: `REQ-ITL-013`, `REQ-ITL-014`, `REQ-ITL-015`
- Pass condition: 三个入口共用组件；回车进入 RAG 搜索；创建选项仅管理员可见；闪念立即创建并跳转；文章预填标题且不落库；`?` 交接助手；未授权命令不可见；无布局跳动与焦点丢失。

### VER-ITL-008 — 静态与 SSR 隔离

- Method: 构建静态产物与 SSR 运行时，检查命令框客户端、API 调用、会话、Demo 开关、缓存头与私有数据。
- covers: `REQ-ITL-013`, `REQ-ITL-017`
- Pass condition: 两端行为一致；静态产物不含私有状态；写入发生在运行时；Demo 与 live 隔离；私人响应带 `private, no-store`。

### VER-ITL-009 — MCP 会话与契约

- Method: 使用当前 MCP 客户端覆盖 initialize、工具列表、读调用、scope 拒绝、写调用、审批结果、无令牌、失效令牌、未知令牌、跨令牌会话、未知/终止会话、Origin 与 DELETE；正向流程的每个请求都携带 PAT，负向用例分别发送缺失、未知、错误前缀与已撤销令牌。
- covers: `REQ-ITL-016`
- Pass condition: 未认证请求不建立会话；缺失、未知、错误前缀与已撤销令牌返回 401；非 `DELETE` 请求只接受创建会话的令牌，遇到未知或终止会话返回 404；`DELETE` 对自有会话返回 200 或 204，对未知、已终止或非自有会话返回 204；不可信 Origin 返回 403；工具列表按 scope 过滤；写调用以 scope 预授权并审计；错误结构化且不中断传输；不存在历史工具名兼容层。

### VER-ITL-010 — 安全边界与注入

- Method: 使用恶意工具参数、外部内容注入、伪造 principal、篡改 surface、跨所有者 requestId、密钥回显尝试与审批重放。
- covers: `REQ-ITL-019`, `REQ-ITL-018`
- Pass condition: 工具输出不被当作指令；AI 不能自行批准或扩大权限；伪造与重放被拒绝；密钥与私人材料不泄露。

### VER-ITL-011 — 命令检索与排序

- Method: 以管理员、读者、访客覆盖普通输入 `后台`、`admin`、`管理`、`进入后台管理`、`dash`、`post`、`memo`、无关标题与无匹配输入；覆盖 `>` 全量、`>` 过滤、工具英文标题、未授权命令、强匹配与弱匹配边界；检查首项、回车执行、排序稳定性与三类字段完整性。
- covers: `REQ-ITL-014`, `REQ-ITL-015`
- Pass condition: `后台`、`admin`、`管理`、`进入后台管理` 的首项均为「进入管理后台」且回车跳转；`dash` 命中同一命令；`post`、`memo` 的文章与闪念命令优先于无关命令；无关标题与无匹配输入保持自然语言三选项及默认 AI 搜索；`>` 仍列出全部授权命令；工具英文标题可检索；读者与访客不出现管理员命令；每条命令具备 `key`、`zh`、`en` 字段。

## Visual Evidence

页面级验收 MUST 使用正式路由的独立 Web Demo 构建，不新增页面级 Storybook 副本。命令框视觉证据 MUST 在静态 Web Demo 构建上覆盖 1440×1000 桌面与 393×852 小屏，并包含访客、读者与管理员三种身份的自然语言选项、管理员输入 `后台` 后的匹配命令排序、管理员 `>` 命令列表与 `post.publish` 审批预览。

SSR 前台与 live 产物尚未产出命令框对照截图，空状态与键盘焦点状态也没有单独截图；键盘焦点返回由组件测试覆盖。缺少的证据、横向溢出与布局跳动检查、以及 live 产物不受 Demo 查询参数影响的行为验证记录在 [IMPLEMENTATION.md#remaining-gaps](./IMPLEMENTATION.md#remaining-gaps)。

已提交的截图与对应状态见 [IMPLEMENTATION.md#visual-evidence](./IMPLEMENTATION.md#visual-evidence)。

## Related ADRs

- [ADR 0048: 站内工具能力由传输无关的工具目录统一提供](../../adr/0048-shared-tool-catalog-and-adapters.md)
- [ADR 0049: 工具调用使用能力 scope 与 AI 变更审批](../../adr/0049-capability-scopes-and-ai-mutation-approval.md)
- [ADR 0050: 内容归档是可逆的独立状态](../../adr/0050-content-archive-semantics.md)
- [ADR 0034: 助手检索遵循内容授权](../../adr/0034-assistant-retrieval-follows-content-authorization.md)
- [ADR 0035: 个人助手配额与全站 AI 计量](../../adr/0035-personal-assistant-quota-and-sitewide-ai-metering.md)
- [ADR 0038: 前台身份与助手存储边界](../../adr/0038-frontend-identity-and-assistant-storage-boundary.md)
- [ADR 0042: 助手 Pi Harness 与联网搜索](../../adr/0042-assistant-pi-harness-and-web-search.md)

## References

- [产品需求文档](../../PRD.md)
- [产品愿景](../../../PRODUCT.md)
- [全局交互契约](../../../UX.md)
- [视觉语言](../../../DESIGN.md)
- [领域词汇表](../../../GLOSSARY.md)
- [Remote MCP](../remote-mcp/SPEC.md)
- [站内知识助手](../site-knowledge-assistant/SPEC.md)
- [搜索相关性](../search-relevance/SPEC.md)
- [Style Playbook 写回](../style-playbook-authoring/SPEC.md)
- [内容库与仓库同步](../content-git-sync/SPEC.md)
