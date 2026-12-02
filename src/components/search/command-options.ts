import type { CommandToolDescriptor } from "@/lib/command/contracts";
import { type CommandMatchFields, matchCommand } from "@/lib/command/match";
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
  match?: CommandMatchFields;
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

type ScoredOption = {
  option: CommandOption;
  score: number;
  strong: boolean;
  index: number;
};

function naturalOptions(text: string, principal: CommandPrincipal): CommandOption[] {
  const query = text.trim();
  const options: CommandOption[] = [
    {
      id: "ai-search",
      label: "AI 搜索",
      description: "使用 RAG 语义检索公开内容",
      icon: "tabler:sparkles",
      match: {
        key: ["ai-search"],
        zh: {
          primary: ["AI 搜索", "搜索", "检索"],
          secondary: ["使用 RAG 语义检索公开内容"],
        },
        en: {
          primary: ["ai search", "search", "rag", "semantic search"],
          secondary: ["search published content with rag"],
        },
      },
      action: { kind: "search", query },
    },
  ];
  if (principal !== "admin") return options;
  options.push(
    {
      id: "create-memo",
      label: "创建闪念",
      description: "把当前文字保存为未公开闪念",
      icon: "tabler:note",
      match: {
        key: ["create-memo"],
        zh: {
          primary: ["创建闪念", "闪念", "新建闪念"],
          secondary: ["把当前文字保存为未公开闪念"],
        },
        en: {
          primary: ["create memo", "memo", "note", "new memo"],
          secondary: ["save the current text as a private memo"],
        },
      },
      action: { kind: "create-memo", text: query },
    },
    {
      id: "create-post",
      label: "创建文章",
      description: "打开后台编辑器，当前文字作为标题",
      icon: "tabler:file-text",
      match: {
        key: ["create-post"],
        zh: {
          primary: ["创建文章", "文章", "新建文章"],
          secondary: ["打开后台编辑器，当前文字作为标题"],
        },
        en: {
          primary: ["create post", "post", "article", "draft", "new post"],
          secondary: ["open the admin editor with the current text as the title"],
        },
      },
      action: { kind: "create-post", title: query },
    }
  );
  return options;
}

