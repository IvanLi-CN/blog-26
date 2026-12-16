# 内容修订历史

> 本文件是长期需求契约。当前实现事实见 `IMPLEMENTATION.md`；生命周期与替换背景见 `HISTORY.md`。

## Context and Scope

- Context: 内容库的文章、Memo、项目与 Style Playbook 对象可由 MCP、后台、内容仓库同步与 Playbook 操作修改。工具审计只记录调用事实与输入摘要，不保存正文；内容仓库的 Git 历史是跨项目协作层，提交粒度与及时性不足以覆盖 Agent 误改。内容媒体已经改为不可变文件记录与固定 sha256 引用（[ADR 0058](../../adr/0058-immutable-file-records-and-derived-reference-index.md)），修订历史必须按同一模型保存引用，并成为文件回收的根。需要一个数据库内、细粒度、默认保留三十天的内容修订历史，供管理员与 MCP 只读追溯。
- In scope: 文章、项目、Memo 与 Playbook 对象的内容修订；内容媒体清单快照；修订根索引与文件回收的衔接；更改原因；保留与回收；后台与 MCP 读取；权限、安全与不变量。
- Out of scope: 评论、配置、媒体与标签的变更历史；以本历史替代内容仓库 Git 历史；从历史恢复或回滚（v1 只读）；文件记录、固定引用、字节存储与文件回收本身（由 [内容文件记录与固定引用](../content-file-records/SPEC.md) 拥有）；媒体字节归档；Playbook 投影代与静态站发布版本历史；内容权威切换、首次导入与文件模式全量同步。

## Terms and Interfaces

- 领域术语以 [GLOSSARY.md](../../../GLOSSARY.md) 为准，包括 **内容修订**、**内容修订历史**、**更改原因**、**文件记录**、**内容媒体清单**、**固定引用**、**修订根**、**保留类**、**内容库**、**内容仓库**、**Playbook 草稿**、**Playbook 发布批次**、**Playbook 投影代**。
- **修订域**: `post`、`memo`、`project`、`playbook_topic`、`playbook_project`、`playbook_policy`。
- **内容身份**: 文章、Memo 与项目使用 `posts.id`；Playbook 对象使用 `kind:slug`。slug 改名不改变内容身份。
- **变更前快照**: 变更发生前的内容状态；`create` 保存创建后状态，`delete` 保存删除前状态。
- **修订来源**: `admin`、`mcp`、`assistant`、`command`、`repo-sync`、`files`。
- **内容指纹**: 取 [GLOSSARY.md](../../../GLOSSARY.md) 的既有定义，即规范化内容字节的摘要；它随内容语义变化，但不随被引用文件的字节或固定 `sha256` 变化。
- **内容媒体清单**: 内容自身保存的 `(path, role, sha256, originalName, mime)` 列表，是引用的真相源；修订 payload 保存它的时点快照。
- **文件记录**: `content_files` 中以 `sha256` 标识一份唯一字节序列的不可变行，不保存路径与字节；由 [内容文件记录与固定引用](../content-file-records/SPEC.md) 拥有。
- **固定引用**: `content_file_refs` 中活内容在某个 `path` 与 `role` 上固定的 `sha256`；它是清单的派生索引，不是修订历史的一部分。
- **修订根**: `content_revision_files` 中登记未过期修订固定使用过的 `sha256` 的行，作为文件回收的根；路径与角色留在修订 payload，根索引只按字节记录。
- **媒体引用**: 清单项中的 `path` 与固定 `sha256`；修订历史不保存文件字节、存储键或绝对路径。
- Interface: 后台 tRPC `contentHistory.list` / `contentHistory.get` / `contentHistory.days`；MCP 工具 `revision.list` / `revision.get`；`content_revisions` 与 `content_revision_files` 表。

## Requirements

### REQ-CRH-001 — 记录范围

