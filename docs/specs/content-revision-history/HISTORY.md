# 内容修订历史 主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。单次任务流水账不放这里，规范正文仍以 `./SPEC.md` 为准。

## Lifecycle / Compatibility

- 新主题，生命周期 `active`。
- 与 [内容库与内容仓库双向同步](../content-git-sync/SPEC.md) 互补：仓库 Git 历史继续负责跨项目协作与提交级版本；本主题负责数据库内、按内容身份与操作记录的三十天修订历史。
- 与 [内部工具层与命令框](../internal-tool-layer/SPEC.md) 互补：新增 `content.history` 能力与 `revision.list` / `revision.get` 工具；MCP 内容变更的 `reason` 必填规则由本主题拥有。
- 与 [Style Playbook 内容库与投影](../style-playbook-authoring/SPEC.md) 互补：记录 Playbook 对象、草稿、批次、拉取与回滚的修订，不改变草稿、批次、投影代或镜像语义。
- 与 [内容文件记录与固定引用](../content-file-records/SPEC.md) 互补：文件记录、固定引用、字节存储与文件回收由该主题拥有；本主题只保存媒体清单快照、登记修订根，并把未过期修订引用交给文件回收。
- 不取代 [Remote MCP 访问](../remote-mcp/SPEC.md)：传输、认证、会话与 Origin 合同保持不变。

## Replacements / Background

- 起因：MCP 与后台都能修改内容，工具审计按 REQ-ITL-012 只保存输入摘要，无法回答“改成了什么”；内容仓库的 Git 提交是跨项目协作层，提交粒度与及时性不足以覆盖 Agent 误改。数据库内的内容修订历史提供即时、细粒度、可恢复参考的记录。
- 方向决定：每条修订保存变更前状态；`create` 与 `create_draft` 保存创建后状态，`delete` 保存删除前状态。这样即使内容长期未变更，第一次误改也能恢复旧正文。
- 范围决定：文章、Memo、项目与 Playbook 对象统一记录；评论、配置、媒体与标签不进入本主题；媒体只存清单项与 sha256，不存字节。
- 2026-12-14：不可变文件记录与固定引用（PR #623）合入，修订历史的媒体假设随之切换。此前按“先只存 path + sha、未来再做媒体版本”设计；现在内容保存时已把媒体清单固定到 sha256，`content_files` 不可变、`content_file_refs` 由清单派生。修订历史不再需要前向兼容条款，改为保存清单快照并写 `content_revision_files` 回收根。
- 媒体决定更新：Memo 附件改为唯一文件名后，同名覆盖不再改变已有内容；修订按固定 sha 解析，缺失才标记不可用。修订历史仍不保存字节，文件回收由文件主题负责。
- 原因决定：MCP 内容变更必须提供 `reason`，其他入口可选；原因只进入修订行，不进入工具审计。
- 只读决定：v1 不提供删除、恢复或回滚接口；管理员手动复制快照完成恢复。
- 术语变更：`内容修订`、`内容修订历史`、`更改原因` 已加入 [术语表](../../../GLOSSARY.md)。
- 2026-12-14 设计收敛：修订根表只记 `sha256`，路径与角色留在 payload；Playbook 序列化 payload 超 256 KiB 落为不可变文件记录，其摘要同样登记为修订根；内容指纹沿用术语表既有定义，不复用 `posts.contentHash`；`reason` 保持单一 schema、执行期按 surface 校验；后台详情可把快照预填为未保存草稿；上线不回填基线修订。`文件记录`、`内容媒体清单`、`固定引用`、`修订根`、`保留类` 已补进术语表。
- 2026-12-15 详情视图收敛：修订详情改为独立路由，页面只渲染侧栏选中的单个文件；文件选择复用应用壳侧栏，导航与文件树双模式，与内容差异与合并页一致，不再使用文件下拉框。
- 2026-12-15 评审加固：超阈值 payload 的 blob 描述附文件摘要列表，修订根重建不再需要读 blob；首次进入内容库的 Playbook 对象记 `create`；创建类修订的变更前视为空；`reason` 在修订写入处再校验一次；回收命令新增 `--rebuild-roots`。
- 2026-12-16 评审加固：`create_draft` 明确归入变更后快照，避免与通用规则冲突；未固定 `sha256` 的媒体条目标记为不可用，删去按路径回退的许可；原因改为“任何 surface 提供的非空值都保存，仅省略时存 null”；每日活动计数写明支持 `domain` 与 `actorKind` 过滤及闭区间窗口。
- 2026-12-16 评审加固：变更后状态改为按链查找，草稿保存不会被随后发布批次的变更前状态遮盖；`withdraw` 的变更后状态为空；每日活动计数改由调用方 `offsetMinutes` 决定切日时区，日历高亮与点击窗口同区。
- 2026-12-16 评审加固：修订载入编辑器时一并带上非结构化的作者元数据，`post.create` 接受可选的 `metadata` 并剔除派生键，避免附件清单在“载入历史快照后另存为新草稿”时丢失。
- 2026-12-16 评审加固：变更后状态按链读各自的存储（已发布修订不再回落到 pending 草稿）；工具层补回 actor 类型导入并把测试改用真实 surface；`/content-history/days` 缺参返回 400；后台日期搜索拒绝小数时间戳，清除筛选同时取消 slug 防抖；写入守卫拒绝内容表别名导入。

## Related Changes

- PR #623 `feat(content): add immutable file records and pinned media refs` 合入文件记录与固定引用；本主题据此同步 `REQ-CRH-005`、`REQ-CRH-014` 与对应验证条目。

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
- `../../adr/0057-content-revision-history-in-database.md`
- `../../adr/0058-immutable-file-records-and-derived-reference-index.md`
