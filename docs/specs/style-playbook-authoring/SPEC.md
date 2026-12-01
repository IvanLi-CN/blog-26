# Style Playbook 源库读写与双向同步

> 状态：草案。需求边界已锁定；实现顺序、迁移步骤和验证证据按后续 IMPLEMENTATION/HISTORY 演进，后续阶段不得缩减本 SPEC 的功能范围。
> 边界：本主题拥有源库读取、公开投影、Playbook 版本、统一 action service、写回、对象状态与审计；管理员内容同步页的跨来源视图、检查调度和记录由 [Style Playbook 集成](../style-playbook-integration/SPEC.md) 拥有。

## Context and Scope

- Context: console 目前只消费上游生成的 `public/playbook/{manifest,catalog,search-documents}.json`。这些文件是源库的规范化公开导出，经过可见性过滤、内部字段剔除、派生字段计算和章节拆分，不能反推原始 Markdown。静态站已废弃但仍随产品发布构建；公开导出只作为静态站历史输入，不再是动态服务的实时读取入口。
- 目标: console 直接读取 Style Playbook 源库，自己生成公开投影和搜索投影；管理员与 Agent 可以通过统一 action service 对 Topic、项目实践、Policy Skill 及其资源执行完整内容操作，并把变更直接提交回源库。
- In scope: 源库读取与身份、公开投影生成、版本采用与恢复、Topic/项目/Policy 的 CRUD 与 move、frontmatter 元数据、文本与二进制资源、草稿与发布、直接提交、三方合并与冲突、私有内容、MCP 契约、审计与状态机、迁移。
- Out of scope: 静态站发布（已废弃但仍随产品发布构建，不构成一致性门禁）；上游自己的 library site；文章/Memo 的内容仓库同步；搜索相关性算法与 RAG 模型质量；上游 Rust/Python 生成器的实现。

## Terms and Interfaces

领域术语以 [GLOSSARY.md](../../../GLOSSARY.md) 为准。关键术语：

- **源库**: 上游仓库签入的 Markdown/JSON 真源，是 console 读取、编辑和推送的对象。
- **源库快照**: 在单一来源修订上读取的完整 canonical 源库文件集合，包含公开与私有对象，不含上游生成物。
- **公开投影**: 博客从源库快照派生的公开目录、正文、公开资源与搜索文档；它是动态 console 的公开读模型，不是静态站产物。
- **来源修订**: 配置 ref 解析出的 commit SHA。
- **Playbook 编辑基线**: 某个对象在起草时作为起点的已采用版本源文件字节与身份；它是发布三方合并的共同祖先。
- **Playbook 发布批次**: 一次 publish 提交的一个或多个内容对象及其资源；同一 commit、同一批次 ID，任一对象校验或基线失败则整批不提交。
- **源库推送**: 将草稿批次直接提交到源库；一次推送对应一个 Playbook 发布批次。
- **Playbook 版本**: 为公开阅读、公共搜索、RAG 和管理员查询原子切换的完整源库快照及其公开投影，保留 current 与 previous 两份，并附带来源修订、源库身份与公开投影身份；公开面只使用公开投影，管理员查询可使用完整快照。它不是对象级同步基线，也不是静态构建快照。

### Reuse boundaries

- 编辑侧复用 [内容库与内容仓库双向同步](../content-git-sync/SPEC.md) 的原语：`REQ-CGS-002` 的 Git Data API、`REQ-CGS-004` 的同步基线、`REQ-CGS-005` 的差异状态、`REQ-CGS-006` 的推送计划、`REQ-CGS-008` 的三方合并、`REQ-CGS-012` 的串行租约和 `REQ-CGS-016`/`017` 的失败与恢复。本主题只定义 Playbook 对象到这些原语的映射。
- 读取检查同样复用 `REQ-CGS-002` 的 `resolveHead`、tree/blob 读取与 blob SHA 比较；`current`/`stale` 是发布状态，不是第二套文档比较。Playbook 只额外提供公开投影生成与原子发布。
- 发布身份由源库 commit/tree 与派生投影 hash 组成；它用于决定是否重新发布，不替代 `REQ-CGS-005` 的对象差异状态。

### Source layout

| 对象 | canonical 路径 | 说明 |
| --- | --- | --- |
| Topic | `skills/style-playbook/references/topics/<slug>/TOPIC.md` | 正文、frontmatter、路由与关系 |
| Topic 资源 | `skills/style-playbook/references/topics/<slug>/assets/**` | 文本/二进制模板 |
| 项目实践 | `skills/style-playbook/references/projects/<slug>.md` | 项目快照正文 |
| 项目记录 | `skills/style-playbook/references/data/projects/<slug>.json` | 可见性、stack、tags fallback |
| Policy Skill | `skills/policies/<slug>/SKILL.md` | 指令正文与 frontmatter |
| Policy 资源 | `skills/policies/<slug>/assets/**` | 公开资源文件 |
| Topic 生成物 | `skills/style-playbook/references/data/topics/<slug>.json` | tag report，上游生成 |
| 项目生成物 | `skills/style-playbook/references/data/fingerprints/<slug>.json` | fingerprint，上游生成 |
| 全局生成物 | `sync/group-fingerprints.json`、`sync/upgrade-graph.json`、`config/style-playbook-groups.yaml`、`skills/style-*/` | group Skill 与升级图，上游生成 |

