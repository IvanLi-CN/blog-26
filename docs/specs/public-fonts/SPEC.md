# 公共站点自托管字体载荷

> 本文件是长期需求契约。当前实现事实见 `IMPLEMENTATION.md`；生命周期与替换背景见 `HISTORY.md`。

## Context and Scope

- Context: `site/layouts/BaseLayout.astro` 曾同步引入 Google Fonts 样式表，使所有公共页面的首绘依赖第三方 CSS。Google 域名不可达时，浏览器要等跨域请求失败后才继续渲染；同时该样式表只请求 400/500/700 三个字重，页面却使用 450–800 的多个字重。
- In scope: 公共站、Console 页面和 Web Demo 的字体来源、字体族、分片覆盖、构建期生成、样式接入、回退行为、构建验证，以及 EdgeOne Makers 全量发布体积的接受边界。
- Out of scope: 内容扫描式字体子集、第三方字体 CDN、繁体/日文/韩文/emoji 专用字体族、离线 PWA 字体预热、字体版权以外的媒体优化，以及 admin SPA 的字体体系。

## Terms and Interfaces

- `公共字体载荷`：随公共构建产物发布的本地 WOFF2 字体分片与对应 `@font-face` 声明。它不依赖运行时第三方字体服务。
- `字体分片`：由 `unicode-range` 限定的字体子文件。浏览器只下载当前页面文字命中的分片，而不是整族字体。
- `全量静态产物部署`：EdgeOne Makers 每次发布上传完整构建产物；它不提供文件级增量上传。
- Interface: `public:fonts` 生成 `src/generated/public-fonts/`；`verify:public-fonts` 校验生成结果与产物；公共样式通过 `src/styles/public-fonts.css` 接入。

## Requirements

### REQ-FONT-001

- 公共站、Console 页面和 Web Demo 的构建产物 MUST NOT 请求 `fonts.googleapis.com`、`fonts.gstatic.com` 或其他第三方字体域名。
- 该约束覆盖首屏、客户端导航、Web Demo、分享确认页和 `/chat` 页面；admin SPA 已自托管的 `Inter` 不属于公共字体载荷。
- Inputs: 公共布局、构建产物、浏览器网络记录。
- Outputs: 零第三方字体请求；任何外部字体请求都视为回归。

### REQ-FONT-002

- 公共字体载荷 MUST 只包含 `Noto Sans SC` 与 `Noto Serif SC` 两个字体族。
- `Noto Sans SC` MUST 作为正文和 UI 字体；`Noto Serif SC` MUST 作为标题和展示字体。
- MUST NOT 为公共站引入第三个字体族，除非另立需求并重新验收视觉与体积。

### REQ-FONT-003

- 每个字体族 MUST 保留上游全部 `unicode-range` 分片，当前为每族 101 片、共 202 个 WOFF2。
- 每个分片 MUST 保留 `font-weight: 100 900`、`font-display: swap` 和原始 `unicode-range`。
- 字体覆盖 MUST 包含简体中文、Latin、Latin Extended、Cyrillic、Vietnamese 及字体自带符号；日文、韩文、繁体生僻字和 emoji MAY 回退到系统字体。
- Inputs: 本地 `@fontsource-variable/noto-sans-sc` 与 `@fontsource-variable/noto-serif-sc`。
- Outputs: 与源包 `unicode.json` 逐片一致的分片集合。

### REQ-FONT-004

- 字体 MUST 在构建期从已安装的本地 npm 依赖生成，MUST NOT 扫描文章、Memo 或 UI 字符来生成内容相关子集。
- 字体生成 MUST NOT 依赖运行时外部服务；构建完成后，字体文件 MUST 位于发布产物的同源路径。
- 生成目录 MUST 为可重建的构建输入，不提交字体二进制。
- Inputs: 固定版本的字体包、构建脚本。
- Outputs: `src/generated/public-fonts/*.woff2` 与 `fonts.css`。

### REQ-FONT-005

- `site:build`、`console:build` 和 Web Demo 构建 MUST 在 Astro 构建前生成公共字体。
- 构建 MUST 在发布前执行 `verify:public-fonts`，逐片核对字体族、`unicode-range`、`font-display`、可变字重轴和文件存在性。
- 后端运行时产物 MUST NOT 携带仅构建使用的字体源文件；静态产物必须包含发布所需的字体文件。
- 字体许可文本 MUST 随公共产物发布。

### REQ-FONT-006

- 生成的 `@font-face` MUST 接入现有公共样式级联，MUST NOT 成为额外的 render-blocking 样式表请求。
- `.woff2` MUST NOT 被 base64 内联进 CSS；字体文件 MUST 作为独立同源资源输出。
- Inputs: `src/styles/public-fonts.css`、Vite 构建配置。
- Outputs: 主样式包内联的 `@font-face` 声明与独立 `_astro/*.woff2` 文件。

