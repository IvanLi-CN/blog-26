# Implementation

### 项目状态数据接入

XP uptime 格子由 `XpUptimeInspector` 附加共享 Tooltip 交互：`xpUptimeCellLabel` 生成节点、本地时区与 UTC 双时间范围及启用组件状态的可访问文本；SSR 首帧使用固定的 UTC 标签，客户端 hydration 后再切换为浏览器 locale 与当前时区，实时刷新同样输出带内部详情链接及组件明细数据的 ARIA grid 格子。`formatXpHourWindow` 使用浏览器的 `dateStyle: "short"` / `timeStyle: "short"` `formatRange`，输出浏览器当前时区（附 IANA 名称）与 UTC 的两行一小时范围；`XP_SSR_TIME_OPTIONS` 固定服务端首帧为 UTC，不缓存服务器时区或 locale。Tooltip 以节点、双时间和逐组件状态行展示 `xp`、当前 ingress（`xray` / `xp_proxy`）、`cloudflared`、`ddns`；旧槽组件为空时只显示节点状态行。悬停、单一 Tab 入口的方向键检查、Escape、触屏长按及其后续点击消费均复用现有 runtime cell 手势控制器；刷新或回退会清理过期 Tooltip 状态。

XP 项目状态卡片的数据链路由 XP 指标上报、Prometheus 抓取、博客 Console 中转三段组成。XP 在每个节点的 `/api/metrics` 追加 `xp_public_*` 指标：本节点 24 个小时的 uptime / 组件状态数值（0 unknown、1 up、2 degraded、3 down）、节点顺序、本节点每小时流量字节与 complete 标记，以及共享的 5 分钟对齐 `window_end`。Prometheus 的 `xp` job 抓取这些指标；博客 Console 的匿名 API `GET /api/public/projects/xp/status` 通过 `XP_STATUS_PROMETHEUS_URL`（可指向 Grafana 的 `cvm-prometheus` 数据源代理或 Prometheus）与可选 `XP_STATUS_PROMETHEUS_TOKEN` 查询固定 PromQL，所有 PromQL 均显式限定 `job="xp"`，并由 `src/server/public-api/xp-status.ts` 组装现有 `kind: "xp"` 响应。浏览器只请求博客公开中转接口，不持有 Grafana/Prometheus 凭据；未配置来源、查询失败、过期或数据不完整时返回空/不可用并由前端回退海报。

`site/components/projects/XpRuntimePanel.tsx` 与 `xp-runtime-panel.css` 负责 XP 的 4:5 面板：保留 `多节点 Xray，一个控制面` 等海报文案、轨道线/水印与数据回显的轨道徽记，展示柱状图与节点 uptime 行。`site/lib/xp-display.ts` 统一计算 Y 轴刻度、峰值柱、GiB 文案、节点摘要与徽记节点位置；`site/lib/xp-runtime-live.ts` 处理 60 秒刷新后的图表和节点行更新；解析器 `parseXp` 校验精确字段集、24 个小时桶、尾桶对齐与 10 分钟观测新鲜度，失败时回退海报。Web Demo 用动态时间生成同契约的 XP fixture，单元测试覆盖端点配置、契约/越界 payload 与 fixture，E2E 覆盖深色/浅色及窄宽度几何。

Token ne 已有运行数据面板和响应解析器。本 PR 同时修正其公开来源并由 `PUBLIC_TOKEN_NE_METRICS_BASE_URL` 指向 `GET /api/public/metrics/v1/token-ne`，解析器按服务端现行契约接受 `range` 别名 `60m`/`local-business-day` 与可为 `null` 的趋势点；每个 Stat 的 `value` 等于其最后一个非空趋势点。

