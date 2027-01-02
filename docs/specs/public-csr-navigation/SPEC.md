# 公共产品首屏与 CSR 导航

## Context and Scope

- Context: 客户端修改 URL 或交换服务端 HTML，不足以提供页面级 CSR。公共产品需要在保留首屏内容的同时，让后续页面的数据读取、加载、失败与恢复由客户端拥有。
- In scope: 正式公共路由的客户端导航、共享页面渲染与数据接口；SSR 入口的首屏 hydration；Web Demo 通过 API/数据适配器应用已有全局环境；路由历史、取消、恢复和首屏数据边界。
- Out of scope: Inspector 视觉重做、后台 SPA 路由、业务故障注入、真实浏览器断网、权限绕过、生产发布方式迁移、并行 Demo 页面或页面级 Story。
- 公共静态发布与 console SSR 的既有部署合同保留；Web Demo 必须使用 SSR 入口。后续页面导航的客户端组件与数据加载合同由正式产品和 Demo 共用。

## Terms and Interfaces

- SSR 首屏：浏览器直接打开或刷新时，服务端为当前 URL 提供页面内容，并以当前路由的数据启动 hydration。
- 页面 CSR：客户端根据目标路由与结构化业务数据渲染目标页面；不能将获取并交换目标 HTML 文档称为页面 CSR。
- 路由成功：目标 URL、路由身份和对应页面组件已切换；目标数据读取失败不撤销这次路由切换。
- 模拟离线：已有 Web Demo API/数据适配器产生连接失败。页面模块、Inspector、开发工具、脚本和样式仍可用。
- 共享实现边界：正式产品与 Demo 使用相同路由匹配、页面组件和请求状态；Demo 只替换 API/数据来源等中间层。
- 目标页骨架：客户端导航等待目标业务数据时，对目标页面主要结构、阅读宽度和内容节奏的无数据预览。它只表达布局，不代表尚未读取的业务内容。
- 统一错误面板：目标业务数据读取失败后替换目标页骨架、承载错误说明与原位重试入口的公共状态界面。
- 局部加载状态：已渲染页面中的正文、搜索结果、分页或其他子模块独立等待数据时展示的反馈；它不触发整页目标页骨架。
- 静态路由数据：静态站为后续页面 CSR 导航预生成的路由载荷；它不是目标 HTML，也不是完整公开快照。
- 公开路由数据兜底：静态路由数据未命中时，公开站边缘层向 Console 的公开路由接口读取实时公开路由载荷的机制；它不替代静态优先，也不属于搜索回退。

### Route Coverage

| 正式页面 | 后续导航的数据与界面职责 |
|---|---|
| `/`、`/posts/`、`/posts/:slug/` | 首页、文章列表、文章详情和相关内容；使用共享文章组件与正文渲染器。 |
| `/projects/`、`/projects/:slug/` | 项目目录、详情、正文与运行数据；保留原项目表现和资源语义。 |
| `/tags/`、`/tags/*` | 标签目录和聚合时间线；保留规范标签路径。 |
| `/memos/`、`/memos/:slug/` | 闪念列表、详情、分页和适用的作者界面；沿用既有业务读取与权限规则。 |
| `/search/` | 保留产品查询参数、聚合搜索和结果跳转。 |
| `/playbook/`、`/playbook/*` | 知识目录、资源页面与对应数据来源；保留实际产品组件。 |
| `/about/`、未知公共路径 | 静态内容与真正的 404；没有业务读取时，不制造网络错误。 |

## Requirements

### REQ-PCSR-001 — First Document and Hydration

- SSR 入口 MUST 为直接打开与刷新提供当前路由的完整首屏内容；客户端 MUST 使用同一当前路由数据进行 hydration，不额外进行重复的首屏读取。
- 模拟离线 MUST NOT 清空已经收到的首屏内容。首屏数据 MUST NOT 被当作其他目标路由读取成功的证据。
- 正式静态发布入口继续按其部署合同生成首屏；不得为满足 Demo 而另建产品页面副本。

### REQ-PCSR-002 — Client Route Ownership

