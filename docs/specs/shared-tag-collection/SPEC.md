# 共享标签集合

> 本文件是跨博客与 Style Playbook 的标签身份、编辑推荐、增强信息与公开标签投影的持久需求合同；实现覆盖与 rollout 事实见 `./IMPLEMENTATION.md`，生命周期与兼容性见 `./HISTORY.md`。
> 边界：本主题拥有标签身份来源、共享集合读模型、编辑推荐、标签增强信息与公开标签投影；Playbook 内容库、发布事务与对象权限由 [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md) 拥有；公开 Playbook 页面与统一搜索的既有边界由 [Style Playbook 集成](../style-playbook-integration/SPEC.md) 拥有。

## Context and Scope

- Context: 文章、Memo 与项目展墙已经共享原生标签，Style Playbook 的 Topic 分类与项目标签却留在独立投影中；项目标签还以正文优先、记录元数据回退，编辑时没有同一套推荐词表。共享标签集合把标签身份统一为从全部内容声明派生的只读集合，并让 Playbook 项目标签只存在于记录元数据。
- In scope: 标签身份的规范化与派生、博客与 Playbook 的标签来源、管理端推荐范围、公开标签索引与详情、标签增强信息、`tag.rename` 的跨来源语义、MCP authoring 提示、源库标签写入契约与迁移边界。
- Out of scope: Playbook 发布事务与对象权限的内部实现；独立部署的 `style-playbook.ivanli.cc` 服务；统一搜索的相关性算法与标签筛选；标签 RSS 的条目类型扩展；项目展墙自身的标签选择规则。

## Terms and Interfaces

- **共享标签集合**: 从全部内容的标签声明派生出的只读标签身份集合；身份由规范化字符串决定，不由增强信息决定。
- **标签增强信息**: 附加在共享标签集合成员上的图标、描述与浏览分组；只改善阅读，不改变身份、成员关系或计数。
- **Playbook 项目标签**: 项目实践记录元数据中的标签声明；项目正文的 Taxonomy 段只说明标签依据，不声明标签。
- **公开标签引用**: 公开投影中实际可被读者看到的标签声明；草稿、未发布、私有对象及被忽略的正文标签不构成公开引用。
- Interface: 标签摘要与公开快照（`TagSummary`、`/tags`、`/tags/<path>`、`/api/public/tags/timeline`）、管理端标签总览与推荐输入、`tag.rename`、`ai.tag_suggest`、Playbook 源库的 `set-project-tags` / `sync-insights` / `audit`。

### Reuse boundaries

- 文章与 Memo 的标签写入、正文内联解析与回填仍由 [标签以写入为唯一解析点](../../adr/0060-tag-write-side-authority.md) 拥有；本主题只消费其存储结果。
- 项目展墙的标签来源与不占索引规则沿用 [公共标签索引只列出内容标签](../../adr/0059-content-tag-index-scope.md)；本主题通过 [ADR 0062](../../adr/0062-shared-tag-collection.md) 扩展 Playbook 内容与公开索引纳入条件。
- Playbook 对象、草稿、发布批次、投影代与可见性由 [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md) 拥有；本主题只规定其中标签字段的来源与公开派生。
- 源库的 skill 文档、`catalog.py` 命令与 50 个项目快照的迁移是独立仓库交付，但必须满足本主题的标签写入契约。

## Requirements

### REQ-STC-001 — 派生身份

- 标签身份 MUST 只由内容声明派生；系统 MUST NOT 维护可写的标签身份表、标签注册表或独立新建入口。
- 标签路径 MUST 使用既有规范化：NFC、按 `/` 分段去除首尾空白与空层、去掉开头的 `#`、保留大小写与 `/` 层级；空路径 MUST 被拒绝。
- 规范化字符串完全相同的声明 MUST 属于同一标签；系统 MUST NOT 做别名、同义、大小写折叠或显示名映射。
- `/` MUST 只被解释为层级分隔符。名称自带 `/` 的标签 MUST 使用无斜杠的规范标识，MUST NOT 依赖转义或别名；存量 `shadcn/ui` MUST 迁移为 `Develop/React/shadcn-ui`（叶子使用规范标识 `shadcn-ui`），`Develop/Node` 与 `Develop/Rust/Cargo` MUST 保持层级。
- 标签摘要 MUST 保留既有祖先聚合与实体去重规则；同一内容实体对同一标签及其祖先最多计数一次。
- 新标签 MUST 只通过内容保存或发布进入集合；没有内容引用的标签 MUST NOT 因增强信息或管理端新建而出现。

