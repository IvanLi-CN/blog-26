export type ProjectDomain =
  | "gateways"
  | "control-planes"
  | "web-products"
  | "productivity-tools"
  | "hardware-product"
  | "device-control";

export type ProjectExternalLinkKind = "github" | "docs" | "demo" | "site";

export type ProjectPublicEntryKind = "site" | "demo" | "officialDocs" | "docs" | "repository";

export interface ProjectPublicEntry {
  kind: ProjectPublicEntryKind;
  label: string;
  href: string;
}

export interface ProjectPublicEntryKindDefinition {
  id: ProjectPublicEntryKind;
  label: string;
}

export interface ProjectStatusCatalogEntry extends ProjectPublicEntry {
  entryKey: string;
  projectSlug: string;
  projectTitle: string;
  domain: ProjectDomain;
}

export interface ProjectExternalLink {
  kind: ProjectExternalLinkKind;
  label: string;
  href: string;
}

export interface ProjectRelatedEntry {
  type: "post" | "memo";
  slug: string;
  label?: string;
}

export type ProjectPosterPattern =
  | "signal"
  | "rings"
  | "grid"
  | "beams"
  | "stack"
  | "ports"
  | "nodes";

export interface ProjectPosterDefinition {
  eyebrow: string;
  strapline: string;
  pattern: ProjectPosterPattern;
}

export interface ProjectCatalogItem {
  slug: string;
  title: string;
  domain: ProjectDomain;
  summary: string;
  heroSummary?: string;
  description: string;
  poster: ProjectPosterDefinition;
  links: ProjectExternalLink[];
  /** Semantic entry overrides. Legacy links remain the source for older catalog rows. */
  site?: string;
  demo?: string;
  officialDocs?: string;
  docs?: string;
  repository?: string;
  techTags: string[];
  featuredTags?: string[];
  highlights: string[];
  relatedEntries: ProjectRelatedEntry[];
  order: number;
}

export interface ProjectDomainDefinition {
  id: ProjectDomain;
  title: string;
  framing: string;
  leadLabel: string;
}

export interface ResolvedProjectRelatedEntry extends ProjectRelatedEntry {
  href: string;
  title: string | null;
  excerpt: string | null;
}

export type ProjectCatalog = readonly ProjectCatalogItem[];

const publicEntryMeta: Record<ProjectPublicEntryKind, { label: string }> = {
  site: { label: "项目站点" },
  demo: { label: "Demo" },
  officialDocs: { label: "官方文档" },
  docs: { label: "文档" },
  repository: { label: "开源仓库" },
};

/** Shared link-group projection used by status reports and other consumers. */
export const projectPublicEntryKindDefinitions: readonly ProjectPublicEntryKindDefinition[] = [
  { id: "site", label: publicEntryMeta.site.label },
  { id: "demo", label: publicEntryMeta.demo.label },
  { id: "officialDocs", label: publicEntryMeta.officialDocs.label },
  { id: "docs", label: publicEntryMeta.docs.label },
  { id: "repository", label: publicEntryMeta.repository.label },
];

/** Return the complete public destination projection used by every consumer. */
export function getProjectPublicEntries(project: ProjectCatalogItem): ProjectPublicEntry[] {
  const legacy = new Map(project.links.map((link) => [link.kind, link.href]));
  const values: Array<[ProjectPublicEntryKind, string | undefined]> = [
    ["site", project.site ?? legacy.get("site")],
    ["demo", project.demo ?? legacy.get("demo")],
    ["officialDocs", project.officialDocs ?? legacy.get("docs")],
    ["docs", project.docs],
    ["repository", project.repository ?? legacy.get("github")],
  ];

  return values
    .filter((entry): entry is [ProjectPublicEntryKind, string] => Boolean(entry[1]))
    .map(([kind, href]) => ({ kind, href, label: publicEntryMeta[kind].label }));
}

/** Return the normalized external-entry snapshot without internal project routes. */
export function getProjectStatusCatalogEntries(
  catalog: ProjectCatalog = projectCatalog
): ProjectStatusCatalogEntry[] {
  return catalog.flatMap((project) =>
    getProjectPublicEntries(project).map((entry) => ({
      ...entry,
      entryKey: `${project.slug}:${entry.kind}:${entry.href}`,
      projectSlug: project.slug,
      projectTitle: project.title,
      domain: project.domain,
    }))
  );
}

