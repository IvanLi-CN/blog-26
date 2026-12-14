# 内容文件记录与固定引用 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: core complete。不可变文件记录、内容清单/固定引用、回收、回填、公开 URL 版本、变体 blob 读取与 Playbook 引用已落地；剩余是 `content_media` 退役、修订根表依赖与生产回填等 rollout 项。ADR 0058 仍为 `proposed`。
- Lifecycle: active
- Catalog note: 新主题；与 [内容库与内容仓库双向同步](../content-git-sync/SPEC.md)、`docs/specs/content-revision-history/SPEC.md` 和 [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md) 互补。

## Implementation Coverage

- Schema: `drizzle/0052_content_files.sql` 增加 `content_files` 与 `content_file_refs`；`drizzle/0053_data_migrations.sql` 增加 `data_migrations` 登记表；不新增路径绑定表。`content_file_refs` 的索引只保留 sha、path 与主键，不再为 (content_kind, content_id) 建重复索引。`content_revision_files` 依赖内容修订历史契约，尚未在本分支建立。
- File records: `src/server/services/content-files.ts` 提供 `sha256` 身份、内容寻址 blob、临时文件 + rename 写入、去重、读取校验、缺失 blob 修复与引用保护删除。默认 blob 根为数据库同目录的 `content-blobs/`，可用 `CONTENT_BLOB_ROOT` 覆盖。
- Manifest and refs: `src/server/services/content-file-index.ts` 从正文、封面、Memo 附件与项目正文收集 `path/role`，合并上一版清单保留未变化 sha，写入 `metadata.media` 并替换 `content_file_refs`；`rebuildContentFileRefs()` 只从清单重建，不读取路径字节。
- GC: `src/server/services/content-file-gc.ts` 计算固定引用、修订根、宽限期与 `upload-library` 根；支持 dry-run 与单趟执行，删除时先把 blob 移为 tombstone，再用条件语句复核引用、保留类与创建时间，被拒绝时恢复，失败与仍被引用分开报告。回收同时扫描 blob 根，报告并清理没有任何记录命名的残留；中断删除遗留的 tombstone 只有在其文件记录已删除后才清理，记录仍在时视为最后一份字节保留。`content_revision_files` 尚未落地时由调用方通过 `revisionRoots` 传入未过期修订引用；CLI 的 `--apply` 在未接入修订根时要求显式 `--allow-unrooted`，`content:files:gc` 在报告缺失引用时返回非零；`content:files:rebuild` 默认干跑，`--apply` 在仍有内容丢失媒体清单时拒绝执行（需显式 `--allow-skipped`），缺失文件记录的条目记入报告并返回非零。
- Migration: `bun run migrate` 在 Drizzle DDL 后自动执行 `content-files-v1` 数据回填，并把 `applied`/`partial` 写入 `data_migrations`；无需额外回填命令。回填从 `content_media` 建立文件记录，并从内容清单建立固定引用，区分本地路径与 Playbook 逻辑媒体路径；缺失或 sha 不符使状态为 `partial` 并保留报告；`fileRecords` 只统计 `content_media` 回填的去重 sha（内容清单额外建立的文件记录不计入，总数需查 `content_files`），无法解析的 Playbook payload 与缺少 `sha256` 的资源记为 `unsupported`，`partial` 的 `detail` 只保留前 20 条明细与总数，始终是合法 JSON。`scripts/content-files-migrate.ts` 仅用于干跑/诊断。
- Write paths: `saveAuthoredContent`、管理端文章创建/更新/删除、内容工具项目写入，以及仓库拉取/合并/解析/远程新增都会刷新固定引用；本地权威下内容源扫描器在每次写入行后刷新该内容的固定引用，删除行时清除其引用；管理端/MCP 上传、Memo 附件上传与 `files-api` 写入会建立文件记录。
- Playbook: `encodeFileV3` 为内容寻址二进制建立 `playbook-legacy` 文件记录；`replacePlaybookFileRefs` 按对象写入 `playbook_resource` 引用。同步基线编码使用 `syncRefs:false`，不会覆盖 live payload 的引用；删除对象时同步删除其引用。回填脚本从当前 payload 解码 `media`/`sha256`，不再追加历史路径。
- Public facade: `src/server/public-media.ts` 按 `content_file_refs` 的固定 sha 读取 blob；公开与内部 source URL 带 `?v=<sha 前 12 位>`，版本匹配时使用长期 immutable，未匹配或缺失时使用 `ETag` 与 `must-revalidate`，`If-None-Match` 命中返回 304。原始文件、变体与本地派生回退共用同一版本判断；固定记录或 blob 缺失时返回受控不可用（404），不回退到可变路径。
- Verification commands: 相关内容测试按改动范围运行（文件记录/回收/回填、公开媒体与快照兼容、rehype 媒体、watermark、Playbook 内容库、仓库同步、files API），全部通过；`bun run check`、`bun run db:migrations:validate` 与 `bunx drizzle-kit generate`（No schema changes）通过。`spec_contract_check.ts` 在当前工作树不可用，未运行。
- Production-copy verification (2026-12-13): 344 posts / 149 `content_media` rows; `bun run migrate` produced 166 file records and 123 refs with 0 sha issues; 3 refs unresolved because their PDFs are absent from both `content_media` and `contents`; `content-files-rebuild` matched the incremental refs exactly; GC dry-run had no candidates. No production data was modified.
- Migration finding: memo attachments containing relative `api/public/assets/...` facade URLs were being treated as file paths; `resolveContentMediaPath` and `addResolvedEntry` now reject them, with regression coverage.
- Public URL version: `appendPublicAssetVersion` now preserves an existing 12-hex `v` (pinned sha prefix) instead of overwriting it with the snapshot timestamp; legacy URLs still receive the snapshot version. The helper has a single implementation in `src/lib/public-runtime-url.ts` shared by the site client and the rehype plugin, and a relative facade URL keeps its relative form instead of being rewritten onto the placeholder origin.
- Known alias gap: some frontmatter covers use `Hardware/.../assets/...` while the manifest pins the canonical `blog/assets/...` path. The facade falls back to path reads for those aliases; they are not yet resolved to a pinned sha. This needs an explicit alias mapping before `content_media` retirement.
- Rollout facts: 采用扩展、回填、双写、切换、回收、收尾六阶段；`content_media` 保留至少一个发布周期用于回滚；回收默认 dry-run，启用后排在每日修订清理之后；宽限期为 24 小时；`upload-library` 当前是永久回收根，独立保留期尚未实现。

