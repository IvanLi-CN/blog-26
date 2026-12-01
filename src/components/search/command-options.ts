import type { CommandToolDescriptor } from "@/lib/command/contracts";
import { TOOL_COMMAND_LABELS } from "@/lib/command/tool-command-labels";

export type CommandPrincipal = "admin" | "reader" | "visitor";

export type CommandContentRef = {
  kind: "post" | "memo";
  slug: string;
};

export type CommandAction =
  | { kind: "search"; query: string }
  | { kind: "navigate"; href: string }
  | { kind: "create-memo"; text: string }
  | { kind: "create-post"; title: string }
  | { kind: "assistant"; prompt: string }
  | { kind: "compose"; target: "memo" | "post" }
  | {
      kind: "tool";
      tool: string;
      input: Record<string, unknown>;
      success?: "reload" | "posts" | "memos";
      inputJsonSchema?: unknown;
      generic?: boolean;
    };

export type CommandOption = {
  id: string;
  label: string;
  description?: string;
  icon: string;
  keywords?: string;
  adminOnly?: boolean;
  tool?: string;
  disabled?: boolean;
  action: CommandAction;
};

export type ComposeMode = "memo" | "post" | null;

export type CommandUsage = Record<string, { count: number; lastAt: number }>;

type BuildOptionsInput = {
  text: string;
  principal: CommandPrincipal;
  currentContent: CommandContentRef | null;
  composeMode?: ComposeMode;
  commandSurface?: Set<string> | null;
  tools?: readonly CommandToolDescriptor[];
  usage?: CommandUsage;
};

function plainOptions(
  text: string,
  principal: CommandPrincipal,
  currentContent: CommandContentRef | null,
  commandSurface: Set<string> | null | undefined
): CommandOption[] {
  const query = text.trim();
  if (!query) {
    if (principal !== "admin") return [];
    return curatedOptions("", principal, currentContent, commandSurface).filter(
      (option) => option.id !== "curated-search"
    );
  }
  const options: CommandOption[] = [
    {
      id: "ai-search",
      label: "AI 搜索",
      description: "使用 RAG 语义检索公开内容",
      icon: "tabler:sparkles",
      keywords: "search rag 搜索",
      action: { kind: "search", query },
    },
  ];
  if (principal === "admin") {
    options.push(
      {
        id: "create-memo",
        label: "创建闪念",
        description: "把当前文字保存为未公开闪念",
        icon: "tabler:note",
        keywords: "memo 闪念 新建",
        action: { kind: "create-memo", text: query },
      },
      {
        id: "create-post",
        label: "创建文章",
        description: "打开后台编辑器，当前文字作为标题",
        icon: "tabler:file-text",
        keywords: "post 文章 新建 draft",
        action: { kind: "create-post", title: query },
      }
    );
  }
  return options;
}

function curatedOptions(
  text: string,
  principal: CommandPrincipal,
  currentContent: CommandContentRef | null,
  commandSurface: Set<string> | null | undefined
): CommandOption[] {
  const query = text.replace(/^>/, "").trim().toLowerCase();
  const options: CommandOption[] = [
    {
      id: "new-post",
      label: "新建文章",
      description: "打开后台编辑器新建空文章",
      icon: "tabler:file-plus",
      keywords: "post 文章 new",
      adminOnly: true,
      action: { kind: "create-post", title: "" },
    },
    {
      id: "new-memo",
      label: "新建闪念",
      description: "输入正文后创建未公开闪念",
      icon: "tabler:note",
      keywords: "memo 闪念 new",
      adminOnly: true,
      action: { kind: "compose", target: "memo" },
    },
  ];

  if (currentContent) {
    const resource = currentContent.kind;
    options.push(
      {
        id: "publish-current",
        label: resource === "post" ? "发布当前文章" : "发布当前闪念",
        description: "先查看变更预览，再确认发布",
        icon: "tabler:send",
        keywords: "publish 发布",
        adminOnly: true,
        tool: `${resource}.publish`,
        action: {
          kind: "tool",
          tool: `${resource}.publish`,
          input: { slug: currentContent.slug },
          success: "reload",
        },
      },
      {
        id: "archive-current",
        label: resource === "post" ? "归档当前文章" : "归档当前闪念",
        description: "先查看变更预览，再确认归档",
        icon: "tabler:archive",
        keywords: "archive 归档",
        adminOnly: true,
        tool: `${resource}.archive`,
        action: {
          kind: "tool",
          tool: `${resource}.archive`,
          input: { slug: currentContent.slug },
          success: resource === "post" ? "posts" : "memos",
        },
      }
    );
  }

  options.push(
    {
      id: "open-admin",
      label: "进入管理后台",
      description: "打开后台仪表盘",
      icon: "tabler:layout-dashboard",
      keywords: "admin dashboard console 后台 管理 控制台 进入",
      adminOnly: true,
      action: { kind: "navigate", href: "/admin/dashboard" },
    },
    {
      id: "open-posts",
      label: "打开后台文章",
      description: "进入后台文章列表",
      icon: "tabler:list",
      keywords: "admin posts 后台 文章",
      adminOnly: true,
      action: { kind: "navigate", href: "/admin/posts" },
    },
    {
      id: "open-memos",
      label: "打开后台闪念",
      description: "在后台内容编辑器中查看闪念文件",
      icon: "tabler:notes",
      keywords: "admin memos 后台 闪念",
      adminOnly: true,
      action: { kind: "navigate", href: "/admin/posts/editor" },
    },
    {
      id: "site-features",
      label: "站点功能",
      description: "打开后台站点功能配置",
      icon: "tabler:adjustments",
      keywords: "site features config 配置 开关",
      adminOnly: true,
      action: { kind: "navigate", href: "/admin/site-features" },
    },
    {
      id: "curated-search",
      label: "搜索",
      description: "打开 AI 搜索",
      icon: "tabler:search",
      keywords: "search 搜索",
      action: { kind: "search", query: text.replace(/^>/, "").trim() },
    }
  );

  return options.filter((option) => {
    if (option.adminOnly && principal !== "admin") return false;
    if (option.tool && commandSurface && !commandSurface.has(option.tool)) return false;
    if (!query) return true;
    return `${option.label} ${option.description ?? ""} ${option.keywords ?? ""}`
      .toLowerCase()
      .includes(query);
  });
}

