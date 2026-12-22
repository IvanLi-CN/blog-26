---
status: accepted
---

# 共享标签集合以内容声明为唯一来源

博客目前把文章、Memo 与项目展墙的标签聚合为原生标签，Style Playbook 的 Topic 分类与项目标签留在 Playbook 投影中；项目标签又在正文 `## Taxonomy` 的 `- Tags:` 与记录 `insights.tags` 之间以正文优先。结果是编辑时没有同一套词表可用，公开标签页也不认识 Playbook 内容。本决定让标签身份只从内容声明派生，并把 Playbook 项目标签的唯一权威位置移到记录元数据；正文 Taxonomy 段不再声明标签。

## 决定

- 共享标签集合是只读的派生读模型，没有可写的标签目录。标签身份由规范化字符串唯一决定：NFC、按 `/` 分段去除首尾空白与空层、去掉开头的 `#`，保留大小写与 `/` 层级；字符串相同即同一标签。不引入别名、同义合并、大小写折叠或独立新建入口。
- `/` 只表示层级分隔符；名称自带 `/` 的标签必须使用无斜杠的规范标识，不依赖转义或别名。存量 `shadcn/ui` 迁移为 `Develop/React/shadcn-ui`（叶子使用官方 GitHub 组织名 `shadcn-ui`，避免与 `shadcn` 品牌名混淆）；`Develop/Node` 与 `Develop/Rust/Cargo` 是真实层级，保持原样。
- 集合来源固定为文章与 Memo 的存储标签、项目展墙的 `techTags`、Topic 的 `frontmatter.catalog_categories`、项目实践的记录 `insights.tags`。Policy 不直接持有标签；Playbook 项目正文 `## Taxonomy` 的 `- Tags:` 不再是标签来源，存量行由迁移删除。
- 管理端推荐从操作者可读的全部内容派生，包含草稿、未发布与私有对象；公开面只投影公开内容。公开标签索引的纳入条件为 `postCount + memoCount + topicCount > 0`；Playbook 项目标签与项目展墙的 `projectCount` 一样只进入标签详情，不单独触发索引。Playbook 项目卡片与项目页展示公开项目记录声明的标签；即使标签不在索引，项目页仍可进入其详情页。
- 公开 `/tags/<path>` 增加 Style Playbook 主题与项目实践分区，两者不混入按日期排序的主时间线；公开快照与 `/api/public/tags/timeline` 提供独立字段；Playbook 页面标签链接到对应标签详情。标签 RSS 仍只包含文章与 Memo。
- 所有结构化标签输入都从共享集合获得推荐，包括文章与 Memo 的前置字段、Memo 正文内联 `#tag`、Playbook Topic 分类、Playbook 项目记录标签与 Playbook frontmatter。推荐不强制；作者仍可手工输入新标签，新标签在内容保存或发布后自然进入集合。`ai.tag_suggest` 只能返回集合内、操作者可读的标签，不得创造新标签。
- `tags` 与 `tag_categories` 只保存标签增强信息：图标、描述与浏览分组；它们不创建身份、成员关系或计数。没有内容支撑的增强信息保留为休眠行，不自动删除；计数全部由派生集合计算。分组沿用“显式配置优先、层级标签按第一段自动分组、其余归 Other”的既有规则，不为单段 Playbook 分类新增自动分组。本期补齐单个标签描述的编辑与公开展示，不新增搜索标签筛选。
- Playbook 源库与博客协同切换。源库侧把项目标签的写入路径改为记录元数据，`sync-insights` 不再从正文回写标签，`audit` 改为校验元数据并拒绝正文 `- Tags:` 声明；迁移删除 50 个项目快照中的现有标签行。发布顺序为源库先迁移并发布新 revision，博客旧解析器在正文无标签时回退到元数据，随后博客删除正文解析并上线新的共享集合。
- 旧扁平项目标签与 Topic 分类按显式映射迁移为多级路径，不自动推断层级；映射在内容写入前确认。`Embedded Rust` 归入 `Develop/Rust/Embedded`，`React app` 归入 `Develop/React`，其余见 [旧标签迁移映射](../specs/shared-tag-collection/TAG-MIGRATION.md)。
- 改名仍是对内容的批量改写，不是修改标签目录：文章与 Memo 在一个事务内改写；项目展墙的代码引用继续拒绝；Playbook 侧在改名响应中返回受影响对象与生成的草稿、只为受影响对象生成或更新草稿且不自动发布，存在未合并草稿冲突时整次中止并返回冲突对象。目标标签已存在时拒绝，不做隐式合并。
- 博客 MCP 在 server instructions 与 `playbook.create_draft` / `playbook.update_draft` 的字段描述中声明标签写入位置：Topic 写 `frontmatter.catalog_categories`，项目写 `record.insights.tags`，正文不写 `- Tags:`。不新增 authoring 工具，也不假设存在独立的远端生成服务。

## Considered Options

- **保留正文优先、元数据回退**：这与当前 `catalog.py` 的派生方向一致，但会继续保留两个真相源，改名与 AI 生成都容易漂移；不满足“正文避免 Tags”的要求。
- **正文 Tags 只作为展示、元数据作为来源**：仍要求两处内容同步，且正文声明会误导读者与后续生成流程，最终仍需迁移，收益不足。
- **建立可写的标签注册表**：推荐与分组更直接，但标签就会脱离内容，无法满足“只读、只能从全站内容解析”的约束。
- **大小写不敏感或别名合并**：可以减少近似标签，但会改变既有身份、计数与内容存储值，超出共享集合的范围。
- **为单段 Playbook 分类自动生成同名分组**：会制造大量单标签分区，且引入第二套分组逻辑；选择继续使用既有分组算法与人工/AI 编排。
- **本期给搜索增加标签筛选**：标签作为关键词已经进入检索；新增筛选会扩大范围，另做独立变更。

## Consequences

- 线上 50 个项目的 `insights.tags` 与正文 `- Tags:` 当前完全一致，迁移删除正文行不会丢失现有标签；项目 metadata 标签去重 65 个，Topic 分类去重 21 个，共享集合的规模可控。
- 源库先删除正文标签、博客后切换解析器时，旧博客代码会因正文无标签而回退到元数据，因此迁移窗口不会造成标签丢失；博客解析器移除后，双源彻底消失。
- Playbook 项目标签的新增与修改必须写记录元数据；博客发布本身不因项目缺少标签而阻塞，Topic 仍保留非空分类约束。
- 休眠的增强信息不会出现在公开面或推荐中，但会保留配置；管理端需要提供查看与手动清理入口，避免误删正文后永久丢失图标与分组。
- 改名跨越 Playbook 时不再有自动发布；管理员需要按正常发布批次处理生成的草稿，冲突必须先裁决。

## Related

- [公共标签索引只列出内容标签](./0059-content-tag-index-scope.md)
- [标签以写入为唯一解析点](./0060-tag-write-side-authority.md)
- [源库读写决策](./0047-source-library-playbook-authoring.md)
- [Playbook 内容权威迁入内容库](./0053-playbook-database-content-authority.md)
- [原生项目标签发现](./0013-native-project-tag-discovery.md)
