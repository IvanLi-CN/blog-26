import "./project-handwritten.css";
import { toPublicSitePath } from "../../lib/runtime-urls";

/**
 * The visible Token ne body. Section ids must stay aligned with the headings in
 * `site/content/projects/token-ne.mdx`, which the project sidebar uses for its TOC.
 */
export default function TokenNeHandwrittenBody() {
  return (
    <article className="content-typography project-mdx-content project-handwritten">
      <header>
        <p className="hand-title">
          Token ne<span className="dot">.</span>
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
          />
        </svg>
        <p className="hand-subtitle">网关、用量，以及“提交之后不重试”</p>
      </header>

      <section className="hand-section" id="为什么不是日志分析">
        <div className="hand-section-head">
          <span className="hand-num">01</span>
          <h2>为什么不是日志分析</h2>
        </div>
        <p>
          Codex、omp 这类 Agent 客户端不会在一个地方暴露实际支出：缓存输入、输出和推理 Token
          分散在不同上游响应里，本地 session JSONL
          又会对分叉会话重复计数，订阅套餐更让“每次任务花了多少”难以归因。
        </p>
        <p>
          Token ne 把计量放在<span className="hand-highlight">LLM 网关层</span>
          ：Agent 流量经过本地代理，网关记录模型、输入/输出/缓存
          Token、延迟与单次成本，再通过查询接口和管理台还原成可核对的请求事实。网关侧计量不依赖
          Agent 的日志格式；第一期覆盖 OpenAI 风格 HTTP 端点，Anthropic 风格后续接入。
        </p>
        <div className="hand-facts">
          <span>运行方式 · 自部署网关</span>
          <span>主要对象 · OpenAI 兼容流量</span>
          <span>关注重点 · 用量计量与成本归因</span>
        </div>
      </section>

      <section className="hand-section" id="设计理念网关是计量的唯一事实入口">
        <div className="hand-section-head">
          <span className="hand-num">02</span>
          <h2>
            设计理念：<span className="accent">网关是计量的唯一事实入口</span>
          </h2>
        </div>
        <aside className="hand-sticky">
          <h3>日志看不到的部分</h3>
          <p>
            日志分析只能看到客户端愿意写下的内容。网关能看到每一次真实上游调用、流式响应和最终计费事实，因此更适合作为跨客户端、跨上游的统一计量边界。
          </p>
        </aside>
        <p>
          Token ne 的核心判断是：Agent
          的真实支出只能由真正转发请求的网关证明。客户端日志会缺失、重复或随版本变化，订阅账单又无法拆到单次任务；把计量放在网关层，才能把模型、Token、延迟和成本绑定到同一个请求身份。
        </p>
        <ul className="hand-principles">
          <li>数据面 / 控制面分离</li>
          <li>提交前可重试，提交后只透传</li>
          <li>版本是部署单元，实例是流量单元</li>
          <li>配置是快照，不是数据库连接</li>
          <li>PostgreSQL 保存业务事实，Prometheus 只保存指标</li>
          <li>控制面重启后按期望状态对账</li>
          <li>控制面不可用时，核心继续用快照服务</li>
        </ul>
      </section>

      <section className="hand-section" id="架构一条请求怎么走">
        <div className="hand-section-head">
          <span className="hand-num">03</span>
          <h2>架构：一条请求怎么走</h2>
        </div>
        <div className="hand-diagram-scroll">
          <picture>
            <source
              media="(max-width: 639px)"
              srcSet={toPublicSitePath(
                "/projects/diagrams/token-ne-handwritten-mobile-light.svg?v=1"
              )}
            />
            <img
              className="hand-diagram hand-diagram-light"
              src={toPublicSitePath("/projects/diagrams/token-ne-handwritten-light.svg?v=1")}
              alt="Token ne 手绘架构"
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
                "/projects/diagrams/token-ne-handwritten-mobile-dark.svg?v=1"
              )}
            />
            <img
              className="hand-diagram hand-diagram-dark"
              src={toPublicSitePath("/projects/diagrams/token-ne-handwritten-dark.svg?v=1")}
              alt="Token ne 手绘架构"
              width={1000}
              height={570}
              loading="lazy"
              decoding="async"
            />
          </picture>
        </div>
        <p className="hand-caption">
          外部 TLS 反向代理进入 Caddy；<span className="hand-mono">/v1/*</span> 按权重转发到版本化
          Rust 核心池，<span className="hand-mono">/api/*</span> 与静态站点由 Go
          控制面提供；PostgreSQL 保存业务事实，Prometheus 与 Grafana 负责指标和时序。
        </p>
        <p>
          Caddy 是唯一公开入口。核心容器不发布端口，只加入内部网络，Caddy 通过容器 DNS
          名访问它们。Rust 核心负责认证、模型映射、上游候选、会话亲和、出站代理、提交前重试、SSE
          扫描、用量提取、排水和本地 spool；Go 控制面负责管理
          API、Web、OIDC、用量摄入、PostgreSQL、Docker 与 Caddy 协调、Xray 对账、计划任务和
          Prometheus 指标。
        </p>
        <p>
          PostgreSQL 保存上游、下游
          Key、模型、核心版本/实例/部署、会话亲和、用量事实和审计；核心实例各自挂载独立状态目录，只保存加密配置缓存和用量
          spool，不保存请求/响应正文、请求头或密钥明文。Caddy 管理 API 只通过 Unix socket
          暴露；Docker socket 通过 socket proxy 收敛；可选出站代理由 Xray 单例提供 SOCKS5h。
        </p>
      </section>

      <section className="hand-section" id="关键链路从请求到用量">
        <div className="hand-section-head">
          <span className="hand-num">04</span>
          <h2>关键链路：从请求到用量</h2>
        </div>
        <p>
          非流式请求先读取有界请求体并建立一次性快照（上限 32
          MiB），完成认证、模型改写和候选选择后转发上游。响应在 1 MiB
          缓冲上限内检查错误；提交前失败可以切换候选重试，提交后只记录终态并透传。
        </p>
        <p>
          流式请求逐段解析
          SSE：在首个语义增量之前，错误事件可以触发丢弃缓冲和切换候选；一旦提交，后续上游断开、空闲超时或客户端断开都只记录终态，不再尝试其他上游。核心在旁路提取
          usage，不阻塞已提交的响应写出。
        </p>
        <div className="hand-sequence">
          <span>bounded body</span>
          <span>auth / model map</span>
          <span>candidate select</span>
          <span>pre-commit retry</span>
          <span>commit / stream</span>
          <span>usage extract</span>
          <span>usage batch</span>
          <span>spool replay</span>
        </div>
        <p>
          请求终态后，核心把用量事件批量上报给 Go 控制面的{" "}
          <span className="hand-mono">/internal/v1/usage/batch</span>
          ；控制面写入 PostgreSQL 并生成 Prometheus 指标。控制面不可用时事件留在本地
          spool，恢复后重放；spool 未清零的实例不会被自动销毁。
        </p>
        <ul className="hand-failures">
          <li>
            <strong>提交前失败</strong>：可以丢弃缓冲、切换候选并重试；不把失败的上游响应写出。
          </li>
          <li>
            <strong>提交后断开</strong>：只记录终态，不再切换上游；已提交的流不能被“重放”修补。
          </li>
          <li>
            <strong>控制面不可用</strong>：核心继续按配置快照服务，用量先写本地 spool；恢复后重放。
          </li>
          <li>
            <strong>spool 未清零</strong>
            ：实例不进入自动回收；部署状态和审计保留，等证据齐了再继续。
          </li>
        </ul>
        <p className="hand-red-note">
          提交之后不重试 —— 已经写出的流不能再换上游；只记录终态，把恢复留给下一层。
        </p>
        <p>
          核心按版本和实例管理：控制面登记版本、创建实例、等待健康与配置一致，再通过 Caddy
          权重切换流量；旧实例在在途请求归零后停止，spool
          清零后才进入自动回收。部署状态写入数据库，控制面重启后继续对账。
        </p>
        <div className="hand-stamp">
          COMMIT
          <br />
          ONCE
        </div>
      </section>

      <section className="hand-section" id="边界它不做什么">
        <div className="hand-section-head">
          <span className="hand-num">05</span>
          <h2>边界：它不做什么</h2>
        </div>
        <div className="hand-boundary-grid">
          <ul className="hand-no-list">
            <li>不保留 prompt / response 正文</li>
            <li>不做多租户 / 多节点高可用</li>
            <li>不做上游 OAuth 账号池</li>
            <li>不做 Anthropic 协议（第一期）</li>
            <li>不做 API Key 市场 / 凭据转售</li>
            <li>不把 Docker socket 当低权限接口</li>
          </ul>
          <div className="hand-cost-note">
            <p>
              <strong>代价</strong>
              ：数据面和控制面是两种语言、两套部署单元；组件更多、发布更复杂。换来的是对字节、超时、流式和内存的更精确控制，以及控制面故障时不牺牲数据面。
            </p>
          </div>
        </div>
        <p className="hand-security">
          <strong>安全边界</strong>
          ：上游密钥和 OIDC client secret 使用 AES-256-GCM；下游 Key 只存
          SHA-256；管理面支持本地密码和可选 OIDC；Docker socket 通过 socket proxy 收敛，Caddy 管理
          API 只走 Unix socket。Docker socket
          仍是高权限边界，控制面被攻破等价于宿主机风险，这是当前显式接受的取舍。
        </p>
        <div className="hand-cost-note">
          <p>
            <strong>当前状态</strong>
            ：第一期实现引导；协议、架构、OpenAPI 与验收标准已经固定，还没有正式发布。
          </p>
        </div>
      </section>
    </article>
  );
}
