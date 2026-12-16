# 内容文件记录与固定引用

> 本文件是长期需求契约。当前实现事实见 `IMPLEMENTATION.md`；生命周期与替换背景见 `HISTORY.md`。设计分析与取舍见 [ADR 0058](../../adr/0058-immutable-file-records-and-derived-reference-index.md) 与 [设计分析备忘录](../../content-file-records-design.md)。

## Context and Scope

- Context: 文章图片、Memo 附件、Playbook 二进制、内容仓库媒体与公开媒体门面目前共用一张按路径 upsert 的 `content_media`。读取时按路径解析“当前文件”，覆盖会静默改变已有内容看到的字节；同时没有引用索引，也没有把未过期修订引用作为回收根的机制。公开门面已经按一年 immutable 缓存响应，而存储层允许同名覆盖。
- In scope: 不可变文件记录、内容媒体清单、固定引用索引、回收根与回收程序、公开门面解析、内容仓库同步、Playbook 二进制、迁移与可观测性。
- Out of scope: 把文件字节存进数据库；图片/视频转码与水印派生；评论、配置、标签与工具审计的变更历史；内容修订历史自身的表结构与保留策略；静态站发布产物。

## Terms and Interfaces

- **文件记录**：`content_files` 中的一行，以 `sha256` 标识一份唯一字节序列，保存字节数与字节固有元数据，不保存路径与字节；一旦写入不可变。
- **内容媒体清单**：内容自身保存的 `(path, role, sha256, originalName, mime)` 列表；它是引用的真相源，随内容仓库与修订 payload 保存。
- **固定引用**：`content_file_refs` 中的一行，表示某个内容在某个路径与角色上固定使用某个 `sha256`；它不是读取时解析的“当前文件”。
- **修订根**：`content_revision_files` 中的行，把未过期内容修订固定使用过的 `sha256` 登记为回收根；由 [内容修订历史](../content-revision-history/SPEC.md) 拥有，本主题只消费。
- **文件版本标识**：公开门面 URL 中由文件 `sha256` 派生的版本标识；v1 使用查询参数 `v=<sha 前 12 位>`，也可改为路径段。它使同一路径的新引用获得新 URL。
- **保留类**：上传库等不被内容引用但仍需保留的文件类别。
- Interface: 文件记录服务、内容媒体清单、引用索引重建命令、回收命令、公开门面路由、内容仓库同步、Playbook 资源读写。

## Requirements

### REQ-CFR-001 — 统一文件记录

- 每个被内容引用或由上传产生的唯一字节序列 MUST 在 `content_files` 中有一条不可变身份记录；记录 MUST 以 `sha256` 标识字节，MUST NOT 保存文件字节或内容路径。
- 系统 MUST NOT 建立按媒体类型划分的独立身份表，也 MUST NOT 建立路径到文件的当前绑定表；`content_media` MUST 退役。
- 文件记录 MUST 保存摘要算法、字节数、字节级 MIME、相对存储键、存储类别与保留类；`sha256`、字节数与 MIME MUST NOT 改变；存储键与存储类别 MAY 在相同字节重定位到 canonical blob 时单向更新；保留类 MAY 升级。存储键 MUST NOT 进入公开响应或普通日志。
- Inputs: 上传、内容写入、仓库拉取、Playbook 资源写入、迁移。
- Outputs: 可校验的文件记录与 blob。

### REQ-CFR-002 — 固定引用与覆盖

- 内容 MUST 在保存时把每个媒体引用固定到具体 `sha256`；固定结果 MUST 写入内容媒体清单与 `content_file_refs`。
- 未变化引用 MUST 保留上一版清单中的 `sha256`；内容保存 MUST NOT 因路径文件当前字节变化而静默改绑未变化引用。
- 同一路径的新字节 MUST 建立新的文件记录；只有显式替换该路径引用的内容编辑才会改变固定 `sha256`。
- 同一 `sha256` 的重复上传 MUST 幂等，MUST NOT 产生新文件记录、新 blob 或新的创建时间。
- 同一路径在活内容中的多个引用 MUST 指向同一 `sha256`，或在写入时分配唯一路径；冲突 MUST 受控报告，MUST NOT 静默选边。
- Inputs: 上传、覆盖、内容保存、仓库拉取。
- Outputs: 固定的引用或幂等结果。

