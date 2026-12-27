import { dump as dumpYaml } from "js-yaml";
import type {
  PlaybookDiffResult,
  PlaybookMirrorRetryResult,
  PlaybookObjectDetail,
  PlaybookObjectKind,
  PlaybookObjectSummary,
  PlaybookPreviewView,
  PlaybookPublishResult,
  PlaybookPullActionResult,
  PlaybookResourceView,
  PlaybookStatusResult,
} from "@/lib/admin-api-client";
import { parseFrontmatterDocument } from "@/lib/frontmatter-document";
import { buildPlaybookMergeRegions } from "@/lib/playbook/merge-regions";
import { recordWebDemoMutation } from "@/lib/web-demo-runtime";

type PlaybookDraftView = NonNullable<PlaybookObjectSummary["draft"]>;

function isDemoPlaybookKind(value: unknown): value is PlaybookObjectKind {
  return value === "topic" || value === "project" || value === "policy";
}

type DemoPlaybookObject = {
  key: string;
  kind: PlaybookObjectKind;
  slug: string;
  path: string;
  visibility: "public" | "private" | "unknown";
  baseHash: string;
  baseCommit: string;
  sourceText: string;
  draftText: string | null;
  record: Record<string, unknown> | null;
  resources: PlaybookResourceView[];
  draft: PlaybookDraftView | null;
};

const now = Date.UTC(2026, 0, 2, 9, 30, 0);

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sourcePath(kind: PlaybookObjectKind, slug: string) {
  if (kind === "topic") return `skills/style-playbook/references/topics/${slug}/TOPIC.md`;
  if (kind === "project") return `skills/style-playbook/references/projects/${slug}.md`;
  return `skills/policies/${slug}/SKILL.md`;
}

function formatDocument(frontmatter: Record<string, unknown>, body: string) {
  const yaml = dumpYaml(frontmatter, { lineWidth: -1, noRefs: true }).trimEnd();
  return `---\n${yaml}\n---\n${body.startsWith("\n") ? "" : "\n"}${body}`;
}

function resource(
  kind: PlaybookObjectKind,
  slug: string,
  relativePath: string,
  text: string
): PlaybookResourceView {
  const path =
    kind === "policy"
      ? `skills/policies/${slug}/${relativePath}`
      : `skills/style-playbook/references/${kind === "topic" ? "topics" : "projects"}/${slug}/${relativePath}`;
  return {
    path,
    relativePath,
    mime: "text/markdown",
    kind: "text",
    size: text.length,
    sha256: `demo-${relativePath.replace(/[^a-z0-9]/gi, "-")}`,
    text,
    base64: null,
  };
}

function makeObject(input: {
  kind: PlaybookObjectKind;
  slug: string;
  visibility: "public" | "private";
  frontmatter: Record<string, unknown>;
  body: string;
  draftBody?: string;
  record?: Record<string, unknown> | null;
  resources?: PlaybookResourceView[];
  draft?: boolean;
}): DemoPlaybookObject {
  const key = `${input.kind}:${input.slug}`;
  const sourceText = formatDocument({ slug: input.slug, ...input.frontmatter }, input.body);
  const object: DemoPlaybookObject = {
    key,
    kind: input.kind,
    slug: input.slug,
    path: sourcePath(input.kind, input.slug),
    visibility: input.visibility,
    baseHash: `demo-base-${input.slug}`,
    baseCommit: "demo-commit-0001",
    sourceText,
    draftText:
      input.draftBody === undefined
        ? null
        : formatDocument({ slug: input.slug, ...input.frontmatter }, input.draftBody),
    record: input.record ?? null,
    resources: input.resources ?? [],
    draft: null,
  };
  if (object.draftText !== null || input.draft) {
    object.draft = draftView(object, "update");
  }
  return object;
}

function draftView(
  object: DemoPlaybookObject,
  operation: PlaybookDraftView["operation"]
): PlaybookDraftView {
  return {
    key: object.key,
    kind: object.kind,
    slug: object.slug,
    effectiveSlug: object.slug,
    operation,
    targetSlug: null,
    baseHash: object.baseHash,
    baseCommit: object.baseCommit,
    status: "draft",
    commit: null,
    pushedHash: null,
    error: null,
    actor: "demo-admin",
    source: "admin",
    updatedAt: now,
  };
}

function topicObject(input: {
  slug: string;
  token: string;
  categories: string[];
  body: string;
  draftBody?: string;
  visibility?: "public" | "private";
  resources?: PlaybookResourceView[];
}) {
  const visibility = input.visibility ?? "public";
  return makeObject({
    kind: "topic",
    slug: input.slug,
    visibility,
    frontmatter: {
      token: input.token,
      catalog_visibility: visibility,
      catalog_categories: input.categories,
      routing: [{ group: "general", match: [input.slug] }],
    },
    body: input.body,
    draftBody: input.draftBody,
    resources: input.resources,
  });
}

function projectObject(input: {
  slug: string;
  name: string;
  description: string;
  body: string;
  stack: Record<string, string>;
  tags: string[];
  record?: Record<string, unknown>;
  draftBody?: string;
  visibility?: "public" | "private";
  resources?: PlaybookResourceView[];
}) {
  const visibility = input.visibility ?? "public";
  const record: Record<string, unknown> = {
    slug: input.slug,
    project: input.name,
    description: input.description,
    source: `https://example.com/${input.slug}`,
    catalog_visibility: visibility,
    source_visibility: visibility,
    stack: input.stack,
    insights: { tags: input.tags },
    ...input.record,
  };
  return makeObject({
    kind: "project",
    slug: input.slug,
    visibility,
    frontmatter: { description: input.description },
    body: input.body,
    draftBody: input.draftBody,
    record,
    resources: input.resources,
  });
}

function policyObject(input: {
  slug: string;
  name: string;
  description: string;
  primaryTopic: string;
  body: string;
  draftBody?: string;
  visibility?: "public" | "private";
  resources?: PlaybookResourceView[];
}) {
  const visibility = input.visibility ?? "public";
  return makeObject({
    kind: "policy",
    slug: input.slug,
    visibility,
    frontmatter: {
      name: input.name,
      description: input.description,
      visibility,
      primary_topic: input.primaryTopic,
    },
    body: input.body,
    draftBody: input.draftBody,
    resources: input.resources,
  });
}