### REQ-STC-002 — 内容来源

- 文章与 Memo MUST 使用其存储的 `tags` 作为共享集合输入；正文内联标签如何进入存储由既有写入权威决定，本主题不二次解析。
- 项目展墙 MUST 使用代码维护的 `techTags` 作为输入。
- Topic MUST 只使用 `frontmatter.catalog_categories` 作为标签输入。
- 项目实践 MUST 只使用记录元数据 `insights.tags` 作为标签输入；正文 `## Taxonomy` 的 `- Tags:` MUST NOT 进入共享集合、公开投影、搜索 keywords 或改名逻辑。
- Policy MUST NOT 直接贡献标签；其 `primary_topic` 只建立对象引用。
- 存量正文标签行 MUST 由源库迁移删除；迁移窗口内即使仍存在，博客 MUST 忽略并可在管理端提示，MUST NOT 回退为标签来源。
- 项目实践缺少标签 MUST NOT 阻塞博客发布；Topic 的非空分类约束由 Playbook 既有创建规则继续拥有。

### REQ-STC-003 — 可见性与计数

- 管理端推荐 MUST 按当前操作者可读范围派生，包含该范围内的草稿、未发布与私有对象。
- 公开标签摘要、索引、详情、快照、时间线与搜索 MUST 只使用公开内容；草稿、未发布、私有与归档内容 MUST NOT 贡献公开计数或公开标签引用。
- 公开标签摘要 MUST 分别提供文章、Memo、项目展墙、Topic 与 Playbook 项目实践的计数；计数 MUST 来自派生集合，MUST NOT 读取 `tags` 表的冗余计数字段作为真相。
- 公开标签索引的纳入条件 MUST 为文章、Memo 与 Topic 的公开引用总数大于零；Playbook 项目实践与项目展墙的计数 MUST NOT 单独触发索引。
- Playbook 项目实践标签 MUST 仍可在公开项目页展示并从项目页进入标签详情；未进入索引不阻止详情路由存在。
- Playbook 项目卡片与项目页 MUST 展示公开项目记录 `insights.tags` 声明的标签；私有项目、未发布草稿与被忽略的正文标签 MUST NOT 形成公开标签引用。
- 标签详情中的条目归属 MUST 与公开投影一致；同一实体 MUST NOT 因祖先匹配重复出现。

### REQ-STC-004 — 公开标签面

- `/tags` 索引 MUST 包含满足纳入条件的公共 Playbook 标签，并继续沿用既有分组展示。
- `/tags/<path>` MUST 在文章、Memo 与相关项目之外提供独立的 Style Playbook 主题分区与 Style Playbook 项目实践分区；这两类条目 MUST NOT 混入按日期排序的主时间线。
- 公开快照与 `/api/public/tags/timeline` MUST 提供可区分这两类条目的独立字段；不得把 Playbook 对象伪装成有发布日期的时间线条目。
- Playbook 公开页面上的标签 MUST 链接到对应 `/tags/<path>`；链接 MUST 只使用公开标签引用。
- 标签 RSS MUST 继续只包含文章与 Memo，不因本决定改变条目类型。
- 标签描述 MUST 在公开标签详情中展示；分组描述本期不要求公开展示。

### REQ-STC-005 — 编辑推荐

- 文章与 Memo 的前置字段标签、Memo 正文内联 `#tag`、Playbook Topic 分类、Playbook 项目记录标签与 Playbook frontmatter 标签输入 MUST 从共享集合获得推荐。
- 推荐 MUST 按当前操作者可读范围过滤；推荐 MUST 是提示而非强制，作者仍可手工输入集合外的新标签。
- 新标签在内容保存或发布后 MUST 自然进入集合；系统 MUST NOT 要求先创建标签再使用。
- `ai.tag_suggest` MUST 只返回共享集合中存在的、当前操作者可读的标签；不得创造新标签；集合内没有足够相关结果时 MAY 返回更少结果或空结果。
- `tag.list` 与共享推荐接口 MUST 使用同一可见性与身份规则。

### REQ-STC-006 — 标签增强信息

- `tags` 与 `tag_categories` MUST 只保存图标、描述与浏览分组等增强信息；MUST NOT 以这些行创建标签身份、成员关系或计数。
- 没有内容支撑的增强信息 MUST 保留为休眠行，MUST NOT 出现在公开面或推荐中；管理端 MUST 能查看并手动清理，MUST NOT 自动删除。
- 标签描述 MUST 可编辑并在公开标签详情展示；分组描述本期 MAY 保留数据但不要求公开展示。
- 浏览分组 MUST 沿用既有规则：显式配置优先，含 `/` 的层级标签按第一段自动分组，其余进入 Other；MUST NOT 为单段 Playbook 分类新增自动分组。
- 统一搜索 MUST 继续把标签作为关键词；本期 MUST NOT 新增标签筛选维度。