### REQ-CFR-003 — 字节存储与去重

- 字节 MUST 按 `sha256` 内容寻址存放；相同 `sha256` MUST 只存一份。
- 写入 MUST 在落盘前校验字节摘要；摘要不符 MUST 受控失败并指出路径，MUST NOT 建立记录。
- 文件缺失时读取 MUST 标记不可用；MUST NOT 以空文件、旧字节或其他文件替代。
- 文件记录存在但 blob 缺失时，写入同一 `sha256` MUST 重建 blob 并校验，MUST NOT 因记录存在而跳过落盘。
- Inputs: 文件字节与路径。
- Outputs: 可校验的 blob 或受控失败。

### REQ-CFR-004 — 内容媒体清单

- 内容 MUST 保存媒体清单，逐项记录 `path`、`role`、`sha256` 与展示元数据；清单 MUST 是引用的真相源，`content_file_refs` MUST 从清单派生。
- 文章与 Memo 的 Markdown、封面与附件 MUST 继续以相对路径引用文件；Markdown MUST NOT 写入文件 id、`sha256`、存储键或绝对宿主路径。Playbook payload MUST 保留既有 `media` 逻辑路径与 `sha256` 校验字段。
- 文章正文、封面 `image`、Memo `metadata.attachments`、视频播放引用与 Playbook 二进制文件集 MUST 分别映射到 `content`、`cover`、`attachment`、`playback`、`playbook_resource` 角色。
- 角色集合 MUST 有界；新增角色 MUST 以可选字段扩展读取结果，MUST NOT 改变既有角色含义。
- Inputs: 内容写入。
- Outputs: 带固定 sha 的媒体清单与引用。

### REQ-CFR-005 — 派生引用索引

- `content_file_refs` MUST 是内容媒体清单的派生索引，MUST NOT 作为引用真相源；主键 MUST 为内容身份、角色与路径。
- 引用写入 MUST 与内容写入处于同一事务；内容删除或改名 MUST 移除或替换该内容的旧引用行。
- 索引 MUST 支持按内容身份、路径与 `sha256` 查询，并 MUST 为这三类查询建立索引。
- 读取 MUST 直接使用引用中的固定 `sha256`，MUST NOT 按路径解析“当前文件”。
- Inputs: 内容媒体清单与内容写入。
- Outputs: 可查询的固定引用行。

### REQ-CFR-006 — 重建

- 系统 MUST 提供从内容媒体清单重建 `content_file_refs` 的命令；重建 MUST 单趟扫描文章、Memo 与项目，并保留 Playbook payload 拥有的 `playbook_resource` 行。
- 重建 MUST 在单个数据库事务内读取内容快照并原子替换索引；SQLite 事务串行化并发写入，重建 MUST NOT 丢失已提交的内容。
- 重建 MUST 直接使用清单中的 `sha256`，MUST NOT 读取路径当前字节或查询路径绑定。
- 清单条目 MUST 原样进入索引：`sha256` 为空的条目保留空值，`sha256` 指向已不存在的文件记录时 MUST 跳过并计入报告的 `missingFiles`；重建 MUST NOT 伪造文件记录或引用。
- 重建 MUST 以单趟删除后重插替换索引，并报告内容数、条目数、丢失清单数与缺失文件数。
- Inputs: 内容媒体清单。
- Outputs: 与清单一致的索引与重建报告。

### REQ-CFR-007 — 回收根