function curatedOptions(
  text: string,
  principal: CommandPrincipal,
  currentContent: CommandContentRef | null,
  commandSurface: Set<string> | null | undefined
): CommandOption[] {
  const query = text.replace(/^>/, "").trim();
  const options: CommandOption[] = [
    {
      id: "new-post",
      label: "新建文章",
      description: "打开后台编辑器新建空文章",
      icon: "tabler:file-plus",
      match: {
        key: ["new-post"],
        zh: {
          primary: ["新建文章", "新文章"],
          secondary: ["打开后台编辑器新建空文章"],
        },
        en: {
          primary: ["new post", "new article", "create post", "blank post"],
          secondary: ["open the admin editor with an empty post"],
        },
      },
      adminOnly: true,
      action: { kind: "create-post", title: "" },
    },
    {
      id: "new-memo",
      label: "新建闪念",
      description: "输入正文后创建未公开闪念",
      icon: "tabler:note",
      match: {
        key: ["new-memo"],
        zh: {
          primary: ["新建闪念", "新闪念"],
          secondary: ["输入正文后创建未公开闪念"],
        },
        en: {
          primary: ["new memo", "create memo", "blank memo"],
          secondary: ["create a private memo from the body"],
        },
      },
      adminOnly: true,
      action: { kind: "compose", target: "memo" },
    },
  ];

  if (currentContent) {
    const resource = currentContent.kind;
    const label = resource === "post" ? "发布当前文章" : "发布当前闪念";
    options.push(
      {
        id: "publish-current",
        label,
        description: "先查看变更预览，再确认发布",
        icon: "tabler:send",
        match: {
          key: ["publish-current", `${resource}.publish`],
          zh: {
            primary: [label, "发布"],
            secondary: ["先查看变更预览，再确认发布"],
          },
          en: {
            primary: [`publish ${resource}`, "publish", "publish current"],
            secondary: ["preview changes before publishing"],
          },
        },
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
        match: {
          key: ["archive-current", `${resource}.archive`],
          zh: {
            primary: [resource === "post" ? "归档当前文章" : "归档当前闪念", "归档"],
            secondary: ["先查看变更预览，再确认归档"],
          },
          en: {
            primary: [`archive ${resource}`, "archive", "archive current"],
            secondary: ["preview changes before archiving"],
          },
        },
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
      match: {
        key: ["open-admin"],
        zh: {
          primary: ["进入管理后台", "进入后台管理", "管理后台", "后台", "控制台", "仪表盘", "管理"],
          secondary: ["打开后台仪表盘"],
        },
        en: {
          primary: ["admin", "dashboard", "console", "backend", "admin dashboard", "open admin"],
          secondary: ["open the admin dashboard"],
        },
      },
      adminOnly: true,
      action: { kind: "navigate", href: "/admin/dashboard" },
    },
    {
      id: "open-posts",
      label: "打开后台文章",
      description: "进入后台文章列表",
      icon: "tabler:list",
      match: {
        key: ["open-posts"],
        zh: {
          primary: ["打开后台文章", "后台文章", "文章列表"],
          secondary: ["进入后台文章列表"],
        },
        en: {
          primary: ["admin posts", "posts", "articles", "post list"],
          secondary: ["open the admin post list"],
        },
      },
      adminOnly: true,
      action: { kind: "navigate", href: "/admin/posts" },
    },
    {
      id: "open-memos",
      label: "打开后台闪念",
      description: "在后台内容编辑器中查看闪念文件",
      icon: "tabler:notes",
      match: {
        key: ["open-memos"],
        zh: {
          primary: ["打开后台闪念", "后台闪念", "闪念列表"],
          secondary: ["在后台内容编辑器中查看闪念文件"],
        },
        en: {
          primary: ["admin memos", "memos", "memo list"],
          secondary: ["view memo files in the admin content editor"],
        },
      },
      adminOnly: true,
      action: { kind: "navigate", href: "/admin/posts/editor" },
    },
    {
      id: "site-features",
      label: "站点功能",
      description: "打开后台站点功能配置",
      icon: "tabler:adjustments",
      match: {
        key: ["site-features"],
        zh: {
          primary: ["站点功能", "站点配置", "功能开关"],
          secondary: ["打开后台站点功能配置"],
        },
        en: {
          primary: ["site features", "features", "site config", "config", "toggles"],
          secondary: ["open the site feature settings"],
        },
      },
      adminOnly: true,
      action: { kind: "navigate", href: "/admin/site-features" },
    },
    {
      id: "curated-search",
      label: "搜索",
      description: "打开 AI 搜索",
      icon: "tabler:search",
      match: {
        key: ["curated-search"],
        zh: {
          primary: ["搜索", "检索"],
          secondary: ["打开 AI 搜索"],
        },
        en: {
          primary: ["search", "rag"],
          secondary: ["open ai search"],
        },
      },
      action: { kind: "search", query },
    }
  );

  return options.filter((option) => {
    if (option.adminOnly && principal !== "admin") return false;
    if (option.tool && commandSurface && !commandSurface.has(option.tool)) return false;
    return true;
  });
}

function toolOptions(tools: readonly CommandToolDescriptor[] | undefined): CommandOption[] {
  return (tools ?? []).map((tool): CommandOption => {
    const localized = TOOL_COMMAND_LABELS[tool.name];
    const label = localized?.label ?? tool.title;
    const description = localized?.description ?? tool.description;
    return {
      id: `tool-${tool.name}`,
      label,
      description,
      icon: tool.readOnly ? "tabler:eye" : "tabler:bolt",
      match: {
        key: [tool.name],
        zh: {
          primary: localized ? [localized.label] : [],
          secondary: [description],
        },
        en: {
          primary: [tool.title],
          secondary: [tool.description],
        },
      },
      action: {
        kind: "tool" as const,
        tool: tool.name,
        input: {},
        inputJsonSchema: tool.inputJsonSchema,
        generic: true,
      },
    };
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

function scoreOptions(options: CommandOption[], query: string): ScoredOption[] {
  return options.flatMap((option, index) => {
    const match = matchCommand(option.match, query);
    if (!match) return [];
    return [{ option, score: match.score, strong: match.strong, index }];
  });
}

function sortScored(scored: ScoredOption[], usage: CommandUsage | undefined): CommandOption[] {
  return [...scored]
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      const lastAt =
        (usage?.[right.option.id]?.lastAt ?? 0) - (usage?.[left.option.id]?.lastAt ?? 0);
      if (lastAt !== 0) return lastAt;
      const count = (usage?.[right.option.id]?.count ?? 0) - (usage?.[left.option.id]?.count ?? 0);
      if (count !== 0) return count;
      return left.index - right.index;
    })
    .map(({ option }) => option);
}

function plainOptions(
  text: string,
  principal: CommandPrincipal,
  currentContent: CommandContentRef | null,
  commandSurface: Set<string> | null | undefined,
  usage: CommandUsage | undefined
): CommandOption[] {
  const query = text.trim();
  if (!query) {
    if (principal !== "admin") return [];
    return sortByUsage(
      curatedOptions("", principal, currentContent, commandSurface).filter(
        (option) => option.id !== "curated-search"
      ),
      usage
    );
  }

  const natural = naturalOptions(query, principal);
  const curated = curatedOptions(text, principal, currentContent, commandSurface).filter(
    (option) => option.id !== "curated-search"
  );
  const matched = [
    ...scoreOptions(curated, query).filter((entry) => entry.strong),
    ...scoreOptions(natural, query)
      .filter((entry) => entry.strong)
      .map((entry) => ({ ...entry, index: entry.index + curated.length })),
  ];
  if (matched.length === 0) return natural;
  const matchedIds = new Set(matched.map((entry) => entry.option.id));
  return [...sortScored(matched, usage), ...natural.filter((option) => !matchedIds.has(option.id))];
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
        match: {
          key: [`compose-${composeMode}`],
          zh: {
            primary: [label],
            secondary: [composeMode === "memo" ? "当前文字作为闪念正文" : "当前文字作为文章标题"],
          },
          en: {
            primary: [composeMode === "memo" ? "memo" : "post"],
          },
        },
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
        match: {
          key: ["assistant-handoff"],
          zh: {
            primary: ["打开知识助手", "知识助手", "助手"],
            secondary: ["在浮动面板中继续提问"],
          },
          en: {
            primary: ["assistant", "ask"],
            secondary: ["continue in the floating assistant panel"],
          },
        },
        action: { kind: "assistant", prompt },
      },
    ];
  }

  if (text.trimStart().startsWith(">")) {
    const commandText = text.trimStart();
    const query = commandText.replace(/^>/, "").trim();
    const options = [
      ...curatedOptions(commandText, principal, currentContent, commandSurface),
      ...toolOptions(tools),
    ];
    if (!query) return sortByUsage(options, usage);
    return sortScored(scoreOptions(options, query), usage);
  }

  return plainOptions(text, principal, currentContent, commandSurface, usage);
}

export function commandOptionId(option: CommandOption) {
  return `command-option-${option.id}`;
}
