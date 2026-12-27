# Style Playbook 内容库与投影 主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。
>
> 本文件记录 ADR 0047 时代的源库写权威实现历史；该模型已由 [ADR 0053](../../adr/0053-playbook-database-content-authority.md) 取代，现行契约见 [SPEC.md](./SPEC.md)。

## Lifecycle / Compatibility

- 新主题，接管 [Style Playbook 集成](../style-playbook-integration/SPEC.md) 中的动态来源、公开投影、Playbook 版本和写回部分；访客阅读、公开资源和内容同步视图仍由集成主题拥有。
- [ADR 0030](../../adr/0030-github-source-and-database-playbook-snapshots.md) 由 [ADR 0047](../../adr/0047-source-library-playbook-authoring.md) 取代，ADR 0047 又由 [ADR 0053](../../adr/0053-playbook-database-content-authority.md) 取代；下文描述的源库读取、current/previous 版本与发布批次属于 0047 时代历史，现行模型以 ADR 0053 与本主题 SPEC 为准。
- [ADR 0051](../../adr/0051-adopted-version-admin-reads.md) 取代 [ADR 0048](../../adr/0048-admin-playbook-streaming-read-progress.md) 中「每个请求读取源库」的前提；SSE 传输、心跳与取消契约继续有效。
- 静态站已废弃但仍随产品发布构建；静态站使用上游公开导出，动态 console 使用源库快照生成的公开投影。两者不是同一读模型。

## Replacements / Background

- 公开导出是上游导出器生成的 catalog/search 文件，经过可见性过滤、内部字段剔除和章节派生，不能反推原始 Markdown。博客继续维护解析、可见性过滤、派生字段、隐私校验和搜索投影，公开边界责任从上游 exporter 转移到博客。
- 公开投影是动态 console 的公开读模型，不是静态站产物；它承担公开目录/正文/资源、搜索文档、公开 RAG、确定性 hash 和版本缓存。
- Playbook 版本保存完整源库快照与公开投影：公共面只读取公开投影，管理员查询可读取同版完整快照。私有内容变化可以推进版本，但公开投影保持不变。
- 写回通过 Git Data API 直接提交到配置分支，不创建 PR。一个发布批次可包含多个内容对象及其资源，同一批次在一个 commit 中全有或全无；`move` 是单个对象的原子多文件提交。
- 管理员统一搜索默认 `visibility=all`，非管理员强制 `visibility=public`；`public` 可用于模拟非管理员结果。可见性进入缓存身份与响应元信息。私有命中没有公开路由，因此定位到 `/admin/playbook?key=<kind>:<slug>`；公开命中仍使用 `/playbook/...`。
- 管理端只读接口（对象树、详情、预览、只读资源、`status`）只读已采用版本；草稿创建、修改、删除、移动与资源读写以已采用版本为基线，上游读取只发生在 `publish` 的发布前校验与内容同步检查。`status` 的 `adopted`/`drift` 由数据库行与最近一次同步任务派生，不触发上游读取；草稿按已采用快照对账。
- 源库读取对网络错误、429/5xx 与限流做有限重试（默认 3 次，遵守 `retry-after`，单次等待上限 8s），失败消息携带底层传输原因与限流重置时间；持续失败仍保留已采用版本。
- 已采用版本的 `source_snapshot` 使用单份文件正文编码；旧编码继续可解码，同步运行时启动时原地重写（重写前验证可重新解码），解码结果按版本身份在进程内缓存。回滚到上一版本无法读取 v2 行，需要重新同步或保留旧编码兼容。
- 旧 `/api/admin/playbook` 只读 browse 接口及其 tRPC 路由已移除，管理员统一使用 `/api/admin/playbook/objects|publish|status` 与 `/admin/playbook` 工作区。
- 生产运行时不再使用镜像 seed 作为回退；没有 current 时等待源库读取。测试/开发 fixture 仍可使用 seed 构造数据。
- 对象级上游生成物（Topic tag report、项目 fingerprint）不进入公开投影；需要它们时随完整源库快照读取，博客不在请求路径按对象身份单独读取。
- 管理端 Playbook 读取不再以网关超时结束：声明 `Accept: text/event-stream` 的请求先收到 `progress`（`revision`）与心跳，需要源库读取的 `publish` 继续报告阶段，最后收到 `result` 或结构化 `error`；同一 commit 的并发读取合并为一次，最后一个客户端取消后停止。未声明 SSE 的调用者保持原 JSON 响应。
- Topic 标题以正文 H1 的纯文本化结果为准；frontmatter 中未定义的字段不参与标题、身份、关系或发布校验。项目正文 `## Taxonomy` MUST NOT 声明标签；项目标签只来自记录 `insights.tags`，正文标签行不参与派生、Topic 引用或删除阻塞。

## Related Changes

- None. Record PR, commit, review, and compatibility references here; do not add task history to `SPEC.md`.

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
- [ADR 0047（历史）](../../adr/0047-source-library-playbook-authoring.md)
- [ADR 0053](../../adr/0053-playbook-database-content-authority.md)
- [GLOSSARY.md](../../../GLOSSARY.md)