- 回收 MUST 将以下集合视为根：活内容引用中的固定 `sha256`、未过期内容修订引用、宽限期内的新文件、保留类文件。
- 回收 MUST NOT 删除仍被根引用的文件记录或 blob；MUST NOT 修改内容、修订、同步基线、工具审计或公开产物。
- 修订清理 MUST 先于文件回收执行；`content_revision_files` MUST 随修订删除级联清理。
- Inputs: 固定引用、修订根、时间与保留类。
- Outputs: 根集合。

### REQ-CFR-008 — 回收执行

- 回收 MUST 支持 dry-run 与单趟执行，并记录候选、删除、跳过、未被任何文件记录命名的 blob 残留、失败与释放字节数。
- 回收 MUST 先把 blob 原子移出为 tombstone，再用条件语句复核引用并删除文件记录；记录删除被拒绝时 MUST 恢复 blob，记录删除成功后再删除 tombstone。
- 删除文件记录 MUST 在删除条件中同时复核固定引用与修订根；只在两者都不再引用该 `sha256` 时才允许删除。
- 回收 MUST 扫描 blob 根，把没有任何文件记录命名的字节（含中断删除遗留的 tombstone）记为残留；tombstone 只有在其文件记录已删除后才可清理。
- 文件缺失 MUST 记录为失败项并继续，且 MUST NOT 计入释放字节；摘要校验位于读取与修复路径（`readContentFileBytes`、`recordExistingContentFile`），回收 MUST NOT 为此重算摘要。
- 回收 MUST NOT 删除仍被未过期修订引用或保留类引用的字节。
- Inputs: 根集合与候选集合。
- Outputs: 有界存储与可核对报告。

### REQ-CFR-009 — 公开门面

- 公开门面 MUST 按内容身份、媒体哈希与角色解析固定引用，再经文件记录读取 blob；MUST NOT 按路径解析当前文件，MUST NOT 暴露存储键、绝对路径、宿主路径或数据库内部 id。
- 门面 URL MUST 包含由固定 `sha256` 派生的文件版本标识（v1 为 `v=<sha 前 12 位>`）；版本匹配时 MAY 声明长期 immutable，不匹配或缺失时 MUST 使用 `ETag` 与重新验证。
- 文件缺失或引用缺失时 MUST 返回受控 404 或不可用标记；已检测到的 `sha256` 不符 MUST 同样处理，MUST NOT 以其他字节替代。
- 门面 MUST 继续遵守公开内容可见性；草稿、私有与归档内容 MUST NOT 因文件记录而进入公开读取。
- Inputs: 公开请求。
- Outputs: 受控响应。

### REQ-CFR-010 — 内容仓库同步

- 推送 MUST 读取内容媒体清单的 `path + sha256`，经文件记录读取 blob 并校验；未登记路径 MAY 采纳一次并记录。
- 拉取 MUST 处理远端文档；附件变化 MUST 以逐项状态报告并跳过，MUST NOT 静默覆盖本地附件。
- 显式认领远端媒体 MUST 为新 `sha256` 建立或复用文件记录，并更新内容媒体清单与固定引用；MUST NOT 覆盖旧文件记录或旧 blob。
- 同一路径在远端已存在且无基线时 MUST 继续要求显式认领；MUST NOT 静默覆盖。
- 同一路径在活内容中出现不同 `sha256` 时，推送 MUST 受控报告冲突并要求唯一路径或内容对齐，MUST NOT 静默选边。
- 同步基线 MUST NOT 作为回收根；检查 MUST 保持只读，MUST NOT 建立文件记录、写清单或写引用。
- Inputs: 仓库 blob 与本地内容。
- Outputs: 同步结果与文件记录。

### REQ-CFR-011 — Playbook 二进制

- Playbook 二进制 MUST 继续按 `sha256` 内容寻址；payload 的 `media` 与 `sha256` MUST 直接作为内容媒体清单与固定引用。
- 既有 payload MUST NOT 被迁移重写；`media` 路径 MUST 继续可解析。
- 同一字节被多个对象引用时 MUST 共享同一文件记录与 blob；删除一个对象 MUST NOT 删除仍被其他对象或修订引用的字节。
- Inputs: Playbook 发布、拉取与资源写入。
- Outputs: 可解码的资源与共享文件记录。