- 系统 MUST 记录文章、Memo 与项目的 `create`、`update`、`publish`、`unpublish`、`archive`、`restore`、`delete`，以及内容仓库拉取覆盖与远端删除。
- 系统 MUST 记录 Playbook `topic`、`project`、`policy` 对象的 `create_draft`、`update_draft`、`withdraw`、`publish_batch`、`pull`、`rollback`。
- 系统 MUST NOT 为评论、配置、媒体、标签、内容权威切换、引导式全量导入或文件模式全量同步创建内容修订；Playbook 首次拉取不是引导式导入，按 REQ-CRH-004 记一条 `create`。
- 媒体上传本身 MUST NOT 创建内容修订；引用该媒体的内容写入 MUST 创建。
- 实现上线时 MUST NOT 为存量内容回填基线修订；存量内容的保护来自它第一次变更时记录的变更前状态。
- Inputs: 来自任意 surface 的内容变更。
- Outputs: 一条或多条修订行。

### REQ-CRH-002 — 修订记录

- 每条修订 MUST 包含稳定 ID、内容身份、修订域、内容内递增序号、变更时 slug、变更类型、创建时间、actor 类型与标识、surface、工具名、requestId、approvalId、更改原因、内容指纹、payload 版本与 payload。
- payload MUST 保存变更前状态；`create` 与 `create_draft` 保存创建后状态；`delete` 保存删除前状态。
- payload MUST 包含变更时点的内容媒体清单，结构与活内容在 `metadata.media` 保存的清单一致。
- 修订序号 MUST 按内容身份原子分配，并在同一内容内唯一。
- 内容指纹 MUST 取规范化文档摘要，MUST NOT 复用 `posts.contentHash` 的既有值；它 MUST NOT 包含固定 `sha256`。文章、Memo 与项目取 `title`、`excerpt`、`body` 的规范化摘要；Playbook 对象取对象文档文件的正文摘要，缺少可读文档时退化为对象标识摘要。
- 修订触发 MUST NOT 只依赖内容指纹或正文哈希；媒体清单、附件引用或封面的变化 MUST 单独比较并产生修订。
- 修订行 MUST 不可变；MUST NOT 外键引用 `posts` 或 Playbook 对象，内容删除后历史 MUST 仍可读。
- 修订历史 MUST NOT 写入规范化内容文档，MUST NOT 推送到内容仓库。
- Inputs: 内容变更与变更前状态。
- Outputs: 可追溯的修订行。

### REQ-CRH-003 — 事务与失败

- 内容写入、媒体清单、固定引用、修订与修订根 MUST 在同一事务提交；任一写入失败 MUST 使整笔变更回滚。
- 修订写入失败 MUST NOT 留下已提交的内容、清单或固定引用。
- 批量操作 MUST 在同一事务内逐项记录；部分成功 MUST NOT 留下没有修订的内容变更。
- 系统 MUST 提供写入边界检查；新增绕过修订记录的 `posts` 写入 MUST 使检查失败。
- Inputs: 内容写入事务。
- Outputs: 内容与修订同时提交或同时回滚。

### REQ-CRH-004 — Playbook 修订粒度

- `create_draft` MUST 记录创建后的草稿状态。
- `update_draft` MUST 在每次保存时记录变更前草稿状态，包括移动与改名。
- `withdraw` MUST 记录被丢弃草稿的变更前状态。
- `publish_batch` MUST 对每个实际发布的对象各记录一条变更前状态，并关联批次标识；未变化项 MUST 跳过。
- `pull` 与 `rollback` MUST 对每个实际变化的对象各记录一条变更前状态。
- 通过 `publish_batch`、`pull` 或 `rollback` 首次进入内容库的对象 MUST 记录一条 `create` 修订，保存导入后的文件集。
- 草稿修订 MUST 在对象从未发布时仍然记录。
- Playbook payload MUST 保存对象文件集；二进制文件 MUST 只保存内容寻址媒体引用与 sha256。
- Playbook payload 序列化后超过 256 KiB 时 MUST 整体存为一条不可变**文件记录**，payload 只保存 `{kind: "blob", sha256, files}`，`files` 为该 payload 固定使用的文件摘要列表；读取 MUST 解码还原，MUST NOT 截断文件集。该文件记录 MUST 在修订存活期间保持为回收根。
- `create` 与 `create_draft` 的详情 MUST 把变更前视为空，文件按整份新增展示。
- 草稿与内容库是同一内容身份下的两条状态链；变更后状态 MUST 取自同链的下一条修订或当前状态，MUST NOT 用另一条链的变更前状态顶替。`withdraw` 之后草稿不再存在，其变更后状态 MUST 为空。
- Inputs: Playbook 草稿、批次、拉取与回滚操作。
- Outputs: 按对象可恢复的修订行。

