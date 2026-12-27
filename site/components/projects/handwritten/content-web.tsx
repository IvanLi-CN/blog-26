import type { HandwrittenProjectContent } from "./types";

export const kaisoumailContent: HandwrittenProjectContent = {
  title: "KaisouMail",
  subtitle: "临时邮箱、域名，以及“索引与正文分开存”",
  sections: [
    {
      id: "临时邮箱与域名控制面",
      title: "临时邮箱与域名控制面",
      paragraphs: [
        <>
          KaisouMail 用于管理临时邮箱、自有域名、邮件阅读、验证码提取和自动化凭据。Web 控制面与
          Cloudflare Worker、D1、R2 共同完成邮件接收和管理。
        </>,
        <>
          项目将 Web 控制面、API Worker、邮件接收 Worker 与 Cloudflare
          的存储能力组合起来，让自托管实例可以在不依赖独立邮件服务器的情况下完成从域名到消息阅读的完整链路。
        </>,
        <>
          它不需要 VPS、独立邮件服务器或固定月费：Email Routing、Workers、D1、R2、Pages 和可选的
          Workers AI 都能在 Cloudflare
          免费计划内组合起来。小规模自用时零固定成本；超出免费额度或启用付费能力时才产生费用。
        </>,
      ],
      accents: [
        {
          kind: "pullQuote",
          position: "after",
          content: "Cloudflare 免费计划即可部署，零固定成本。",
        },
      ],
      facts: [
        "运行方式 · Cloudflare 产品",
        "主要对象 · 临时邮箱与域名",
        "关注重点 · 收件、阅读与清理",
      ],
    },
    {
      id: "索引与正文分开",
      title: "索引与正文分开",
      accents: [
        {
          kind: "ledger",
          position: "after",
          items: ["D1", "索引", "→", "R2", "正文"],
        },
      ],
      sticky: {
        title: "D1 存索引，R2 存正文",
        body: "列表只取需要排序和筛选的元数据；打开详情时才按对象键取回正文。整封邮件不塞进同一张业务表。",
      },
      paragraphs: [
        <>
          D1 保存邮箱、消息索引、域名和任务状态，R2 保存原始 EML、HTML、纯文本和附件，Pages Proxy
          只负责把前端请求稳定地转到 Worker。读取列表时只取元数据，打开详情时才按对象键取回正文。
        </>,
        <>
          邮箱生命周期结束时，清理任务分别处理索引记录和对象存储，删除过程保留可观察状态。验证码提取先使用确定性规则，无法判断时再调用
          Workers AI。
        </>,
      ],
      principles: [
        "列表只读元数据，详情再取正文",
        "域名接入是异步任务，不是同步保存",
        "任务状态区分发现、写入、校验和清理",
        "重试复用同一个域名和任务记录",
        "生命周期结束分别清理索引与对象",
      ],
    },
    {
      id: "一封邮件怎么进来",
      title: "一封邮件怎么进来",
      flow: ["Email Routing", "Email Worker", "D1 元数据", "R2 正文", "React 控制面"],
      paragraphs: [
        <>
          入站邮件首先经过 Cloudflare Email Routing，再由 Email Worker 接收。Worker
          将结构化元数据写入 D1，将原始邮件正文和相关内容放入 R2；控制面通过 API Worker
          读取这些状态，React 界面负责邮箱列表、消息列表和正文阅读。
        </>,
        <>
          D1 保存可查询的邮件元数据，R2 保存正文、原始消息和附件，Pages Proxy 为前端提供同源{" "}
          <span className="hand-mono">/api</span>
          。消息详情可以查看解析内容、HTML、纯文本、headers、收件人、附件以及原始 EML。
        </>,
      ],
    },
    {
      id: "域名切换与生命周期",
      title: "域名切换与生命周期",
      paragraphs: [
        <>
          域名接入并不止是保存一个字符串。系统需要检查 Cloudflare zone、创建或重建 Email Routing
          记录、确认 Catch All 状态，再把结果回写到域名和任务模型。任何一步等待 DNS 或上游 API
          的过程，都通过 task 状态和 SSE 进度呈现给控制面。
        </>,
        <>
          邮箱创建支持随机分配，也支持输入具体地址；TTL 从 1 小时到 1
          年覆盖短期验证场景，也可以选择长期有效模式。工作区显示{" "}
          <span className="hand-mono">active</span> 和 <span className="hand-mono">destroying</span>
          邮箱，历史状态留在记录中，不进入日常操作列表。
        </>,
      ],
      failures: [
        {
          label: "DNS 或上游 API 等待",
          body: "任务保持发现、写入或校验阶段，通过 SSE 展示进度，不在控制面里假装完成。",
        },
        {
          label: "Catch All 切换",
          body: "创建异步 cutover task，清理或重建自己管理的 Email Routing 记录。",
        },
        {
          label: "验证码无法判断",
          body: "先使用确定性规则；仍无法判断时才调用 Workers AI。",
        },
      ],
      redNote: "域名接入是任务，不是一次保存 —— 每一步都要留下可观察状态。",
    },
    {
      id: "不自己维护邮件服务器",
      title: "不自己维护邮件服务器",
      paragraphs: [
        <>
          KaisouMail 不做独立邮件服务器，不把整封邮件塞进
          D1，也不把域名接入当成同步保存；清理任务必须可观察，Demo 也不要求访客先准备真实域名。
        </>,
      ],
      boundary: {
        no: [
          "不做独立邮件服务器",
          "不把整封邮件塞进 D1",
          "不把域名接入当成同步保存",
          "不把清理任务做成不可观察的删除",
          "不要求访客先准备真实域名才能看 Demo",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：产品与 Cloudflare 的 Email Routing、D1、R2、Workers AI
            绑定较深；索引与正文分离增加了对象键和清理路径的维护成本。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>：Passkey 负责浏览器登录和设备管理，API Key 库与受保护的 API
            参考文档位于同一套身份认证区域；邮件正文按对象键读取，不把整封邮件暴露在列表接口里。
          </>
        ),
      },
    },
  ],
};