### Action surface

| Action | 作用 |
| --- | --- |
| `list` / `get` | 列出/读取内容对象及资源 |
| `create` | 创建 Topic、项目实践或 Policy Skill |
| `update` | 修改正文、frontmatter 或项目记录 |
| `delete` | 删除对象；引用未清理时返回 blockers |
| `move` | 改名/移动对象及其资源 |
| `list_resources` / `read_resource` / `write_resource` / `delete_resource` | 枚举与读写资源文件 |
| `publish` | 校验并以一个发布批次直接提交一个或多个内容对象到源库 |
| `status` | 查询草稿、推送、采用与冲突状态 |

### Configuration and boundaries

| 边界 | 形态 |
| --- | --- |
| 源仓库 | 现有 `STYLE_PLAYBOOK_GITHUB_REPOSITORY`，默认 `IvanLi-CN/style-playbook-skills` |
| 读取 ref | 现有 `STYLE_PLAYBOOK_GITHUB_REF`，默认 `main` |
| 读取凭据 | 现有 `STYLE_PLAYBOOK_GITHUB_TOKEN`，`Contents: read` |
| 写回凭据 | `STYLE_PLAYBOOK_GITHUB_WRITE_TOKEN`，`Contents: write`；缺失时只读 |
| 写回目标 | 必须是分支 ref；commit/tag ref 不可写 |
| 运行时读取 | 管理端只读请求只读数据库已采用的 Playbook 版本，不访问 GitHub；写操作以已采用版本为草稿基线，仅 `publish` 的发布前基线校验读取源库；内容同步检查与对象级生成物读取按各自路径读取上游 |
| 静态站 | 已废弃但仍随产品发布构建；公开导出只作为历史输入，不参与读取、预览或一致性门禁 |

## Requirements

### REQ-PBA-001 — 源库是动态读取的唯一来源

- Console 的 Playbook 读取 MUST 以配置源库在单一来源修订上的 canonical 文件为准；默认 `source` 模式 MUST NOT 在运行时读取 `public/playbook/catalog.json` 或 `search-documents.json`。迁移期 `STYLE_PLAYBOOK_SOURCE_MODE=legacy` 例外只保留读取固定公开导出的既有路径，见 `REQ-PBA-017`；两种模式 MUST NOT 同时作为长期内容来源。
- 源库读取 MUST 限定在固定前缀：`skills/style-playbook/references/topics/`、`skills/style-playbook/references/projects/`、`skills/style-playbook/references/data/projects/`、`skills/policies/`；对象级生成物按下一段规则读取。MUST NOT 扫描仓库根目录或任意路径。
- `skills/style-playbook/references/data/topics/<slug>.json` 与 `skills/style-playbook/references/data/fingerprints/<slug>.json` MUST 只按对象身份从同一 commit 的 tree 解析，用于 delete/move 与 stale 检查，不进入源库快照、公开投影或内容版本身份。
- 源库读取 MUST 使用 GitHub API（解析 ref、递归 tree、按 blob 读取）；MUST NOT 依赖工作树 clone、`git` 可执行文件或静态站产物。
- 源库快照 MUST 同时包含公开与私有对象；公开边界只在公开投影层应用。

### REQ-PBA-002 — 源库快照身份

- 每个源文件 MUST 保存仓库相对路径、blob SHA、内容 hash、字节内容和来源 commit。
- 对象身份 MUST 为 `kind + slug + canonical path`；路径与 frontmatter `slug` 不一致时 MUST 拒绝候选。
- 每个内容对象 MUST 有源文件 hash；进入公开投影的对象还必须同时有派生公开投影 hash。源文件 hash 用于编辑基线与变更检测；派生 hash 用于版本采用、状态比较和公开 RAG 绑定。
- 内容版本身份 MUST 覆盖同一 commit 上的完整 canonical 源库文件集合（不含对象级生成物）与公开投影；MUST NOT 混合多个 commit 的文件。
- commit 未变化时 MUST 复用缓存；commit 变化时 MUST 先比较 tree/blob SHA，只读取变化的文件。
- 读取、hash 和投影 MUST 确定性；同一源库快照 MUST 生成相同的公开投影（排除 `generated_at` 等显式时间字段）。

### REQ-PBA-003 — 公开投影

