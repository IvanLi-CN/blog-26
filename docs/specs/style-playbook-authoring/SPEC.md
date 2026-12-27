# Style Playbook 内容库与投影

> 状态：需求边界已锁定；实现覆盖与验证现状见 `./IMPLEMENTATION.md`。
> 边界：本主题拥有 Playbook 内容对象、内容库权威、内容仓库镜像、投影代、统一 action service、草稿与发布、审计与状态；管理员内容同步页的跨来源视图、检查调度和记录由 [Style Playbook 集成](../style-playbook-integration/SPEC.md) 拥有。内容仓库的基线、差异、合并、推送与任务原语由 [内容库与内容仓库双向同步](../content-git-sync/SPEC.md) 拥有。

## Context and Scope

- Context: Playbook 历史上以源库为写权威：草稿保存在数据库，发布时按 `baseHash`/`baseCommit` 把 canonical 文件提交回 GitHub，数据库只保留已采用版本。该模型把发布与 WYSIWYG 绑在源库可用性上。ADR 0053 将权威反转到内容库，源库降为对等副本；数据库已有的完整快照、草稿、批次与审计是迁移基础。
- 目标: Playbook 的浏览、编辑、保存、预览、发布与公开读取只依赖内容库；内容仓库用于镜像、拉取与漂移检查；管理端提供受控 WYSIWYG，同时保留 Source 与对照。
- In scope: 内容对象与指纹、公开投影与投影代、内容仓库镜像与拉取、Topic/项目/Policy 的 CRUD 与 move、frontmatter、文本与二进制资源、草稿与发布、审计与状态、MCP 契约、迁移。
- Out of scope: 静态站发布（已废弃但仍随产品发布构建）；上游生成器实现；搜索相关性算法与 RAG 模型质量；文章与 Memo 的同步实现。

## Terms and Interfaces

领域术语以 [GLOSSARY.md](../../../GLOSSARY.md) 为准。关键术语：

- **内容库**: console 数据库持有的 Playbook 对象、资源与投影代，是唯一权威。
- **Playbook 内容对象**: 一个 Topic、项目实践或 Policy Skill；身份为 `kind + slug`，路径只是属性。
- **内容指纹**: 规范化字节的摘要，用于判断两份内容是否相同；不等同于发布顺序或同步基线。
- **对象 revision**: 单个对象最近一次成功发布时的发布 revision，用于写操作乐观并发；不同于内容库级发布 revision。
- **公开投影指纹**: 公开投影的规范化摘要，用于判断公开索引是否需要重建。
- **嵌入输入指纹**: 用于向量化的规范化输入摘要，不参与同步或并发判断。
- **active 集合**: 当前投影代中允许被 RAG 检索的对象与分块条目集合。
- **同步基线**: 对象最近一次与内容仓库一致时的文件清单、媒体身份与远端修订，是拉取三方合并的共同祖先。
- **投影代**: 从对象集合派生的公开、管理员与搜索投影，原子切换并保留 current 与 previous；它不是内容身份。
- **发布 revision**: 内容库单调递增的发布序号，标识一次成功发布；它不是内容指纹，也不是 Git commit。
- **快照指纹**: 由投影代或迁移快照中全部对象内容指纹排序后计算的聚合摘要，用于对象清单核对与迁移对照。
- **发布批次**: 一次 publish 原子发布的一个或多个对象及其资源，产出一次 revision；内容变化时生成投影代。
- **内容仓库漂移**: 内容仓库远端修订与同步基线不一致的状态，表示存在可拉取变更。
- **WYSIWYG 子集**: GFM 标题、段落、有序/无序/任务列表、引用、代码块、表格、分隔线、链接、图片，以及行内强调、删除线与行内代码；不含原始 HTML、LaTeX、脚注、MDX/JSX、`:::` 容器与 HTML 注释。

### Reuse boundaries

- 镜像与拉取复用 [内容库与内容仓库双向同步](../content-git-sync/SPEC.md) 的 `REQ-CGS-002` Git Data API、`REQ-CGS-004` 同步基线、`REQ-CGS-005` 差异状态、`REQ-CGS-006` 推送计划、`REQ-CGS-008` 三方合并、`REQ-CGS-012` 串行租约与 `REQ-CGS-016`/`017` 失败与恢复。
- 内容指纹、同步基线、推送与拉取语义与文章、Memo 共用；Playbook 只额外拥有投影代与对象级多文件基线。
- 投影代是本主题的物化读模型，不引入第二套对象差异状态。

### Canonical layout

内容仓库镜像保持以下 canonical 路径；内容库按对象身份存储同一布局。