const demoObjects: DemoPlaybookObject[] = [
  makeObject({
    kind: "topic",
    slug: "delivery",
    visibility: "public",
    frontmatter: {
      token: "可靠交付",
      catalog_visibility: "public",
      catalog_categories: ["delivery"],
      routing: [{ group: "general", match: ["delivery"] }],
    },
    body: "# Topic: 可靠交付\n\n## Definition\n\n稳定、可回滚的发布流程。\n",
    draftBody:
      "# Topic: 可靠交付\n\n## Definition\n\n稳定、可回滚的发布流程。\n\n## Demo draft\n\n这一段只存在于演示草稿。\n",
    resources: [
      resource(
        "topic",
        "delivery",
        "assets/checklist.md",
        "# 发布前检查\n\n- 冒烟测试\n- 回滚方案\n"
      ),
    ],
    draft: true,
  }),
  makeObject({
    kind: "project",
    slug: "alpha",
    visibility: "public",
    frontmatter: { description: "演示项目实践" },
    body: "# Alpha\n\n一个用于演示的项目实践快照。\n",
    record: {
      slug: "alpha",
      project: "Alpha",
      description: "演示项目实践",
      source: "https://example.com/alpha",
      catalog_visibility: "public",
      source_visibility: "public",
      stack: { runtime: "Bun", deploy: "Docker" },
      insights: { tags: ["bun", "docker"] },
    },
    resources: [],
  }),
  makeObject({
    kind: "policy",
    slug: "private-policy",
    visibility: "private",
    frontmatter: {
      name: "私有规则",
      description: "仅管理员可见的演示规则",
      visibility: "private",
      primary_topic: "delivery",
    },
    body: "# 私有规则\n\n这条规则不会进入公开投影。\n",
    draftBody: "# 私有规则\n\n这条规则不会进入公开投影。\n\n## 草稿补充\n\n仅管理员可见。\n",
    resources: [
      resource("policy", "private-policy", "assets/notes.md", "# 内部备注\n\n演示资源。\n"),
    ],
    draft: true,
  }),
  topicObject({
    slug: "testing",
    token: "测试策略",
    categories: ["quality"],
    body: "# Topic: 测试策略\n\n## Definition\n\n用分层测试覆盖行为契约，而不是堆叠端到端用例。\n\n## Layers\n\n- 单元测试：纯逻辑、边界与错误分支。\n- 集成测试：模块契约、数据库与文件系统。\n- E2E：关键用户路径，数量保持克制。\n\n## Practices\n\n- 失败用例先复现，再修复。\n- 测试数据可重建，不依赖共享环境残留。\n- 避免断言实现细节与日志文本。\n",
    resources: [
      resource("topic", "testing", "fixtures/strategy.md", "# 测试分层\n\n- 单元\n- 集成\n- E2E\n"),
    ],
  }),
  topicObject({
    slug: "code-review",
    token: "代码审查",
    categories: ["quality"],
    body: "# Topic: 代码审查\n\n## Goal\n\n在合并前发现设计偏差、隐藏耦合与回归风险。\n\n## Reviewer checklist\n\n- 变更是否解决根因，而不是压制症状。\n- 公共接口与调用方是否同步迁移。\n- 失败路径、边界输入与迁移脚本是否覆盖。\n- 测试失败时能否给出可诊断信息。\n",
    draftBody:
      "# Topic: 代码审查\n\n## Goal\n\n在合并前发现设计偏差、隐藏耦合与回归风险。\n\n## Reviewer checklist\n\n- 变更是否解决根因，而不是压制症状。\n- 公共接口与调用方是否同步迁移。\n- 失败路径、边界输入与迁移脚本是否覆盖。\n- 测试失败时能否给出可诊断信息。\n\n## Draft: 审查节奏\n\n- 单次审查控制在 400 行以内。\n- 高风险改动要求第二人复核。\n",
  }),
  topicObject({
    slug: "observability",
    token: "可观测性",
    categories: ["reliability"],
    body: "# Topic: 可观测性\n\n## Signals\n\n指标回答趋势，日志回答细节，追踪回答因果。\n\n## Rules\n\n- 每个后台任务都有完成、失败与耗时指标。\n- 日志使用稳定结构字段，不拼接自由文本。\n- 告警必须可操作，并附带运行手册链接。\n",
    resources: [
      resource(
        "topic",
        "observability",
        "dashboards/README.md",
        "# 仪表盘\n\n- 请求量\n- 错误率\n- 延迟\n"
      ),
    ],
  }),
  topicObject({
    slug: "incident-response",
    token: "事故响应",
    categories: ["reliability"],
    body: "# Topic: 事故响应\n\n## Phases\n\n发现 → 分级 → 止血 → 根因 → 复盘。\n\n## During\n\n- 指定单一指挥与对外沟通人。\n- 先恢复服务，再定位根因。\n- 每次操作写入时间线。\n\n## After\n\n- 复盘只讨论系统与流程，不追责个人。\n- 行动项带责任人与截止时间。\n",
    draftBody:
      "# Topic: 事故响应\n\n## Phases\n\n发现 → 分级 → 止血 → 根因 → 复盘。\n\n## During\n\n- 指定单一指挥与对外沟通人。\n- 先恢复服务，再定位根因。\n- 每次操作写入时间线。\n\n## After\n\n- 复盘只讨论系统与流程，不追责个人。\n- 行动项带责任人与截止时间。\n\n## Draft: 时间线模板\n\n- 14:02 发现告警\n- 14:05 确认影响面\n- 14:12 完成止血\n",
    resources: [
      resource(
        "topic",
        "incident-response",
        "templates/timeline.md",
        "# 时间线\n\n- 时间\n- 操作\n- 结果\n"
      ),
    ],
  }),
  topicObject({
    slug: "security",
    token: "安全基线",
    categories: ["security"],
    body: "# Topic: 安全基线\n\n## Baseline\n\n- 凭据只通过环境或密钥管理注入。\n- 最小权限，默认拒绝。\n- 依赖与镜像固定版本，并定期审计。\n- 敏感数据不进入日志与错误信息。\n\n## Review\n\n- 新增外部输入必须校验边界。\n- 权限变化需要记录理由。\n",
  }),
  topicObject({
    slug: "data-modeling",
    token: "数据建模",
    categories: ["data"],
    body: "# Topic: 数据建模\n\n## Approach\n\n- 先定义术语与不变量，再写表结构。\n- 迁移可前滚可回滚，禁止修改历史迁移。\n- 索引服务于查询，不服务于猜测。\n\n## Review\n\n- 唯一约束与空值语义是否明确。\n- 删除是软删除还是物理删除。\n",
    draftBody:
      "# Topic: 数据建模\n\n## Approach\n\n- 先定义术语与不变量，再写表结构。\n- 迁移可前滚可回滚，禁止修改历史迁移。\n- 索引服务于查询，不服务于猜测。\n\n## Review\n\n- 唯一约束与空值语义是否明确。\n- 删除是软删除还是物理删除。\n\n## Draft: 事件表与状态表\n\n- 事件表追加写入。\n- 状态表由投影维护。\n",
  }),
  topicObject({
    slug: "documentation",
    token: "文档写作",
    categories: ["docs"],
    visibility: "private",
    body: "# Topic: 文档写作\n\n## Audience\n\n按读者任务组织，而不是按实现目录组织。\n\n## Rules\n\n- 结论前置，命令可复制。\n- 变更同步更新引用与示例。\n- 每篇文档有明确负责人。\n",
    draftBody:
      "# Topic: 文档写作\n\n## Audience\n\n按读者任务组织，而不是按实现目录组织。\n\n## Rules\n\n- 结论前置，命令可复制。\n- 变更同步更新引用与示例。\n- 每篇文档有明确负责人。\n\n## Draft: 文档评审\n\n- 新文档先经过一次任务式走查。\n",
    resources: [
      resource("topic", "documentation", "assets/style.md", "# 风格\n\n- 一段一行\n- 术语一致\n"),
    ],
  }),
  topicObject({
    slug: "frontend-quality",
    token: "前端质量",
    categories: ["frontend"],
    body: "# Topic: 前端质量\n\n## Surfaces\n\n- 状态、可达性、响应式与视觉证据。\n- 组件边界清晰，交互由共享原语承载。\n\n## Verification\n\n- 移动与桌面尺寸都要检查。\n- 关键交互需要浏览器证据。\n",
  }),
  projectObject({
    slug: "beacon",
    name: "Beacon",
    description: "边缘任务队列与重试策略",
    stack: { runtime: "Bun", queue: "SQLite" },
    tags: ["queue", "retry"],
    body: "# Beacon\n\n边缘任务队列与重试策略。\n\n## Practice\n\n- 任务幂等，重试有上限。\n- 失败进入死信队列。\n",
    draftBody:
      "# Beacon\n\n边缘任务队列与重试策略。\n\n## Practice\n\n- 任务幂等，重试有上限。\n- 失败进入死信队列。\n\n## Draft: 重试窗口\n\n- 指数退避，上限 10 分钟。\n",
    resources: [
      resource(
        "project",
        "beacon",
        "notes/architecture.md",
        "# 架构\n\n- producer\n- worker\n- dead letter\n"
      ),
    ],
  }),
  projectObject({
    slug: "harbor",
    name: "Harbor",
    description: "静态站点交付与预览流程",
    stack: { framework: "Astro", deploy: "Docker" },
    tags: ["site", "preview"],
    body: "# Harbor\n\n静态站点交付与预览流程。\n\n## Practice\n\n- 构建产物与运行环境分离。\n- 预览链接不进入公开索引。\n",
  }),
  projectObject({
    slug: "ledger",
    name: "Ledger",
    description: "账务事件与对账流程",
    visibility: "private",
    stack: { runtime: "Bun", database: "Postgres" },
    tags: ["ledger", "reconciliation"],
    body: "# Ledger\n\n账务事件与对账流程。\n\n## Practice\n\n- 写入幂等，重复事件可检测。\n- 对账差异进入人工队列。\n",
    draftBody:
      "# Ledger\n\n账务事件与对账流程。\n\n## Practice\n\n- 写入幂等，重复事件可检测。\n- 对账差异进入人工队列。\n\n## Draft: 对账窗口\n\n- 每日 02:00 执行。\n",
  }),
  projectObject({
    slug: "quarry",
    name: "Quarry",
    description: "索引构建与检索流水线",
    stack: { language: "Rust", storage: "LMDB" },
    tags: ["search", "index"],
    body: "# Quarry\n\n索引构建与检索流水线。\n\n## Practice\n\n- 索引版本可回滚。\n- 重建期间保持读取可用。\n",
  }),
  projectObject({
    slug: "atlas",
    name: "Atlas",
    description: "调度与容量治理",
    stack: { runtime: "Go", orchestration: "Kubernetes" },
    tags: ["scheduling", "capacity"],
    body: "# Atlas\n\n调度与容量治理。\n\n## Practice\n\n- 容量准入先于调度。\n- 变更窗口避开高峰。\n",
    draftBody:
      "# Atlas\n\n调度与容量治理。\n\n## Practice\n\n- 容量准入先于调度。\n- 变更窗口避开高峰。\n\n## Draft: 容量准入\n\n- 预留 20% 余量。\n",
  }),
  policyObject({
    slug: "release-gate",
    name: "发布门禁",
    description: "发布前必须满足的检查",
    primaryTopic: "delivery",
    body: "# 发布门禁\n\n发布前必须满足的检查。\n\n## Gate\n\n- 关键测试通过。\n- 回滚方案已确认。\n- 观测面板就绪。\n",
    draftBody:
      "# 发布门禁\n\n发布前必须满足的检查。\n\n## Gate\n\n- 关键测试通过。\n- 回滚方案已确认。\n- 观测面板就绪。\n\n## Draft: 灰度\n\n- 5% → 25% → 100%。\n",
  }),
  policyObject({
    slug: "secret-handling",
    name: "密钥处理",
    description: "凭据的注入与轮换规则",
    visibility: "private",
    primaryTopic: "security",
    body: "# 密钥处理\n\n## Rules\n\n- 不入库、不入日志、不进仓库。\n- 轮换有记录。\n",
  }),
  policyObject({
    slug: "dependency-review",
    name: "依赖审查",
    description: "新增依赖的审查要求",
    primaryTopic: "security",
    body: "# 依赖审查\n\n## Rules\n\n- 新增依赖说明用途与替代方案。\n- 锁定版本，定期升级。\n- 许可证与供应链风险先审。\n",
  }),
  policyObject({
    slug: "docs-style",
    name: "文档风格",
    description: "面向读者的写作与示例规范",
    primaryTopic: "documentation",
    body: "# 文档风格\n\n## Rules\n\n- 段落一段一行。\n- 命令与结果分开呈现。\n- 避免修订标记。\n",
    draftBody:
      "# 文档风格\n\n## Rules\n\n- 段落一段一行。\n- 命令与结果分开呈现。\n- 避免修订标记。\n\n## Draft: 术语\n\n- 首次出现给出定义。\n",
  }),
  policyObject({
    slug: "incident-comms",
    name: "事故沟通",
    description: "事故期间的对外沟通节奏",
    visibility: "private",
    primaryTopic: "incident-response",
    body: "# 事故沟通\n\n## Rules\n\n- 固定节奏更新状态。\n- 先说明影响与下一步。\n- 未经确认不猜测根因。\n",
  }),
];

