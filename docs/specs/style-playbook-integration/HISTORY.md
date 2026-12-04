# Style Playbook集成主题历史

> 本文件记录历史模型与实现；动态来源的现行契约见 [ADR 0053](../../adr/0053-playbook-database-content-authority.md) 与 [SPEC.md](./SPEC.md)。下文 GitHub-only 与源库采用描述属于 ADR 0047 时代历史。

## Lifecycle / Compatibility

本主题是 active 的长期需求主题。博客原生阅读集合保留既有合同；静态发布契约已废弃，但静态站仍随产品发布构建，只作为历史输入保留；动态服务的内容库、公开投影与投影代边界记录在 [内容库与投影 Spec](../style-playbook-authoring/SPEC.md) 与 [ADR 0053](../../adr/0053-playbook-database-content-authority.md)；ADR 0047 与 0030 为历史。文章与 Memo 的实时 console 边界继续由 [ADR 0010](../../adr/0010-self-contained-console-runtime.md) 定义。

## 管理端 RAG 覆盖状态修复

数据库快照改造期间，状态接口曾以空占位结果替代真实覆盖，前端又将待投影等未知原因误译为快照缺失。修复恢复复用现有 `ragCoverage`，将选定数据库快照显式绑定到同一次覆盖计算，并保留 unavailable 分类为 null 的契约；未改变内容采用、向量生成或数据库格式。

## GitHub-only 动态来源与数据库快照

本轮需求收敛将动态服务的来源从静态站公开指针和 Release 资产改为 GitHub 内容提供方。默认仓库为 `IvanLi-CN/style-playbook-skills`，默认 ref 为 `main`，服务解析 branch/tag/commit 为单一 commit SHA，并从该 commit 的固定公开导出读取完整内容。静态站仍可独立发布访客内容，但不再是动态服务的读取入口或回退来源。

来源比较使用 provider、配置仓库/ref、resolved commit 与完整内容 hash：同 source revision 的 hash 不一致仍是 stale 候选，只有结构、公共边界或内部文件 digest 校验失败才是无效候选；配置仓库/ref 或 commit 改变但内容相同只更新来源修订；只要内容 hash 不同且候选通过校验，就整体替换 current 快照，并按 source revision 变化更新来源修订。数据库保留 current/previous，GitHub 失败或候选无效时继续使用 current；启动、默认五分钟轮询和管理员异步触发共用同一采用边界。同步状态、回退原因和 RAG 覆盖不足只对管理员可见，访客只读取已采用内容。

对应长期契约见 [SPEC.md](./SPEC.md)、[内容库与投影 Spec](../style-playbook-authoring/SPEC.md) 与 [ADR 0053](../../adr/0053-playbook-database-content-authority.md)。本节记录历史需求决定，不代表运行时代码、数据库迁移或部署配置已经完成切换。

## 双可见性与补充包接收

Blog 数据合同现在区分项目的 `catalog_visibility` 与 `source_visibility`，并由 Topic 自己的 `catalog_visibility` 决定 Topic 是否进入公共包。`related_projects` 是唯一的机器关系来源，正文前置链接不再参与 Blog 构建。上游同一 Release 发布 `playbook-public.tar.gz` 与可选的 `playbook-private-supplement.tar.gz`；静态发布构建验证补充投影并把 overlay 并入自己的 edition seed，公共静态站和匿名接口仍只读取公开包。早期 console 曾通过受保护接收端按 source identity 暂存 overlay 并在管理员 API 中合并；该接收端与运行时 overlay 已随源库读写迁移移除，管理员改为直接读取同版完整源库快照。

共享正文已经是整理后的共享知识，接收端不执行 sanitizer、敏感词替换、标题改写或逐段重写；结构化边界不合法时直接拒绝或忽略不安全 overlay。静态构建仍覆盖首次应用输入冻结、backend dist 与公开读取路径；console 的管理员读取路径改由源库快照提供。

以下保存初始研究基线及其设计影响。核对时间为 2026-10-02；上游源码基线为 `9156e9f68e5659927b1c5960a3f1ce783b7d7f44`。这些来源事实不代表能力已经实现；当前覆盖见 [IMPLEMENTATION.md](./IMPLEMENTATION.md)。

## 访客元信息展示边界

