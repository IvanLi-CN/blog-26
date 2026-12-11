import "./project-handwritten.css";
import { toPublicSitePath } from "../../lib/runtime-urls";
import { agentVmSectionIds } from "./handwritten/section-ids";

/**
 * The visible Agent VM body. Section ids must stay aligned with the headings in
 * `site/content/projects/agent-vm.mdx`, which the project sidebar uses for its TOC.
 */
export default function AgentVmHandwrittenBody() {
  return (
    <article className="content-typography project-mdx-content project-handwritten">
      <header>
        <p className="hand-title">
          Agent VM<span className="dot">.</span>
        </p>
        <svg
          className="hand-underline"
          viewBox="0 0 420 12"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            className="underline-red"
            d="M2 8c54-4 108 2 162-1s108-3 162 1 70-1 92 0"
            fill="none"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            className="underline-blue"
            d="M18 11c58-2 116 1 174-1s116-1 174 1"
            fill="none"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
        <p className="hand-subtitle">租约、蓝绿，以及“不确定就 fail closed”</p>
      </header>

      <section className="hand-section" id={agentVmSectionIds.workspace}>
        <h2>一台按租约交付的 Linux 工作区</h2>
        <aside className="hand-margin-note">不是长期机器；租约结束就回收。</aside>
        <p>
          Agent 会话需要一个可连接、可同步、结束后能回收的 Linux 环境。完整 VM 要 KVM、QEMU
          和更重的资源承诺；这里选择<span className="hand-highlight">嵌套 Incus 系统容器</span>
          ——普通 Linux 主机即可承载，不要求 <span className="hand-mono">/dev/kvm</span>。
        </p>
        <p>
          它也不是一个把任意 Incus
          资源包装成浏览器对象的通用面板。客户端通过受保护的控制协议获取、续租、释放会话；管理台只面向维护者观察容量、准入、运行压力、数据新鲜度、会话和镜像，并执行有授权、有审计的动作。
        </p>
        <p>
          它面向自部署控制面，主要对象是 Agent
          会话环境，关注重点在租约与容量治理，而不是宿主机本身。
        </p>
      </section>

      <section className="hand-section" id={agentVmSectionIds.lease}>
        <h2>租约是一等公民</h2>
        <p>
          Agent VM
          把工作环境当成有生命周期的资源，而不是一台长期存在的机器。每次会话都有租约、generation、容量准入和
          operation
          journal；客户端获取、续租、释放，维护者观察容量、定位会话、管理镜像并执行有审计的维护动作。
        </p>
        <p className="hand-pullquote">租约不是超时，是资源承诺。</p>
        <div className="hand-lease-line">
          <span>获取</span>
          <span>→</span>
          <span>续租</span>
          <span>→</span>
          <span>释放</span>
          <small>generation · 容量准入 · operation journal</small>
        </div>
        <p>
          通用面板会把宿主机、网络、存储和任意容器都暴露给浏览器；这里只管理自己拥有的会话资源。所有生命周期与恢复决定由同一控制权威负责，客户端和管理台都不建立第二套权威。控制面与执行面分离，蓝绿以完整服务为单位，状态不确定时保持
          fail closed；普通 Linux 主机即可承载，也不把任意 Incus 资源包装成浏览器对象。
        </p>
      </section>

      <section className="hand-section" id={agentVmSectionIds.request}>
        <h2>一条请求怎么走</h2>
        <div className="hand-diagram-scroll">
          <picture>
            <source
              media="(max-width: 639px)"
              srcSet={toPublicSitePath(
                "/projects/diagrams/agent-vm-handwritten-mobile-light.svg?v=1"
              )}
            />
            <img
              className="hand-diagram hand-diagram-light"
              src={toPublicSitePath("/projects/diagrams/agent-vm-handwritten-light.svg?v=5")}
              alt="Agent VM 手绘架构"
              width={1000}
              height={570}
              loading="lazy"
              decoding="async"
            />
          </picture>
          <picture>
            <source
              media="(max-width: 639px)"
              srcSet={toPublicSitePath(
                "/projects/diagrams/agent-vm-handwritten-mobile-dark.svg?v=1"
              )}
            />
            <img
              className="hand-diagram hand-diagram-dark"
              src={toPublicSitePath("/projects/diagrams/agent-vm-handwritten-dark.svg?v=5")}
              alt="Agent VM 手绘架构"
              width={1000}
              height={570}
              loading="lazy"
              decoding="async"
            />
          </picture>
        </div>
        <p className="hand-caption">
          Agent 客户端和管理员浏览器经过项目专用 Caddy 进入活动槽位；蓝绿两个完整 Go/Gin 服务共享
          rqlite；Deployd 在槽位外协调部署事务与只读指标。
        </p>
        <p className="hand-annotation">蓝绿是两个完整服务，不是同一进程里的两套路由。</p>
        <p>
          Caddy 只负责把请求送进活动槽位；Go/Gin 服务承载控制协议与管理台，rqlite
          保存需要线性化读取的状态。Deployd
          不参与日常请求，只在部署事务里推进校验、切换、排空和收尾。
        </p>
      </section>

      <section className="hand-section" id={agentVmSectionIds.evidence}>
        <h2>先证据，后动作</h2>
        <p>
          每个写操作以{" "}
          <span className="hand-mono">
            (operation_id, request_digest, issuer, subject, session_id, generation)
          </span>{" "}
          识别；同一 operation ID 的相同请求幂等，冲突请求拒绝。需要同时更新资源、引用、resource
          version 和 journal 的路径，在一个 rqlite 事务内完成，关键状态读取使用 linearizable
          consistency。
        </p>
        <p>
          部署按 stage、standby validation、controller handoff、traffic enable、原子替换
          active、drain、quiescence、finalize 推进；readiness、状态能力、主权、排空或 worker
          证据不确定时，Deployd 保持 fail closed，不猜测成功。
        </p>
        <p>
          槽位不健康时不把新请求切到该槽位；活动槽位失败时返回可识别错误，不盲目切换或重放。rqlite
          不可用时拒绝依赖持久状态的登录、Token、写入、准入和清理，但不主动终止已有有效容器。Incus
          或 native worker 结果不明时保留
          journal、预留和资源绑定，阻止受影响资源的冲突操作，核实后再恢复。
        </p>
        <p>
          <span className="hand-scribble">失败不重放</span>
          ：网络超时不等于 native effect 未发生。系统保留 pending
          journal、预留和审计，等待证据后再恢复，而不是用新的 operation ID 重放。
        </p>
      </section>

      <section className="hand-section" id={agentVmSectionIds.boundary}>
        <h2>不接管宿主机</h2>
        <p>
          Agent VM 不做宿主机或虚拟化平台管理，不做 Web
          terminal，不做通用网络或存储管理，不做自动镜像构建，不做自动控制面部署，也不承诺持久化数据。
        </p>
        <p>
          代价是单节点 rqlite 不提供数据库冗余，共享依赖故障可能中断服务；蓝绿承诺覆盖完整 Agent VM
          服务，但不覆盖 Caddy、rqlite、Incus 和 Deployd 的高可用。
        </p>
        <p>
          安全边界上，Caddy 以独立非 root UID 运行；Go 服务以 root 使用现有 Incus
          权限，因此必须限制请求大小、方法、路径和静态资源清单，严格执行
          OIDC、Cookie、CSRF、Origin、Token、scope、管理员 allowlist、generation 和原因校验，并用
          systemd 限制文件系统、执行权限和网络。
        </p>
      </section>
    </article>
  );
}