interface DemoInitialObject {
  key: string;
  kind: PlaybookObjectKind;
  slug: string;
  path: string;
  sourceText: string;
  baseHash: string;
  baseCommit: string;
}

interface DemoDeletedObject extends DemoInitialObject {
  remoteText: string;
  baseText: string;
  remoteHash: string;
  visibility: DemoPlaybookObject["visibility"];
  draftText: string | null;
  record: DemoPlaybookObject["record"];
  resources: DemoPlaybookObject["resources"];
  draft: DemoPlaybookObject["draft"];
}

function demoInitialSnapshot(object: DemoPlaybookObject): DemoInitialObject {
  return {
    key: object.key,
    kind: object.kind,
    slug: object.slug,
    path: object.path,
    sourceText: object.sourceText,
    baseHash: object.baseHash,
    baseCommit: object.baseCommit,
  };
}

const demoInitialObjects = new Map(
  demoObjects.map((object) => [object.key, demoInitialSnapshot(object)])
);
const demoDeletedObjects = new Map<string, DemoDeletedObject>();

const demoBatches: PlaybookStatusResult["batches"] = [
  {
    batch: {
      id: "demo-batch-0001",
      actor: "demo-admin",
      source: "admin",
      status: "published" as const,
      commit: "demo-commit-0002",
      revision: 1,
      mirrorStatus: "mirrored" as const,
      mirrorCommit: "demo-commit-0002",
      mirrorError: null,
      errorCode: null,
      error: null,
      createdAt: now - 86_400_000,
      completedAt: now - 86_390_000,
      durationMs: 10_000,
    },
    items: [
      {
        batchId: "demo-batch-0001",
        key: "topic:delivery",
        kind: "topic",
        slug: "delivery",
        action: "update",
        status: "pushed",
        baseHash: "demo-base-delivery",
        baseCommit: "demo-commit-0001",
        commit: "demo-commit-0002",
        hash: "demo-hash-delivery",
        errorCode: null,
        error: null,
        path: "skills/style-playbook/references/topics/delivery/TOPIC.md",
        startedAt: now - 86_400_000,
        finishedAt: now - 86_396_000,
      },
      {
        batchId: "demo-batch-0001",
        key: "topic:testing",
        kind: "topic",
        slug: "testing",
        action: "update",
        status: "pushed",
        baseHash: "demo-base-testing",
        baseCommit: "demo-commit-0001",
        commit: "demo-commit-0002",
        hash: "demo-hash-testing",
        errorCode: null,
        error: null,
        path: "skills/style-playbook/references/topics/testing/TOPIC.md",
        startedAt: now - 86_400_000,
        finishedAt: now - 86_395_000,
      },
      {
        batchId: "demo-batch-0001",
        key: "project:alpha",
        kind: "project",
        slug: "alpha",
        action: "update",
        status: "pushed",
        baseHash: "demo-base-alpha",
        baseCommit: "demo-commit-0001",
        commit: "demo-commit-0002",
        hash: "demo-hash-alpha",
        errorCode: null,
        error: null,
        path: "skills/style-playbook/references/projects/alpha.md",
        startedAt: now - 86_400_000,
        finishedAt: now - 86_394_000,
      },
    ],
  },
  {
    batch: {
      id: "demo-batch-0002",
      actor: "demo-admin",
      source: "admin",
      status: "published" as const,
      commit: "demo-commit-0002",
      revision: 2,
      mirrorStatus: "failed" as const,
      mirrorCommit: null,
      mirrorError: "远端提交被拒绝",
      errorCode: null,
      error: null,
      createdAt: now - 259_200_000,
      completedAt: now - 259_190_000,
      durationMs: 10_000,
    },
    items: [
      {
        batchId: "demo-batch-0002",
        key: "project:ledger",
        kind: "project",
        slug: "ledger",
        action: "update",
        status: "pushed",
        baseHash: "demo-base-ledger",
        baseCommit: "demo-commit-0001",
        commit: "demo-commit-0002",
        hash: "demo-hash-ledger",
        errorCode: null,
        error: null,
        path: "skills/style-playbook/references/projects/ledger.md",
        startedAt: now - 259_200_000,
        finishedAt: now - 259_195_000,
      },
    ],
  },
  {
    batch: {
      id: "demo-batch-0003",
      actor: "demo-admin",
      source: "admin",
      status: "published" as const,
      commit: "demo-commit-0001",
      revision: 3,
      mirrorStatus: "mirrored" as const,
      mirrorCommit: "demo-commit-0001",
      mirrorError: null,
      errorCode: null,
      error: null,
      createdAt: now - 604_800_000,
      completedAt: now - 604_790_000,
      durationMs: 10_000,
    },
    items: [
      {
        batchId: "demo-batch-0003",
        key: "topic:security",
        kind: "topic",
        slug: "security",
        action: "update",
        status: "pushed",
        baseHash: "demo-base-security",
        baseCommit: "demo-commit-0000",
        commit: "demo-commit-0001",
        hash: "demo-hash-security",
        errorCode: null,
        error: null,
        path: "skills/style-playbook/references/topics/security/TOPIC.md",
        startedAt: now - 604_800_000,
        finishedAt: now - 604_797_000,
      },
      {
        batchId: "demo-batch-0003",
        key: "policy:release-gate",
        kind: "policy",
        slug: "release-gate",
        action: "update",
        status: "pushed",
        baseHash: "demo-base-release-gate",
        baseCommit: "demo-commit-0000",
        commit: "demo-commit-0001",
        hash: "demo-hash-release-gate",
        errorCode: null,
        error: null,
        path: "skills/policies/release-gate/SKILL.md",
        startedAt: now - 604_800_000,
        finishedAt: now - 604_796_000,
      },
    ],
  },
] satisfies PlaybookStatusResult["batches"];

function nextDemoRevision() {
  return Math.max(0, ...demoBatches.map((entry) => entry.batch.revision ?? 0)) + 1;
}

const demoAdopted: NonNullable<PlaybookStatusResult["adopted"]> = {
  provider: "github",
  repository: "IvanLi-CN/style-playbook-skills",
  ref: "main",
  commit: "demo-commit-0001",
  contentHash: "demo-content-hash",
  adoptedAt: now,
  checkedAt: now,
};