Agent VM 使用新增的匿名聚合接口 `GET /api/v1/public/metrics`，来源由 `PUBLIC_AGENT_VM_METRICS_BASE_URL` 配置；现有 `/api/v1/public/status` 保持原契约，不复用管理员 `overview`。浏览器解析器只接受 `primary`、`resources`、`pressure_24h`、`active_sessions`、`observed_at`、`observation_state`、`stale_after_seconds` 七个字段：`primary` 是服务端按优先级选出的单一主状态；CPU 与内存各有 `virtual_*` 和 `physical_*` 总量/占用，其中 `virtual_*` 是控制面 CT 的实际用量与限制，`physical_*` 是宿主机容量与占用，`swap` 与 `disk` 使用 `total_bytes`/`used_bytes`；`pressure_24h` 必须是 24 个按升序逐小时相连、最后一桶落在当前小时内的桶，乱序或空档使整个响应失效。过期、未来或不可信的观测把主状态降为「状态未知」，把资源与活跃会话都置为 `null` 并渲染为 `No data`，缺失值不补零；未来的观测时间不显示为「刚刚」。

面板不再另起状态组件，而是复用 `ProjectRuntimeDataPanel`：项目 Logo、Agent VM 氛围图、4:5 槽位、指标网格与 hairline 分隔保持一致。主状态以单行大标题加一行原因展示；资源区按 CPU、内存、Swap、磁盘展示，CPU 与内存分别列出 Virtual/Physical 已用/总量，虚拟值配占用条；底部以 24 个格子展示小时压力，并附活跃会话和最近观测。HTTP、跨域或结构失败时回退原海报，后续有效刷新恢复面板；可见页面每 30 秒刷新。

服务端聚合契约在 Agent VM 仓库的独立工作区实现，包含容量快照、准入/压力优先级和持久化的 24 小时压力桶。博客端 Web Demo 提供同契约 fixture：默认内存压力、`d_data=empty` 未知状态、`d_data=dense` 高压力、`d_connection=offline` 失败回退。解析器单元测试覆盖精确字段集、优先级降级、`null`/零值、24 桶整点对齐与 5 分钟尾桶宽限、越界 payload 和 `failed` 观测保留；面板状态组合在 `1780x1071` 深色下验证，`393`/`320px` 窄卡的 4:5 几何在明暗两套主题下验证。生产来源接通前，真实跨域读取和上游响应仍未验证。

- Lifecycle: active
- Implementation: complete; awaiting PR merge

The public frontend uses the Nature design system without DaisyUI ownership. Subsequent work extended responsive cards, timelines, memo hierarchy, search states, Markdown hydration, mobile density, theme persistence, and repository-owned project media while retaining the same topic contract.

Public memo cards and details now omit the visible heading when the resolved memo title is null, while preserving the memo's date, tags, excerpt or body, and detail link. Cross-layer title resolution and metadata behavior are specified in docs/specs/memo-title-semantics/SPEC.md.

Project cards use 4:5 poster frames with build-generated AVIF/WebP candidates, inline previews, and a persistent readable placeholder only when no poster asset exists. Real poster artwork is never covered by generated copy or a scrim. The poster generator validates public-asset and first-row transfer budgets during the normal static build; raw PNG sources remain private to the build input.

Social previews use a separate Sharp pipeline with 640w and 1280w AVIF/WebP candidates, intrinsic dimensions, inline previews, and production budget checks. Raw social PNG sources remain private to the build input, while the rendered 2:1 frame keeps the inline preview visible during lazy loading or delivery failure. Complete light/dark poster or social-preview pairs follow the resolved public theme.

The project catalog contains 18 entries in six groups of three cards. SpotiBind uses the repository's English light/dark media pair and remains the productivity-tools representative in the six-project homepage selection; TelevyBackup uses the repository's Chinese light/dark poster and social-preview pair and has an evidence-led handwritten detail body.

The project index presents both catalog totals in its introduction and keeps all six poster groups inside one shared desktop surface with restrained separators. On phones, the grouped surface reaches both viewport edges with inset headings and descriptions; category separators remain, and each horizontal poster rail extends to the viewport edge with an `85vw` card and a visible next-card peek. The first catalog poster is eager and high priority; later index posters remain lazy. Poster title and shortcut links wrap when available width or enlarged text requires it.

Mobile homepage, article-list, Memo, tag-detail, and search-result streams use one theme-aware edge-to-edge reading surface with inset content and dividers. The grouped project index uses the same surface around its category rails while preserving horizontal poster browsing. The homepage introduction, Article and Memo details, project-detail introductions and prose, and About prose also use the theme-aware reading surface. Article cover media still reaches both viewport edges without cropping. Distinct project-detail sections, search states, tag tiles, individual poster cards, and profile modules retain their own framing. Desktop surfaces retain their existing framing.

