# ADR 0055：内容排版使用浏览器字体，自托管字体只服务静态界面

- Status: accepted
- Supersedes: [ADR 0047](./0047-self-hosted-public-font-payload.md)

## 背景

公共站自托管 Noto Sans SC / Noto Serif SC 后，正文、Memo、剪藏和评论等渲染内容也会请求并应用公共字体载荷。内容字符集不受站点控制：文章、Memo、剪藏、评论、搜索结果和助手回答都可能引入未预期的字符；静态界面（站点外壳、导航、按钮、静态页面）的文案由站点维护，字符集稳定。内容页不应为正文加载公共字体分片。

## 决定

- 渲染内容使用读者浏览器侧字体栈：`--font-content` 与 `--font-content-display` 使用同一主流系统无衬线栈（Apple：SF Pro / PingFang SC；Windows：Segoe UI / Microsoft YaHei；Android/Linux：Roboto / Noto Sans CJK），定义在 `src/styles/content-typography.css`。
- 静态界面使用 LXGW WenKai 的静态字符子集（`--font-body`，1,005 个码点，含完整可打印 ASCII；500/700 约 220/218 KiB（合计约 439 KiB / 449 KB））与现有 Noto Sans SC 载荷（`--font-display`，按 unicode-range 分片加载）。子集从构建后的公共静态页面按 computed font 收集，新增静态文案字符未覆盖时回退 Noto。
- 内容标题与正文使用同一系统无衬线栈，靠字号与字重区分；不使用 OS 专属衬线，避免 Songti SC 与 SimSun 的跨平台差异。
- 代码使用自托管 M PLUS 1 Code Variable（Fontsource），覆盖代码块、内联代码、Memo 源码编辑器、助手代码块与管理端代码编辑器；`--font-code` 同时作为 Tailwind `--font-mono` 的来源。
- 内容面覆盖：文章详情与列表卡片、Memo 卡片/详情/编辑器、剪藏原文与译文、评论正文、搜索结果摘要、助手 Markdown、管理端内容预览。

## 保留的 ADR 0047 决定

- Noto Sans SC / Noto Serif SC 仍由构建期从本地 Fontsource 包生成 202 个 unicode-range 分片；Noto payload 继续服务静态标题与回退。
- EdgeOne Makers 继续按全量静态产物发布；不假设文件级增量上传。

## 考虑过的方案

- **内容继续使用自托管 Noto。** 被否：内容页会为正文加载公共字体分片，且内容字符集不可预知。
- **内容标题继续使用系统衬线。** 被否：macOS 的 Songti SC 与 Windows 的 SimSun 观感差异大，违背跨平台稳定统一的目标。
- **按内容语言动态切换字体。** 被否：增加运行时判断与闪烁，且不能减少静态界面的字体请求。

## 后果

- 内容字形随读者系统变化，不再有跨平台像素一致性；这是有意的取舍。
- 内容标题不再有衬线角色；标题层级由字号和字重承担。
- 代码字体是额外的自托管家族；当前通过 Fontsource 包 CSS 接入，后续如需纳入 `public:fonts` 生成与校验需另立变更。
- 静态界面依赖 LXGW WenKai 与 Noto Sans SC；Noto 载荷保留为回退与展示兜底，内容页只为界面文案加载命中的 Noto 分片。
- Noto Sans SC 采用 SIL OFL 1.1；许可文本随公共字体载荷发布（`public/fonts/OFL-1.1.txt`）。
- `DESIGN.md`、`docs/specs/public-fonts` 与 `docs/specs/memo-typography` 记录内容/静态两套字体边界。
- 内容排版验收以 computed `font-family` 落在 `--font-content*` 为准，不再要求 Noto。

## References

- [公共站点自托管字体载荷](../specs/public-fonts/SPEC.md)
- [Memo 排版规范](../specs/memo-typography/SPEC.md)
- [ADR 0047：公共站点使用构建期自托管的完整字体分片](./0047-self-hosted-public-font-payload.md)
