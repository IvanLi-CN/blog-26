# 不可变文件记录与固定引用

> 设计分析备忘录。结论用于 [ADR 0058](./adr/0058-immutable-file-records-and-derived-reference-index.md) 与 [内容文件记录契约](./specs/content-file-records/SPEC.md)；实现状态见 [IMPLEMENTATION](./specs/content-file-records/IMPLEMENTATION.md)。本文件只记录设计与取舍，不修改代码、迁移或运行时配置。内容修订历史契约（`docs/specs/content-revision-history/SPEC.md` 与 `docs/adr/0057-content-revision-history-in-database.md`）当前位于父工作区且未提交，本工作树中的交叉引用以合入后的路径为准。

## 结论

建议实施，但不再保留“路径当前指向谁”的可变绑定。

1. **文件记录是字节，不是路径。** `content_files` 以 `sha256` 为主键，一行对应一份唯一字节序列；路径不是文件身份，也不进入文件表。
2. **内容是“路径 + sha”的固定引用。** 内容保存时把每个媒体引用的 sha 固定进内容媒体清单；`content_file_refs` 是这份清单的派生索引。读取、门面与回收都按引用里的 sha 解析，不按路径解析当前文件。
3. **没有 `content_file_paths`。** 覆盖不会改变任何已有引用：新字节产生新文件记录，只有显式的内容编辑才会把引用改到新 sha；未变化引用在保存时保留原 sha，不因路径文件被覆盖而静默改绑。

推荐模型只有两张核心表：

- `content_files`：不可变的文件记录，按 `sha256` 去重；保存字节固有元数据，不保存路径，不保存字节。
- `content_file_refs`：内容身份、角色、路径与固定 `sha256` 的引用索引；从内容媒体清单重建。
- `content_revision_files`：修订根索引，属于内容修订历史主题，随修订过期级联删除。

## 现状证据

当前实现把媒体身份压缩成一张按路径 upsert 的表，读取时按路径解析当前文件。

- `content_media` 以 `path` 为主键保存 `sha256`、字节数与 MIME，`recordMediaIdentity` 使用 `onConflictDoUpdate` 覆盖同一路径的身份（`src/lib/schema.ts:1558`、`src/server/services/media-identity.ts:27`）。这是“路径当前指向当前字节”的声明，不是文件版本历史。
- Memo 附件上传使用调用方文件名写入 `Memos/assets/<filename>`，同名写入直接覆盖（`src/server/routers/memos.ts:1875`、`:1886`、`:1891`），并且上传路径没有调用 `recordMediaIdentity`；身份要等到推送时才被懒采纳（`src/server/services/content-repo-sync.ts:211`、`:218`）。从未推送过的 Memo 附件可以完全没有 `content_media` 行。
- 管理端与 MCP 上传使用时间戳加 UUID 的唯一文件名，落在 `public/uploads/images`，同样不登记 `content_media`（`src/server/services/media-tool-service.ts:121`、`:136`、`:137`）。`listMedia` 把这个目录当作可复用上传库（`src/server/services/media-tool-service.ts:146`），因此“未被内容引用”不等于“可以删除”。
- Playbook 二进制已经按内容寻址存放在 `playbook-media/<kind>/<slug>/<sha256>`，并把逻辑媒体路径登记进同一张 `content_media`（`src/server/services/playbook-content-store.ts:88`、`:100`、`:104`）。同一张路径表因此混合了本地内容路径与 Playbook 逻辑媒体路径。
- 仓库推送读取内容引用的路径，按实际字节校验身份；未登记时采纳一次，sha 不符则受控失败（`src/server/services/content-repo-sync.ts:194`、`:211`、`:218`）。拉取用远端字节覆盖本地路径并刷新身份（`src/server/services/content-repo-sync.ts:1255`、`:1278`、`:1280`）。基线保存 `sha256` 与远端 blob sha（`src/server/services/content-repo-sync.ts:278`、`:279`），它是同步状态，不是内容引用。
- 公开门面按“路径 + 角色”的哈希生成 `mediaHash`（`src/lib/public-media.ts:336`、`:397`），请求时按内容身份找到引用并直接从 `getLocalPath(sourcePath)` 读取（`src/server/public-media.ts:1460`、`:1247`）。响应声明 `cache-control: public, max-age=31536000, immutable`（`src/server/public-media.ts:1222`）。也就是说，**门面已经假设 URL 对应不可变字节，但存储层允许同名覆盖**；覆盖后同一 URL 会继续被缓存一年。
- 内容修订历史要求 payload 保存 `path` 与已知 `sha256`，并要求未过期修订引用成为未来媒体回收的根（`REQ-CRH-005`、`REQ-CRH-014`）。只按路径保存“当前媒体”的实现无法满足这个要求：覆盖后旧修订只能看到新字节。