Mobile reading surfaces promote muted and faint prose, information-chip labels, and metadata to the theme's primary text color so translucent surfaces retain the required contrast across ambient frames. Search match and relevance metadata, highlighted matches, code snippets, and empty Markdown placeholders use readable foregrounds on mobile while preserving the established desktop search hierarchy. Tag and search content-type labels become plain inline icons on mobile, with type names retained in the accessible link name; desktop keeps the labelled chip. Edge-to-edge surfaces use the measured layout viewport width so classic scrollbars do not expose overflow. The guest Playwright coverage checks all visible prose and metadata in the covered reading surfaces, line-local composited contrast in light and dark themes, system-theme changes, long unbroken titles and URLs, local code scrolling, resize-driven viewport synchronization, narrow-screen row insets, mobile type-icon treatment, and search-row press and focus feedback.
The Token ne, Tavily Hikari, and OctoRill cards (in 网关 and Web 产品) render a live-capable 4:5 runtime-data panel in place of the poster media only when their dedicated metrics BaseURL is non-empty. The public BaseURL variables default to empty, so the normal build keeps the original poster and creates no request for an unconfigured source. The fixture contains only approved whitelist fields and remains a structural/test fallback; it is never presented as live data. The browser adapter accepts Token ne's optional historical daily nulls, Hikari's daily request points, and OctoRill's interface-provided ordered freshness bytes without sorting. Token ne and Hikari place their 90 daily points in seven Sunday-to-Saturday rows across horizontal week columns, with no axis labels or ticks. Metric interiors are unframed typographic matrices separated by hairlines, and both activity grids sit directly on the panel background without a secondary frame. The existing card/detail/external links remain outside the replacement visual slot.

Each approved Stat is represented by a current numeric value plus a small ordered trend series. `uPlot` is loaded only for the browser-side Canvas rendering: recent-hours Stat trends use 12 points, while today Stat trends use 25 hourly positions spanning `00:00` to the next `00:00`; trailing future positions are `null` and remain visually empty. The final non-null trend point must equal the displayed Stat value. The renderer makes each chart a full-bounds background layer of its owning Stat, uses chart padding to keep plotted marks in the lower visual area, puts the label/value/unit above it, never creates a sibling chart row or panel-wide trend area, sizes each Stat from its text content and design-derived inner padding with `min-height: 0`, places the today-Token marks toward the lower-right, uses compact content-sized Hikari rows, uses a local y-domain, keeps a flat-zero series visible, hides axes and legends, uses smooth spline paths for line trends and real rectangular bar paths with an overlaid trend line for Hikari's month and total credit trends, and resizes with its panel. The live layer fetches only configured dedicated sources while visible, stops timers in hidden tabs, and revalidates each response before updating values, charts, and the ordered OctoRill heatmap.

Runtime panel interiors also carry low-contrast, project-specific generated raster backgrounds. They are clipped to the 4:5 panel, keep labels and activity cells readable, and contain no chart-like marks. All data-like lines and bars visible in the panels are rendered by uPlot from the corresponding Stat trend values.

## Project visual slot sizing

Status: fixed-slot sizing, freshness title grouping, complete-row width fitting, and cell containment are implemented and visually confirmed. The authoritative requirements remain `REQ-NATURE-PROJECT-VISUAL-GEOMETRY` and `REQ-NATURE-OCTORILL-DENSITY` in [SPEC.md](./SPEC.md).

The rendered regression exposed the cause at a `1048px` viewport: Tavily Hikari's poster slot measured `284.65625px` high, while the adjacent OctoRill link and slot grew to `326.1875px` despite equal card widths. OctoRill's former `11.25rem` heatmap minimum and independent aspect ratio contributed a larger min-content size through the content-sized visual slot. Setting the slot's `min-width: 0` in a browser probe reduced the OctoRill height to the poster's height, confirming the intrinsic-size path before the fix.

