# 内容 slug 的数据库权威与唯一性

> 本文件是长期需求契约。当前实现事实见 `IMPLEMENTATION.md`；生命周期与替换背景见 `HISTORY.md`。

## Context and Scope

- Context: 文章与 Memo 的阅读 URL 由 slug 决定。历史上 slug 有多个推导入口——按文件名、按内容 id、按远程 frontmatter 的 `slug` 字段。生产内容库 308 条 Memo 中，249 条存储 slug 与按文件名推导的结果不同，按路径重建 URL 会得到 404；同时存储层对 slug 没有唯一约束，3 组重复使部分 Memo 永久不可达，并让列表与 sitemap 出现重复条目。
- In scope: slug 的权威来源、唯一性约束、规范形态、新建时的认领规则、按 slug 读取的确定性、远程同步中的冲突语义、历史重复的修复迁移，以及修复时受影响的依赖行。
- Out of scope: 内容仓库的文件布局（`Memos/<file>.md`、`blog/<slug>.md`）由内容同步主题拥有；Memo 标题语义、剪藏材料、公开快照字段与检索排序由相邻主题拥有；本主题不重命名任何内容文件。

## Terms and Interfaces

- `内容 slug`：文章或 Memo 在阅读 URL 中使用的稳定标识，由内容库持有，并在同一类型内唯一。它不是文件名，也不从文件名推导。
- `slug 认领`：新建内容为自己取得一个未被占用的 slug 的动作。它是 slug 唯一性的唯一入口；读取路径不参与认领。
- `slug 遮蔽`：一条内容行存在，但另一条内容持有相同 slug，使前者永远无法被按 slug 读取的状态。
- Interface: 存储约束 `posts` 的 `(type, slug)` 唯一；读取接口按 slug 命中至多一行；写入方在持久化前完成认领。

## Requirements

### REQ-SLUG-001

- 阅读 URL 中的 slug MUST 只由内容库的 `posts.slug` 决定。
- 任何客户端或服务端路径 MUST NOT 从文件名、`filePath`、内容 id 或其他派生值构造 `/memos/:slug`、`/posts/:slug`。
- Inputs: 内容行、文件路径、frontmatter。
- Outputs: 一个存储 slug；不存在时 MUST 视为内容缺失，MUST NOT 回退到推导值。

### REQ-SLUG-002

- `(type, slug)` MUST 在存储层唯一，并由唯一索引保证；不同类型 MAY 复用同一 slug。
- 写入 MUST 在被占用时失败或先认领；读取 MUST NOT 依赖 `limit 1` 在重复行之间取舍。

### REQ-SLUG-003

- 持久化的 slug MUST 为小写，并经过与现有一致的标题规范化。
- Memo 的 8 位 `[a-z0-9_-]` 形态标识 MUST 原样保留，包括尾随 `-` 与 `_`；MUST NOT 因规范化被裁剪或重新生成。
- 唯一索引按字节比较，写入方 MUST 在持久化前统一大小写，使 `Memo-A` 与 `memo-a` 不能被当成两条内容。

### REQ-SLUG-004

- 新建内容 MUST 从提议值认领 slug：提议值未被占用时直接使用；被占用时 MUST 使用 `<base>-<sha256(内容 id) 的前 6 位十六进制>`。
- 同一内容 id 重复认领 MUST 得到同一结果；并发创建 MUST NOT 产生相同 slug，冲突由唯一索引兜底。

### REQ-SLUG-005

- 已存在内容在编辑、保存、内容扫描、仓库拉取、快照重建时 MUST NOT 改变其 slug。
- slug 变化 MUST 只来自显式迁移或显式管理员操作。

### REQ-SLUG-006

- 内容仓库的采纳、拉取、合并保存 MUST NOT 覆盖另一条内容的 slug，也 MUST NOT 对远程值静默改名。
- 当远程文档的 slug 已被另一条内容占用时，操作 MUST 以需要人工裁决的冲突结束，且 MUST NOT 写入任何一侧。

