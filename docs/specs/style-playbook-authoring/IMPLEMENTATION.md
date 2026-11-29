# Style Playbook 源库读写与双向同步 实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 事实。

## Current Status

- Implementation: 规范草案，尚未实现。当前 console 仍消费上游 `public/playbook/{manifest,catalog,search-documents}.json`；源库读取、公开投影、Playbook 版本存储、批次发布、MCP、管理员可见性搜索和迁移均待实现。
- Lifecycle: active
- Catalog note: 取代 [Style Playbook 集成](../style-playbook-integration/SPEC.md) 的动态来源部分；访客阅读、公开资源和内容同步视图仍由集成主题拥有。静态站仍随产品发布构建，但只作为公开导出的历史输入。

## Implementation Coverage

- `REQ-PBA-001` 至 `REQ-PBA-004`：未实现。现有 `src/lib/playbook/github-source.ts` 仍读取固定公开导出；尚无源库快照、公开投影和完整 Playbook 版本。
- `REQ-PBA-005` 至 `REQ-PBA-015`：未实现。当前只有只读 `browse` 管理接口，没有统一 action service、草稿、批次发布、三方合并、MCP 写工具或对象级审计。
- `REQ-PBA-016`：未实现。当前统一搜索只消费公开 Playbook 版本；尚无 `visibility=all|public`、私有对象索引或管理员默认全量范围。
- `REQ-PBA-017` 至 `REQ-PBA-019`：未实现。公开导出代码路径仍在运行时使用，`/admin/playbook` 尚未成为源文件工作区，迁移和视觉验收未开始。

## Verification

- 目前只有规范评审，没有产品级实现验证。
- 实现开始后，按 `VER-PBA-001` 至 `VER-PBA-019` 建立证据；至少覆盖源库读取、公开投影、批次发布、私有搜索、迁移和失败恢复。
- 现有静态站公开包、统一搜索和内容同步回归继续作为兼容基线，不能被源库迁移移除。

## Rollout Facts

- 首次迁移必须保留现有 catalog 内容可读，并把旧版本作为 previous；不得长期双读公开导出。
- 生产环境不使用镜像 seed；测试/开发 fixture 可以继续使用 `PLAYBOOK_SEED_PATH` 构造数据。
- 当前运行时仍使用 `PLAYBOOK_SEED_PATH`；源库首次读取接入后必须移除生产 seed 回退。
- 静态站发布流程仍使用 `PLAYBOOK_SOURCE_TOKEN`，直到独立静态 pipeline 被移除。
- 管理内容同步页继续由集成主题拥有；本主题提供对象状态、批次和推送数据。