## 假设逐条分析

### 1. 不可变文件表

方向成立，但文件记录里不应有“当前路径”。

- **文件记录身份不可变**：一行一旦写入，不更新 `sha256`、字节数或 MIME；`storage_key`/`storage_class` 只允许在相同字节重定位到 canonical blob 时单向更新，`retention_class` 只允许升级。
- **字节不可变**：字节按 sha 内容寻址存放；写入使用临时文件加原子重命名，已有 blob 不被截断或覆盖。
- **路径是引用的属性**：路径写在 `content_file_refs` 与内容媒体清单里，不写在文件记录里。同一份字节可以被多个内容以不同路径引用；文件表仍然只有一行。
- **没有“当前”指针**：内容引用固定到 sha。路径文件被覆盖不会改变任何已有引用；只有内容编辑才会写入新的引用。
- **重传与覆盖共存**：同一 sha 的重传是幂等操作；新 sha 的覆盖产生新文件记录。旧内容继续引用旧 sha，直到它被显式编辑。

如果路径也作为身份（每个路径只能有一条文件记录），覆盖就必须换新路径，或者改写旧记录。前者与内容仓库固定 `assets/<file>` 布局冲突，后者违反不可变。因此路径必须是引用的标签，不是文件身份。

### 2. 可重建引用索引

方向成立，但索引必须固定 sha，而不是在读取时解析当前文件。

- 内容媒体清单保存 `(path, role, sha256)`；`content_file_refs` 从清单派生，重建不需要查询“路径当前是谁”。
- 引用索引与内容写入同事务；未变化引用保留原 sha，新引用在保存时解析一次并固定。
- 未过期修订引用的是历史 sha，不在当前内容引用里；必须有独立的修订根索引。
- 回收以字节（sha）为单位。同一 sha 可以被多个内容、多个路径与多条修订共享；只要还有一个根，字节就不能删。

### 3. 统一现有表面

可以在元数据与索引层统一，但不能把保留语义抹平。

| 表面 | 当前形态 | 统一后的引用 | 保留语义 |
| --- | --- | --- | --- |
| 文章正文图片 | Markdown 相对路径 | `content_file_refs(role=content, path, sha)` | 随内容编辑固定或更新 |
| 文章封面 | `posts.image` | `role=cover` | 同上 |
| Memo 正文图片 | Markdown 相对路径 | `role=content` | 同上 |
| Memo 附件 | `metadata.attachments[].path` | `role=attachment` | 附件新增/移除属于内容修订 |
| Playbook 二进制 | `playbook-media/<kind>/<slug>/<sha>` + payload `media` | `role=playbook_resource` | 内容寻址；旧 payload 不重写 |
| 仓库同步媒体 | 内容路径 + 基线 sha | 引用里的 `path + sha` | 基线不是回收根；检查只读 |
| 管理端/MCP 上传 | `public/uploads/images/<unique>` | 文件记录 `retention_class=upload-library` | 未被内容引用时仍保留 |
| 公开门面 | `kind + slug + mediaHash` | 引用行 → 文件记录 | URL 不暴露存储键 |

## 推荐数据模型

字节仍存放在文件系统；数据库只保存文件记录、固定引用与修订根。没有路径绑定表。