- 可导航的同源正式页面链接 MUST 在浏览器中切换目标路由并渲染对应组件；随后通过共享结构化 API/数据接口读取目标内容，不获取目标 HTML 文档作为页面渲染结果。
- 页面路由 MUST 在目标业务数据失败时保持目标 URL，并在目标页面承接加载、失败与重试；不得停留在源页叠加全局错误条，也不得在失败目标下保留源页正文冒充目标内容。
- 外部链接、下载、新标签操作和同文档锚点 MUST 保持浏览器原生语义。

### REQ-PCSR-003 — Shared Product and Adapter

- 正式产品与 Web Demo MUST 共用路由、页面组件、加载状态、错误状态、取消与重试流程；Demo 只替换 API/数据来源和已有环境策略。
- API MUST 返回对应业务的数据，不返回已经渲染的目标页面 HTML 来伪装 CSR。
- 不得新增仅 Demo 使用的页面错误面板、复制路由树、独立演示路径或页面 Story。产品错误文案不得依赖 Inspector 才能解释。

### REQ-PCSR-004 — Global Environment and Recovery

- Demo 后续页面读取 MUST 受当前模拟连接与请求延迟控制，并在适用接口遵循模拟身份规则；离线 MUST 产生连接失败，不能回退目标 SSR HTML、真实后端或完整快照。
- 首屏 bootstrap、预取或缓存 MUST NOT 向尚未加载的目标提供全部路由数据，从而绕过离线与延迟。重新进入需要业务读取的目标时，必须通过当前环境策略完成读取。
- 恢复在线后 MUST 能在当前目标页面重试，不需要刷新整份文档；已有页面内容不因全局连接变化被主动清空。
- 主题、动效与 Inspector 展示偏好 MUST 保持同步，不能借导航重置环境或业务内存。

### REQ-PCSR-005 — History and Request Lifecycle

- 前进、后退、直接地址、产品查询参数和片段 MUST 保持正确路由身份及其产品语义。
- 新路由或新的有效读取请求 MUST 取消过时读取；旧结果不得覆盖新路由，旧写操作不得在被取消后继续修改内存。
- SSR 首屏只能启动其对应路由；客户端后续失败不得以完整 document reload 掩盖取消、路由或恢复问题。

### REQ-PCSR-006 — Artifact and Presentation Parity

- live 制品 MUST 不可通过 URL、浏览器存储或客户端开关启用 Demo；Demo 继续由构建入口选定，并使用正式路径。
- 页面迁移 MUST 保持既有 Nature 组件、移动内容流、后台 authoring 语义、标题、元信息、正文、媒体和可访问性；不能只为网络演示换成简化版页面。
- Inspector 的侧栏、浮层与移动停靠几何 MUST 不被本主题改动。

### REQ-PCSR-007 — Destination-Shaped Navigation Skeleton

- 同源公共客户端导航在目标数据读取期间 MUST 按目标 `PublicRouteKind` 渲染目标页骨架，覆盖首页、文章列表与详情、项目列表与详情、标签目录与详情、Memos 列表与详情、Playbook 目录与详情以及搜索。
- 目标页骨架 MUST 复刻目标页面的主要容器层级、阅读宽度、列数、卡片或媒体比例、移动内容流和主要间距，并沿用 Nature surface、主题、响应式和 reduced-motion 契约。
- 目标页骨架 MUST NOT 猜测或展示尚未读取的标题、正文、标签、数量、图片、权限或其他业务数据；未知内容使用对辅助技术隐藏的 shimmer 占位表达。
- About、404 和未知公共路径等无需业务读取的目标 MUST 继续即时渲染，不得制造页面级骨架或网络读取。
- 目标页骨架仅适用于客户端导航、GET 搜索提交、前进/后退和失败重试；直接打开或刷新 MUST 保留 SSR 首屏与 hydration，正文、搜索结果、Memos 分页和项目 MDX 等已有局部加载 MUST 保持局部行为。
- 导航期间 `main` MUST 保持可访问的 busy/status 语义；骨架的装饰动画在 reduced-motion 下 MUST 停止，同时保留结构、状态和对比度。

### REQ-PCSR-008 — Destination Error Presentation