export const blog26Content: HandwrittenProjectContent = {
  title: "Ivan's Blog",
  subtitle: "个人知识库、公开站，以及“博客只是发布面”",
  sections: [
    {
      id: "个人知识库不只是博客",
      title: "个人知识库，不只是博客",
      paragraphs: [
        <>
          Ivan's Blog 的第一身份是一个由个人掌握、供人类与获授权 AI Agent
          共同使用和持续积累的知识库。文章、Memos、项目、标签、资料和可复用的 Playbook
          规则共享内容身份与访问边界，但各自的权威来源和维护方式可以不同；博客只是其中一个选择性发布入口。
        </>,
        <>
          知识所有者决定保存什么、谁可以访问，以及哪些内容可以公开。私有记录、获授权访问和公开发布是三个独立决定；接入
          Agent 或开启搜索不会让私有内容自动进入公开站。
        </>,
      ],
      facts: [
        "运行方式 · 自托管知识库",
        "主要对象 · 人 + 授权 Agent",
        "关注重点 · 积累、检索与选择性发布",
      ],
    },
    {
      id: "本地-markdown-是权威源",
      title: "本地 Markdown 是权威源",
      accents: [
        {
          kind: "commitLine",
          position: "after",
          items: ["本地 Markdown", "同步与校验", "SQLite 投影", "公开快照 / MCP"],
        },
      ],
      paragraphs: [
        <>
          文章与 Memos 的权威内容保存在本地 Markdown 内容目录。同步流程扫描配置的根目录，解析
          frontmatter 和正文，校验 slug、标题、标签、日期与媒体，再把可查询的投影写入
          SQLite；Drizzle 管理表结构与迁移。
        </>,
        <>
          SQLite
          保存内容索引、任务状态、评论、会话和运行配置，但它不是正文的权威副本。数据库损坏或索引过期时，可以从内容文件和生成物重建；公开站也不会直接读这张库。
        </>,
        <>
          Memo
          剪藏先保存作者写下的内容，再异步生成摘要和翻译；原始来源与上一份成功结果都会保留，失败不会覆盖已有版本。Playbook
          从上游内容库拉取、合并、生成草稿并按批次发布，源库、编辑基线和公开投影各自有身份。
        </>,
      ],
    },
    {
      id: "人和-agent-用同一份知识",
      title: "人和 Agent 用同一份知识",
      paragraphs: [
        <>
          公开站、Console 和 Admin SPA 是人的入口。公开站提供阅读与订阅，并通过 Console 的公开 API
          使用搜索与评论；Console 提供 SSR 页面、API、鉴权和运行管理；Admin SPA
          承担编辑、预览、内容同步、评论审核、计划任务、访问令牌和 AI 配置。
        </>,
        <>
          AI Agent 通过远程 MCP 和 PAT 使用同一批内容。PAT 的 scope 决定它能读什么、写什么；Agent
          不会因为接入就获得管理员身份，发布、归档和配置写入仍受授权边界约束。
        </>,
        <>
          搜索把关键词全文检索、RAG
          语义检索和查询改写放在同一条链路上，结果按公开可见性过滤；语义或重排不可用时回退到文本检索，引用和来源仍然可查。站内助手、MCP
          和后台读取的是同一套内容身份，不各自维护一份“已发布”判断。
        </>,
      ],
    },
    {
      id: "发布是选择性投影",
      title: "发布是选择性投影",
      paragraphs: [
        <>
          公开站是构建期的静态产物，部署在 EdgeOne
          Makers；它只包含通过可见性、slug、媒体和发布规则校验的公开内容。Console 是{" "}
          <span className="hand-mono">console.ivanli.cc</span> 上的自包含 SSR
          应用，读取实时数据库，负责管理员视图、API 与鉴权；两者不是同一份运行时。
        </>,
        <>
          EdgeOne 的公开 API、健康检查与 MCP 边缘函数把需要服务端的请求转到
          Console；静态页面和订阅来自发布快照，公开搜索则通过 Console 的 API
          读取按可见性过滤后的投影。公开站不暴露管理员控件，也不包含未公开的 Memos。
        </>,
        <>
          评论、站内助手和搜索等需要身份、写入或实时查询的能力由 Console
          承担；公开阅读、RSS/Atom/JSON Feed 和项目页由静态产物承担。Demo 使用确定性 mock
          数据，不登录、不写真实库，也不依赖外部内容源。
        </>,
      ],
      accents: [
        {
          kind: "pullQuote",
          position: "after",
          content: "静态产物不直接读数据库；搜索与评论走 Console 的公开 API。",
        },
      ],
    },
    {
      id: "边界与代价",
      title: "边界与代价",
      paragraphs: [
        <>
          Ivan's Blog 不把博客当成产品全部，不把 SQLite 当权威内容源，不让 Agent
          接入自动获得管理员权限，也不把私有内容自动发布。知识库、公开站、Console 和 Agent
          工具共享内容身份与权限边界，但各自承担不同的运行职责。
        </>,
        <>
          代价是同一仓库里同时维护 Astro 静态站、Console SSR、Admin SPA、内容同步、搜索索引、MCP 与
          Playbook 发布；投影一致性、可见性过滤和 Agent 授权都需要持续验证。公开站与 Console
          的职责划分、EdgeOne 代理边界和 Demo 隔离也不是一次配置就能结束的事情。
        </>,
      ],
    },
  ],
};

