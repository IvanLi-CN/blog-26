# 项目标签原生发现

## Context and Scope

项目分类需要与文章、闪念共享原生标签发现能力。范围以 [共享标签集合](../shared-tag-collection/SPEC.md)（ADR 0062）为准，并继承 ADR 0013（已被取代）的项目目录分类边界与 ADR 0059（已被取代）的内容标签边界：项目目录仍是唯一分类来源，公共索引列出由文章、Memo 与公开 Playbook Topic 分类支撑的内容标签；不改变项目 MDX、领域、海报或文章存储，不自动运行 AI 分组，不给项目编造日期。

## Terms and Interfaces

- 项目目录：仓库维护的项目身份、排序及标签来源。
- 标签目录：按实体去重、包含祖先的公共或授权管理读取模型。
- 快照：`tags.projectsByTag: Record<string, string[]>`。
- `/api/public/tags/timeline` 与对应 tRPC：`projects` 与 dated `items` 并列。

## Requirements

### REQ-TAGS-001

项目目录 MUST 是项目身份及标签的唯一来源，严格使用 ADR 0013 的 18 项项目分类和五项兼容写法。首页 featuredTags MUST 是完整标签子集且最多两项，并使用获批的六组技术栈摘要。

### REQ-TAGS-002

- 统一目录 MUST 合并符合读取权限及既有素材有效性条件的文章、闪念与目录项目。标签采用 NFC、分段去空白、移除前导 # 与空层；保留大小写、内部空格、+、²。每种实体每个路径含祖先最多计一次，count MUST 等于分类型计数之和。闪念标签以写入时合并后的存储值为准，读取侧 MUST NOT 再叠加正文解析结果。公共索引与标签数量 MUST 只包含由 dated 内容（文章或闪念）或 [共享标签集合](../shared-tag-collection/SPEC.md) 纳入的公开 Playbook Topic 分类所支撑的标签；项目分类 MUST 仍参与目录聚合、保留自身路由与详情页项目分区。

### REQ-TAGS-003

快照 MUST 提供 projectsByTag 的 slug 引用，并在读取旧快照时从公开文章/闪念与当前项目目录重建标签摘要、关联及 dated 时间线，保留生成时间及内容。公共分组和图标引用 MUST 仅包含公开目录标签；显式配置的分组 MUST 优先，未配置的层级标签按第一段成组且裸父段并入同组，第一段与配置分组标题相同时 MUST 并入该配置分组，其余归 Other；无图标使用原生回退。

### REQ-TAGS-004

- 标签时间线 API MUST 提供完整 projects 集合及原有 items、nextCursor、hasMore。项目按目录排序且不随 cursor 缩减；dated 内容先精确或后代匹配并过滤权限，再按日期和 id 降序分页。文章查询 MUST 保持文章专用。后台分组、图标、AI 输入及 MCP 标签列表 MUST 使用统一目录，读取不得写入数据库。
- 公开 Playbook 主题与项目实践 MUST 通过 [共享标签集合](../shared-tag-collection/SPEC.md) 定义的独立字段返回，不混入 dated `items`。

### REQ-TAGS-005

- 项目标签 MUST 使用无 hydration 的原生标签链接组件。标签索引 MUST 显示分类型计数且只列出由文章、Memo 或公开 Playbook Topic 分类支撑的标签；详情先呈现无日期项目紧凑条目，再呈现文章/闪念时间线。桌面项目条目 MUST 使用原生卡片；移动端 MUST 使用原生连续阅读行。项目条目 MUST 展示 Logo 或 Icon，优先复用现有项目资源；展示区域保持 1:1，非方形资源按原比例完整展示，禁止裁切或拉伸。项目独有标签 MUST 显示 dated 空状态且生成合法空 RSS；未知标签 MUST 返回 404。布局、焦点、主题和触控尺寸 MUST 遵守 Nature UI 响应式合同。
- 公开 Playbook 主题与项目实践分区由 [共享标签集合](../shared-tag-collection/SPEC.md) 定义；本主题只拥有项目条目、文章与 Memo 时间线、分类型计数和空状态。

在小于 640px 的视口中，标签 MUST 使用 13px 字号及 26–28px 的单行可见胶囊，长标签允许自然换行。项目标签清单 MUST 减少横向留白并移除额外行间距；标签实际点击区域 MUST 保持至少 44px，紧凑呈现不得造成命中区域重叠。

### REQ-TAGS-006