const demoDrift: PlaybookStatusResult["drift"] = {
  state: "none",
  candidateCommit: "demo-commit-0001",
  checkedAt: now,
  message: null,
};

interface DemoPullState {
  localText: string;
  localHash: string;
  baselineHash: string;
  remoteHash: string;
  state: "synced" | "to-push";
}

const demoPullStates = new Map<string, DemoPullState>();

function demoObjectSource(kind: PlaybookObjectKind, slug: string) {
  const object = demoObjects.find((entry) => entry.kind === kind && entry.slug === slug);
  if (!object) throw new Error(`Demo Playbook object is missing: ${kind}:${slug}`);
  return object.sourceText;
}

const DEMO_TESTING_BASE = demoObjectSource("topic", "testing");
let DEMO_TESTING_REMOTE = DEMO_TESTING_BASE.replace(
  "## Practices\n",
  "## Practices\n\n- 远端补充：每次变更运行相关测试。\n"
);
const DEMO_ALPHA_BASE = demoObjectSource("project", "alpha");
const DEMO_ALPHA_LINE = "一个用于演示的项目实践快照。";
const DEMO_ALPHA_LINES = DEMO_ALPHA_BASE.split("\n");
const DEMO_ALPHA_LINE_NUMBER =
  DEMO_ALPHA_LINES.indexOf(DEMO_ALPHA_LINE) -
  DEMO_ALPHA_LINES.findIndex((line, index) => index > 0 && line === "---");
const DEMO_ALPHA_LOCAL = DEMO_ALPHA_BASE.replace(
  DEMO_ALPHA_LINE,
  "一个用于演示的项目实践快照，镜像失败不阻塞阅读。"
);
let DEMO_ALPHA_REMOTE = DEMO_ALPHA_BASE.replace(
  DEMO_ALPHA_LINE,
  "一个用于演示的项目实践快照，并记录批次 ID。"
);
const DEMO_ALPHA_ABSOLUTE_LINE = DEMO_ALPHA_LINES.indexOf(DEMO_ALPHA_LINE);

// Keep the demo object detail consistent with the conflict surface shown before any pull.
const demoAlphaObject = demoObjects.find(
  (entry) => entry.kind === "project" && entry.slug === "alpha"
);
if (demoAlphaObject) demoAlphaObject.sourceText = DEMO_ALPHA_LOCAL;

function syncDemoPullStateAfterPublish(object: DemoPlaybookObject) {
  if (object.key !== "topic:testing" && object.key !== "project:alpha") return;
  const existing = demoPullStates.get(object.key);
  if (!existing) return;
  const remote = object.key === "topic:testing" ? DEMO_TESTING_REMOTE : DEMO_ALPHA_REMOTE;
  const synced = object.sourceText === remote;
  demoPullStates.set(object.key, {
    localText: object.sourceText,
    localHash: synced ? existing.remoteHash : `demo-published-${object.slug}`,
    baselineHash: existing.baselineHash,
    remoteHash: existing.remoteHash,
    state: synced ? "synced" : "to-push",
  });
}

function demoDeletionSnapshot(object: DemoPlaybookObject): DemoDeletedObject {
  const initial = demoInitialObjects.get(object.key) ?? demoInitialSnapshot(object);
  const baseFields = {
    visibility: object.visibility,
    draftText: object.draftText,
    record: object.record,
    resources: object.resources,
    draft: object.draft,
  };
  if (object.key !== "topic:testing" && object.key !== "project:alpha") {
    return {
      ...initial,
      ...baseFields,
      remoteText: initial.sourceText,
      baseText: initial.sourceText,
      remoteHash: initial.baseHash,
    };
  }
  const state = demoPullStates.get(object.key);
  const remoteText = object.key === "topic:testing" ? DEMO_TESTING_REMOTE : DEMO_ALPHA_REMOTE;
  const initialBaseText = object.key === "topic:testing" ? DEMO_TESTING_BASE : DEMO_ALPHA_BASE;
  const baselineHash = state?.baselineHash ?? initial.baseHash;
  return {
    ...initial,
    ...baseFields,
    remoteText,
    baseText: state && state.baselineHash === state.remoteHash ? remoteText : initialBaseText,
    baseHash: baselineHash,
    baseCommit: state ? "demo-remote-commit" : initial.baseCommit,
    remoteHash:
      state?.remoteHash ??
      (object.key === "topic:testing" ? "demo-remote-testing" : "demo-remote-alpha"),
  };
}

function applyDemoMirror(batch: (typeof demoBatches)[number]) {
  for (const item of batch.items) {
    if (item.action === "delete") {
      demoDeletedObjects.delete(item.key);
      demoInitialObjects.delete(item.key);
      demoPullStates.delete(item.key);
      continue;
    }
    const object = findObject(item.kind, item.slug);
    if (!object) continue;
    if (object.key === "topic:testing" || object.key === "project:alpha") {
      if (object.key === "topic:testing") DEMO_TESTING_REMOTE = object.sourceText;
      else DEMO_ALPHA_REMOTE = object.sourceText;
      const hash = `demo-mirrored-${object.slug}`;
      demoPullStates.set(object.key, {
        localText: object.sourceText,
        localHash: hash,
        baselineHash: hash,
        remoteHash: hash,
        state: "synced",
      });
      object.baseHash = hash;
      object.baseCommit = "demo-commit-0004";
      continue;
    }
    demoInitialObjects.set(object.key, demoInitialSnapshot(object));
  }
}

function demoAlphaConflict(object: DemoPlaybookObject) {
  const localLine = object.sourceText.split("\n")[DEMO_ALPHA_ABSOLUTE_LINE] ?? object.sourceText;
  const remoteLine = DEMO_ALPHA_REMOTE.split("\n")[DEMO_ALPHA_ABSOLUTE_LINE] ?? DEMO_ALPHA_REMOTE;
  return {
    id: `${object.key}|${object.path}|body||${DEMO_ALPHA_LINE_NUMBER}`,
    key: object.key,
    kind: object.kind,
    slug: object.slug,
    path: object.path,
    target: "body" as const,
    field: null,
    section: "Alpha",
    base: DEMO_ALPHA_LINE,
    remote: remoteLine,
    local: localLine,
    baseLine: DEMO_ALPHA_LINE_NUMBER,
    remoteLine: DEMO_ALPHA_LINE_NUMBER,
    localLine: DEMO_ALPHA_LINE_NUMBER,
  };
}

function demoTestingFileConflict(object: DemoPlaybookObject) {
  return {
    id: `${object.key}|file`,
    key: object.key,
    kind: object.kind,
    slug: object.slug,
    path: object.path,
    target: "file" as const,
    field: null,
    section: null,
    base: DEMO_TESTING_BASE,
    remote: DEMO_TESTING_REMOTE,
    local: object.sourceText,
    baseLine: null,
    remoteLine: null,
    localLine: null,
  };
}

const demoAudits: PlaybookStatusResult["audits"] = [
  {
    id: "demo-audit-0001",
    batchId: "demo-batch-0001",
    actor: "demo-admin",
    source: "admin",
    action: "publish",
    kind: "topic",
    slug: "delivery",
    result: "success",
    baseHash: "demo-base-delivery",
    commit: "demo-commit-0002",
    errorCode: null,
    error: null,
    reason: null,
    startedAt: now - 86_400_000,
    finishedAt: now - 86_390_000,
    durationMs: 10_000,
  },
  {
    id: "demo-audit-0002",
    batchId: "demo-batch-0002",
    actor: "demo-admin",
    source: "admin",
    action: "publish",
    kind: "project",
    slug: "ledger",
    result: "success",
    baseHash: "demo-base-ledger",
    commit: "demo-commit-0002",
    errorCode: null,
    error: null,
    reason: null,
    startedAt: now - 259_200_000,
    finishedAt: now - 259_190_000,
    durationMs: 10_000,
  },
  {
    id: "demo-audit-0003",
    batchId: "demo-batch-0003",
    actor: "demo-admin",
    source: "admin",
    action: "publish",
    kind: "topic",
    slug: "security",
    result: "success",
    baseHash: "demo-base-security",
    commit: "demo-commit-0001",
    errorCode: null,
    error: null,
    reason: null,
    startedAt: now - 604_800_000,
    finishedAt: now - 604_790_000,
    durationMs: 10_000,
  },
  {
    id: "demo-audit-0004",
    batchId: null,
    actor: "demo-admin",
    source: "admin",
    action: "draft.save",
    kind: "project",
    slug: "beacon",
    result: "success",
    baseHash: "demo-base-beacon",
    commit: null,
    errorCode: null,
    error: null,
    reason: null,
    startedAt: now - 3_600_000,
    finishedAt: now - 3_598_000,
    durationMs: 2_000,
  },
];

