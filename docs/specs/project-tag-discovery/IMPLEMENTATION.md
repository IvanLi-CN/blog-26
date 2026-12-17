# 项目标签原生发现实现状态

## Current Status

- Implementation: implemented
- Lifecycle: active

## Implementation Coverage

- REQ-TAGS-001: `src/lib/project-catalog.ts` 保存获批的 17 项项目分类及首页 featuredTags；`site/lib/projects.ts` 保留路由、领域与相关内容入口。
- REQ-TAGS-002: `src/lib/tag-directory.ts` 聚合实体身份、祖先与分类型计数；`src/server/services/tag-content.ts` 复用内容权限及现有素材有效性读取。公共索引按 `isIndexedTag` 只列内容标签，`site/lib/public-site.ts`（分组）与 `site/lib/route-data-utils.ts`（`/tags` 引导数据）共享该判据；项目分类仍保留摘要、详情路由与项目分区。
- REQ-TAGS-003: `src/lib/snapshot-tags.ts` 读取时重新组合当前目录、旧快照记录及可用公共元数据；保留原生成时间。
- REQ-TAGS-004: tag-service、tags router 与既有管理/MCP 消费者共享目录；`tag-group-identity.ts` 保留 AI 标签规范身份。
- REQ-TAGS-005: NativeTagLink 与 Astro 包装器共享静态呈现，首页/详情可导航，标签详情分区，索引显示三类计数，feed 保持 dated-only。桌面项目使用原生卡片、移动端使用连续阅读行；ProjectTagLogo 为全部项目提供方形 Logo/Icon 区域，8 项复用现有品牌资源，其余使用静态本地图标。非方形资源完整保留比例，单色 Logo 随主题着色。
- REQ-TAGS-006: `src/lib/tag-parser.ts` 遮蔽成对围栏代码与行内代码、校验 `#` 前的标识符/路径/URL 边界、排除纯数字与十六进制色值；`src/lib/tag-backfill/` 用同一判据重建存量存储值、合并 `Open-Source`/`tools/CLI` 并清空无引用分组。CLI `scripts/backfill-content-tags.ts` 与计划任务 `tags-backfill` 复用同一实现：定时只 dry-run 并在有漂移时记 error 级日志，手动触发才写备份并提交。
- REQ-TAGS-007: `mergeAuthoredTags` 是授权写入的唯一合并点：`saveAuthoredContent`（`kind=memo`）以作者上一次正文为基线，正文删掉的标签不会因调用方回传旧值而留下；文章 create/update 只取 frontmatter 标签。文件权威的扫描不经过它，`src/lib/content-sources/utils.ts` 按「frontmatter ∪ 正文」求并集，frontmatter 是文件里的显式声明，移除标签因此同时清掉 frontmatter 条目。`src/server/services/tag-content.ts` 与 `src/lib/snapshot-tags.ts` 只读存储值，不再叠加解析结果。改名走同一判据：`tag-rename-service.ts` 用 `rewriteInlineTags` 改写闪念作者原稿，下一次保存不会把旧身份解析回存储值；目标名必须能被内联语法原样解析，`#Node.js` 这类会被截断成 `Node` 的名字在写入前拒绝。改名只写数据库行，本地文件权威下由下一次同步按文件内容结算。
- REQ-TAGS-008: `/tags` 分组以标签行的 `category_key`/`category_title` 为准（`getGroupedTags` 读快照 `tags.groups`，来源是 `readTagGroupsFromDB`），未配置的层级标签按第一段自动成组（`Develop/Rust/Cargo` 与裸 `Develop` 同组），第一段与某个配置分组标题重名时并入该配置分组，其余进 Other；配置过的标签永远留在配置分组里。生产快照推演：206 个索引标签从「38 归组 / 168 Other」变为「189 归组（9 配置 + 34 自动）/ 17 Other」。

## Verification

- `bun run check` and Spec structural contract check pass; existing Biome warnings remain non-blocking.


