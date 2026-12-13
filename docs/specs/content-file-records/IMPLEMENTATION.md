# 内容文件记录与固定引用 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: 未开始。契约已写；ADR 0058 为 `proposed`，实施前需要确认 ADR 中的决策项。
- Lifecycle: active
- Catalog note: 新主题；与 [内容库与内容仓库双向同步](../content-git-sync/SPEC.md)、`docs/specs/content-revision-history/SPEC.md` 和 [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md) 互补。

## Implementation Coverage

- Requirement coverage: 待实现。计划由 `src/server/services/content-files.ts` 拥有文件记录、内容媒体清单与固定引用；`content-file-index.ts` 拥有引用写入、清单合并与重建；`content-file-gc.ts` 拥有根计算、dry-run 与分批回收；`content-file-migration.ts` 拥有回填、验证与回滚。`src/lib/schema.ts` 增加 `content_files`、`content_file_refs`；内容修订历史落地时增加 `content_revision_files`；不新增路径绑定表。尺寸与完整性检查走现有媒体管线、任务报告或按需探测，不进入核心 schema。迁移编号在实施时按 `drizzle/` 当前序列分配。
- Verification commands: 实现后运行 `bun run check`、`bun test src/server/services`、`bun run db:migrations:validate`，并按 `VER-CFR-001` 至 `VER-CFR-016` 增加定向测试；公开门面与仓库同步使用现有 `http-compat-api` 与 `content-repo-sync` 测试夹具。
- Rollout facts: 采用扩展、回填、双写、切换、回收、收尾六阶段；`content_media` 保留至少一个发布周期用于回滚；回收默认 dry-run，启用后排在每日修订清理之后；宽限期为 24 小时，保留类上传使用独立保留期。

## Coverage / rollout summary

- 当前尚未记录额外 rollout 事实。
- 迁移回填需要同时处理本地内容路径、Playbook 逻辑媒体路径与上传库路径；缺失或 sha 不符的文件只报告，不建立记录。
- 内容保存必须合并上一版媒体清单：未变化引用保留旧 sha，只有新增或显式替换才固定新 sha。

## Remaining Gaps

- 全部需求待实现。
- ADR 0058 的清单存放位置、文件身份、公开 URL、上传库、Memo 附件路径与 `content_media` 退役节奏需要主人确认。
- 内容修订历史的 `content_revision_files` 依赖父分支契约合入；若文件模型先落地，需要在修订历史落地时补建并回填未过期行。
- 公开门面的文件版本段属于公开 URL 变更，需要单独确认兼容策略与缓存头。
- 术语表补充“文件记录”“内容媒体清单”“固定引用”“文件版本段”等词条。

## Related Changes

- None

## References

- `./SPEC.md`
- `./HISTORY.md`
- [设计分析备忘录](../../content-file-records-design.md)
- [ADR 0058](../../adr/0058-immutable-file-records-and-derived-reference-index.md)