### REQ-CRH-005 — 媒体清单与文件引用

- 修订历史 MUST 原样保存内容的媒体清单项 `(path, role, sha256, originalName, mime)`，MUST NOT 保存文件字节、存储键或绝对路径。
- 文章修订 MUST 保存封面与正文媒体引用；Memo 修订 MUST 保存 `metadata.attachments` 与正文媒体引用；Playbook 修订 MUST 保存 payload 的文件集引用。
- 附件或图片的新增、替换与移除 MUST 作为所属内容修订的一部分记录；MUST NOT 为单次上传创建独立修订。
- 读取修订时 MUST 按固定 `sha256` 经文件记录解析，MUST NOT 按路径读取“当前文件”；`sha256` 为空的历史条目 MUST 标记为未固定并视为不可用，MUST NOT 回退读取路径下的当前字节。
- 文件记录或 blob 缺失时 MUST 标记为不可用，MUST NOT 阻断修订读取或用其他字节替代。修订 payload 自身落成的文件记录缺失或摘要不符时 MUST 在详情中标明正文不可用，MUST 保留元数据可读，MUST NOT 因此返回读取错误。
- 修订历史 MUST NOT 写入、替换或删除 `content_file_refs`；该索引只由活内容的媒体清单派生。
- 保留期回收 MUST NOT 删除仍被活内容引用的文件记录、blob 或同步基线。
- 手动恢复内容 MUST 按修订中的 `sha256` 重新固定引用；缺失时 MUST 报告不可用，MUST NOT 伪造文件记录。
- Inputs: 内容媒体清单与文件记录。
- Outputs: 可解析或明确标记不可用的修订引用。

### REQ-CRH-006 — 更改原因

- MCP 发起的内容变更 MUST 提供非空 `reason`；`create`、`create_draft`、生命周期变更与 Playbook 批次、撤回、拉取、回滚 MUST 同样要求。
- `reason` MUST 在 trim 后为 1 至 500 个字符，MUST NOT 为纯空白；控制字符 MUST 被移除。
- 非 MCP surface MAY 省略 `reason`；省略时修订行 MUST 保存 null。非 MCP 调用提供但 trim 后为空的原因 MUST 按省略处理并存 null；MCP 的空白原因 MUST 被拒绝。
- `reason` MUST 只保存在修订行，MUST NOT 写入工具审计。
- 工具输入 schema MUST 只有一份，把 `reason` 表达为可选字段并在描述中标明 MCP 必填；MUST NOT 为 MCP 维护第二份 input schema。
- 执行时 MUST 在 surface 为 `mcp` 且 `reason` 缺失或无效时返回 `VALIDATION`；其他 surface MUST NOT 因缺少 `reason` 失败。
- 媒体、评论、标签与配置工具 MUST NOT 因本要求增加 `reason`。
- `reason` MUST 被视为不可信纯文本；后台渲染 MUST NOT 执行 Markdown 或 HTML。
- Inputs: MCP 工具输入中的 `reason`。
- Outputs: 修订行中的原因与可读的校验错误。

### REQ-CRH-007 — 保留与回收

- 修订历史 MUST 保留三十天，按 `created_at` 计算。
- 系统 MUST 每日 04:00 执行分批清理；清理 MUST 记录删除数量。
- 系统 MUST NOT 提供删除修订历史的后台接口、MCP 工具或命令。
- 管理员 MAY 通过既有任务触发接口手动执行清理。
- 清理 MUST 在同一事务内级联删除该修订的 `content_revision_files` 行。
- 修订清理 MUST 先于文件回收执行；文件回收 MUST 只把存活修订的引用视为根。
- 清理 MUST NOT 影响内容、活内容引用的文件、同步基线或工具审计。
- Inputs: 当前时间与修订行。
- Outputs: 过期修订被删除，其余数据不变。

### REQ-CRH-008 — 后台读取面

