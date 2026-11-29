# 内容 slug 的数据库权威与唯一性 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实。

## Current Status

- Implementation: 候选已实现，未发布
- Lifecycle: active
- Catalog note: 迁移含定点数据修复，合入前必须先在生产库副本上演练。

## Implementation Coverage

- `REQ-SLUG-001` / `REQ-SLUG-010` / `REQ-SLUG-011`: `generateMemoUrl` 与 Memo 的 `generateContentUrl` 分支已删除，`src/lib/url-utils.ts` 只保留文章逻辑且只接受 `"post"`；`apps/admin/src/pages/editor.tsx` 的 memo 文件 tab 不再拼预览地址；`src/server/public-api/router.ts` 的 `resolveMemo` 只读库内 slug，缺失时先触发同步再读，绝不从路径推导；`generateSlugFromPath` 的文档已声明为「提议值」。
- `REQ-SLUG-002` / `REQ-SLUG-003` / `REQ-SLUG-004`: `src/lib/content-slug.ts` 提供 `canonicalizeSlug`、`claimSlug`、`slugAvailableTo`；`src/lib/schema.ts` 增加 `posts_type_slug_unique`；远程文档的 slug 在 `src/lib/content-repo/document.ts` 统一小写。
- `REQ-SLUG-005` / `REQ-SLUG-007`: 内容扫描改为保留 `prior.slug`；管理端文章更新只有显式改名才重新认领；`memos.create`、`admin.posts.create`、MCP 的 post/memo 创建全部走 `claimSlug`；`memos.bySlug` 由唯一索引保证至多一行。
- `REQ-SLUG-006`: `src/server/services/content-repo-sync.ts` 的 `saveResolvedContent`、拉取、`acceptRemoteNew` 在 slug 被他人占用时以冲突结束，不写库、不改名、不写基线。
- `REQ-SLUG-008` / `REQ-SLUG-009`: `drizzle/0040_content_slug_uniqueness.sql`。
- Verification commands: `bun test src/lib/content-slug-migration.test.ts`（迁移回归：fixture 复刻三组重复与生产 rowid 顺序，直接执行 0040 文件，断言保留/改名/删除/向量对齐/大小写/唯一性）；`bun test --isolate src tests/server tests/lib`（1870 pass / 67 skip / 0 fail）；定向 `bun test src/lib/content-slug.test.ts src/lib/__tests__/url-utils.test.ts src/lib/content-sources/__tests__/utils.test.ts src/server/routers/memos-authority.test.ts src/lib/search/content-search.test.ts src/server/http-compat-api.test.ts tests/server/system-share-api.test.ts`。
- Migration rehearsal: 在 101 上以只读 `ATTACH` 把生产四张表复制到 `/tmp/slug-rehearsal.db`，再执行迁移。结果：`DUP_GROUPS=0`、`DELETED_OLD=0`、`ORPHAN_VEC=0`、`VEC_SLUG_MISMATCH=0`、`INDEXES=posts_type_slug_unique`、`TOTAL` 339 -> 338。被保留/改名的行：`huo4-qu3-…` 留在原行，`20231016-…` 获得前缀；`install` 留在原行，`20240114-install` 获得前缀；`mcuio-kou3-…` 连同新行保留，旧 `20250328_…` 行退役。

`mcuio` 组按「同一篇 memo 的两次写入」处置：旧行正文无图，新行正文相同且补入 4 张内联截图（真实 PNG 文件，非 base64）。依据是两个 origin 当前命中不同行——公开站 `ivanli.cc` 渲染带图的新行，`console.ivanli.cc` 与 `api.ivanli.cc` 经 `bySlug` 的 `limit 1` 命中无图的旧行。删除旧行使三者一致。
- Rollout facts: 生产库为 `CONTENT_AUTHORITY=database`；容器入口脚本启动时执行 `bun ./scripts/migrate.ts`，因此迁移随发布生效，不单独停机。

## 迁移

修复顺序不可交换：先改数据，再建唯一索引；索引先于 `REQ-SLUG-004` 落地会让同名新建直接失败。迁移文件为 `drizzle/0040_content_slug_uniqueness.sql`，按下述五步执行：

1. 退役重复项 `Memos/20250328_MCU_IO_口保护方法.md` 及其向量、基线、剪藏 tombstone。
2. 被遮蔽行保留当前被服务一行的 slug（`limit 1` 无排序时命中的最低 rowid），其余行加 `YYYYMMDD-` 前缀；同日同 slug 的二次碰撞追加 rowid。
3. `lower(slug)` 归一（当前 0 行命中）。
4. `post_embeddings.slug` 跟随所属内容重写，并小写化。
5. `CREATE UNIQUE INDEX posts_type_slug_unique ON posts (type, slug)`。

该迁移只按内容 id 定点修复，不使用运行期外键开关。生产库中被退役的行没有剪藏记录，因此 `memo_clippings` 的更新是空操作；保留它是为了与 `deleteAuthoredContent` 的 tombstone 语义一致。

## Coverage / rollout summary

- 迁移会改变 2 条 slug、删除 1 条内容行；被删除行的 URL 由新行继续服务，URL 集合只增不减。
- 改名后该行的规范化文档 frontmatter 与同步基线不同，同步面会出现 `to-push`。这是预期状态，不是错误；发布后需对受影响的内容执行一次推送，使基线回到一致。
- 被删除行在内容仓库仍有对应文件，本地基线删除后会变成 `remote-new`。owner 必须在同一维护窗口删除仓库侧 `Memos/20250328_MCU_IO_口保护方法.md`，否则同步面会持续提供采纳入口；采纳会因 slug 已被占用而以冲突结束（`REQ-SLUG-006`）。
- 公开站 sitemap 与列表的重复条目在快照重建后消失，需要一次公开快照重建。

## Remaining Gaps

- 迁移尚未在生产库执行；本次只完成副本演练（`VER-SLUG-006`），生产写入需单独授权。演练副本为只读 `ATTACH` 复制，未触碰生产数据库文件。
- 迁移会让两条被遮蔽行改变 slug（`20231016-huo4-qu3-…`、`20240114-install`）。它们此前从未可读，因此没有可通旧地址失效。
- 发布后需要一次 `to-push` 收敛，以及一次公开快照重建，二者不在本次代码改动范围内。

## Related Changes

- None

## References

- `./SPEC.md`
- `./HISTORY.md`
- [`../content-git-sync/SPEC.md`](../content-git-sync/SPEC.md)
