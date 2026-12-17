# 内容修订历史 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: 已实现迁移、记录器、写入点、保留任务、后台读取面、MCP 读取面与写入边界检查；尚未整理 UI 视觉证据。
- Lifecycle: active
- Catalog note: 新主题；与 [内容库与内容仓库双向同步](../content-git-sync/SPEC.md) 和 [内部工具层与命令框](../internal-tool-layer/SPEC.md) 互补，不替代仓库 Git 历史或工具审计。

## Implementation Coverage

- Requirement coverage: `src/server/services/content-revision-service.ts` 拥有 `content_revisions` / `content_revision_files` 的写入、读取、变更前后解析与三十天回收；`src/lib/schema.ts` 与 `drizzle/0054_content_revisions.sql` 定义表、唯一索引与查询索引。
- 记录点: 工具层（`content-tool-service.ts`）、内容权威写入（`content-authority-writer.ts`）、后台文章（`routers/admin/posts.ts`）、后台 Memo（`routers/memos.ts` 经 `saveAuthoredContent` / `deleteAuthoredContent`）、内容仓库拉取与远端删除（`content-repo-sync.ts`）、Playbook 草稿与批次（`playbook-actions.ts`、`playbook-content-store.ts`）。内容权威为本地文件时，Memo 的编辑与删除在写完 canonical 文件后同样在同一事务记录修订，本地模式的操作不会缺席历史。
- Playbook: `create_draft` 保存创建后的草稿状态；`update_draft` 与 `withdraw` 保存被替换的草稿状态；`publish_batch` / `pull` / `rollback` 对每个实际变更的对象各记录一条变更前状态并带 `batch_id`；首次进入内容库的对象记 `create`；被批次移除的对象记 `delete`。
- 超阈值 payload: 文本文件内联，二进制只存 `sha256`；序列化 payload 超过 256 KiB 时落为不可变文件记录，修订行只保存 `{kind:"blob", sha256, files}`，`files` 为文件摘要列表（内容修订取自媒体清单），不复制字节；该文件记录的摘要同样登记为修订根，重建据此还原而无需读取 blob。内容正文与媒体清单同样按这一阈值落盘，不只 Playbook 对象文件集。
- 原因: `normalizeContentRevisionReason` 统一去除控制字符并 trim；trim 后为空时 MCP 抛 `VALIDATION`，其他 surface 按省略处理存 `null`；超过 500 字符抛 `VALIDATION`。任何 surface 提供的非空原因都原样保存。原因只进入修订行。
- 变更后状态: 先取同链下一条修订；没有再取该链当前状态——草稿链读 pending 草稿，内容库链读已发布对象，两条链互不顶替；`withdraw` 与删除类修订没有变更后状态。
- 指纹与不可用状态: 内容指纹按 `title`、`excerpt`、`body` 计算，Playbook 取对象文档正文摘要，媒体清单与文件摘要不参与；payload 文件记录缺失或摘要不符时详情返回 `payloadUnavailable` / `afterUnavailable`，元数据仍可读，不返回读取错误也不替代字节。
- 回收: 每日 04:00 `content-revision-prune` 分批删除过期修订并级联删除修订根；文件回收从 `content_revision_files` 读取未过期修订的根，`deleteContentFile` 在删除条件中复核该表；`content:files:gc --apply` 总是先重建修订根，payload 无法解析时中止回收，`--rebuild-roots` 仍可用于 dry-run。
- 读取面: 后台 `admin.contentHistory.list/get` tRPC 路由、`/api/admin/content-history` REST 包装与 `/history` 页；`list` 支持 `actorId` 与 `contentKey` 过滤，可按操作者与内容身份精确筛选。`admin.contentHistory.days` 与 `GET /api/admin/content-history/days` 按调用方 `offsetMinutes` 声明的时区返回闭区间窗口内的修订条数（省略回退服务器时区），支持 `domain` 与 `actorKind` 过滤，`from` 晚于 `to` 按参数错误拒绝，REST 响应声明 `no-store`。编辑器支持 `revision` 与 `side` 查询参数，把指定一侧载入为未保存草稿（省略 `side` 时载入该修订产生的结果状态，缺一侧时回退到存在的一侧），详情页对存在的一侧各给一个入口；载入同时带上快照中非结构化的作者元数据，新建行时经 `post.create` 的 `metadata` 写回（派生键 `content`/`media`/`mediaVersion` 由写入路径重算），保存既有内容时不改动其元数据。MCP 提供只读 `revision.list` / `revision.get`，能力 `content.history`，PAT 需显式勾选。
- 边界: `scripts/check-content-revision-writes.ts` 在 `bun run check` 中拒绝未记录或未显式豁免的内容表写入。
- Verification commands: `bun run check`、`bun run db:migrations:validate`、`bun test src/server/services/content-revision-service.test.ts`、`bun test src/server/services/playbook-actions.test.ts`、`bun test src/server/services/content-files.test.ts`、`bun test src/server/services/playbook-content-store.test.ts`、`bun test src/server/tools`、`bunx tsc --noEmit -p apps/admin/tsconfig.json`。
- Rollout facts: 迁移编号 `0054`；保留期常量三十天；修订清理排在每日文件回收之前；上线不回填基线修订，历史从部署后的第一次写入开始积累。

## Coverage / rollout summary

- 已覆盖 SPEC 的记录范围、修订语义、事务边界、Playbook 粒度、媒体清单、原因、保留、后台与 MCP 读取、每日活动计数、只读边界、查询索引与修订根。
- `/history` 与编辑器载入入口已实现；浏览器视觉证据待补。

## Remaining Gaps

- Playbook 对象页历史入口不在 v1 范围，统一页按 slug 过滤已可用。
- 上线前的历史为空；没有基线回填，符合 `REQ-CRH-001`。
- 后台 `/history` 与编辑器载入尚未留存桌面端与移动端视觉证据。

## Related Changes

- 文件记录与固定引用（PR #623）提供媒体清单、固定引用与内容寻址字节；本主题只消费。

## References

- `./SPEC.md`
- `./HISTORY.md`
