# 管理端共享文档工作区

> 状态：需求边界已锁定；共享工作区已落地，Playbook WYSIWYG 已落地，baseRevision 迁移待完成，覆盖与验证现状见 `./IMPLEMENTATION.md`。本主题拥有管理端两个文档编辑面共用的编辑载体、标签、脏状态与保存流水线；各内容领域的数据、路由、公开投影与领域面板仍由原主题拥有。
> 边界：后台视觉系统与验收 #13/#18 中的编辑器行为继续由 [Admin Soft UI redesign](../admin-soft-ui-redesign/SPEC.md) 拥有；Playbook 对象、内容库权威、投影代、发布批次与 REQ-PBA-019 的对象树/面板/批次语义继续由 [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md) 拥有。

## Context and Scope

- Context: 管理端有两处文档编辑面：`/admin/posts/editor` 使用页头操作、多标签、文档条与 `UniversalEditor`；`/admin/playbook` 则把对象树、编辑面、预览、批次与状态实现为一列同级卡片，编辑器退化为裸文本域。两处重复声明页头、保存入口、编辑面与状态反馈，并已开始分叉：Playbook 缺少标签、脏状态与未保存保护，也没有把选择状态写入 URL。共享的应是编辑载体与保存逻辑，而不是数据、路由或公开投影。
- 目标: 让文章编辑与 Playbook 工作区渲染同一套文档工作区壳、标签、脏状态、保存流水线与编辑器，同时保持两个内容领域的数据、界面与入口互不串联。
- In scope: 管理端文档工作区壳（页头操作、标签、文档条、模式切换、关闭确认）、标签与脏状态状态机、保存与 frontmatter 诊断流水线、编辑器与对照渲染、工作区 URL 同步、领域适配器边界、Playbook 页面结构对齐、对象树侧栏归属、领域面板按需入口、写操作确认与文案一致性。
- Out of scope: 合并 `/admin/posts/editor` 与 `/admin/playbook` 路由或导航入口；改变 `/api/admin/*` 既有字段语义；改变公开投影、公共搜索、RAG、MCP 或发布批次语义；统一其他后台列表页、配置页或运维页；引入新的第三方编辑器或富文本运行时；改变文章与 Playbook 的内容权威与存储位置。

## Terms and Interfaces

- **文档工作区**：管理端承载一个或多个已打开文档的编辑壳，负责页头操作、标签、文档条、编辑面、关闭确认与保存反馈。它与具体内容领域无关，不持有领域数据查询。
- **文档适配器**：文档工作区与某一内容领域之间的唯一数据边界，负责加载、保存、URL 搜索参数映射与可选的资源上传。适配器不渲染工作区布局。
- **打开的文档**：工作区标签对应的一个文档身份与编辑状态，包含标签、身份说明、完整文本、编辑模式与未保存标记；它不携带领域 API 形状。
- **Playbook 工作区**：`/admin/playbook` 的页面组合，由文档工作区壳、对象树侧栏与 Playbook 领域面板按需入口组成；它与“文档工作区”不是同义词。
- 共享实现位于 `apps/admin/src/workspace/`（新增目录）；具体文件名不构成对外契约。
- 复用边界：编辑器复用 `apps/admin/src/editor/universal-editor.tsx`；标签条复用 `apps/admin/src/editor/editor-tab-strip.tsx`；文档解析、frontmatter 更新与诊断复用 `src/lib/frontmatter-document.ts`；差异渲染复用 `apps/admin/src/components/content-text-diff.tsx`；侧栏面板类型复用 `apps/admin/src/components/app-shell.tsx` 的 route sidebar。以上组件 MUST 在原地扩展，MUST NOT 复制出第二套实现。
- 既有行为约束：[Admin Soft UI redesign](../admin-soft-ui-redesign/SPEC.md) 验收 #13 与 #18 定义文章编辑的多标签、模式、纯文本限制与数据库文章边界重组；[Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md) `REQ-PBA-019` 定义 Playbook 的编辑视图、对象树、预览与批次。两者在共享后保持语义不变。

## Requirements

### REQ-ADW-001 — 两个编辑面共用同一个文档工作区

- 系统 MUST 用同一个文档工作区实现渲染 `/admin/posts/editor` 与 `/admin/playbook` 的编辑面，MUST NOT 在两个页面内各自声明页头操作、标签、文档条或关闭确认。
- 工作区 MUST 包含页头操作、标签条、文档条（标题、身份说明、模式切换、未保存标记）、编辑面与关闭确认。
- 两个编辑面 MUST 使用固定全高工作区：页面容器不滚动，编辑面占据页头与文档条之外的剩余高度。
- 页头 actions MUST 只承载可执行操作；只读状态信息 MUST NOT 占用 actions 槽位。主保存操作 MUST 位于页头，并在两个编辑面保持同一语义位置。

### REQ-ADW-002 — 适配器是两个领域之间唯一的数据边界