| 对象 | canonical 路径 | 说明 |
| --- | --- | --- |
| Topic | `skills/style-playbook/references/topics/<slug>/TOPIC.md` | 正文、frontmatter、路由与关系 |
| Topic 资源 | `skills/style-playbook/references/topics/<slug>/assets/**` | 文本/二进制模板 |
| 项目实践 | `skills/style-playbook/references/projects/<slug>.md` | 项目快照正文 |
| 项目记录 | `skills/style-playbook/references/data/projects/<slug>.json` | 可见性、stack、`insights.tags`（项目标签唯一来源） |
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
| `publish` | 校验并以一个发布批次在内容库中发布一个或多个对象 |
| `withdraw` | 丢弃未发布的草稿，保留已发布对象与审计历史；仅经 MCP `playbook.withdraw` 暴露 |
| `pull` | 从内容仓库拉取变更，按对象三方合并并返回裁决项 |
| `diff` | 只读比较内容库、同步基线与内容仓库远端，返回逐对象差异状态与冲突项 |
| `rollback` | 以 previous 投影代内容生成新 revision 与新一代 |
| `mirror_retry` | 显式重试待处理或失败的镜像批次；不改变已发布 revision |
| `status` | 查询草稿、发布、镜像、拉取、投影代与冲突状态 |

### Configuration and boundaries

| 边界 | 形态 |
| --- | --- |
| 内容库 | console 数据库；对象、资源、草稿、批次、审计与投影代 |
| 内容仓库 | 现有 `STYLE_PLAYBOOK_GITHUB_REPOSITORY`，默认 `IvanLi-CN/style-playbook-skills`，私有 |
| 拉取/漂移 ref | 现有 `STYLE_PLAYBOOK_GITHUB_REF`，默认 `main` |
| 读取凭据 | 现有 `STYLE_PLAYBOOK_GITHUB_TOKEN`，`Contents: read`；缺失时只停用拉取与漂移检查 |
| 镜像凭据 | `STYLE_PLAYBOOK_GITHUB_WRITE_TOKEN`，`Contents: write`；缺失时只停用镜像，不影响发布 |
| 镜像目标 | 必须是分支 ref；commit/tag ref 不可写 |
| 运行时读取 | 只读内容库，不访问 GitHub，不读取 `public/playbook/*.json` |
| 静态站 | 已废弃但仍随产品发布构建；不参与读取、预览或一致性门禁 |

## Requirements

### REQ-PBA-001 — 内容库是唯一权威

- 内容库 MUST 保存每个 Playbook 对象的完整 canonical 字节、frontmatter、资源清单与内容指纹。
- 打开、编辑、保存草稿、预览、发布、公开读取、搜索与 RAG MUST 只依赖内容库；MUST NOT 在请求路径访问内容仓库或公开导出。
- 内容仓库 MUST 保持 canonical 路径布局，只在镜像、拉取、漂移检查与迁移时访问；MUST NOT 成为写权威。
- 对象级生成物 MAY 随对象存入内容库以维持同版读取；内容仓库镜像 MUST 保持 canonical 路径，并由镜像提交删除或移动。
- 运行时 MUST NOT 读取 `public/playbook/{manifest,catalog,search-documents}.json`。

### REQ-PBA-002 — 对象身份、指纹与基线

- 对象身份 MUST 为 `kind + slug`；canonical path 是属性，MUST 与 slug 保持一致，不一致时 MUST 拒绝候选。
- 每个对象 MUST 有内容指纹（规范化字节的摘要），且 MUST 覆盖正文、frontmatter 与资源清单（路径 + sha + 大小）；进入公开投影的对象 MAY 另有对象级公开投影 hash。向量化 MUST 使用独立的嵌入输入指纹，避免格式差异使向量失效。
- 每个资源 MUST 记录相对路径、sha 与大小；文本资源保存原文，二进制资源保存媒体身份。
- 指纹 MUST 确定性，且 MUST NOT 包含 commit、时间或来源名称；同一对象字节 MUST 生成同一指纹。
- 编辑并发 MUST 使用对象 revision 与编辑基线；同步基线 MUST 按对象保存文件清单，不按单 path。

### REQ-PBA-003 — 公开投影

- 博客 MUST 从内容库的对象集合生成与现有公开读取契约兼容的目录、详情、章节、关系、Policy Skill 与公开资源投影。
- 公开投影 MUST 应用可见性规则：`catalog_visibility=public` 的 Topic/项目才进入公开目录；`source_visibility=private` 的项目只输出 `source: private`；非公开 Policy 不进入公开目录。
- 公开投影 MUST 过滤内部字段、私有 source URL、凭据与内部维护数据；MUST 复用 strict schema 与隐私检查的等价规则。
- 派生字段 MUST 与上游一致或可证明等价：项目名/描述、标签（按 [共享标签集合](../shared-tag-collection/SPEC.md) 从项目记录读取）、Topic H1 标题、categories、`related_projects` 名称、`project_count`、项目 stack、创建/更新时间、重复项目名消歧。Topic 标题 MUST 来自 H1 的纯文本化结果；未定义的 frontmatter 字段不参与投影。
- 章节 MUST 从 Markdown 的 `#` 标题、preamble 与 `##` 章节派生；anchor MUST 稳定且唯一；代码块中的 `##` MUST NOT 被当作章节。
- 公开投影 MUST 包含与目录一致的完整搜索文档，覆盖页面、章节、Policy 指令和公开资源正文；资源命中 MUST 归属于所属 Policy Skill。
- 无效 slug、重复 slug、非法路径、悬空关系、重复 anchor、未通过隐私检查的对象 MUST 使候选无效，不得部分发布。

