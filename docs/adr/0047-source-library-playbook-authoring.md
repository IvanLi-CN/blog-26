---
status: superseded by ADR-0053
---

> 本 ADR 的权威模型（读写）、发布与可用性结论由 [ADR 0053](./0053-playbook-database-content-authority.md) 取代；公开投影、fail-closed 与版本边界等结论在 ADR 0053 与 [Style Playbook 内容库与投影 Spec](../specs/style-playbook-authoring/SPEC.md) 中重新表述。

# Read and write the Style Playbook source library directly

Blog 的 console 目前只消费上游生成的 `public/playbook/{manifest,catalog,search-documents}.json`。这些文件是源库的规范化公开导出：它们经过可见性过滤、内部字段剔除、派生字段计算和章节拆分，不能反推出原始 `TOPIC.md`。静态站已废弃但仍随产品发布构建；公开导出只作为静态站历史输入，不再是动态服务的实时读取入口。

## Decision

- Console 的动态 Playbook 读取以源库为准：在配置 ref 上解析一个 commit，读取 `skills/style-playbook/references/topics/`、`references/projects/`、`references/data/projects/` 和 `skills/policies/` 下的源文件，并在博客内生成公开投影与搜索投影。
- 源库是唯一权威。博客是编辑器，不是上游生成物的权威；写回只提交 canonical 源文件，不重新生成 tag report、fingerprint、group fingerprint、group Skill 或升级图。
- 写回使用 GitHub Git Data API 直接提交到配置分支，不创建 PR。一次发布可提交一个或多个内容对象及其资源，同一批次的所有变更必须在一个 commit 中全有或全无；rename/move 作为一个对象的原子多文件提交。冲突用源文件基线做三方合并，无法自动合并时由管理员裁决。
- 编辑侧复用 content-git-sync 的基线、差异状态、三方合并、推送计划、任务租约和 Git Data API 原语；读取检查复用同一套 commit/tree/blob 比较，只额外增加公开投影生成与原子发布。`current`/`stale` 是发布状态，不是第二套文档比较。
- 内容操作覆盖 Topic、项目实践、Policy Skill 及其资源文件的 list/get/create/update/delete/move，以及 frontmatter 字段更新。全部动作通过同一 action service 提供给管理端和后续 MCP。
- 私有对象对管理员可读写；公开投影只包含公开对象和公开字段，是动态公开读模型而不是静态站产物。公共搜索与 RAG 只索引公开投影；管理员搜索默认包含私有对象，并可通过 `visibility=all|public` 切换到公开范围。
- Console 不再在运行时读取 `public/playbook/catalog.json` 或 `search-documents.json`；这两个文件只保留为测试夹具/可选对照，以及上游自己的站点使用。静态站废弃不阻塞本决策。
- 源库读取失败、解析失败或公开校验失败时保留 current 版本，不回退到公开导出。每次采用同时保存源库身份和公开投影身份；源文件 hash 用于编辑基线与变更检测，派生 hash 用于版本采用和 RAG 绑定。
- 数据库保留 current/previous 两份完整 Playbook 版本（完整源库快照 + 公开投影 + 源库身份）；启动检查、五分钟轮询、管理员手动检查、原子切换与 RAG 异步准备沿用既有运行时结论。公开阅读边界由公开投影承担；版本同时保留管理员可见的完整源库快照。Playbook 版本不是对象级同步基线；content-git-sync 没有 edition 概念。
- 管理员投影是完整源库快照的确定性派生读模型，包含公开与私有对象、完整关系与 tags；它随 Playbook 版本持久化，但不进入版本身份。版本身份只由完整源库快照 hash 与公开投影 hash 决定，commit/tree/ref 是 provenance；不同 commit 但源库快照 hash 相同只更新 provenance。
- Topic 标题以正文 H1 的纯文本化结果为准；frontmatter 中未定义的字段不参与标题、身份、关系或发布校验。
- MCP 是同一 action service 的薄入口，不另开写入语义；其契约现在锁定，实施可以晚于管理端。

## Consequences

博客需要长期维护 Markdown 解析、可见性过滤、派生字段、隐私校验和搜索投影，公开边界的责任从上游 Rust exporter 转移到博客。上游 canonical 格式变化会直接影响博客；需要通过固定夹具和 parity 测试约束。

由于写回只写 canonical 文件，checked-in 的上游生成物可能暂时 stale，直到上游工具重跑。直接提交绕过 PR 审查，配置分支的分支保护必须允许服务凭据写入；被拒绝时写操作失败并保留草稿。

生产运行时不再使用镜像 seed 作为回退；没有 current 时等待源库读取成功，源库不可用则 Playbook 不可用。测试/开发 fixture 仍可构造 seed 数据。仅私有对象变化也会推进 Playbook 版本并更新管理员索引，但公开投影和公开缓存可以保持不变。

首次切换到源库快照会触发一次全量采用和 RAG 重建，旧 Playbook 版本作为 previous 保留。静态站不再参与一致性门禁。

动态来源边界由 [Style Playbook 内容库与投影 Spec](../specs/style-playbook-authoring/SPEC.md) 定义；本 ADR 整体取代 [ADR 0030](./0030-github-source-and-database-playbook-snapshots.md)；其 current/previous 版本、轮询和原子采用结论的现行表述见 ADR 0053 与该 Spec。