### REQ-CFR-012 — 修订历史集成

- 未过期修订中的文件引用 MUST 作为回收根；修订 payload MUST 继续保存 `path` 与已知 `sha256`。
- 修订写入 MUST 同时写 `content_revision_files`；修订删除 MUST 级联删除对应行。
- 修订读取 MUST 优先按 `sha256` 解析文件记录；无法解析时 MUST 标记不可用，MUST NOT 阻断修订读取。
- 修订历史 MUST NOT 保存文件字节；MUST NOT 因修订清理删除仍被活内容引用的文件。
- Inputs: 修订写入、读取与清理。
- Outputs: 可解析或明确不可用的修订引用。

### REQ-CFR-013 — 迁移

- 迁移 MUST 由仓库内置迁移入口 `bun run migrate` 执行：Drizzle DDL 完成后自动运行一次性数据回填，并用 `data_migrations` 记录状态；常规部署 MUST NOT 要求额外的回填命令。
- 缺失或不符的文件 MUST 使迁移状态为 `partial` 并保留报告；修复后重跑 `bun run migrate` MUST 重试。
- 迁移 MUST 把 `content_media` 的路径与 `sha256`、内容扫描结果回填为文件记录、内容媒体清单与固定引用；MUST 校验实际字节。
- 缺失或不符的文件 MUST 记录为不可用，MUST NOT 建立虚假文件记录或虚假固定引用。
- 迁移 MUST 保留 `content_media` 直到新读写路径验证完成；回滚 MUST 保留旧表与旧路径文件。
- 回填 MUST 区分本地内容路径与 Playbook 逻辑媒体路径；MUST NOT 把两者写入同一个错误的存储根。
- 回填完成前 MAY 暂时保留旧存储键；回填完成后相同 `sha256` MUST 只有一份 blob 或一份 `playbook-legacy` 存储键，MUST NOT 同时存在两份。
- Inputs: 既有媒体身份、内容与字节。
- Outputs: 文件记录、媒体清单、固定引用与回填报告。

### REQ-CFR-014 — 上传与保留类

- 上传 MUST 返回 `sha256` 并记录文件记录、来源与保留类；上传库文件 MUST 有 `upload-library` 保留类，MUST NOT 因未被内容引用而立即回收。
- Memo 附件上传 MUST 避免与其他内容共享可覆盖路径；同一路径的新字节 MUST 由内容编辑显式固定，MUST NOT 静默改绑其他内容。
- 上传重试 MUST 幂等；失败 MUST NOT 留下半写入的文件记录、清单或引用。
- 上传库文件 MUST 保持为回收根，直到显式保留策略删除；当前实现为永久根，独立保留期尚未实现。
- Inputs: 上传请求。
- Outputs: 文件记录、`sha256` 与可读结果。

### REQ-CFR-015 — 可观测性与安全

- 系统 MUST 提供文件记录数、引用行数、未解析引用数、回收候选数与删除数的可观察计数。
- 路径 MUST 经过校验，拒绝绝对路径、父级跳转与越界目标；存储根 MUST NOT 通过公开响应或普通日志泄露。
- 失败 MUST 使用稳定错误码并指出具体路径；MUST NOT 静默删除、替换、伪造文件或忽略 `sha256` 不符。
- 回收与重建 MUST 记录开始、结束、单趟处理、失败与释放字节数，并可被管理员任务面读取。
- Inputs: 管理端、任务与日志。
- Outputs: 可核对的状态与错误。

### REQ-CFR-016 — 元数据分层