### REQ-PBA-004 — 投影代与原子切换

- 发布 MUST 在一个数据库事务内生成公开投影、管理员投影与搜索投影并原子切换 `current`；对象集合、快照指纹与公开投影指纹均未变化时 MUST 复用当前投影代，`previous` MUST 保留上一代供管理员读取与受控恢复。
- 投影代 MUST 记录 revision、内容指纹清单、公开投影指纹、生成时间与可用的内容仓库 provenance。复用代 MUST 保留其创建时的 revision；本次批次 revision MUST 记入审计，不重写投影代 revision。
- 校验失败、写入失败或投影生成失败时 MUST 保留 current；MUST NOT 回退公开导出、空目录或部分投影。
- 内容库为空时 Playbook MUST 报告 `unavailable`；console 其他功能 MUST 正常启动。
- 对象集合、快照指纹与公开投影指纹均未变化时 MUST NOT 生成新投影代；发布审计仍 MUST 记录本次尝试。
- previous MUST 只供管理员读取与受控回滚；普通请求 MUST NOT 自动选择更旧投影代。
- 首次导入旧快照时 MUST 允许一次全量采用与 RAG 重建，旧快照 MUST 作为 previous 保留。

### REQ-PBA-005 — 统一 action service

- 系统 MUST 为 Topic、项目实践、Policy Skill 提供 `list/get/create/update/delete/move`，为资源提供 `list_resources/read_resource/write_resource/delete_resource`，并提供 `publish`、`withdraw`、`pull`、`diff`、`rollback`、`mirror_retry` 与 `status`。
- 管理端 UI 与 MCP MUST 使用同一 action service、同一校验、同一草稿、同一基线与同一发布事务；MUST NOT 出现只对某一个入口生效的旁路。
- 每个对象的写操作 MUST 通过各自的对象 revision 与编辑基线做乐观并发；任一不匹配时 MUST 返回冲突，不得静默覆盖。
- 一次 `publish` MUST 产出一个发布批次与一次 revision；对象集合、快照指纹或公开投影指纹变化时 MUST 生成新投影代，均未变化时 MUST NOT 生成；批次内任一对象失败 MUST 整批不发布。
- `pull` MUST 从内容仓库读取变更并按对象三方合并，返回逐对象合并结果与冲突项；MUST NOT 改变未受影响对象。
- 存在至少一个可合入的非冲突对象时，拉取 MUST 产出恰好一个发布批次与一次 revision；对象集合、快照指纹或公开投影指纹变化时 MUST 生成新投影代。没有可合入对象时 MUST NOT 产生批次或 revision，只返回冲突与无变更结果。未裁决冲突 MUST 保持该对象现有内容与基线，并留在冲突列表。
- 每个写 action MUST 返回对象身份、base revision/指纹、当前状态与可操作错误；发布批次 MUST 返回批次 ID、revision、投影代与镜像状态。

### REQ-PBA-006 — 创建对象

- 创建 Topic MUST 要求 `slug`、`catalog_visibility`、`catalog_categories`、`related_projects`、`routing`（至少一个 group 与 match）和正文；slug MUST 通过路径校验且不得已存在。Topic 标题由正文 H1 提供。
- 创建项目实践 MUST 要求 `slug`、项目名、`source`、`catalog_visibility`、`source_visibility` 和 snapshot 正文；系统 MUST 同时生成 `data/projects/<slug>.json` 记录，stack 可后续补充；项目标签只写入记录 `insights.tags`，正文不声明标签。
- 创建 Policy Skill MUST 要求 `slug`、`name`、`description`、`primary_topic`、`visibility` 和指令正文；`policy_dependencies` 可选但必须引用已存在且可见的 Policy。
- 创建 MUST 保存为草稿，MUST NOT 自动发布；发布对象与其资源 MUST 同属一个批次。
- 新建对象 MUST 在下一份投影代中按其可见性出现；私有对象 MUST NOT 进入公开投影。

### REQ-PBA-007 — 删除对象

- 删除 MUST 先检查引用；存在阻塞引用时 MUST 返回 blockers 并拒绝删除，MUST NOT 级联删除。
- Topic 的阻塞引用 MUST 至少包括：Policy 的 `primary_topic` 和其他显式关系。项目正文 `## Taxonomy` MUST NOT 声明标签；标签来源、公开派生与改名规则由 [共享标签集合](../shared-tag-collection/SPEC.md) 拥有，正文标签行不参与删除阻塞。
- 项目的阻塞引用 MUST 至少包括：Topic 的 `related_projects`。
- Policy 的阻塞引用 MUST 至少包括：其他 Policy 的 `policy_dependencies`。
- 删除成功时 MUST 在同一个发布事务中移除 canonical 文件与对象资源；仅属于该对象的签入生成物 MUST 由镜像提交按对象身份删除；MUST NOT 删除全局 group 生成物。
- 删除后 MUST 记录审计；对象 MUST 在下一份投影代中消失；内容仓库镜像 MUST 以删除表达同一结果。