The project index now reserves one relative, border-box `4:5` `.projects-poster-visual` per card. Its direct poster, fallback layer and nested poster, and runtime panel fill that box with absolute `inset: 0` positioning and explicit full width and height. The panel border and padding remain inside the slot; title, summary, and shortcuts stay in normal flow below it. These overrides apply only to the project wall. Both 90-day activity grids and the OctoRill freshness area use shrinkable remaining-height tracks without their previous independent minimum heights. Token ne and Hikari retain their bounded metric and trend structures; activity Tooltip values use the same compact K/M/B/T representation as the metric displays while raw values remain in the model.

OctoRill's lower grid uses `calculateFreshnessLayout(N, W, H, designGap)` after each valid payload and local resize. For positive dimensions and `N > 0`, it keeps a 30-column baseline, defines `q = designGap / 8`, and evaluates each candidate column count with `r = ceil(N / c)`, `s = W / [c + q(c - 1)]`, `g = q * s`, and `T = r * s + (r - 1) * g`; a bounded binary search selects the smallest `c` with `s <= 8px` and `T <= H`. The returned `gridHeight = T` drives a content-sized grid whose `repeat(c, minmax(0, 1fr))` tracks fill each complete row exactly; rows retain square cells and the final incomplete row remains left-aligned with natural trailing space. CSS variables apply the columns, rows, gap, cell size, and grid height to all received statuses in original row-major order. The title and grid are one bottom-aligned flex group with a fixed `0.55rem` gap, so unused lower-region height appears above the title. Zero repositories retain the title and stable lower region without data tracks; zero or hidden measurements defer calculation. No data is removed, sorted, paginated, or placed in an internal scroller. The scoped `ResizeObserver` observes the stable lower region and title, and the existing `project-runtime-metrics-updated` event recalculates density without a new request or timer; binding cleanup removes listeners, observers, and pending frames on page exit.

HTTP or validation failures set the panel back to pending and reveal its original poster, including failures after a prior success. A later valid response clears the error flag and restores the panel. The existing parser still permits zero metrics, Token ne historical nulls, and an empty OctoRill repository list while rejecting incomplete payloads and Hikari activity arrays without 90 points.

The focused guest regression runs against the actual `/projects` route with all four public BaseURLs set to the fixture origin at build time. Its pre-fix run failed on the measured `41.53125px` OctoRill overflow; the repaired run passes at `1780`, `1048`, `820`, `772`, `393`, `375`, `360`, and `320px` in both themes. It also checks same-width fallback and recovery, duplicate binding, ordered heatmap data and cell containment at counts `0`, `1`, `30`, `31`, `502`, `3000`, and `10000`, upper-region stability, 90-day activity cells, and no internal scroll. Failure recovery waits for the initial error response and request completion before advancing mock time, then polls timer-triggered route counts so asynchronous request dispatch cannot race the retry assertion. The shared testbox production build and focused guest E2E pass, as do `bun run check` and the related Bun unit tests. A follow-up regression reproduced up to `147.625px` of unused space below a sparse 502-cell grid; `align-content: end` now aligns its final populated row with the bottom of the available heatmap area while retaining all cells. The production-page regression failed before this correction and passes after it. The owner confirmed the mock-only visual comparison covering ordinary, dense, and fallback states at desktop and `393px` mobile sizes in both themes; the Spec records all 12 images.

## Runtime metric value motion

Status: implemented and owner-confirmed in the current PR candidate; focused browser evidence and PR-bound validation pass.

`site/lib/runtime-format.ts` now keeps plain values at the existing three-decimal maximum while compact K/M/B/T values use at most two decimals and promote after rounding. `RuntimeMetricValue`, the live metric updater, and activity-grid Tooltips all consume the same display contract; pressure continues to use fixed two-decimal precision.

`site/lib/runtime-metric-motion.ts` owns the reusable right-aligned digit-wheel plan and DOM controller. It follows the whole formatted value's increasing or decreasing direction, keeps leading/trailing unit changes inside visible blank-to-character wheel slots, caps each changed digit to three visible cycles while still landing on the target digit, animates the visible wheel tracks for 500ms, samples the eased displayed frame before retargeting when a newer response arrives, and settles directly for initial/fallback/hidden/reduced-motion states. Width observers remeasure truncation, refresh an open Tooltip, and reposition it during playback without cancelling an active target; the binder disposes controllers and observers on Astro swaps and settles immediately when either the Web Demo or system media preference switches to reduced motion. The public behavior binder keeps the final accessible name on the metric element and marks the wheel DOM `aria-hidden`.