- `content_files` MUST 保存字节固有元数据：`sha256`、摘要算法、字节数、字节级 MIME、存储键、存储类别与创建时间；保留类用于区分内容文件与上传库，不随内容引用变化。存储键与存储类别 MAY 在相同字节重定位时单向更新；MUST NOT 保存随引用变化的展示名、角色、alt、caption 或上传者。
- `content_file_refs` MUST 保存引用级元数据：路径、角色、固定 `sha256`、原始文件名、路径服务 MIME 与索引时间；同一 `sha256` 可以被多个内容、路径与角色引用。
- 尺寸、时长、完整性检查与回收状态 MUST 存放在任务报告、检查记录或按需派生结果中，MUST NOT 更新不可变文件记录。
- Inputs: 上传、内容引用、媒体探针与完整性检查。
- Outputs: 分层元数据与不可变文件记录。

## Verification

### VER-CFR-001 — 统一文件记录

- Method: 对文章、Memo、项目与 Playbook 各触发一次上传与内容写入，枚举 `content_files`、`content_file_refs` 与 `content_media`。
- covers: `REQ-CFR-001`
- Pass condition: 每个唯一字节序列有且仅有一条文件记录；记录不含路径或字节；不存在路径绑定表；`content_media` 不再被写入。

### VER-CFR-002 — 固定引用与覆盖

- Method: 对同一路径依次执行同 sha 重传、新 sha 覆盖、重新保存未变化内容与显式替换；检查清单、引用与旧内容读取。
- covers: `REQ-CFR-002`
- Pass condition: 同 sha 重传不产生新记录；新 sha 覆盖产生新记录但不改已有引用；未变化内容保存保留旧 sha；显式替换才改绑；同路径不同 sha 的活内容冲突被报告。

### VER-CFR-003 — 字节存储与去重

- Method: 在两个不同内容写入相同字节；注入摘要不符、文件缺失与“记录存在但 blob 缺失”；检查 blob 数量与读取结果。
- covers: `REQ-CFR-003`
- Pass condition: 相同字节只有一份 blob 与一条文件记录；摘要不符受控失败；缺失返回不可用；同 sha 重写会重建缺失 blob。

### VER-CFR-004 — 内容媒体清单

- Method: 构造带正文图片、封面、Memo 附件、视频播放与 Playbook 二进制的内容，检查 Markdown、清单与引用。
- covers: `REQ-CFR-004`
- Pass condition: Markdown 只含相对路径；清单逐项含 path/role/sha；引用角色正确；清单不含存储键或绝对路径。

### VER-CFR-005 — 派生引用索引

- Method: 写入、改写、删除与改名内容；查询引用行；构造未变化引用与显式替换场景。
- covers: `REQ-CFR-005`
- Pass condition: 引用与内容同事务；旧行被移除或替换；按内容、路径与 sha 查询命中索引；读取直接使用固定 sha，不解析当前文件。

### VER-CFR-006 — 重建

- Method: 清空引用索引后从内容媒体清单重建；在重建期间并发写入内容；注入未解析引用。
- covers: `REQ-CFR-006`
- Pass condition: 重建结果与清单一致；并发写入不丢失；空 sha 条目保留；缺失文件记录的条目跳过并计入 `missingFiles`；丢失清单的内容计入 `skipped`；没有读取路径当前字节。

### VER-CFR-007 — 回收根

- Method: 构造活内容固定引用、未过期修订引用、宽限期新文件、保留类上传与无引用文件；执行 dry-run。
- covers: `REQ-CFR-007`
- Pass condition: 前四类均在根集合；无引用文件为候选；内容、修订、基线与审计不变。

### VER-CFR-008 — 回收执行

- Method: 运行 dry-run 与真实回收；注入文件缺失、sha 不符与并发内容写入；检查删除顺序与报告。
- covers: `REQ-CFR-008`
- Pass condition: dry-run 不删除；真实回收先把 blob 移为 tombstone、再删除文件记录、最后删除 tombstone；文件缺失记为失败并继续，释放字节按实际删除统计；根内字节不删除；无记录的 blob 与记录已删除的 tombstone 被清理，记录仍在的 tombstone 被保留。