### REQ-PBA-008 — 改名与移动

- `move` MUST 在同一个发布事务中完成：移动目录/文件、修改 `slug`、修改资源相对路径。
- `move` MUST 更新所有 Playbook 引用：Policy `primary_topic`、Topic `related_projects`、Policy `policy_dependencies`，以及同一对象 frontmatter 中的 slug 引用。
- Topic 的 tag report、项目的 fingerprint MUST 由镜像随路径移动；全局生成物不重写。
- 对象身份 MUST 保持 `kind + slug`；移动后旧身份进入 `deleted`，审计 MUST 记录新旧身份关联。
- 引用无法自动更新时 MUST 拒绝并返回 blockers。
- 内容仓库镜像 MUST 以删除加新增表达移动，并按对象身份迁移同步基线。

### REQ-PBA-009 — 元数据与上游生成物

- 可编辑 frontmatter MUST 覆盖现有维护字段：`status`、`confidence`、`last_verified`、`evidence_window`、`primary_projects`、`language`、`evidence_policy`、`catalog_categories`、`routing`、`catalog_visibility`、`related_projects`。
- Policy Skill 的 `visibility`、`primary_topic`、`policy_dependencies` MUST 可编辑；`visibility` 的 public/private 切换在下一份投影代生效。
- 项目记录 MUST 可编辑：`project`、`description`、`source`、`catalog_visibility`、`source_visibility`、`stack`、`insights.tags`；`slug`、`snapshot_doc`、`fingerprint_doc` 由系统维护。
- 元数据编辑 MUST 保留未修改的键和值；正文编辑 MUST 只替换目标章节/区域，未修改部分字节保持不变。
- 博客 MUST NOT 重新生成上游生成物；这些文件允许在镜像后暂时 stale，直到上游工具重跑。
- 公开投影 MUST 只使用 canonical 源文件与项目记录，不依赖 stale 的上游生成物。

### REQ-PBA-010 — 私有内容

- 管理员 MUST 能 list/get/create/update/delete/move 私有 Topic、私有项目和私有 Policy；公开投影 MUST 继续过滤它们。
- 公共搜索、公开资源与 RAG MUST 只索引公开投影；管理员搜索 MUST 默认包含私有对象，并可用 `visibility=public` 模拟非管理员范围。结果 MUST 明确标记实际可见范围。
- 私有项目 MUST 只输出 `source: private`；私有 source URL MUST NOT 出现在公开投影、HTML、JSON、搜索或日志中。
- 将对象从 public 改为 private 或反向修改 MUST 走同一校验与发布流程；切换在下一份投影代生效。

### REQ-PBA-011 — 草稿与发布

- 每个对象 MUST 有且只有一条当前草稿；草稿 MUST 保存完整文件、资源变更、编辑基线、base revision 与状态。新对象首个草稿的 base revision MUST 为 null，发布以路径唯一性校验冲突。
- 草稿 MUST 只对管理员与管理员 MCP 可见；MUST NOT 进入公开投影、公共搜索或 RAG。
- 保存草稿 MUST NOT 触发镜像或发布；`publish` MUST 显式触发校验与投影代切换。
- `publish` 成功时批次内对象 MUST 标记为 `published`；未变化的对象 MUST 保持原状态；已发布草稿 MUST 清理或转为审计记录。
- 同一对象同一时间 MUST 只允许一个 active publish；任一对象 base revision 或基线不匹配时整批拒绝。
- MCP MAY 以 `publish=true` 直接发布，但 MUST 走同一草稿、校验与发布事务。

### REQ-PBA-012 — 内容仓库镜像与合并

- 发布成功后 MUST 异步镜像到内容仓库；镜像 MUST 使用 Git Data API 直接提交到配置分支，MUST NOT 创建 PR。
- 一次发布批次的内容变更 MUST 在内容仓库汇总为一个 commit；无内容差异时不产生提交；提交、ref 更新、重试与冲突 MUST 遵循 `REQ-CGS-006`/`016`。
- 镜像凭据缺失、分支保护或 ref 不可写时 MUST 标记镜像不可用或失败，MUST NOT 回滚已发布 revision，MUST NOT 阻塞公开读取。
- commit message MUST 包含批次 ID、revision、对象身份、每个对象的 base 指纹与任务 ID；不得包含凭据或不相关正文。
- 拉取 MUST 按对象做三方合并：同步基线为共同祖先，远端为内容仓库当前内容；完成读取与合并后，未冲突对象 MUST 在同一发布批次中提交，冲突对象 MUST 保持内容库内容与基线并生成裁决项；未裁决冲突 MUST NOT 阻塞该批次。
- 拉取 MUST 为每个冲突对象持久化本地侧、基线侧与远端侧内容（或可离线读取的远端副本），供差异面板与 `publish` 裁决使用。
- 拉取候选 MUST 只对合并后可发布的对象集合执行集合级校验；因未合入或冲突对象而失效的干净对象 MUST 降级为冲突并保留旧内容与基线，其余对象 MUST 照常在同一批次发布。
- 拉取失败、网络中断或单个对象冲突 MUST NOT 改变其他对象；MUST NOT 自动覆盖任一侧。
- 删除与移动 MUST 在镜像中表达为删除加新增；同步基线 MUST 按对象身份迁移，不按 path 迁移。