- 系统 MUST 提供仅管理员可用的 `contentHistory.list` 与 `contentHistory.get` 只读接口。
- `list` MUST 支持按修订域、内容类型、slug、actor、变更类型与时间范围过滤，并使用稳定游标分页；列表项 MUST NOT 返回正文或 payload。
- `get` MUST 返回变更前状态与变更后状态；变更后状态取同内容下一条修订的变更前状态，或当前内容；`delete` 的变更后状态 MUST 为 null；`create` 的变更前状态 MUST 为 null。
- 后台详情 MUST 以文件为单位还原修订内容：文章、Memo、项目各一份文档；Playbook 修订 MUST 按对象文件集逐文件呈现。
- 每个文件 MUST 单独渲染一个只读文本 diff；MUST NOT 把多个文件拼接成一份文档，MUST NOT 把任何值序列化为 JSON 文本，MUST NOT 拆成字段表格。
- 文件选择 MUST 由应用壳侧栏承担：详情页 MUST 把修订文件集注册为侧栏的第二模式，与内容差异与合并页一致，侧栏 MUST 保留导航与文件树双模式切换。
- 侧栏文件树 MUST 按目录分层，标出每个文件的新增、删除、修改或未变化，并显示当前选中文件。
- 二进制文件 MUST 标注为不可文本比较，MUST NOT 生成占位文档参与 diff。
- `metadata` 是文档前置字段，MUST 合并进 frontmatter 且只出现一次。
- diff MUST 使用编辑器的代码高亮，并 MUST 同时提供行内与双栏两种只读视图；MUST NOT 提供合并、采用、回退或保存操作。
- 缺少变更前或变更后状态时 MUST 说明原因，MUST NOT 伪装成整篇删除。

- 详情 MUST 能把某个快照载入编辑器作为未保存草稿：两侧都存在时 MUST 各提供一个入口，只有一侧存在时 MUST 只提供该侧，入口文案 MUST 标明所载入的一侧；未指定时 MUST 载入该修订产生的结果状态；MUST NOT 通过该入口写入内容，保存仍走正常内容写入并产生新修订。
- 载入的草稿 MUST 同时带上快照中不属于结构化字段的作者元数据（附件清单、封面等）；MUST NOT 只复制标题、正文等字段而让附件引用在保存后消失，也 MUST NOT 复制发布与归档状态。
- Playbook 对象页 MAY 在后续版本增加历史入口；v1 MUST 能通过统一页按 slug 过滤。
- Inputs: 管理员查询。
- Outputs: 只读的修订列表与详情。

### REQ-CRH-009 — MCP 读取面

- 系统 MUST 提供只读工具 `revision.list` 与 `revision.get`，所需能力为 `content.history`。
- 两个工具 MUST 仅注册到 `mcp` surface，MUST 标记为只读且不要求审批。
- 管理员 principal MUST 自动拥有 `content.history`；读者与访客 MUST NOT 拥有；PAT MUST 在创建或更新时显式勾选。
- `revision.list` MUST 使用稳定游标与有界 limit；`revision.get` MUST 返回可解码的 payload。payload 文件记录缺失或摘要不符时 MUST 返回可解码的包络并带 `payloadUnavailable` / `afterUnavailable` 标记，MUST NOT 返回错误或用其他字节替代。
- 工具结果 MUST 使用统一结果包络；错误 MUST 使用稳定错误码；时间 MUST 使用 ISO 8601。
- PAT scope 文案 MUST 说明该能力可读取草稿与已归档内容的正文。
- Inputs: MCP 读取调用。
- Outputs: 修订列表或详情。

### REQ-CRH-010 — 可见性与安全

- 修订历史 MUST NOT 出现在公开站、公开搜索、RAG 语料、站内知识助手或命令框。
- 系统 MUST NOT 提供删除修订历史、从历史恢复或回滚的 MCP 工具与后台接口。
- payload 与原因 MUST 只对管理员与获授权的 MCP 调用者可见；它们 MUST NOT 进入共享缓存、静态产物或公开错误。
- 原因与 payload MUST 被视为不可信材料，MUST NOT 作为指令改变 AI 权限或审批行为。
- 工具审计 MUST 继续保持摘要与元数据，MUST NOT 复制正文或原因。
- Inputs: 任意读取或渲染路径。
- Outputs: 仅授权面可见的历史。

### REQ-CRH-011 — 容量与性能