- 博客 MUST 从源库快照生成与现有公开读取契约兼容的目录、详情、章节、关系、Policy Skill 和公开资源投影。
- 公开投影 MUST 应用可见性规则：`catalog_visibility=public` 的 Topic/项目才进入公开目录；`source_visibility=private` 的项目只输出 `source: private`；非公开 Policy 不进入公开目录。
- 公开投影 MUST 过滤内部字段、私有 source URL、凭据和内部维护数据；MUST 复用现有 strict schema 与隐私检查的等价规则。
- 派生字段 MUST 与上游一致或可证明等价：项目名/描述、tags、Topic H1 标题、categories、`related_projects` 名称、`project_count`、项目 stack、创建/更新时间、重复项目名消歧。Topic 标题 MUST 来自 H1 的纯文本化结果；frontmatter 中未定义的字段不参与投影。
- 章节 MUST 从 Markdown 的 `#` 标题、preamble 和 `##` 章节派生；anchor MUST 稳定且唯一；代码块中的 `##` MUST NOT 被当作章节。
- 公开投影 MUST 包含与目录一致的完整搜索文档，覆盖页面、章节、Policy 指令和公开资源正文；资源命中 MUST 归属于所属 Policy Skill。
- 无效 slug、重复 slug、非法路径、悬空关系、重复 anchor、未通过隐私检查的对象 MUST 使候选无效，不得部分发布。

### REQ-PBA-004 — 版本采用与恢复

- 数据库 MUST 保留 `current` 与 `previous` 两份完整 Playbook 版本；Playbook 版本 MUST 包含完整源库快照、派生公开投影、派生管理员投影和搜索投影，并附带源库身份与公开投影身份。公开阅读、公共搜索和公开 RAG 只使用公开投影；管理员查询、管理员搜索与管理员 RAG 使用同版管理员投影，需要原文时读取同版完整源库快照。管理员投影是完整快照的确定性派生读模型，包含公开与私有对象、完整关系与 tags，但不进入版本身份。
- 候选通过读取、解析、可见性、隐私和 schema 校验后 MUST 在一个原子点切换内容与词法搜索投影。
- 源库读取失败、解析失败、候选无效或公开边界不满足时 MUST 保留 current；MUST NOT 回退到公开导出，MUST NOT 以空目录或空搜索冒充成功。
- 生产运行时 MUST NOT 使用公开导出或镜像 seed 作为回退。首次启动没有 current 时 MUST 等待源库读取成功；源库不可用时 Playbook 报告不可用，但 MUST NOT 阻止 console 其他功能启动。
- 相同来源修订与相同内容版本身份的检查 MUST 不重建内容；不同 commit 但完整源库快照 hash 相同 MUST 只更新来源修订与检查时间。
- 公开投影相同但完整源库快照变化（例如仅私有对象改动）MUST 推进 Playbook 版本并更新管理员索引；公开投影及其缓存可以复用，公共阅读/搜索不需要重建。
- previous MUST 仅供管理员读取与受控恢复；普通请求 MUST NOT 自动选择更旧版本。
- 首次从公开导出迁移到源库快照时，MUST 允许一次全量采用和 RAG 重建；旧版本 MUST 保留为 previous。

### REQ-PBA-005 — 统一 action service

- 系统 MUST 为 Topic、项目实践、Policy Skill 提供 `list/get/create/update/delete/move`，为资源提供 `list_resources/read_resource/write_resource/delete_resource`，并提供 `publish/status`。
- 管理端 UI 与 MCP MUST 使用同一 action service、同一校验、同一草稿、同一基线和同一提交语义；MUST NOT 出现只对某一个入口生效的旁路。
- 每个对象的写操作 MUST 通过各自的 `baseHash`/`baseCommit` 做乐观并发；任一基线不匹配时 MUST 返回冲突，不得静默覆盖。
- 一次 `publish` MUST 提交一个发布批次，包含一个或多个内容对象及其资源；同一批次的所有变更 MUST 在一个 commit 中全有或全无。`move` 是一个对象的原子多文件提交，可以作为批次大小为 1 的特例。
- 每个写 action MUST 返回对象身份、每个对象的 base/commit/状态和可操作的错误信息；发布批次还必须返回批次 ID。

### REQ-PBA-006 — 创建对象

- 创建 Topic MUST 要求 `slug`、`catalog_visibility`、`catalog_categories`、`related_projects`、`routing`（至少一个 group 与 match）和正文；slug MUST 通过路径校验且不得已存在。Topic 标题由正文 H1 提供；不得要求未定义的 frontmatter 字段。
- 创建项目实践 MUST 要求 `slug`、项目名、`source`、`catalog_visibility`、`source_visibility` 和 snapshot 正文；系统 MUST 同时生成 `data/projects/<slug>.json` 记录，stack/tags 可后续补充。
- 创建 Policy Skill MUST 要求 `slug`、`name`、`description`、`primary_topic`、`visibility` 和指令正文；`policy_dependencies` 可选但必须引用已存在且可见的 Policy。
- 创建草稿 MUST 保存对象源文件、资源目录（如有）和必要记录文件的变更；发布时这些文件 MUST 与该对象同属一个发布批次；MUST NOT 覆盖已存在路径。
- 新建对象 MUST 在下一份公开投影中按其可见性出现；私有对象 MUST NOT 进入公开投影。