### REQ-PBA-013 — 校验与失败语义

- 保存草稿 MUST 执行对象级校验：路径、frontmatter、slug、资源大小与 MIME、重复身份。
- 发布事务 MUST 对批次内所有对象重跑对象级校验，并执行集合级校验：关系、可见性、隐私、anchor、重复 slug、悬空引用与公开边界。拉取批次只校验合并后可发布的对象集合，失效对象按冲突处理。
- 对象级与集合级校验 MUST 使用同一验证器；失败 MUST NOT 发布、MUST NOT 切换投影代，并 MUST 返回具体文件与原因。
- 公开投影 MUST 通过 strict schema；隐私检查失败 MUST fail closed。
- 镜像失败与发布失败 MUST 分开报告：批次镜像状态 MUST 标记为 `failed`，revision 与公开内容 MUST 保持有效；对象发布状态不因镜像失败回退。
- 镜像失败或待处理批次 MUST 可由管理员显式重试；重试 MUST 以当前 ref head 为基，结果只更新批次镜像状态与 provenance，不改变已发布 revision。
- 内容仓库读取中断 MUST 只影响漂移检查与拉取状态；MUST NOT 影响内容库、发布或公开读取。

### REQ-PBA-014 — MCP 契约

- MCP MUST 暴露与 action surface 对应的工具：`playbook.list`、`playbook.get`、`playbook.create_draft`、`playbook.update_draft`、`playbook.delete`、`playbook.move`、`playbook.list_resources`、`playbook.read_resource`、`playbook.write_resource`、`playbook.delete_resource`、`playbook.publish_batch`、`playbook.withdraw`、`playbook.pull`、`playbook.diff`、`playbook.rollback`、`playbook.mirror_retry`、`playbook.status`。
- MCP MUST 复用管理端认证与管理员 scope；MUST NOT 提供独立的写入路径或绕过校验。
- 工具输入 MUST 使用 `kind + slug`、每个对象的 `baseHash`/`baseRevision`、结构化字段和 `source` 原文；`playbook.publish_batch` MUST 接受一个 `objects` 数组，单对象发布是该数组长度为 1 的特例。
- 工具输出 MUST 包含批次 ID、revision、每个对象身份、状态、base、镜像状态、指纹和可操作错误；`playbook.pull` MUST 返回逐对象合并结果与冲突项；冲突与校验失败 MUST 可区分。
- `playbook.pull` 的每个对象条目 MUST 接受可选的 `resolutions`（`conflictId` + `local|remote`），使 MCP 与管理员 REST 一样能显式裁决拉取冲突。

### REQ-PBA-015 — 审计与状态

- 系统 MUST 持久记录每个 action：批次 ID、revision、actor、来源（admin/MCP）、对象、动作、base 指纹/revision、结果、错误、开始/结束时间；镜像重试 MUST 记录 actor、批次、结果、错误与时间。
- 批次 MUST 持久记录整体状态、产出的 revision、镜像状态与逐对象状态；任一对象失败时不得出现部分发布，但审计仍保留每个对象的校验或冲突结果。
- 对象状态 MUST 至少覆盖：`draft`、`published`、`conflict`、`deleted`；批次 MUST 额外记录 `mirror-pending`、`mirrored`、`mirror-failed`。
- 内容仓库漂移与镜像状态 MUST 分开记录：漂移表示远端有可拉取变更，镜像状态表示最近一次推送结果。
- 管理员与 MCP MUST 能查询对象当前状态、最近一次发布、最近一次镜像、拉取冲突与失败详情。

### REQ-PBA-016 — 搜索与 RAG 绑定

- 公共搜索与 RAG MUST 使用当前投影代的公开投影；管理员搜索 MUST 默认使用同代管理员投影，并支持 `visibility=all|public`；MUST NOT 混用不同投影代。
- 搜索文档 MUST 覆盖 Topic、项目实践、Policy 指令和公开资源正文；资源命中 MUST 归入所属对象并带有有效文件定位。
- 搜索索引 MUST 为每个对象记录可见性；私有对象没有公开路由，其结果定位 MUST 指向管理员工作区。
- RAG MUST 使用稳定的对象 parent id（`kind + slug`）与 chunk 指纹，并只检索当前代 active 集合；删除对象 MUST 清理其条目，旧条目 MUST NOT 参与检索。
- 发布后 MUST 异步准备 RAG；RAG 失败或未完成 MUST NOT 阻止发布、公开阅读与关键词搜索；投影未变化时公共 RAG MAY 复用已有向量。
- 旧搜索 URL 携带的版本字段 MUST 继续兼容接收并忽略，实际版本由当前投影代决定。

