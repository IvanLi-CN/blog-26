# 共享标签集合 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: 未开始；需求边界已锁定
- Lifecycle: active
- Catalog note: 跨博客与 Style Playbook 源库的标签身份、推荐、增强信息与公开标签投影；源库改动是独立仓库交付。

## Implementation Boundary

- 本仓库拥有共享集合派生、公开标签面、管理端推荐、增强信息、改名语义与博客 MCP authoring 提示。
- Playbook 源库仓库拥有 `style-playbook-write` 契约、`catalog.py` 标签写入命令、audit 与 50 个项目快照迁移；本仓库只依赖其结果。
- 不实现可写标签目录、标签别名或大小写折叠，不新增搜索标签筛选，不改变标签 RSS 条目类型。
- 独立部署的 `style-playbook.ivanli.cc` 服务与任何远端生成服务均不在本实现边界内。

## Implementation Coverage

- Requirement coverage: 待实现。博客侧计划覆盖 `src/lib/tag-directory.ts` 的身份派生、`src/server/services/tag-service.ts` 与 `src/public-site/snapshot.ts` 的共享集合与公开快照、`src/lib/playbook/projection.ts` 的元数据-only 标签读取、`src/server/services/tag-rename-service.ts` 的跨来源改名、`src/server/tools/register/{ai,playbook,tag}.ts` 的 MCP 契约，以及管理端文章、Memo、Playbook 标签输入。
- Source library coverage: 源库仓库 `IvanLi-CN/style-playbook-skills` 需同步更新 `skills/style-playbook-write/SKILL.md`、`scripts/catalog.py` 与 50 个项目快照；该仓库不在本仓库的实现范围内，但本主题依赖其标签写入契约。
- Verification commands: 博客侧按仓库既有 `bun run check` 与聚焦测试覆盖集合派生、公开快照、标签页与 MCP；源库侧使用 `catalog.py audit --fail` 与迁移前后对账。完整命令与固化证据在实现落地时补入。
- Rollout facts: 内容侧先行：把旧 `shadcn/ui` 改为 `shadcn-ui`、删除项目正文 `- Tags:`，再做源库 audit 与 revision 发布；博客随后拉取/采用，删除正文解析并上线共享集合。旧博客解析器在正文无标签时回退元数据，作为迁移窗口的兼容层；`shadcn-ui` 在旧解析器下本来就是合法扁平标签。

## Coverage / rollout summary

- 博客侧不新建可写标签目录；`tags` 与 `tag_categories` 只保留增强信息。
- 公开标签索引只由文章、Memo 与 Topic 分类触发；Playbook 项目实践标签只进详情，不单独占索引；项目展墙同样不触发索引；标签 RSS 不变。
- 旧 Playbook 项目标签按 [迁移映射](./TAG-MIGRATION.md) 转成多级路径；映射需在内容迁移前确认，`shadcn/ui` 改为 `shadcn-ui`。
- 源库先删除项目正文 `- Tags:`，保留 `insights.tags` 与标签依据说明，再重建依赖标签的派生报告。
- 独立部署的 `style-playbook.ivanli.cc` 不在本主题实现范围；博客 MCP 的 authoring 说明只面向连接博客 MCP 的客户端，不假设独立的远端生成服务。

## Remaining Gaps

- 博客共享集合派生、公开快照与标签页分区尚未实现。
- Playbook 正文解析移除、改名草稿预览与冲突中止尚未实现。
- 各标签输入的推荐、Memo 内联补全与 `ai.tag_suggest` 收紧尚未实现。
- 源库 `set-project-tags`、`sync-insights` / `audit` 反转、50 个项目快照迁移与派生报告重建尚未交付。
- 旧扁平标签到多级路径的 [迁移映射](./TAG-MIGRATION.md) 仍待确认，确认后才可写入源库内容。
- 标签描述编辑与公开展示、休眠增强信息管理入口尚未实现。
- 浏览器视觉证据与完整验收矩阵尚未建立。

## Related Changes

- [ADR 0061：共享标签集合以内容声明为唯一来源](../../adr/0061-shared-tag-collection.md)

## References

- [规范](./SPEC.md)
- [主题历史](./HISTORY.md)
- [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md)