export const projectDomains: readonly ProjectDomainDefinition[] = [
  {
    id: "gateways",
    title: "网关",
    framing: "在请求路径上统一代理、转发与审计的服务入口。",
    leadLabel: "Gateways",
  },
  {
    id: "control-planes",
    title: "控制面",
    framing: "管理集群、容器与运行环境的控制面。",
    leadLabel: "Control Planes",
  },
  {
    id: "web-products",
    title: "Web 产品",
    framing: "面向访客的在线服务和内容站点。",
    leadLabel: "Web Product",
  },
  {
    id: "productivity-tools",
    title: "效率工具",
    framing: "把个人计算中的高频动作收束成轻量工具。",
    leadLabel: "Productivity Tools",
  },
  {
    id: "hardware-product",
    title: "硬件产品",
    framing: "从电路、固件到用户入口的完整设备交付。",
    leadLabel: "Hardware Build",
  },
  {
    id: "device-control",
    title: "设备控制",
    framing: "把设备能力整理成稳定、可操作的软件控制面。",
    leadLabel: "Control Plane",
  },
] as const;

function createLinks(
  repo: string,
  options: {
    docs?: string;
    demo?: string;
    site?: string;
  } = {}
): ProjectExternalLink[] {
  const links: ProjectExternalLink[] = [
    {
      kind: "github",
      label: "GitHub",
      href: `https://github.com/IvanLi-CN/${repo}`,
    },
  ];

  if (options.docs) {
    links.push({ kind: "docs", label: "Docs", href: options.docs });
  }
  if (options.demo) {
    links.push({ kind: "demo", label: "Demo", href: options.demo });
  }
  if (options.site) {
    links.push({ kind: "site", label: "Site", href: options.site });
  }

  return links;
}

