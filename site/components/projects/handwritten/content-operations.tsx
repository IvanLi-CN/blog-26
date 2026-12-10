import type { HandwrittenProjectContent } from "./types";

export const dockrevContent: HandwrittenProjectContent = {
  title: "Dockrev",
  subtitle: "发现、检查，以及“写操作先 dry-run”",
  sections: [
    {
      id: "容器更新的发现与执行",
      title: "容器更新的发现与执行",
      paragraphs: [
        <>
          Dockrev 面向 Docker/Compose 自托管环境的更新与运维工作台，从实际容器、Compose
          标签和配置文件发现 stack 与 service。用户可以先查看 active、stopped、invalid、archived
          状态，再执行版本检查、dry-run、更新、日志观察和备份恢复。
        </>,
        <>
          每个动作都进入带状态、事件和日志的 Queue。版本、digest、healthcheck、Compose 边界和
          webhook/Telegram/Email/Web Push 通知共同组成一条可回看的维护路径。
        </>,
      ],
      facts: [
        "运行方式 · Docker/Compose 工作台",
        "主要对象 · stack 与 service",
        "关注重点 · 检查、执行与回滚",
      ],
    },
    {
      id: "发现检查执行分开",
      title: "发现、检查、执行分开",
      accents: [
        {
          kind: "commitLine",
          position: "after",
          items: ["发现", "检查", "dry-run", "执行"],
        },
      ],
      sticky: {
        title: "写操作先 dry-run",
        body: "真正写入之前先验证目标版本和部署条件；确认后再按 service、stack 或 all 的作用域创建 update job。",
      },
      paragraphs: [
        <>
          发现结果来自实际 Docker 环境，能够反映手动操作、重启和迁移后的状态。保存的 Compose
          文件全部可读且可解析时，项目可以进入 stopped
          状态并继续出现在列表中；全部文件都不存在时才会自动归档；部分缺失、权限错误或解析失败则保持为
          invalid。
        </>,
        <>
          检查阶段比较当前镜像、候选版本和 digest。floating
          tag、多架构镜像和暂时无法解析的版本保留快照状态，直到证据足够或任务失败。执行阶段只消费已确认的目标，并将
          Compose 命令、healthcheck、日志和备份恢复结果写入 Queue。
        </>,
      ],
      principles: [
        "从实际 Docker 环境发现 stack 与 service",
        "状态区分 active、stopped、invalid、archived",
        "检查只消费已确认的目标",
        "写操作先 dry-run，再创建 update job",
        "每个动作都有状态、事件和日志",
      ],
    },
    {
      id: "一次更新怎么走",
      title: "一次更新怎么走",
      flow: [
        "Docker / Compose",
        "Discovery",
        "Check",
        "Dry-run",
        "Update job",
        "Healthcheck / 回滚",
      ],
      paragraphs: [
        <>
          使用路径从 Overview 或 Services 发起 discovery，再对服务执行
          check，获取当前镜像与候选版本的关系。真正写入之前，Service Detail 可以先运行
          dry-run，验证目标版本和部署条件；确认后再按 service、stack 或 all 的作用域创建 update
          job。
        </>,
        <>
          更新前，Dockrev 检查目标 Compose 环境并记录更新目标。自动更新生成的 image-only override
          会持久化保存，保留实际使用的镜像记录。Compose V2 启动使用{" "}
          <span className="hand-mono">--pull never --no-recreate</span>
          ，服务级启动不拉起依赖；Compose V1、版本探测失败或关键路径不可用时，写操作被拒绝。
        </>,
      ],
    },
    {
      id: "queue-与外部集成",
      title: "Queue 与外部集成",
      accents: [
        {
          kind: "footnote",
          position: "after",
          content: "普通 recreate 仍可能中断服务；有 Traefik 路由的生产服务要自己设计切换策略。",
        },
      ],
      paragraphs: [
        <>
          每一步都进入 Queue，任务拥有独立状态、日志和事件流。前端可以观察检查、拉取、Compose
          执行和收尾；floating tag 和多架构镜像的版本显示结合 digest 与异步快照。
        </>,
        <>
          对外集成围绕任务触发和结果通知展开：外部系统可以通过带 secret 的 webhook 触发
          check/update，GHCR package webhook 会优先定位受影响的服务，无法精确定位时才退回
          discovery。检查结果还可以发送到 Webhook、Telegram、Email 或 Web Push。
        </>,
      ],
      failures: [
        {
          label: "Compose 文件部分缺失或解析失败",
          body: "保持 invalid，并把原因留给运维者处理。",
        },
        {
          label: "Compose V1 或版本探测失败",
          body: "拒绝写操作，不用不支持的路径尝试更新。",
        },
        {
          label: "更新失败",
          body: "进入备份恢复或回滚路径，任务状态和日志保留。",
        },
        {
          label: "通知或 webhook 失败",
          body: "保留鉴权、去重和失败状态，不把投递失败当成更新失败。",
        },
      ],
      redNote: "普通 recreate 仍可能中断服务 —— 有 Traefik 路由的生产服务要自己设计切换策略。",
    },
    {
      id: "不承诺普通-recreate-零中断",
      title: "不承诺普通 recreate 零中断",
      paragraphs: [
        <>
          Dockrev 不做 Compose 之外的容器编排，不承诺普通 recreate 零中断，也不替运维者设计 Traefik
          切换；Compose V1 或关键路径不可用时不执行写操作， self-upgrade 也不交给普通服务更新。
        </>,
        <>
          代价是普通 recreate 仍可能中断服务；Compose 文件、healthcheck
          和外部入口的边界需要运维者自己维护。Dockrev 自身通过独立的 Supervisor 控制台执行
          apply、状态观察和 rollback。webhook 使用 secret 触发；生产环境由 Dockrev
          自己划分匿名健康接口与受保护业务面；API、内嵌 Web UI、Supervisor
          和外部入口可以按部署拓扑分别配置。
        </>,
      ],
      boundary: {
        no: [
          "不做 Compose 之外的容器编排",
          "不承诺普通 recreate 零中断",
          "不替运维者设计 Traefik 切换",
          "不在 Compose V1 或关键路径不可用时执行写操作",
          "不把 self-upgrade 交给普通服务更新",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：普通 recreate 仍可能中断服务；Compose 文件、healthcheck
            和外部入口的边界需要运维者自己维护。Dockrev 自身通过独立的 Supervisor 控制台执行
            apply、状态观察和 rollback。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：webhook 使用 secret 触发；生产环境由 Dockrev
            自己划分匿名健康接口与受保护业务面；API、内嵌 Web UI、Supervisor
            和外部入口可以按部署拓扑分别配置。
          </>
        ),
      },
    },
  ],
};