function toSummary(object: DemoPlaybookObject): PlaybookObjectSummary {
  return {
    key: object.key,
    kind: object.kind,
    slug: object.slug,
    path: object.path,
    visibility: object.visibility,
    baseHash: object.baseHash,
    baseCommit: object.baseCommit,
    draft: object.draft,
  };
}

function parseDocument(text: string) {
  return parseFrontmatterDocument(text);
}

function previewDocument(object: DemoPlaybookObject, text: string) {
  const parsed = parseDocument(text);
  const title = String(parsed.frontmatter.title ?? parsed.frontmatter.name ?? object.slug);
  const description =
    typeof parsed.frontmatter.description === "string" ? parsed.frontmatter.description : null;
  return {
    title,
    description,
    preamble: "",
    sections: parsed.body.trim()
      ? [{ id: "body", title: "正文", markdown: parsed.body.trim() }]
      : [],
    resources: object.resources.map((entry) => ({
      path: entry.relativePath,
      text: entry.text,
    })),
  };
}

function toDetail(object: DemoPlaybookObject): PlaybookObjectDetail {
  const documentText = object.draftText ?? object.sourceText;
  const source = parseDocument(object.sourceText);
  return {
    ...toSummary(object),
    source: {
      commit: object.baseCommit,
      frontmatter: source.frontmatter,
      body: source.body,
      record: object.record,
      files: [],
      resources: object.resources,
    },
    draftFiles: object.draftText
      ? [
          {
            path: object.path,
            size: object.draftText.length,
            sha256: "demo-draft",
            text: object.draftText,
            base64: null,
          },
        ]
      : null,
    documentText,
    sourceDocumentText: object.sourceText,
    draftDocumentText: object.draftText,
  };
}

function toPreview(object: DemoPlaybookObject): PlaybookPreviewView {
  return {
    ...toSummary(object),
    public: object.visibility === "public" ? previewDocument(object, object.sourceText) : null,
    full: previewDocument(object, object.sourceText),
    publicError: null,
    draft: object.draftText
      ? {
          title: String(
            parseDocument(object.draftText).frontmatter.title ??
              parseDocument(object.draftText).frontmatter.name ??
              object.slug
          ),
          markdown: parseDocument(object.draftText).body,
          visibility: object.visibility,
          updatedAt: now,
        }
      : null,
  };
}

function findObject(kind: string, slug: string) {
  return demoObjects.find((object) => object.kind === kind && object.slug === slug);
}

