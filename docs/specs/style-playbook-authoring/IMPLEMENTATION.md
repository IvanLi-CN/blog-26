# Style Playbook 源库读写与双向同步 实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 事实。

## Current Status

- Implementation: source-first 主路径已实现并通过测试。Console 默认从源库读取并生成公开/管理员投影；批次发布、MCP、管理员可见性搜索和迁移已接入。`STYLE_PLAYBOOK_SOURCE_MODE=legacy` 仅作为迁移期回退。
- Lifecycle: active
- Catalog note: 取代 [Style Playbook 集成](../style-playbook-integration/SPEC.md) 的动态来源部分；访客阅读、公开资源和内容同步视图仍由集成主题拥有。静态站仍随产品发布构建，但只作为公开导出的历史输入。

## Implementation Coverage

- `REQ-PBA-001` 至 `REQ-PBA-004`：已实现。`source-snapshot` 读取源库，`projection` 生成公开/管理员投影，`playbook-snapshot-store` 保存完整版本与 provenance。
- `REQ-PBA-005` 至 `REQ-PBA-015`：已实现。统一 action service、草稿、批次发布、三方合并、MCP 写工具和对象级审计均已接入；管理端工作区位于 `/admin/playbook`。
- `REQ-PBA-016`：已实现。统一搜索支持 `visibility=all|public`，管理员默认使用同版管理员投影，公共范围只使用公开投影。
- `REQ-PBA-017` 至 `REQ-PBA-019`：已实现。source 模式是默认值，legacy 只作迁移回退；静态站仍构建但不参与动态读取。管理端对象树、详情、预览与只读资源只读已采用版本（`current` 行），不存在已采用版本时返回 `unavailable` 而不是回退上游；公共预览取同版公开投影，管理员预览取同版管理员投影。`status` 返回 `adopted` 身份与最近一次显式检查派生的 `drift`，草稿按已采用快照的 hash 对账；已采用版本的解码结果按 provenance 在进程内复用。
- `REQ-PBA-020`：已实现。action service 接受 `signal`/`onProgress`，源库读取按 `revision`/`tree`/`files`/`parse` 阶段报告进度，并发读取共享一次 canonical 读取；`/api/admin/playbook/*` 以 `Accept: text/event-stream` 协商 SSE。只读浏览与草稿写入不再读取源库，因此阶段进度只随需要上游基线的 `publish` 出现。

## Verification

- 当前实现已覆盖 `VER-PBA-001` 至 `VER-PBA-020` 的代码与自动化测试；`bun run test`、`bun run check` 与 Playbook focused suites 通过。
- 现有静态站公开包、统一搜索和内容同步回归继续作为兼容基线，不能被源库迁移移除。

## Rollout Facts

- 首次迁移必须保留现有 catalog 内容可读，并把旧版本作为 previous；不得长期双读公开导出。
- 生产环境不使用镜像 seed；`PLAYBOOK_SEED_PATH` 只用于测试/开发 fixture，`legacy` 模式才允许公开导出回退。
- 已采用版本的 `source_snapshot` 使用单份文件正文编码：文本仅在其能还原原始字节时存 `text`，其余（含带 BOM 的文本与二进制）存 base64，对象只按路径引用文件；启动同步运行时会把旧版重复编码的行原地重写为当前编码。
- 静态站发布流程仍使用 `PLAYBOOK_SOURCE_TOKEN`，直到独立静态 pipeline 被移除。
- 管理内容同步页继续由集成主题拥有；本主题提供对象状态、批次和推送数据。