export const pastePresetContent: HandwrittenProjectContent = {
  title: "PastePreset",
  subtitle: "粘贴、裁切，以及“图片不离开浏览器”",
  sections: [
    {
      id: "浏览器内的图片预设工具",
      title: "浏览器内的图片预设工具",
      accents: [
        {
          kind: "footnote",
          position: "after",
          content: "图片不离开浏览器；预设和批处理都在当前会话里完成。",
        },
      ],
      paragraphs: [
        <>
          PastePreset
          处理截图、手机照片和待发送图片，提供裁切、缩放、格式转换、元数据处理、复制和下载。所有图像处理在浏览器本地完成。
        </>,
        <>
          它把重复的整理动作保存为可执行的配置。用户可以从粘贴、拖放或文件选择开始处理，再把常用尺寸和质量保存为预设。
        </>,
      ],
      facts: ["运行方式 · 浏览器本地工具", "主要对象 · 截图与照片", "关注重点 · 预设与批处理"],
    },
    {
      id: "本地处理配置可复用",
      title: "本地处理，配置可复用",
      sticky: {
        title: "图片不离开浏览器",
        body: "处理在 Web Worker 或主线程完成，结果直接复制或下载；没有上传接口，也没有服务端渲染。",
      },
      paragraphs: [
        <>
          PastePreset
          分开保存原始文件、处理配置和生成结果。格式、质量或尺寸变更后，旧结果标记为过期，原始输入保持不变。
        </>,
        <>
          一个 batch
          可以包含不同来源和尺寸的图片。单张任务的失败、旋转或重新处理不改变其它任务的输入顺序，已完成结果仍然可见。
        </>,
      ],
      principles: [
        "原始文件、配置和结果分开保存",
        "配置变化只让旧结果过期，不改原始输入",
        "批内任务互不影响，顺序保留",
        "预设保存在浏览器本地",
        "能力不足时回退到主线程路径",
      ],
    },
    {
      id: "一张图怎么处理",
      title: "一张图怎么处理",
      flow: ["粘贴 / 拖放 / 文件", "格式识别", "尺寸与缩放策略", "编码", "复制 / 下载"],
      paragraphs: [
        <>
          常规图片可以交给 Web Worker 和 OffscreenCanvas
          处理，以减少图像转换对界面的阻塞。浏览器不具备这些能力，或输入属于依赖 DOM 的 HEIC/HEIF
          时，应用会回到主线程路径。
        </>,
        <>
          处理管线会先识别输入格式，再计算目标尺寸、应用 <span className="hand-mono">fit</span>、
          <span className="hand-mono">fill</span> 或 <span className="hand-mono">stretch</span>{" "}
          等缩放策略，最后输出 JPEG、PNG、WebP、GIF 或
          APNG。动画输入在选择动画输出时保留帧信息；元数据则根据当前设置和具体格式路径决定保留或移除。
        </>,
      ],
    },
    {
      id: "批处理与离线",
      title: "批处理与离线",
      accents: [
        {
          kind: "scribble",
          position: "after",
          content: "不上传，不排队",
        },
      ],
      paragraphs: [
        <>
          一次粘贴、拖放或文件选择会形成一个 batch，batch
          内的每张图片都会成为独立任务。任务列表保留文件顺序，并提供展开、复制、下载和旋转等操作；新的输入批次会出现在列表顶部，当前任务也随之更新。
        </>,
        <>
          PWA 首次在线访问后缓存应用壳，离线时可以重新打开导入、处理和下载流程。HEIC/HEIF
          与动画格式的辅助 codec 在后台预热，返回时先显示应用界面，格式能力准备好后再开放对应处理。
        </>,
      ],
      failures: [
        {
          label: "浏览器缺少 Worker / OffscreenCanvas",
          body: "回到主线程处理，交互可能变慢，但处理路径不变。",
        },
        {
          label: "HEIC/HEIF 依赖 DOM",
          body: "使用主线程路径，等待 codec 预热完成后再开放处理。",
        },
        {
          label: "本地存储不可用",
          body: "使用当前会话中的固定预设，图片处理仍可继续。",
        },
      ],
      redNote: "不上传，不排队 —— 处理发生在当前浏览器里。",
    },
    {
      id: "不把图片送出浏览器",
      title: "不把图片送出浏览器",
      paragraphs: [
        <>
          PastePreset
          不上传图片到服务端，不做服务端渲染或云端队列，也不替用户把原始照片保存到远端；它不承诺所有浏览器都支持全部格式，也不把离线缓存当成完整能力。
        </>,
      ],
      boundary: {
        no: [
          "不上传图片到服务端",
          "不做服务端渲染或云端队列",
          "不承诺所有浏览器都支持全部格式",
          "不把离线缓存当成完整能力",
          "不替用户保存原始照片到远端",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：能力取决于浏览器、codec
            和内存；大批量或特殊格式会触发回退路径，处理速度和可用功能会随环境变化。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：图片只在本地处理，预设保存在浏览器本地；没有上传接口，也没有服务端保存原始输入的路径。
          </>
        ),
      },
    },
  ],
};