### REQ-STC-007 — 改名与迁移

- `tag.rename` MUST 被定义为内容批量改写与增强信息迁移，MUST NOT 被定义为修改标签目录。
- 文章与 Memo 的标签改写 MUST 在一个事务内完成，并继续遵守既有内联标签与 canonical 文件规则。
- 项目展墙的代码维护引用 MUST 继续导致改名拒绝，不得部分应用。
- Playbook 侧 MUST 在改名响应中返回受影响对象与生成的草稿；实际改名 MUST 只为受影响对象生成或更新草稿，MUST NOT 自动发布。
- 改名 MUST 串行化执行；冲突检查后并发出现的 Playbook 草稿 MUST 使改名中止，MUST NOT 覆盖或删除其他操作者的草稿。
- Playbook 标签仅来自已采用目录且源内容库为空时，改名 MUST 以冲突拒绝并说明需要同步源库；MUST NOT 写入博客数据。
- 任一受影响 Playbook 对象存在未合并草稿冲突时，改名 MUST 在写入博客数据前整体中止并返回冲突。
- 目标标签已存在时 MUST 拒绝改名；MUST NOT 隐式合并两个身份。
- 改名 MUST 迁移旧身份的增强信息；MUST NOT 依赖正文 Taxonomy 标签行，正文标签行的删除由源库迁移拥有。

### REQ-STC-008 — 源库写入契约与迁移

- Playbook 源库 MUST 把项目实践的标签声明写入记录元数据 `insights.tags`；项目正文 `## Taxonomy` MUST NOT 声明标签。
- 源库 MUST 提供确定性、可校验的项目标签写入路径（`set-project-tags` 或等价命令），并 MUST 在 `audit` 中校验元数据标签的数量与格式。
- `sync-insights` MUST NOT 从正文标签派生或覆写 `insights.tags`；项目标签读取 MUST 不再以正文优先。
- 源库迁移 MUST 删除 50 个现有项目快照中的 `- Tags:` 行，保留 `insights.tags` 与标签依据说明；旧扁平项目标签与 Topic 分类 MUST 通过显式映射迁移为多级路径，MUST NOT 自动推断层级；映射在内容写入前确认。
- 迁移后 MUST 重新生成依赖项目标签的派生报告。
- 发布顺序 MUST 为源库先迁移并发布新 revision，再切换博客解析器；旧博客解析器在正文无标签时回退元数据的行为 MUST 保证迁移窗口不丢标签。
- 博客 MUST 删除 Playbook 正文标签解析路径；切换后 MUST 只读记录元数据与 Topic frontmatter，MUST NOT 保留双源。
- 独立部署的 `style-playbook.ivanli.cc` 服务 MUST NOT 被视为本主题的实现范围；其与源库标签字段的兼容性由源库发布验证覆盖。

### REQ-STC-009 — MCP authoring 契约

- 博客 MCP server MUST 向客户端提供 authoring instructions，说明 Topic 标签写入 `frontmatter.catalog_categories`、项目标签写入 `record.insights.tags`，正文不写 `- Tags:`。
- `playbook.create_draft` 与 `playbook.update_draft` 的 `frontmatter`、`record`、`body` 字段 MUST 带有可读描述，重复上述标签位置与正文约束。
- `ai.tag_suggest` 的提示与工具描述 MUST 删除“必要时创造新标签”的授权，并明确只能从共享集合选择。
- MCP 契约 MUST NOT 假设存在独立的远端生成服务或常驻生成进程；它只约束连接博客 MCP 的客户端如何提交内容。

## Verification

### VER-STC-001

- Method: 用 NFC、前后空白、开头 `#`、大小写、层级路径与名称自带斜杠的样例检查规范化、身份合并、祖先聚合与实体去重；检查 `shadcn/ui` 迁移后的身份；用没有内容引用的增强信息检查成员资格。
- covers: `REQ-STC-001`
- Pass condition: 身份只由规范化字符串决定；`Develop/React/shadcn-ui` 是三级标签且叶子 `shadcn-ui` 不含斜杠，`Develop/Node` 是两级标签；大小写与近似值不自动合并；增强信息不改变成员或计数；新标签只来自内容。

### VER-STC-002

