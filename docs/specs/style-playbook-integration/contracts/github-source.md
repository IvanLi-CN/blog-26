# GitHub content source contract

> 历史契约。ADR 0047 的动态来源模型已由 [ADR 0053](../../../adr/0053-playbook-database-content-authority.md) 与 [内容库与投影 Spec](../../style-playbook-authoring/SPEC.md) 取代；本文件只保留旧公开导出、源库读取与 Release 资产边界的追溯说明，实施以内容库与投影 Spec 为准。

旧契约把 `IvanLi-CN/style-playbook-skills` 的 `public/playbook/manifest.json`、`catalog.json` 和 `search-documents.json` 定义为动态服务唯一读取入口，旧契约文本声称不使用 Release 资产，但实现曾保留 `main` 在固定路径缺失时回退到最新 Release `playbook-public.tar.gz` 的行为；该差异已在现行模型中移除。

ADR 0047 模型（历史）：

- 读取：配置 ref 解析为一个 commit，读取 `skills/style-playbook/references/topics/`、`references/projects/`、`references/data/projects/` 和 `skills/policies/` 下的源文件，由博客生成公开投影与搜索投影。
- 检查：复用 [内容仓库同步](../../content-git-sync/SPEC.md) 的 head/tree/blob 比较；`current`/`stale` 是发布状态，不是第二套文档比较。
- 发布：`current`/`previous` 是完整 **Playbook 版本**（完整源库快照 + 公开投影 + 源库身份），不是对象级同步基线。
- 写回：Git Data API 直接提交到配置分支；一个发布批次可包含一个或多个内容对象，同一 commit 全有或全无；不创建 PR。

`public/playbook/*.json` 仍可由上游导出器生成给其自己的站点或测试夹具使用，但不再是博客的动态读取入口。
