# EdgeOne 公开路由数据兜底观察

## 范围

本 runbook 记录公开站后续 CSR 导航的**公开路由数据兜底**在 EdgeOne Makers 上的观察边界、外部配置、指标、回退方式与一个月评审条件。它不覆盖首屏 HTML 未命中、不覆盖搜索接口过滤，也不改变静态站与 Console 的部署合同。

## 仓库内与仓库外

| 内容 | 位置 | 说明 |
| --- | --- | --- |
| 边缘函数源码 | `edge-functions/_content/routes/[[default]].js`、`edge-functions/_lib/public-route-fallback.js`、`edge-functions/_lib/proxy.js` | 版本化在仓库内；`edgeone-dist/edge-functions` 由发布流程复制。 |
| 单元测试 | `tests/ci/edgeone-route-fallback.test.ts` | 版本化在仓库内；覆盖路径映射、隔离、超时与错误映射。 |
| 静态路由数据与公开路由接口 | `site/lib/static-route-data.ts`、`site/pages/[...route].json.ts`、`site/pages/api/[...path].ts`、`site/lib/route-data.ts`、`site/lib/public-site.ts` | 版本化在仓库内；生产运行的是构建和部署后的 Console。 |
| 发布打包与缓存规则生成 | `src/lib/release/products.ts`、`scripts/prepare-edgeone-pwa-config.ts` | 版本化在仓库内；`edgeone-dist/edgeone.json` 是构建时生成物，不提交。 |
| 发布工作流 | `.github/workflows/product-release.yml` | 只包含变量名与部署步骤，不含凭据值。 |
| 生产部署执行入口 | [Manual version release](./manual-version-release.md)、`.github/workflows/product-release.yml` | 版本化在仓库内；生产部署必须经 Manual Product Release 流程并遵守共享锁，不能在控制台绕过或直接部署旧产物。 |
| 架构与运行文档 | `docs/adr/0063-edgeone-public-route-data-fallback.md`、`docs/specs/public-csr-navigation/`、`GLOSSARY.md`、本 runbook | 版本化在仓库内。 |
| EdgeOne 项目与当前部署状态 | EdgeOne Makers 控制台与生产项目 | 不在代码仓库内；包含项目名、域名、证书、平台配置与当前已部署版本状态。 |
| EdgeOne 环境变量与密钥 | EdgeOne 项目环境 | 不在代码仓库内；只允许记录变量名，不记录值。 |
| GitHub Actions 凭据与变量 | GitHub repository secrets/variables | 不在代码仓库内；`EDGEONE_API_TOKEN`、`EDGEONE_PROJECT_NAME` 等由外部配置。 |
| Console 生产运行时 | `console.ivanli.cc` 对应容器/进程 | 不在代码仓库内；包含环境变量、SQLite 数据库、内容、媒体、搜索索引与日志。 |
| 构建与发布产物 | `site-dist/`、`edgeone-dist/`、`console-dist/`、`backend-dist/`、GitHub Release 归档与镜像 | 生成物或外部制品，不提交到仓库；`public/version.json` 也由构建生成。 |
| 一个月观察数据 | EdgeOne 指标/日志、Console 指标/日志、反馈记录 | 不在代码仓库内；本 runbook 只定义采集项与判据。 |

## 外部配置前提

trusted public fallback 模式要求 EdgeOne 项目与 Console 进程配置相同的共享密钥；仓库不保存任何密钥值。

- EdgeOne 项目环境：`BLOG_BACKEND_ORIGIN`（指向 Console origin）、`EDGEONE_PUBLIC_FALLBACK_SECRET`（与 Console 一致）、可选的 `EDGEONE_PUBLIC_FALLBACK_TIMEOUT_MS`、`PUBLIC_HOST`（默认 `ivanli.cc`）与 `PUBLIC_SITE_BASE_PATH`（部署使用子路径时）。
- Console 进程环境：与 EdgeOne 一致的 `EDGEONE_PUBLIC_FALLBACK_SECRET`、`PUBLIC_HOST`，以及既有的 `PUBLIC_SITE_URL`、`SITE_URL`、`DB_PATH`、`LOCAL_CONTENT_BASE_PATH` 等运行配置；Console 构建固定 `PUBLIC_SITE_BASE_PATH` 为空，公开路由按根相对路径匹配，无需在 Console 运行环境配置 base path。
- 代码存在于仓库内不代表生产已启用：必须通过 [Manual version release](./manual-version-release.md) 流程完成包含 `edge-functions` 的正式版本部署；部署后兜底即对 `ivanli.cc` 的缺失路由请求生效。`BLOG_BACKEND_ORIGIN`、`PUBLIC_HOST`、`EDGEONE_PUBLIC_FALLBACK_SECRET` 是现有代理层与 Console trusted public fallback 已使用的配置，部署前确认两侧一致；`EDGEONE_PUBLIC_FALLBACK_TIMEOUT_MS` 是新增可选调优变量。

