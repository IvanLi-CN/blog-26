# 共享标签集合 主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。单次任务流水账不放这里，规范正文仍以 `./SPEC.md` 为准。

## Lifecycle / Compatibility

- 新主题，接管博客原生标签与 Style Playbook 标签之间的共享身份、编辑推荐、增强信息与公开标签投影规则。
- [ADR 0059](../../adr/0059-content-tag-index-scope.md) 的公共索引边界继续有效；本主题把 Playbook Topic 分类纳入索引条件，公开项目标签只进入标签详情，不改变项目展墙不占索引的规则。
- [ADR 0060](../../adr/0060-tag-write-side-authority.md) 的文章与 Memo 写入权威继续有效；本主题只消费其存储标签，不重新定义正文内联解析。
- [ADR 0047](../../adr/0047-source-library-playbook-authoring.md) 与 [ADR 0053](../../adr/0053-playbook-database-content-authority.md) 的 Playbook 内容库边界继续有效；本主题只改变标签来源与公开派生，不改变发布事务。
- 迁移窗口的兼容策略：源库先删除项目正文 `- Tags:`，博客旧解析器在正文无标签时回退 `insights.tags`；博客切换后删除正文解析，双源结束。

## Replacements / Background

- 旧模型有两个标签体系：博客原生标签只聚合文章、Memo 与项目展墙；Style Playbook 的 Topic 分类和项目标签留在独立投影。项目标签又以正文 `## Taxonomy` 的 `- Tags:` 优先、记录 `insights.tags` 回退，导致编辑没有共享词表、公开标签页不认识 Playbook 内容。
- 源库 `style-playbook-write` 与 `catalog.py` 的旧契约把正文 Tags 当作语义标签来源，并由 `sync-insights` 写入记录；本主题把权威反转到记录元数据，要求源库命令、audit 与 50 个项目快照一起迁移。
- 线上迁移前的 50 个项目快照正文 Tags 与 `insights.tags` 完全一致；项目 metadata 标签去重 65 个，Topic 分类去重 21 个。
- 旧项目 metadata 标签大多为扁平语义短语；本次按 [迁移映射](./TAG-MIGRATION.md) 转为博客多级路径，名称自带斜杠的 `shadcn/ui`（5 个项目）迁移为 `Develop/React/shadcn-ui`，叶子使用无斜杠规范标识 `shadcn-ui`；`Develop/Node` 与 `Develop/Rust/Cargo` 保持真实层级。
- 公开索引按 ADR 0061 调整：只有文章、Memo 与 Topic 分类单独触发索引；项目实践标签与项目展墙一样只进详情。
- 独立部署的 `style-playbook.ivanli.cc` 服务不在本主题范围；博客 MCP 的 authoring 提示只约束连接博客 MCP 的客户端。

## Related Changes

- None. 记录 PR、commit、review 与兼容性引用；不要把任务流水账写入 `SPEC.md`。

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
- [ADR 0061](../../adr/0061-shared-tag-collection.md)
- [GLOSSARY.md](../../../GLOSSARY.md)
