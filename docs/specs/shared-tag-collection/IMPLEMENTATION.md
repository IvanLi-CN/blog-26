# 共享标签集合 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: 博客侧与源库侧实现均已落地；源库迁移在本仓库外的 `style-playbook-skills` 仓库交付，尚未推送发布。
- Lifecycle: active
- Catalog note: 跨博客与 Style Playbook 源库的标签身份、推荐、增强信息与公开标签投影；源库改动是独立仓库交付。

## Implementation Boundary

- 本仓库拥有共享集合派生、公开标签面、管理端推荐、增强信息、改名语义与博客 MCP authoring 提示。
- Playbook 源库仓库拥有 `style-playbook-write` 契约、`catalog.py` 标签写入命令、audit 与 50 个项目快照迁移；本仓库只依赖其结果。
- 不实现可写标签目录、标签别名或大小写折叠，不新增搜索标签筛选，不改变标签 RSS 条目类型。
- 独立部署的 `style-playbook.ivanli.cc` 服务与任何远端生成服务均不在本实现边界内。

## Implementation Coverage

- `REQ-STC-001`：`src/lib/tag-directory.ts` 以规范化字符串派生标签身份与祖先计数；`tags` / `tag_categories` 只作为增强信息读取。`shadcn/ui` 迁移为 `Develop/React/shadcn-ui`，叶子为 `shadcn-ui`；`Develop/Node` 与 `Develop/Rust/Cargo` 保持层级。
- `REQ-STC-002`：`src/server/services/tag-service.ts` 与 `src/public-site/snapshot.ts` 合并文章、Memo、项目展墙、Topic `catalog_categories` 与项目记录 `insights.tags`。公开面读取已采用公开投影，静态导出无已采用快照时回退到 Playbook bundle/edition seed（`readPublicPlaybookTagDeclarations`）；管理端推荐读取内容库与草稿（`readPlaybookTagDeclarations`）；`src/lib/playbook/projection.ts` 已删除正文 `## Taxonomy` 的 `- Tags:` 解析，只读 `insights.tags`。
- `REQ-STC-003`：公开标签摘要按 `postCount + memoCount + topicCount > 0` 进入索引；Playbook 项目实践与项目展墙计数只进入详情。`publicProjectItem` 直接保留公开项目记录的标签（不再用 Topic slug 过滤），标签详情与公开项目页据此分区展示。管理端读取通过 `includePrivate` / `includeDrafts` 包含草稿、未发布与私有对象。
- `REQ-STC-004`：`/tags` 索引包含公开 Topic 分类；`/tags/<path>` 增加 Style Playbook 主题与项目实践分区；公开快照与 `/api/public/tags/timeline` 返回独立字段；`PlaybookPage` 的标签 chip 链接到 `/tags/<path>`；标签描述在详情页展示；RSS 仍只含文章与 Memo。
- `REQ-STC-005`：文章与 Memo 前置字段、Playbook 创建/记录面板、Playbook 编辑器 frontmatter 均从 `getTagsOverview` 的共享集合获得推荐；Memo 编辑器支持正文内联 `#tag` 补全（`MilkdownEditor` + `PublicMemoAuthoring`）；`ai.tag_suggest` 只返回共享集合内标签。
- `REQ-STC-006`：`src/server/services/tag-descriptions.ts` 与 `/api/admin/tags/descriptions` 支持标签描述编辑、休眠增强信息查看与手动清理（活跃标签拒绝清理）；分组与图标规则沿用既有实现，不改变身份或计数。
- `REQ-STC-007`：`src/server/services/tag-rename-service.ts` 在博客内容改写前检查受影响 Playbook 对象；改名串行执行，已有或并发出现的草稿冲突都会整体中止；无冲突时生成 Playbook 草稿（保留记录其他 `insights` 字段），不自动发布；目标标签已存在时拒绝；仅种子目录无源内容库时明确冲突拒绝。
- `REQ-STC-008`：源库仓库已更新 `skills/style-playbook-write/SKILL.md`、`catalog.py`（`set-project-tags`、`sync-insights` 不再回写标签、`audit` 拒绝正文 `- Tags:`）、`src/read_model.rs`、`src/codex.rs` 与 50 个项目快照；旧标签按迁移映射转为多级路径，Topic 分类同步映射；Topic 覆盖与派生报告改以 `related_projects` 为关联来源并已重建。
- `REQ-STC-009`：`src/server/mcp.ts` 提供 authoring instructions；`playbook.create_draft` / `playbook.update_draft` 的 `frontmatter`、`body`、`record` 字段带有标签位置说明；`ai.tag_suggest` 提示与描述删除“创造新标签”。

## Verification

- 博客侧：`bun run check` 通过；`bun test --isolate` 覆盖 `projection.test.ts`、`tag-directory.test.ts`、`playbook-tag-source.test.ts`、`tag-service.test.ts`、`tags.test.ts`、`ai.test.ts`、`playbook.test.ts`、`tag-rename.test.ts`、`tag.test.ts`、`playbook.test.tsx`、`editor.test.ts`、`tag-href.test.ts`、`tag-parser.test.ts`、`tag-index-scope.test.ts`、`PublicMemoAuthoring.test.tsx`、`project-tags-snapshot.test.ts` 等聚焦测试；完整 `bun run test` 结果见提交记录。
- 源库侧：`python3 -m unittest discover -s tests -p 'test_*.py'`（294 项）、`cargo test`（131 项）、`catalog.py audit --fail`、`discover-topic-candidates --fail`、`tools/markdown.py check`、`tools/check_public_release.py --root .` 均通过。
- 尚未建立浏览器视觉证据矩阵。

## Coverage / rollout summary

- 博客侧不新建可写标签目录；`tags` 与 `tag_categories` 只保留增强信息。
- 公开标签索引只由文章、Memo 与 Topic 分类触发；Playbook 项目实践标签只进详情，不单独占索引；项目展墙同样不触发索引；标签 RSS 不变。
- 旧 Playbook 项目标签按 [迁移映射](./TAG-MIGRATION.md) 转成多级路径；`shadcn/ui` 改为 `Develop/React/shadcn-ui`。
- 源库先删除项目正文 `- Tags:`，保留 `insights.tags` 与标签依据说明，再重建依赖标签的派生报告。
- 项目标签与 Topic 的关联以 Topic doc 的 `related_projects` 为准；项目标签本身是共享多级标签，不再作为 Topic token。
- 独立部署的 `style-playbook.ivanli.cc` 不在本主题实现范围；博客 MCP 的 authoring 说明只面向连接博客 MCP 的客户端，不假设独立的远端生成服务。

## Remaining Gaps

- 源库迁移分支尚未推送与发布；博客线上部署尚未切换。
- 浏览器视觉证据与完整验收矩阵尚未建立。

## Related Changes

- [ADR 0062：共享标签集合以内容声明为唯一来源](../../adr/0062-shared-tag-collection.md)

## References

- [规范](./SPEC.md)
- [主题历史](./HISTORY.md)
- [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md)