### VER-CFR-009 — 公开门面

- Method: 请求带版本标识与旧 URL 的文章封面、正文图片、Memo 附件与 Playbook 资源；覆盖同一路径后再次请求；检查响应头。
- covers: `REQ-CFR-009`
- Pass condition: 新 URL 含 sha 版本标识并可长期缓存；旧 URL 使用 ETag 重新验证；响应不含存储键或宿主路径；缺失返回 404；草稿不公开。

### VER-CFR-010 — 内容仓库同步

- Method: 执行检查、推送、拉取、同路径无基线认领、双侧改动与同路径不同 sha；检查文件记录、清单与基线。
- covers: `REQ-CFR-010`
- Pass condition: 拉取建立新记录并更新清单而不覆盖旧记录；推送校验 sha；冲突需认领或对齐；检查只读；基线不阻止回收。

### VER-CFR-011 — Playbook 二进制

- Method: 发布含二进制资源的对象；用同一字节发布第二个对象；解码既有 payload；删除一个对象。
- covers: `REQ-CFR-011`
- Pass condition: 两个对象共享文件记录与 blob；旧 payload 可解码；删除一个对象不删除仍被引用的字节。

### VER-CFR-012 — 修订历史集成

- Method: 写入带附件的修订；覆盖附件；读取修订；运行修订清理与回收；删除文件记录。
- covers: `REQ-CFR-012`
- Pass condition: 修订保存 path 与 sha；未过期引用不被回收；过期后可回收；缺失时标记不可用且不阻断读取。

### VER-CFR-013 — 迁移

- Method: 用包含本地路径、Playbook 路径、缺失文件与 sha 不符的 `content_media` 样本执行 `bun run migrate`；再次执行同一命令；修复缺失后重跑；再执行回滚。
- covers: `REQ-CFR-013`
- Pass condition: 一次 `bun run migrate` 完成 DDL 与回填，无额外命令；无问题时 `data_migrations` 为 `applied` 且下次为 `skipped`；缺失或不符为 `partial` 并可重试；`content_media` 保留到验证完成；回滚保留旧表与旧路径文件。

### VER-CFR-014 — 上传与保留类

- Method: 上传未引用文件、Memo 同名附件、重试上传与失败上传；检查保留类与半写入。
- covers: `REQ-CFR-014`
- Pass condition: 上传库文件不被立即回收；Memo 覆盖不改绑其他内容；重试幂等；失败不留半写入。

### VER-CFR-015 — 可观测性与安全

- Method: 检查管理端计数、回收/重建报告、错误响应与日志；尝试绝对路径、父级跳转与越界路径。
- covers: `REQ-CFR-015`
- Pass condition: 计数与报告可读；非法路径被拒绝；存储键不出现在公开响应或普通日志；失败指出路径且不静默处理。

### VER-CFR-016 — 元数据分层

- Method: 用同一份字节在两个内容以不同路径与文件名引用；执行尺寸探针与完整性检查；检查文件记录、引用与任务报告。
- covers: `REQ-CFR-016`
- Pass condition: 文件记录只有一行且只含字节固有元数据；引用各有自己的路径、展示名与 MIME；探针与检查不更新文件记录；路径、角色、alt 与 caption 不在文件记录中。

## Related ADRs

- [ADR 0058: 文件记录不可变，内容引用固定 sha，引用索引可重建](../../adr/0058-immutable-file-records-and-derived-reference-index.md)

## Visual Evidence

- None

## References

- `./IMPLEMENTATION.md`
- `./HISTORY.md`
- [设计分析备忘录](../../content-file-records-design.md)
- `docs/specs/content-git-sync/SPEC.md`
- `docs/specs/content-revision-history/SPEC.md`
- `docs/specs/style-playbook-authoring/SPEC.md`
- `docs/adr/0057-content-revision-history-in-database.md`
