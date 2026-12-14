---
status: proposed
---

# ADR 0058：文件记录不可变，内容引用固定 sha，引用索引可重建

## 背景

改造前，内容库把媒体身份压缩为 `content_media` 的一行：`path → sha256`，同名写入用 upsert 覆盖（`src/server/services/media-identity.ts:27`）。读取时按路径解析“当前文件”，因此覆盖会静默改变已有内容看到的字节。这套模型不能支持三个正在出现的要求。

第一，**覆盖没有历史**。改造前，Memo 附件上传按调用方文件名写入 `Memos/assets/<filename>`，同名直接覆盖（`src/server/routers/memos.ts:1886`、`:1891`）；仓库拉取也会用远端字节覆盖本地路径并刷新身份（`src/server/services/content-repo-sync.ts:1278`、`:1280`）。覆盖后旧字节没有任何数据库记录，内容修订历史只能保存 `path + sha256`，无法恢复或核对旧字节。

第二，**公开缓存假设了不存在的不可变性**。改造前，公开门面按“路径 + 角色”的哈希生成 URL（`src/lib/public-media.ts:336`），响应声明 `cache-control: public, max-age=31536000, immutable`（`src/server/public-media.ts:1222`）。同一路径被覆盖后 URL 不变，客户端与 CDN 会继续使用旧字节一年。存储层允许覆盖，缓存层却承诺不可变，两者矛盾。

第三，**没有固定引用**。内容只保存路径，读取时再解析当前文件；要回答“这份文件是否还被引用”，现在必须扫描文章正文、封面、Memo 附件、Playbook payload 与仓库基线。没有一张可重建的引用索引，也没有把未过期修订引用作为回收根的机制。内容修订历史已经明确要求未过期修订引用成为未来媒体回收的根（`REQ-CRH-014`）。

同时，现有表面已经在不同程度上接近内容寻址：Playbook 二进制按 `playbook-media/<kind>/<slug>/<sha256>` 存放（`src/server/services/playbook-content-store.ts:88`、`:100`）；管理端/MCP 上传使用唯一文件名（`src/server/services/media-tool-service.ts:136`）；内容仓库基线保存 `sha256` 与远端 blob sha（`src/server/services/content-repo-sync.ts:278`、`:279`）。把它们统一到一个文件模型，比继续维护一张按路径 upsert 的媒体表更符合既有方向。

## 决定

采用“不可变文件记录 + 内容固定引用 + 可重建引用索引”的模型。**不建立路径绑定表，也不在读取时解析“路径当前指向谁”。**

- **`content_files` 是不可变的文件身份表**，以 `sha256` 为主键，一行对应一份唯一字节序列，保存字节固有元数据：摘要算法、字节数、字节级 MIME、存储键与存储类别、创建时间；不保存路径，不保存字节，也不保存随引用变化的展示名、角色或 alt。`sha256`、字节数与 MIME 不可变；存储键/类别只允许同字节重定位，保留类只允许升级。相同字节只存一份，天然去重。
- **`content_file_refs` 是固定引用索引**，按 `(content_kind, content_id, role, path)` 记录内容在某个路径上固定的 `sha256`，以及该引用的展示名与路径 MIME。引用在内容保存时写入，未变化引用保留原 sha；它不是“当前文件”的查询结果。
- **引用真相源是内容媒体清单**：文章、Memo 与项目在内容元数据中保存 `(path, role, sha256, originalName, mime)` 清单；Playbook payload 已经保存 `media` 与 `sha256`。`content_file_refs` 从清单派生，可以从内容重建，不依赖文件表或路径的当前字节。
- **`content_revision_files` 是修订根索引**，随内容修订写入，随修订过期级联删除。未过期修订引用的 sha 是回收根；修订读取优先按 sha 解析文件记录，找不到时标记不可用。
- **字节按 sha256 内容寻址存放**，写入使用临时文件加原子重命名，已有 blob 不被截断或覆盖。数据库只保存身份、固定引用与修订根，继续满足“媒体文件不存进数据库”（`REQ-CGS-001`）。
- **覆盖不改变已有引用**。新字节产生新文件记录；只有显式的内容编辑才会把该路径的引用改到新 sha。内容保存必须保留未变化引用的旧 sha，不得因路径文件当前字节变化而静默改绑。
- **回收以字节为单位**。根集合为活内容引用里的 sha、未过期修订引用、宽限期内的新文件与 `retention_class=upload-library` 的文件；先清理修订，再删除无引用文件记录与 blob。回收支持 dry-run 与单趟条件删除，每个文件删除前复核引用；回收同时扫描 blob 根，清理没有任何记录命名的残留与中断删除遗留的 tombstone，记录仍在的 tombstone 视为最后一份字节并保留。
- **公开门面按引用解析**：内容身份 + 媒体哈希 → 固定引用 → 文件记录 → blob。v1 URL 增加 `?v=<sha 前 12 位>` 文件版本段；带版本段且与引用一致的响应可以继续使用长期 immutable 缓存，旧 URL 或版本段不匹配时使用 ETag 与重新验证。响应不得包含存储键、绝对路径或宿主路径。
- **内容仓库同步映射到同一模型**。推送读取内容媒体清单的 `path + sha256`；拉取处理远端文档并对附件变化逐项报告、跳过；显式认领才为新 sha 建立或复用文件记录并更新清单，不覆盖旧记录；检查保持只读；同步基线不是回收根。同一路径在活内容中出现不同 sha 时，推送必须受控报告冲突，要求唯一路径或对齐内容。
- **Playbook 二进制继续内容寻址**。既有 payload 的 `media` 与 `sha256` 直接作为引用，迁移不重写 payload；同一 sha 被多个对象引用时共享文件记录与 blob。