export function handleDemoPlaybookRequest(
  path: string,
  method: string,
  body: Record<string, unknown>
): Response | null {
  if (path === "/api/admin/playbook/objects" && method === "GET") {
    return json({ objects: demoObjects.map(toSummary) });
  }

  if (path === "/api/admin/playbook/objects" && method === "POST") {
    const kind = (body.kind ?? "topic") as PlaybookObjectKind;
    const slug = String(body.slug ?? "demo-object");
    const frontmatter =
      body.frontmatter && typeof body.frontmatter === "object"
        ? (body.frontmatter as Record<string, unknown>)
        : {};
    const record =
      body.record && typeof body.record === "object"
        ? (body.record as Record<string, unknown>)
        : null;
    const object = makeObject({
      kind,
      slug,
      visibility:
        (record?.catalog_visibility ?? frontmatter.catalog_visibility ?? frontmatter.visibility) ===
        "private"
          ? "private"
          : "public",
      frontmatter,
      body: String(body.body ?? `# ${slug}\n`),
      record,
      draft: true,
    });
    demoDeletedObjects.delete(object.key);
    object.draft = draftView(object, "create");
    demoObjects.unshift(object);
    return json(toSummary(object));
  }

  if (path === "/api/admin/playbook/status" && method === "GET") {
    const drafts = demoObjects
      .filter((object) => object.draft)
      .map((object) => object.draft as PlaybookDraftView);
    return json({
      drafts,
      batches: demoBatches,
      audits: demoAudits,
      mirrorRetryable: demoBatches.filter(
        (entry) =>
          entry.batch.status === "published" &&
          (entry.batch.mirrorStatus === "pending" || entry.batch.mirrorStatus === "failed")
      ).length,
      sourceError: null,
      adopted: demoAdopted,
      drift: demoDrift,
    } satisfies PlaybookStatusResult);
  }

  if (path === "/api/admin/playbook/publish" && method === "POST") {
    const requested = Array.isArray(body.objects) ? body.objects : [];
    const results: PlaybookPublishResult["objects"] = [];
    for (const entry of requested) {
      const item = entry as { kind?: string; slug?: string };
      const object = item.kind && item.slug ? findObject(item.kind, item.slug) : undefined;
      if (!object) continue;
      const operation = object.draft?.operation ?? "update";
      if (operation === "delete") {
        demoDeletedObjects.set(object.key, demoDeletionSnapshot(object));
        const index = demoObjects.indexOf(object);
        if (index >= 0) demoObjects.splice(index, 1);
        demoPullStates.delete(object.key);
        results.push({
          key: object.key,
          kind: object.kind,
          slug: object.slug,
          operation: "delete",
          status: "pushed",
          baseHash: object.baseHash,
          baseCommit: object.baseCommit,
          commit: "demo-commit-0003",
          hash: "demo-hash",
          error: null,
        });
        continue;
      }
      if (object.draftText) {
        object.sourceText = object.draftText;
        object.draftText = null;
      }
      syncDemoPullStateAfterPublish(object);
      if (object.draft) {
        object.draft = { ...object.draft, status: "pushed", commit: "demo-commit-0003" };
      }
      results.push({
        key: object.key,
        kind: object.kind,
        slug: object.slug,
        operation,
        status: "pushed",
        baseHash: object.baseHash,
        baseCommit: object.baseCommit,
        commit: "demo-commit-0003",
        hash: "demo-hash",
        error: null,
      });
    }
    const batchId = `demo-batch-${Date.now().toString(36)}`;
    const result: PlaybookPublishResult = {
      batchId,
      status: "published",
      commit: "demo-commit-0003",
      objects: results,
      error: null,
    };
    demoBatches.unshift({
      batch: {
        id: batchId,
        actor: "demo-admin",
        source: "admin",
        status: "published",
        commit: result.commit ?? "demo-commit-0003",
        revision: nextDemoRevision(),
        mirrorStatus: "pending" as const,
        mirrorCommit: null,
        mirrorError: null,
        errorCode: null,
        error: null,
        createdAt: now,
        completedAt: now + 5_000,
        durationMs: 5_000,
      },
      items: results.map((entry) => ({
        batchId,
        key: entry.key,
        kind: entry.kind,
        slug: entry.slug,
        action: entry.operation,
        status: entry.status,
        baseHash: entry.baseHash,
        baseCommit: entry.baseCommit,
        commit: entry.commit,
        hash: entry.hash,
        errorCode: null,
        error: null,
        path: null,
        startedAt: now,
        finishedAt: now + 5_000,
      })),
    });
    return json(result);
  }

  if (path === "/api/admin/playbook/diff" && method === "GET") {
    const liveItems = demoObjects.map((object) => {
      if (object.key === "topic:testing") {
        const state = demoPullStates.get(object.key);
        if (state) {
          return {
            key: object.key,
            kind: object.kind,
            slug: object.slug,
            path: object.path,
            state: state.state,
            localHash: state.localHash,
            baselineHash: state.baselineHash,
            remoteHash: state.remoteHash,
            conflicts: [],
            files:
              state.state === "to-push"
                ? [
                    {
                      path: object.path,
                      local: state.localText,
                      remote: DEMO_TESTING_REMOTE,
                      base: DEMO_TESTING_REMOTE,
                      regions: buildPlaybookMergeRegions({
                        localText: state.localText,
                        remoteText: DEMO_TESTING_REMOTE,
                        baseText: DEMO_TESTING_REMOTE,
                        conflicts: [],
                      }),
                    },
                  ]
                : [],
          };
        }
        if (object.sourceText === DEMO_TESTING_REMOTE) {
          return {
            key: object.key,
            kind: object.kind,
            slug: object.slug,
            path: object.path,
            state: "synced" as const,
            localHash: "demo-remote-testing",
            baselineHash: "demo-remote-testing",
            remoteHash: "demo-remote-testing",
            conflicts: [],
            files: [],
          };
        }
        if (object.sourceText !== DEMO_TESTING_BASE) {
          const conflict = demoTestingFileConflict(object);
          return {
            key: object.key,
            kind: object.kind,
            slug: object.slug,
            path: object.path,
            state: "merge-conflict" as const,
            localHash: `demo-published-${object.slug}`,
            baselineHash: object.baseHash,
            remoteHash: `demo-remote-${object.slug}`,
            conflicts: [conflict],
            files: [
              {
                path: object.path,
                local: object.sourceText,
                remote: DEMO_TESTING_REMOTE,
                base: DEMO_TESTING_BASE,
                regions: buildPlaybookMergeRegions({
                  localText: object.sourceText,
                  remoteText: DEMO_TESTING_REMOTE,
                  baseText: DEMO_TESTING_BASE,
                  conflicts: [conflict],
                }),
              },
            ],
          };
        }
        return {
          key: object.key,
          kind: object.kind,
          slug: object.slug,
          path: object.path,
          state: "to-pull" as const,
          localHash: object.baseHash,
          baselineHash: object.baseHash,
          remoteHash: `demo-remote-${object.slug}`,
          conflicts: [],
          files: [
            {
              path: object.path,
              local: object.sourceText,
              remote: DEMO_TESTING_REMOTE,
              base: DEMO_TESTING_BASE,
              regions: buildPlaybookMergeRegions({
                localText: object.sourceText,
                remoteText: DEMO_TESTING_REMOTE,
                baseText: DEMO_TESTING_BASE,
                conflicts: [],
              }),
            },
          ],
        };
      }
      if (object.key === "project:alpha") {
        const state = demoPullStates.get(object.key);
        if (state) {
          return {
            key: object.key,
            kind: object.kind,
            slug: object.slug,
            path: object.path,
            state: state.state,
            localHash: state.localHash,
            baselineHash: state.baselineHash,
            remoteHash: state.remoteHash,
            conflicts: [],
            files:
              state.state === "to-push"
                ? [
                    {
                      path: object.path,
                      local: state.localText,
                      remote: DEMO_ALPHA_REMOTE,
                      base: DEMO_ALPHA_REMOTE,
                      regions: buildPlaybookMergeRegions({
                        localText: state.localText,
                        remoteText: DEMO_ALPHA_REMOTE,
                        baseText: DEMO_ALPHA_REMOTE,
                        conflicts: [],
                      }),
                    },
                  ]
                : [],
          };
        }
        const conflict = demoAlphaConflict(object);
        return {
          key: object.key,
          kind: object.kind,
          slug: object.slug,
          path: object.path,
          state: "merge-conflict" as const,
          localHash: object.baseHash,
          baselineHash: object.baseHash,
          remoteHash: `demo-remote-${object.slug}`,
          conflicts: [conflict],
          files: [
            {
              path: object.path,
              local: object.sourceText,
              remote: DEMO_ALPHA_REMOTE,
              base: DEMO_ALPHA_BASE,
              regions: buildPlaybookMergeRegions({
                localText: object.sourceText,
                remoteText: DEMO_ALPHA_REMOTE,
                baseText: DEMO_ALPHA_BASE,
                conflicts: [conflict],
              }),
            },
          ],
        };
      }
      const initial = demoInitialObjects.get(object.key);
      if (!initial) {
        return {
          key: object.key,
          kind: object.kind,
          slug: object.slug,
          path: object.path,
          state: "to-push" as const,
          localHash: `demo-local-${object.slug}`,
          baselineHash: null,
          remoteHash: null,
          conflicts: [],
          files: [
            {
              path: object.path,
              local: object.sourceText,
              remote: null,
              base: null,
              regions: buildPlaybookMergeRegions({
                localText: object.sourceText,
                remoteText: null,
                baseText: null,
                conflicts: [],
              }),
            },
          ],
        };
      }
      const changed =
        object.sourceText !== initial.sourceText || object.baseHash !== initial.baseHash;
      if (changed) {
        return {
          key: object.key,
          kind: object.kind,
          slug: object.slug,
          path: object.path,
          state: "to-push" as const,
          localHash: `demo-local-${object.slug}`,
          baselineHash: initial.baseHash,
          remoteHash: initial.baseHash,
          conflicts: [],
          files: [
            {
              path: object.path,
              local: object.sourceText,
              remote: initial.sourceText,
              base: initial.sourceText,
              regions: buildPlaybookMergeRegions({
                localText: object.sourceText,
                remoteText: initial.sourceText,
                baseText: initial.sourceText,
                conflicts: [],
              }),
            },
          ],
        };
      }
      return {
        key: object.key,
        kind: object.kind,
        slug: object.slug,
        path: object.path,
        state: "synced" as const,
        localHash: object.baseHash,
        baselineHash: object.baseHash,
        remoteHash: object.baseHash,
        conflicts: [],
        files: [],
      };
    });
    const deletedItems = [...demoDeletedObjects.values()]
      .filter((entry) => !demoObjects.some((object) => object.key === entry.key))
      .map((entry) => {
        const remoteMatchesBaseline = entry.baseHash === entry.remoteHash;
        const conflicts = remoteMatchesBaseline
          ? []
          : [
              {
                id: `${entry.key}|deleted`,
                key: entry.key,
                kind: entry.kind,
                slug: entry.slug,
                path: entry.path,
                target: "file" as const,
                field: null,
                section: null,
                base: entry.baseText,
                remote: entry.remoteText,
                local: null,
                baseLine: null,
                remoteLine: null,
                localLine: null,
              },
            ];
        return {
          key: entry.key,
          kind: entry.kind,
          slug: entry.slug,
          path: entry.path,
          state: remoteMatchesBaseline ? ("to-push" as const) : ("merge-conflict" as const),
          localHash: null,
          baselineHash: entry.baseHash,
          remoteHash: entry.remoteHash,
          conflicts,
          files: remoteMatchesBaseline
            ? []
            : [
                {
                  path: entry.path,
                  local: null,
                  remote: entry.remoteText,
                  base: entry.baseText,
                  regions: buildPlaybookMergeRegions({
                    localText: null,
                    remoteText: entry.remoteText,
                    baseText: entry.baseText,
                    conflicts,
                  }),
                },
              ],
        };
      });
    const items = [...liveItems, ...deletedItems];
    const counts = {
      synced: 0,
      "to-push": 0,
      "to-pull": 0,
      "remote-new": 0,
      "remote-deleted": 0,
      "merge-conflict": 0,
    };
    for (const item of items) counts[item.state] += 1;
    return json({
      status: "ready",
      repository: "IvanLi-CN/style-playbook-skills",
      ref: "main",
      commit: "demo-remote-commit",
      localCommit: demoAdopted.commit,
      items,
      counts,
    } satisfies PlaybookDiffResult);
  }

  if (path === "/api/admin/playbook/pull" && method === "POST") {
    if (body.objects !== undefined && !Array.isArray(body.objects))
      return json(
        { error: { code: "validation", message: "Playbook pull objects must be an array" } },
        400
      );
    const rawObjects = Array.isArray(body.objects) ? body.objects : [];
    const requested: Array<{
      kind: PlaybookObjectKind;
      slug: string;
      resolutions: Array<{ conflictId: string; choice: "local" | "remote" }>;
    }> = [];
    for (const entry of rawObjects) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry))
        return json(
          { error: { code: "validation", message: "Unknown Playbook pull object" } },
          400
        );
      const record = entry as Record<string, unknown>;
      if (
        !isDemoPlaybookKind(record.kind) ||
        typeof record.slug !== "string" ||
        record.slug.length === 0
      )
        return json(
          { error: { code: "validation", message: "Unknown Playbook pull object" } },
          400
        );
      const resolutions: Array<{ conflictId: string; choice: "local" | "remote" }> = [];
      if (record.resolutions !== undefined) {
        if (!Array.isArray(record.resolutions))
          return json(
            {
              error: {
                code: "validation",
                message: "Playbook pull resolutions must be an array",
              },
            },
            400
          );
        for (const candidate of record.resolutions) {
          if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate))
            return json(
              { error: { code: "validation", message: "Unknown Playbook pull resolution" } },
              400
            );
          const value = candidate as Record<string, unknown>;
          if (
            typeof value.conflictId !== "string" ||
            value.conflictId.length === 0 ||
            (value.choice !== "local" && value.choice !== "remote")
          )
            return json(
              { error: { code: "validation", message: "Unknown Playbook pull resolution" } },
              400
            );
          resolutions.push({ conflictId: value.conflictId, choice: value.choice });
        }
      }
      requested.push({ kind: record.kind, slug: record.slug, resolutions });
    }
    const selectedKeys =
      requested.length > 0
        ? new Set(requested.map((entry) => `${entry.kind}:${entry.slug}`))
        : null;
    let changed = false;
    const localChoiceObjects: DemoPlaybookObject[] = [];
    const conflicts: PlaybookPullActionResult["conflicts"] = [];
    for (const object of demoObjects) {
      if (object.key !== "topic:testing" && object.key !== "project:alpha") continue;
      if (selectedKeys && !selectedKeys.has(object.key)) continue;
      if (demoPullStates.has(object.key)) continue;
      if (object.key === "topic:testing") {
        if (object.sourceText !== DEMO_TESTING_BASE && object.sourceText !== DEMO_TESTING_REMOTE) {
          const conflict = demoTestingFileConflict(object);
          const entry = requested.find(
            (candidate) => `${candidate.kind}:${candidate.slug}` === object.key
          );
          const resolution = entry?.resolutions?.find(
            (candidate) => candidate.conflictId === conflict.id
          );
          if (resolution?.choice === "remote") {
            demoPullStates.set(object.key, {
              localText: DEMO_TESTING_REMOTE,
              localHash: "demo-remote-testing",
              baselineHash: "demo-remote-testing",
              remoteHash: "demo-remote-testing",
              state: "synced",
            });
            object.sourceText = DEMO_TESTING_REMOTE;
            object.baseHash = "demo-remote-testing";
            object.baseCommit = "demo-remote-commit";
            changed = true;
            continue;
          }
          if (resolution?.choice === "local") {
            demoPullStates.set(object.key, {
              localText: object.sourceText,
              localHash: `demo-local-${object.slug}`,
              baselineHash: "demo-remote-testing",
              remoteHash: "demo-remote-testing",
              state: "to-push",
            });
            object.baseHash = `demo-local-${object.slug}`;
            object.baseCommit = "demo-remote-commit";
            localChoiceObjects.push(object);
            continue;
          }
          conflicts.push({ key: object.key, conflicts: [conflict] });
          continue;
        }
        demoPullStates.set(object.key, {
          localText: DEMO_TESTING_REMOTE,
          localHash: "demo-remote-testing",
          baselineHash: "demo-remote-testing",
          remoteHash: "demo-remote-testing",
          state: "synced",
        });
        object.sourceText = DEMO_TESTING_REMOTE;
        object.baseHash = "demo-remote-testing";
        object.baseCommit = "demo-remote-commit";
        changed = true;
        continue;
      }
      const conflict = demoAlphaConflict(object);
      const entry = requested.find(
        (candidate) => `${candidate.kind}:${candidate.slug}` === object.key
      );
      const resolution = entry?.resolutions?.find(
        (candidate) => candidate.conflictId === conflict.id
      );
      if (resolution?.choice === "remote" || resolution?.choice === "local") {
        if (resolution.choice === "remote") {
          demoPullStates.set(object.key, {
            localText: DEMO_ALPHA_REMOTE,
            localHash: "demo-remote-alpha",
            baselineHash: "demo-remote-alpha",
            remoteHash: "demo-remote-alpha",
            state: "synced",
          });
          object.sourceText = DEMO_ALPHA_REMOTE;
          object.baseHash = "demo-remote-alpha";
          object.baseCommit = "demo-remote-commit";
          changed = true;
        } else {
          const localText = object.sourceText;
          demoPullStates.set(object.key, {
            localText,
            localHash: "demo-local-alpha",
            baselineHash: "demo-remote-alpha",
            remoteHash: "demo-remote-alpha",
            state: "to-push",
          });
          object.sourceText = localText;
          object.baseHash = "demo-local-alpha";
          object.baseCommit = "demo-remote-commit";
          localChoiceObjects.push(object);
        }
      } else {
        conflicts.push({ key: object.key, conflicts: [conflict] });
      }
    }
    for (const [key, entry] of [...demoDeletedObjects.entries()]) {
      if (selectedKeys && !selectedKeys.has(key)) continue;
      if (entry.baseHash === entry.remoteHash) continue;
      const conflict = {
        id: `${key}|deleted`,
        key: entry.key,
        kind: entry.kind,
        slug: entry.slug,
        path: entry.path,
        target: "file" as const,
        field: null,
        section: null,
        base: entry.baseText,
        remote: entry.remoteText,
        local: null,
        baseLine: null,
        remoteLine: null,
        localLine: null,
      };
      const request = requested.find((candidate) => `${candidate.kind}:${candidate.slug}` === key);
      const resolution = request?.resolutions?.find(
        (candidate) => candidate.conflictId === conflict.id
      );
      if (resolution?.choice === "remote") {
        const restored: DemoPlaybookObject = {
          key: entry.key,
          kind: entry.kind,
          slug: entry.slug,
          path: entry.path,
          visibility: entry.visibility,
          baseHash: entry.remoteHash,
          baseCommit: "demo-remote-commit",
          sourceText: entry.remoteText,
          draftText: null,
          record: entry.record,
          resources: entry.resources,
          draft: null,
        };
        demoObjects.push(restored);
        demoDeletedObjects.delete(key);
        demoInitialObjects.set(key, {
          key: entry.key,
          kind: entry.kind,
          slug: entry.slug,
          path: entry.path,
          sourceText: entry.remoteText,
          baseHash: entry.remoteHash,
          baseCommit: "demo-remote-commit",
        });
        if (key === "topic:testing") {
          demoPullStates.set(key, {
            localText: DEMO_TESTING_REMOTE,
            localHash: entry.remoteHash,
            baselineHash: entry.remoteHash,
            remoteHash: entry.remoteHash,
            state: "synced",
          });
        } else if (key === "project:alpha") {
          demoPullStates.set(key, {
            localText: DEMO_ALPHA_REMOTE,
            localHash: entry.remoteHash,
            baselineHash: entry.remoteHash,
            remoteHash: entry.remoteHash,
            state: "synced",
          });
        }
        changed = true;
      } else if (resolution?.choice === "local") {
        entry.baseHash = entry.remoteHash;
        entry.baseText = entry.remoteText;
        entry.baseCommit = "demo-remote-commit";
      } else {
        conflicts.push({ key, conflicts: [conflict] });
      }
    }
    if (!changed && conflicts.length === 0) {
      return json({
        batchId: `demo-pull-${Date.now().toString(36)}`,
        status: "unchanged",
        conflicts: [],
      } satisfies PlaybookPullActionResult);
    }
    const batchId = `demo-pull-${Date.now().toString(36)}`;
    const finishedAt = Date.now();
    if (changed) {
      for (const object of localChoiceObjects) object.baseCommit = "demo-remote-commit";
      demoAdopted.commit = "demo-remote-commit";
      demoAdopted.contentHash = "demo-content-hash-pulled";
      demoAdopted.adoptedAt = finishedAt;
      demoAdopted.checkedAt = finishedAt;
      demoDrift.state = "none";
      demoDrift.candidateCommit = "demo-remote-commit";
      demoDrift.checkedAt = finishedAt;
      demoDrift.message = null;
      recordWebDemoMutation("拉取执念远端", "三方合并并写入内容库（模拟）");
    }
    const revision = changed ? nextDemoRevision() : null;
    demoBatches.unshift({
      batch: {
        id: batchId,
        actor: "demo-admin",
        source: "admin",
        status: changed ? "published" : "conflict",
        commit: changed ? demoAdopted.commit : null,
        revision,
        mirrorStatus: null,
        mirrorCommit: null,
        mirrorError: null,
        errorCode: changed ? null : "base-conflict",
        error: changed ? null : "Playbook pull has unresolved conflicts",
        createdAt: finishedAt,
        completedAt: finishedAt,
        durationMs: 0,
      },
      items: [],
    });
    demoAudits.unshift({
      id: `demo-audit-pull-${finishedAt}`,
      batchId,
      actor: "demo-admin",
      source: "admin",
      action: "pull",
      kind: null,
      slug: null,
      result: changed ? "success" : "conflict",
      baseHash: null,
      commit: changed ? demoAdopted.commit : null,
      errorCode: changed ? null : "base-conflict",
      error: changed ? null : "Playbook pull has unresolved conflicts",
      reason: null,
      startedAt: finishedAt,
      finishedAt,
      durationMs: 0,
    });
    const result: PlaybookPullActionResult = {
      batchId,
      status: changed ? "merged" : "conflict",
      ...(revision !== null ? { revision } : {}),
      conflicts,
      ...(changed
        ? {}
        : {
            error: {
              code: "base-conflict",
              message: "Playbook pull has unresolved conflicts",
              conflicts: conflicts.flatMap((entry) => entry.conflicts),
            },
          }),
    };
    return json(result);
  }

  if (path === "/api/admin/playbook/mirror/retry" && method === "POST") {
    let batchId: string | undefined;
    if (body.batchId !== undefined) {
      if (
        typeof body.batchId !== "string" ||
        body.batchId.length === 0 ||
        body.batchId.length > 200
      )
        return json(
          {
            error: {
              code: "validation",
              message: "batchId must be a non-empty string up to 200 characters",
            },
          },
          400
        );
      batchId = body.batchId;
    }
    let limit = 3;
    if (body.limit !== undefined) {
      if (
        typeof body.limit !== "number" ||
        !Number.isInteger(body.limit) ||
        body.limit < 1 ||
        body.limit > 20
      )
        return json(
          { error: { code: "validation", message: "limit must be an integer between 1 and 20" } },
          400
        );
      limit = body.limit;
    }
    let candidates: typeof demoBatches;
    if (batchId) {
      const entry = demoBatches.find((candidate) => candidate.batch.id === batchId);
      const errorCode = !entry
        ? "not-found"
        : entry.batch.status !== "published" ||
            (entry.batch.mirrorStatus !== "pending" && entry.batch.mirrorStatus !== "failed")
          ? "validation"
          : null;
      if (errorCode) {
        const message =
          errorCode === "not-found"
            ? `No mirror plan for batch ${batchId}`
            : `Mirror retry requires a pending or failed batch: ${batchId}`;
        const failedAt = Date.now();
        demoAudits.unshift({
          id: `demo-audit-mirror-${batchId}-${failedAt}`,
          batchId,
          actor: "demo-admin",
          source: "admin",
          action: "mirror_retry",
          kind: null,
          slug: null,
          result: "failed",
          baseHash: null,
          commit: null,
          errorCode,
          error: message,
          reason: null,
          startedAt: failedAt,
          finishedAt: failedAt,
          durationMs: 0,
        });
        return json({ error: { code: errorCode, message } }, errorCode === "not-found" ? 404 : 400);
      }
      candidates = entry ? [entry] : [];
    } else {
      candidates = demoBatches
        .filter(
          (entry) =>
            entry.batch.status === "published" &&
            (entry.batch.mirrorStatus === "failed" || entry.batch.mirrorStatus === "pending")
        )
        .sort((left, right) => left.batch.createdAt - right.batch.createdAt)
        .slice(0, limit);
    }
    for (const candidate of candidates) {
      candidate.batch.mirrorStatus = "mirrored";
      candidate.batch.mirrorCommit = "demo-commit-0004";
      candidate.batch.mirrorError = null;
      applyDemoMirror(candidate);
      const finishedAt = Date.now();
      demoAudits.unshift({
        id: `demo-audit-mirror-${candidate.batch.id}-${finishedAt}`,
        batchId: candidate.batch.id,
        actor: "demo-admin",
        source: "admin",
        action: "mirror_retry",
        kind: null,
        slug: null,
        result: "mirrored",
        baseHash: null,
        commit: "demo-commit-0004",
        errorCode: null,
        error: null,
        reason: null,
        startedAt: finishedAt,
        finishedAt,
        durationMs: 0,
      });
    }
    if (candidates.length > 0) recordWebDemoMutation("重试执念镜像", "重新推送镜像批次（模拟）");
    const result: PlaybookMirrorRetryResult = {
      status: candidates.length > 0 ? "mirrored" : "unchanged",
      mirrored: candidates.length,
      results: candidates.map((candidate) => ({
        batchId: candidate.batch.id,
        status: "mirrored" as const,
        commit: "demo-commit-0004",
      })),
    };
    return json(result);
  }

  const match =
    /^\/api\/admin\/playbook\/objects\/([^/]+)\/([^/]+)(\/move|\/preview|\/resources)?$/.exec(path);
  if (!match) return null;
  const kind = decodeURIComponent(match[1] ?? "");
  const slug = decodeURIComponent(match[2] ?? "");
  const section = match[3];
  const object = findObject(kind, slug);
  if (!object) {
    return json({ error: { code: "not_found", message: "演示对象不存在" } }, 404);
  }

  if (!section && method === "GET") {
    return json(toDetail(object));
  }

  if (!section && method === "PATCH") {
    const frontmatter =
      body.frontmatter && typeof body.frontmatter === "object"
        ? (body.frontmatter as Record<string, unknown>)
        : parseDocument(object.draftText ?? object.sourceText).frontmatter;
    if (body.record && typeof body.record === "object") {
      object.record = body.record as Record<string, unknown>;
    }
    if (body.body !== undefined || body.frontmatter !== undefined) {
      object.draftText = formatDocument(frontmatter, String(body.body ?? ""));
    }
    object.draft = object.draft ?? draftView(object, "update");
    object.draft = { ...object.draft, status: "draft", updatedAt: now };
    return json(toSummary(object));
  }

  if (!section && method === "DELETE") {
    object.draft = {
      ...(object.draft ?? draftView(object, "delete")),
      operation: "delete",
      status: "draft",
      updatedAt: now,
    };
    return json(toSummary(object));
  }

  if (section === "/move" && method === "POST") {
    const toSlug = String(body.toSlug ?? object.slug);
    const rewriteSlug = (text: string) => {
      const parsed = parseDocument(text);
      return formatDocument({ ...parsed.frontmatter, slug: toSlug }, parsed.body);
    };
    const index = demoObjects.indexOf(object);
    if (index >= 0) demoObjects.splice(index, 1);
    object.slug = toSlug;
    object.key = `${object.kind}:${toSlug}`;
    object.path = sourcePath(object.kind, toSlug);
    object.sourceText = rewriteSlug(object.sourceText);
    if (object.draftText) object.draftText = rewriteSlug(object.draftText);
    if (object.record) object.record = { ...object.record, slug: toSlug };
    object.resources = object.resources.map((entry) => ({
      ...entry,
      path:
        object.kind === "policy"
          ? `skills/policies/${toSlug}/${entry.relativePath}`
          : `skills/style-playbook/references/${object.kind === "topic" ? "topics" : "projects"}/${toSlug}/${entry.relativePath}`,
    }));
    object.draft = draftView(object, "move");
    demoObjects.splice(index >= 0 ? index : 0, 0, object);
    return json(toSummary(object));
  }

  if (section === "/preview" && method === "GET") {
    return json(toPreview(object));
  }

  if (section === "/resources") {
    if (method === "GET") {
      return json({ key: object.key, resources: object.resources });
    }
    if (method === "PUT") {
      const relativePath = String(body.path ?? "assets/demo.md");
      const text =
        typeof body.text === "string"
          ? body.text
          : typeof body.base64 === "string"
            ? "[二进制演示资源]"
            : "";
      const next = resource(object.kind, object.slug, relativePath, text);
      object.resources = [
        ...object.resources.filter((entry) => entry.relativePath !== relativePath),
        next,
      ];
      return json(next);
    }
    if (method === "DELETE") {
      const relativePath = String(body.path ?? "");
      object.resources = object.resources.filter((entry) => entry.relativePath !== relativePath);
      return json({ key: object.key, path: relativePath });
    }
  }

  return null;
}