- Agent VM runs the required pre-commit suite as an ordinary user: 783 tests, 3543 assertions pass after mainline synchronization. Permission-sensitive rollback tests require a non-root runner. The explicit HTTP compatibility suite passes 94 tests and 531 assertions.
- Tag aggregation, permissions, inline Memo tags, unavailable local media, old-bundle reconstruction, metadata pruning, exact-case matching, cursor IDs containing underscores, admin organizer/icon overview and AI canonical identity have direct automated coverage.
- Controlled `bun scripts/build-project-tags-demo.ts` builds the actual static Astro templates from an old-format fixture. The full `site:build`, PWA, poster and social-preview artifact checks pass. Mirrored VM source sets `PLAYBOOK_RENDERER_COMMIT` to its full source commit SHA.
- `bun run console:build` and `bun run build-storybook` pass in Agent VM. Builds run separately within its memory limit.
- `STORYBOOK_STORY_PREFIX=public-native-tag-link-- bun run test:storybook-interactions` passes all four affected component play functions, including themes, focus, long labels and 393px states.
- Controlled static, isolated SQLite-backed SSR and `/blog` static fixtures each pass 230 page/theme/viewport checks at 1280, 393, 375, 360 and 320px, for 690 checks overall. These assert complete tags, featured subsets, native navigation, section ordering, counts, minimum targets, focus, overflow, desktop cards, mobile rows, square Logo/Icon regions, original image proportions, fallback SVGs, dated empty states, feeds and unknown-tag 404s. Mobile checks also assert 13px typography, 26–28px single-line pills and non-overlapping hit targets.
- An official MCP SDK client against the isolated console confirms `tags.list` includes Harness project associations and React with 10 projects and 12 total entities.
- `readTagRoutePath` reads raw URL segments exactly once. Regression coverage includes spaces, plus, superscripts, reserved characters, literal percent escapes and a `/blog` base path. This avoids Astro's partial URI decoding of reserved characters.
- The owner confirmed the final four-image mobile density evidence set. The images are stored in the Spec; page normalization retains the original boundaries and the component capture retains the Story-owned 32px margins.
- The static-output verifier derives segment-encoded canonical routes from decoded build filenames. Existing guest checks use the controlled `intro` dated-content fixture and SpotiBind's approved `Event Tap API` classification.
- Tier 3 contract, state-concurrency, failure-data-safety and test-platform review lanes are clear. PR validation covers the full build, Docker runtime, unit tests, all four E2E roles and release-label policy; live SHA-bound results belong to PR #168.

- `bun scripts/backfill-content-tags.ts` on a read-only copy of the production database (dry-run): `content_tags_candidate=204` (before the read-side media-availability filter), 46 changed rows, 20 values filled (`剪藏` — the clipping marker those rows never stored, because the pre-ADR create path wrote only the caller's tags), 24 dropped stored values (19 `boundary` — URL-hash fragments, identifier-adjacent values and one glued fragment, 1 `shape` — characters a tag path cannot hold, 1 `code-fence`, 2 `numeric`, 1 `hex-color`), 5 synonym renames over 2 pairs, 5 authored-body rewrites (memos only — post bodies keep their `#` text), 7 ungrouped rows; `Hardware/STM32` and `Ops/Podman` stay grouped because only drafts reference them. Clipping rows are read and rewritten through `metadata.content`; their `posts.body` keeps the reading projection.

- `bun scripts/backfill-content-tags.ts --apply` on a scratch copy of the same rows: 46 rows changed, then a second and third run report `changed_rows=0` and `applied_rows=0` (idempotent); lowercase `tools/CLI` and `Open-Source` disappear and the merged identity carries the source row's group, icon and description, junk values drop to zero, clipping rows keep their reading projection while `metadata.content` carries the rewrite, post bodies keep their `#` text, and the backup records `id`/`type`/`previousContentHash`/`previousLastModified`/`previousMetadata`/`orphanGroups`/`tagMigrations`. A row whose `metadata.content` mirrors `posts.body` (the database-memo norm) is rewritten on both columns in the same statement, so the second run has nothing left to do; a `tags` row still referenced by an archived row or a project category is migrated but kept (`migrate … (keep row)`), and `Café/Roast`, `Node.js`, `USB-C PD + PPS` survive the shape rule while the glued `design-tools-simulation)。TPS2121` does not.

- `bun test --isolate` across the tag suites (`tag-parser`, `tag-backfill-plan`, `tag-index-scope`, `project-tags-snapshot`, `tag-directory`, `tag-service`, tag icon resolver, timeline router, memo router, memo authority, repo sync, cutover, search, CSR route, snapshot compatibility, markdown utils, content sources) passes 164 tests, including write-side merge coverage and a stored-tags-only timeline contract. The `--isolate` flag is what `bun run test` uses and is required here: `memos.test.ts` and `memos-authority.test.ts` drive the same `db` singleton from different `DB_PATH`, so a shared module graph turns the pair into `SQLiteError: disk I/O error` and silently drops one file. `biome check` is clean on the changed files. REQ-TAGS-007 regressions are pinned by three cases: the local-file path writes merged tags into the memo frontmatter, a memo edit measures body tags against `metadata.content` rather than the clipping projection, and inline code wrapped in double backticks never yields a tag.

## Remaining Gaps

- No implementation gaps remain. Merge and publication are outside the authorized merge-ready delivery boundary.

## References

- [Spec](./SPEC.md)
- [History](./HISTORY.md)