export const oidruneContent: HandwrittenProjectContent = {
  title: "Oidrune",
  subtitle: "OIDC、队列，以及“调用方不持有 Telegram 凭据”",
  sections: [
    {
      id: "github-actions-通知的可信入口",
      title: "GitHub Actions 通知的可信入口",
      paragraphs: [
        <>
          Oidrune 是一个部署在 Cloudflare 上的 GitHub Actions 通知网关。由 Oidrune 反向与 GitHub
          验证调用方是否可信，大幅度简化新项目集成 Telegram 通知的配置，可实现零配置增加项目。
        </>,
        <>
          接入仓库只需调用固定版本的可复用 workflow，并授予 GitHub OIDC 所需的{" "}
          <span className="hand-mono">id-token: write</span>{" "}
          权限，就能将结构化通知异步投递到由运营者控制的一个 Telegram 私聊、群组或频道。
        </>,
      ],
      facts: [
        "运行方式 · Cloudflare Worker",
        "主要对象 · GitHub Actions 通知",
        "关注重点 · OIDC 信任与投递",
      ],
    },
    {
      id: "用-github-oidc-建立信任",
      title: "用 GitHub OIDC 建立信任",
      accents: [
        {
          kind: "marginNote",
          position: "before",
          content: "调用仓库不持有 Telegram token、webhook secret 或 Oidrune 凭据。",
        },
      ],
      sticky: {
        title: "信任来自 GitHub OIDC",
        body: "调用方不需要共享 Telegram token、webhook secret 或 Oidrune 凭据；入口只接受 GitHub 签名的 OIDC token。",
      },
      paragraphs: [
        <>
          公共入口只接受 GitHub 签名的 OIDC token，并根据获批的 owner 或 repository
          进行校验。入口还结合可信 workflow release SHA 和 GitHub-hosted runner
          约束通知来源，把调用方的信任边界收窄到可审计的工作流身份。
        </>,
        <>
          公共协议入口保持在 <span className="hand-mono">/v1/events/workflow-completed</span>。
          Cloudflare Access 只保护 <span className="hand-mono">/console*</span> 与{" "}
          <span className="hand-mono">/api/admin*</span>
          ，不把 OIDC 事件接收和运营控制台混成同一条访问路径。
        </>,
      ],
      principles: [
        "公共入口只接受 GitHub 签名的 OIDC token",
        "按 owner / repository allowlist 校验",
        "结合可信 workflow SHA 与 GitHub-hosted runner",
        "Access 只保护控制台和管理员 API",
        "Telegram 凭据只留在运营者边界",
      ],
    },
    {
      id: "一次通知怎么走",
      title: "一次通知怎么走",
      flow: ["GitHub Actions", "OIDC token", "Worker 入口", "D1 / Queue", "Telegram"],
      paragraphs: [
        <>
          Oidrune
          以持久化接收记录承接事件，再通过异步队列尝试发送通知。自动重试和死信队列保留失败事件的处理边界，运营者可以围绕接收、投递尝试和最终状态判断通知链路，而不需要把
          Telegram 凭据下放给每个调用仓库。
        </>,
        <>
          运营控制台和管理员 API 使用 GitHub-only 的 Cloudflare Access
          身份。仓库同时保留一个手动触发的 <span className="hand-mono">Oidrune smoke</span>{" "}
          workflow，用 GitHub OIDC 调用固定 SHA 的通知 workflow，验证公共网关返回{" "}
          <span className="hand-mono">202</span>，并继续核对对应事件是否最终由队列消费者记录为{" "}
          <span className="hand-mono">delivered</span>。
        </>,
      ],
    },
    {
      id: "重试与死信",
      title: "重试与死信",
      accents: [
        {
          kind: "commitLine",
          position: "after",
          items: ["接收", "尝试", "delivered"],
        },
      ],
      paragraphs: [
        <>
          接收、投递尝试和最终 delivered
          状态是三个不同的事实。自动重试不会把“已接收”说成“已投递”；失败事件进入死信队列，运营者可以在控制台围绕接收记录、投递尝试和最终状态排查。
        </>,
        <>
          Oidrune 的 smoke workflow 用真实 OIDC 身份走完整链路，而不是只检查网关是否返回
          202。这样可以区分入口接受、队列消费和 Telegram 最终投递。
        </>,
      ],
      failures: [
        {
          label: "OIDC 校验失败",
          body: "拒绝事件，不进入接收记录。",
        },
        {
          label: "Telegram 投递失败",
          body: "自动重试；超过边界后进入死信队列，保留接收和尝试记录。",
        },
        {
          label: "只返回 202",
          body: "smoke 继续核对事件是否最终记录为 delivered。",
        },
      ],
      redNote: "202 不是 delivered —— 接收、尝试和最终投递要分开看。",
    },
    {
      id: "不替调用方保管凭据",
      title: "不替调用方保管凭据",
      paragraphs: [
        <>
          Oidrune 不把 Telegram 凭据下放给调用仓库，不接收任意来源的
          webhook，也不把控制台和事件入口混成同一条访问路径；它不依赖自托管中继服务，也不把 202
          当作最终投递成功。
        </>,
        <>
          代价是服务依赖 Cloudflare Worker、D1、Queues 和 Access；OIDC、workflow SHA 与 runner
          约束也要求调用方使用固定版本的 workflow。公共入口只接受 GitHub 签名的 OIDC token，并结合
          owner/repository allowlist、可信 workflow SHA 和 GitHub-hosted runner；Cloudflare Access
          只保护控制台与管理员 API。
        </>,
      ],
      boundary: {
        no: [
          "不把 Telegram 凭据下放给调用仓库",
          "不接收任意来源的 webhook",
          "不把控制台和事件入口混成同一条访问路径",
          "不依赖自托管中继服务",
          "不把 202 当作最终投递成功",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：服务依赖 Cloudflare Worker、D1、Queues 和 Access；OIDC、workflow SHA 与 runner
            约束也要求调用方使用固定版本的 workflow。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：公共入口只接受 GitHub 签名的 OIDC token，并结合 owner/repository allowlist、可信
            workflow SHA 和 GitHub-hosted runner；Cloudflare Access 只保护控制台与管理员 API。
          </>
        ),
      },
    },
  ],
};