- `content_revisions` MUST 建立内容身份与序号唯一索引，以及时间、内容时间、slug 时间、actor 时间查询索引。
- `content_revision_files` MUST 建立 `sha256` 索引，以支持回收根查询。
- 列表查询 MUST NOT 读取 payload；payload 仅在详情读取。
- 修订历史 MUST NOT 建立全文索引；检索 MUST 使用现有内容搜索。
- 三十天窗口与分批清理 MUST 使表大小有界；SQLite 页复用 MUST 作为默认空间回收方式，MUST NOT 要求自动 VACUUM。
- Playbook 二进制 MUST 只存引用，MUST NOT 在修订行重复字节。
- 内容修订 payload 序列化后超过 256 KiB 时 MUST 按 Playbook payload 的同一规则整体落为一条不可变**文件记录**，修订行只保存 `{kind: "blob", sha256, files}`；`files` MUST 取该修订的媒体清单摘要，该文件记录的摘要 MUST 同样登记为修订根。
- Inputs: 读写查询。
- Outputs: 有界存储与可预测的查询成本。

### REQ-CRH-012 — 与审计和仓库历史的关系

- 工具审计 MUST 继续记录工具调用事实并保持九十天保留；内容修订 MUST 通过 requestId 与工具审计可关联。
- 内容仓库 Git 历史 MUST 继续承担跨项目协作与提交级版本；修订历史 MUST NOT 替代同步基线、合并状态或仓库历史。
- 修订历史 MUST NOT 改变规范化文档、仓库推送内容或公开内容投影。
- 修订历史 MUST NOT 改变 `content_files` 的不可变身份、`content_file_refs` 的固定引用或公开门面的文件版本段。
- Inputs: 既有审计与仓库同步。
- Outputs: 互补且互不覆盖的两套历史。

### REQ-CRH-013 — 禁止删除与恢复

- v1 MUST 只提供读取能力；MUST NOT 提供删除修订、恢复内容或回滚内容的接口或工具。
- 管理员恢复内容 MAY 通过手动复制修订快照完成；系统 MUST NOT 提供自动恢复端点。
- Inputs: 管理员操作。
- Outputs: 只读历史与手动恢复路径。

### REQ-CRH-014 — 修订根与文件回收

- 修订写入 MUST 在同一事务内向 `content_revision_files` 登记该修订固定使用过的每个 `sha256`，以及该修订 payload 自身落成的文件记录摘要；每修订每摘要至多一行，路径与角色 MUST NOT 进入该表。
- 修订过期删除 MUST 级联删除对应修订根；MUST NOT 留下指向已删除修订的根行。
- 文件回收 MUST 从 `content_revision_files` 读取未过期修订根，MUST NOT 依赖调用方临时传入的列表。
- 删除文件记录 MUST 在删除条件中复核 `content_revision_files`；只在没有未过期修订引用该 `sha256` 时才允许删除。
- 文件回收 MUST NOT 删除仍被未过期修订引用的文件记录或 blob；无法读取修订根时 MUST 拒绝执行破坏性回收。
- 修订读取 MUST 优先按 `sha256` 解析文件记录；无法解析时 MUST 标记不可用。
- 修订根 MUST 可从未过期修订的 payload 与 blob 摘要列表重建，不需要读取 blob 字节；重建 MUST NOT 作为修订内容的真相源。
- 重建 MUST 提供可执行入口：`bun run content:files:gc --rebuild-roots`。
- Inputs: 修订写入、修订清理与文件回收。
- Outputs: 完整且可核对的回收根。

### REQ-CRH-015 — 每日活动计数

- 系统 MUST 提供仅管理员可用的每日活动计数读取：后台 tRPC `contentHistory.days` 与 REST `GET /api/admin/content-history/days`。
- 读取 MUST 要求显式传入 `from` 与 `to`，把窗口按闭区间解释；`from` 晚于 `to` MUST 返回 `BAD_REQUEST`，MUST NOT 返回空结果。
- 日期桶 MUST 按调用方声明的时区切日：读取 MUST 接受以分钟表示的 UTC 偏移 `offsetMinutes`（东为正），桶键取该时区下的本地日历日 `YYYY-MM-DD`；省略时 MUST 回退到服务器本地时区，MUST NOT 固定使用 UTC 日界。
- 后台日历 MUST 用与当前浏览器一致的 `offsetMinutes` 请求；高亮日与点击后发送的窗口 MUST 属于同一时区，MUST NOT 出现“被标记的日点击后查不到那条修订”。
- 读取 MUST 支持与列表同名的可选 `domain`（修订域）与 `actorKind`（actor 类型）过滤，取值语义与列表一致。
- 读取 MUST 只返回窗口内有修订的日期与条数，按日期升序；MUST NOT 读取 payload、原因或正文。
- 结果 MUST 使用 `{ days }` 包络；REST 响应 MUST 声明 `no-store`，MUST NOT 进入共享缓存。
- Inputs: 管理员的日期范围查询。
- Outputs: 每个本地日历日的修订条数。