The official Web Demo exposes a `滚轮测试` data mode that returns the baseline fixture on first read and controlled carry/borrow/unit-boundary targets on subsequent refreshes. The component Storybook entry covers compact units and fixed pressure precision; the official `/projects` browser suite owns the page-level rolling, retargeting, reduced-motion, fallback, and responsive evidence.

## Runtime cell Tooltip and touch inspection

Status: implementation complete at candidate `b22c9aac97e3eb4a6505fc3b609a3259fdc911b3`; native-device evidence pending. The authoritative contracts are `REQ-NATURE-RUNTIME-CELL-TOOLTIP`, `REQ-NATURE-RUNTIME-TOUCH-INSPECTION`, and `REQ-NATURE-RUNTIME-CELL-NAVIGATION` in [SPEC.md](./SPEC.md). The [interaction design](../../project-runtime-tooltip-design.md) records the parameter recommendations and browser constraints.

`src/components/ui/tooltip.tsx` provides the public Nature-themed Radix wrapper with Portal, collision padding, complete wrapping, and viewport-safe sizing. `site/components/projects/RuntimeCellGrid.tsx` is the shared client island for Token ne, Hikari, and OctoRill; it preserves source dates and raw numeric values, formats displayed activity values with the compact K/M/B/T representation, distinguishes zero/null/calendar padding, exposes five anonymous freshness states, and keeps one controlled Tooltip per grid. The grid publishes adaptive row/column semantics, restores the focused cell across density reflow, uses a single roving Tab stop with focus, arrow/Home/End navigation, Escape dismissal, keeps independent native detail links for all three grids, and preserves ordinary clicks and short taps as detail navigation. Touch-origin focus and compatibility hover events do not select a cell or open a Tooltip. Only the follow-up click from a recognized long press is consumed; a new independent touch restores navigation. The runtime panel has separate native links for its background, metrics, cells, and grid gaps without nesting the interactive grid in a link.

`site/components/projects/runtime-cell-gesture.ts` owns the independently testable 500ms/8 CSS px touch state machine. The chart installs a local non-passive `touchmove` listener before recognition, releases pre-recognition movement for native scrolling, prevents cancellable movement after recognition, hit-tests the contact center without snapping to empty slots, and positions the Portal anchor away from a minimum 48 CSS px contact occlusion radius. Release, cancellation, multitouch, visibility/pagehide, Astro swaps, poster fallback, context menus, callouts, selection, and the one follow-up synthetic click are cleaned up locally.

`site/lib/project-runtime-channel.ts` stores the latest valid model per panel and replays it when a React island hydrates, while `RuntimeCellGrid` holds the newest response during every active single-touch candidate and recognized inspection, applying it once the contact ends. Fallback clears the replay model and closes any active Tooltip. The visual/detail DOM is now split into independent siblings, and runtime refreshes publish models instead of replacing grid children.

Coverage includes `tests/components/runtime-cell-grid.test.tsx`, `tests/components/runtime-cell-gesture.test.ts`, `tests/lib/project-runtime-channel.test.ts`, the `RuntimeCellGrid` Storybook stories and play functions, and the official `/projects` guest targeted Playwright route. The browser regression covers compact values and units, raw-value-to-display formatting, zero/null/boundary handling, all five freshness states, hover continuity across poster transforms, keyboard navigation/Escape, valid-cell-only long-press candidates, pre-recognition movement, refreshes before and after the 500ms recognition point, 500ms long press, held movement with `preventDefault`, local context-menu suppression, follow-up click consumption and independent click recovery, release cleanup for multitouch, `touchcancel`, fallback, hidden pages, and Astro swaps, page-error detection, and latest-model refresh replay. Inspector refreshes cancel data-mode requests, discard stale response generations, and drain the latest refresh after slow requests. All three grids expose row semantics and native cell-link navigation; the live density fitter counts cells independently of the ARIA row wrappers. The navigation correction passes the public Web Demo build, 14 focused Bun tests, all seven official-route Playwright checks, `bun run check`, and the Spec contract check. The browser navigation checks use actual mouse input and browser-generated touch input for cells, gaps, logos, and metric regions on all three panels; a recognized long press consumes its own follow-up click and the next independent tap navigates normally. Storybook, console-build, visual, and pre-commit evidence from the preceding candidate requires refresh before PR readiness. Actual iOS Safari, Android Chrome, and touch-capable desktop input remain unavailable in this environment, so the native gesture gate is intentionally open.
### Freshness spacing implementation