公开 Topic 的标题区域出现 `schema_version`、`slug`、`confidence`、路由配置等知识源维护字段，暴露了“字段可公开”与“字段值得展示”之间的区别。需求明确要求先按访客价值筛选，再以人类语言呈现；不能仅把原始字段翻译成中文，也不能把摘要或正文归入元信息区。例行维护日期默认隐藏，明确影响适用性的过时、废弃或替代状态保留为中文提示；资源阅读沿用同一原则，源码与下载保持原文。内容版本对访客没有足够价值，不在公开阅读界面展示；版本身份继续保留于公开数据、缓存与运维追溯记录。原先要求“版本可见”的阅读验收据此调整，已有 ADR 的呈现后果同步修正，不改变已发布快照的一致性边界。

该范围记录于 `REQ-PBI-016` 与 `VER-PBI-016`，实现缺口记录于 [IMPLEMENTATION.md](./IMPLEMENTATION.md)。这是既有阅读呈现的可逆调整，不改变知识源所有权、静态站 Playbook 版本身份或公开包安全边界，因此没有新增 ADR。

本次博客消费端实现新增纯函数筛选层：详情只输出明确影响适用性的中文状态提示，入口与索引移除自动生成的内容版本。实现保留 edition 身份、公开包和缓存契约，并以固定公开样例补齐 SSR、无脚本与访客元信息回归。

## 来源身份与已发布产物

