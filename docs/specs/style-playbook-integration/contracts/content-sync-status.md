# Content synchronization and RAG status

> 动态 Playbook 的 edition/采用语义由 [ADR 0053](../../../adr/0053-playbook-database-content-authority.md) 的投影代模型修订；本契约的 current/previous edition 读作投影代，`adopted` 为兼容别名。

Administrator HTTP and tRPC routes share the same status snapshot. Reading status and running ordinary searches never enqueue projection repair. Content collection counts adopted current parents, including local project records; public RAG coverage excludes local projects, drafts and revoked clipping visibility. Playbook resources and chapters belong to their public parent, and previous editions do not add to collection totals.

| HTTP route | Contract |
| --- | --- |
| `GET /api/admin/content-sync/status` | `source=all/blog/playbook`, existing modern search `type`, `edition=current/previous`; previous requires Playbook scope. Returns summary, sources, adopted edition, content and chunk coverage, tasks and independent search policy state. |
| `POST /api/admin/content-sync/rag/trigger` | JSON `{source,mode:repair/rebuild}`; returns HTTP 202 with `taskIds` and per-source results, including controlled configuration or active-task conflicts. Repair skips valid current targets; rebuild processes every selected target. |
| `GET /api/admin/content-sync/tasks` | `source=all/local/playbook/content-repo`, `kind=sync/rag`, nonnegative offset and limit 1–100; stable descending start-time/ID order, items and total. |
| `GET /api/admin/content-sync/tasks/:taskId` | One durable task identity, phase, target identity, total/processed/failed, cancellation and timestamps. |
| `POST /api/admin/content-sync/tasks/:taskId/cancel` | Cancels that task. Already terminal tasks remain terminal; adopted content cannot be undone. |

The administrator content-sync page uses `/api/admin/content-repo/{status,check,pull,push,...}` for 文章与闪念 and `/api/admin/playbook/{diff,pull,mirror/retry,status}` for 执念. `/api/admin/playbook/diff` is read-only object-level comparison against the configured remote snapshot and includes local/remote/base text and merge regions for changed objects that have comparable files; `files` is empty for `synced` objects, while objects deleted locally or present only on one side include their changed paths with the absent side as `null`. `/api/admin/playbook/pull` performs the object-level three-way merge and accepts an object scope (empty or omitted scope means all); `/api/admin/playbook/mirror/retry` retries pending or failed mirror batches without changing a published revision. UI display names are 「文章与闪念」 and 「执念」; technical identifiers remain `blog` / `playbook` for route and RAG/status scopes, while content-source status identifiers remain `local` / `playbook` and content-sync task sources include `local`, `playbook`, and `content-repo`. The child page `/admin/content-sync/:source/merge` selects the source from its path parameter (`blog` or `playbook`) and does not render source tabs; `/admin/content-merge` redirects to `/admin/content-sync/blog/merge`, and the legacy `/admin/content-sync/merge?source=blog|playbook` redirects to the matching path (other values fall back to `blog`). Merge actions are invoked from the child page: `/api/admin/content-repo/merge` for 文章与闪念 and `/api/admin/playbook/pull` for 执念.

Content and chunk coverage each partition into indexed, unindexed, outdated and failed. Parent content is indexed only when every expected chunk is valid; otherwise failed precedes outdated, then unindexed. Extra, orphaned, withdrawn and different-edition vectors do not add to totals. A row without verified configuration/input provenance is outdated, even if its vector is present. Empty coverage is null; unavailable configuration or snapshot produces null classification values with a reason, preserving the known target total. UI loading and request failure likewise never substitute zero.

Expected manifests identify scope, blog content watermarks, full adopted Playbook identity, input hash and chunk policy. Fingerprints cover provider URL, model, explicitly configured dimensions and chunk policy, excluding credentials. Without explicit dimensions the first validated return binds the configuration dimension persistently; later incompatible returns fail. Producers and modern RAG readers check this same provenance and vector length/finite values. `ragIncompleteSources` reports the selected scope's actual coverage even when literal keywords already fill topK.

Migration 0015 adds durable tasks, exactly-once source counters, manifests, target attempts and dimension bindings. Old vector tables and Playbook snapshots remain readable. Manifest completion and semantic repair happen after schema migration and are bounded/cancellable. Content adoption precedes semantic readiness; Playbook checkpoint and task ID reside in the atomic cache state. Completed content tasks count once in the same SQLite transaction as their terminal status; semantic jobs and log rows do not count. Tracking begins with these records, and earlier history is unknown.