- Method: 构造文章、Memo、项目展墙、公开/私有 Topic、带 metadata 与正文 Tags 的项目实践、Policy 的混合集合，分别检查共享集合与公开投影输入。
- covers: `REQ-STC-002`
- Pass condition: 只消费规定字段；正文 Tags 被忽略；Policy 不贡献标签；缺少项目标签不阻塞博客发布。

### VER-STC-003

- Method: 在管理员、非管理员、公开三种读取范围下构造草稿、未发布、私有与公开内容；检查摘要计数、索引条件与项目卡片标签展示。
- covers: `REQ-STC-003`
- Pass condition: 管理推荐按可读范围包含未公开内容；公开计数与索引只含公开引用；项目展墙与 Playbook 项目实践不单独触发索引；Playbook 项目卡片展示公开项目记录声明的标签。

### VER-STC-004

- Method: 生成公开快照并访问 `/tags`、带 Playbook 引用的 `/tags/<path>`、时间线 API 与标签 RSS；检查 Playbook 页面标签链接。
- covers: `REQ-STC-004`
- Pass condition: 索引包含公开 Topic 分类；详情包含公开主题与项目实践标签；两类分区独立且不进入日期时间线；API 字段可区分；RSS 不变；链接只指向公开详情。

### VER-STC-005

- Method: 逐一操作文章/Memo 前置字段、Memo 内联标签、Playbook 创建与编辑输入，并调用推荐与 `ai.tag_suggest`；输入集合外标签后保存内容。
- covers: `REQ-STC-005`
- Pass condition: 所有输入获得按范围过滤的推荐；AI 不返回集合外标签；手工新标签在保存/发布后进入集合，无需预创建。

### VER-STC-006

- Method: 编辑图标、描述与分组，构造无内容支撑的增强行；检查公开页面、推荐、分组顺序与搜索引擎输入。
- covers: `REQ-STC-006`
- Pass condition: 增强信息不改变身份或计数；休眠行不可见但保留；分组规则与描述展示符合要求；搜索没有新增标签筛选。

### VER-STC-007

- Method: 对文章、Memo、项目展墙代码引用与多个 Playbook 对象执行改名；构造已有草稿冲突、目标已存在与正常改名样例。
- covers: `REQ-STC-007`
- Pass condition: 博客改写原子完成；代码引用拒绝；Playbook 只生成草稿且不自动发布；冲突整体中止；目标存在时拒绝且无隐式合并；增强信息迁移。

### VER-STC-008

- Method: 在源库夹具上运行标签写入命令、`sync-insights` 与 `audit`；按迁移映射对 50 个项目做 dry run 与迁移后审计；用旧博客解析器读取迁移后的快照。
- covers: `REQ-STC-008`
- Pass condition: 元数据成为唯一来源；正文 Tags 被 audit 拒绝；映射产生预期多级路径且不自动推断；迁移不丢标签；派生报告刷新；旧解析器回退可用，切换后博客只读元数据。

### VER-STC-009

- Method: 检查 MCP server 初始化参数与 `playbook.create_draft` / `update_draft` 的字段 schema 描述；检查 `ai.tag_suggest` 的提示与工具描述；用元数据与正文两种提交方式执行草稿创建。
- covers: `REQ-STC-009`
- Pass condition: 客户端可见 authoring 说明与字段描述；正文 Tags 不再被提示为有效写法；`ai.tag_suggest` 只返回集合内标签；MCP 契约不依赖外部生成服务。

## Related ADRs

- [原生项目标签发现](../../adr/0013-native-project-tag-discovery.md)（已被取代）
- [内容库与内容仓库双向同步](../../adr/0043-database-content-authority-and-repository-sync.md)
- [源库读写决策](../../adr/0047-source-library-playbook-authoring.md)（已被取代）
- [Playbook 内容权威迁入内容库](../../adr/0053-playbook-database-content-authority.md)
- [公共标签索引只列出内容标签](../../adr/0059-content-tag-index-scope.md)（已被取代）
- [标签以写入为唯一解析点](../../adr/0060-tag-write-side-authority.md)
- [共享标签集合以内容声明为唯一来源](../../adr/0062-shared-tag-collection.md)

## Visual Evidence

- None

## References

- [实现状态](./IMPLEMENTATION.md)
- [主题历史](./HISTORY.md)
- [旧标签迁移映射](./TAG-MIGRATION.md)
- [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md)
- [Style Playbook 集成](../style-playbook-integration/SPEC.md)
- [GLOSSARY.md](../../../GLOSSARY.md)
