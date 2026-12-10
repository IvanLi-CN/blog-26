import type { HandwrittenProjectContent } from "./types";

export const kaisoumailContent: HandwrittenProjectContent = {
  title: "KaisouMail",
  subtitle: "临时邮箱、域名，以及“索引与正文分开存”",
  sections: [
    {
      id: "为什么不是脚本集合",
      title: "为什么不是脚本集合",
      paragraphs: [
        <>
          KaisouMail 用于管理临时邮箱、自有域名、邮件阅读、验证码提取和自动化凭据。Web 控制面与
          Cloudflare Worker、D1、R2 共同完成邮件接收和管理。
        </>,
        <>
          项目将 Web 控制面、API Worker、邮件接收 Worker 与 Cloudflare
          的存储能力组合起来，让自托管实例可以在不依赖独立邮件服务器的情况下完成从域名到消息阅读的完整链路。
        </>,
      ],
      facts: [
        "运行方式 · Cloudflare 产品",
        "主要对象 · 临时邮箱与域名",
        "关注重点 · 收件、阅读与清理",
      ],
    },
    {
      id: "设计理念索引与正文分开",
      title: "设计理念：索引与正文分开",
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
      id: "架构一封邮件怎么进来",
      title: "架构：一封邮件怎么进来",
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
      id: "边界它不做什么",
      title: "边界：它不做什么",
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
  subtitle: "静态前台、Console，以及“只发布通过校验的快照”",
  sections: [
    {
      id: "为什么不是普通博客",
      title: "为什么不是普通博客",
      paragraphs: [
        <>
          Ivan's Blog 由公开静态站和自包含 Console 应用组成。Astro 负责公开站与 Console
          SSR，Vite/React Admin SPA 负责 <span className="hand-mono">/admin/*</span>
          ，Console 进程同时提供运行时入口、API 和鉴权。SQLite 和 Drizzle 保存内容、状态与管理操作。
        </>,
        <>
          公开站输出静态、可缓存的页面；作者在 Console 后台处理内容和系统状态；EdgeOne 将公开站的
          API 与 fallback 指向
          Console。这个站本身也是项目之一，重点不只是博客界面，而是整条内容交付边界。
        </>,
      ],
      facts: ["运行方式 · 自托管内容系统", "主要对象 · 公开站与后台", "关注重点 · 快照与发布边界"],
    },
    {
      id: "设计理念公开快照是唯一出口",
      title: "设计理念：公开快照是唯一出口",
      sticky: {
        title: "公开站只读快照",
        body: "草稿、私有条目、缺少本地正文或媒体的记录不进入公开页面；构建阶段还会检查 slug、标题、标签和日期。",
      },
      paragraphs: [
        <>
          同步完成后，数据库承担可查询缓存与操作状态，公开站按发布规则重新组成快照。作者在本地
          Markdown 中调整
          frontmatter，后台显示同步结果，公开站只接收通过校验且满足可见性条件的版本。
        </>,
        <>
          RSS、Atom、JSON Feed、标签订阅和 Memos
          订阅都读取公开快照。搜索、网页阅读和订阅使用同一份发布结果，避免不同出口对“已发布”有不同理解。
        </>,
      ],
      principles: [
        "草稿与私有内容不进入公开页",
        "构建阶段检查 slug、标题、标签和日期",
        "搜索、阅读和订阅读同一份快照",
        "后台通过 API 操作，不直接改公开产物",
        "Demo 不写入真实数据库",
      ],
    },
    {
      id: "架构从本地-markdown-到公开页",
      title: "架构：从本地 Markdown 到公开页",
      flow: ["本地 Markdown", "同步与校验", "SQLite", "公开快照", "Astro 页面 / 订阅"],
      paragraphs: [
        <>
          当前内容源以本地文件系统为准。同步流程会扫描配置的 Markdown 根目录，解析 frontmatter
          和正文，验证内容项后写入数据库；后台可以触发同步、查看进度、读取来源状态和检查同步日志。
        </>,
        <>
          构建公开快照时，系统筛选已发布且公开的文章和 Memos，检查正文与本地媒体，再将结果交给 Astro
          页面和订阅源。搜索同时支持字面检索和语义检索，SQLite 维护{" "}
          <span className="hand-mono">posts_search_fts</span> 内容索引；embedding、向量或 reranker
          不可用时，系统使用文本搜索。
        </>,
      ],
    },
    {
      id: "搜索订阅与后台",
      title: "搜索、订阅与后台",
      paragraphs: [
        <>
          后台提供文章、评论、内容同步、标签、计划任务以及模型配置等管理入口，浏览器通过{" "}
          <span className="hand-mono">/api/admin/*</span> 与 Console 通信。对外公开的 Admin
          演示使用真实 SPA 路由和组件，只替换 API 为确定性的 mock 数据。
        </>,
        <>
          项目索引、公开文章和管理 Demo
          分别呈现工程边界、发布内容和操作流程。博客本身也作为公开项目维护：项目索引、文章、Memos、搜索和订阅都由同一套仓库持续演进。
        </>,
      ],
      failures: [
        {
          label: "缺少本地正文或媒体",
          body: "记录不进入公开快照；后台保留同步结果，等待作者补齐。",
        },
        {
          label: "语义检索不可用",
          body: "回退到文本搜索，搜索页面继续可用。",
        },
        {
          label: "Demo 与生产",
          body: "Demo 使用确定性 mock 数据，不写入真实数据库，也不要求访客登录。",
        },
      ],
      redNote: "公开站不读数据库 —— 只接收通过校验的发布快照。",
    },
    {
      id: "边界它不做什么",
      title: "边界：它不做什么",
      boundary: {
        no: [
          "不让公开站直接读数据库",
          "不发布未通过校验的内容",
          "不把 Admin Demo 写进真实库",
          "不依赖外部内容源（当前以本地文件为准）",
          "不让订阅和搜索各自维护一份发布判断",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：同一仓库里同时维护 Astro 静态站、Console SSR、React Admin
            和内容同步，运行时边界多；EdgeOne 与 Console 的职责划分需要持续维护。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：后台通过鉴权后的 API
            操作；公开快照在生成阶段完成可见性与媒体校验。管理员入口与公开阅读路径分离，Demo
            不接触生产数据。
          </>
        ),
      },
    },
  ],
};

export const pastePresetContent: HandwrittenProjectContent = {
  title: "PastePreset",
  subtitle: "粘贴、裁切，以及“图片不离开浏览器”",
  sections: [
    {
      id: "为什么不是在线图片工具",
      title: "为什么不是在线图片工具",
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
      id: "设计理念本地处理配置可复用",
      title: "设计理念：本地处理，配置可复用",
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
      id: "架构一张图怎么处理",
      title: "架构：一张图怎么处理",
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
      id: "边界它不做什么",
      title: "边界：它不做什么",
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
      id: "为什么不是播放器",
      title: "为什么不是播放器",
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
      id: "设计理念条件满足才消费按键",
      title: "设计理念：条件满足才消费按键",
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
      id: "架构一个媒体键怎么走",
      title: "架构：一个媒体键怎么走",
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
      id: "边界它不做什么",
      title: "边界：它不做什么",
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
