import "./agent-vm-handwritten.css";

/**
 * The visible Agent VM body. Section ids must stay aligned with the headings in
 * `site/content/projects/agent-vm.mdx`, which the project sidebar uses for its TOC.
 */
export default function AgentVmHandwrittenBody() {
  return (
    <article className="content-typography project-mdx-content agent-vm-handwritten">
      <header>
        <p className="hand-kicker">Engineering note · 读项目页整理</p>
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
        <div className="hand-meta">
          <span>读自 /projects/agent-vm/</span>
          <span>2026.12.09</span>
          <span>手记 NO. 01</span>
        </div>
      </header>

      <section className="hand-section" id="为什么不是一台长期机器">
        <div className="hand-section-head">
          <span className="hand-num">01</span>
          <h2>为什么不是一台长期机器</h2>
        </div>
        <p>
          Agent 会话需要一个可连接、可同步、结束后能回收的 Linux 环境。完整 VM 要 KVM、QEMU
          和更重的资源承诺；这里选择<span className="hand-highlight">嵌套 Incus 系统容器</span>
          ——普通 Linux 主机即可承载，不要求 <span className="hand-mono">/dev/kvm</span>。
        </p>
        <p>
          它也不是一个把任意 Incus
          资源包装成浏览器对象的通用面板。客户端通过受保护的控制协议获取、续租、释放会话；管理台只面向维护者观察容量、准入、运行压力、数据新鲜度、会话和镜像，并执行有授权、有审计的动作。
        </p>
        <div className="hand-facts">
          <span>运行方式 · 自部署控制面</span>
          <span>主要对象 · Agent 会话环境</span>
          <span>关注重点 · 租约与容量治理</span>
        </div>
      </section>

      <section className="hand-section" id="设计理念租约是一等公民">
        <div className="hand-section-head">
          <span className="hand-num">02</span>
          <h2>
            设计理念：<span className="accent">租约是一等公民</span>
          </h2>
        </div>
        <aside className="hand-sticky">
          <h3>为什么不是通用面板？</h3>
          <p>
            通用面板会把宿主机、网络、存储和任意容器都暴露给浏览器。这里只管理自己拥有的会话资源，所有生命周期与恢复决定由同一控制权威负责，客户端和管理台都不建立第二套权威。
          </p>
        </aside>
        <p>
          Agent VM
          把工作环境当成有生命周期的资源，而不是一台长期存在的机器。每次会话都有租约、generation、容量准入和
          operation
          journal；客户端获取、续租、释放，维护者观察容量、定位会话、管理镜像并执行有审计的维护动作。
        </p>
        <ul className="hand-principles">
          <li>单一控制权威</li>
          <li>控制面 / 执行面分离</li>
          <li>蓝绿以完整服务为单位</li>
          <li>
            状态不确定时 <strong>fail closed</strong>
          </li>
          <li>普通 Linux 主机即可承载</li>
          <li>不把任意 Incus 资源包装成浏览器对象</li>
        </ul>
      </section>

      <section className="hand-section" id="架构一条请求怎么走">
        <div className="hand-section-head">
          <span className="hand-num">03</span>
          <h2>架构：一条请求怎么走</h2>
        </div>
        <p className="hand-diagram-hint">左右滑动查看完整架构图</p>
        <div className="hand-diagram-scroll">
          <img
            className="hand-diagram hand-diagram-light"
            src="/projects/diagrams/agent-vm-handwritten-light.svg"
            alt="Agent VM 手绘架构"
            width={1000}
            height={570}
            loading="lazy"
            decoding="async"
          />
          <img
            className="hand-diagram hand-diagram-dark"
            src="/projects/diagrams/agent-vm-handwritten-dark.svg"
            alt="Agent VM 手绘架构"
            width={1000}
            height={570}
            loading="lazy"
            decoding="async"
          />
        </div>
        <p className="hand-caption">
          Agent 客户端和管理员浏览器经过项目专用 Caddy 进入活动槽位；蓝绿两个完整 Go/Gin 服务共享
          rqlite；Deployd 在槽位外协调部署事务与只读指标。
        </p>
      </section>

      <section className="hand-section" id="生命周期先证据后动作">
        <div className="hand-section-head">
          <span className="hand-num">04</span>
          <h2>生命周期：先证据，后动作</h2>
        </div>
        <p>
          每个写操作以{" "}
          <span className="hand-mono">
            (operation_id, request_digest, issuer, subject, session_id, generation)
          </span>{" "}
          识别；同一 operation ID 的相同请求幂等，冲突请求拒绝。需要同时更新资源、引用、resource
          version 和 journal 的路径，在一个 rqlite 事务内完成，关键状态读取使用 linearizable
          consistency。
        </p>
        <div className="hand-sequence">
          <span>stage</span>
          <span>standby validation</span>
          <span>controller handoff</span>
          <span>traffic enable</span>
          <span>原子替换 active</span>
          <span>drain</span>
          <span>quiescence</span>
          <span>finalize</span>
        </div>
        <p>
          readiness、状态能力、主权、排空或 worker 证据不确定时，Deployd 保持{" "}
          <strong>fail closed</strong>，不猜测成功。
        </p>
        <ul className="hand-failures">
          <li>
            <strong>槽位不健康</strong>
            ：不把新请求切到该槽位；活动槽位失败时返回可识别错误，不盲目切换或重放。
          </li>
          <li>
            <strong>rqlite 不可用</strong>
            ：拒绝依赖持久状态的登录、Token、写入、准入和清理，不主动终止已有有效容器。
          </li>
          <li>
            <strong>Incus / native worker 结果不明</strong>
            ：保留 journal、预留和资源绑定，阻止受影响资源的冲突操作，核实后恢复。
          </li>
        </ul>
        <p className="hand-red-note">
          失败不重放 —— 网络超时不等于 native effect 未发生。系统保留 pending
          journal、预留和审计，等待证据后再恢复，而不是用新的 operation ID 重放。
        </p>
        <div className="hand-stamp">
          FAIL
          <br />
          CLOSED
        </div>
      </section>

      <section className="hand-section" id="边界它不做什么">
        <div className="hand-section-head">
          <span className="hand-num">05</span>
          <h2>边界：它不做什么</h2>
        </div>
        <div className="hand-boundary-grid">
          <ul className="hand-no-list">
            <li>不做宿主机 / PVE 管理</li>
            <li>不做 Web terminal</li>
            <li>不做通用网络 / 存储管理</li>
            <li>不做自动镜像构建</li>
            <li>不做自动控制面部署</li>
            <li>不承诺持久化数据</li>
          </ul>
          <div className="hand-cost-note">
            <p>
              <strong>代价</strong>
              ：单节点 rqlite 不提供数据库冗余，共享依赖故障可能中断服务；蓝绿承诺覆盖完整 Agent VM
              服务，但不覆盖 Caddy、rqlite、Incus 和 Deployd 的高可用。
            </p>
          </div>
        </div>
        <p className="hand-security">
          <strong>安全边界</strong>
          ：Caddy 以独立非 root UID 运行；Go 服务以 root 使用现有 Incus
          权限，因此必须限制请求大小、方法、路径和静态资源清单，严格执行
          OIDC、Cookie、CSRF、Origin、Token、scope、管理员 allowlist、generation 和原因校验，并用
          systemd 限制文件系统、执行权限和网络。
        </p>
      </section>

      <footer className="hand-footer">
        <span>摘自 /projects/agent-vm/ · 2026.12.09</span>
        <span className="hand-signature">手记 01 · 完</span>
        <svg className="hand-paw" viewBox="0 0 32 32" aria-hidden="true">
          <ellipse
            cx="16"
            cy="21"
            rx="7"
            ry="6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
          />
          <circle cx="8" cy="12" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="13" cy="8" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="19" cy="8" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="24" cy="12" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      </footer>
    </article>
  );
}