Automatic checks, manual checks and startup recovery share source task identities. Equivalent active requests reuse identity; non-equivalent requests conflict with the in-flight task ID. Recovery resumes the original task ID and same retained Playbook identity, never a replacement edition. Cancelled jobs are not automatically restarted for the same manifest; explicit repair or a new target can enqueue work. Each vector/provenance write verifies live task ownership and cancellation, and commits atomically. Successful chunks survive cancellation and content remains searchable after provider failure.

Compatibility endpoints remain available. Legacy vector statistics describe blog parent coverage, carry explicit availability, and never infer dimensions as 1024. Legacy semantic search, enhanced parameters, modern ranking and keyword protection retain their existing scope and response shapes.

The cache commit fence has no asynchronous gap between its final cancellation check and atomic rename. A committed task-ID adoption checkpoint wins over a stale cancellation flag during recovery. Manifest target rows are filled in cancellable batches under the durable task, after saving the complete expected list. Each provider attempt resolves current credentials after admission; credential rotation does not change the projection fingerprint and removed credentials prevent another attempt.

Historical chunk status is matched by parent and chunk identity; never-indexed siblings remain unindexed. Unavailable per-target classifications are null with a reason. Late failure writes obey the same durable ownership/cancellation fence as successful writes. New content tasks retain their adoption base alongside the edition; recovery and the atomic commit fence reject a changed base. Recovery of a superseded content-adoption target fails without moving current backwards; cancelled local tasks retain their discovered total and remaining work.

来源任务 result 持久记录本地实际变化数及 Playbook 采用前后数量，无法还原的旧历史变化为 null；兼容接口保留 created、added 别名和 errors。本地等价请求复用同一运行 Promise/任务 ID，全部来源在复用本地后仍检查 Playbook。启动恢复先注册配置的本地源。重建的尝试所有权独立于已提交有效状态，失败和取消不撤销未变化的已有有效覆盖。

本地任务 target 保存完整原始变更清单，result 保存实际统计和游标；逐项内容变更、统计与游标在同一 SQLite 事务提交。全量清空与初始清单同事务提交，恢复不再重复清空或重扫，原任务只处理余项。新增/更新/跳过按数据库实际状态判断；无可靠逐项检查点的旧部分任务受控失败，不猜测重放。初始化、采集和文件读取失败持久记录为失败，无错误且无实际变化为 unchanged。兼容取消同步只取消 kind=sync，RAG 保持按任务 ID 取消。

任务执行使用持久 owner token、host/PID 和 30 秒租约，每 5 秒续约；同机已退出 PID 或过期租约可恢复，存活任务不被启动恢复抢占。恢复保留 taskId、目标与检查点并更换执行 token，所有内容/向量事务、进度和终态拒绝旧 token。启动与后续轮询共用恢复扫描；同来源多条中断任务不能遗留为无限 interrupted 状态，冲突任务受控终止。

Playbook 的最终同步 rename 与 adopted 阶段提交在同一个同步 SQLite 取消围栏中进行，检查持久取消、执行 token 与租约；文件采用 checkpoint 用于数据库提交中断后的前向恢复。本地全量同步先持久化清单并逐项写入，在所有项目成功且仍持有任务时才原子清理所属启用源的过期内容，取消或失败保留原有未处理内容与成功分块/内容。

兼容取消接口仍接受无参数请求：无活跃内容任务返回 idle，仅一个任务时精确取消该任务；同时存在两个内容来源任务时返回冲突并要求 taskId，不取消任何任务。传入 taskId 仅接受内容任务；RAG 使用既有任务级取消接口。终态取消是幂等只读，不修改 cancelRequested。

mode=rag 使用 NEAR、字段或布尔语法沿既有规则回退到 keyword 时，仍返回同范围覆盖不足元信息；完整覆盖时省略该不足字段。查询与状态读取均不启动投影补建，也不因报告覆盖而调用提供方。

管理页的覆盖统计必须读取选定数据库快照及其真实投影，不得用恒定空统计代替。`snapshot-unavailable` 仅表示选定快照缺失，`embedding-unconfigured` 表示向量配置不可用；未知原因显示覆盖状态暂不可用，不得转译为快照缺失。