```sql
-- 不可变文件记录：一份唯一字节序列一行，按内容寻址；不保存路径。
CREATE TABLE content_files (
  sha256 TEXT PRIMARY KEY,
  hash_algo TEXT NOT NULL DEFAULT 'sha256',
  bytes INTEGER NOT NULL,
  mime TEXT,                       -- 字节级嗅探/校验结果
  storage_key TEXT NOT NULL,       -- 相对 blob 根，例如 ab/abcdef...；不进入公开响应
  storage_class TEXT NOT NULL,     -- blob | playbook-legacy | local-legacy
  retention_class TEXT NOT NULL,   -- content | upload-library
  created_at INTEGER NOT NULL
);

-- 固定引用索引：内容在保存时把路径固定到 sha；从内容媒体清单重建。
CREATE TABLE content_file_refs (
  content_kind TEXT NOT NULL,      -- post | memo | project | playbook_topic | playbook_project | playbook_policy
  content_id TEXT NOT NULL,        -- posts.id 或 Playbook 的 kind:slug
  role TEXT NOT NULL,              -- cover | content | attachment | playback | playbook_resource
  path TEXT NOT NULL,              -- 内容里的路径标签，不是文件身份
  sha256 TEXT,                     -- 保存时固定的字节身份；未解析为 NULL
  original_name TEXT,              -- 该引用的展示名，可与文件字节无关
  mime TEXT,                       -- 该路径的服务 MIME
  indexed_at INTEGER NOT NULL,
  PRIMARY KEY (content_kind, content_id, role, path)
);
CREATE INDEX content_file_refs_sha ON content_file_refs(sha256);
CREATE INDEX content_file_refs_path ON content_file_refs(path);
CREATE INDEX content_file_refs_content ON content_file_refs(content_kind, content_id);

-- 修订根：由内容修订历史在同一事务写入，随修订删除级联清理。
CREATE TABLE content_revision_files (
  revision_id TEXT NOT NULL REFERENCES content_revisions(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  sha256 TEXT,
  role TEXT NOT NULL,
  PRIMARY KEY (revision_id, path, role)
);
CREATE INDEX content_revision_files_sha ON content_revision_files(sha256);
```

`content_revision_files` 属于内容修订历史主题；本主题只定义它对回收的根语义。若文件模型先落地，该表在修订历史落地时补建，并从仍保留的修订 payload 回填未过期行。

### 内容媒体清单

`content_file_refs` 是派生索引，不是引用真相源。引用真相源是内容本身携带的媒体清单：

```json
{
  "media": [
    {
      "path": "./assets/cover.png",
      "role": "cover",
      "sha256": "…",
      "originalName": "cover.png",
      "mime": "image/png"
    }
  ]
}
```

- 文章、Memo 与项目把清单保存在内容元数据（例如 `posts.metadata.media` 或专用列）；Playbook 的 payload 已经保存 `media` 与 `sha256`，直接作为清单。
- 清单是内容的一部分，随内容仓库同步与修订 payload 保存；`content_file_refs` 可以从清单重建。
- 清单只保存 `path`、`role`、`sha256` 与展示元数据，不保存存储键或绝对路径。
- 新内容保存时，未变化引用保留清单里的旧 sha；只有新增路径或显式替换才解析并固定新 sha。**保存操作不得因为路径文件当前字节变化而静默改绑未变化引用。**

### 不变量

1. `content_files` 的 `sha256`、`hash_algo`、字节数、字节级 MIME 与 `created_at` 一旦写入不可变；`storage_key`/`storage_class` 只允许同字节重定位，`retention_class` 只允许升级。
2. `content_files.sha256` 必须等于 `storage_key` 指向字节的 sha；不符时记录不可用，不覆盖。
3. `content_file_refs` 的主键是内容身份、角色与路径；`sha256` 是保存时固定的文件身份，不是读取时解析结果。
4. `content_file_refs` 可以从内容媒体清单重建；删除全部引用行再重建，结果必须与清单一致。
5. 内容写入与引用行写入同事务；内容提交而引用缺失是不允许的状态。
6. 内容保存必须保留未变化引用的既有 sha；只有新增引用或显式替换才改变 `sha256`。
7. 同一路径在活内容中的多个引用必须指向同一 `sha256`，或在写入时分配唯一路径；冲突必须受控报告，不得静默选边。
8. 回收根 = 活内容引用里的 sha ∪ 未过期修订引用 ∪ 宽限期新文件 ∪ `retention_class=upload-library` 的文件。
9. 回收不得删除仍被根引用的字节；不得删除内容、修订、同步基线或修订行。
10. 公开响应不得包含 `storage_key`、绝对路径、宿主路径或数据库内部 id。

## 身份、去重与不可变性