const demoObjectsSnapshot = structuredClone(demoObjects);
const demoInitialObjectsSnapshot = structuredClone([...demoInitialObjects]);
const demoBatchesSnapshot = structuredClone(demoBatches);
const demoAuditsSnapshot = structuredClone(demoAudits);
const demoAdoptedSnapshot = structuredClone(demoAdopted);
const demoDriftSnapshot = structuredClone(demoDrift);

export function resetDemoPlaybookState() {
  demoObjects.splice(0, demoObjects.length, ...structuredClone(demoObjectsSnapshot));
  demoInitialObjects.clear();
  for (const [key, value] of structuredClone(demoInitialObjectsSnapshot))
    demoInitialObjects.set(key, value);
  demoDeletedObjects.clear();
  demoBatches.splice(0, demoBatches.length, ...structuredClone(demoBatchesSnapshot));
  demoAudits.splice(0, demoAudits.length, ...structuredClone(demoAuditsSnapshot));
  Object.assign(demoAdopted, structuredClone(demoAdoptedSnapshot));
  Object.assign(demoDrift, structuredClone(demoDriftSnapshot));
  demoPullStates.clear();
  DEMO_TESTING_REMOTE = DEMO_TESTING_BASE.replace(
    "## Practices\n",
    "## Practices\n\n- 远端补充：每次变更运行相关测试。\n"
  );
  DEMO_ALPHA_REMOTE = DEMO_ALPHA_BASE.replace(
    DEMO_ALPHA_LINE,
    "一个用于演示的项目实践快照，并记录批次 ID。"
  );
}