### REQ-PBA-007 — 删除对象

- 删除 MUST 先检查引用；存在阻塞引用时 MUST 返回 blockers 并拒绝删除，MUST NOT 级联删除。
- Topic 的阻塞引用 MUST 至少包括：Policy 的 `primary_topic` 和其他显式关系。项目正文 `## Taxonomy` 的 `- Tags:` 暂时只用于项目展示标签派生，不是 Topic 引用，也不参与阻塞。
- 项目的阻塞引用 MUST 至少包括：Topic 的 `related_projects`。
- Policy 的阻塞引用 MUST 至少包括：其他 Policy 的 `policy_dependencies`。
- 删除成功时 MUST 在同一个 commit 中删除 canonical 文件、对象资源，以及仅属于该对象的签入生成物（Topic tag report、项目 fingerprint）；MUST NOT 删除全局 group 生成物。
- 删除后 MUST 记录审计；对象 MUST 在下一份公开投影中消失，旧 URL 不再返回内容。

### REQ-PBA-008 — 改名与移动

- `move` MUST 在同一个 commit 中完成：移动目录/文件、修改 `slug`、修改资源相对路径。
- `move` MUST 更新所有源库引用：Policy `primary_topic`、Topic `related_projects`、Policy `policy_dependencies`，以及同一对象 frontmatter 中的 slug 引用。
- Topic 的 tag report、项目的 fingerprint MUST 随路径移动；全局生成物不重写。
- 对象身份 MUST 保持 `kind + slug`；移动后旧身份进入 `deleted`，审计 MUST 记录新旧身份关联。
- 移动 MUST 采用与 create/delete 相同的校验；引用无法自动更新时 MUST 拒绝并返回 blockers。

### REQ-PBA-009 — 元数据与上游生成物

- 可编辑 frontmatter MUST 覆盖现有维护字段：`status`、`confidence`、`last_verified`、`evidence_window`、`primary_projects`、`language`、`evidence_policy`、`catalog_categories`、`routing`、`catalog_visibility`、`related_projects`。
- Policy Skill 的 `visibility`、`primary_topic`、`policy_dependencies` MUST 可编辑；`visibility` 的 public/private 切换按 `REQ-PBA-010` 在下一次采用后生效。
- 项目记录 MUST 可编辑：`project`、`description`、`source`、`catalog_visibility`、`source_visibility`、`stack`、`insights.tags`；`slug`、`snapshot_doc`、`fingerprint_doc` 由系统维护。
- 元数据编辑 MUST 保留未修改的键和值；允许对修改后的键使用规范 YAML 表示。正文编辑 MUST 只替换目标章节/区域，未修改部分字节保持不变。
- 博客 MUST NOT 重新生成上游生成物（tag report、fingerprints、group fingerprints、group Skill、upgrade graph）；这些文件允许在写回后暂时 stale，直到上游工具重跑。
- 公开投影 MUST 只使用 canonical 源文件与项目记录，不依赖 stale 的上游生成物。
- 修改 `catalog_visibility` 或 `source_visibility` MUST 在下一份公开投影生效；私有 URL 与内部字段 MUST 继续被过滤。

### REQ-PBA-010 — 私有内容

- 管理员 MUST 能 list/get/create/update/delete/move 私有 Topic、私有项目和私有 Policy；公开投影 MUST 继续过滤它们。
- 公共搜索、公开资源与 RAG MUST 只索引公开投影；管理员搜索 MUST 默认包含私有对象，并可用 `visibility=public` 模拟非管理员范围。结果 MUST 明确标记实际可见范围。
- 私有项目 MUST 只输出 `source: private`；私有 source URL MUST NOT 出现在公开投影、HTML、JSON、搜索或日志中。
- 将对象从 public 改为 private 或反向修改 MUST 走同一校验与发布流程；切换在下一次采用后生效。

### REQ-PBA-011 — 草稿与发布

- 每个对象 MUST 有且只有一条当前草稿；草稿 MUST 保存源文件文本、资源变更、base hash、base commit 和状态。
- 草稿 MUST 只对管理员与管理员 MCP 可见；MUST NOT 进入公开投影、公共搜索或 RAG。
- 保存草稿 MUST NOT 自动提交；`publish` MUST 显式触发校验与直接提交。
- `publish` 成功时批次内每个对象状态 MUST 为 `pushed`；下一份源库快照发布后 MUST 按 hash 对账，内容一致时转为 `adopted` 并清理草稿。
- 同一对象同一时间 MUST 只允许一个 active publish；并发批次由任一对象 base hash 不匹配时整批拒绝。
- MCP MAY 以 `publish=true` 直接发布，但 MUST 走同一草稿、校验和提交路径。