### REQ-SLUG-007

- 按 slug 读取 MUST 命中至多一行；实现 MUST NOT 依赖无 `ORDER BY` 的 `limit 1` 来定义结果。

### REQ-SLUG-008

- 历史重复 MUST 以显式内容 id 定点修复：每组只保留一条内容继续持有该 slug，其余行 MUST 获得带来源日期前缀的新 slug，或在确认内容重复时被合并删除。
- 冲突组内由哪一行继续持有原 slug，MUST 按该 slug 在既有按 slug 读取路径上实际渲染的内容判定；不同 origin 命中不同行时，MUST 以公开快照渲染的一行为准，并保证迁移前可读的 URL 在迁移后仍可读。
- 修复 MUST 同步维护该行在语义索引与同步基线中的标识，使检索与同步不继续指向旧 slug。
- 修复 MUST NOT 依赖运行期 `PRAGMA foreign_keys`，子行 MUST 被显式处理。

### REQ-SLUG-009

- 因合并而删除的内容 MUST 同时从内容仓库退役，使下一次同步不把它当作新的远程文档重新采纳。

### REQ-SLUG-010

- 管理端 MUST NOT 从文件路径生成 Memo 预览 URL；Memo 预览入口 MUST 使用内容身份（slug）。

### REQ-SLUG-011

- `generateSlugFromPath` MUST 只作为新建时的 slug 提议函数存在；文档、注释与调用方 MUST NOT 把它描述为 URL 权威。

## Verification

### VER-SLUG-001

- Method: 迁移后的约束测试，在测试库上直接插入重复 `(type, slug)`。
- covers: `REQ-SLUG-002`
- Pass condition: 同类型同 slug 的插入被拒绝；不同类型复用同一 slug 成功。

### VER-SLUG-002

- Method: 认领函数单元测试，覆盖空表、已占用、同一 id 重复认领与并发插入。
- covers: `REQ-SLUG-004`
- Pass condition: 首次得到提议值；冲突时得到稳定的哈希后缀；同一 id 两次调用结果相同。

### VER-SLUG-003

- Method: 规范形态单元测试，覆盖大写输入、尾随 `-` 与 `_` 的 Memo 标识、中文标题。
- covers: `REQ-SLUG-003`
- Pass condition: 持久化值为小写；Memo 标识逐字节保留；中文标题与既有规范化结果一致。

### VER-SLUG-004

- Method: 代码检查与调用点测试，确认不存在按路径构造 memo URL 的入口。
- covers: `REQ-SLUG-001` and `REQ-SLUG-010` and `REQ-SLUG-011`
- Pass condition: memo 的路径推导函数已移除；编辑器 memo 预览使用 slug；构建后无残留引用。

### VER-SLUG-005

- Method: 同步冲突测试，用桩传输层返回一个已被占用的 slug。
- covers: `REQ-SLUG-006`
- Pass condition: 采纳与拉取以冲突结束；`posts` 与同步基线均未被修改。

### VER-SLUG-006

- Method: 在只读导出的生产库副本上执行迁移，比较迁移前后的可读 URL 集合与重复组。
- covers: `REQ-SLUG-008` and `REQ-SLUG-009`
- Pass condition: 迁移前可读的 URL 在迁移后全部仍可读；被遮蔽内容转为可读；重复组归零；被删除行的语义索引与基线不再残留。

### VER-SLUG-007

- Method: 保存、内容扫描与快照重建后的 slug 差异检查。
- covers: `REQ-SLUG-005` and `REQ-SLUG-007`
- Pass condition: 所有既有内容的 slug 不变；按 slug 读取每次返回同一行。

## Related ADRs

- [0046 内容 slug 的唯一性与数据库权威](../../adr/0046-content-slug-authority.md)

## Visual Evidence

- None

## References

- `./IMPLEMENTATION.md`
- `./HISTORY.md`
