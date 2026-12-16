# 内容文件记录与固定引用 主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。单次任务流水账不放这里，规范正文仍以 `./SPEC.md` 为准。

## Lifecycle / Compatibility

- 新主题，生命周期 `active`；ADR 0058 当前为 `proposed`，实现已按推荐项先行，剩余决策确认后转为 `accepted`。
- 替代 `content_media` 的路径身份模型：`content_media` 在一个发布周期的双写与回退窗口后退役；旧路径文件继续作为兼容投影可读。
- 与 [内容库与内容仓库双向同步](../content-git-sync/SPEC.md) 兼容：媒体仍不存进数据库，内容库仍是权威，内容仓库仍是对等副本，检查仍只读，推送仍校验附件 sha。
- 与 [内容修订历史](../content-revision-history/SPEC.md) 兼容：修订 payload 继续保存 `path` 与 `sha256`；回收根由该主题的 `content_revision_files` 按 `sha256` 提供，本主题只消费；文件表只回答“这份字节是否还在”，不替代修订历史。
- 与 [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md) 兼容：二进制继续内容寻址；既有 payload 的 `media` 与 `sha256` 直接作为内容媒体清单与固定引用，不重写 payload。
- 公开媒体门面使用 `?v=<sha 前 12 位>` 作为文件版本段；版本匹配时继续长期 immutable，旧 URL 或缺失版本继续可读但使用重新验证。

## Replacements / Background

- 起因：`content_media` 以路径为主键 upsert，读取时按路径解析当前文件；同名覆盖后旧字节不可追溯，旧内容会静默看到新字节；公开门面已声明一年 immutable 缓存，而存储层允许覆盖；内容修订历史需要把未过期引用作为回收根，但当前没有固定引用索引。
- 方向决定：文件身份不可变、内容引用固定 sha、引用索引派生。`sha256`、字节数与 MIME 不可变；存储键/类别只允许同字节重定位，保留类只允许升级。路径是引用标签，不是文件身份。
- 不建路径绑定：读取时不再回答“路径当前指向谁”。内容媒体清单在保存时固定 sha；未变化引用保留旧 sha，只有显式替换才改绑。`content_file_paths` 不进入模型。
- 身份决定：`sha256` 作为文件身份，天然去重；路径作为引用标签，不作为身份。内容继续保存相对路径，不把文件 id 或 sha 写入 Markdown。
- 元数据决定：文件记录保存字节固有元数据（摘要算法、字节数、字节级 MIME、存储键与类别、创建时间）；引用保存路径、角色、展示名、路径 MIME 与固定 sha；尺寸、时长、完整性检查与回收状态保存在任务报告或按需派生结果，不更新不可变记录。
- 回收决定：以字节为单位，根集合包括活内容固定引用、未过期修订引用、宽限期新文件与保留类上传；先清理修订，再回收文件。
- 迁移决定：扩展、回填、双写、切换、回收、收尾；`content_media` 保留一个发布周期；缺失或 sha 不符只报告，不伪造记录。
- 硬化决定：回填在所有 `content_media` 处理完后统一重建 Playbook 引用；回收用条件删除与 tombstone 恢复避免“有记录无字节”；公开门面只对版本匹配的 URL 声明 immutable；仓库推送读固定 blob 并检测同路径不同 sha；同步基线不注册文件记录。
- 收尾硬化：回收额外扫描 blob 根，清理没有任何记录命名的残留与中断删除遗留的 tombstone；回收与重建命令在报告缺失引用或重建丢失清单时返回非零；回填按去重 sha 计数，无法解析的 Playbook payload 记为 `unsupported`，`data_migrations.detail` 始终是有界合法 JSON。
- 修订根衔接：内容修订历史定稿后，回收根改从 `content_revision_files` 按 `sha256` 读取，文件删除条件同时复核该表；只信回收开始时的根快照会与“读根之后提交的修订”竞态。

## Related Changes

- None. Record PR, commit, review, and compatibility references here; do not add task history to `SPEC.md`.

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
- [设计分析备忘录](../../content-file-records-design.md)
- [ADR 0058](../../adr/0058-immutable-file-records-and-derived-reference-index.md)
