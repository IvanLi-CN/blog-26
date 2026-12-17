# 项目标签原生发现主题历史

## Lifecycle / Compatibility

- 当前项目目录在读取旧公共快照时重新组合；已有 dated 内容及生成时间保持兼容。

## Replacements / Background

- ADR 0013 锁定英文分类、原生标签管理边界及项目/dated 分区。
- 主人进一步明确桌面项目使用卡片并提供 Logo/Icon；方形展示区域中的非方形资源完整保留原比例。移动端继续遵守共享连续阅读行合同。
- 主人接受移动端标签采用 13px 字号、26–28px 可见胶囊及更紧凑留白，同时保留 44px 点击区域。
- 主人确认最终四张移动端密度截图；静态、SSR 及 `/blog` 受控页面完成共 690 项导航与几何检查。
- 2026-10-08: 项目目录新增 Oidrune 及其 Cloudflare/GitHub OIDC/Telegram 分类，项目总数更新为 16；标签聚合继续从当前目录读取，不改变 dated 内容或时间线语义。
- 2026-12-16: 公共目录显示 331 个标签（101 个纯项目分类、24 个历史脏值），主人确认按 ADR 0059 收紧：索引只列内容标签，项目分类保留原生路由；解析器忽略代码区域与误识别的 `#` 片段，存量存储值由清洗脚本按同一判据清理。
- 2026-12-16: 主人指出标签不应依赖读取时补解析，确认 ADR 0060：保存正文即合并内联标签落库，读取、索引与快照只信存储值；存量由幂等回填脚本 `scripts/backfill-content-tags.ts` 重建。
- 2026-12-16: 写侧权威的审查修复：只改元数据的闪念更新不再把阅读投影当作者正文回写（否则正文标签被静默重算丢失）；围栏代码在引用或列表容器里也整块遮蔽；回填脚本按作者原稿判定剪藏行、同义合并搬运旧身份的分组与图标、文章存值不再按正文证据删除。
- 2026-12-16: 回填脚本的第二次审查修复：`metadata.content` 与 `posts.body` 是同一份原稿时一起更新，否则第二次运行会把旧投影当原稿（生产 269 行 memo 属此形态）；形状判据放宽到 `Café/Roast`、`Node.js`、`USB-C PD + PPS` 这类人工写法；旧 id 仍被归档内容或项目分类引用时保留 tags 行，只搬运元数据。
- 2026-12-16: 第三次审查修复：围栏闭合改按 CommonMark（同字符、不短于开启、其后仅空白），```` 包着的 ``` 示例不再漏出 `#install`；标签改名同步用 `rewriteInlineTags` 改写闪念作者原稿，否则下一次保存会把旧身份解析回存储值。
- 2026-12-17: 主人要求在计划任务里补回收入口。漂移是部署边界的阶跃加写路径缺陷的滴漏，不是时间驱动的累积，因此 `tags-backfill` 定时只 dry-run 并在有漂移时记 error 级日志，手动触发（`/schedules` 的既有按钮）才备份并写入；回填实现从脚本抽到 `src/lib/tag-backfill/`，CLI 与任务共用。
- 2026-12-17: 主人要求 `Other` 收口。分组一直只来自标签行的 `category_key`（与 icon 同行，手工只维护 icon），手写配置仅 40 项，其余 168 项无从归类；改为未配置的层级标签按第一段自动成组，裸父段并入同一组，配置分组优先。生产推演：Other 168 → 17，自动组 34 个（3 个只有单成员）。
- 2026-12-17: 主人追问 `Tools` 与 `tools` 为何各自成组。身份保留大小写（REQ-TAGS-002），写入路径不做大小写归一，而同义词表只有 `Open-Source`、`tools/CLI` 两条，于是 `tools`（3 条闪念）与 `tools/develop` 从未被折叠；`Tools` 本身不是任何内容的存值，只是 `Tools/CLI`、`Tools/Web` 的祖先合成项。补 `tools`、`tools/develop`、`Devtools/FE` 三条映射，由回填同时改写存值与正文。

## Related Changes

- [PR #168](https://github.com/IvanLi-CN/blog-26/pull/168) integrates projects with native tag discovery, preserves approved card identity and mobile density, and aligns existing public validation with encoded tag routes and canonical classifications.

## References

- [Spec](./SPEC.md)
- [Implementation](./IMPLEMENTATION.md)