剪藏行的判定基准 MUST 取 `metadata.content`，改写 MUST 落回该字段，`posts.body` 保持阅读投影；两者是同一份原稿时 MUST 一起更新，保证重复执行不产生新改动。同义合并 MUST 把旧身份的分组、图标与描述搬到目标 id，旧 id 仍被归档内容或项目分类引用时 MUST 保留该行。形状判据 MUST 只排除标签系统表示不了的字符（标点残片），不得删除 `Café/Roast`、`Node.js`、`USB-C PD + PPS` 这类人工可用的写法。

### REQ-TAGS-007

- 标签 MUST 以数据库为唯一真相。内容保存时 MUST 把显式标签与正文内联标签合并写入 `posts.tags`；正文移除某个内联标签时 MUST 同时把它从存储值中移除，即使调用方仍回传旧值。授权的推送与合并 MUST 以作者上一次写入的正文（`metadata.content`）为基准，MUST NOT 使用剪藏阅读投影 `posts.body`。本地文件权威下，合并结果 MUST 同时写入 canonical 文件的 frontmatter，避免随后的扫描按「frontmatter ∪ 正文」把已删除的标签还原。授权读取、公共快照、索引、时间线与搜索 MUST 只使用存储值，MUST NOT 用正文解析结果二次叠加。解析器变更后 MUST 通过幂等回填脚本重建存量存储值。

## Verification

### VER-TAGS-001

- Method: 目录与 ADR 清单审计；首页子集断言。
- covers: `REQ-TAGS-001`
- Pass condition: 对应合同的计数、过滤、兼容、交互及路由断言全部成立。

### VER-TAGS-002

- Method: 纯聚合器、授权读取测试；React 的 10 个项目加文章与闪念总数为 12；I²C 不等于 I2C。
- covers: `REQ-TAGS-002`
- Pass condition: 对应合同的计数、过滤、兼容、交互及路由断言全部成立。

### VER-TAGS-003

- Method: 旧快照及 preloaded bundle 测试；新增与移除目录关联检查。
- covers: `REQ-TAGS-003`
- Pass condition: 对应合同的计数、过滤、兼容、交互及路由断言全部成立。

### VER-TAGS-004

- Method: 分页、后台、MCP 和元数据测试；大小写与 SQL 通配符隔离；AI 保留规范名称。
- covers: `REQ-TAGS-004`
- Pass condition: 对应合同的计数、过滤、兼容、交互及路由断言全部成立。

### VER-TAGS-005

- Method: 共享组件 Storybook 与受控真实模板 ui_demo；桌面及 393、375、360、320px light/dark 导航、几何和 RSS 断言。
- covers: `REQ-TAGS-005`
- Pass condition: 对应合同的计数、过滤、兼容、交互及路由断言全部成立。

### VER-TAGS-006

- Method: 解析器单元测试（代码区域、边界、数字、色值）；清洗脚本 dry-run 对账脏值、同义合并与无引用分组。
- covers: `REQ-TAGS-006`
- Pass condition: 对应合同的计数、过滤、兼容、交互及路由断言全部成立。

### VER-TAGS-007

- Method: 写入合并单元测试与数据库权威保存测试；读取只信存储值的目录、时间线与快照断言；回填脚本对生产库只读副本 dry-run。
- covers: `REQ-TAGS-007`
- Pass condition: 保存正文即落库内联标签，正文移除后标签消失，未落库的内联标签不出现在目录或时间线。

## Related ADRs

- [项目目录与内容边界](../../adr/0001-project-detail-mdx-authoring.md)
- [公共移动内容流](../../adr/0003-public-mobile-content-stream.md)
- [原生项目标签发现](../../adr/0013-native-project-tag-discovery.md)（已被取代）
- [公共标签索引只列出内容标签](../../adr/0059-content-tag-index-scope.md)（已被取代）
- [标签以写入为唯一解析点](../../adr/0060-tag-write-side-authority.md)
- [共享标签集合以内容声明为唯一来源](../../adr/0062-shared-tag-collection.md)

## Visual Evidence

The owner confirmed this mock-only evidence set. Page evidence uses the controlled Astro `ui_demo` fixture at 393×852 with `devtools-emulate`; component evidence uses the `public-native-tag-link--mobile-dark` Storybook canvas bound to 393×852. Page normalization requires no cropping. Component capture includes the declared opaque theme surface and its 32px source-owned margins.

![Mobile project tags, light theme](./assets/mains-aegis-mobile-light.png)

![Mobile homepage tags, light theme](./assets/home-mobile-light.png)

![Mobile project tags, dark theme](./assets/mains-aegis-mobile-dark.png)

![Mobile native tag component, dark theme](./assets/storybook-mobile-dark.png)

## References

- [Nature UI](../nature-front-ui/SPEC.md)
- [Implementation](./IMPLEMENTATION.md)
- [History](./HISTORY.md)