## 考虑过的方案

- **保留 `content_file_paths` 可变绑定**：能按路径解析当前文件；但读取时又引入“现在指向谁”，覆盖会静默影响旧内容，而且多一张可变表。否。
- **路径版本化文件表**：文件行是 `(path, version)`，当前取最大版本；表更少，但文件身份变成路径加版本，相同字节在不同路径重复行，去重只在 blob 层。可作为备选，不推荐。
- **内容直接保存文件 id**：跨内容隔离最精确，但 Markdown 与内容仓库不再可移植，三方合并、公开 URL 与 Playbook payload 都要改。否，至少 v1 不做。
- **路径也不可变，覆盖必换新路径**：公开缓存最安全，但内容仓库使用固定 `assets/<file>` 布局；拉取远端改写后必须把本地引用改到新路径，再推送回不同远端路径，双向同步无法收敛。否。
- **只建引用索引，不建文件表**：能回答“内容引用了哪个 sha”，但不能回答“这份 sha 是否还存在”，也无法校验字节。否。
- **不建表，读取时哈希路径文件**：实现最简单，但每次读取都要读全文件，无法支持修订根与回收。否。

## 后果

- 新增 `content_files`、`content_file_refs` 与（修订历史落地后的）`content_revision_files`；`content_media` 在一个双写与回退窗口后退役。没有路径绑定表。
- 内容保存必须携带并维护媒体清单；新增写入路径必须被边界检查拦截。清单是内容的一部分，随内容仓库与修订 payload 保存。
- 上传、内容写入、仓库拉取、Playbook 资源写入与修订写入都必须经过统一记录服务；覆盖只建立新文件记录，不修改已有引用。
- 公开门面 URL 使用 `?v=` 文件版本段；旧 URL 继续可读，但不再承诺字节不变。
- 回收任务成为常规运维面：dry-run、单趟条件删除、报告、修订清理顺序与保留类策略都需要可观察状态。
- 同一路径被多个内容固定为不同 sha 时，仓库推送会冲突；必须通过唯一上传路径或内容对齐解决，不能静默选边。
- 旧 `content_media` 行、旧路径文件与 Playbook 旧存储键需要回填与验证；缺失或 sha 不符的文件标记不可用，不伪造记录。
- 术语表在 ADR 接受后补充“文件记录”“内容媒体清单”“固定引用”“文件版本段”等词条；本 ADR 不修改术语表。

## 需要主人决定的事项

- 内容媒体清单放在 `posts.metadata.media`（已采用）还是专用列/独立表。
- 文件身份采用 `sha256` 主键（已采用）还是 `uuid` 主键加 `sha256` 唯一索引。
- 公开 URL 使用 `?v=` 查询参数（已采用）还是路径段形式。
- 上传库是否用 `retention_class=upload-library` 保留未被内容引用的文件；若保留，独立保留期是多少（当前实现为永久根）。
- Memo 附件改为唯一文件名（已采用）还是按 Memo 分目录。
- `content_media` 是否在同一发布删除，还是保留一个发布周期。
- 路径文件是否继续作为兼容投影，还是读取与推送全部改走 blob 后移除。

## 参考

- [设计分析备忘录](../content-file-records-design.md)
- [内容文件记录契约](../specs/content-file-records/SPEC.md)
- `docs/specs/content-git-sync/SPEC.md`
- `docs/specs/content-revision-history/SPEC.md`
- `docs/adr/0057-content-revision-history-in-database.md`
- `docs/specs/style-playbook-authoring/SPEC.md`
- `src/server/services/media-identity.ts`
- `src/server/services/content-repo-sync.ts`
- `src/server/services/playbook-content-store.ts`
- `src/server/public-media.ts`
- `src/lib/public-media.ts`