### REQ-PBA-017 — 迁移与退役

- 现有已采用快照 MUST 无损导入为 revision 1：对象、frontmatter、正文、资源与项目记录 MUST 全部迁移。
- 导入 MUST 保留导入前快照作为 previous，并保留可回滚路径；回滚 MUST 生成本地新投影代，不倒退 revision。
- 允许一次临时开关控制旧读路径回滚；开关 MUST NOT 成为长期双来源配置，切换完成后旧读路径 MUST 被删除。
- 迁移 MUST 记录来源修订、快照指纹、公开投影指纹、导入时间与任务 ID。
- 切换前后公开投影、公共搜索、管理员搜索与 RAG 身份 MUST 保持一致或可证明等价。

### REQ-PBA-018 — 资源文件

- 系统 MUST 支持对象资源的 list/read/write/delete；资源路径 MUST 是对象目录内的安全相对路径，拒绝越界、绝对路径、控制字符和路径穿越。
- 文本资源 MUST 以原文保存和编辑；二进制资源 MUST 保存在本地媒体存储并记录 sha 与大小，MUST NOT 以 base64 文本混入 Markdown 或对象正文。
- 资源写入 MUST 与对象发布在同一个发布事务中完成；删除对象 MUST 同时删除其资源与媒体引用。
- 公共资源 MUST 只来自公开对象；私有对象资源 MUST NOT 出现在公开页面、公开 API 或搜索结果中。
- 资源大小、数量与 MIME MUST 有明确上限；超限 MUST 拒绝并指出文件。

### REQ-PBA-019 — 管理端工作区

- 管理端 MUST 提供统一的 `/admin/playbook` 工作区：对象树（Topic / 项目 / Policy）、编辑器、元数据与资源面板、diff/冲突面板、草稿与发布状态。
- `/api/admin/playbook` MUST 只保留 `objects`、`publish`、`pull`、`diff`、`rollback`、`status`、`mirror/retry`；MUST NOT 维护第二套独立只读入口。`diff` 为只读对象级差异，`mirror/retry` 为显式镜像重试，二者与其他 action 共用同一 action service、校验与审计边界。`withdraw` 仅通过 MCP `playbook.withdraw` 暴露，管理端 API 不提供独立 HTTP 路由。
- 对象树 MUST 同时展示公开与私有对象，并标记可见范围；对象、详情、预览与只读资源 MUST 来自当前投影代，MUST NOT 在请求内读取内容仓库。
- 草稿预览 MUST 由当前对象与草稿即时派生，只对管理员可见，MUST NOT 进入投影代。
- 没有投影代或对象不存在时 MUST 返回明确的 `unavailable`；MUST NOT 回退内容仓库、返回空目录或用旧投影代冒充成功。`status` MUST 保持 HTTP 200，以 `adopted: null` 与 `drift.state: "unknown"` 表示尚未发布；`adopted` MUST 作为兼容别名等同当前投影代与 revision。
- 内容仓库漂移 MUST 可见：状态响应 MUST 携带当前 projection/revision 与最近一次漂移检查结果；漂移 MUST NOT 改变内容库或公开内容。
- 编辑器 MUST 默认 WYSIWYG，并保留 Source 与对照；不满足 WYSIWYG 子集的文档 MUST 强制 Source 并说明原因。frontmatter MUST 独立编辑；保存 MUST 只替换变更的顶层块，无法保证未修改区域时 MUST 拒绝保存并引导切换到 Source。
- 内联图片与附件上传 MUST 经适配器写入该对象的资源，MUST NOT 写入文章文件通道。
- 工作区 MUST 支持选择多个对象组成一个发布批次；发布、镜像失败、冲突与拉取裁决状态 MUST 可操作，并链接到批次、revision、base 与对象身份。
- 内容库与内容仓库之间的同步 MUST 统一在 `/admin/content-sync` 展示，并以下一级页面 `/admin/content-sync/:source/merge`（`:source` 为 `blog` 或 `playbook`）展示冲突详情与合并；来源由路径参数确定，页面不得提供来源 tab 切换。执念的拉取、冲突裁决与镜像重试 MUST 在该管理端界面可用，发布草稿仍由 `/admin/playbook` 完成；冲突解决界面 MUST 与文章与闪念完全一致，复用同一个 `ContentMergePage` 布局与行内/双栏/三路差异对比组件，不得另建独立合并页面、第二套 diff 编辑器或字段表。执念冲突裁决只提供 `local` / `remote` 两侧，基线通过共用折叠项只读查看；对象级操作 MUST 只作用于所选对象，未选对象保持原内容与基线。界面显示名称 MUST 使用「执念」，技术标识与仓库/路径继续使用 `playbook` / `style-playbook`。
- 工作区的编辑壳、标签、未保存保护与保存流水线由 [管理端共享文档工作区](../admin-document-workspace/SPEC.md) 拥有。

### REQ-PBA-020 — 流式进度