- 目标数据读取失败 MUST 在目标 URL 下以统一错误面板替换整个目标页骨架，并提供可键盘操作的原位重试。
- 失败目标 MUST NOT 保留源页正文、源页业务数据或通用“正在加载页面”内容；重试成功后 MUST 在同一目标页面恢复目标组件。
- 统一错误面板 MUST 使用公共 Nature UI 的状态、对比度和响应式规则，并与正式产品和 Web Demo 共用；不得新增 Demo 专用错误页面。

### REQ-PCSR-009 — Static Route Data Fallback

- 公开站后续 CSR 导航 MUST 优先读取已发布的静态路由数据；静态命中 MUST NOT 触发 Console 请求。
- 静态路由数据返回 404 时，公开站边缘层 MAY 通过公开路由数据兜底读取 Console 的公开路由载荷；MUST NOT 把网络错误或上游 5xx 视为内容不存在。
- 兜底 MUST 只处理公开主机、`GET`/`HEAD` 与合法公开路由；MUST 保持 Console 公开模式并剥离身份头，不得返回草稿、私有或未发布内容。
- 配置了公开站 base path 时，兜底 MUST 在转发 Console 前剥离 base path，使用 Console 的根相对公开路径（Console 构建固定根 base path）。
- 兜底超时、网络失败或上游非 200 MUST 映射为非 404 错误并由目标页错误面板承接原位重试；响应 MUST NOT 被缓存。
- 搜索结果 MUST 继续返回实时已发布内容，不得按静态路由数据是否存在过滤、隐藏或改写结果。
- 兜底 MUST NOT 重定向到 Console、代理首屏 HTML 或让 CSR 无条件依赖 Console；Console 无 SLA，其不可用 MUST NOT 影响静态命中页面。
- Web Demo MUST NOT 使用真实 Console 兜底。

## Verification

### VER-PCSR-001 — Direct Entry

- Method: 对 SSR 入口执行 HTTP 首屏检查及离线浏览器刷新。
- covers: REQ-PCSR-001
- Pass condition: HTML 包含当前页面内容，hydration 没有重复首屏读取；Demo 离线刷新保留已收到的数据。

### VER-PCSR-002 — Navigation Network Trace

- Method: 遍历路由目录的链接并记录请求、路由身份和 DOM。
- covers: REQ-PCSR-002、REQ-PCSR-003
- Pass condition: 后续同源导航没有目标 HTML 文档读取；目标内容来自共享结构化数据与共享组件；外部、下载、新标签和锚点保持原生行为。

### VER-PCSR-003 — Offline Target and Recovery

- Method: 先离线刷新文章详情，再点击文章列表、项目、标签、闪念、搜索和 Playbook 的正式导航；在目标恢复在线并重试。
- covers: REQ-PCSR-002、REQ-PCSR-004
- Pass condition: URL 与路由成功切换，实际数据读取失败；目标显示产品自身错误且不展示源页正文或未读取的目标数据；无 SSR、快照或真实 API 回退；恢复后原位读取成功。

### VER-PCSR-004 — Races and History

- Method: 可控延迟、AbortSignal、连续导航、浏览器历史和共享状态 round trip。
- covers: REQ-PCSR-004、REQ-PCSR-005
- Pass condition: 延迟来自同一环境，过时结果无法覆盖目标；身份与其他全局设置保持；前进后退和产品参数正确，取消请求没有延迟写副作用。

### VER-PCSR-005 — Product and Build Parity

- Method: live/Demo 制品检查、正式 SSR/CSR 页面内容比较，以及公共桌面、移动、浅深色浏览器证据。
- covers: REQ-PCSR-003、REQ-PCSR-006
- Pass condition: 正式与 Demo 使用同一路由和组件；只有中间层的数据来源不同；live 不包含可启用的 Demo 路径；保留正文、媒体、元信息、移动阅读合同与 Inspector 几何。

### VER-PCSR-006 — Destination Skeleton and Error States