- **文件身份是 `sha256`**。文件表以 sha 为主键；相同字节只存一份，天然去重。不需要 uuid：内容引用按 `path + sha256` 固定，修订按 `sha256` 解析，sha 已经足够作为稳定身份。
- **路径不是身份**。路径是引用标签；同一份字节可以在多个内容、多个路径下被引用，文件表仍然只有一行。
- **同一 sha 的重传是幂等**。文件记录已存在时不产生新行、不产生新 blob、不改变 `created_at`。
- **新 sha 的覆盖产生新文件记录**。旧记录保留；旧内容继续引用旧 sha，直到内容被显式编辑。
- **哈希算法升级**：v1 固定 sha256；未来若引入新算法，新增 `hash_algo` 或新表，不改变既有行的含义。
- **字节级 MIME 属于文件记录，展示名与路径级 MIME 属于引用**。同一份字节在不同引用下可以有不同的展示名与服务 MIME；文件记录只保存字节固有元数据。
- **元数据分层**：文件记录保存字节固有元数据（摘要算法、字节数、字节级 MIME、存储键与类别、创建时间）；引用保存路径、角色、展示名、路径 MIME 与固定 sha；尺寸、时长、完整性检查与回收状态属于任务报告或按需派生结果，不写回文件记录。

## 内容如何引用文件

文章与 Memo 的 Markdown 继续保存相对路径，但路径只用于定位与展示；真正的文件身份在内容媒体清单的 `sha256` 里。Playbook payload 保留既有 `media` 路径与 `sha256` 校验字段。理由：

- 内容仓库是内容库的对等副本，Markdown 必须保持可读、可移植；把 uuid 写进正文会破坏仓库布局与三方合并。
- 公开门面已经按内容身份与路径哈希解析；路径是现有公开契约的一部分。
- 内容修订 payload 已经要求保存 `path + sha256`；内容清单把同一事实放到活内容上，使引用不再依赖读取时的“当前文件”。
- 读取不再问“这个路径现在指向谁”；它只问“这个内容在这个路径上固定的是哪个 sha”。

引用角色映射：

| 内容字段 | 角色 | 固定方式 |
| --- | --- | --- |
| 文章/Memo 正文 Markdown | `content` | 保存时按路径查清单；未变化保留旧 sha，新路径解析一次 |
| 文章封面 `image` | `cover` | 同上 |
| Memo `metadata.attachments[].path` | `attachment` | 同上；展示名来自附件元数据 |
| 视频播放引用 | `playback` | 同上 |
| Playbook 二进制文件/资源 | `playbook_resource` | payload 的 `media` + `sha256` |
| 管理端上传库 | 无引用 | 只建文件记录，`retention_class=upload-library` |

## 引用索引的构建与重建

### 增量写入

内容写入事务内完成：

1. 读取该内容上一版媒体清单。
2. 解析写入后的内容，得到 `(path, role)` 集合。
3. 对每个路径：
   - 如果上一版清单已有同一路径且内容没有显式替换，保留旧 `sha256`。
   - 如果是新增路径，使用上传返回的 sha；没有上传结果时读取路径文件并计算 sha，建立或复用文件记录。
   - 如果路径文件缺失或 sha 不符，写 `NULL` 并记录未解析。
4. 用新集合替换该内容的旧引用行（先删后插，或按主键 upsert 后删除多余行）。
5. 提交内容、清单与引用。

覆盖上传本身不修改任何内容引用；它只建立新文件记录。内容引用只有在内容被显式保存并替换该路径时才改变。

### 重建

重建只重建 `content_file_refs`，不解析路径的“当前文件”，也不创建文件记录。

1. 在单个 SQLite 事务内读取 `posts` 快照；SQLite 事务串行化并发写入。
2. 删除所有非 `playbook_resource` 引用，保留 Playbook payload 拥有的行。
3. 扫描文章、Memo 与项目的内容媒体清单（`metadata.media` 或专用列）；项目正文按 Markdown 扫描。
4. 每个 `(content_kind, content_id, role, path, sha256)` 直接写入正式表；不查询路径绑定，不读取路径当前字节。
5. 记录内容数、引用数、跳过数与缺失文件；提交事务后与增量索引按同一键集合比对。

Playbook 引用由对象 payload 的写入路径维护，不在 `rebuild` 中重新解码；删除内容行留下的非 Playbook 引用会被本次重建清除。

重建的输入是内容媒体清单，不是文件表，也不是路径的当前字节。因此重建结果是确定的；清单缺失或未解析时报告，不伪造文件。