## 观察指标

免费版当前配额（以 EdgeOne 控制台实时公告为准）：

- Edge Functions：300 万次执行/月、300 万 ms CPU/月；单次执行 CPU 上限 200 ms，I/O 等待不计 CPU。
- 安全加速请求与流量：不限量、不保障 SLA。
- 构建：500 次/月。
- 免费版超额不产生费用，但函数请求会被终止；这意味着兜底在配额耗尽后会停止，而不是自动扩容。

建议在一个月观察期记录：

- Edge Functions 执行次数与 CPU 时间占比；缺失路由请求量；按日趋势与峰值。
- Console `/api/public/page` 请求量、p50/p95 延迟、进程 RSS、SQLite 查询与 `buildPublicSnapshot()` 耗时。
- 兜底响应中的 502/超时次数；非法路径、非公开主机与扫描流量的 404/405 数量。
- 静态路由数据实际响应头（应为 revalidate）与兜底函数响应头（应保持 `no-store`）。
- 用户反馈的“搜索结果点开 404”与未知 slug 的 notFound 区分记录。

建议评审触发线（不是新的 SLA）：

- Edge Functions 执行次数或 CPU 达到免费额度的 50%（150 万次或 150 万 ms）时开始评估收紧。
- Console `/api/public/page` p95 持续超过 1 秒，或 Console RSS 接近当前实例容量 70% 时评估缓存/合并或迁移。
- 出现可复现的搜索结果点开 404、静态命中页面受影响或私有/草稿内容暴露时按故障处理。

## 一个月评审与回退

- 保留当前兜底：配额与 Console 指标在阈值内，搜索结果点击不再出现静态 404，非法路径与身份隔离验证通过。
- 收紧或优化：Console 快照构建成本成为主要开销时，再评估短 TTL/并发合并或缩小静态站发布间隔；这些是后续改动，不在本次直接实施。
- 迁移到客户端兜底（方案 B）：当静态发布可纳入客户端 `readPublicRoute` 回退，或 EdgeOne 配额/Console 资源成为持续压力时，按新 ADR/变更推进；方案 B 仍需要静态发布。
- 回退：通过 [Manual version release](./manual-version-release.md) 流程发布包含回退代码的修复版本，恢复原静态 404 行为；不得直接部署旧 EdgeOne 产物、绕过共享锁或在控制台手工覆盖生产。静态站无需重建内容，Console 无数据迁移，观察数据保留在外部监控中。

## 上线验收清单

- 已有静态路由数据命中时不触发 Edge Function，也不请求 Console。
- `edgeone-dist/edgeone.json` 为 `<basePath>/_content/routes/*`（根部署即 `/_content/routes/*`）生成 revalidate 规则；静态路由数据命中返回 `public, max-age=0, must-revalidate`，兜底响应保持 `cache-control: no-store`。
- 新发布内容的搜索结果点击可经兜底得到同形路由载荷并完成 CSR 渲染。
- 新标签、新 Memo、新 Playbook 条目路径映射正确；含编码空格、`+` 的标签路径保持原语义。
- 配置 `PUBLIC_SITE_BASE_PATH` 时，兜底转发给 Console 的 `path` 剥离 base path（如 `/posts/new-slug`、`/`），Console 按根相对路径匹配公开路由。
- 子路径部署时 `edgeone-dist/edge-functions/<basePath>/_content/routes/[[default]].js` 已生成。
- Console 超时、网络错误或上游非 200 时返回 502，客户端显示错误面板与原位重试，不显示 notFound。
- 未知 slug 返回 notFound；非法路径、路径穿越、非公开主机与非 `GET`/`HEAD` 方法被拒绝。
- 草稿、私有、未发布内容与管理员身份头不会进入兜底响应。
- 搜索接口不按静态路由数据过滤结果；首屏 HTML 缺失仍为 404（本次范围外）。
- 仓库与日志中不出现 `EDGEONE_PUBLIC_FALLBACK_SECRET`、`EDGEONE_API_TOKEN` 等值。
