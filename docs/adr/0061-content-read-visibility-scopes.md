# 内容可见性由显式读取能力与能力前置决定

## Decision

PAT 的内容读取能力拆分为 `content.read_public` 与 `content.read_private`。`content.read_private` 允许读取草稿、未发布与已归档内容，并要求 `content.read_public` 作为前置；`content.write`、`content.publish` 与 `content.history` 要求 `content.read_private` 作为前置。PAT 创建与更新在后端拒绝缺少前置的组合，前端勾选依赖能力时自动补齐前置并阻止单独取消；工具运行时独立校验同一前置关系，数据不合规时 fail closed。列读取以 `includeDrafts` 与 `includeArchived` 分别控制，默认均为 `false`；未获授权时静默收窄，直接读取隐藏目标返回 `NOT_FOUND`。搜索的 `visibility: "all"`、标签聚合、Playbook 与评论目标可见性跟随 `content.read_private`；`revision.*` 同时要求 `content.history` 与 `content.read_private`。

旧 PAT 的 `content.read` 迁移为 `content.read_public`，不自动补发其他能力；缺少前置的既有令牌在管理员手动补齐前不能调用依赖能力，管理界面显示其缺项。

## Considered Options

- **保持读可见性只由身份决定**：PAT 永远只读公开集，草稿回读只能依赖 `content.history` 的修订记录；这与 PAT 已可创建、更新、发布草稿的写能力不对称。
- **用 `content.write` 隐含草稿读取**：不需要额外读取能力，但无法表达只读草稿的 Agent，也让发布与修订历史读取无法独立引用可见性前置。
- **新增单一非公开读取能力，不给公开读取设前置**：仅持非公开读取能力的调用者无法使用默认公开列表与搜索，产生空结果或额外特例。
- **后端自动补齐缺失前置**：令牌创建更省事，但在更新旧令牌或调用时静默扩大授权范围，无法显式审计授权变化。

## Consequences

- 所有非公开内容读取面只有一个门槛：`content.read_private`；编辑、发布与修订历史读取都以它为前置。
- 已分配 scope 的 PAT 若未补齐前置会被运行时拒绝；需要在管理界面修复，不能通过重签或隐式补全绕过。
- 新增内容读取能力时，能力表、PAT 界面校验、运行时校验与技能文档必须同步更新。