- 文档工作区 MUST 只通过文档适配器读写领域数据；共享层 MUST NOT 引用文章或 Playbook 的 API、查询键或领域类型。
- 适配器 MUST 提供加载、保存与 URL 搜索参数映射；MAY 提供删除与资源上传。
- 两个适配器 MUST 保持独立数据通道，MUST NOT 共享缓存、状态存储或写入路径。
- 适配器保存 MUST 保留领域身份：文章保留 post 身份与 `slug`；Playbook 保留 `kind`、`slug`、`baseHash` 与 `baseRevision`。
- 领域专属面板（Playbook 的发布批次与冲突、项目记录、资源、公共投影、草稿与历史）MUST 由适配器按需渲染（页头操作打开的对话框），MUST NOT 进入共享层或长期占用编辑视口。

### REQ-ADW-003 — 标签与未保存保护

- 打开内容 MUST 创建或激活一个标签；工作区 MUST 允许同时打开多个文档，并保持每个标签的内容、模式与未保存状态相互独立。
- 编辑 MUST 立即把当前标签标记为未保存；保存成功 MUST 清除标记。
- 关闭未保存标签 MUST 先确认；确认之前 MUST NOT 丢弃该标签内容。
- Playbook 对象树的选择 MUST 按标签打开或激活文档，MUST NOT 静默覆盖当前编辑面。
- 标签切换 MUST 保留各标签的未保存输入，不得要求用户先保存才能切换。

### REQ-ADW-004 — 保存流水线

- 保存 MUST 先解析完整文档、规范化并校验 frontmatter；诊断包含 error 时 MUST 阻断保存，保留当前输入，并在原文档内说明原因。
- 自动修正策略 MUST 由适配器声明：文章沿用既有的 `tags` 缩进修正；Playbook MUST 不新增字段重排、字段顺序改写或未修改区域的隐式重写。
- 保存进行中 MUST 保持控件尺寸与位置；输入 MUST 只读而不消失，内容 MUST NOT 因提交、失败或重试丢失。
- 保存成功与失败 MUST 使用后台既有反馈方式；失败 MUST 留在当前文档，并提供复用同一输入与同一身份的重试入口。
- 文档解析、frontmatter 更新与诊断 MUST 来自同一共享模块，MUST NOT 维护第二套解析或校验实现。

### REQ-ADW-005 — 编辑器模式与 canonical 安全

- 文章编辑 MUST 保持 WYSIWYG、Source 与对照三种模式；纯文本文件 MUST 仅提供 Source。
- Playbook 编辑 MUST 提供 WYSIWYG、Source 与对照。WYSIWYG MUST 限定在受支持的 Markdown 子集内；不满足子集的文档 MUST 强制 Source 并说明原因。frontmatter 与正文 MUST 分开编辑；保存 MUST 只替换变更的顶层块；无法保证未修改区域时 MUST 拒绝保存、说明原因并引导切换到 Source。
- 两个编辑面 MUST 渲染同一个编辑器实现。
- 编辑器所需的附件或内联图片上传入口 MUST 由适配器提供；共享层 MUST NOT 硬编码 `/api/files/local` 等领域通道。
- Playbook 的附件或内联图片（若提供）MUST 写入该对象的资源文件，MUST NOT 写入文章文件通道。

### REQ-ADW-006 — 激活文档写入各自路由

- 激活文档 MUST 反映在所属路由的搜索参数中：文章使用 `slug` 或 `id`，Playbook 使用 `key=<kind>:<slug>`。
- 直接链接、刷新与浏览器后退 MUST 恢复同一文档及激活标签；无法恢复时 MUST 呈现可继续工作的空态，而不是空白编辑面。
- 未保存文档 MUST NOT 把未保存身份写入 URL；该规则与文章编辑页现有行为一致。
- 两条路由 MUST 保持独立，MUST NOT 合并为共享路由或互相重定向。

### REQ-ADW-007 — 页面结构与领域面板

- Playbook 编辑面 MUST 先以页面结构分组，再用卡片承载可重复或可操作的信息块；同级信息 MUST NOT 以多张带 `CardHeader` 的卡片顺序堆叠。
- 领域面板 MUST 按需渲染（页头操作打开的对话框），MUST NOT 长期占用编辑视口；面板内容不得改变工作区壳的页头、标签与编辑面位置。
- Playbook 对象树 MUST 注册为 app shell 的 route sidebar，并与文件浏览器共用同一侧栏模式切换；移动端 MUST 经 shell 抽屉访问。
- app shell MUST 通过通用工作区路由机制决定全高布局，MUST NOT 以硬编码路径判断。
- 工作区 MUST 在 `1280px`、`768px` 与 `393px` 宽度下无页面级水平溢出，并保持编辑面可用。

### REQ-ADW-008 — 写操作确认与文案

- Playbook 发布批次与移动 MUST 在提交前确认；确认内容 MUST 说明受影响对象、目标 slug、发布 revision 与镜像语义。
- 用户文案 MUST 以简体中文为主；`slug`、`path`、`commit`、`hash` 等标识符保持原样。
- 状态值 MUST 显示中文标签，MUST NOT 直接显示 `published`、`conflict`、`draft` 等内部值。
- 导航 label 与页头产品名 MUST 一致，统一使用产品名「执念」；MUST NOT 以裸 `Playbook` 或 `Style Playbook` 作为界面 label。