The screenshot diagnosis is resolved in [ProjectRuntimeDataPanel.astro](../../../site/components/projects/ProjectRuntimeDataPanel.astro), [runtime-freshness-layout.ts](../../../site/lib/runtime-freshness-layout.ts), and [project-runtime-live.ts](../../../site/lib/project-runtime-live.ts). The stable lower section owns the separator and available content box; the title and content-height grid are bottom-aligned as one group, with `0.55rem` between the title and first row. The live binding subtracts the title, gap, padding, and borders from that stable box before fitting the grid, observes both the section and title, merges valid data and resize events through one animation frame, and cleans up observers, listeners, and pending work on exit.

The pure layout contract now returns `gridHeight` in addition to columns, rows, gap, and cell size. Its bounded integer search preserves the `8px` cap and 30-column baseline while scaling the gap with the cell size, so every complete row spans the measured content width exactly. CSS grid tracks use fractional columns and rows with the computed height; every received status remains in row-major order, and only an incomplete final row can retain trailing space. Zero repositories retain the title and stable lower region without cells. The focused unit and production-page regressions cover sparse, ordinary, boundary, and dense counts, refresh transitions, failure recovery, and all supported viewport and theme combinations.

## Other public surfaces

Mobile homepage, article-list, Memo, tag-detail, and search-result streams use an unframed reading row with a divider and a `16px` text inset at `393px`. Article and Memo detail pages flatten their reading surfaces to the same inset, and project-detail headers flatten their primary surface; article cover media reaches both viewport edges without cropping. Distinct project sections, search states, tag tiles, poster cards, and profile modules retain their own framing. Desktop surfaces retain their existing framing.

The homepage keeps a local mapping from five featured projects to their official independent logo files. Native-color assets use the available theme pair; the monochrome SpotiBind and XP marks take their approved light/dark project colors through CSS masks. Each available mark sits beside its project title and may repeat as a decorative watermark behind the card content. LoadLynx intentionally has neither mark nor placeholder slot. Homepage-only adaptive external links retain full accessible names while changing from short icon-and-label buttons to icon-only buttons when the footer width requires it; other `ProjectExternalLinks` callers keep their existing behavior. The section-level browse-all action also keeps an accessible name and becomes icon-only at `360px` and below.

Project detail content uses Astro MDX with build-time slug validation and a small static React content-block allowlist. All 18 catalog projects have evidence-led bodies; future projects without sufficient source material retain a verified catalog fallback. Each body chooses its own narrative and headings; no shared chapter or card outline is generated. Project cards derive compact online, documentation, and repository shortcuts from semantic public-entry precedence, while detail pages expose the full entry list in a responsive sidebar.
Token ne and Agent VM use dedicated `site/components/projects/*HandwrittenBody.tsx` renderers; the other 16 projects register handwritten content in `site/components/projects/handwritten/content.tsx` and render through `HandwrittenProjectBody`. All 18 MDX files keep only the headings used for the sidebar TOC.

