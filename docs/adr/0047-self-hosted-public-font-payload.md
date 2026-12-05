# ADR 0047：公共站点使用构建期自托管的完整字体分片

- Status: superseded by ADR-0055

> ADR 0055 取代本 ADR 的字体族、内容字体与已提交子集决定；Noto payload 生成与 EdgeOne 全量上传策略仍然有效，并在 ADR 0055 中重述。

## 背景

公共站曾经通过 `site/layouts/BaseLayout.astro` 同步引入 `fonts.googleapis.com` 的样式表。该请求是 render-blocking：Google 不可达时，浏览器要等跨域请求失败后才继续首绘。样式表本身只请求 400/500/700 三个字重，而公共 CSS 使用 450 到 800 的多个字重，多数由浏览器合成。字体文件本身虽然带 `font-display: swap`，但那不能消除样式表请求的阻塞。

最初的候选方案是扫描站点内容与 UI 文案，为当前字符集生成极小字体子集。实现过程中确认这不满足正确性：文章、Memo、剪藏、搜索摘要和后续内容都可能引入未扫描的字符，字体覆盖会静默退化，只能靠系统字体逐字兜底。

## 决定

公共站使用 `Noto Sans SC` 与 `Noto Serif SC`，在构建期从本地 npm 包复制全部 `unicode-range` 分片：每族 101 片，共 202 个 WOFF2，保留 `font-weight: 100 900`、`font-display: swap` 和原始字符覆盖。浏览器只下载当前页面命中的分片，所以完整覆盖不会拖慢首绘。字体文件由同源静态产物提供，不使用任何运行时字体 CDN。

同时把公共样式此前引用但未定义的 `--font-body`、`--font-display` 和 `--font-heading` 定义为这两个字体族。旧实现实际上让正文回退到系统 UI 字体、标题大多继承系统字体；本决定明确修正这一缺陷，因此视觉验收对照 `DESIGN.md` 的公共排版约定，而不是声称与旧外观像素一致。

EdgeOne Makers 每次接收完整静态产物，没有文件级增量上传。自托管字体会让每次发布多传约 10.5 MB 与 202 个文件；这个代价被接受，因为它换来完整字符覆盖和零第三方字体依赖。

## 考虑过的方案

- **扫描内容字符生成子集。** 被否。子集只对生成时的字符集正确；动态文章、Memo 和剪藏会静默失去字体覆盖，形成难以复现的混排。
- **继续使用 Google Fonts，但改为异步或预加载。** 被否。异步加载仍保留第三方域名与不可达时的等待路径，违反“产品页面首屏不得依赖第三方外部资源”的目标。
- **使用 Fontsource 的 jsDelivr CDN。** 被否。它仍是第三方运行时域名；jsDelivr 在中国大陆有 DNS 污染与部分封锁历史，且 `cdn.jsdelivr.net` 本身可能成为 render-blocking 的新入口。
- **只自托管 400/500/700 三个静态字重。** 被否。公共 CSS 使用更多字重，静态三档会让其余字重继续合成；可变字重轴只需保留一份分片即可覆盖全部字重。
- **把字体拆到独立样式表以避免主 CSS 变大。** 被否。那会新增一次 render-blocking 请求；字体文件本身就是异步的，主 CSS 多约 62 KB gzip 比多一次阻塞请求更可控。

## 后果

- 公共构建必须先生成字体；`site:build`、`console:build` 和 Web Demo 构建都已接入，后端运行时不携带仅构建使用的字体源。
- Web Demo ZIP 首次带全量字体发布前，必须先部署到 EdgeOne Makers `preview` 环境验证平台限制；若失败，只缩减 Web Demo 字体集，公共站保持全量覆盖。
- 公共站的正文和标题会真正切换到 Noto，这是有意的排版修正；需要保留 computed font-family、字重与行高的视觉证据。
- 字体许可文本随公共产物发布；字体二进制不提交到仓库，始终由固定版本依赖重建。

## References

- [公共站点自托管字体载荷](../specs/public-fonts/SPEC.md)
- [ADR 0013：构建期 Web Demo 与 Story 边界](./0013-build-time-web-demo-and-story-boundary.md)