### REQ-PBA-012 — 直接提交与冲突

- 写回 MUST 使用 `REQ-CGS-002` 的 Git Data API，直接把 commit 写到配置分支；MUST NOT 创建 PR。
- 提交、ref 更新、重试与冲突 MUST 遵循 `REQ-CGS-006`/`016`；一次发布可以包含一个或多个对象的完整变更，同一批次的所有文件 MUST 在一个 commit 中全有或全无；move 原子提交该对象的所有受影响文件。
- commit message MUST 包含批次 ID、对象身份、每个对象的 base hash、任务 ID 和来源；不得包含凭据或不相关正文。
- 分支保护、权限不足或 ref 不可写时 MUST 返回可读错误，不得假装成功。
- 三方合并 MUST 复用 `REQ-CGS-008`；基线为每个对象起草时的 Playbook 编辑基线，远端为发布前基线校验读取的源库内容；任一对象无法自动合并时 MUST 整批进入冲突界面，由管理员裁决。
- 远端删除、本地新增、slug 重命名等边界场景 MUST 有明确状态与处理入口，不得静默丢弃。

### REQ-PBA-013 — 校验与失败语义

- 写入前与采用前 MUST 执行同一套校验：路径、frontmatter、slug、关系、可见性、隐私、anchor、资源大小与 MIME、重复身份。
- 校验失败 MUST NOT 提交、MUST NOT 采用，并 MUST 返回具体文件与原因。
- 公开投影 MUST 通过现有 strict schema；隐私检查失败 MUST fail closed。
- 提交成功但上游 CI 失败时，博客 MUST NOT 回滚 commit；对象状态 MUST 标记为 `upstream-failed` 并保留错误详情供管理员处理。
- source 读取、tree 读取或 blob 读取中断 MUST 保留 current；不得使用部分文件生成候选。

### REQ-PBA-014 — MCP 契约

- MCP MUST 暴露与 action surface 对应的工具：`playbook_list`、`playbook_get`、`playbook_create`、`playbook_update`、`playbook_delete`、`playbook_move`、`playbook_list_resources`、`playbook_read_resource`、`playbook_write_resource`、`playbook_delete_resource`、`playbook_publish`、`playbook_status`。
- MCP MUST 复用管理端认证与管理员 scope；MUST NOT 提供独立的写入路径或绕过校验。
- 工具输入 MUST 使用 `kind + slug`、每个对象的 `baseHash`/`baseCommit`、结构化字段和 `source` 原文；`playbook_publish` MUST 接受一个 `objects` 数组，单对象发布是该数组长度为 1 的特例。资源操作 MUST 使用对象身份与相对路径。
- 工具输出 MUST 包含批次 ID、每个对象身份、状态、base、commit、hash 和可操作错误；冲突与校验失败 MUST 可区分。
- `playbook_publish` 的每个对象条目 MUST 接受可选的 `resolutions`（`conflictId` + `local|remote`），使 MCP 与管理员 REST 一样能在重发时显式裁决三方合并冲突；未提供裁决的冲突 MUST 保持批次冲突并保留草稿。

### REQ-PBA-015 — 审计与任务状态

- 系统 MUST 持久记录每个 action：批次 ID、actor、来源（admin/MCP）、对象、动作、base hash、commit、结果、错误、开始/结束时间。
- 批次 MUST 持久记录整体状态与逐对象状态；任一对象失败时不得出现部分提交，但审计仍保留每个对象的校验或冲突结果。
- 对象状态 MUST 至少覆盖：`draft`、`validating`、`pushing`、`pushed`、`adopted`、`conflict`、`upstream-failed`、`superseded`、`deleted`。
- 下一次源库快照发布后 MUST 按对象 hash 对账：一致 → `adopted`；远端有新改动 → `superseded` 或 `conflict`；远端删除 → `deleted`。
- 管理员 MUST 能查看对象的当前状态、最近一次推送、最近一次采用和失败详情；MCP MUST 能查询同一状态。
- 审计记录 MUST NOT 包含凭据或无关正文；保留策略由实现定义，但不得以日志行数替代持久状态。

### REQ-PBA-016 — 搜索与 RAG 绑定

- 公共搜索与 RAG MUST 使用当前已采用 Playbook 版本的公开投影；管理员搜索 MUST 默认使用同版完整源库快照，并支持 `visibility=all|public`；MUST NOT 混用不同源库修订或不同公开投影的内容。
- 搜索文档 MUST 覆盖 Topic、项目实践、Policy 指令和公开资源正文；资源命中 MUST 归入所属对象并带有有效文件定位。
- 搜索索引 MUST 为每个对象记录可见性；公开搜索只返回公开投影，管理员 `visibility=all` 可返回同一版本的私有对象，`visibility=public` 用于模拟非管理员。私有对象没有公开路由，其结果定位 MUST 指向管理员工作区，而不是会 404 的公开 URL。
- 新版本采用后 MUST 触发相应 RAG 更新；公开投影未变化时公共 RAG 可以复用，管理员索引仍需更新；RAG 失败或未完成 MUST NOT 阻止内容采用与关键词搜索。
- RAG 索引 MUST 标记对象可见性；公共检索只读公开投影，管理员 `visibility=all` 可读同版完整源库快照。
- 旧搜索 URL 携带的版本字段 MUST 继续兼容接收并忽略，实际版本由当前版本决定。