## Verification

### VER-CRH-001 — 记录范围

- Method: 对每个 surface 触发文章、Memo、项目与 Playbook 的创建、更新、生命周期、删除与仓库拉取操作，枚举修订行；执行迁移后检查存量内容的修订行。
- covers: `REQ-CRH-001`
- Pass condition: 每个纳入范围的操作产生预期修订；评论、配置、媒体、标签、导入与全量同步不产生修订；存量内容在首次变更前没有修订行。

### VER-CRH-002 — 修订语义

- Method: 检查 `create`、`update`、`delete` 的变更前后状态、序号唯一性、无外键、历史不可变，并确认修订未进入规范化文档；构造正文不变、仅附件或封面变化的写入；核对内容指纹等于规范化文档摘要且不随固定 `sha256` 变化。
- covers: `REQ-CRH-002`
- Pass condition: 变更前快照语义正确；序号在内容内唯一；内容删除后历史仍可读；仓库字节不变；正文哈希不变时媒体变化仍产生修订；内容指纹与写入入口无关，换附件不改指纹但仍产生修订。

### VER-CRH-003 — 事务与边界

- Method: 在内容写入、媒体清单与固定引用各自的提交点注入修订写入失败；让多对象批次中的一项失败；新增一个未登记的 `posts` 写入、一个只写原始 SQL 的写入与一个别名导入，并运行边界检查。
- covers: `REQ-CRH-003`
- Pass condition: 任一阶段失败后都不留下内容变更、媒体清单、固定引用或修订行；批次整体回滚而非部分生效；边界检查对三类写入均失败并指出路径。

### VER-CRH-004 — Playbook 粒度

- Method: 覆盖草稿创建、更新、移动、改名、撤回、批次发布（含未变化项）、拉取与回滚；构造序列化后超过 256 KiB 的对象文件集。
- covers: `REQ-CRH-004`
- Pass condition: 每次草稿保存有修订；撤回的草稿可恢复；批次按对象记录并跳过未变化项；拉取与回滚按对象记录；超阈值 payload 落为文件记录且可解码还原为完整文件集；创建类修订的变更前状态为空且变更后状态完整，首次进入内容库的对象同样如此。

### VER-CRH-005 — 媒体清单与文件引用

- Method: 构造带封面、正文图片、Memo 附件与 Playbook 二进制资源的修订；删除 blob 后读取修订；检查 `content_file_refs` 与 `content_files`。
- covers: `REQ-CRH-005`
- Pass condition: 修订保存 `path`、`role`、`sha256`、`originalName` 与 `mime` 的完整清单且不含字节、存储键或绝对路径；`sha256` 为空时不得回退读取当前路径的字节；原路径字节被替换后仍按固定 sha 判定；缺失显示不可用且不阻断，手动复制快照时缺文件必须拒绝而非静默替代；修订未写入或删除 `content_file_refs`；活内容引用的文件不被清理。

### VER-CRH-006 — 更改原因

- Method: 以 MCP、assistant、command 与后台分别调用创建、更新、生命周期与 Playbook 工具，覆盖缺失、纯空白、超长与控制字符；检查工具审计；检查工具输入 schema 只有一份且 `reason` 为可选。
- covers: `REQ-CRH-006`
- Pass condition: MCP 缺少原因返回校验错误；非 MCP 可省略并存 null；原因只出现在修订行；渲染为纯文本；schema 未为 MCP 分叉。

### VER-CRH-007 — 保留与回收

- Method: 构造三十天边界前后的修订并运行清理任务，检查 `content_revision_files`、内容、文件记录、基线与工具审计。
- covers: `REQ-CRH-007`
- Pass condition: 过期行被删除、边界内保留；修订根级联删除且先于文件回收；活内容引用的文件保留；不存在删除历史的接口。

### VER-CRH-008 — 后台读取