- 管理端 `/api/admin/playbook/*` 的所有 action MUST 在请求声明 `Accept: text/event-stream` 时以 SSE 响应；流 MUST 以 `progress` 开始，长耗时阶段 MUST 持续发送心跳。
- `publish` MUST 报告 `validate`、`project`、`switch` 阶段；`pull` MUST 报告 `revision`、`tree`、`files`、`parse` 阶段，已知总量时 MUST 携带已完成/总数。漂移检查的流式阶段由 [Style Playbook 集成](../style-playbook-integration/SPEC.md) 定义，不在本接口集合内。
- 成功 MUST 以 `result` 事件结束；失败 MUST 以携带既有 action error code 的 `error` 事件结束。SSE 响应的 HTTP 状态固定为 200，消费方 MUST 读取事件体而不是依赖状态码。
- 流式响应头 MUST 禁止中间层缓存与转换（`cache-control: no-store, no-transform`、`x-accel-buffering: no`）。
- 未声明 SSE 的调用者 MUST 继续收到既有 JSON 响应与状态码；MUST NOT 引入查询参数开关或第二套响应契约。
- 客户端取消 MUST 中止进行中的发布事务或拉取，MUST NOT 留下悬挂任务；取消发布时批次 MUST 以失败状态保留用于审计。
- 不读取内容仓库的只读 action MAY 直接以 `result` 结束；管理端工作区 MUST 在等待结构内报告阶段与已完成/总数，MUST NOT 新增浮层通知。

## Verification

### VER-PBA-001

- Method: 在内容仓库不可达、凭据缺失与离线冷启动下打开、编辑、保存、预览与发布；检查请求路径的网络访问。
- covers: `REQ-PBA-001`
- Pass condition: 所有操作只依赖内容库；运行时不读取 GitHub 或公开导出；内容仓库仅出现在镜像、拉取与漂移检查。

### VER-PBA-002

- Method: 对同一对象重复保存、改变单个文件、仅改变格式、修改 commit provenance；比较指纹、基线与并发冲突。
- covers: `REQ-PBA-002`
- Pass condition: 字节相同则指纹相同；provenance 不改变指纹；对象级基线与并发校验生效。

### VER-PBA-003

- Method: 使用公开/私有项目、Topic、Policy、嵌套 routing、代码块 `##`、重复 anchor、私有 URL 的 fixtures 生成公开投影。
- covers: `REQ-PBA-003`
- Pass condition: 公开对象、派生字段、章节与搜索文档完整；私有对象与内部字段不出现；非法候选被拒绝。

### VER-PBA-004

- Method: 模拟校验失败、投影生成失败、首次发布、相同内容重复发布、回滚到 previous 与空内容库。
- covers: `REQ-PBA-004`
- Pass condition: 失败保留 current；相同内容不新增投影代；空库返回 `unavailable`；回滚生成新 revision；公开读取原子切换。

### VER-PBA-005

- Method: 对每种对象执行全部 action，分别经管理端与 MCP 调用单对象和多对象发布批次；比较批次、revision、投影代与错误。
- covers: `REQ-PBA-005`
- Pass condition: 两个入口行为一致；无旁路；批次原子；逐对象 base 与状态可核对。

### VER-PBA-006

- Method: 用完整、缺字段、重复 slug、非法 routing、已存在路径的创建样例检查草稿与投影代。
- covers: `REQ-PBA-006`
- Pass condition: 必填字段缺失被拒绝；创建不自动发布；新对象按可见性出现在下一份投影代。

### VER-PBA-007

- Method: 构造 Topic 被 Policy/项目引用、项目被 Topic 引用、Policy 被依赖的删除样例。
- covers: `REQ-PBA-007`
- Pass condition: 有引用时返回 blockers 且不删除；无引用时对象与资源在同一发布事务移除，对象级生成物由镜像删除；全局生成物保留。

### VER-PBA-008

- Method: 对 Topic、项目、Policy 分别执行 move，检查路径、slug、引用、基线迁移与旧身份。
- covers: `REQ-PBA-008`
- Pass condition: 一次发布完成所有变更；引用全部更新；旧 URL 不再可用；镜像按删除加新增表达；审计记录新旧身份。

### VER-PBA-009

- Method: 修改每个 frontmatter/record 字段，比较未修改键值字节、公开投影与生成物。
- covers: `REQ-PBA-009`
- Pass condition: 未修改内容不变；公开投影使用 canonical 值；生成物 stale 不影响读取。

### VER-PBA-010

- Method: 对私有对象执行 CRUD，检查公开 HTML/JSON/搜索/资源；执行 public↔private 切换。
- covers: `REQ-PBA-010`
- Pass condition: 管理员可操作私有对象；公开面完全过滤；切换在下一份投影代生效。

### VER-PBA-011

- Method: 保存草稿、关闭页面、并发发布、批次内单对象冲突、重复发布相同内容。
- covers: `REQ-PBA-011`
- Pass condition: 草稿持久且不公开；同一对象只有一个 active publish；任一冲突整批拒绝；重复发布不新增投影代。