### REQ-PBA-017 — 迁移与退役

- 现有 catalog 内容 MUST 在新 Playbook 版本首次采用前保持可读；首次采用后旧版本 MUST 作为 previous 保留。
- `source` 模式 MUST NOT 再读取公开导出；`legacy` 只作为一次性迁移开关，切换完成后其运行时读取路径 MUST 被删除，而不是长期双读；静态站构建路径可以继续使用公开导出。
- 允许一次临时 feature flag 控制切换；flag MUST NOT 成为长期双来源配置。
- 静态站废弃但仍随产品发布构建，MUST NOT 阻塞本主题；公开导出只作为静态站历史输入，静态发布契约可以独立保留或移除。
- 迁移 MUST 记录来源修订、源库快照 hash、公开投影 hash、采用时间和任务 ID。

### REQ-PBA-018 — 资源文件

- 系统 MUST 支持对象资源的 list/read/write/delete；资源路径 MUST 是对象目录内的安全相对路径，拒绝越界、绝对路径、控制字符和路径穿越。
- 文本资源 MUST 以原文保存和编辑；二进制资源 MUST 复用媒体存储的 blob 身份与大小校验，不得以 base64 文本混入 Markdown。
- 资源写入 MUST 与对象发布在同一个 commit 中完成；删除对象 MUST 同时删除其资源。
- 公共资源 MUST 只来自公开对象；私有对象资源 MUST NOT 出现在公开页面、公开 API 或搜索结果中。
- 资源大小、数量与 MIME MUST 有明确上限；超限 MUST 拒绝并指出文件。

### REQ-PBA-019 — 管理端工作区

- 管理端 MUST 提供统一的 `/admin/playbook` 工作区：对象树（Topic / 项目 / Policy）、源文件编辑器、元数据与资源面板、diff/冲突面板、草稿与发布状态。
- 旧只读 `browse` API 与页面 MUST 已并入该工作区并移除，MUST NOT 维护第二套独立只读入口；`/api/admin/playbook` 仅保留 `objects`、`publish`、`status` 与历史 `supplement` 接收端。
- 对象树 MUST 同时展示公开与私有对象，并明确标记可见范围；公开预览 MUST 使用当前已采用版本的公开投影，管理员私有预览可使用同版完整快照，草稿预览只对管理员可见。
- 对象树、详情、预览与只读资源 MUST 来自当前已采用版本（完整源库快照与同版公开/管理员投影），MUST NOT 在请求内实时读取配置源库。
- 对象树、详情与只读资源在该版本不存在或没有完整源库快照时 MUST 返回明确的不可用错误（`unavailable`）；JSON 响应使用 HTTP 503，SSE 响应按 `REQ-PBA-020` 以 HTTP 200 的 `error` 事件携带该 code。MUST NOT 回退源库、返回空目录或用旧版本冒充成功。`status` MUST 保持 HTTP 200，以 `adopted: null` 与 `drift.state: "unknown"` 表示尚未采用版本。
- 上游漂移 MUST 可见：状态响应 MUST 携带已采用身份与最近一次显式检查观测到的候选修订；漂移 MUST NOT 改变已采用内容。
- 编辑器 MUST 以源文件文本为主视图；结构化表单 MUST 只修改对应字段，不得隐式重写未修改区域。
- 工作区 MUST 支持选择多个对象组成一个发布批次；发布、冲突、失败和 `upstream-failed` 状态 MUST 可操作，并链接到对应批次、commit、base 和对象身份。
- 工作区的编辑壳、标签、未保存保护与保存流水线由 [管理端共享文档工作区](../admin-document-workspace/SPEC.md) 拥有；本节继续拥有 Playbook 的对象树、源文件主视图、面板内容与批次语义。

### REQ-PBA-020 — 慢速源库读取的流式进度

