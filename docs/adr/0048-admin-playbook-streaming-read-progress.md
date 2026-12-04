---
status: accepted
---

> ADR 0051 取消了这里「每个请求读取源库」的前提：只读 action 改为读已采用版本，阶段进度只随需要源库基线的写操作出现。ADR 0053 进一步移除发布时的源库基线读取：阶段进度改由 `publish`（`validate`/`project`/`switch`）与 `pull`（`revision`/`tree`/`files`/`parse`）产生，漂移检查由集成主题定义。SSE 传输、心跳、取消与响应头契约仍然有效。

# Admin Playbook reads stream progress instead of blocking

## Context

管理端 Playbook 的 action service 在每个请求内完成一次完整的源库读取：解析 ref、枚举 tree、逐个读取 blob、解析与校验。缓存绑定在单个 commit 上，因此冷启动、来源修订前进或缓存清空后的第一次访问都走全量读取；读取完成前 handler 没有任何可发送内容。第一字节前的耗时在冷启动时可达数十个虚拟网关空闲窗口，连接被中间层掐断，客户端只看到无信息量的网关错误，无法区分「仍在读取」和「真的失败」。热态同一请求约 0.5s（进程内按 commit 命中），所以改造不能增加热态等待。

公共搜索的 SSE 传输（[ADR 0027](./0027-sse-ai-search-transport.md)）已经验证了「先发首字节、心跳、取消」的模式，本决策把它扩展到管理端 Playbook 读取。

## Decision

- `PlaybookActionService` 的每个 action 接受可选的只读控制：`signal` 与 `onProgress`。action 与 HTTP 传输无关；MCP、脚本与测试仍可省略控制。
- `loadPlaybookSourceSnapshot` 在 `revision`、`tree`、`files`、`parse` 阶段报告进度。`files` 与 `parse` 携带已完成/总数；总数在 tree 读取后才知道，之前的阶段只报告阶段名。进度回调抛错不得破坏读取。
- transport 的 `resolveRevision`/`readTree`/`readBlob` 接受 `AbortSignal`，与既有的单请求 30s 超时合并。取消会终止进行中的 GitHub 请求，并把 AbortError 传播给调用方，而不是伪装成读取失败。
- 同一 commit 的并发读取合并为一次 canonical 读取（flight）：所有订阅者共享同一份进度；最后一个订阅者取消时才中止上游读取；读取结束即从 flight 表移除。
- 管理端 `/api/admin/playbook/*` 在请求声明 `Accept: text/event-stream` 时返回 SSE：立即发送 `progress`（`phase: revision`），每 2 秒发送注释心跳，读取完成后发送 `result`，失败发送带既有 action error code 的 `error`。响应头固定 `cache-control: no-store, no-transform` 与 `x-accel-buffering: no`，HTTP 状态固定 200，因为首字节在结果可知之前已经发出。
- 未声明 SSE 的调用者继续收到已有的 JSON 响应与状态码；管理端客户端同时消费两种形态，服务端不提供 `?stream=` 之类的旁路开关。
- 管理端工作区把阶段与已完成/总数显示为等待结构的一部分，不新增浮层通知。

## Consequences

中间代理在源库读取期间持续收到字节，冷启动不再以网关超时结束。读取失败与客户端取消都以结构化结果到达，取消会终止源库读取。`publish` 的 GitHub 写入阶段不在只读控制范围内；在读取阶段取消时，批次以失败状态落库，管理端收不到对应结果，这是为保留审计而接受的代价。并发冷请求不再各自重复全量读取，`done/total` 对所有订阅者一致。

代价是管理端新增一条 SSE 解析路径与一组响应头：一旦某个中间层整包缓冲 SSE，首字节保证就退化，所以部署时必须保持 `x-accel-buffering: no` 生效。SSE 错误事件的 HTTP 状态是 200，消费方必须读取事件体而不是依赖状态码。

## Rejected alternatives

- 只发心跳、不报告阶段：连接能存活，但无法区分「仍在读取」与「失败」，也无法给出读取量级。
- 无限延长网关超时：把应用层可观测性问题交给部署配置。
- 后台任务 + 轮询：慢读取仍是请求内的一次性工作，新增持久任务所有权与清理成本，且脚本调用者要迁移。
- 同时保留 `?stream=1` 查询开关：Accept 协商已覆盖脚本与浏览器两种调用者，多余开关只会制造第二套契约。