export const spotiBindContent: HandwrittenProjectContent = {
  title: "SpotiBind",
  subtitle: "媒体键、路由，以及“目标不可用就还给 macOS”",
  sections: [
    {
      id: "macos-媒体键路由器",
      title: "macOS 媒体键路由器",
      paragraphs: [
        <>
          SpotiBind 处理的是 macOS
          媒体按键进入应用之后的那一小段路由边界。它读取播放/暂停、下一首和上一首事件，在目标播放器、转发模式和辅助功能权限都准备好时，才把按键交给选中的播放器。
        </>,
        <>
          条件不满足时，原始事件留在 macOS
          默认路径。播放器不可用、转发关闭或权限撤销时，系统媒体键仍按默认方式工作。
        </>,
      ],
      facts: ["运行方式 · macOS 菜单栏应用", "主要对象 · 媒体键事件", "关注重点 · 路由与回退"],
    },
    {
      id: "条件满足才消费按键",
      title: "条件满足才消费按键",
      accents: [
        {
          kind: "commitLine",
          position: "after",
          items: ["媒体键", "路由", "播放器", "回退"],
        },
      ],
      sticky: {
        title: "条件不满足，按键还给 macOS",
        body: "只有权限、目标状态和模式都满足时才消费媒体键；启动中、不可用或超时都回到菜单状态。",
      },
      paragraphs: [
        <>
          自动模式按固定顺序判断目标：先看正在运行且可用的 Spotify、Fastpotify、Sonora 和
          Spotifly，再从已安装且可启动的播放器中选择第一个目标。需要稳定指向某个播放器时，也可以直接选择固定目标；选择{" "}
          <span className="hand-mono">Off</span> 则完全恢复 macOS 的默认行为。
        </>,
        <>
          SpotiBind 区分 Tap
          接收、目标选择和播放器交付三个状态。权限、目标状态和模式满足时，媒体键才会被消费；启动中、不可用或超时结果回到菜单状态。
        </>,
      ],
      principles: [
        "只在辅助功能权限和目标就绪时安装事件 Tap",
        "自动模式按固定顺序选择播放器",
        "固定模式直接指向指定播放器",
        "发送失败保持原路由，不重放已消费按键",
        "不保存原始输入内容",
      ],
    },
    {
      id: "一个媒体键怎么走",
      title: "一个媒体键怎么走",
      flow: ["媒体键", "Event Tap", "路由策略", "播放器适配", "菜单状态"],
      paragraphs: [
        <>
          Core Swift
          包只处理媒体事件解码、播放器选择和交付意图，不直接管理菜单栏生命周期、应用发现或 macOS
          权限。App 层负责观察进程、检查安装位置、启动目标和更新菜单状态，再把结果交回核心策略。
        </>,
        <>
          SpotiBind 用同一个媒体键模型连接不同的播放器适配器，但不强行抹平它们的输入差异。Spotify 和
          Sonora 使用按进程定向的键盘快捷键，Spotifly 使用其公开快捷键，Fastpotify 则通过公开的 CLI
          动词发送 <span className="hand-mono">play-pause</span>、
          <span className="hand-mono">next</span> 和 <span className="hand-mono">previous</span>。
        </>,
      ],
    },
    {
      id: "技术方案核心app-与适配器",
      title: "技术方案：核心、App 与适配器",
      accents: [
        {
          kind: "footnote",
          position: "after",
          content: "同步回调只读缓存的 readiness；启动和进程调用都在策略决定消费之后异步执行。",
        },
      ],
      diagram: {
        light: "/projects/diagrams/spoti-bind-handwritten-light.svg",
        dark: "/projects/diagrams/spoti-bind-handwritten-dark.svg",
        mobileLight: "/projects/diagrams/spoti-bind-handwritten-mobile-light.svg",
        mobileDark: "/projects/diagrams/spoti-bind-handwritten-mobile-dark.svg",
        alt: "SpotiBind 手绘技术方案",
        caption:
          "硬件媒体键进入 Event Tap，由 RoutingPolicy 决定透传或消费；就绪后由 PlayerSelectionResolver 选择播放器，再通过 PID 快捷键或 Fastpotify CLI 交付。",
        width: 1000,
        height: 570,
      },
      paragraphs: [
        <>
          SpotiBind 用 SwiftPM 把可测试的核心和薄菜单栏可执行文件分开。{" "}
          <span className="hand-mono">SpotiBindCore</span> 不依赖 AppKit 或
          SwiftUI，负责媒体键解码、路由策略、播放器选择和交付意图；App
          层只处理菜单栏、权限、进程发现和启动。
        </>,
        <>
          核心先识别 <span className="hand-mono">systemDefined</span> 媒体事件中的 NX key type
          16/17/18，并区分 press、release 和 repeat。{" "}
          <span className="hand-mono">RoutingPolicy</span>{" "}
          只有在转发开启、辅助功能已授权且目标可用时才消费按键；否则原事件直接回给 macOS。自动模式按
          Spotify、Fastpotify、Sonora、Spotifly
          的固定顺序选择可运行目标，再退到已安装且可启动的播放器。
        </>,
        <>
          App 层的 <span className="hand-mono">MediaKeyTapController</span> 用公开的{" "}
          <span className="hand-mono">CGEvent.tapCreate</span> 安装会话级事件 Tap，只过滤{" "}
          <span className="hand-mono">systemDefined</span> 媒体键 subtype；同步回调只读缓存的
          readiness，不阻塞进程启动。macOS 禁用 Tap 后进入 Tap
          Quarantine：保留模式、不自动重试，等辅助功能撤销并恢复后再重新安装。{" "}
          <span className="hand-mono">SystemPlayerRuntime</span> 用{" "}
          <span className="hand-mono">NSWorkspace</span> 发现和启动应用，用{" "}
          <span className="hand-mono">NSRunningApplication.activationPolicy</span> 判断 Sonora
          是否只有托盘图标，并通过 <span className="hand-mono">CGEvent.postToPid</span> 向选定 PID
          发送快捷键。
        </>,
        <>
          播放器适配器不强行抹平差异：Spotify、Sonora、Spotifly 走 PID 定向键盘快捷键，Fastpotify
          走公开 CLI 的 <span className="hand-mono">play-pause</span>、{" "}
          <span className="hand-mono">next</span> 和 <span className="hand-mono">previous</span>
          。Fastpotify 命令由 actor 串行化，进程调用只传 URL 和参数数组，不经过 shell；发送前还会用{" "}
          <span className="hand-mono">now-playing --raw</span> 探测可用性。冷启动有 10
          秒上限，Fastpotify 进程有 2 秒超时；一次物理按键最多产生一条命令，release/repeat
          不重复发送，失败只进菜单状态、不重放。
        </>,
        <>
          构建和验证走 SwiftPM、XCTest 与 macOS 脚本；发布产物是 macOS 13+ 的 universal DMG，Ad Hoc
          签名、不 notarized，不需要 root、System Extension、privileged helper 或 Apple Events
          权限。
        </>,
      ],
    },
    {
      id: "权限与失败",
      title: "权限与失败",
      paragraphs: [
        <>
          SpotiBind 只在具备辅助功能权限且目标已经就绪时安装事件 Tap。权限被撤销或 macOS 禁用事件
          Tap 后，应用移除或隔离当前 Tap，等待权限恢复；后台不进行无限重试，也不保存原始输入内容。
        </>,
        <>
          Fastpotify 的进程调用使用 URL 和参数数组，不经过 shell 展开。启动超时、CLI
          超时和播放器不可用都会转化为菜单状态，已消费的按键不在之后重放。
        </>,
      ],
      failures: [
        {
          label: "辅助功能权限撤销",
          body: "移除或隔离 Tap，等待权限恢复，不后台无限重试。",
        },
        {
          label: "播放器启动超时",
          body: "回到菜单状态；已消费的按键不重放。",
        },
        {
          label: "CLI 调用失败",
          body: "保持原目标与路由，菜单显示失败原因。",
        },
      ],
      redNote: "已消费的按键不重放 —— 失败只记录状态，不补发第二次。",
    },
    {
      id: "不接管播放器本身",
      title: "不接管播放器本身",
      paragraphs: [
        <>
          SpotiBind 不替代播放器本身，不做无限重试，也不经过 shell
          调用播放器；它不保存原始输入内容，也不让核心策略依赖真实桌面环境。
        </>,
      ],
      boundary: {
        no: [
          "不替代播放器本身",
          "不做无限重试",
          "不经过 shell 调用播放器",
          "不保存原始输入内容",
          "不让核心策略依赖真实桌面环境",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：每个播放器需要独立适配；辅助功能权限是硬前提，权限变化会直接影响路由是否可用。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：Fastpotify 调用使用 URL 和参数数组，不经过 shell
            展开；核心只维护事件解码、路由策略和交付意图，系统集成失败以普通状态返回 UI。
          </>
        ),
      },
    },
  ],
};