### REQ-ADW-009 — 兼容与不回归

- `/admin/posts/editor` MUST 保持 [Admin Soft UI redesign](../admin-soft-ui-redesign/SPEC.md) 验收 #13/#18 描述的行为，以及现有 `?slug`/`?id` 入口与文件树操作。
- `/admin/playbook` MUST 保持 `REQ-PBA-019` 的对象树、编辑视图、预览边界、发布批次与状态语义。
- `/api/admin/*` 既有响应形状 MUST NOT 改变；新增 `pull` 与 revision/镜像字段只做增量；公开投影、公共搜索、RAG 与 MCP 行为 MUST NOT 受影响。
- 移除 Playbook 本地解析后，frontmatter 对象、正文边界与换行处理 MUST 与既有一致。

## Verification

### VER-ADW-001

- Method: 在 Admin Web Demo 的 `/admin/posts/editor` 与 `/admin/playbook` 打开文档，核对同一工作区结构、页头主操作、标签条、文档条与编辑面占满剩余高度；检查页面容器不滚动。
- covers: `REQ-ADW-001`
- Pass condition: 两个路由渲染同一工作区组件；保存操作只出现在页头主操作位置；编辑面高度随视口变化且页面无整体滚动。

### VER-ADW-002

- Method: 检查共享层导入边界，并在两个适配器的测试中分别断言加载、保存与 URL 映射。
- covers: `REQ-ADW-002`
- Pass condition: 共享层不导入文章或 Playbook 的 API、查询键或领域类型；任一适配器失败不影响另一领域；Playbook 保存载荷包含原 `baseHash`/`baseRevision`。

### VER-ADW-003

- Method: 依次打开两个文档，编辑其中一个，切换标签，关闭未保存标签并确认；再次打开同一对象。
- covers: `REQ-ADW-003`
- Pass condition: 标签内容与未保存状态各自保留；关闭前出现确认；取消确认后内容仍在；重新打开可继续编辑。

### VER-ADW-004

- Method: 制造 frontmatter error 后保存；在保存请求期间继续输入；让一次保存失败后重试。
- covers: `REQ-ADW-004`
- Pass condition: 错误阻断保存且输入保留；保存中控件不位移、输入不丢失；失败留在当前文档且重试复用同一输入；Playbook 未修改区域未被重写。

### VER-ADW-005

- Method: 分别打开 Markdown 文章、纯文本文件与 Playbook 对象，检查模式切换与子集降级；分别编辑 frontmatter 与正文并保存；修改单个顶层块并保存；触发一次内联图片或附件上传。
- covers: `REQ-ADW-005`
- Pass condition: 文章与受支持 Playbook 提供三模式、纯文本仅 Source、子集外 Playbook 强制 Source 并说明原因；frontmatter 与正文可独立编辑，正文保存不重写 frontmatter，反之亦然；未修改顶层块字节不变，无法保证时拒绝保存并引导切换 Source；上传请求经适配器进入各自通道，未出现硬编码文章文件 API。

### VER-ADW-006

- Method: 在两处选择不同文档后刷新、使用后退、直接打开带搜索参数的 URL；编辑未保存内容后再观察 URL。
- covers: `REQ-ADW-006`
- Pass condition: 刷新、后退与深链恢复到同一文档与标签；脏文档的 URL 不写入未保存身份；两路由互不重定向。

### VER-ADW-007

- Method: 在 1280、768、393px 宽度下检查 `/admin/playbook` 的侧栏模式切换、对象树、工作区与领域面板；核对卡片层级。
- covers: `REQ-ADW-007`
- Pass condition: 无页面级水平溢出；对象树位于 route sidebar 并在移动端经抽屉访问；领域面板按需打开且不改变工作区壳结构；不存在同级 `CardHeader` 卡片堆叠。

### VER-ADW-008

- Method: 对发布批次与移动执行确认流程；扫描两个编辑面的可见文案与状态标签。
- covers: `REQ-ADW-008`
- Pass condition: 未确认时不发布也不移动；确认文案说明对象、revision 与镜像语义；可见状态均为中文；导航与页头产品名一致。

### VER-ADW-009

- Method: 运行既有 admin 编辑器与 Playbook 测试及 Playwright 编辑用例；对比 `/api/admin/*` 请求形状。
- covers: `REQ-ADW-009`
- Pass condition: 既有编辑器与 Playbook 验收全部通过；既有请求与响应字段保持兼容，新增 `pull` 与 revision/镜像字段为增量；公开投影、搜索、RAG 与 MCP 用例无回归。

## Related ADRs

- [管理端共享文档工作区](../../adr/0052-shared-admin-document-workspace.md)
- [Playbook 内容权威迁入内容库](../../adr/0053-playbook-database-content-authority.md)

## References

- [实现状态](./IMPLEMENTATION.md)
- [主题历史](./HISTORY.md)
- [Admin Soft UI redesign](../admin-soft-ui-redesign/SPEC.md)
- [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md)
- [UX.md](../../../UX.md)
- [DESIGN.md](../../../DESIGN.md)