export const projectCatalog: ProjectCatalog = [
  {
    slug: "token-ne",
    title: "Token ne",
    domain: "gateways",
    summary: "AI 编程代理的 Token 用量与成本观测网关。",
    heroSummary:
      "面向自部署环境的 OpenAI 兼容网关，在请求路径上记录模型、输入/输出/缓存 Token、延迟与单次成本，把 Agent 会话的真实支出收束到可查询的观测面。",
    description:
      "面向自部署环境的 OpenAI 兼容网关，在请求路径上记录模型、输入/输出/缓存 Token、延迟与单次成本，把 Agent 会话的真实支出收束到可查询的观测面。",
    poster: {
      eyebrow: "Token 观测",
      strapline: "一个网关，全面可视",
      pattern: "signal",
    },
    links: createLinks("token-ne", {
      demo: "https://ivanli-cn.github.io/token-ne/",
    }),
    techTags: [
      "AI",
      "Agent",
      "OpenAI-Compatible API",
      "LLM Observability",
      "Rust",
      "Go",
      "Axum",
      "PostgreSQL",
      "Caddy",
      "React",
      "Vite",
      "Prometheus",
    ],
    featuredTags: ["Rust", "Go"],
    highlights: [
      "把 Token、成本与延迟计量放在网关层，不依赖 Agent 的本地日志格式。",
      "Rust 数据面与控制面分离，版本化核心按加权流量切换。",
      "公开 Demo 覆盖实时、统计、请求、Upstreams 与系统页面。",
    ],
    relatedEntries: [],
    order: 101,
  },
  {
    slug: "tavily-hikari",
    title: "Tavily Hikari",
    domain: "gateways",
    summary: "Tavily 代理、Key 池与审计控制台。",
    description:
      "Tavily Hikari 是面向 Tavily 流量的 Rust + Axum 代理层，统一提供 MCP、HTTP API 与 tvly-hikari CLI 接入。控制面与数据面分开：Caddy 边缘把流量交给版本化 core 池，control 通过 Docker socket proxy 创建核心实例，并通过 Caddy admin Unix socket 加载加权路由，PostgreSQL 18 保存 Key、审计和配额。",
    poster: {
      eyebrow: "搜索代理",
      strapline: "额度、审计与团队入口",
      pattern: "nodes",
    },
    links: createLinks("tavily-hikari", {
      docs: "https://ivanli-cn.github.io/tavily-hikari/",
      demo: "https://ivanli-cn.github.io/tavily-hikari/storybook.html",
      site: "https://tavily.ivanli.cc/",
    }),
    techTags: [
      "AI",
      "Agent",
      "MCP",
      "CLI",
      "Tavily API",
      "Rust",
      "Axum",
      "Tokio",
      "SQLx",
      "PostgreSQL",
      "Caddy",
      "React",
      "TanStack Router",
      "PWA",
    ],
    highlights: [
      "MCP、HTTP API 与 tvly-hikari CLI 共用同一 Key 池与审计边界。",
      "控制面与数据面分开：Caddy 边缘加权转发到版本化 core 池。",
      "PostgreSQL 18 保存 Key、审计和配额；高匿头部白名单与分段对账。",
    ],
    relatedEntries: [],
    order: 102,
  },
  {
    slug: "kaisoumail",
    title: "KaisouMail",
    domain: "web-products",
    summary: "Cloudflare 临时邮箱控制台。",
    description:
      "这类工具最容易沦为脚本集合，但它被做成了完整的 Web 产品：既有面向访客的使用入口，也有可维护、可扩展的后台组织方式。",
    poster: {
      eyebrow: "临时邮箱",
      strapline: "收件、投递查看与公开前台",
      pattern: "rings",
    },
    links: createLinks("KaisouMail", {
      docs: "https://ivanli-cn.github.io/KaisouMail/",
      demo: "https://ivanli-cn.github.io/KaisouMail/storybook.html",
      site: "https://km.707979.xyz/",
    }),
    techTags: [
      "AI",
      "Cloudflare Workers",
      "Workers AI",
      "Cloudflare Pages",
      "Hono",
      "D1",
      "R2",
      "Email Routing",
      "React",
      "TypeScript",
    ],
    featuredTags: ["Cloudflare Workers", "TypeScript"],
    highlights: [
      "把临时邮箱能力做成可公开使用的产品面，而不是脚本工具。",
      "控制台、前台说明和组件演示都拆得比较清楚。",
      "适合展示 Cloudflare 平台能力如何被收束成产品化交付。",
    ],
    relatedEntries: [],
    order: 301,
  },
  {
    slug: "octo-rill",
    title: "OctoRill",
    domain: "web-products",
    summary: "关心项目的 Release 与活动工作区。",
    description:
      "OctoRill 面向需要持续关注一批项目的个人用户：把关心仓库的版本发布与活动状态、与“我”直接相关的获星与关注、按本地自然日生成的日报和 Inbox 入口收束到同一阅读路径。GitHub 仍是事实来源，评论、合并和通知处理回到 GitHub 完成。",
    poster: {
      eyebrow: "GitHub 工作台",
      strapline: "Release、日报与社交反馈",
      pattern: "grid",
    },
    links: createLinks("octo-rill", {
      docs: "https://ivanli-cn.github.io/octo-rill/",
      demo: "https://ivanli-cn.github.io/octo-rill/demo/",
      site: "https://octo-rill.ivanli.cc/",
    }),
    techTags: [
      "AI",
      "LLM API",
      "GitHub API",
      "GitHub OAuth",
      "Passkey",
      "LinuxDO",
      "Rust",
      "React",
      "Vite",
      "TanStack Router",
      "SQLite",
    ],
    highlights: [
      "Release 提供原文 / 润色两种阅读层。",
      "按用户本地自然日汇总项目更新、获星与关注，生成日报。",
      "GitHub OAuth 主登录，Passkey 补充，LinuxDO 可选绑定。",
    ],
    relatedEntries: [],
    order: 302,
  },
  {
    slug: "paste-preset",
    title: "PastePreset",
    domain: "productivity-tools",
    summary: "浏览器内的图片处理与预设工具。",
    description:
      "它强调的是“重复操作的前端产品化”：把零散、临时、每次都要手调的图像处理流程，变成可保存、可重复使用的轻量工具链。",
    poster: {
      eyebrow: "图像预设",
      strapline: "裁切、压缩与导出流程",
      pattern: "beams",
    },
    links: createLinks("paste-preset", {
      site: "https://paste-preset.ivanli.cc/",
    }),
    techTags: [
      "React",
      "TypeScript",
      "Vite",
      "Bun",
      "PWA",
      "Web Worker",
      "OffscreenCanvas",
      "Tailwind CSS",
    ],
    highlights: [
      "把高频图像处理动作做成浏览器内可复用预设。",
      "更接近个人生产力产品，而不是单次 demo。",
      "入口就是在线站点，适合直接体验产品形态。",
    ],
    relatedEntries: [],
    order: 402,
  },
  {
    slug: "spoti-bind",
    title: "SpotiBind",
    domain: "productivity-tools",
    summary: "macOS 菜单栏媒体键路由工具。",
    description:
      "SpotiBind 把播放、下一首和上一首按键交给指定播放器，同时提供自动路由、固定目标和启动位置配置。目标不可用时，按键会继续交给 macOS 的默认行为。",
    poster: {
      eyebrow: "媒体键控制",
      strapline: "把播放按键交给指定播放器",
      pattern: "signal",
    },
    links: createLinks("spoti-bind"),
    techTags: ["Swift", "macOS", "Event Tap API", "Accessibility API", "Menu Bar App"],
    featuredTags: ["Swift", "macOS"],
    highlights: [
      "在 Spotify、Fastpotify、Sonora 和 Spotifly 之间自动选择可用目标。",
      "支持固定播放器、关闭转发和从菜单栏直接控制播放。",
      "只有目标就绪时才消费媒体键，异常时保留 macOS 原有行为。",
    ],
    relatedEntries: [],
    order: 401,
  },
  {
    slug: "blog-26",
    title: "Ivan's Blog",
    domain: "web-products",
    summary: "供人类与授权 Agent 共用的个人知识库。",
    description:
      "Ivan's Blog 是一个由个人掌握、供人类与获授权 AI Agent 共同使用和持续积累的个人知识库。文章、Memos、项目、标签、资料与 Playbook 规则共享内容身份与访问边界，同时保留各自的权威来源；文章与 Memos 以本地 Markdown 为权威内容源，SQLite 与搜索索引是可重建投影，公开站只接收通过校验的发布快照。",
    poster: {
      eyebrow: "个人知识库",
      strapline: "人 + Agent 的共享知识",
      pattern: "stack",
    },
    links: createLinks("blog-26", {
      site: "https://ivanli.cc/",
    }),
    techTags: [
      "Astro",
      "React",
      "Bun",
      "TypeScript",
      "SQLite",
      "Drizzle ORM",
      "MCP",
      "FTS5",
      "Semantic Search",
      "AI",
      "Agent",
    ],
    highlights: [
      "人和授权 Agent 使用同一批知识，公开站只是选择性发布面。",
      "本地 Markdown 是权威源，SQLite、全文索引和向量数据是可重建投影。",
      "公开站、Console、Admin SPA 与 MCP 各自承担阅读、管理、运行和程序化访问。",
    ],
    relatedEntries: [],
    order: 303,
  },
  {
    slug: "loadlynx",
    title: "LoadLynx",
    domain: "hardware-product",
    summary: "STM32 与 ESP32-S3 驱动的便携式电子负载。",
    description:
      "它代表的是从电路、固件到控制面的整机思路：不仅关注负载本体的工作，还关心用户如何看见、调节和记录设备行为。",
    poster: {
      eyebrow: "电子负载",
      strapline: "量测、控制与联网整合",
      pattern: "signal",
    },
    links: createLinks("loadlynx", {
      site: "https://loadlynx.ivanli.cc/",
    }),
    techTags: [
      "Rust",
      "Embassy",
      "esp-hal",
      "STM32G431",
      "ESP32-S3",
      "Dual-MCU",
      "UART",
      "CBOR",
      "SLIP",
      "USB CDC",
      "Agent",
      "Harness",
    ],
    featuredTags: ["STM32G431", "ESP32-S3"],
    highlights: [
      "电子负载不只停留在原理验证，而是往完整设备体验推进。",
      "同时包含量测、控制、联网与控制面的协同设计。",
      "有公开站点可作为产品入口。",
    ],
    relatedEntries: [
      { type: "post", slug: "learn-note-electronic-load" },
      { type: "post", slug: "dian4-zi3-fu4-zai4-kai1-fa1-bi3-ji4" },
      { type: "post", slug: "dian4-zi3-fu4-zai4-rev3-kai1-fa1-bi3-ji4" },
    ],
    order: 501,
  },
  {
    slug: "mains-aegis",
    title: "Mains Aegis",
    domain: "hardware-product",
    summary: "面向 HomeLab 的可编程 UPS 系统。",
    description:
      "项目关注的不只是 UPS 硬件选型，还包括系统级的供电策略与对外控制入口。它更像一台可被软件理解的供电设备，而不是传统黑盒。",
    poster: {
      eyebrow: "UPS 系统",
      strapline: "供电策略与控制入口",
      pattern: "beams",
    },
    links: createLinks("mains-aegis", {
      site: "https://mains-aegis.ivanli.cc/",
    }),
    techTags: [
      "Rust no_std",
      "esp-hal",
      "ESP32-S3",
      "UPS",
      "BMS",
      "USB-C PD + PPS",
      "BQ40Z50-R2",
      "BQ25792",
      "TPS55288",
      "INA3221",
      "TMP112A",
      "Agent",
      "Harness",
    ],
    highlights: [
      "从供电器件选型一路连到系统行为设计。",
      "更强调“可控的电源系统”而不是单纯电池盒。",
      "公开站点能直接看到产品入口定位。",
    ],
    relatedEntries: [
      { type: "post", slug: "ups-design-hardware" },
      { type: "memo", slug: "tps55288-she4-ji4-yao4-dian3" },
    ],
    order: 502,
  },
  {
    slug: "isolappurr-usb-hub",
    title: "IsolaPurr USB Hub",
    domain: "hardware-product",
    summary: "带隔离与独立供电的 USB Hub。",
    description:
      "它延续了 USB Hub 原型探索，但产品目标更明确：独立供电、隔离保护、控制能力和真实使用场景都被纳入统一交付。",
    poster: {
      eyebrow: "隔离 Hub",
      strapline: "独立供电、隔离与桌面控制",
      pattern: "ports",
    },
    links: createLinks("isolappurr-usb-hub", {
      site: "https://isolapurr.ivanli.cc/",
    }),
    techTags: [
      "Rust no_std",
      "ESP32-S3",
      "CH334P",
      "CH224Q",
      "TPS55288",
      "USB Data Isolation",
      "Isolated DC-DC",
      "Tauri",
      "React",
      "Agent",
      "Harness",
    ],
    highlights: [
      "从隔离型 USB Hub 原型推进到更完整的产品表达。",
      "围绕供电安全、端口管理和实际桌面使用场景设计。",
      "已有独立产品站点，适合当成设备项目入口。",
    ],
    relatedEntries: [
      { type: "post", slug: "usb-hub-for-electronic-lovers" },
      { type: "post", slug: "usb-hub-for-electronic-lovers-rev-2" },
    ],
    order: 503,
  },
  {
    slug: "tuckmark",
    title: "Tuckmark",
    domain: "device-control",
    summary: "标签打印与自动化流程控制平面。",
    description:
      "它的价值不在标签打印本身，而在于把一个很容易散落到脚本、驱动和桌面小工具里的场景，重新包装成 agent-native 的控制工作面。",
    poster: {
      eyebrow: "标签控制",
      strapline: "打印任务、设备入口与代理流程",
      pattern: "grid",
    },
    links: createLinks("tuckmark", {
      site: "https://tuckmark.ivanli.cc/",
    }),
    techTags: [
      "Agent",
      "Harness",
      "MCP",
      "TypeScript",
      "Rust",
      "BLE GATT",
      "DEVD IPC",
      "Schema-Driven Templates",
    ],
    featuredTags: ["TypeScript", "Rust"],
    highlights: [
      "把打印这类零碎动作收束成可自动化的控制平面。",
      "更适合被代理和工作流调用，而不是只做人点按钮。",
      "公开入口已在线，方便直接理解产品方向。",
    ],
    relatedEntries: [],
    order: 601,
  },
  {
    slug: "flux-purr",
    title: "Flux Purr",
    domain: "device-control",
    summary: "嵌入式设备的固件与控制台基座。",
    description:
      "它更像一块设备软件基座：不是单一产品，而是为后续设备项目提供统一的控制约定、开发形态和本地联调路径。",
    poster: {
      eyebrow: "设备基座",
      strapline: "固件、控制台与本地 devd",
      pattern: "stack",
    },
    links: createLinks("flux-purr", {
      site: "https://flux-purr.ivanli.cc/",
      demo: "https://flux-purr-demo.ivanli.cc/",
    }),
    techTags: [
      "Rust",
      "ESP32-S3",
      "React",
      "TypeScript",
      "USB Serial",
      "Native IPC",
      "LAN HTTP",
      "EEPROM",
      "Agent",
      "Harness",
    ],
    highlights: [
      "把固件、控制台和本地服务端接口统一进一套仓库结构。",
      "适合作为设备类项目反复复用的软件底座。",
      "重点是开发与控制面一致性，不是单次硬件原型。",
    ],
    relatedEntries: [],
    order: 602,
  },
  {
    slug: "iso-usb-hub",
    title: "IsolaRail",
    domain: "device-control",
    summary: "四口 USB Hub 的设备控制平面。",
    description:
      "相比完整整机产品，它更偏设备控制平面本身：关注如何把 USB Hub 的硬件能力组织成对用户和工具都友好的操作界面。",
    poster: {
      eyebrow: "Hub 控制面",
      strapline: "端口、电源与状态可见",
      pattern: "ports",
    },
    links: createLinks("isolarail", {
      docs: "https://isolarail.ivanli.cc/docs/",
      site: "https://isolarail.ivanli.cc/",
    }),
    techTags: [
      "Rust",
      "ESP32-S3",
      "CH335F",
      "M24C64 EEPROM",
      "USB JSONL",
      "Native IPC",
      "LAN HTTP",
      "I²C",
      "Overcurrent Protection",
    ],
    highlights: [
      "把端口、电源、状态这些底层能力抬升为明确的控制面语义。",
      "适合作为 IsolaPurr 一类整机项目的软件前身或分层基座。",
      "说明你在设备项目里不是只做硬件，也持续经营控制入口。",
    ],
    relatedEntries: [
      { type: "post", slug: "build-a-2a2c-usb-hub-with-independent-power-supply-using-ch335f" },
    ],
    order: 603,
  },
  {
    slug: "xp",
    title: "XP",
    domain: "control-planes",
    summary: "自托管 Xray 集群控制面。",
    description:
      "它体现的是运维工具的产品化思路：不是只有配置文件，而是把跨主机资源和节点状态收束到一个更可持续维护的界面或流程里。",
    poster: {
      eyebrow: "Xray 运维",
      strapline: "多节点、多主机配置维护",
      pattern: "nodes",
    },
    links: createLinks("xp", {
      site: "https://xp.ivanli.cc/",
    }),
    techTags: [
      "Rust",
      "OpenRaft",
      "Xray gRPC",
      "HTTP2 Mesh",
      "VLESS + REALITY",
      "Shadowsocks 2022",
      "React",
      "PWA",
      "Docker",
      "Cloudflare Tunnel",
    ],
    featuredTags: ["Rust", "React"],
    highlights: [
      "聚焦多节点、多主机的运维复杂度，而不是单机脚本。",
      "强调长期维护和一致配置，而不是一次性部署。",
      "适合放在项目集里代表你的基础设施面工作。",
    ],
    relatedEntries: [{ type: "post", slug: "cloudflare-tunnel-for-intranet-penetration" }],
    order: 201,
  },
  {
    slug: "dockrev",
    title: "Dockrev",
    domain: "control-planes",
    summary: "Docker / Compose 更新与运维工具。",
    description:
      "它关注的是“小而长期”的运维负担：部署了很多服务以后，如何用更低认知成本看清哪些东西该更新、该重启、该回滚。",
    poster: {
      eyebrow: "Compose 运维",
      strapline: "版本、更新与维护动作",
      pattern: "stack",
    },
    links: createLinks("dockrev", {
      docs: "https://ivanli-cn.github.io/dockrev/",
      demo: "https://ivanli-cn.github.io/dockrev/demo/",
      site: "https://dockrev.ivanli.cc/",
    }),
    techTags: [
      "Rust",
      "Tokio",
      "Axum",
      "tracing",
      "Docker Engine API",
      "Docker Compose",
      "React",
      "TypeScript",
      "Vite",
      "Supervisor",
    ],
    highlights: [
      "面向自托管环境的日常维护，而不是重型容器平台。",
      "把版本和运维动作整理成更轻的使用面。",
      "有公开文档入口，适合直接了解工具边界。",
    ],
    relatedEntries: [{ type: "post", slug: "upgrade-all-in-one-pve-8-to-9-and-pbs-3-to-4" }],
    order: 203,
  },
  {
    slug: "oidrune",
    title: "Oidrune",
    domain: "gateways",
    summary: "基于 GitHub OIDC 的 Actions 通知网关。",
    description:
      "Oidrune 把 GitHub Actions 的工作流完成通知收束成一个无调用方密钥的网关：调用仓库只需复用固定版本的 workflow 并授予 id-token: write，网关负责身份校验、持久化接收、重试、死信和运营控制台。",
    poster: {
      eyebrow: "GitHub 通知",
      strapline: "OIDC 验证与异步告警投递",
      pattern: "signal",
    },
    links: createLinks("oidrune"),
    techTags: [
      "Cloudflare Workers",
      "GitHub Actions",
      "GitHub OIDC",
      "Telegram",
      "Hono",
      "TypeScript",
      "Bun",
      "D1",
      "Queues",
      "Cloudflare Access",
    ],
    featuredTags: ["Cloudflare Workers", "GitHub Actions"],
    highlights: [
      "调用仓库不需要保存 Telegram token、webhook secret 或 Oidrune 凭据。",
      "使用 owner/repository allowlist、可信 workflow SHA 和 GitHub-hosted runner 约束入口。",
      "接收、自动重试、DLQ 与运营控制台围绕同一条通知链路组织。",
    ],
    relatedEntries: [],
    order: 103,
  },
  {
    slug: "agent-vm",
    title: "Agent VM",
    domain: "control-planes",
    summary: "面向 Agent 会话的嵌套 Incus 容器环境。",
    heroSummary:
      "Agent VM 把一次性客户端、受保护控制服务、嵌套 Incus 工作环境和部署运维合同组合成一个可恢复的产品单元。",
    description:
      "它为 Agent 会话提供低成本、受租约约束的工作环境：客户端获取与释放会话，维护者通过管理台观察容量、VM、镜像和操作，部署人员通过蓝绿事务维护控制面。",
    poster: {
      eyebrow: "Agent 环境",
      strapline: "一台机器，一份租约",
      pattern: "stack",
    },
    links: createLinks("agent-vm"),
    techTags: [
      "Agent",
      "Harness",
      "Incus",
      "Go",
      "Gin",
      "React",
      "TypeScript",
      "Vite",
      "rqlite",
      "Caddy",
      "systemd",
      "OIDC",
    ],
    highlights: [
      "用嵌套 Incus 系统容器提供工作环境，不依赖 KVM 或 /dev/kvm。",
      "租约、generation、容量准入与 operation journal 由单一控制权威维护。",
      "蓝绿服务槽位、Deployd 和 rqlite 共同支撑可审计的维护与回滚。",
    ],
    relatedEntries: [],
    order: 202,
  },
  {
    slug: "televy-backup",
    title: "TelevyBackup",
    domain: "productivity-tools",
    summary: "macOS 加密去重备份到 Telegram 的桌面工具。",
    heroSummary:
      "TelevyBackup 是面向 macOS 的加密去重备份工具：本地守护进程扫描目标目录，按块去重并加密后写入 Telegram，支持多目标、增量备份与跨设备恢复。",
    description:
      "TelevyBackup 是面向 macOS 的加密去重备份工具：本地守护进程扫描目标目录，按块去重并加密后写入 Telegram，支持多目标、增量备份、跨设备恢复与配置导入导出；CLI 与桌面端只通过本地 IPC 调用守护进程，密钥访问由守护进程独占。",
    poster: {
      eyebrow: "加密备份",
      strapline: "去重、加密与跨设备恢复",
      pattern: "stack",
    },
    links: createLinks("televy-backup"),
    techTags: [
      "Rust",
      "Swift",
      "macOS",
      "Telegram",
      "MTProto",
      "SQLite",
      "Keychain",
      "Encryption",
      "Deduplication",
      "Daemon",
    ],
    featuredTags: ["Rust", "Swift"],
    highlights: [
      "把备份目标、加密密钥与 Telegram 存储收束到同一套本地配置和守护进程。",
      "按块去重与增量索引控制远端存储占用，支持跨设备恢复与验证。",
      "桌面端与 CLI 通过本地 IPC 使用守护进程，密钥只由守护进程访问 Keychain。",
    ],
    relatedEntries: [],
    order: 403,
  },
] as const;