export const televyBackupContent: HandwrittenProjectContent = {
  title: "TelevyBackup",
  subtitle: "加密去重、Telegram MTProto，以及“密钥只留在守护进程”",
  sections: [
    {
      id: "加密去重备份到-telegram",
      title: "加密去重，备份到 Telegram",
      paragraphs: [
        <>
          TelevyBackup 是面向 macOS 的加密去重备份工具：把 Time Machine 备份盘或其他目录按 FastCDC
          分块，加密去重后上传到 Telegram。桌面状态栏应用、CLI 与守护进程共享配置、索引和 secrets
          边界，支持多个备份 target 与多个 Telegram endpoint。
        </>,
        <>
          它不是 Time Machine 的替代品，也不依赖专有云存储。备份块使用 XChaCha20-Poly1305
          加密后写入运营者控制的 Telegram 对话，SQLite
          记录快照、文件与块映射，支持恢复、校验和跨设备增量备份。
        </>,
      ],
      facts: [
        "运行方式 · macOS 应用 + Rust 守护进程",
        "主要对象 · 本地目录与 Telegram 存储",
        "关注重点 · 加密、去重与可恢复",
      ],
    },
    {
      id: "按块去重与端到端加密",
      title: "按块去重与端到端加密",
      accents: [
        {
          kind: "commitLine",
          position: "after",
          items: ["FastCDC 分块", "BLAKE3 哈希", "XChaCha20-Poly1305", "MTProto 上传"],
        },
      ],
      sticky: {
        title: "先按内容去重，再逐块加密",
        body: "去重使用块内容哈希；每个块加密时生成唯一随机 nonce，因此相同块只上传一次，同时保持密文彼此不同。",
      },
      paragraphs: [
        <>
          扫描阶段使用 FastCDC 把文件拆成内容定义分块，默认参数为{" "}
          <span className="hand-mono">min=1MiB</span>、 <span className="hand-mono">avg=4MiB</span>
          、 <span className="hand-mono">max=10MiB</span>
          ，都可以按需要调整。块哈希基于内容计算，因此相同块只上传一次；去重发生在加密之前，避免随机
          nonce 破坏去重。
        </>,
        <>
          每个块使用 XChaCha20-Poly1305 认证加密，上传格式为 version、24 字节 nonce 与
          ciphertext_and_tag，固定开销 41 bytes。SQLite
          索引记录快照、文件元数据、文件块序列、块哈希、对象 ID
          与加密元数据；索引文件本身也会加密分片上传。
        </>,
        <>
          当待上传对象数超过 10 个或总字节数超过 64 MiB 时，小对象会聚合为{" "}
          <span className="hand-mono">tgpack</span>，目标 64 MiB ± 8 MiB、hard max 128 MiB，以减少
          Telegram 对象数量和元数据开销。
        </>,
      ],
      principles: [
        "FastCDC 内容定义分块，默认 1 / 4 / 10 MiB",
        "块哈希用于去重，nonce 用于加密，两者分开",
        "每块唯一随机 nonce，XChaCha20-Poly1305 认证加密",
        "超过 10 个对象或 64 MiB 时触发 pack，目标 64 MiB ± 8 MiB，hard max 128 MiB",
        "SQLite 保存快照、文件、块序列与对象映射",
        "索引文件同样加密分片上传",
      ],
    },
    {
      id: "一次备份怎么走",
      title: "一次备份怎么走",
      flow: [
        "prepare / 远端索引",
        "扫描目标目录 / FastCDC 分块",
        "加密与去重",
        "上传缺失块 / pack",
        "写入并上传索引",
      ],
      paragraphs: [
        <>
          每次 <span className="hand-mono">backup run</span> 先并行执行{" "}
          <span className="hand-mono">prepare</span>
          ：默认只要 pinned bootstrap catalog 可用，prepare 会以远端 latest
          索引为准；本地索引缺失或落后于远端最新 manifest 时，下载并原子替换本地索引；首次备份或缺少
          pinned bootstrap 时跳过同步。 <span className="hand-mono">--no-remote-index-sync</span>{" "}
          可关闭远端同步、改用本地索引；同时做一次只读的{" "}
          <span className="hand-mono">local_quick_stats</span>
          ，估算源文件数与字节数供进度条使用。
        </>,
        <>
          扫描阶段生成临时快照
          filemap，按块写入加密对象；已存在的块按哈希跳过，只上传缺失块。上传阶段由{" "}
          <span className="hand-mono">max_concurrent_uploads</span> 限制并发，MTProto
          会话负责大对象的分片下载与断点续传。
        </>,
        <>
          备份完成后，索引文件也会分片加密上传。每次 backup、restore 或 verify 都会生成独立的 NDJSON
          日志文件，stdout 保持机器可解析的事件流；UI 进度使用单调递增的
          Scanned、BackedUp、UploadingCurrent 与 NeedUploadConfirmed 层。
        </>,
      ],
      sequence: [
        "prepare：index_sync + local_quick_stats",
        "scan：FastCDC 分块与去重",
        "upload：只传缺失块或 pack",
        "index：上传加密索引",
        "finish：保留策略与日志落盘",
      ],
      failures: [
        {
          label: "本地 quick stats 失败",
          body: "prepare 继续执行，进度回退为不确定状态；index_sync 的硬错误仍然阻塞。",
        },
        {
          label: "远端索引解密失败",
          body: "保留 bootstrap.decrypt_failed 错误并停止，不把错误当成空索引。",
        },
        {
          label: "网络中断或进程退出",
          body: "MTProto 下载缓存保存已完成分片，重试时不重复下载；上传失败按重试策略处理。",
        },
        {
          label: "索引缺失或损坏",
          body: "从 Telegram 的 pinned bootstrap catalog 与远端索引恢复，不依赖旧机器上的 SQLite。",
        },
      ],
      redNote: "远端索引同步失败不是空索引 —— 硬错误必须阻塞，不能悄悄重新开始。",
    },
    {
      id: "守护进程与-ipc-边界",
      title: "守护进程与 IPC 边界",
      paragraphs: [
        <>
          <span className="hand-mono">televybackupd</span>
          负责按小时或按天的定时任务、保留策略、状态快照和密钥边界。它由用户级 LaunchAgent
          管理，应用退出后仍可继续运行；GUI 在打开 popover 时可以 best-effort kickstart 守护进程。
        </>,
        <>
          桌面端与 CLI 不直接读取 Keychain、 <span className="hand-mono">vault.key</span> 或{" "}
          <span className="hand-mono">secrets.enc</span>；它们通过{" "}
          <span className="hand-mono">ipc/control.sock</span> 与{" "}
          <span className="hand-mono">vault.sock</span> 调用守护进程。状态面板通过{" "}
          <span className="hand-mono">status.sock</span> 接收 NDJSON{" "}
          <span className="hand-mono">StatusSnapshot</span>，超过 2 秒显示 stale，超过 10 秒显示
          disconnected。
        </>,
        <>
          生产默认只在 Keychain 保存一条 vault key（{" "}
          <span className="hand-mono">televybackup.vault_key</span>
          ），用于解密本地 secrets.enc；Telegram bot token、master key、MTProto API hash 与 session
          都放在加密 secrets store 中。开发模式可以禁用 Keychain 改用{" "}
          <span className="hand-mono">vault.key</span> 文件，但这是明确的安全性降级。
        </>,
      ],
      principles: [
        "守护进程是唯一访问 Keychain 与 secrets.enc 的组件",
        "GUI / CLI 只通过本地 IPC 读写控制与 vault",
        "状态快照经 status.sock 以 NDJSON 推送",
        "2 秒 stale，10 秒 disconnected",
        "定时备份由用户级 LaunchAgent 托管",
        "开发模式 vault.key 文件是安全性降级",
      ],
    },
    {
      id: "跨设备恢复与校验",
      title: "跨设备恢复与校验",
      paragraphs: [
        <>
          每次成功备份后，TelevyBackup 会更新并 pin 一份按 endpoint 加密的 bootstrap
          catalog；新设备不需要旧机器的 SQLite，就能用{" "}
          <span className="hand-mono">
            televybackup restore latest --target-id &lt;id&gt; --target &lt;path&gt;
          </span>{" "}
          恢复。pinned bootstrap 需要 Telegram 消息置顶能力，因此目标对话应是群组、频道或公开{" "}
          <span className="hand-mono">@username</span>，而不是 1:1 私聊。
        </>,
        <>
          跨设备增量备份依赖 pinned bootstrap 与正确导入的 master key（{" "}
          <span className="hand-mono">TBK1</span>
          ）；backup run 的 prepare
          会先同步远端最新索引，再扫描本地目录。恢复与校验流程从远端索引与块重组文件，并校验哈希与大小。
        </>,
        <>
          配置迁移使用 <span className="hand-mono">TBC2</span> 加密配置包：导出包含 Settings v2
          与所需 secrets，导入时用用户口令解密；MTProto session
          不导出，由新设备按需重新生成。导入前会做 dry-run
          与本地目录内容比对，再决定使用远端、保留本地或合并。
        </>,
      ],
      principles: [
        "bootstrap catalog 按 endpoint 加密并 pin 在 Telegram 对话",
        "新设备只需 master key 与 bootstrap，不依赖旧 SQLite",
        "恢复和校验走远端索引与块下载",
        "TBC2 配置包用用户口令加密，包含 TBK1",
        "MTProto session 不跨设备导出",
        "导入支持 dry-run 与目录重绑",
      ],
    },
    {
      id: "不把密钥交给桌面端",
      title: "不把密钥交给桌面端",
      paragraphs: [
        <>
          TelevyBackup 不替代 Time Machine
          的官方目标盘功能，不做块内字节级增量，也不提供多用户共享或远程 GC；v1
          的快照保留策略只裁剪本地索引，不删除远端数据。
        </>,
        <>
          严格 APFS 快照模式只覆盖需要一致时间点的卷：普通 live 模式不需要 FDA 或 root；启用 strict
          模式时，内嵌 Snapshot Access 应用与受限 root mount helper
          分别承担文件读取与挂载边界，任一组件不可用时备份 fail closed，而不是退回 live 目录。
        </>,
      ],
      boundary: {
        no: [
          "不替代 Time Machine 官方目标盘功能",
          "不做块内字节级增量，只做块级去重",
          "不提供多用户共享或远程 GC",
          "不让 GUI / CLI 直接访问 Keychain 或 secrets.enc",
          "严格 APFS 快照不可用时不用 live 目录兜底",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：跨设备恢复依赖 Telegram 消息置顶与正确的 master key；MTProto-only 意味着历史 Bot API
            备份需要重新备份；严格 APFS 模式需要一次性安装与 FDA 授权。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：Keychain 只保存 vault key；bot token、master key 与 MTProto session 保存在 secrets.enc
            中，由守护进程独占访问；备份块使用 XChaCha20-Poly1305 认证加密。
          </>
        ),
      },
    },
  ],
};