### VER-PBA-012

- Method: 模拟镜像成功后 ref 前进、分支保护拒绝、双方改同一区域、远端删除、多对象批次与 move 多文件变更；覆盖一个对象干净合并与另一个对象冲突、全部冲突、无变更、干净对象因冲突引用失效、离线选择 `remote` 裁决。
- covers: `REQ-PBA-012`
- Pass condition: 发布成功与镜像失败分离；有变更的批次在一个 commit 中全有或全无；干净对象与库内其他对象同批产出一次 revision，冲突对象内容与基线不变且不阻塞批次；无可合入对象不产生批次或 revision；离线可裁决 `remote`；因冲突失效的干净对象降级为冲突；无 PR 依赖。

### VER-PBA-013

- Method: 对每类对象级与集合级校验注入失败；注入镜像失败与内容仓库读取中断。
- covers: `REQ-PBA-013`
- Pass condition: 无效内容不发布、不切换投影代，错误定位到文件；镜像失败只标记镜像状态；内容仓库中断不影响内容库。

### VER-PBA-014

- Method: 对每个 MCP 工具执行成功、校验失败、冲突、未授权样例，以及单对象和多对象 `playbook.publish_batch`。
- covers: `REQ-PBA-014`
- Pass condition: 工具语义与管理端一致；资源可枚举；管理员 scope 生效；输出包含 revision 与镜像状态；无绕路。

### VER-PBA-015

- Method: 执行完整 action 序列并重启，检查批次、对象状态、审计、镜像与漂移。
- covers: `REQ-PBA-015`
- Pass condition: 状态可恢复；审计完整；并发批次只有一个成功；镜像与漂移分开显示。

### VER-PBA-016

- Method: 在公开/私有对象和资源上以 `visibility=all|public` 执行搜索与 RAG；切换投影代并回滚后检查绑定与复用。
- covers: `REQ-PBA-016`
- Pass condition: 非管理员强制公开；管理员默认 all 且可用 public 模拟；搜索与 RAG 绑定同一投影代；未变 chunk 可复用；删除对象不再命中。

### VER-PBA-017

- Method: 从现有已采用快照导入，检查对象、资源、previous、RAG 重建、迁移记录（来源修订、快照指纹、公开投影指纹、导入时间、任务 ID）与旧读路径移除；比较切换前后投影。
- covers: `REQ-PBA-017`
- Pass condition: 迁移无内容丢失；迁移记录完整；只保留一次回滚开关；运行时不再读取公开导出；投影与搜索身份等价。

### VER-PBA-018

- Method: 对文本/二进制资源执行 list/read/write/delete、路径越界、大小超限、私有对象资源检查。
- covers: `REQ-PBA-018`
- Pass condition: 资源与对象同批次发布；安全路径生效；二进制进入媒体存储；公开面不含私有资源。

### VER-PBA-019

- Method: 在 1280、768、393px 与明暗主题下检查工作区、对象树、编辑、资源、diff、批次与状态；在内容仓库不可达时执行编辑、保存、发布与预览；检查 WYSIWYG 子集降级与未修改块。
- covers: `REQ-PBA-019`
- Pass condition: 所有对象可定位和编辑；离线可用；私有/公开范围清晰；草稿预览只对管理员可见且不进入投影代；无投影代或对象不存在时返回 `unavailable`，`status` 保持 200；WYSIWYG 只在子集内启用；未修改块字节不变或出现确认；无横向溢出。

### VER-PBA-020

- Method: 用 SSE 与 JSON 调用发布、拉取与漂移检查，检查响应头；注入失败、取消与并发请求。
- covers: `REQ-PBA-020`
- Pass condition: 首字节立即到达且心跳持续；阶段与总量正确；失败得到结构化 `error`；取消不留下悬挂事务；JSON 调用者状态码与响应体不变。

## Related ADRs

- [统一搜索排序与独立 Playbook 同步管理](../../adr/0024-unified-search-and-playbook-sync-management.md)
- [内容库与内容仓库双向同步](../../adr/0043-database-content-authority-and-repository-sync.md)
- [源库读写决策](../../adr/0047-source-library-playbook-authoring.md)（已被取代）
- [管理端 Playbook 读取进度流](../../adr/0048-admin-playbook-streaming-read-progress.md)
- [管理端只读已采用版本](../../adr/0051-adopted-version-admin-reads.md)（已被取代）
- [管理端共享文档工作区](../../adr/0052-shared-admin-document-workspace.md)
- [Playbook 内容权威迁入内容库](../../adr/0053-playbook-database-content-authority.md)
- [共享标签集合以内容声明为唯一来源](../../adr/0062-shared-tag-collection.md)

## References

- [实现状态](./IMPLEMENTATION.md)
- [主题历史](./HISTORY.md)
- [Style Playbook 集成](../style-playbook-integration/SPEC.md)
- [内容库与内容仓库双向同步](../content-git-sync/SPEC.md)
- [GLOSSARY.md](../../../GLOSSARY.md)
