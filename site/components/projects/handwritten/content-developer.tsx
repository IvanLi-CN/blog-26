import type { HandwrittenProjectContent } from "./types";

export const tavilyHikariContent: HandwrittenProjectContent = {
  title: "Tavily Hikari",
  subtitle: "MCP、HTTP 与 CLI，以及“控制面与数据面分开”",
  sections: [
    {
      id: "tavily-流量的代理边界",
      title: "Tavily 流量的代理边界",
      paragraphs: [
        <>
          Tavily Hikari 是一个面向 Tavily 流量的 Rust + Axum 代理层，同时提供 MCP、HTTP API 与{" "}
          <span className="hand-mono">tvly-hikari</span> CLI 三个接入面。它把 MCP 请求、HTTP API
          客户端和 CLI 调用放进同一条可观测的代理链路，让调用方只需要持有 Hikari access
          token，而不必直接接触上游 Key。
        </>,
        <>
          <span className="hand-mono">tvly-hikari</span> 是官方{" "}
          <span className="hand-mono">tvly</span> 的薄 wrapper：它把 Base URL 指向{" "}
          <span className="hand-mono">/api/tavily</span>，注入 Hikari token，因此 CLI 与 HTTP API
          共用同一条数据路径和审计边界。
        </>,
        <>
          后端使用 Rust + Axum + SQLx + Tokio；PostgreSQL 18 保存 Key 状态、审计日志和配额，React +
          Vite 控制台展示 Key
          健康、请求与运维状态。代理边界同时承担密钥调度、访问配额、匿名透传和请求审计。
        </>,
      ],
      facts: [
        "运行方式 · 自部署 Tavily 代理",
        "主要对象 · MCP / HTTP / CLI 流量",
        "关注重点 · Key 池与高匿边界",
      ],
    },
    {
      id: "key-池与高匿边界",
      title: "Key 池与高匿边界",
      accents: [
        {
          kind: "marginNote",
          position: "before",
          content: "调用方只拿 Hikari token；真实 Tavily Key 只在管理员边界内。",
        },
      ],
      sticky: {
        title: "调用方只拿 Hikari token",
        body: "真实 Tavily Key 只在管理员边界内；每个 Key 对外只有 4 位短 ID。",
      },
      paragraphs: [
        <>
          PostgreSQL 记录每个 Key
          的最近使用时间，并为访问令牌维护短期“home”亲和关系。亲和有效时，同一个 token
          优先命中同一把 Key；亲和过期或 Key 被耗尽、禁用后，再通过全局最久未使用策略在健康 Key
          间重新分配。收到 432 时，Key 被标记为 <span className="hand-mono">exhausted</span>
          ，直到下一个 UTC 月初或管理员恢复。
        </>,
        <>
          高匿模式按上游路径维护严格头部白名单。Tavily HTTP 与 Rebalance MCP HTTP 默认丢弃客户端
          User-Agent、Origin、Referer、Cookie、Forwarded 和任意未知{" "}
          <span className="hand-mono">x-*</span>；Control MCP 也只发送管理员显式配置的
          User-Agent。项目标识 <span className="hand-mono">X-Project-ID</span> 支持{" "}
          <span className="hand-mono">passthrough</span>、<span className="hand-mono">fixed</span>{" "}
          与默认的 <span className="hand-mono">accessToken</span> 三种策略。
        </>,
      ],
      principles: [
        "真实 Key 只在管理员边界，对外只有 4 位短 ID",
        "432 自动标记 exhausted，月初或管理员恢复",
        "不同上游路径使用各自的最小头部白名单",
        "X-Project-ID 由系统策略决定，不默认原样上送",
        "request_logs 记录透传与丢弃的字段名，不记录密钥",
        "PostgreSQL 18 保存 Key、审计与配额",
      ],
    },
    {
      id: "控制面与数据面分开",
      title: "控制面与数据面分开",
      accents: [
        {
          kind: "annotation",
          position: "afterDiagram",
          content: "Caddy 保留路由；control 短暂不可用不会带走数据面。",
        },
      ],
      diagram: {
        light: "/projects/diagrams/tavily-hikari-handwritten-light.svg?v=5",
        dark: "/projects/diagrams/tavily-hikari-handwritten-dark.svg?v=5",
        mobileLight: "/projects/diagrams/tavily-hikari-handwritten-mobile-light.svg?v=5",
        mobileDark: "/projects/diagrams/tavily-hikari-handwritten-mobile-dark.svg?v=5",
        alt: "Tavily Hikari 手绘架构",
        width: 1000,
        height: 570,
        caption: (
          <>
            数据面：Client 经 Caddy 边缘进入版本化 Rust 核心池，再访问 Tavily
            上游；核心把用量与审计先写入本地 spool，并写入 PostgreSQL。控制面管理 Key、审计、SPA
            与调度器，通过 Docker socket proxy 创建核心容器，通过 Caddy Unix socket 加载加权路由。
          </>
        ),
      },
      paragraphs: [
        <>
          Split Compose 只常驻 control、socket-proxy 与 Caddy，没有常驻 core 服务。control 通过受限
          Docker socket proxy 按版本创建核心容器，为每个实例分配固定的{" "}
          <span className="hand-mono">hikari-edge</span> 地址，再通过 Caddy admin Unix socket
          原子加载加权数据路由。Caddy 只绑定宿主 loopback，core 不发布宿主端口，也不加入 Docker
          管理网络。
        </>,
        <>
          core 处理 <span className="hand-mono">/mcp</span> 与{" "}
          <span className="hand-mono">/api/tavily/*</span>；control 负责管理 API、SPA、调度器与
          fleet。PostgreSQL 18 使用 <span className="hand-mono">core</span> 与{" "}
          <span className="hand-mono">observability</span> 两个
          schema。核心实例各自挂载独立状态目录，用量与审计先写本地 spool；drain 要求{" "}
          <span className="hand-mono">inflight</span>、
          <span className="hand-mono">active_streams</span> 归零且{" "}
          <span className="hand-mono">spool.unacked_events</span> 清零后才 retire。
        </>,
        <>
          Caddy 以 <span className="hand-mono">--resume</span> 启动并保留持久化 autosave，因此
          control 短暂不可用不会带走数据路由；control 恢复后继续对账容器、加权路由与 spool。
        </>,
      ],
    },
    {
      id: "结算审计与运维",
      title: "结算、审计与运维",
      paragraphs: [
        <>
          在 <span className="hand-mono">accessToken</span> 模式下，系统按业务时区把一天切成{" "}
          <span className="hand-mono">00-11</span>、<span className="hand-mono">11-22</span>、
          <span className="hand-mono">22-24</span> 三段。完整窗口结束后，control 主动轮询未终态
          Research，再按上游 <span className="hand-mono">/usage</span>{" "}
          做一次多退少补，并把带符号的配额调整写回原窗口。对账 429 只冷却对应 Key，不影响正常请求。
        </>,
        <>
          <span className="hand-mono">request_logs</span> 保留
          method、path、query、状态码、错误信息，以及 forwarded / dropped
          头部字段名。管理员系统状态页展示 configured / effective 策略、门禁、结算队列、当日覆盖与每
          Key 冷却诊断。用户控制台走 <span className="hand-mono">/console</span> 与{" "}
          <span className="hand-mono">/admin/*</span> 路径；公开与管理员 PWA
          使用不同安装身份，离线只缓存壳，实时数据与写操作仍然要求网络。
        </>,
      ],
      sequence: [
        "window close（00-11 / 11-22 / 22-24）",
        "Research 收口",
        "upstream /usage 对账",
        "signed quota adjustment",
        "每个完整窗口只结算一次",
      ],
      failures: [
        {
          label: "上游返回 432",
          body: "对应 Key 标记 exhausted，调度器暂时跳过；月初或管理员恢复后重新参与。",
        },
        {
          label: "对账请求返回 429",
          body: "只冷却对应 Key，正常请求路径继续。",
        },
        {
          label: "control 短暂不可用",
          body: "Caddy 使用持久化 autosave 保留数据路由；control 恢复后继续对账。",
        },
        {
          label: "spool 未清零",
          body: "实例不进入 retire；保留状态目录，等证据齐了再继续。",
        },
      ],
      redNote: "控制面不可用不等于数据面不可用 —— Caddy 保留路由，核心继续服务。",
    },
    {
      id: "不把-key-交给调用方",
      title: "不把 Key 交给调用方",
      paragraphs: [
        <>
          Tavily Hikari 不把真实 Tavily Key 分发给调用方，也不让 core 容器挂载 Docker
          socket、发布宿主端口，或把控制台暴露成匿名入口。客户端 UA
          与未知请求头默认不透传，高匿模式依赖严格白名单，而不是“未知头默认透传”。
        </>,
        <>
          代价是 control / core 拆分、Caddy 加权路由、Docker socket proxy 与 fleet
          生命周期都增加了部署和排障成本；PostgreSQL 成为唯一数据层，split
          部署还必须固定镜像版本并管理每个 core 的状态目录。安全边界上，真实 Key
          只在管理员接口可见，对外使用 4 位短 ID；Caddy 只监听 loopback，fleet token 只由 control
          持有，core 只拿到与 control 共享的内部 bearer。
        </>,
      ],
      boundary: {
        no: [
          "不把真实 Tavily Key 分发给调用方",
          "不让 core 容器挂载 Docker socket",
          "不让 core 发布宿主端口",
          "不默认透传客户端 UA 与未知请求头",
          "不把控制台暴露为匿名入口",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：control / core 拆分、Caddy 加权路由、Docker socket proxy 与 fleet
            生命周期都增加了部署和排障成本；PostgreSQL 成为唯一数据层，split
            部署还必须固定镜像版本并管理每个 core 的状态目录。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：真实 Key 只在管理员接口可见，对外使用 4 位短 ID；Caddy 只监听 loopback，core
            不发布宿主端口也不接触 Docker socket；fleet token 只由 control 持有，core 只拿到与
            control 共享的内部 bearer。高匿模式依赖严格头部白名单，而不是“未知头默认透传”。
          </>
        ),
      },
    },
  ],
};

export const octoRillContent: HandwrittenProjectContent = {
  title: "OctoRill",
  subtitle: "Release、日报，以及“先判断再回 GitHub”",
  sections: [
    {
      id: "关心项目的-release-与活动工作区",
      title: "关心项目的 Release 与活动工作区",
      accents: [
        {
          kind: "footnote",
          position: "after",
          content: "列表和日报受关注范围影响；Release 详情按稳定 release_id 读取。",
        },
      ],
      paragraphs: [
        <>
          OctoRill
          面向需要持续关注一批项目的个人用户。它先回答“我关心的项目最近发布了什么、有哪些活动”，再把关心仓库的
          Release、获星与关注、按本地自然日生成的日报和 Inbox 入口收束成一个阅读工作区。
        </>,
        <>
          它不是另一个完整 GitHub 客户端。评论、合并、通知已读等完整交互仍然回到 GitHub；OctoRill
          只负责把关心项目的变化整理成可判断的阅读路径。
        </>,
      ],
      facts: [
        "运行方式 · 自部署工作台",
        "主要对象 · Release / 社交 / 日报 / Inbox",
        "关注重点 · 阅读与判断",
      ],
    },
    {
      id: "阅读路径优先",
      title: "阅读路径优先",
      sticky: {
        title: "不做第二个 GitHub",
        body: "OctoRill 只负责把变化整理成可判断的阅读路径；评论、合并和通知处理仍然回到 GitHub。",
      },
      paragraphs: [
        <>
          Release 是主阅读对象，提供 <span className="hand-mono">原文</span> 与{" "}
          <span className="hand-mono">润色</span> 两个阅读层。润色基于发布说明、PR
          或代码差异整理实际变化、影响与必要操作，原文始终是最终核对入口。
        </>,
        <>
          日报按用户时区解释“昨天”自然日，窗口固定为本地{" "}
          <span className="hand-mono">00:00 → 次日 00:00</span>；自动出报默认{" "}
          <span className="hand-mono">06:00</span>，由管理员统一配置。结构固定为“项目更新 +
          获星与关注”，没有社交数据时不输出空占位。
        </>,
      ],
      principles: [
        "围绕关心的项目组织 Release 与活动",
        "GitHub 是 Release、通知和社交活动的事实来源",
        "先判断哪些变化值得跟进，再回 GitHub 操作",
        "Release 只保留原文与润色两个阅读层",
        "日报按本地自然日 00:00–24:00 汇总",
        "详情按稳定 release_id 读取",
        "阅读路径与后台运维配置分开",
      ],
    },
    {
      id: "聚合与生成",
      title: "聚合与生成",
      flow: ["React / TanStack Router", "Rust / Axum", "GitHub API", "SQLite 缓存", "AI provider"],
      paragraphs: [
        <>
          OctoRill 由 Rust/Axum 后端和 React + Vite + TanStack Router
          前端组成。浏览器只负责页面状态与交互，GitHub、LinuxDO 与 AI provider
          都由后端访问；所有业务数据通过后端 API 进入页面。
        </>,
        <>
          后端负责会话、GitHub / LinuxDO OAuth、Passkey、GitHub
          同步与派生视图、内容处理（只服务润色）、日报生成、管理员运行时配置和静态资源托管。SQLite
          保存本地缓存、会话与派生数据，不是最终事实源；可选的 Prometheus/OpenMetrics exporter
          默认关闭。
        </>,
        <>
          <span className="hand-mono">全部</span> 还会混排 GitHub Discussions
          Announcements；公告同样支持原文 / 润色，并在站内打开 discussion 详情。
        </>,
      ],
    },
    {
      id: "任务与运行面",
      title: "任务与运行面",
      accents: [
        {
          kind: "ledger",
          position: "after",
          items: ["项目更新", "获星与关注", "→", "日报"],
        },
      ],
      paragraphs: [
        <>
          Dashboard 有 6 个主标签：全部、发布、加星、关注、日报、收件箱。{" "}
          <span className="hand-mono">/focus/*</span>{" "}
          按仓库、组织、个人仓库或关注仓库收窄信息流，但不消费全局日报；{" "}
          <span className="hand-mono">/demo/</span> 是 mock-only 页面验收面。
        </>,
        <>
          管理员看到 Admin Panel（用户管理）和 Admin Jobs（同步、润色批次 / 请求 / worker、LLM
          调用与运行时状态）。内容处理 worker 数量、LLM
          并发与输入上限、全局日报出报时间由后台运行时配置管理。连续 30
          天不活跃的账号会暂停，并保留自助状态与恢复流程。
        </>,
      ],
      failures: [
        {
          label: "GitHub API 限流",
          body: "同步任务保留状态与诊断，管理员可以在任务中心检查调度与失败原因。",
        },
        {
          label: "AI provider 不可用",
          body: "润色与日报进入失败或取消状态，原文和 Release 事实仍然可读；自动轮询不会无脑重试 error。",
        },
        {
          label: "关注范围变化",
          body: "详情按稳定 Release 身份读取，不因关注范围变化丢失上下文。",
        },
      ],
      redNote: "AI 只做润色与日报 —— Release 事实仍回原文核对。",
    },
    {
      id: "不接管-github-的部分",
      title: "不接管 GitHub 的部分",
      paragraphs: [
        <>
          OctoRill 不做完整 GitHub 客户端，也不在站内承接评论、合并或通知已读；SQLite
          只保存缓存、会话和派生数据，不替代 GitHub 作为事实源。生成内容只用于阅读，不当作 Release
          事实。
        </>,
        <>
          代价是阅读体验依赖 GitHub API、AI provider
          和后台调度；外部服务的限流、延迟和失败都会影响润色与日报的时效。身份上，GitHub OAuth
          负责登录与首次绑定，Passkey 是补充登录方式，LinuxDO 是可选绑定来源；GitHub PAT 只用于
          Release feedback 写操作。管理员页面与普通阅读路径分开。
        </>,
      ],
      boundary: {
        no: [
          "不做完整 GitHub 客户端",
          "不做评论、合并或通知已读",
          "不把 SQLite 当作事实源",
          "不把生成内容当作 Release 事实",
          "不在普通阅读路径里堆运维配置",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：阅读体验依赖 GitHub API、AI provider
            和后台调度；外部服务的限流、延迟和失败都会影响润色与日报的时效。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：GitHub OAuth 负责登录与首次绑定，Passkey 是补充登录方式，LinuxDO
            是可选绑定来源；GitHub PAT 只用于 Release feedback
            写操作。管理员页面与普通阅读路径分开，SQLite 只保存缓存、会话和派生数据。
          </>
        ),
      },
    },
  ],
};