### REQ-FONT-007

- 字体回退栈 MUST 保留 `PingFang SC`、`Hiragino Sans GB`、`sans-serif`；标题回退 MUST 保留 `serif`。
- 阻断全部 WOFF2 时，正文和标题 MUST 在首屏可见，不得被字体请求阻塞。
- Inputs: 公共样式、字体加载状态。
- Outputs: `font-display: swap` 下的可读首屏。

### REQ-FONT-008

- 公共样式 MUST 定义 `--font-body`、`--font-display` 和 `--font-heading`；正文和标题 MUST 实际使用 `Noto Sans SC` 与 `Noto Serif SC`。
- 本需求明确修正此前未定义字体 token 的缺陷，因此验收 MUST 对照 `DESIGN.md` 的公共排版约定，MUST NOT 声称与旧系统字体的像素级外观一致。
- 视觉验收 MUST 记录正文与标题的 computed `font-family`、字重和行高，并保留改动前后的可比证据。

### REQ-FONT-009

- EdgeOne Makers 发布 MUST 按全量静态产物处理；实现 MUST NOT 假设文件级增量部署。
- 每次发布额外上传的字体体积和文件数 MUST 被记录并纳入发布预期，当前约 10.5 MB 与 202 个文件。
- 该代价 MUST NOT 被静默消除为内容子集，从而牺牲动态内容覆盖。

### REQ-FONT-010

- Web Demo ZIP 首次带全量字体发布到 EdgeOne Makers 前，MUST 先部署到 `preview` 环境验证 ZIP 上传与 25 MB 单文件限制的实际行为。
- 如果平台拒绝该 ZIP，回退方案 MUST 只缩减 Web Demo 字体集；公共站仍 MUST 保持全量字体覆盖。
- 验证 MUST NOT 触碰 production。

### REQ-FONT-011

- 本需求 MUST NOT 引入内容扫描式字体子集、字体 CDN、额外字体族或离线字体预热。
- 出现上述需求时 MUST 另立主题，不得隐式扩大本契约。

## Verification

### VER-FONT-001

- Method: 构建产物静态扫描（`verify:public-fonts`）与手动浏览器网络记录。
- covers: `REQ-FONT-001`, `REQ-FONT-007`, `REQ-FONT-011`.
- Pass condition: `site-dist`、`console-dist` 和 Web Demo 产物中不存在 Google 字体域名；浏览器访问首页、文章、Memo、`/chat` 时外部请求为零。

### VER-FONT-002

- Method: `bun run public:fonts` 后执行 `bun run verify:public-fonts`。
- covers: `REQ-FONT-002`, `REQ-FONT-003`, `REQ-FONT-004`, `REQ-FONT-005`, `REQ-FONT-011`.
- Pass condition: 两个字体族、各 101 片、共 202 条 `@font-face`；每片 `unicode-range` 与源包逐字一致；字体文件全部存在。

### VER-FONT-003

- Method: 构建产物检查同源字体请求；`document.fonts` 与 computed `font-family` 目前由手动浏览器验收覆盖，尚无自动化用例。
- covers: `REQ-FONT-002`, `REQ-FONT-006`, `REQ-FONT-008`.
- Pass condition: 正文 computed family 为 `Noto Sans SC`，标题为 `Noto Serif SC`；字体请求均为同源 `.woff2`；无 render-blocking 字体样式表。

### VER-FONT-004

- Method: 手动浏览器验收：阻断全部 `.woff2` 后立即读取首屏（暂无自动化用例）。
- covers: `REQ-FONT-007`.
- Pass condition: 标题和正文可见，页面未被字体请求阻塞；字体状态保持回退，不回退到空白或隐藏文本。

### VER-FONT-005

- Method: `bun run check`、`bun run site:build`、`bun run console:build`。
- covers: `REQ-FONT-005`, `REQ-FONT-006`.
- Pass condition: 三个命令通过；构建产物包含独立字体文件，后端产物不包含 `src/generated/public-fonts`。

### VER-FONT-006

- Method: 产物体积与 EdgeOne 发布记录。
- covers: `REQ-FONT-009`.
- Pass condition: 记录字体新增体积、文件数和 ZIP 变化；发布流程不声称增量上传，也不因体积变化失败。

### VER-FONT-007

- Method: EdgeOne Makers `preview` 部署。
- covers: `REQ-FONT-010`.
- Pass condition: Web Demo ZIP 在 preview 环境部署成功并可访问；若失败，记录平台限制、改用缩减字体集的 Web Demo 产物，公共站验收不受影响。

## References

- [ADR 0047：公共站点自托管字体载荷](../../adr/0047-self-hosted-public-font-payload.md)
- [Nature UI 视觉契约](../nature-front-ui/SPEC.md)
- [Public PWA 与静态发布边界](../public-pwa/SPEC.md)