## 回收程序

### 根集合

```text
roots =
  { r.sha256 | r ∈ content_file_refs }                    -- 活内容固定引用
  ∪ { r.sha256 | r.revision_id ∈ 未过期修订 }              -- 修订根
  ∪ { f.sha256 | f.created_at ≥ now - grace }              -- 在途上传
  ∪ { f.sha256 | f.retention_class = 'upload-library' }    -- 保留类上传
```

- 回收直接读引用里的 sha，不解析路径，也不问“路径当前指向谁”。
- 修订根按 `created_at >= now - 30d` 计算；修订清理先删除过期修订行，`content_revision_files` 级联删除后再回收。
- 宽限期建议 24 小时，覆盖“上传完成但内容尚未保存”的窗口；宽限期是常量，不随请求变化。
- 上传库是否整体保留是保留策略问题；若保留，`retention_class=upload-library` 的文件不参与回收，只按独立保留期清理。

### 执行

1. dry-run：计算候选文件、候选字节数与未解析引用，输出报告，不删除。
2. 删除无引用文件：`content_files` 中 sha 不在根集合的文件行。
3. 删除 blob：文件行删除后，按 `storage_key` 删除字节；删除失败时恢复文件记录并单独报告。
4. 单趟遍历候选；每个文件用条件删除语句复核引用后再删行，随后删除 blob；新文件在快照之后创建时不进入候选。
5. 记录候选、删除、跳过、失败与释放字节数；失败项保留并在下次重试。

顺序必须是“先修订清理，再文件回收”；反过来会把仍被未过期修订引用的字节删掉。字节缺失时记录并删除行；sha 不符时隔离文件并报告，不直接删除，避免把损坏当成可回收。

## 内容仓库同步

- **推送**：读取内容媒体清单的 `path + sha256`，从文件记录读取 blob 并校验 sha；未登记路径按现有逻辑采纳一次并记录。基线继续保存 `sha256` 与 `remoteSha`；基线不是回收根。
- **拉取**：远端 blob sha → 字节 → 计算 sha256 → 写入 blob（若不存在）→ 建立文件记录（若不存在）→ 更新内容媒体清单与内容 → 写入修订与引用。旧文件记录不覆盖。
- **路径冲突**：远端同路径已有且无基线时继续要求显式认领；认领后内容清单指向远端 sha，旧记录保留。同一路径在活内容中出现不同 sha 时，推送必须受控报告冲突，要求分配唯一路径或对齐内容，不得静默选边。
- **检查**：保持只读，不建立文件记录、不写清单、不写引用（`REQ-CGS-007`）。
- **Playbook**：二进制继续内容寻址；payload 的 `media` 与 `sha256` 直接作为引用。迁移不重写既有 payload；同一 sha 被多个对象引用时共享文件记录与 blob。

## 公开媒体门面

门面已经按内容身份（`kind + slug`）与 `mediaHash` 找到引用（`src/server/public-media.ts:1460`），因此可以改为：

1. 由 `(kind, slug, mediaHash)` 找到 `(content_id, path, role)`。
2. 查询 `content_file_refs` 得到固定 `sha256`；查询 `content_files` 得到 `storage_key`。
3. 从 blob 根读取字节；响应头使用 `ETag: "<sha256>"`。
4. URL 增加由 sha 派生的文件版本段（例如 `f-<sha 前 12 位>`）；带版本段且与引用一致的请求可以继续声明长期 immutable 缓存；旧 URL 或版本段不匹配时使用 `must-revalidate` 与 ETag，不能继续声明一年 immutable。
5. 缺失引用或文件时返回受控 404，不使用其他字节替代。

这样公开 URL 不包含 `storage_key`、绝对路径或宿主路径；sha 是内容摘要，不是秘密。若主人不希望改变公开 URL 形状，替代方案是保留现有 URL 但取消 `immutable` 并强制 ETag 重新验证；代价是 CDN 命中率下降。

## 与内容修订历史的关系

