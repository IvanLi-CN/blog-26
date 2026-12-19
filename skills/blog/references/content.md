# 内容：文章、项目、闪念

三类共用一个动词集，只有对象名不同。字段、生命周期与动词语义见各自工具的 `inputSchema` 与描述；这里只写描述说不清的部分。

## 读可见性

| 调用者 | 可见集合 |
| --- | --- |
| 前台管理员 | 全部，可含归档 |
| reader 与仅有 `content.read_public` 的 PAT | 已发布、公开、未归档 |
| 带 `content.read_private` 的 PAT | 公开集，加上开启 `includeDrafts` 时的草稿/未发布，以及开启 `includeArchived` 时的已归档 |

结论：只有 `content.read_public` 的 PAT 看不到自己刚建的草稿；需要 `content.read_private`（并要求 `content.read_public` 前置）。`*.list` / `*.get` 的 `includeDrafts` 与 `includeArchived` 默认 `false`，未获授权时静默收窄。`*.get` 对不可见对象返回 `NOT_FOUND`，既可能是"不存在"，也可能是"你看不到"——不要据此断言内容不存在。

## slug

- 省略时由标题派生，冲突加后缀（闪念用哈希，文章与项目用序号）。
- 改名用 `slugTo`，冲突返回 `CONFLICT` 并带占用者；这是名字被占用，不是版本过期，重试同一目标仍然失败，只能换目标。旧路径没有别名重定向，公开链接会失效：要改就在发布前改，或先取消发布。
- 发布后的 slug 属于公开契约。

## 回读草稿

`revision.list` 按域、slug、变更类型、操作者与时间窗过滤，游标分页；`revision.get` 按修订 id 取单条，返回变更前后状态与媒体清单。两者只对 MCP 开放，需要 `content.history` 且运行时要求 `content.read_private` 前置。写完草稿想核对落到库里的正文，也可走这里（或带 `includeDrafts: true` 的 `*.get`）。