通过 `gh repo view IvanLi-CN/style-playbook-skills` 与 `gh api repos/IvanLi-CN/style-playbook-skills` 核实：仓库规范身份仍为 `IvanLi-CN/style-playbook-skills`，`private=true`、`visibility=private`、默认分支为 `main`。来源链接为 [上游仓库](https://github.com/IvanLi-CN/style-playbook-skills)。匿名网页/API 返回 404 与其私有状态一致，Git clone 成功不能证明匿名可读。

`gh release view` 查询到最新 Release `v2.3.2`，发布于 `2026-09-26T06:28:47Z`，其 tag 解析到 `8005cb01fe64dc35062809e57e3fa696d91c3679`；API 返回 `assets=[]`。见 [该 Release](https://github.com/IvanLi-CN/style-playbook-skills/releases/tag/v2.3.2)。Release 对象和当前 `main` 是不同输入，不能用当前分支内容冒充该已发布版本。

设计影响：博客 CI 需要明确的上游只读权限，或上游单独发布可公开消费的导出物。访客、浏览器与 console 不能依靠匿名访问私有 Release；GitHub 读取凭据应停留在构建边界。

## 上游已经提供的公开契约

上游 [README](https://github.com/IvanLi-CN/style-playbook-skills/blob/9156e9f68e5659927b1c5960a3f1ce783b7d7f44/README.md) 区分公开 SSG 与内部管理 CSR。公开目录由 Rust CLI `export-public-data` 生成，搜索由 `export-public-search` 生成；前端读取该目录生成页面。

[read_model.rs](https://github.com/IvanLi-CN/style-playbook-skills/blob/9156e9f68e5659927b1c5960a3f1ce783b7d7f44/src/read_model.rs#L274) 的 `load_public_catalog`：

- 读取 checked-in visibility 元数据，缺失或非法时失败。
- 要求公开项目具有已提交的经验快照。
- 去除私有项目、关联非公开项目的 Topic 和内部 Policy Skill。
- 校验公开 Policy Skill、依赖可见性及公开 URL 契约。
- 序列化前执行 `privacy::validate_public_value`，检测失败则不产生成功结果。

[models.rs](https://github.com/IvanLi-CN/style-playbook-skills/blob/9156e9f68e5659927b1c5960a3f1ce783b7d7f44/src/models.rs#L118) 定义 `PublicProjectListItem` / `PublicProjectDetail`、`PublicTopicListItem` / `PublicTopicDetail`、`PublicPolicySkillDetail` 与 `PublicCatalog`；公开结构移除了生成历史、thread ID、仓库本机路径及选中参考项目等内部字段。目录不含独立的六组 Skill/读写 Skill 文档集合。

设计影响：博客复用公开目录，避免重新扫描原始 Markdown 或复制内部 API 数据。现有目录可支撑 Topic、项目实践和 Policy Skill 的原生页；浏览全部技能主文档需要新增上游公开契约。

## 上游 SSG 与 Release 的差距

[web/package.json](https://github.com/IvanLi-CN/style-playbook-skills/blob/9156e9f68e5659927b1c5960a3f1ce783b7d7f44/web/package.json) 的 `build:public` 依次导出目录、搜索、静态资源与 HTML。

[render-public.tsx](https://github.com/IvanLi-CN/style-playbook-skills/blob/9156e9f68e5659927b1c5960a3f1ce783b7d7f44/web/scripts/render-public.tsx#L41) 生成：

- `web/dist-public/data/catalog.json`：目录索引；这不是包含全部详情的 `PublicCatalog`。
- `data/projects/<slug>.json` 和 `data/topics/<slug>.json`：详情数据。
- `data/search-documents.json`：公开搜索文档。
- `/projects/`、`/projects/<slug>/`、`/topics/`、`/topics/<slug>/`：完整 HTML 与公开 bootstrap。

输出检查拒绝 `settings/`、`generations/` 和 `api/internal/` 路径。[CI Main](https://github.com/IvanLi-CN/style-playbook-skills/blob/9156e9f68e5659927b1c5960a3f1ce783b7d7f44/.github/workflows/ci-main.yml) 构建公开 SSG，并检查生成产物及 gitleaks。

所检查的 [Release workflow](https://github.com/IvanLi-CN/style-playbook-skills/blob/9156e9f68e5659927b1c5960a3f1ce783b7d7f44/.github/workflows/release.yml#L327) 发布 Docker 镜像并创建 GitHub Release，没有上传公开 JSON 或 SSG Release asset 步骤。此结论限定于该源码基线和已查询的 Release，不代表所有外部部署渠道。

设计影响：应在上游 release 流程中补充固定版本的公开数据资产；博客原生页消费数据，不需要复制上游 React 页面或运行 Rust 管理服务。

## 博客已有的发布与运行边界

[astro.config.mjs](../../../astro.config.mjs) 读取构建期 `BLOG_BUILD_TARGET=console|public`，分别输出 Astro server 到 `console-dist` 或 static 到 `site-dist`。[site/lib/public-site.ts](../../../site/lib/public-site.ts) 的 `getSnapshot` 在 console 中执行 `buildPublicSnapshot`，静态构建则读快照文件。[export-public-site-data.ts](../../../scripts/export-public-site-data.ts) 创建或复用该文件。Console 启动时不再重新注入构建目标；模式已固化在对应产物中。

[ADR 0010](../../adr/0010-self-contained-console-runtime.md) 明确 console 是自包含 SSR 应用；公开静态站与 console 的实时 Memo 可以有不同新鲜度。该实时边界不自动适用于尚未接入的Playbook。

按照 [产品发布合同](../manual-version-release/SPEC.md)，静态前台与完整功能 Docker 镜像共享同一产品版本。Playbook 的静态产物和 console 读取的内容身份继续遵循本主题的公开包与已部署指针合同；应用发布准备和实际发布的实现状态见 [发布实现状态](../manual-version-release/IMPLEMENTATION.md)。

[fetch-public-content-bundle.sh](../../../scripts/fetch-public-content-bundle.sh) 即使设置 snapshot URL 仍要求 bundle URL；刷新后用 console 返回的 posts/memos/tags 覆盖下载快照。它不能直接承接 Playbook 数据。

设计影响：新增独立的Playbook数据输入与内容更新入口，复用静态构建/校验/部署步骤。避免把Playbook塞进依赖 console 的现有快照，以及避免每次内容更新都发布应用版本和镜像。

## 搜索边界

[search-model.ts](../../../src/components/search/search-model.ts) 当前只定义 `post` / `memo` 结果和 `/posts/<slug>` / `/memos/<slug>` 目标。[SearchPageIsland.tsx](../../../site/components/SearchPageIsland.tsx) 调用 console 公共搜索 API。

设计影响：统一搜索需要新增Playbook结果类型及显式 URL；上游搜索文档中的 `/projects`、`/topics` 与 section anchor 必须映射到Playbook命名空间。目录/详情/搜索应绑定同一个版本，不能伪装成文章来复用 posts 表。

## 搜索内容身份与命中位置

整页、章节和命令是检索粒度，不是读者看到的独立内容身份。将每个搜索文档直接呈现为顶层结果，会让一篇长文反复出现，并占据结果名额；仅按标题去重会误合并同名内容，而直接丢弃章节命中会损失精确定位能力。

统一搜索因此采用“一个内容搜索结果，多个章节子结果”的呈现边界：按规范内容身份聚合，保留权威主标题与最佳匹配片段，默认直接显示最多三个不同的匹配章节，其余在同一主结果内展开。初始方案保留来源分组，后按主人澄清取消展示分区；内容排名取最高有效命中相关性，数量上限与计数按聚合后的内容计算，防止章节数量影响顶层排名或挤掉其他内容。

按内容聚合、保留章节定位以及默认显示最多三个子结果的方向在需求访谈中由主人确认，长期约束与验收分别见 `REQ-PBI-012` 至 `REQ-PBI-014` 和 `VER-PBI-012` 至 `VER-PBI-014`。实现覆盖与源码勘察限制记录在 [IMPLEMENTATION.md](./IMPLEMENTATION.md)。该结果组织方式可以在现有阅读与搜索边界内调整，不引入新的持久身份体系或检索服务，因此不另设架构 ADR。

主人补充要求高亮只强调匹配文字，不增加左右留白或影响原文排版。搜索高亮因此采用不占布局空间的颜色与背景强调，保持原有文本、字体与字重；验收同时比较文字与浏览器几何，避免只删除字符串空格却继续保留内边距或加粗造成的宽度变化。长期约束与验收见 `REQ-PBI-015` 和 `VER-PBI-015`。

## GitHub 自动触发约束

[GITHUB_TOKEN 官方说明](https://docs.github.com/en/actions/concepts/security/github_token) 明确 token 权限限于 workflow 所在仓库；它产生的事件通常不会新建 workflow run，`workflow_dispatch` 与 `repository_dispatch` 是例外。因此不能依靠上游由该 token 创建的 Release 再自动触发独立 `release: published` workflow。

[workflow_dispatch REST 接口](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) 支持 fine-grained token，需要目标仓库 `Actions: write`。[repository_dispatch REST 接口](https://docs.github.com/en/rest/repos/repos#create-a-repository-dispatch-event) 则需要 `Contents: write`。[workflow 事件文档](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) 说明相关 workflow 应存在于默认分支。

设计影响：上游成功发布数据后显式 dispatch 博客 workflow，或由博客定时检查补漏；跨仓库调用使用明确授予的目标仓库凭据。dispatch 参数应由接收端重新核对，不能把通知本身当作已验证内容。

## 验证限制

本研究使用 `gh` 只读接口、固定上游源码及博客工作区源码。代码图工具不可用，结构结论使用源码核对。未核实 EdgeOne 控制台配置、fine-grained PAT 可用性或实际跨仓触发，没有导出可公开实体的数量，也没有上传、触发 workflow 或更改私有仓库可见性。

## References

- [长期需求](./SPEC.md)
- [实现状态](./IMPLEMENTATION.md)
- [ADR 0011](../../adr/0011-published-playbook-read-model.md)

## 搜索聚合实现边界

浏览器独立 Playbook 排名与来源独立上限曾属于搜索聚合的实现边界。需求确认“全部”应按共同相关性排序，现代服务端入口也应覆盖公开资源正文，管理员应统一管理本地与 Playbook 同步。长期契约因此改为同一服务端排名和全局容量，文件命中归入所属 Policy Skill，内容所有权和发布指针仍独立；历史页面与组件验证不能证明这些能力已经完成。决定见 [ADR 0024](../../adr/0024-unified-search-and-playbook-sync-management.md)，实现缺口见 [IMPLEMENTATION.md](./IMPLEMENTATION.md)。

搜索聚合以 `ea9fcea19ab9546a9c1b4456d54500866f567540` 为开发起点，保留已确认的需求和术语文档改动。交付同步到 `295f37394cc8f649bd501a353e2670a58dd5a816`，保留主线的 Web Demo 正式路由证据约定与组件 Storybook 边界；搜索组件交互继续在 Storybook 验证，页面截图使用独立 Web Demo。

实现将搜索文档身份与内容身份分开，不修改上游公开索引格式或公开搜索数组 API；数据库行、向量命中与章节数量都不作为顶层结果数。旧的短文本原始行截断会让重复路由耗尽候选，已改为排名、内容去重之后再截断。高亮使用继承上下文排版的内联 mark，浏览器同时验证字符位置和复制文本。

主人拒绝首组搜索截图，要求展示更加自然、美观。后续调整只收敛结果卡片的视觉层级、摘要密度与悬停反馈，保留聚合身份、入口、排序、展开和高亮无排版影响的既定契约；正式视觉资产仍以当前截图确认作为门禁。

主人随后指出展示奇怪，并质疑是否符合常规搜索结果的阅读习惯。分析认为原有章节竖线、分隔和箭头过于接近目录面板，因此收窄结果列，将章节改为主结果内部的紧凑附属链接。短预览选择匹配所在段落，保留原文字切片；几何比较同时覆盖主摘要和两种章节宽度。

主人确认附属链接层级更清晰，并指出桌面右侧空白不合适。结果卡片恢复内容区全宽，与查询面板两侧对齐，保留紧凑摘要和章节附属链接；桌面交互场景增加对齐断言。

主人指出直接铺满仍像硬拉宽，明确要求大屏幕使用左侧操作、右侧结果的双栏布局。搜索输入、分类筛选与建议词集中到左栏；小屏保持上下排列，聚合、展开、缓存与高亮契约不变。建议词复用现有来源和点击行为，没有建议时使用输入框已有的示例词，不增加搜索请求。

主人明确指出没有授权按来源分组展示。搜索页面因此移除“执念”和“文章与闪念”标题及来源分区，使用单一连续列表并保留输入结果顺序；同一内容内部的章节聚合、类型筛选、来源独立排名和上限继续保留。跨来源分数不直接比较，展示层不额外按来源重新排列。

主人指出搜索输入外框与按钮的圆角不协调，要求使用 Impeccable polish 收敛。调整限于搜索控件：外框使用胶囊曲率，图标按钮使用 44px 正圆，按钮与外框上、下、右三侧内缩一致，并移除悬停位移；保留大屏双栏、统一结果列表、章节聚合与高亮契约。

主人认可搜索框与按钮的圆角协调，但指出输入框偏高、左栏偏窄。保留同心曲率和 44px 按钮，将外框高度收至 54px，上、下、右三侧内缩收至 5px；桌面操作栏在 1024px 起加宽至 320px，1280px 起为 352px，保留 32px 栏间距和窄屏上下布局。

主人确认搜索框高度与桌面左栏宽度协调，可以作为最终效果；正式视觉证据保存为桌面与移动明暗主题四张页面图片，以及一张章节展开组件图片。

交付前主线合入手动产品发布机制，候选同步至 `8bfc0b602fd849bc129763c97c46821afc9749be` 并重新通过 821 项仓库测试、32 个搜索交互场景及三类构建 smoke。搜索展示源码与已确认候选相同；发布影响由基线差异推导（当时的逐文件影响记录现已废弃），公开 API 与持久状态兼容性依据见对应迁移与 SPEC。

正式审查将多词摘要定位问题归入同一修复批次。正文检索可按 AND 匹配不同位置的词，摘要却只查整段查询，可能漏掉后段命中；修复使用检索器的实际命中词选择上下文，保留原文字符与规范章节入口。来源失败提示与主线一致，统一列表顺序已有交错来源 Story 断言，分别作为审查观察处理。

首轮 PR #172 guest E2E 暴露重构后遗留的类型、内容与按压反馈选择器，以及浅色移动标题对比度不足。修复使用实际主链接和稳定内容标识，保留既有验收阈值；823 项仓库测试、34 个搜索 Storybook play、三个受影响的 guest 场景及各构建通过。主人确认浅色移动结果强调色略微加深后的完整证据组可作为最终效果，更新五张主题证据；受影响审查与当前 head CI 随最终候选刷新。

## 项目技术栈展示收敛

主人确认按语义解析技术栈，并明确要求禁止分栏、压缩标签页和列表间距、折叠 chip 按宽度显示一行、剩余计数紧跟内容。原始 JSON 采用低强调平面入口，展开允许面板，但开合工具栏不得位移；最终两种状态固定左右 12px 留白，与代码区一致。桌面与移动页面证据已确认并归档。

## 内容同步数量与 RAG 覆盖缺陷修复

主人确认按唯一公开父内容统计 RAG 主卡、按预期分块统计详情，来源收录包含当前 local 与公开 Playbook；持久来源任务保留历史与恢复边界。主人随后禁止真实 embedding 实证，明确改用 Mock 或不执行，本次验收因此以隔离 Mock 链路和确定性故障注入为准，不再要求真实提供方配置或凭据。来源下拉选择器改为“全部 / 博客 / Playbook”单选 chip；移动证据改为 393×852 的真实移动模拟单屏，主人确认展示正常并授权继续到 PR 合并。

任务恢复与取消使用持久租约及执行 token，接管不改变 taskId，旧执行者失去提交权限。全量本地同步成功后才清理过期内容；取消不提前清空既有内容。兼容无参取消仅作用于唯一内容任务，有歧义时要求 taskId，RAG 不受影响。

## 公开文件字节与构建投影

现代公共 search 文件的空白和规范化结果可以与原始归档字节不同。构建 seed 保留原始 catalog/search 字节证据，按 edition 文件摘要验证后再核对规范化投影，避免把同源有效文件错误判定为损坏；原始文件身份、公开边界和 edition digest 不因修复而改变。

## 静态发布空间耗尽诊断

内容发布将校验用原始 bundle 字节重复序列化到每个 Playbook 页面，导致产物膨胀。EdgeOne 构建器复制阶段空间耗尽后仍上报成功。修复将校验材料与访客投影分开，加入上传前体积和关键文件门禁，并保留不发布的诊断入口；不修改已冻结产品。决定见 [ADR 0041](../../adr/0041-bounded-static-playbook-payloads.md)。