## Coverage / rollout summary

- `content_media` 仍由旧写入路径维护，作为兼容投影；引用固定了 sha 时只按文件记录读取，记录或 blob 缺失即受控不可用，只有未固定的引用才回退路径。
- 迁移回填需要同时处理本地内容路径、Playbook 逻辑媒体路径与上传库路径；缺失或 sha 不符的文件只报告，不建立记录。
- 内容保存合并上一版媒体清单：未变化引用保留旧 sha，只有新增或显式替换才固定新 sha。
- 文件记录的保留类只允许升级：同一 `sha256` 并发写入时以 SQL `CASE` 保留已存在的 `upload-library`，后到的内容写入不会降级。
- 公开 URL 使用 `?v=<sha 前 12 位>` 作为 v1 文件版本段；版本匹配时声明长期 immutable，未匹配或缺失时使用 `must-revalidate`。内容 HTML 重写会从固定引用映射取得 sha，不再只对媒体集合 URL 生效。

## Remaining Gaps

- `content_revision_files` 与未过期修订根：依赖 [内容修订历史](../content-revision-history/SPEC.md) 合入；当前 GC 由调用方传入 `revisionRoots`，`--apply` 需要 `--allow-unrooted`，修订历史落地后改为直接从 `content_revision_files` 取根并移除临时放行。`deleteContentFile` 的删除条件还需复核该表（`REQ-CFR-008`），否则读根之后提交的修订会失去仍要展示的字节。
- 既有 Playbook payload 的引用从当前 payload 回填；若 payload 本身缺少 `media` 或对应文件记录，仍会缺少引用，需要重新发布或补齐文件。
- `playbook-legacy` 存储键尚未迁移到 blob 根：回填只登记原键，同一 `sha256` 在旧存储下保留一份字节，迁移完成前不得清理 `playbook-media/`。
- 公开 URL 使用查询参数 `v` 作为文件版本；若需要路径段形式，需单独确认公开 URL 兼容策略。
- `content_media` 退役、双写切换与回滚演练尚未执行。
- 内容写入与引用写入的原子性：`saveAuthoredContent`、管理端增改、内容工具项目写入、仓库拉取/合并/解析/远程新增与回填都会先准备引用，再把内容行与 refs 放在同一事务。`rebuildContentFileRefs()` 只从已提交的媒体清单重建，不负责补写缺失清单。
- 生产 `bun run migrate` 尚未执行；执行后检查日志与 `data_migrations` 的 `status/detail`，`partial` 修复后重跑同一命令即可。
- `VER-CFR-001` 至 `VER-CFR-016` 的完整定向测试尚未全部补齐；当前覆盖文件记录、清单/引用、GC、内容写入与公开门面回归。
- ADR 0058 的上传库保留期与 `content_media` 退役节奏仍需主人确认；公开 URL 的 `?v=` 查询参数与 Memo 附件唯一文件名已采用。

## Related Changes

- None

## References

- `./SPEC.md`
- `./HISTORY.md`
- [设计分析备忘录](../../content-file-records-design.md)
- [ADR 0058](../../adr/0058-immutable-file-records-and-derived-reference-index.md)