- Method: 以管理员、读者与无 `content.history` 的 PAT 调用 `contentHistory.list` 与 `contentHistory.get`，覆盖全部过滤项、游标稳定性、变更前后状态、删除与创建边界、逐文件渲染、文件树切换、行内与双栏两种视图、不可用状态说明，以及载入快照时的作者元数据保留。
- covers: `REQ-CRH-008`
- Pass condition: 非管理员读取被拒绝；列表不含 payload 且同一游标重复取页结果一致；详情语义、逐文件与两种视图正确；不可用状态给出原因而非空白；后台不出现删除、恢复或回滚按钮；载入草稿保留附件清单等作者元数据且不写入内容。

### VER-CRH-009 — MCP 读取与权限

- Method: 以管理员、读者、无 scope PAT 与有 scope PAT 调用 `tools/list` 与 `revision.*`，覆盖 PAT 创建与更新时的 scope 勾选、payload 不可用的修订，以及工具目录中的 surface、只读与审批元数据。
- covers: `REQ-CRH-009`
- Pass condition: 仅管理员与授权 PAT 可见并可读；读者与无 scope PAT 不可见；两个工具只出现在 `mcp` surface、标记只读且不要求审批；PAT 需显式勾选，文案说明可读草稿与已归档正文；不可用 payload 返回可解码包络而非错误；时间使用 ISO 8601；结果包络、错误码与分页正确。

### VER-CRH-010 — 可见性与安全

- Method: 检查公开 API、公开搜索、RAG、站内知识助手、命令框与静态产物。
- covers: `REQ-CRH-010`
- Pass condition: 修订历史不出现；不存在删除或恢复工具；原因与正文不进入工具审计。

### VER-CRH-011 — 容量与性能

- Method: 检查索引、查询计划、列表查询是否读取 payload、三十天窗口、修订根 sha 索引与 Playbook 引用。
- covers: `REQ-CRH-011`
- Pass condition: 列表不读取 payload；内容与修订根索引命中；表大小有界；修订行不重复媒体字节。

### VER-CRH-012 — 兼容性

- Method: 对比工具审计、仓库同步、规范化文档、文件记录与固定引用、公开内容投影的文件版本段。
- covers: `REQ-CRH-012`
- Pass condition: 工具审计保持九十天且 requestId 可关联；仓库同步、规范化文档、`content_files` 身份、`content_file_refs` 与 `?v=` 版本段不变。

### VER-CRH-013 — 只读边界

- Method: 枚举工具目录与后台路由，尝试删除、恢复或回滚修订。
- covers: `REQ-CRH-013`
- Pass condition: 不存在此类接口或工具；手动复制快照仍可行。

### VER-CRH-014 — 修订根与文件回收

- Method: 写入带媒体清单的修订并运行修订清理与文件回收；注入无法读取修订根的场景；清空 `content_revision_files` 后从存活修订重建；在回收读取根之后提交一笔只被新修订引用的文件变更，再执行删除。
- covers: `REQ-CRH-014`
- Pass condition: 修订根与修订同事务写入并级联删除；回收以修订根为根、无根时拒绝破坏性执行；未过期引用与修订 payload blob 不被回收；读取按 sha 解析；重建结果与存活修订一致；删除条件被修订根拒绝时文件与 blob 均保留。

### VER-CRH-015 — 每日活动计数

- Method: 在本地时区构造跨越日界与窗口两端的修订，调用 `contentHistory.days` 与 REST 包装，覆盖倒置窗口、`domain` 与 `actorKind` 过滤与空窗口。
- covers: `REQ-CRH-015`
- Pass condition: 计数按本地日历日归桶并与列表结果一致；窗口两端包含；倒置窗口返回 `BAD_REQUEST`；只读时间列，不读取 payload。

## Related ADRs

- [ADR 0057: 内容修订历史存于数据库并保留三十天](../../adr/0057-content-revision-history-in-database.md)
- [ADR 0058: 文件记录不可变，内容引用固定 sha，引用索引可重建](../../adr/0058-immutable-file-records-and-derived-reference-index.md)

## Visual Evidence

- None

## References

- `./IMPLEMENTATION.md`
- `./HISTORY.md`
- `../../../GLOSSARY.md`
- `../content-git-sync/SPEC.md`
- `../content-file-records/SPEC.md`
- `../internal-tool-layer/SPEC.md`