export const xpContent: HandwrittenProjectContent = {
  title: "XP",
  subtitle: "Raft、Xray，以及“配置写入与运行态分开”",
  sections: [
    {
      id: "raft-管理的-xray-节点控制面",
      title: "Raft 管理的 Xray 节点控制面",
      paragraphs: [
        <>
          XP 在多台自托管主机之间维护可写控制面。每台主机运行 <span className="hand-mono">xp</span>{" "}
          与 <span className="hand-mono">xray</span>
          ：前者维护集群配置和运维入口，后者负责代理转发。节点、端点、用户和授权组成集群期望状态，由
          Raft leader 串行写入并复制到其他节点。
        </>,
        <>
          控制面、订阅入口和集群内部接口共用 XP 的 HTTP
          服务；节点默认只监听本机回环地址，外部可达性由反向代理、隧道或组网入口提供。单节点和多主机部署使用同一套状态模型。
        </>,
      ],
      facts: [
        "运行方式 · 自托管 Xray 集群",
        "主要对象 · 节点、用户与授权",
        "关注重点 · 期望状态与 reconcile",
      ],
    },
    {
      id: "期望状态进-raft",
      title: "期望状态进 Raft",
      accents: [
        {
          kind: "ledger",
          position: "after",
          items: ["期望状态", "Raft", "→", "节点 reconcile"],
        },
      ],
      sticky: {
        title: "配置进 Raft，运行态留本机",
        body: "节点、端点、用户、授权和禁用状态由 leader 串行写入；流量累计、进程存活和节点健康留在本机。",
      },
      paragraphs: [
        <>
          节点、端点、用户、授权和禁用状态属于集群期望状态，由 leader
          串行写入并复制。流量累计、进程存活和节点健康则留在本机，reconcile 根据本地 Xray gRPC
          结果把运行态重新拉回期望状态。
        </>,
        <>
          节点重启、重新加入集群或 inbound 暂时失败时，reconcile
          可以重试恢复；流量累计和健康探针留在本机，避免进入 Raft
          日志。每个节点只处理自己拥有的端点，重复操作保持幂等。
        </>,
      ],
      principles: [
        "leader 串行写入集群期望状态",
        "流量累计与健康状态留在本机",
        "reconcile 幂等，单步失败继续处理其他资源",
        "授权撤销后订阅停止生成对应入口",
        "配置写入与 Xray 完成分开记录",
      ],
    },
    {
      id: "一次授权怎么变成订阅",
      title: "一次授权怎么变成订阅",
      flow: ["管理员", "Raft leader", "节点 reconcile", "Xray gRPC", "订阅"],
      paragraphs: [
        <>
          端点目前覆盖 VLESS + REALITY 与 Shadowsocks 2022。用户授权由{" "}
          <span className="hand-mono">Grant</span>
          关联到具体端点，XP 为每个授权生成协议凭据，并用固定的 grant 标识把 Xray 的 uplink/downlink
          统计映射回用户。
        </>,
        <>
          订阅服务从用户的有效授权生成 Raw URI、Base64 或 Clash YAML。配额执行器读取 Xray
          StatsService 的累计流量，通过本地游标计算增量；达到配额阈值时先在本机移除
          client，再把禁用状态写回 Raft，其他节点随后同步禁用状态。
        </>,
      ],
    },
    {
      id: "配额与部署",
      title: "配额与部署",
      accents: [
        {
          kind: "footnote",
          position: "after",
          content: "配置写入不等于 Xray 已完成；两个事实分开记录。",
        },
      ],
      paragraphs: [
        <>
          配额判定、实际断流和其它节点的授权视图最终回到同一条状态链路。XP 将“配置写入”和“Xray
          完成”分开记录：通过 Xray gRPC API 创建或删除 inbound，再按授权状态添加或移除
          client；reconcile 在启动、Raft 状态应用和 Xray 恢复等时机运行。
        </>,
        <>
          <span className="hand-mono">xp-ops</span>
          把安装、初始化、升级、部署和容器启动整理成独立的运维入口。XP 既可以由 systemd 或 OpenRC
          管理，也可以运行在官方单镜像容器中；管理界面构建产物会嵌入
          XP，同时发布为可独立访问的静态控制台。
        </>,
      ],
      failures: [
        {
          label: "inbound 暂时失败",
          body: "reconcile 重试恢复，单步失败记录后继续处理其他资源。",
        },
        {
          label: "配额达到阈值",
          body: "先在本机移除 client，再把禁用状态写回 Raft。",
        },
        {
          label: "节点重启或重新加入",
          body: "根据本地 Xray gRPC 结果把运行态拉回期望状态；流量与健康不写入 Raft。",
        },
      ],
      redNote: "配置写入不等于 Xray 已完成 —— 两个事实分开记录。",
    },
    {
      id: "不把运行态写进-raft",
      title: "不把运行态写进 Raft",
      paragraphs: [
        <>
          XP 不做 Xray 的完整图形化管理器，不在离线界面里提交写操作，也不把流量累计和健康状态写进
          Raft；它不做多租户计费系统，也不承诺所有协议和所有 Xray 能力。
        </>,
        <>
          代价是 Raft leader、reconcile 和本地运行态带来多节点一致性成本；节点加入、Xray
          重启和端点参数变化都需要按同一套状态模型处理。订阅只从仍然有效的 Grant
          生成；配额执行先在本机断流，再写回集群禁用状态；节点默认只监听本机回环地址，外部入口由反向代理、隧道或组网提供。
        </>,
        <>
          PWA
          负责缓存应用壳和只读数据，但写操作仍需连接经过验证的集群节点，避免离线界面把未知状态误当成已经提交。
        </>,
      ],
      boundary: {
        no: [
          "不做 Xray 的完整图形化管理器",
          "不在离线界面里提交写操作",
          "不把流量累计和健康状态写进 Raft",
          "不做多租户计费系统",
          "不承诺所有协议和所有 Xray 能力",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：Raft leader、reconcile 和本地运行态带来多节点一致性成本；节点加入、Xray
            重启和端点参数变化都需要按同一套状态模型处理。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：订阅只从仍然有效的 Grant
            生成；配额执行先在本机断流，再写回集群禁用状态；节点默认只监听本机回环地址，外部入口由反向代理、隧道或组网提供。
          </>
        ),
        status: (
          <>
            <strong>当前状态</strong>
            ：PWA
            负责缓存应用壳和只读数据，但写操作仍需连接经过验证的集群节点，避免离线界面把未知状态误当成已经提交。
          </>
        ),
      },
    },
  ],
};