- Method: 对全部异步目标路由执行客户端导航，在可控延迟期间记录 URL、`main[aria-busy]`、目标骨架标识、源页正文缺失、取消和最新响应；再分别注入失败、重试和恢复。
- covers: REQ-PCSR-007、REQ-PCSR-008
- Pass condition: 每个目标路由先显示对应页面族骨架，About/404 不显示骨架；旧请求不能覆盖新目标；失败时只显示目标 URL 下的统一错误面板，重试原位恢复目标页面。

### VER-PCSR-007 — Skeleton Visual Evidence

- Method: 使用正式路径的 Web Demo 取首页、列表、详情、标签/聚合、Playbook、搜索六类页面族的桌面与移动证据，并分别检查浅色、深色和 reduced-motion；在请求延迟期间截取骨架，在失败期间截取统一错误面板。
- covers: REQ-PCSR-007、REQ-PCSR-008
- Pass condition: 骨架的容器、阅读宽度、列数、媒体比例、主要间距和移动内容流与对应目标页一致；占位不泄露业务数据；浅深色对比度、触控尺寸和 reduced-motion 行为符合 Nature 规范。

### VER-PCSR-008 — Static Route Data Fallback

- Method: 单元测试覆盖路径映射、公开主机与公开路由白名单、身份头剥离、超时/网络错误/上游非 200 的错误映射与 no-store；生产观察按 runbook 检查 Edge Functions 配额、Console `/api/public/page` 延迟/RSS 与搜索点击 404 反馈。
- covers: REQ-PCSR-009
- Pass condition: 静态路由数据命中不触发 Console；缺失的合法公开路由可由公开路由数据兜底返回同形载荷；非法路径、非公开主机与非 `GET`/`HEAD` 被拒绝；Console 故障显示错误与重试而非 404；搜索无过滤；Web Demo 不触达真实 Console。

## Visual Evidence

证据源为构建时隔离、fixture 驱动的正式路由 Web Demo。桌面视口为 1440×1000，移动端为 393×852 CSS px；通过视口模拟取图，页面无需空白裁剪。主人已确认以下五张图片准确反映实现。Storybook 页面级证据不适用。

离线 CSR 已切换到目标文章列表 URL；页面只显示产品请求错误与重试，不保留来源页正文或未读取的数据。

![Desktop offline destination](./assets/csr-offline-desktop-dark.png)

项目页使用共享产品正文与图片，浅色主题保持一致。

![Desktop project](./assets/csr-project-desktop-light.png)

移动端保留文章代码块、主线剪藏阅读器和 Playbook 内容流。

Playbook 分类入口在可用宽度足够时显示已有图标，窄屏保留完整文字和 44px 操作高度；站点顶部导航保持原有规则。

![Mobile post](./assets/csr-post-mobile-light.png)

![Mobile clipping](./assets/csr-clipping-mobile-dark.png)

![Mobile Playbook](./assets/csr-playbook-mobile-dark.png)

标签列表导航骨架保持目标页的标题/统计、分组承载层和标签卡片网格；桌面深色与移动浅色 reduced-motion 取图确认分组不会退化为通用横向卡片流，Inspector 打开时页头仍保持单行并收起搜索输入，移动端没有横向溢出。

![Desktop tags skeleton](./assets/csr-tags-desktop-dark.png)

![Mobile tags skeleton](./assets/csr-tags-mobile-light-reduced.png)

## Related ADRs

- [Self-contained console runtime](../../adr/0010-self-contained-console-runtime.md)
- [Build-time Web Demo boundary](../../adr/0013-build-time-web-demo-and-story-boundary.md)
- [Web Demo global Inspector controls](../../adr/0014-web-demo-global-inspector-controls.md)
- [Shared public SSR and CSR renderer](../../adr/0019-shared-public-ssr-csr-renderer.md)
- [EdgeOne public route data fallback](../../adr/0063-edgeone-public-route-data-fallback.md)

## References

- [Implementation coverage](./IMPLEMENTATION.md)
- [Topic history](./HISTORY.md)
- [Global Inspector controls](../web-demo-global-controls/SPEC.md)
- [Public design](../../../DESIGN.md)
- [Nature responsive contract](../nature-front-ui/SPEC.md)
- [EdgeOne public route data fallback observation](../../runbooks/edgeone-route-fallback-observation.md)