function toolOptions(
  text: string,
  tools: readonly CommandToolDescriptor[] | undefined
): CommandOption[] {
  const query = text.replace(/^>/, "").trim().toLowerCase();
  return (tools ?? []).flatMap((tool): CommandOption[] => {
    const localized = TOOL_COMMAND_LABELS[tool.name];
    const label = localized?.label ?? tool.title;
    const description = localized?.description ?? tool.description;
    if (query && !`${label} ${description} ${tool.name}`.toLowerCase().includes(query)) {
      return [];
    }
    return [
      {
        id: `tool-${tool.name}`,
        label,
        description,
        icon: tool.readOnly ? "tabler:eye" : "tabler:bolt",
        keywords: `${tool.name} ${description}`,
        action: {
          kind: "tool" as const,
          tool: tool.name,
          input: {},
          inputJsonSchema: tool.inputJsonSchema,
          generic: true,
        },
      },
    ];
  });
}

function sortByUsage(options: CommandOption[], usage: CommandUsage | undefined): CommandOption[] {
  if (!usage) return options;
  return [...options].sort((left, right) => {
    const leftUsage = usage[left.id];
    const rightUsage = usage[right.id];
    const lastAt = (rightUsage?.lastAt ?? 0) - (leftUsage?.lastAt ?? 0);
    if (lastAt !== 0) return lastAt;
    return (rightUsage?.count ?? 0) - (leftUsage?.count ?? 0);
  });
}

export function buildCommandOptions({
  text,
  principal,
  currentContent,
  composeMode = null,
  commandSurface,
  tools,
  usage,
}: BuildOptionsInput): CommandOption[] {
  if (composeMode) {
    const label = composeMode === "memo" ? "创建闪念" : "创建文章";
    return [
      {
        id: `compose-${composeMode}`,
        label,
        description: composeMode === "memo" ? "当前文字作为闪念正文" : "当前文字作为文章标题",
        icon: composeMode === "memo" ? "tabler:note" : "tabler:file-text",
        disabled: !text.trim(),
        action:
          composeMode === "memo"
            ? { kind: "create-memo", text: text.trim() }
            : { kind: "create-post", title: text.trim() },
      },
    ];
  }

  if (text.startsWith("?") || text.startsWith("？")) {
    const prompt = text.slice(1).trim();
    return [
      {
        id: "assistant-handoff",
        label: prompt ? `交给知识助手：${prompt}` : "打开知识助手",
        description: "在浮动面板中继续提问",
        icon: "tabler:sparkles",
        action: { kind: "assistant", prompt },
      },
    ];
  }

  if (text.trimStart().startsWith(">")) {
    return sortByUsage(
      [
        ...curatedOptions(text.trimStart(), principal, currentContent, commandSurface),
        ...toolOptions(text.trimStart(), tools),
      ],
      usage
    );
  }

  if (!text.trim()) {
    return sortByUsage(plainOptions(text, principal, currentContent, commandSurface), usage);
  }
  return plainOptions(text, principal, currentContent, commandSurface);
}

export function commandOptionId(option: CommandOption) {
  return `command-option-${option.id}`;
}
