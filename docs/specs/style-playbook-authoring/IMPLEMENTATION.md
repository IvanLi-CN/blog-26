# Style Playbook 内容库与投影 实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 事实。

## Current Status

- Implementation: 目标模型已定稿，代码尚未迁移。当前代码仍以源库为写权威（旧 `REQ-PBA` 语义），与本 Spec 不一致。
- Lifecycle: active
- Catalog note: 内容库权威、投影代与受控 WYSIWYG 落地前，本文件保持“未实现”；不得把旧源库读取路径声明为覆盖。

## Implementation Coverage

- `REQ-PBA-001` 至 `REQ-PBA-020`：未实现（目标）。现有 `source-snapshot` 读取、`playbook-snapshots` 版本表、草稿、批次与审计属于旧模型，迁移时替换。
- 管理端 `/admin/playbook` 的共享工作区壳、对象树、标签、未保存保护与保存流水线已存在；WYSIWYG 子集检测与顶层块拼接未实现。
- 统一搜索、公开资源与内容同步视图的消费端契约由 [Style Playbook 集成](../style-playbook-integration/SPEC.md) 拥有；迁移前它们继续读取 `current` 快照，迁移后读取当前投影代。

## Verification

- 本次文档变更不运行实现测试。实现落地后按 `VER-PBA-001` 至 `VER-PBA-020` 逐项补证据。

## Rollout Facts

- 迁移导入现有 `current` 快照为 revision 1，`previous` 保留导入前副本；一次性开关只用于回滚旧读路径。
- 生产环境不使用镜像 seed；`PLAYBOOK_SEED_PATH` 仅用于测试/开发 fixture。
- 内容仓库镜像与拉取复用内容库同步原语；镜像失败不改变已发布 revision。

## Related Changes

- [Playbook 内容权威迁入内容库](../../adr/0053-playbook-database-content-authority.md)

## References

- [规范](./SPEC.md)
- [主题历史](./HISTORY.md)
- [Style Playbook 集成](../style-playbook-integration/SPEC.md)
- [内容库与内容仓库双向同步](../content-git-sync/SPEC.md)
