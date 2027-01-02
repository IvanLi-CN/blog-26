---
status: accepted
---

# 静态路由数据未命中时由 EdgeOne 向 Console 读取公开路由载荷

公开站是 SSG + CSR 混合结构：首屏 HTML 与 `_content/routes/*.json` 由静态发布生成，后续 CSR 导航优先读取这些静态路由数据。搜索由 Console 实时返回已发布内容，因此内容发布可能早于下一次静态站发布；此时搜索结果可以打开，但对应静态路由数据不存在，当前客户端会把 404 当作目标内容不存在。直接跳转 Console、过滤搜索结果或让 CSR 无条件依赖 Console 都违反公开站主机隔离、实时搜索和 Console 无 SLA 的边界。本决定让公开站边缘层只在静态路由数据请求未命中时向 Console 的公开路由接口读取同形载荷；静态命中的请求仍由 EdgeOne 静态直出。

## 决定

- 静态优先：公开站已有静态路由数据时 MUST 直接返回，不进入边缘函数、不请求 Console；只有 `/_content/routes/*.json` 的静态文件不存在时才进入公开路由数据兜底。
- 兜底入口是 EdgeOne 边缘函数 `edge-functions/_content/routes/[[default]].js`。它只处理公开主机（默认 `ivanli.cc`，可由 `PUBLIC_HOST` 覆盖）、`GET`/`HEAD` 和合法公开路由；拒绝非公开主机、非法路径、路径穿越、非公开路径与非允许方法。
- `_content/routes/*` 静态路由数据按 EdgeOne 未版本化静态资源的默认 revalidate 策略返回；生成的 `edgeone.json` 不得添加匹配 `/_content/routes/*` 的 `Cache-Control` header 规则，因为 EdgeOne 会把该规则应用到边缘函数响应并覆盖函数自身设置的 `cache-control: no-store`。上线验收必须确认静态路由数据返回 revalidate、兜底响应保持 `no-store`。
- EdgeOne 边缘函数的 `Response` 构造器只接受 string、ArrayBuffer、Blob、ReadableStream 或 null，不接受 Uint8Array；兜底函数在读取上游响应后必须把字节切片为 ArrayBuffer 返回，否则边缘层可能返回零字节正文。
- 兜底把路由 JSON 路径映射为公开路由路径，请求 Console 的 `/api/public/page?path=...`，返回同形公开路由载荷。请求复用 trusted public fallback：剥离 cookie、authorization、邮箱身份头与客户端伪造的 `x-edgeone-public-fallback`，设置 `x-forwarded-host: ivanli.cc` 与共享密钥，使 Console 强制进入 public 模式。
- 上游超时默认 5 秒，可由 `EDGEONE_PUBLIC_FALLBACK_TIMEOUT_MS` 调整；超时、网络错误、上游非 200 一律映射为 `502 Bad Gateway`，不得映射为 404，也不得把失败写入缓存。成功响应强制 `cache-control: no-store` 并删除 `set-cookie`。
- 搜索保持实时：不得按静态路由数据是否存在过滤、隐藏或改写搜索结果。兜底失败时由目标页错误面板承接原位重试；未知内容仍返回 notFound。
- 本决定只覆盖后续 CSR 导航的数据读取，不代理首屏 HTML、不向 Console 做 302 跳转，也不改变 CSR 的静态优先边界。首屏直链与刷新在静态 HTML 不存在时仍走既有 404 行为。
- Console 是无 SLA 的兜底来源：其不可用不得影响静态命中页面；兜底是条件性的，不得成为 CSR 的常态依赖。

## Considered Options

- **客户端静态 404 后回退 `/api/public/page`（方案 B）**：不需要新增 `_content/routes` 边缘路由，客户端拥有取消、错误与版本校验；但需要下一次静态发布才能生效，不能修复已经部署的静态 bundle。保留为后续收敛方向，旧 bundle 仍需要边缘兼容层。
- **302 跳转到 Console**：会破坏公开站与 Console 的主机隔离、canonical 与 SEO，并把公开 URL 可用性直接绑定到无 SLA 的 Console；拒绝。
- **同 URL 反向代理 Console 首屏 HTML**：需要同时处理 Console 的 noindex、canonical/OG、console-only UI、资源哈希与缺失资源代理，超出本次 CSR 路由数据兜底范围；首屏 HTML 另作决策。
- **过滤搜索结果**：让搜索结果只返回静态站已有路由，掩盖路由缺失并违背实时搜索语义；拒绝。
- **每次内容发布重建静态站**：能消除缺失路由，但回到“静态站不及时更新”的原问题，并增加发布成本与延迟；拒绝。
- **CSR 全部改走 Console `/api/public/page`**：让所有导航无条件依赖 Console，破坏静态优先与 Console 无 SLA 的边界；拒绝。

## Consequences

- 静态路由数据命中路径不增加 Edge Function 调用或 Console 请求；只有缺失路由的 CSR 导航产生一次 Edge Function 执行和一次 Console `/api/public/page` 请求。
- 静态路由数据在 EdgeOne 上按默认未版本化静态资源策略 revalidate，与 Bun gateway 缓存边界一致；兜底响应保持 `no-store`。
- 当前 Console 每次 `/api/public/page` 都会执行一次 `buildPublicSnapshot()`，没有进程内 snapshot 缓存；成本随内容规模、缺失路由流量和并发增长。EdgeOne 免费套餐配额、超限行为、观察与阈值见 [EdgeOne 公开路由数据兜底观察](../runbooks/edgeone-route-fallback-observation.md)。
- 这是一个带一个月观察期的当前决策：生产部署与观察结果决定保留、收紧或迁移到客户端兜底；仓库内代码与测试通过不等于生产已启用。
- 仓库内只包含边缘函数源码、测试、生成/发布脚本与文档；EdgeOne 项目环境、部署状态、Console 运行进程、数据库、内容媒体和观察数据均不在代码仓库内。
- 首屏直链与刷新在静态 HTML 缺失时仍为 404；若未来需要首屏兜底，必须单独处理主机隔离、Console public fallback 元数据与资源边界。

## Related

- [Self-contained console runtime](./0010-self-contained-console-runtime.md)
- [Shared public SSR and CSR renderer](./0019-shared-public-ssr-csr-renderer.md)
- [GitHub source and database Playbook snapshots](./0030-github-source-and-database-playbook-snapshots.md)
- [Public first document and CSR navigation](../specs/public-csr-navigation/SPEC.md)
- [EdgeOne public route data fallback observation](../runbooks/edgeone-route-fallback-observation.md)
