# 内容修订历史 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: 未开始。需求契约已确认；迁移、记录器、写入点、保留任务、后台读取面与 MCP 工具均尚未实现。
- Lifecycle: active
- Catalog note: 新主题；与 [内容库与内容仓库双向同步](../content-git-sync/SPEC.md) 和 [内部工具层与命令框](../internal-tool-layer/SPEC.md) 互补，不替代仓库 Git 历史或工具审计。

## Implementation Coverage

- Requirement coverage: 待实现。计划由 `src/server/services/content-revision-history.ts` 拥有记录、查询与回收；`src/lib/schema.ts` 增加 `content_revisions` 与 `content_revision_files`；`drizzle/0054_content_revisions.sql` 在现有 `0053_data_migrations.sql` 之后增加迁移（含 `content_revision_files` 与 `sha256` 索引）；修订写入复用 `src/server/services/content-file-index.ts` 的清单读取与 `prepareContentFileRefs` 事务边界；文件回收由 `src/server/services/content-file-gc.ts` 从修订根读取；工具目录增加 `content.history` 能力与 `revision.list` / `revision.get`；后台增加 `contentHistory` tRPC 路由与 `/history` 页面。
- 契约形状（定稿）：`content_revision_files(revision_id, sha256)` 单主键、`sha256` 索引、随修订级联删除，表内不存 `path`/`role`；Playbook payload 超过 256 KiB 时落为一条 `content_files` 记录，修订行只存 `{kind:"blob", sha256}`，该摘要同时登记为修订根；`reason` 保持单一 input schema，在 `execute` 里按 `ctx.surface === "mcp"` 校验；后台详情把快照预填进编辑器，不新增写接口；上线不回填基线修订。
- Verification commands: 实现后运行 `bun run check`、`bun test src/server/services src/server/tools`、`bun run test:admin-ui`、`bun run db:migrations:validate`、`bun run content:files:gc`（dry-run），并按 `VER-CRH-001` 至 `VER-CRH-014` 增加定向测试。
- Rollout facts: 迁移编号 `0054`；保留期常量三十天；后台 `/history` 为统一入口；Playbook 对象页入口不在 v1 范围；修订清理排在每日文件回收之前；`content_revision_files` 落地后 `content:files:gc --apply` 不再需要 `--allow-unrooted`。

## Coverage / rollout summary

- 当前尚未记录额外 rollout 事实。

## Remaining Gaps

- 全部需求待实现。
- 写入边界检查脚本尚未建立。
- MCP `reason` 的执行期校验尚未实现（输入 schema 保持单一，不分叉）。
- `content_revision_files` 与文件回收的读取顺序尚未接入；当前 `content:files:gc --apply` 需要 `--allow-unrooted`。GC 改读该表后，`deleteContentFile` 的删除条件仍要补上修订根复核（跨主题，见 `content-file-records`）。
- 仅媒体变化的写入是否已产生修订，需要在 `saveAuthoredContent`、管理端文章写入与仓库拉取上逐点验证。

## Related Changes

- None

## References

- `./SPEC.md`
- `./HISTORY.md`