- 修订 payload 继续保存 `path` 与已知 `sha256`（`REQ-CRH-005`、`REQ-CRH-014`）；不保存字节。
- 修订写入时同时写 `content_revision_files`，把该修订引用的路径与 sha 登记为根；修订删除时级联删除。
- 读取修订时优先按 `sha256` 查 `content_files`；找到则可用，找不到则标记不可用，不阻断修订读取。
- 三十天保留期内，旧文件记录与 blob 不被回收；过期后由回收任务按根集合释放。
- 修订历史不替代文件表：修订回答“内容当时引用了什么”，文件表回答“这份字节是否还在”。两者通过 `path + sha256` 关联。

## 迁移与 rollout

### 阶段

1. **扩展**：新增 `content_files`、`content_file_refs`（以及修订历史落地后的 `content_revision_files`）；保留 `content_media`。
2. **回填**：由 `bun run migrate` 在 DDL 后自动执行；按 `content_media` 与内容扫描建立文件记录与内容媒体清单，为每个内容写入固定引用，报告缺失与不符。
3. **双写**：内容保存同时写清单与引用；读取优先引用，缺失时回退 `content_media`。
4. **切换**：读取全部走引用与文件记录；停止写 `content_media`；保留旧表一个发布周期用于回滚。
5. **回收**：先 dry-run，再启用每日回收；回收排在修订清理之后。
6. **收尾**：删除 `content_media` 与兼容读取；路径文件降级为兼容投影，或在验证后移除。

### 回填细节

- **执行入口**：DDL 与一次性回填都由 `bun run migrate` 完成；`data_migrations` 记录 `content-files-v1` 的 `applied`/`partial`。无问题时再次执行会跳过；`partial` 会在下次 `bun run migrate` 重试。`scripts/content-files-migrate.ts` 只用于干跑和诊断，不是常规部署步骤。
- `content_media` 的 `path` 可能是本地内容路径（`blog/assets/...`、`Memos/assets/...`），也可能是 Playbook 逻辑媒体路径（`<kind>/<slug>/<sha256>`）。回填必须按来源选择读取根：本地内容用 `getLocalPath(path)`，Playbook 用 `playbook-media/<path>`。
- 对每个内容，扫描正文、封面、附件与 Playbook payload，建立 `(path, role, sha256)` 清单；sha 优先取 `content_media`，缺失时读取文件并计算。
- 缺失文件：记录为不可用，不建立文件记录；清单可以保留空 sha，由读取面报告不可用。
- sha 不符：记录冲突，不覆盖 blob；保留旧文件供人工核对。
- 管理端上传：扫描内容引用与 `public/uploads/images`；被引用文件登记为普通文件；未被引用文件登记为 `retention_class=upload-library`。
- Playbook：既有字节已经按 sha 寻址；回填可以复制到统一 blob 根以获得跨来源去重，也可以暂时保留 `playbook-media` 作为 `storage_key`，后续再迁移。两种方式都必须保留 payload 的 `media` 路径可解析。
- 硬链接风险：如果路径文件硬链接到 blob，任何原地 `writeFile` 截断都会破坏 blob。迁移必须使用复制，或先把所有路径写入改为“临时文件 + rename”；后者是推荐的统一写入方式。

### 验证

- 按来源统计：文件记录数、引用行数、未解析数、缺失数、sha 冲突数。
- 对每个内容清单比较 `path + sha256` 与引用行；对每个文件记录比较实际字节 sha。
- 重建引用索引，与增量索引比较摘要。
- 公开门面抽查文章封面、正文图片、Memo 附件、Playbook 资源与仓库拉取后的路径。
- 推送/拉取 dry-run：确认未登记路径被采纳、sha 不符受控失败、检查不写库。
- 回收 dry-run：确认未过期修订引用的字节不在候选内，保留类上传不在候选内。

## 可能出错的地方

