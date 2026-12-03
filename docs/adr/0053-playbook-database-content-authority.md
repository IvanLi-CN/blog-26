---
status: accepted
---

# Playbook 内容权威迁入内容库

## 背景

[ADR 0047](./0047-source-library-playbook-authoring.md) 把 Style Playbook 的写权威放在源库：草稿保存在数据库，发布时按 `baseHash`/`baseCommit` 直接把 canonical 文件提交回源库，数据库只保留已采用版本。这个模型让可用性、发布和编辑能力全部依赖 GitHub：源库不可达时无法发布，没有已采用版本时 Playbook 整体不可用；[ADR 0052](./0052-shared-admin-document-workspace.md) 与 `REQ-ADW-005` 当时也因此禁止 WYSIWYG，理由是富文本序列化会重排未修改内容并污染发布 diff（本 ADR 一并修订）。

数据库已经保存了完整源库快照、草稿文件、发布批次与审计记录，反转权威不需要重新抓取源库。文章与 Memo 已经采用「内容库权威 + 内容仓库对等副本」模型（[ADR 0043](./0043-database-content-authority-and-repository-sync.md)），Playbook 可以沿用同一组原语。

## 决定

- **内容库是 Style Playbook 的唯一权威。** 对象身份为 `kind + slug`，路径只是属性；每个对象保存完整 canonical 字节、frontmatter 与资源清单，并计算内容指纹。同步基线按对象记录文件清单，不按单 path。
- **发布是数据库事务。** 一次 `publish` 完成对象级校验、集合级校验、对象与资源写入、投影代生成与 `current` 原子切换，`previous` 保留上一代；每次发布与 `rollback` 都创建新 revision，不复用历史 revision 号。Git commit/tree 只作 provenance，不参与内容相同判定。
- **内容仓库是对等副本。** 发布后异步镜像，有内容变更的一批对应一个提交；镜像失败只标记镜像状态，可重试，不回滚已发布版本，也不阻塞公开读取。拉取按对象做三方合并，冲突由管理员裁决，任何一侧都不自动覆盖；拉取合入产出发布批次与一次 revision，对象集合、快照指纹或公开投影指纹变化时生成新投影代，未裁决冲突保留该对象现有内容与基线。
- **读取不依赖内容仓库。** 打开、编辑、保存草稿、预览、发布、公开读取、搜索与 RAG 只使用数据库；冷启动不等待内容仓库。内容仓库不可达只影响镜像、漂移检查与拉取。
- **投影代是物化读模型，不是内容身份。** 公开投影、管理员投影与搜索投影同代生成；代记录内容指纹清单用于过期检测。RAG 使用稳定对象 parent id 与 chunk hash，只检索当前代的 active 集合；公开投影未变的代之间可复用未变 chunk。
- **WYSIWYG 在受支持子集内可用。** frontmatter 独立编辑；保存按顶层块拼接，未修改块保持字节；子集外文档强制 Source 并说明原因；无法保证未修改区域时拒绝保存并引导切换到 Source。
- **迁移无损。** 现有 `current` 快照导入为 revision 1，`previous` 保留导入前副本并记录同步基线；历史批次/审计的 revision 为空时视为迁移前记录。切换开关只用于回滚旧读路径，不做长期双读。Playbook RAG parent identity 变更后必须重建当前代向量，不接受旧身份向量作为有效覆盖。

## 后果

- Playbook 的可用性与 GitHub 解耦；镜像失败成为可观测的运维状态，而不是发布失败。
- 批次与审计以 revision 为身份，草稿以 `kind + slug` 与 base revision 标识；需要新的对象表、对象基线表与投影代表，`playbook_snapshots` 的版本语义被投影代取代。
- 集合级校验进入发布事务；草稿允许暂时非法（悬空关系、重复 anchor 等），由发布阻断。
- 文章与 Playbook 共用内容库、内容仓库、内容指纹、同步基线、推送与拉取概念；Playbook 额外保留投影代。
- `GLOSSARY.md` 的源库、版本、身份与推送词条改写；`REQ-PBA` 与 `REQ-ADW-005` 相应修订，ADR 0047 与 0051 的权威模型结论被取代，ADR 0052 的 WYSIWYG 禁令由本 ADR 修订。
- 公开投影未变的代之间可复用未变 chunk；公开投影变化后代内向量需重建。删除对象必须清理其 active 条目，否则旧内容仍可能被检索。parent identity 迁移后旧向量变为不可见，运行时通过 coverage repair 重建。

## 考虑的替代方案

- **保留源库写权威，只放宽发布可用性。** 被否。仍无法在源库不可达时发布，也无法为 WYSIWYG 提供稳定的 canonical 边界。
- **保留「版本实体」作为内容身份。** 被否。同一内容在回滚或重试后会产生不同身份，RAG 向量与公开缓存无法复用。
- **整文档 WYSIWYG 序列化。** 被否。Milkdown/Crepe 必然重写未修改区域，与「未修改区域可预期」的目标冲突。
- **迁移期双写双读。** 被否。数据已在库内，双写只增加漂移面；回滚只需保留旧版本与一次性开关。
- **只写镜像、不允许拉取。** 被否。内容仓库侧的编辑会被永久丢弃，与对等副本语义不符。

## 参考

- [Style Playbook 内容库与投影 Spec](../specs/style-playbook-authoring/SPEC.md)
- [管理端共享文档工作区 Spec](../specs/admin-document-workspace/SPEC.md)
- [内容库与内容仓库双向同步](./0043-database-content-authority-and-repository-sync.md)
- [源库读写决策（历史）](./0047-source-library-playbook-authoring.md)
- [管理端只读已采用版本](./0051-adopted-version-admin-reads.md)
