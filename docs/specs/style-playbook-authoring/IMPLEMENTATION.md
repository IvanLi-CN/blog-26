# Style Playbook 内容库与投影 实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 事实。

## Current Status

- Implementation: 内容库权威、数据库事务发布、投影代、异步镜像、拉取/回滚与受控 WYSIWYG 已落地；MCP 的 delete/move/resource/status 工具、迁移 revision 的 task/public-projection 元数据与完整 rollout 证据仍未覆盖。
- 内容同步页已整合文章与闪念、执念两个来源的同构来源卡与共享任务历史；下一级 `/admin/content-sync/:source/merge`（`:source` 为 `blog` 或 `playbook`）两个来源共用同一个 `ContentMergePage` 布局与交互，来源由路径参数确定且不提供来源 tab 切换；执念差异读取、对象级拉取与镜像重试接口 `/api/admin/playbook/{diff,pull,mirror/retry}` 已接入管理端，多文件冲突逐文件展示并复用同一套冲突编辑器。
- Lifecycle: active
- Catalog note: 运行时读取、编辑、预览与发布只使用内容库；源库仅用于镜像、拉取与漂移检查。

## Implementation Coverage

- `REQ-PBA-001` 至 `REQ-PBA-020`：核心已实现，`REQ-PBA-014` 的资源/删除/移动/状态 MCP 工具与 `REQ-PBA-017` 的部分迁移 revision 元数据仍为剩余工作；`playbook.diff`、`playbook.pull`、`playbook.mirror_retry` 等管理端 action 与 MCP 工具已接入。`playbook_content_objects` / `playbook_content_revisions` / `playbook_sync_baselines` 保存对象、revision 与基线；`publishPlaybookContent` 在同一事务写对象与投影代；`publish` / `pull` / `diff` / `rollback` / `mirror_retry` 与异步镜像已接入。
- 管理端 `/admin/playbook` 已接入共享工作区壳、对象树、标签、未保存保护与保存流水线；WYSIWYG 子集检测、顶层块拼接与 Source 降级已实现。
- 统一搜索、公开资源与内容同步视图的消费端契约由 [Style Playbook 集成](../style-playbook-integration/SPEC.md) 拥有；它们读取当前投影代。
- 标签来源、编辑推荐与公开标签投影由 [共享标签集合](../shared-tag-collection/SPEC.md) 拥有；项目正文标签解析移除与该主题的实现状态以对方文档为准。

## Verification

- 本次变更运行 Playbook action、content store、snapshot store、WYSIWYG、admin API 与 Web Demo E2E 聚焦测试；`VER-PBA` 的完整矩阵仍待补证据。

## Rollout Facts

- 迁移导入现有 `current` 快照为 revision 1，`previous` 保留导入前副本；一次性开关只用于回滚旧读路径。
- 生产环境不使用镜像 seed；`PLAYBOOK_SEED_PATH` 仅用于测试/开发 fixture。
- 内容仓库镜像与拉取复用内容库同步原语；镜像失败只记录批次镜像状态，不改变已发布 revision。镜像重试以当前 ref head 为基；ref 已前进的旧计划可能仍需人工重整。

## Related Changes

- [Playbook 内容权威迁入内容库](../../adr/0053-playbook-database-content-authority.md)

## References

- [规范](./SPEC.md)
- [主题历史](./HISTORY.md)
- [Style Playbook 集成](../style-playbook-integration/SPEC.md)
- [内容库与内容仓库双向同步](../content-git-sync/SPEC.md)