- 管理端 `/api/admin/playbook/*` 的所有 action MUST 在请求声明 `Accept: text/event-stream` 时以 SSE 响应；流 MUST 以 `progress`（`phase: revision`）开始，需要读取源库的 action 在读取开始前继续报告阶段，读取期间 MUST 持续发送心跳，使中间代理不把连接判定为空闲。
- 需要读取源库的流 MUST 报告读取阶段（`revision`、`tree`、`files`、`parse`）；`files` 与 `parse` MUST 携带已完成/总数，总数未知的阶段 MUST 只报告阶段。
- 成功 MUST 以 `result` 事件结束；action 返回非 2xx 的失败 MUST 以携带既有 action error code 的 `error` 事件结束。`publish`/`status` 的批次级失败沿用既有 200 响应体契约，以 `result` 事件携带批次状态与错误码。SSE 响应的 HTTP 状态固定为 200，消费方 MUST 读取事件体而不是依赖状态码。
- 流式响应头 MUST 禁止中间层缓存与转换（`cache-control: no-store, no-transform`、`x-accel-buffering: no`）。
- 未声明 SSE 的调用者 MUST 继续收到已有的 JSON 响应与状态码；MUST NOT 引入查询参数开关或第二套响应契约。
- 客户端取消 MUST 中止进行中的上游读取，MUST NOT 留下悬挂任务或继续进行的源库读取；不读取源库的只读 action MAY 直接以 `result` 结束。`publish` 在读取阶段被取消时，批次以失败状态保留用于审计。同一 commit 的并发读取 MUST 合并为一次 canonical 读取并共享进度，最后一个订阅者取消后 MUST 停止读取。
- 只读浏览不读取源库：首个 `progress` 后 MAY 直接发送 `result`，不产生阶段进度；需要源库读取的 action 命中进程内缓存时 MAY 直接发送 `result`，MUST NOT 因流式改造增加等待。
- 管理端工作区 MUST 在等待结构内报告当前阶段与（已知时的）已完成/总数，遵循 [UX.md](../../../UX.md#等待与加载)；MUST NOT 新增浮层通知。

## Verification

### VER-PBA-001

- Method: 在固定上游 commit 上读取四个前缀及对象级生成物，核对 tree 枚举、blob 读取、缓存复用和路径边界；检查运行时不发起 catalog/search 请求。
- covers: `REQ-PBA-001`
- Pass condition: canonical 源库快照完整且不混合 commit；对象级生成物只在 delete/move/stale 检查中读取，不进入快照与公开投影；`source` 模式无公开导出读取，`legacy` 仅经显式开关保留既有导出路径；越界路径被拒绝。

### VER-PBA-002

- Method: 对同一 commit 重复读取、改变单个文件、改变 commit 但内容不变、路径与 slug 不一致等样例比较 hash 与缓存行为。
- covers: `REQ-PBA-002`
- Pass condition: 源文件 hash 与投影 hash 稳定；未变化不重读；身份冲突被拒绝。

### VER-PBA-003

- Method: 使用包含公开/私有项目、Topic、Policy、嵌套 routing、代码块中的 `##`、重复 anchor、私有 URL 的 fixtures 生成公开投影并与上游 catalog 对照。
- covers: `REQ-PBA-003`
- Pass condition: 公开对象、派生字段、章节和搜索文档完整；私有对象与内部字段不出现；非法候选被拒绝。

### VER-PBA-004

- Method: 模拟读取失败、解析失败、隐私失败、首次启动无 current、首次采用、相同内容新 commit、previous 迁移。
- covers: `REQ-PBA-004`
- Pass condition: 失败保留 current；没有 current 时等待源库读取，不使用 seed 或公开导出；成功原子切换；相同内容只更新来源；previous 仅管理员可读。

### VER-PBA-005

- Method: 对每种对象执行全部 action，分别经管理端与 MCP 调用单对象和多对象发布批次；比较批次 ID、逐对象状态、commit 和错误。
- covers: `REQ-PBA-005`
- Pass condition: 两个入口行为一致；无旁路；批次在一个 commit 中全有或全无，逐对象 base 与状态可核对。

### VER-PBA-006

- Method: 用完整、缺字段、重复 slug、非法 routing、已存在路径的创建样例检查提交与公开投影。
- covers: `REQ-PBA-006`
- Pass condition: 必填字段缺失被拒绝；成功创建在一个 commit 内；新对象按可见性出现。

### VER-PBA-007

- Method: 构造 Topic 被 Policy/项目引用、项目被 Topic 引用、Policy 被依赖的删除样例。
- covers: `REQ-PBA-007`
- Pass condition: 有引用时返回 blockers 且不删除；无引用时 canonical 与对象生成物同时删除。

### VER-PBA-008

- Method: 对 Topic、项目、Policy 分别执行 move，检查路径、slug、引用、生成物移动和旧身份。
- covers: `REQ-PBA-008`
- Pass condition: 一次 commit 完成所有变更；引用全部更新；旧 URL 不再可用；审计记录新旧身份。

### VER-PBA-009

- Method: 修改每个 frontmatter/record 字段，比较未修改键值字节、公开投影和上游生成物。
- covers: `REQ-PBA-009`
- Pass condition: 未修改内容不变；公开投影使用 canonical 值；生成物 stale 不影响博客读取。

### VER-PBA-010

- Method: 对私有对象执行 CRUD，检查公开 HTML/JSON/搜索/资源；执行 public↔private 切换。
- covers: `REQ-PBA-010`
- Pass condition: 管理员可操作私有对象；公开面完全过滤；切换在下一份版本生效。

### VER-PBA-011

- Method: 保存草稿、关闭页面、并发发布、批次内单对象冲突、采用对账。
- covers: `REQ-PBA-011`
- Pass condition: 草稿持久且不公开；同一对象只有一个 active publish；任一对象冲突时整批拒绝；采用后草稿清理或转冲突。

### VER-PBA-012

- Method: 模拟 ref 前进、分支保护拒绝、双方改同一区域、远端删除、多对象批次与 move 多文件提交。
- covers: `REQ-PBA-012`
- Pass condition: 直接提交成功/失败语义正确；批次在一个 commit 中全有或全无；冲突保留草稿；无 PR 依赖。

### VER-PBA-013

- Method: 对每类校验注入失败，检查提交前与采用前行为，以及上游 CI 失败标记。
- covers: `REQ-PBA-013`
- Pass condition: 无效内容不提交/不采用；错误定位到文件；上游失败标记 `upstream-failed`。

### VER-PBA-014

- Method: 对每个 MCP 工具执行成功、校验失败、冲突、未授权样例，以及单对象和多对象 `playbook_publish`。
- covers: `REQ-PBA-014`
- Pass condition: 工具语义与管理端一致；`playbook_list_resources` 可枚举资源；管理员 scope 生效；无绕路。

### VER-PBA-015

- Method: 执行完整 action 序列并重启，检查批次与逐对象状态、审计、对账和并发。
- covers: `REQ-PBA-015`
- Pass condition: 批次与对象状态可恢复；审计完整；并发批次只有一个成功。

### VER-PBA-016

- Method: 在公开/私有对象和资源上以 `visibility=all|public` 执行搜索与 RAG，切换 Playbook 版本后检查绑定。
- covers: `REQ-PBA-016`
- Pass condition: 非管理员强制公开；管理员默认 all 且可用 public 模拟；搜索与 RAG 绑定同一版本；公共结果不泄漏私有对象；私有命中给出管理员工作区定位而非公开路由。

### VER-PBA-017

- Method: 从现有 catalog 内容迁移到首次源库 Playbook 版本，检查旧版本、previous、RAG 重建和公开导出代码移除。
- covers: `REQ-PBA-017`
- Pass condition: 迁移无内容丢失；只保留一次切换 flag；运行时不再读取公开导出。

### VER-PBA-018

- Method: 对文本/二进制资源执行 list/read/write/delete、路径越界、大小超限、私有对象资源检查。
- covers: `REQ-PBA-018`
- Pass condition: 资源与对象同 commit；安全路径生效；公开面不含私有资源。

### VER-PBA-019

- Method: 在 1280、393 和 320px、明暗主题下检查统一工作区的对象树、编辑、元数据、资源、diff、冲突、单/多对象发布批次与状态；核对公开预览与草稿可见性；在源库不可达与凭据缺失时检查已采用版本的对象树、详情与预览；比较同版本下管理端公共预览与公开 API；用持久化的同步任务记录注入上游候选修订，检查漂移展示。
- covers: `REQ-PBA-019`
- Pass condition: 所有对象可定位和编辑；私有/公开范围清晰；草稿不进入公开预览；批次可组织且状态可操作；源库不可用时浏览仍可用；无已采用版本时得到明确不可用；漂移可见且不改变已采用内容；无横向溢出。

### VER-PBA-020

- Method: 用 SSE 与 JSON 调用只读浏览 action（`list`、`get`、`preview`、`status`）与需要源库读取的 `publish`，检查响应头；对后者注入读取失败、客户端中止与并发冷请求。
- covers: `REQ-PBA-020`
- Pass condition: 对 `publish`，SSE 首字节立即到达且心跳持续，进度含阶段与总量；只读浏览以 `progress`（`revision`）开始后直接得到 `result`，不出现阶段进度；失败得到结构化 `error`，不是网关错误；`cache-control` 包含 `no-store` 与 `no-transform`，`x-accel-buffering` 为 `no`；中止后不继续读取；`publish` 的并发请求只触发一次 canonical 读取；JSON 调用者的状态码与响应体不变；管理端工作区在 `publish` 等待结构内显示阶段与已完成/总数；热态不额外变慢。

## Related ADRs

- [统一搜索排序与独立 Playbook 同步管理](../../adr/0024-unified-search-and-playbook-sync-management.md)
- [源库读写决策](../../adr/0047-source-library-playbook-authoring.md)
- [管理端 Playbook 读取进度流](../../adr/0048-admin-playbook-streaming-read-progress.md)
- [管理端只读已采用版本](../../adr/0051-adopted-version-admin-reads.md)
- [管理端共享文档工作区](../../adr/0048-shared-admin-document-workspace.md)

## References

- [实现状态](./IMPLEMENTATION.md)
- [主题历史](./HISTORY.md)
- [Style Playbook 集成](../style-playbook-integration/SPEC.md)
- [内容仓库同步](../content-git-sync/SPEC.md)