The mobile public header uses a pure scroll-state controller shared by every
`BaseLayout` route. It keeps one sticky header in document flow, maps measured
height to a CSS `top` offset, distinguishes slow and fast reverse movement, and
settles only after the quiet-release window. Reverse-direction samples remain
pending until the 12px minimum is reached, so small counter-scrolls cannot
change the active gesture or its release endpoint. A slow reverse remains on
the active hide gesture even after that distance is crossed, preserving the
endpoint-only release contract. Unit tests cover the state machine; guest
Playwright coverage covers route integration, responsive behavior, focus order,
lifecycle reset, and reduced motion. Reverse speed is calculated from the
current directional run within the rolling window, so earlier movement cannot
promote a slow counter-scroll; pending fast-reverse eligibility is evaluated
again until the 12px crossing. Overlapping settle transitions are cancelled
before a new release timer starts. Zero-delta samples preserve the directional
window's elapsed time, and a focused header descendant prevents collapse until
focus leaves the header.
Pending reverse distance is cancelled before resumed movement contributes to
the active gesture, preventing zero-net scroll jitter from changing the header
offset.
Touch-active scrolling clears and suppresses settle timers until the final
touch release, so a paused finger retains direct control of the current
offset; release then uses the existing quiet-window endpoint rules.
Once touch movement starts the header, subsequent deltas use a direct-follow
path in either direction until release, avoiding slow-reverse gating while the
finger remains down.
Route, viewport, and controller refreshes cancel the active touch gesture and
reset its origin; a subsequent touch start begins a fresh gesture while
teardown clears settle timers and DOM state.
Direct-follow is enabled only when the current delta can change the header
offset; endpoint no-ops continue through the normal direction gates.

## Ambient renderer

The public shell mounts a transparent native-DPR WebGPU renderer over the
existing Nature CSS background. `ambient-leaf.ts` owns the approved broad and
willow vector masters, explicit path opacities, and four-tile atlas generation.
SVG uses independent path nodes; WebGPU instances sample the same masks and
apply the shared deterministic pose and current theme palette. The atlas uses
twice native-DPR leaf density and two-texel isolation; theme and ordinary
viewport changes reuse it, while DPR changes replace it asynchronously.

Public adapter and device limits cover the canvas, atlas, and fixed seed
buffer. Full detail includes secondary veins; conservative detail preserves
the complete outline, stem, and primary rib. Reduced motion never requests an
adapter. SVG remains mounted during initial preparation and is the fallback
for decode/upload/context/pipeline failure and device loss. Generation guards
discard late work; replacement and teardown close bitmaps and release GPU
resources. Visible motion retains approximately 30Hz scheduling and hidden
pages stop submissions, including initialization that completes while the page
is hidden. The prepared renderer does not submit until mount and rereads
document visibility at that boundary. ADR 0011 owns the current rendering
decision.

The co-located ambient Storybook gallery uses the production coordinator with
internal fixed-frame and renderer-tier inputs. Viewport-bound desktop/mobile
stories supply deterministic browser evidence independently of backend data.

## Project visual-slot motion

The live adapter delegates poster/panel presentation to one native Web Animations API coordinator per project rail. Each card retains only its latest target, starts through a frame-batched 140ms launch queue, and samples active transforms and opacity when retargeted. Data availability remains separate from presentation state; revision-bound grid, sparkline, and sizing acknowledgements prevent an entrance from exposing structural fixtures or stale render work. Hidden pages settle targets, route cleanup unregisters cards, and system/Inspector reduced motion flushes both playing and queued work. Focus exits disappearing content through the existing project title link; data inspection stops immediately on fallback.

Focused scheduler, channel, metric, density, grid, and gesture coverage passes 31 tests with 401 assertions. The fake clock verifies launches at 0/140/280ms and completion at 420/560/700ms, slow arrivals, queue cancellation, retarget sampling, stale acknowledgements, reduced motion, focus, and disposal. The reusable grid's four Storybook plays, including revision-bound live refresh readiness, pass after an Agent VM build.

The independently built Web Demo passes all seven focused official-route browser checks in Agent VM: launch spacing and geometry in both directions, refresh without replay, active reversal, system and Inspector reduction during playback, HTTP/invalid-response recovery with immediate Tooltip and focus cleanup, and light/dark mobile rail navigation. Native animation records are attached to the browser report. Browser setup waits explicitly for revision-bound rendering separately from the playback assertions; the interruption scenario pauses native animations at an intermediate frame until recovery data renders. This keeps software-only VM chart and typography work from consuming the transition under test, without changing production timing. Ego Browser observation at 1780×1071 and 393×852 in both themes records adjacent starts between 140.6ms and 144ms, stable slots and copy, complete grids, and no page overflow. The owner confirmed the four final captures linked in the Spec. These checks use desktop Chromium and mobile viewport emulation; they do not replace the separately tracked native-device gesture evidence.