| 风险 | 触发 | 影响 | 缓解 |
| --- | --- | --- | --- |
| 共享路径不同 sha | 两个内容引用同一路径但固定不同 sha | 推送同一仓库路径冲突 | 写入时检测并要求唯一路径或对齐内容；冲突受控报告 |
| 清单漂移 | 内容保存未合并旧清单、手工改库 | 引用与内容不一致 | 保存时保留未变化引用；重建比对摘要 |
| 孤儿文件 | 上传后内容未保存、内容删除 | 字节占用磁盘 | 宽限期 + 回收报告；上传库单独保留 |
| 重复 blob | 回填复制、Playbook 旧路径 | 磁盘放大 | 按 sha 去重；回填前检查 `content_files`；验证后清理旧副本 |
| 覆盖误改绑 | 保存时重新解析路径 | 旧内容看到新字节 | 未变化引用保留旧 sha；只有显式替换才改绑 |
| 回收竞争 | 内容保存与回收并发 | 误删刚被引用的字节 | 引用与内容同事务；回收事务内复核根；宽限期 |
| 修订边界 | 修订清理与回收顺序错误 | 删除仍被未过期修订引用的字节 | 先清理修订，再回收；修订根索引级联删除 |
| 仓库冲突 | 远端同路径改写、无基线 | 覆盖或丢字节 | 显式认领；选边保留两侧记录；基线不作为根 |
| 缓存陈旧 | 同一路径覆盖后 URL 不变 | 客户端一年内看到旧图 | 已采用 `?v=<sha12>`；旧 URL 使用 ETag 重新验证 |
| 回填缺失 | 旧文件已删除 | 修订不可解析 | 标记不可用；不伪造；保留报告 |
| 截断硬链接 | 路径文件与 blob 硬链接 | blob 被原地写坏 | 复制或统一临时文件 + rename |
| 重建竞争 | 重建期间内容写入 | 索引丢行 | 单事务快照 + 原子替换；SQLite 串行化写入 |
| 哈希升级 | 未来更换算法 | 主键语义变化 | `hash_algo` 或新表；v1 固定 sha256 |
| SQLite 写竞争 | 长事务重建/回收 | 请求阻塞 | 短事务、维护窗口；回收逐文件条件删除 |

## 替代方案

- **保留 `content_file_paths` 可变绑定**：能按路径解析当前文件；但读取时又引入“现在指向谁”，覆盖会静默影响旧内容，且多一张可变表。否。
- **路径版本化文件表**：文件行是 `(path, version)`，当前取最大版本；表更少，但文件身份变成路径加版本，相同字节在不同路径重复行，去重只在 blob 层。可作为备选，不推荐。
- **内容直接保存文件 id**：引用最精确，跨内容隔离最好；但 Markdown 与内容仓库不再可移植，三方合并与公开 URL 都要改。否，至少 v1 不做。
- **不建表，读取时哈希路径文件**：实现最简单；但无法回答历史 sha、无法回收、每次读取都要读全文件。否。
- **只建引用索引，不建文件表**：索引能回答“内容引用了哪个 sha”，但不能回答“这份 sha 是否还存在”，也无法校验字节。否。
- **路径不可变，覆盖必换新路径**：缓存最安全；与仓库固定布局冲突，拉取无法收敛。否。

## 需要主人决定的事项

1. 内容媒体清单的存放位置：`posts.metadata.media`（推荐，兼容现有 JSON）还是专用列/独立表。
2. 文件身份：推荐 `sha256` 主键、无 uuid；若希望文件记录在哈希算法升级后保持稳定，可改为 uuid 主键 + sha 唯一索引。
3. 公开 URL：推荐增加 sha 版本段并保留旧 URL 兼容；若不愿改变 URL 形状，则取消长期 immutable，改用 ETag 重新验证。
4. 上传库：推荐用 `retention_class=upload-library` 保留未被内容引用的文件，使用独立保留期；若希望回收，需先取消“上传库可复用”的产品语义。
5. Memo 附件路径：推荐上传时分配唯一文件名或按 Memo 分目录，避免同一路径被多个内容固定为不同 sha。
6. `content_media` 退役节奏：推荐一个发布周期的双写与回退窗口；是否在同一发布删除旧表由主人决定。
7. 路径文件是否继续作为兼容投影：推荐保留一个发布周期，读取与推送改走 blob；验证后移除。

## 参考

- `docs/specs/content-git-sync/SPEC.md`（`REQ-CGS-001`、`REQ-CGS-003`、`REQ-CGS-007`、`REQ-CGS-010`、`REQ-CGS-015`）
- `docs/specs/content-revision-history/SPEC.md`（`REQ-CRH-005`、`REQ-CRH-014`）
- `docs/adr/0057-content-revision-history-in-database.md`
- `docs/specs/style-playbook-authoring/SPEC.md`
- `src/server/services/media-identity.ts`
- `src/server/services/content-repo-sync.ts`
- `src/server/services/playbook-content-store.ts`
- `src/server/public-media.ts`
- `src/lib/public-media.ts`
- `src/lib/schema.ts`
