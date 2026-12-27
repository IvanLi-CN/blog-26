import type {
  AdminAiUsageOverview,
  AdminDashboardAiUsage,
  AdminPost,
  AdminSiteFeatureSettings,
  AdminUsageMetric,
  AdminUsageUser,
  AdminUsersResponse,
  ContentHistoryDetailDto,
  ContentHistoryItemDto,
  ContentSyncSourceStatus,
  DashboardStats,
  DataSourceInfo,
  DormantTagEnhancement,
  FileItem,
  JobOverview,
  JobRun,
  PersonalAccessTokenListRow,
  PlaybookContentSyncStatus,
  PlaybookSyncState,
  ProjectStatusHistoryResponse,
  ProjectStatusOverviewResponse,
  ProjectStatusTriggerResponse,
  SyncHistoryEntry,
  SyncLog,
  SyncProgress,
  VectorizationStats,
} from "@/lib/admin-api-client";
import {
  ADMIN_TEXT_FILE_SIZE_LIMIT_BYTES,
  getAdminFileContentKind,
  getAdminFileExtension,
} from "@/lib/admin-file-content";
import type { AdminOidcSettingsPayload } from "@/lib/admin-oidc-settings";
import { createConsoleWebDemoStore } from "@/lib/console-web-demo";
import type {
  AdminLlmSettingsPayload,
  AdminLlmSettingsTestRequest,
  AdminLlmSettingsUpdateInput,
  AdminSecretState,
} from "@/lib/llm-settings";
import { isPatScope, missingPatScopePrerequisites } from "@/lib/pat-scope-rules";
import { rebasePersistedLocalLinks, rebasePersistedLocalReferences } from "@/lib/persisted-paths";
import { getProjectStatusCatalogEntries } from "@/lib/project-catalog";
import type { ProjectStatusResultDto } from "@/lib/project-status";
import {
  type AdminSearchSettings,
  aiSearchModeSchema,
  DEFAULT_SEARCH_POLICY,
  type SearchValidationRun,
  searchPolicySchema,
} from "@/lib/search/settings";
import { combineAbortSignals } from "@/lib/web-demo-fetch";
import {
  assertWebDemoRequestAvailable,
  getWebDemoEnvironment,
  getWebDemoRequestSignal,
  getWebDemoSiteFeatureState,
  getWebDemoState,
  recordWebDemoMutation,
  setWebDemoSiteFeatureState,
  type WebDemoEnvironment,
  waitForWebDemoRequest,
} from "@/lib/web-demo-runtime";
import type {
  ContentRevisionActorKind,
  ContentRevisionChangeKind,
  ContentRevisionDomain,
  ContentRevisionSnapshot,
} from "@/server/services/content-revision-service";
import type { TagGroup } from "@/types/tag-groups";
import type { TagSummary } from "@/types/tags";
import { handleDemoPlaybookRequest, resetDemoPlaybookState } from "./mock-playbook-api";

const now = Date.now();
const demoResolvedHashes = new Map<string, string>();
const consoleWebDemoPreviewStore = createConsoleWebDemoStore();

const postBodies = {
  hooks: `---
title: React Hooks 深度解析
slug: react-hooks-deep-dive
draft: false
public: true
createdVia: demo
tags:
  - React
  - Hooks
category: frontend
---

# React Hooks 深度解析

React Hooks 改变了我们编写 React 组件的方式，尤其适合把状态、外部同步和复用逻辑收束在一个清晰的组件边界里。

## 基础 Hooks

\`useState\` 管理局部状态，\`useEffect\` 同步外部系统。

- 状态更新必须围绕用户动作组织。
- Effect 只同步外部系统，不承担派生状态计算。

> 依赖数组不是优化开关，它描述 Effect 读取到的响应式输入。

## 代码示例

\`\`\`tsx
function Counter() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    document.title = \`Count: \${count}\`;
  }, [count]);

  return (
    <button onClick={() => setCount(count + 1)}>
      {count}
    </button>
  );
}
\`\`\`

## 作者工作流

这篇文章记录 Hook 使用边界、重构策略和常见排错路径。`,
  redis: `# Redis 缓存策略与坑位

缓存不是简单地把查询结果放进 Redis。它需要明确过期、回源、击穿保护和可观测性。

## 失效策略

短 TTL 适合热读数据，主动失效适合编辑后台。`,
  typescript: `# TypeScript 高级类型实战

通过条件类型、映射类型和模板字面量类型，把业务约束压进静态类型系统。`,
  graphql: `# GraphQL API Best Practices

GraphQL schema should describe product concepts, not database tables.

## Boundaries

Keep resolver cost visible and avoid hidden fan-out in list fields.`,
  kubernetes: `# Kubernetes 集群管理备忘

记录节点维护、证书轮换、备份恢复和排障路径。

## 操作边界

所有高风险操作先确认影响面，再执行。`,
  coverFallback: `# Posts Cover Fallback

记录文章封面缺失时的回退链路、裁剪约束与验收清单。`,
  edgeCaching: `# Edge Runtime Caching Notes

总结边缘缓存命中策略、回源抖动和预热窗口。`,
  playwrightGuide: `# Playwright Admin Regression Guide

梳理后台编辑器、文件树和批量交互的回归测试路径。`,
  milkdownPerf: `# Milkdown Editor Performance Notes

记录长文档输入、切换模式和代码块渲染时的性能观察。`,
  webdavSync: `# WebDAV Sync Observability

对比本地内容源与 WebDAV 同步链路的延迟、冲突和提示文案。`,
  sidebarAudit: `# Sidebar Layout Audit

检查左侧文件树、浮动工具条和弹窗在窄宽度下的适配行为。`,
  taxonomyMigration: `# Content Taxonomy Migration Plan

整理 blog、memos、projects 三类内容的目录规范与迁移步骤。`,
  archive2024: `# 2024 内容复盘

整理归档文章、调整目录结构，并补齐历史元数据。`,
  archive2025: `# 2025 路线草案

记录下半年内容排期、专题拆分和复用素材。`,
  week01: `# Week 01 Notes

第一周记录状态建模、组件拆分和命名约束。`,
  week02: `# Week 02 Notes

第二周继续压实交互闭环和编辑器体验。`,
  effectBoundaries: `# Effect Boundaries

总结副作用边界、依赖约束与回归策略。`,
  memoLocalDev: `# Local Development Environment Setup

记录本地启动、端口约束和内容源初始化步骤。`,
  memoRefactor: `# Code Refactoring Thoughts

梳理状态机收束、组件边界和测试夹具维护策略。`,
  memoLearning: `# New Technology Learning Notes

收集近期值得继续深挖的库、协议和工程实践。`,
  memoManagement: `# Project Management Experience

记录排期、风控与跨角色协作中的常见模式。`,
  memoEfficiency: `# Programming Efficiency Tips

整理高频命令、调试技巧和重复劳动消减方式。`,
  memoE2e: `# E2E Local

收集本地 E2E 服务启动、账号注入和截图验收流程。`,
  projectComponents: `# Open Source Component Library

总结组件库主题、tokens 和文档编排方式。`,
  projectEcommerce: `# Fullstack Ecommerce Platform

记录商品、订单和运营后台之间的核心模型拆分。`,
  projectDevops: `# DevOps Automation Toolchain

梳理 CI/CD、部署编排和告警回路。`,
  projectRecommendation: `# ML Recommendation System

概览召回、排序和特征存储的协作边界。`,
  projectVoting: `# Blockchain Voting System

记录身份验证、投票审计与链上写入约束。`,
  assetPlaceholder: `demo-binary-placeholder`,
  hardware: `---
title: 电子负载开发笔记
slug: electronic-load-notes
draft: false
public: true
tags:
  - Hardware
  - Circuit
---

# 电子负载开发笔记

![控制板](./assets/load-board.png)

## 选型

| 参数 | OPA2277 | SGM8552 | AD8666 |
| --- | --- | --- | --- |
| 单电源供电 | -- | 2.5 V 到 5.5 V | 5 V 到 16 V |
| 输入失调电压 | ±10 µV | 4 µV | 最大 2.5 mV |

正文用于覆盖 frontmatter、图片与表格首轮序列化。`,
  hardwarePlainText: `title=USB-C Safe5V 诱骗器
mode=5v
cc_pull_down=5.1k
notes=外挂补丁，避免无 CC 设备空载不出电
image_sample=./assets/plain-preview-sample.png
video_sample=./assets/plain-preview-sample.mp4
markdown_image=![sample image](./assets/plain-preview-sample.png)
html_video=<video controls src="./assets/plain-preview-sample.mp4"></video>
markdown_link=[sample video](./assets/plain-preview-sample.mp4)
`,
};

let posts: AdminPost[] = [
  createPost("post-1", "react-hooks-deep-dive", "React Hooks 深度解析", postBodies.hooks, {
    source: "local",
    filePath: "blog/01-react-hooks-deep-dive.md",
    tags: "React,Hooks,Frontend",
    category: "frontend",
    vectorizationStatus: "indexed",
  }),
  createPost(
    "post-2",
    "typescript-advanced-types",
    "TypeScript 高级类型实战",
    postBodies.typescript,
    {
      source: "local",
      filePath: "blog/02-typescript-advanced-types.md",
      tags: "TypeScript,Frontend",
      category: "frontend",
      vectorizationStatus: "indexed",
    }
  ),
  createPost(
    "post-3",
    "graphql-api-best-practices",
    "GraphQL API Best Practices",
    postBodies.graphql,
    {
      source: "local",
      filePath: "blog/03-graphql-api-best-practices.md",
      tags: "GraphQL,API",
      category: "backend",
      vectorizationStatus: "unindexed",
    }
  ),
  createPost(
    "post-4",
    "kubernetes-cluster-management",
    "Kubernetes 集群管理备忘",
    postBodies.kubernetes,
    {
      draft: true,
      public: false,
      source: "local",
      filePath: "blog/04-kubernetes-cluster-management.md",
      tags: "Kubernetes,Ops",
      category: "ops",
      vectorizationStatus: "unindexed",
    }
  ),
  createPost("post-5", "redis-caching-strategies", "Redis 缓存策略与坑位", postBodies.redis, {
    source: "local",
    filePath: "blog/05-redis-caching-strategies.md",
    tags: "Redis,Backend",
    category: "backend",
    vectorizationStatus: "outdated",
  }),
  createPost("post-6", "posts-cover-fallback", "文章封面回退策略", postBodies.coverFallback, {
    source: "local",
    filePath: "blog/06-posts-cover-fallback.md",
    tags: "Design,System",
    category: "frontend",
    vectorizationStatus: "indexed",
  }),
];

const extraDemoFiles: Array<[string, string]> = [
  ["local:blog/07-edge-runtime-caching-notes.md", postBodies.edgeCaching],
  ["local:blog/08-playwright-admin-regression-guide.md", postBodies.playwrightGuide],
  ["local:blog/09-milkdown-editor-performance-notes.md", postBodies.milkdownPerf],
  ["local:blog/10-webdav-sync-observability.md", postBodies.webdavSync],
  ["local:blog/11-shadcn-sidebar-layout-audit.md", postBodies.sidebarAudit],
  ["local:blog/12-content-taxonomy-migration-plan.md", postBodies.taxonomyMigration],
  ["local:blog/archive/2024-retrospective.md", postBodies.archive2024],
  ["local:blog/archive/2025-roadmap.md", postBodies.archive2025],
  ["local:blog/series/week-01.md", postBodies.week01],
  ["local:blog/series/week-02.md", postBodies.week02],
  ["local:blog/series/react/effect-boundaries.md", postBodies.effectBoundaries],
  ["local:blog/assets/graphql-api.jpg", postBodies.assetPlaceholder],
  ["local:blog/assets/hello-world.jpg", postBodies.assetPlaceholder],
  ["local:blog/assets/kubernetes-cluster.jpg", postBodies.assetPlaceholder],
  ["local:blog/assets/react-hooks.jpg", postBodies.assetPlaceholder],
  ["local:blog/assets/redis-caching.jpg", postBodies.assetPlaceholder],
  ["local:blog/assets/typescript-advanced.jpg", postBodies.assetPlaceholder],
  ["local:Memos/01-local-development-environment-setup.md", postBodies.memoLocalDev],
  ["local:Memos/02-code-refactoring-thoughts.md", postBodies.memoRefactor],
  ["local:Memos/03-new-technology-learning-notes.md", postBodies.memoLearning],
  ["local:Memos/04-project-management-experience.md", postBodies.memoManagement],
  ["local:Memos/05-programming-efficiency-tips.md", postBodies.memoEfficiency],
  ["local:Memos/06-e2e-local.md", postBodies.memoE2e],
  ["local:projects/01-open-source-component-library.md", postBodies.projectComponents],
  ["local:projects/02-fullstack-ecommerce-platform.md", postBodies.projectEcommerce],
  ["local:projects/03-devops-automation-toolchain.md", postBodies.projectDevops],
  ["local:projects/04-ml-recommendation-system.md", postBodies.projectRecommendation],
  ["local:projects/05-blockchain-voting-system.md", postBodies.projectVoting],
  ["local:projects/assets/chatbot-platform.jpg", postBodies.assetPlaceholder],
  ["local:projects/assets/component-library.jpg", postBodies.assetPlaceholder],
  ["local:projects/assets/devops-toolchain.jpg", postBodies.assetPlaceholder],
  ["local:projects/assets/ecommerce-platform.jpg", postBodies.assetPlaceholder],
  ["local:projects/assets/ml-recommendation.jpg", postBodies.assetPlaceholder],
];

const fileContents = new Map<string, string>(
  posts
    .map((post) => [`${post.source}:${post.filePath}`, post.body] as [string, string])
    .concat(extraDemoFiles)
);
fileContents.set("local:blog/电子负载开发笔记.md", postBodies.hardware);
fileContents.set("local:Hardware/电子负载开发笔记.md", postBodies.hardware);
fileContents.set("local:Hardware/USB-C Safe5V 诱骗器", postBodies.hardwarePlainText);
fileContents.set("local:Hardware/oversized-log.txt", `${"0123456789abcdef".repeat(131072)}\n`);
fileContents.set(
  "local:blog/使用 CH335F 构建一个支持独立供电的 2A2C USB HUB.md",
  postBodies.hardware.replaceAll(
    "电子负载开发笔记",
    "使用 CH335F 构建一个支持独立供电的 2A2C USB HUB"
  )
);
fileContents.set(
  "local:blog/通过 WebUSB 和 STM32 MCU 实现 SPI Flash 资源更新.md",
  postBodies.hardware.replaceAll(
    "电子负载开发笔记",
    "通过 WebUSB 和 STM32 MCU 实现 SPI Flash 资源更新"
  )
);
fileContents.set(
  "local:blog/学习笔记：电子负载实现原理.md",
  postBodies.hardware.replaceAll("电子负载开发笔记", "学习笔记：电子负载实现原理")
);
const directoryPaths = new Set<string>();
for (const key of fileContents.keys()) {
  addParentDirectoriesFromKey(key);
}
directoryPaths.add("local:Hardware");
const E2E_FIXTURE_SESSION_KEY = "admin-demo-e2e-fixture-editor";

type DemoAdminComment = {
  id: string;
  content: string;
  postSlug: string;
  authorName: string;
  authorEmail: string | null;
  authorRole: "reader" | "admin";
  parentId: string | null;
  status: "pending" | "approved" | "rejected";
  targetType: "article" | "memo" | "project";
  targetKey: string;
  deleted: boolean;
  deletedAt: number | null;
  revision: number;
  createdAt: number;
};

const comments: DemoAdminComment[] = [
  {
    id: "comment-1",
    content: "Hooks 章节的依赖数组解释很清楚。",
    postSlug: "react-hooks-deep-dive",
    authorName: "Ming",
    authorEmail: "ming@example.com",
    authorRole: "reader",
    parentId: null,
    status: "approved" as const,
    targetType: "article" as const,
    targetKey: "react-hooks-deep-dive",
    deleted: false,
    deletedAt: null,
    revision: 1,
    createdAt: now - 86_400_000,
  },
  {
    id: "comment-2",
    content: "想看 Redis 热 key 的后续案例。",
    postSlug: "redis-caching-strategies",
    authorName: "Rui",
    authorEmail: "rui@example.com",
    authorRole: "reader",
    parentId: null,
    status: "pending" as const,
    targetType: "article" as const,
    targetKey: "redis-caching-strategies",
    deleted: false,
    deletedAt: null,
    revision: 1,
    createdAt: now - 7_200_000,
  },
  {
    id: "comment-admin-1",
    content: "管理员绑定身份后的评论会保留公开标记。",
    postSlug: "react-hooks-deep-dive",
    authorName: "Ivan",
    authorEmail: null,
    authorRole: "admin",
    parentId: null,
    status: "approved" as const,
    targetType: "article" as const,
    targetKey: "react-hooks-deep-dive",
    deleted: false,
    deletedAt: null,
    revision: 1,
    createdAt: now - 1_800_000,
  },
];
const initialDemoComments = comments.map((comment) => ({ ...comment }));
let commentsResetWindow: Window | null = null;
const DEMO_RAG_TASK_ID = "550e8400-e29b-41d4-a716-446655440000";
const DEMO_PLAYBOOK_TASK_ID = "550e8400-e29b-41d4-a716-446655440001";
const DEMO_CONTENT_TASK_ID = "550e8400-e29b-41d4-a716-446655440003";
let demoIndexCancelled = false;
let demoIndexStarted = false;
let demoPlaybookSyncCancelled = false;
let demoPlaybookSyncStarted = false;
let demoProjectStatusStartedAt: number | null = null;
let demoContentTaskStarted = false;
let demoContentTaskCancelled = false;
let demoContentTaskOperation: "push" | "pull" | "merge" = "push";

/** The demo push targets the five paths its own diff reports as `to-push`. */
const DEMO_PUSH_CONTENTS = [
  { path: "blog/content-repo-sync.md", contentId: "demo-post-content-repo-sync" },
  { path: "blog/repo-demo-2.md", contentId: "demo-post-repo-demo-2" },
  { path: "blog/repo-demo-3.md", contentId: "demo-post-repo-demo-3" },
  { path: "blog/repo-demo-4.md", contentId: "demo-post-repo-demo-4" },
  { path: "blog/repo-demo-5.md", contentId: "demo-post-repo-demo-5" },
];

function demoPushItemRows() {
  const scene = getWebDemoState(window.location, "admin").scene;
  const active =
    !demoContentTaskCancelled &&
    (demoContentTaskStarted ||
      scene === "admin-repo-running-push" ||
      scene === "admin-repo-running-pull");
  const partial = !demoContentTaskStarted && scene === "admin-repo-partial";
  const statusAt = (index: number) => {
    if (demoContentTaskCancelled) return index < 2 ? ("success" as const) : ("pending" as const);
    if (partial)
      return index === 0
        ? ("success" as const)
        : index === 1
          ? ("failed" as const)
          : index === 2
            ? ("skipped" as const)
            : ("pending" as const);
    if (active)
      return index === 0
        ? ("success" as const)
        : index === 1
          ? ("running" as const)
          : ("pending" as const);
    return "success" as const;
  };
  return DEMO_PUSH_CONTENTS.map((content, index) => ({
    path: content.path,
    contentId: content.contentId,
    kind: "post" as const,
    status: statusAt(index),
    reason: statusAt(index) === "skipped" ? "attachment-changed" : null,
    error: statusAt(index) === "failed" ? "认证失败：令牌没有该仓库写权限（模拟）" : null,
    mediaTotal: 2,
    mediaProcessed: statusAt(index) === "success" ? 2 : 0,
    mediaFailed: 0,
    retryable: statusAt(index) !== "success",
    updatedAt: now,
  }));
}

/** One demo push task with per-item progress; scene-independent on purpose. */
function demoContentTaskSummary() {
  const startedAt = now - 120_000;
  const scene = getWebDemoState(window.location, "admin").scene;
  const active =
    !demoContentTaskCancelled &&
    (demoContentTaskStarted ||
      scene === "admin-repo-running-push" ||
      scene === "admin-repo-running-pull");
  const partial = !demoContentTaskStarted && scene === "admin-repo-partial";
  const operation =
    scene === "admin-repo-running-pull" && !demoContentTaskStarted
      ? "pull"
      : demoContentTaskOperation;
  const failed = partial ? 1 : 0;
  const pushRows = operation === "push" ? demoPushItemRows() : [];
  const pushProcessed = pushRows.filter(
    (item) => item.status !== "pending" && item.status !== "running"
  ).length;
  const pushRunning = pushRows.find((item) => item.status === "running") ?? null;
  const status = demoContentTaskCancelled
    ? ("cancelled" as const)
    : active
      ? ("running" as const)
      : partial
        ? ("failed" as const)
        : ("success" as const);
  const total = pushRows.length || 3;
  const processed = pushRows.length ? pushProcessed : demoContentTaskCancelled ? 2 : active ? 1 : 3;
  return {
    id: DEMO_CONTENT_TASK_ID,
    kind: "content-repo",
    source: "content-repo",
    operation,
    origin: "manual",
    status,
    phase: active ? "uploading" : status,
    total,
    processed,
    failed,
    skipped: pushRows.length ? pushRows.filter((item) => item.status === "skipped").length : 1,
    blocked: 0,
    conflicts: demoContentTaskOperation === "merge" ? 1 : 0,
    mediaTotal: pushRows.length ? pushRows.reduce((sum, item) => sum + item.mediaTotal, 0) : 2,
    mediaProcessed: pushRows.length
      ? pushRows.reduce((sum, item) => sum + item.mediaProcessed, 0)
      : active
        ? 1
        : 2,
    mediaFailed: 0,
    currentPath: active ? (pushRunning?.path ?? "blog/content-repo-sync.md") : null,
    percent:
      status === "success" || status === "unchanged" ? 100 : Math.round((processed / total) * 100),
    startedAt,
    finishedAt: active ? null : now - 1000,
    cancelRequested: demoContentTaskCancelled,
    error: failed ? "GitHub 请求被拒绝（模拟）" : null,
  };
}

function demoContentTaskProgress() {
  const task = demoContentTaskSummary();
  const scene = getWebDemoState(window.location, "admin").scene;
  const active = task.status === "running";
  return {
    task,
    items:
      scene === "admin-repo-legacy"
        ? []
        : task.operation === "push"
          ? demoPushItemRows()
          : [
              {
                path: "blog/content-repo-sync.md",
                contentId: "demo-post-content-repo-sync",
                kind: "post",
                status: active ? "running" : "success",
                reason: null,
                error: null,
                mediaTotal: 2,
                mediaProcessed: active ? 1 : 2,
                mediaFailed: 0,
                retryable: false,
                updatedAt: now,
              },
              {
                path: "blog/merge-demo.md",
                contentId: "demo-post-merge-demo",
                kind: "post",
                status: "skipped",
                reason: "attachment-changed",
                error: null,
                mediaTotal: 1,
                mediaProcessed: 0,
                mediaFailed: 0,
                retryable: true,
                updatedAt: now,
              },
              {
                path: "blog/remote-only.md",
                contentId: "demo-post-remote-only",
                kind: "post",
                status: "failed",
                reason: null,
                error: "认证失败：令牌没有该仓库写权限（模拟）",
                mediaTotal: 0,
                mediaProcessed: 0,
                mediaFailed: 0,
                retryable: true,
                updatedAt: now,
              },
            ],
    result: JSON.stringify({
      operation: task.operation,
      outcome: "pushed",
      repository: "IvanLi-CN/blog-contents",
      ref: "main",
      commit: "0f1e2d3c4b5a69788796a5b4c3d2e1f001122334",
      commits: ["0f1e2d3c4b5a69788796a5b4c3d2e1f001122334"],
      counts: {
        post: task.operation === "push" ? DEMO_PUSH_CONTENTS.length : 1,
        media: task.operation === "push" ? DEMO_PUSH_CONTENTS.length * 2 : 2,
      },
      batches: 1,
      message: "Pushed 1 commit(s) in 1 batch(es)",
    }),
  };
}

function demoContentTasks() {
  return [demoContentTaskSummary()];
}

function resetDemoContentSyncState() {
  demoIndexCancelled = false;
  demoIndexStarted = false;
  demoPlaybookSyncCancelled = false;
  demoPlaybookSyncStarted = false;
  demoProjectStatusStartedAt = null;
  demoContentTaskStarted = false;
  demoContentTaskCancelled = false;
  demoContentTaskOperation = "push";
}

function ensureDemoCommentsResetListener() {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  if (commentsResetWindow === window) return;
  commentsResetWindow = window;
  window.addEventListener("web-demo:action", (event) => {
    const action = (event as CustomEvent<{ action?: string }>).detail?.action;
    if (action !== "reset-state") return;
    comments.splice(0, comments.length, ...initialDemoComments.map((comment) => ({ ...comment })));
    Object.assign(demoUsagePolicy, initialDemoUsagePolicy);
    for (const user of demoUsageUsers) {
      const initialQuota = initialDemoUsageQuotas.get(user.id);
      if (initialQuota) user.quota = { ...initialQuota, policy: demoUsagePolicy };
      user.quotaStatus = initialDemoQuotaStatuses.get(user.id) ?? user.quotaStatus;
    }
    resetDemoContentSyncState();
    resetDemoPats();
    resetDemoPlaybookState();
  });
}

const tagGroups: TagGroup[] = [
  { key: "frontend", title: "Frontend", tags: ["React", "Hooks"] },
  { key: "backend", title: "Backend", tags: ["Redis", "GraphQL", "API"] },
  { key: "ops", title: "Operations", tags: ["Kubernetes", "Ops"] },
];

const tagSummaries: TagSummary[] = ["React", "Redis", "GraphQL", "Kubernetes"].map((name) => ({
  name,
  segments: [name],
  lastSegment: name,
  count: 1,
  postCount: 1,
  memoCount: 0,
  projectCount: 0,
  topicCount: 0,
  playbookProjectCount: 0,
}));

const demoTagDescriptions: Record<string, string> = {};
let demoDormantTags: DormantTagEnhancement[] = [];

let pats: PersonalAccessTokenListRow[] = [
  createPat("pat-1", "CI deploy token", now - 8 * 86_400_000, null),
  createPat("pat-2", "Local automation", now - 18 * 86_400_000, now - 2 * 86_400_000),
];

const initialDemoPats: PersonalAccessTokenListRow[] = pats.map((row) => ({
  token: { ...row.token, scopes: [...row.token.scopes] },
  user: { ...row.user },
}));

function resetDemoPats() {
  pats = initialDemoPats.map((row) => ({
    token: { ...row.token, scopes: [...row.token.scopes] },
    user: { ...row.user },
  }));
}

function demoMetric(input: Partial<AdminUsageMetric> = {}): AdminUsageMetric {
  const metric: AdminUsageMetric = {
    callCount: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    estimatedCallCount: 0,
    incompleteCallCount: 0,
    successCallCount: 0,
    failureCallCount: 0,
    cancelledCallCount: 0,
    actualCallCount: 0,
    missingCallCount: 0,
    ...input,
  };
  return metric;
}

const demoUsagePolicy: AdminUsersResponse["policy"] = {
  id: "demo-global",
  scope: "global",
  tokenHourlyLimit: 10_000_000,
  tokenWeeklyLimit: 100_000_000,
  questionHourlyLimit: 60,
  questionWeeklyLimit: 300,
  maxConversations: 3,
  retentionMs: 7 * 24 * 60 * 60 * 1000,
  timezone: "Asia/Shanghai",
  createdAt: now - 86_400_000,
  updatedAt: now - 3_600_000,
};

const demoUsageUsers: AdminUsageUser[] = [
  {
    id: "demo-user-ivan",
    displayName: "Ivan Li",
    email: "ivan@example.com",
    avatarUrl: "/site-assets/default-avatar.svg",
    profileUrl: null,
    isAdmin: true,
    identityProviders: ["admin", "github"],
    usage: {
      hour: demoMetric({
        callCount: 8,
        inputTokens: 32_400,
        cachedInputTokens: 8_100,
        outputTokens: 6_800,
        totalTokens: 39_200,
        successCallCount: 7,
        failureCallCount: 1,
        actualCallCount: 8,
      }),
      week: demoMetric({
        callCount: 76,
        inputTokens: 283_000,
        cachedInputTokens: 54_000,
        outputTokens: 64_000,
        totalTokens: 347_000,
        successCallCount: 70,
        failureCallCount: 4,
        cancelledCallCount: 2,
        actualCallCount: 76,
      }),
      allTime: demoMetric({
        callCount: 428,
        inputTokens: 1_840_000,
        cachedInputTokens: 328_000,
        outputTokens: 402_000,
        totalTokens: 2_242_000,
        successCallCount: 403,
        failureCallCount: 16,
        cancelledCallCount: 9,
        actualCallCount: 428,
      }),
    },
    quota: {
      policy: demoUsagePolicy,
      cycleId: "admin-unlimited",
      cycleStartAt: 0,
      tokenHour: 0,
      tokenWeek: 0,
      questionHour: 0,
      questionWeek: 0,
    },
    quotaStatus: "unlimited",
  },
  {
    id: "demo-user-rui",
    displayName: "Rui Reader",
    email: "rui@example.com",
    avatarUrl: "/site-assets/default-avatar.svg",
    profileUrl: "https://github.com/rui-demo",
    isAdmin: false,
    identityProviders: ["github"],
    usage: {
      hour: demoMetric({
        callCount: 3,
        inputTokens: 12_800,
        cachedInputTokens: 2_400,
        outputTokens: 2_900,
        totalTokens: 15_700,
        successCallCount: 3,
        actualCallCount: 3,
      }),
      week: demoMetric({
        callCount: 21,
        inputTokens: 95_000,
        cachedInputTokens: 18_000,
        outputTokens: 22_000,
        totalTokens: 117_000,
        successCallCount: 19,
        failureCallCount: 1,
        incompleteCallCount: 1,
        missingCallCount: 1,
        actualCallCount: 21,
      }),
      allTime: demoMetric({
        callCount: 113,
        inputTokens: 492_000,
        cachedInputTokens: 83_000,
        outputTokens: 106_000,
        totalTokens: 598_000,
        successCallCount: 103,
        failureCallCount: 6,
        cancelledCallCount: 4,
        estimatedCallCount: 2,
        incompleteCallCount: 3,
        missingCallCount: 3,
        actualCallCount: 111,
      }),
    },
    quota: {
      policy: demoUsagePolicy,
      cycleId: "rui-cycle",
      cycleStartAt: now - 3 * 86_400_000,
      tokenHour: 12_400,
      tokenWeek: 117_000,
      questionHour: 3,
      questionWeek: 21,
    },
    quotaStatus: "available",
  },
  {
    id: "demo-user-ming",
    displayName: "Ming Reader",
    email: "ming@example.com",
    avatarUrl: "/site-assets/default-avatar.svg",
    profileUrl: "https://github.com/ming-demo",
    isAdmin: false,
    identityProviders: ["github"],
    usage: {
      hour: demoMetric({
        callCount: 18,
        inputTokens: 1_900_000,
        cachedInputTokens: 220_000,
        outputTokens: 250_000,
        totalTokens: 2_150_000,
        successCallCount: 17,
        incompleteCallCount: 1,
        missingCallCount: 1,
        actualCallCount: 18,
      }),
      week: demoMetric({
        callCount: 59,
        inputTokens: 8_200_000,
        cachedInputTokens: 1_200_000,
        outputTokens: 1_400_000,
        totalTokens: 9_600_000,
        successCallCount: 54,
        failureCallCount: 3,
        cancelledCallCount: 2,
        actualCallCount: 59,
      }),
      allTime: demoMetric({
        callCount: 240,
        inputTokens: 26_800_000,
        cachedInputTokens: 4_200_000,
        outputTokens: 4_900_000,
        totalTokens: 31_700_000,
        successCallCount: 223,
        failureCallCount: 10,
        cancelledCallCount: 7,
        actualCallCount: 240,
      }),
    },
    quota: {
      policy: demoUsagePolicy,
      cycleId: "ming-cycle",
      cycleStartAt: now - 4 * 86_400_000,
      tokenHour: 9_700_000,
      tokenWeek: 100_000_000,
      questionHour: 60,
      questionWeek: 300,
    },
    quotaStatus: "exhausted",
  },
];

const initialDemoUsagePolicy = { ...demoUsagePolicy };
const initialDemoUsageQuotas = new Map(
  demoUsageUsers.map((user) => [user.id, { ...user.quota, policy: demoUsagePolicy }])
);
const initialDemoQuotaStatuses = new Map(
  demoUsageUsers.map((user) => [user.id, user.quotaStatus] as const)
);

function demoUsageDay(offset: number) {
  return shiftDemoDay(demoDayFromTimestamp(now), -offset);
}

function shiftDemoDay(day: string, offset: number) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function demoDayCount(from: string, to: string) {
  return Math.max(
    1,
    Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

const DEMO_DAY_MS = 86_400_000;
const DEMO_TIMEZONE = "Asia/Shanghai";

function demoLocalMidnightUtc(day: string) {
  return Date.parse(`${day}T00:00:00.000Z`) - 8 * 60 * 60 * 1_000;
}

function demoDayFromTimestamp(timestamp: number) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: DEMO_TIMEZONE,
    calendar: "iso8601",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(
    parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value])
  );
  return `${values.year}-${values.month}-${values.day}`;
}

type DemoUsageRecord = {
  id: string;
  day: string;
  occurredAt: number;
  frontendUserId: string;
  feature: string;
  provider: string;
  model: string;
  status: AdminAiUsageOverview["details"][number]["status"];
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  estimated: boolean;
  usageComplete: boolean;
};

function demoMetricFromRecords(records: DemoUsageRecord[]) {
  const metric = demoMetric();
  for (const record of records) {
    metric.callCount += 1;
    metric.inputTokens += record.inputTokens ?? 0;
    metric.cachedInputTokens += record.cachedInputTokens ?? 0;
    metric.outputTokens += record.outputTokens ?? 0;
    metric.reasoningTokens += record.reasoningTokens ?? 0;
    metric.totalTokens += record.totalTokens ?? 0;
    if (record.estimated) metric.estimatedCallCount += 1;
    if (!record.usageComplete) metric.incompleteCallCount += 1;
    if (record.status === "success") metric.successCallCount += 1;
    if (record.status === "failure") metric.failureCallCount += 1;
    if (record.status === "cancelled") metric.cancelledCallCount += 1;
  }
  metric.actualCallCount = Math.max(0, metric.callCount - metric.estimatedCallCount);
  metric.missingCallCount = metric.incompleteCallCount;
  return metric;
}

function buildDemoUsageRecords(from: string, to: string) {
  const days = demoDayCount(from, to);
  const features = ["assistant", "search", "tag-organizer"];
  const models = ["openai/gpt-4.1-mini", "BAAI/bge-m3"];
  const users = ["demo-user-ivan", "demo-user-rui", "demo-user-ming"];
  const todayDay = demoUsageDay(0);
  const dayNumber = (day: string) => Math.floor(Date.parse(`${day}T00:00:00Z`) / DEMO_DAY_MS);
  const positiveModulo = (value: number, divisor: number) =>
    ((value % divisor) + divisor) % divisor;
  return Array.from({ length: days }, (_, dayIndex) => {
    const day = shiftDemoDay(from, dayIndex);
    const stableDayIndex = dayNumber(day);
    const stableOffset = positiveModulo(stableDayIndex, 12);
    const callCount = 6 + positiveModulo(stableDayIndex, 4);
    return Array.from({ length: callCount }, (_, callIndex): DemoUsageRecord => {
      const status =
        positiveModulo(stableDayIndex, 4) === 0 && callIndex === 0
          ? "failure"
          : positiveModulo(stableDayIndex, 7) === 0 && callIndex === 1
            ? "cancelled"
            : positiveModulo(stableDayIndex, 3) === 2 && callIndex === 2
              ? "missing"
              : "success";
      const incomplete = status === "missing";
      const inputTokens = incomplete ? null : 1_800 + stableOffset * 20 + callIndex * 80;
      const cachedInputTokens = inputTokens === null ? null : 300 + (callIndex % 3) * 100;
      const outputTokens = incomplete ? 2_100 : 650 + (callIndex % 4) * 120;
      const reasoningTokens = incomplete ? null : callIndex % 2 === 0 ? 80 : 0;
      const occurredAt =
        day === todayDay
          ? now - callIndex * 600_000
          : Date.parse(`${day}T12:00:00.000Z`) - callIndex * 600_000;
      return {
        id: `demo-usage-${day}-${callIndex}`,
        day,
        occurredAt,
        frontendUserId: users[positiveModulo(stableDayIndex + callIndex, users.length)],
        feature: features[positiveModulo(stableDayIndex + callIndex, features.length)],
        provider: "openai-compatible",
        model: models[positiveModulo(stableDayIndex + callIndex, models.length)],
        status,
        inputTokens,
        cachedInputTokens,
        outputTokens,
        reasoningTokens,
        totalTokens:
          inputTokens === null ? outputTokens : inputTokens + outputTokens + (reasoningTokens ?? 0),
        estimated: incomplete,
        usageComplete: !incomplete,
      };
    });
  }).flat();
}

const demoUsageHistory = buildDemoUsageRecords(demoUsageDay(364), demoUsageDay(0));

function syncDemoUsageUserMetrics() {
  const today = demoUsageDay(0);
  const ranges = {
    week: demoUsageHistory.filter((record) => record.day >= demoUsageDay(6) && record.day <= today),
    allTime: demoUsageHistory,
  };
  const recentHour = demoUsageHistory.filter((record) => record.occurredAt >= now - 3_600_000);
  for (const user of demoUsageUsers) {
    user.usage = {
      hour: demoMetricFromRecords(recentHour.filter((record) => record.frontendUserId === user.id)),
      week: demoMetricFromRecords(
        ranges.week.filter((record) => record.frontendUserId === user.id)
      ),
      allTime: demoMetricFromRecords(
        ranges.allTime.filter((record) => record.frontendUserId === user.id)
      ),
    };
  }
}

syncDemoUsageUserMetrics();

function syncDemoQuotaStatuses() {
  for (const user of demoUsageUsers) {
    if (user.isAdmin) {
      user.quotaStatus = "unlimited";
      continue;
    }
    const { policy } = user.quota;
    user.quotaStatus =
      user.quota.tokenHour >= policy.tokenHourlyLimit ||
      user.quota.tokenWeek >= policy.tokenWeeklyLimit ||
      user.quota.questionHour >= policy.questionHourlyLimit ||
      user.quota.questionWeek >= policy.questionWeeklyLimit
        ? "exhausted"
        : "available";
  }
}

function demoAiUsageOverview(url: URL): AdminAiUsageOverview {
  const range = url.searchParams.get("range") ?? "7d";
  const customFrom = url.searchParams.get("from") ?? demoUsageDay(6);
  const customTo = url.searchParams.get("to") ?? demoUsageDay(0);
  const dayCount =
    range === "today"
      ? 1
      : range === "30d"
        ? 30
        : range === "90d"
          ? 90
          : range === "365d"
            ? 365
            : range === "custom"
              ? demoDayCount(customFrom, customTo)
              : 7;
  const status = url.searchParams.get("status");
  const user = url.searchParams.get("user");
  const feature = url.searchParams.get("feature");
  const model = url.searchParams.get("model");
  const groupBy = url.searchParams.get("groupBy") ?? "feature";
  const from = range === "custom" ? customFrom : demoUsageDay(dayCount - 1);
  const to = range === "custom" ? customTo : demoUsageDay(0);
  const detailCutoff = now - 90 * DEMO_DAY_MS;
  const detailAvailableFrom = demoDayFromTimestamp(detailCutoff);
  const records = demoUsageHistory.filter((record) => record.day >= from && record.day <= to);
  const filteredRecords = records.filter((record) => {
    if (user && record.frontendUserId !== user) return false;
    if (feature && record.feature !== feature) return false;
    if (model && record.model !== model) return false;
    if (status && (record.occurredAt < detailCutoff || record.status !== status)) return false;
    return true;
  });
  const days = Array.from({ length: dayCount }, (_, index) => {
    const day = shiftDemoDay(from, index);
    return {
      day,
      ...demoMetricFromRecords(filteredRecords.filter((record) => record.day === day)),
    };
  });
  const metric = demoMetricFromRecords(filteredRecords);
  const groupKeys = [
    ...new Set(
      filteredRecords.map((record) =>
        groupBy === "user"
          ? `user:${record.frontendUserId}`
          : groupBy === "model"
            ? `model:${record.model}`
            : `feature:${record.feature}`
      )
    ),
  ];
  const groupRows = groupKeys.map((key) => {
    const [kind, value] = key.split(":", 2);
    const rows = filteredRecords.filter((record) =>
      kind === "user"
        ? record.frontendUserId === value
        : kind === "model"
          ? record.model === value
          : record.feature === value
    );
    return {
      key,
      label:
        kind === "user"
          ? (demoUsageUsers.find((item) => item.id === value)?.displayName ?? value)
          : kind === "feature"
            ? value === "tag-organizer"
              ? "标签整理"
              : value === "assistant"
                ? "站内助手"
                : "搜索"
            : value,
      frontendUserId: kind === "user" ? value : null,
      feature: kind === "feature" ? value : null,
      model: kind === "model" ? value : null,
      ...demoMetricFromRecords(rows),
    };
  });
  const detailRecords = filteredRecords.filter((record) => record.occurredAt >= detailCutoff);
  const details = detailRecords
    .slice()
    .sort((left, right) => right.occurredAt - left.occurredAt)
    .slice(0, 500);
  const hasSummaryCoverage = from < detailAvailableFrom;
  const hasDetailCoverage = to >= detailAvailableFrom;
  return {
    timezone: DEMO_TIMEZONE,
    range: {
      preset: range as AdminAiUsageOverview["range"]["preset"],
      from,
      to,
      startAt: demoLocalMidnightUtc(from),
      endAt: demoLocalMidnightUtc(shiftDemoDay(to, 1)),
    },
    metric,
    trend: days,
    groups: groupRows,
    details,
    detailTotal: detailRecords.length,
    detailsTruncated: detailRecords.length > details.length,
    facets: {
      users: demoUsageUsers.map((item) => ({ id: item.id, label: item.displayName })),
      features: ["assistant", "search", "tag-organizer"],
      models: ["openai/gpt-4.1-mini", "BAAI/bge-m3"],
    },
    retention: {
      detailRetentionDays: 90,
      detailAvailableFrom,
      rangeCoverage:
        hasSummaryCoverage && hasDetailCoverage
          ? "mixed"
          : hasSummaryCoverage
            ? "summary"
            : "detail",
      resultFilterCoverage: status
        ? hasSummaryCoverage
          ? "summary"
          : "detail"
        : hasSummaryCoverage && hasDetailCoverage
          ? "mixed"
          : hasSummaryCoverage
            ? "summary"
            : "detail",
    },
  };
}

function demoDashboardAiUsage(): AdminDashboardAiUsage {
  const today = demoUsageDay(0);
  const from = demoUsageDay(6);
  const dataMode = getWebDemoState(window.location, "admin").data;
  const weekRecords = demoUsageHistory.filter(
    (record) => record.day >= from && record.day <= today
  );
  const records =
    dataMode === "empty"
      ? []
      : dataMode === "dense"
        ? [...weekRecords, ...weekRecords]
        : weekRecords;
  const trend = Array.from({ length: 7 }, (_, index) => {
    const day = shiftDemoDay(from, index);
    return { day, ...demoMetricFromRecords(records.filter((record) => record.day === day)) };
  });
  return {
    timezone: DEMO_TIMEZONE,
    range: { from, to: today },
    metric: demoMetricFromRecords(records),
    trend,
  };
}

const demoChatSecret: AdminLlmSettingsPayload["settings"]["chat"]["apiKey"] = {
  hasValue: true,
  maskedValue: "sk-live-••••••••••••",
  source: "db",
  requiresMasterKey: false,
};

function inheritedDemoSecret(
  secret: AdminLlmSettingsPayload["settings"]["chat"]["apiKey"]
): AdminLlmSettingsPayload["settings"]["embedding"]["apiKey"] {
  if (!secret.hasValue) return missingDemoSecret();
  return {
    hasValue: secret.hasValue,
    maskedValue: secret.maskedValue,
    source: "inherited",
    requiresMasterKey: false,
  };
}

function missingDemoSecret(): AdminLlmSettingsPayload["settings"]["embedding"]["apiKey"] {
  return {
    hasValue: false,
    maskedValue: null,
    source: "missing",
    requiresMasterKey: false,
  };
}

function resolveDemoCustomSecret(
  current: AdminLlmSettingsPayload["settings"]["embedding"]["apiKey"],
  input: { apiKeyInput?: string; clearApiKey?: boolean }
) {
  if (input.clearApiKey) return missingDemoSecret();
  if (input.apiKeyInput?.trim()) return { ...demoChatSecret, maskedValue: "sk-demo-••••••••" };
  return current;
}

let llmSettings: AdminLlmSettingsPayload = {
  savedAt: now - 3_600_000,
  settings: {
    chat: {
      model: "openai/gpt-4.1-mini",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: demoChatSecret,
    },
    embedding: {
      model: "text-embedding-3-small",
      useCustomProvider: false,
      baseUrlMode: "inherit",
      baseUrl: "",
      apiKeyMode: "inherit",
      apiKey: inheritedDemoSecret(demoChatSecret),
    },
    rerank: {
      model: "cohere/rerank-3.5",
      useCustomProvider: false,
      baseUrlMode: "inherit",
      baseUrl: "",
      apiKeyMode: "inherit",
      apiKey: inheritedDemoSecret(demoChatSecret),
    },
  },
  resolved: {
    chat: {
      model: "openai/gpt-4.1-mini",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKeyAvailable: true,
      sources: { model: "db", baseUrl: "db", apiKey: "db" },
    },
    embedding: {
      model: "text-embedding-3-small",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKeyAvailable: true,
      sources: { model: "db", baseUrl: "inherited", apiKey: "inherited" },
    },
    rerank: {
      model: "cohere/rerank-3.5",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKeyAvailable: true,
      sources: { model: "db", baseUrl: "inherited", apiKey: "inherited" },
    },
  },
  hints: {
    embeddingReindexRequired: false,
    embeddingReindexSuggested: false,
    currentIndexedModel: "text-embedding-3-small",
    currentResolvedModel: "text-embedding-3-small",
    currentIndexedUpdatedAt: now - 7_200_000,
    embeddingConfigUpdatedAt: now - 3_600_000,
  },
};

let demoEmbeddingCustomSecret = missingDemoSecret();
let demoRerankCustomSecret = missingDemoSecret();

function applyDemoLlmSettingsUpdate(input: AdminLlmSettingsUpdateInput) {
  const savedAt = Date.now();
  const embeddingUsesCustomProvider = input.embedding.useCustomProvider;
  const rerankUsesCustomProvider = input.rerank.useCustomProvider;
  const chatApiKey = input.chat.clearApiKey
    ? {
        ...llmSettings.settings.chat.apiKey,
        hasValue: false,
        maskedValue: null,
        source: "missing" as const,
      }
    : input.chat.apiKeyInput?.trim()
      ? { ...demoChatSecret, maskedValue: "sk-demo-••••••••" }
      : llmSettings.settings.chat.apiKey;
  let embeddingApiKey: AdminSecretState;
  if (!embeddingUsesCustomProvider) {
    embeddingApiKey = inheritedDemoSecret(chatApiKey);
  } else {
    demoEmbeddingCustomSecret = resolveDemoCustomSecret(demoEmbeddingCustomSecret, input.embedding);
    embeddingApiKey = demoEmbeddingCustomSecret;
  }
  let rerankApiKey: AdminSecretState;
  if (!rerankUsesCustomProvider) {
    rerankApiKey = inheritedDemoSecret(embeddingApiKey);
  } else {
    demoRerankCustomSecret = resolveDemoCustomSecret(demoRerankCustomSecret, input.rerank);
    rerankApiKey = demoRerankCustomSecret;
  }
  const embeddingBaseUrl = embeddingUsesCustomProvider
    ? input.embedding.baseUrl
    : input.chat.baseUrl;
  const rerankBaseUrl = rerankUsesCustomProvider ? input.rerank.baseUrl : embeddingBaseUrl;
  const savedEmbeddingBaseUrl = embeddingUsesCustomProvider
    ? input.embedding.baseUrl
    : llmSettings.settings.embedding.baseUrl;
  const savedRerankBaseUrl = rerankUsesCustomProvider
    ? input.rerank.baseUrl
    : llmSettings.settings.rerank.baseUrl;

  llmSettings = {
    savedAt,
    settings: {
      chat: { model: input.chat.model, baseUrl: input.chat.baseUrl, apiKey: chatApiKey },
      embedding: {
        model: input.embedding.model,
        useCustomProvider: embeddingUsesCustomProvider,
        baseUrlMode: embeddingUsesCustomProvider ? "custom" : "inherit",
        baseUrl: savedEmbeddingBaseUrl,
        apiKeyMode: embeddingUsesCustomProvider ? "custom" : "inherit",
        apiKey: embeddingApiKey,
      },
      rerank: {
        model: input.rerank.model,
        useCustomProvider: rerankUsesCustomProvider,
        baseUrlMode: rerankUsesCustomProvider ? "custom" : "inherit",
        baseUrl: savedRerankBaseUrl,
        apiKeyMode: rerankUsesCustomProvider ? "custom" : "inherit",
        apiKey: rerankApiKey,
      },
    },
    resolved: {
      chat: {
        model: input.chat.model,
        baseUrl: input.chat.baseUrl,
        apiKeyAvailable: chatApiKey.hasValue,
        sources: { model: "db", baseUrl: "db", apiKey: chatApiKey.source },
      },
      embedding: {
        model: input.embedding.model,
        baseUrl: embeddingBaseUrl,
        apiKeyAvailable: embeddingApiKey.hasValue,
        sources: {
          model: "db",
          baseUrl: embeddingUsesCustomProvider ? "db" : "inherited",
          apiKey: embeddingApiKey.source,
        },
      },
      rerank: {
        model: input.rerank.model,
        baseUrl: rerankBaseUrl,
        apiKeyAvailable: rerankApiKey.hasValue,
        sources: {
          model: "db",
          baseUrl: rerankUsesCustomProvider ? "db" : "inherited",
          apiKey: rerankApiKey.source,
        },
      },
    },
    hints: {
      ...llmSettings.hints,
      currentResolvedModel: input.embedding.model,
      embeddingConfigUpdatedAt: savedAt,
    },
  };
}

class DemoApiError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "DemoApiError";
    this.status = status;
  }
}

type DemoMergeRegion =
  | { kind: "stable"; text: string }
  | { kind: "conflict"; base: string; local: string; remote: string };

/**
 * A full-length article for the merge surface. The demo diff must exercise the
 * real shape: long unchanged stretches that collapse, and conflicts spread
 * through the document instead of a single stub line.
 */
const demoMergeRegions: DemoMergeRegion[] = [
  { kind: "stable", text: "---" },
  {
    kind: "conflict",
    base: "title: 内容仓库同步的边界",
    local: "title: 内容仓库同步的边界（补注）",
    remote: "title: 内容仓库同步的边界（修订）",
  },
  { kind: "stable", text: "slug: merge-demo\ndate: 2026-01-02\ndraft: false\npublic: true" },
  {
    kind: "conflict",
    base: "tags: [release]",
    local: "tags: [release, notes]",
    remote: "tags: [release, ops]",
  },
  {
    kind: "stable",
    text: `---

# 内容仓库同步的边界

博客的正文与闪念最终落在一份可版本化的内容仓库里。数据库保存内容身份、媒体引用与同步基线，仓库保存可审阅的历史。这两个事实分开之后，任何一次写入都必须回答同一个问题：这次写入改变了哪一侧，另一侧是否已经前进。

本文记录这条边界在实现中的形态：检查、差异、裁决、推送与回滚。它不描述具体的发布窗口，也不替代内容仓库的写入规范。`,
  },
  {
    kind: "conflict",
    base: `## 基线

基线记录上一次双方一致的文档摘要。检查任务以基线为锚点，分别计算本地与远端的摘要，再决定内容是否需要合并。`,
    local: `## 基线

基线记录上一次双方一致的文档摘要。检查任务以基线为锚点，分别计算本地与远端的摘要，再决定内容是否需要合并。本地补充：基线按路径索引，同一路径只能存在一条基线记录。`,
    remote: `## 基线

基线记录上一次双方一致的文档摘要。检查任务以基线为锚点，分别计算本地与远端的摘要，再决定是否需要合并，并在合并后推进基线。远端修订：基线还保存仓库提交标识，用于追溯来源。`,
  },
  {
    kind: "stable",
    text: `## 检查流程

一次检查包含四步：

1. 读取内容仓库的目标分支，拿到目录与每个文件的 blob 摘要。
2. 读取本地内容根，构建规范文档并计算摘要。
3. 以基线为参照，为每个路径判定状态：一致、待推送、待拉取、远端新增、远端删除或需要合并。
4. 汇总计数，交给管理端展示。

检查是只读的。它不写入数据库，也不改写内容文件；所有写入都发生在后续的裁决或同步动作里。`,
  },
  {
    kind: "conflict",
    base: `## 冲突判定

路径两侧都改变时进入合并。frontmatter 按字段比较，正文按段落比较；两侧改动落在不同位置时自动合并，落在同一位置时保留冲突。`,
    local: `## 冲突判定

路径两侧都改变时进入合并。frontmatter 按字段比较，正文按段落比较；两侧改动落在不同位置时自动合并，落在同一位置时保留冲突。本地补充：标题、摘要与标签始终按冲突处理，不参与自动合并。`,
    remote: `## 冲突判定

路径两侧都改变时进入合并。frontmatter 按字段比较，正文按行比较；两侧改动落在不同位置时自动合并，落在同一位置时保留冲突。远端修订：正文比较以行为单位，避免段落级合并掩盖行内改动。`,
  },
  {
    kind: "stable",
    text: `## 自动合并的边界

自动合并只处理可以证明安全的改动：

- 一侧未改变的区域直接采用另一侧。
- 两侧新增到不同位置的段落按顺序拼接。
- 删除与新增不交叉时分别保留。

任何需要解释的改动都留给人工裁决。自动合并不会猜测意图，也不会覆盖人工已经保存过的结果。`,
  },
  {
    kind: "stable",
    text: `## 推送与拉取

推送以单次提交写入仓库，提交信息包含内容路径与摘要。推送成功后基线推进到新的远端摘要，本地状态变为一致。

拉取先比较远端摘要与当前基线，只接受快进的远端版本。远端历史被改写时拒绝拉取，要求人工合并。两条路径都不触发自动发布。`,
  },
  {
    kind: "conflict",
    base: `## 媒体身份

媒体文件按内容摘要命名，同一份图片在不同文章之间共享身份。正文里的引用保存仓库相对路径，渲染时再解析为站点地址。`,
    local: `## 媒体身份

媒体文件按内容摘要命名，同一份图片在不同文章之间共享身份。正文里的引用保存仓库相对路径，渲染时再解析为站点地址。本地补充：替换图片时先写入新摘要，再改写引用，旧文件保留到下一次清理。`,
    remote: `## 媒体身份

媒体按清单登记，清单记录路径、摘要与尺寸；同一份图片在不同文章之间共享摘要。正文里的引用保存仓库相对路径，渲染时再解析为站点地址。远端修订：清单之外的媒体文件在检查时视为缺失。`,
  },
  {
    kind: "stable",
    text: `## 回滚

回滚是内容仓库的一次普通提交：把路径恢复到指定提交的版本，再让检查任务重新计算状态。动态服务不保存历史版本，也不提供管理端的时间旅行界面。

数据库快照与内容仓库回滚相互独立。数据库恢复不会改写仓库，仓库回滚也不会删除已生成的向量索引；两者都需要单独确认。`,
  },
  {
    kind: "stable",
    text: `## 观测

每次检查输出一份计数：一致、待推送、待拉取、远端新增、远端删除与需要合并。管理端展示这些计数，并在详情里给出每一处差异。

失败会保留原始错误，分类为未配置、令牌失效、远端不可达与文档解析失败。失败不会自动重试，也不会把状态推进到一致。`,
  },
  {
    kind: "stable",
    text: `## 常见问题

- 为什么推送没有立刻出现在线上？静态站点按发布流程重建，动态读取按缓存周期刷新。
- 合并会覆盖本地改动吗？不会，合并结果只有保存后才写入内容库。
- 冲突可以自动裁决吗？只有两侧改动互不重叠的区域会被自动合并。
- 基线丢失怎么办？重新执行一次检查，以当前远端摘要重建基线。
- 仓库暂时不可达时能编辑吗？可以，编辑只依赖本地内容库。`,
  },
  {
    kind: "stable",
    text: `## 结语

同步的价值不在于自动，而在于每次改动都能回答：改了什么、为什么改、谁裁决的。把这三件事留在仓库历史里，比任何一次自动合并都重要。`,
  },
];

function demoMergeDocument(side: "base" | "local" | "remote") {
  return demoMergeRegions
    .map((region) => (region.kind === "stable" ? region.text : region[side]))
    .join("\n");
}

export function setupAdminDemoApiMocks() {
  ensureDemoCommentsResetListener();
  syncDemoSiteFeatureSettings();
  if (window.__adminDemoApiMockInstalled) return;
  window.__adminDemoApiMockInstalled = true;

  const originalFetch = window.fetch.bind(window);

  window.fetch = (async (input, init) => {
    const request = normalizeRequest(input, init);
    if (!request) return originalFetch(input, init);

    const { url, method } = request;
    if (url.origin !== window.location.origin) return originalFetch(input, init);

    if (import.meta.env.VITE_WEB_DEMO_E2E_FIXTURE === "true" && !isE2eFixtureRoute()) {
      return originalFetch(input, init);
    }

    const isDemoApiRequest =
      url.pathname.startsWith("/api/admin/") || url.pathname.startsWith("/api/files/");
    if (!isDemoApiRequest) return originalFetch(input, init);

    const signal = combineAbortSignals(request.signal, getWebDemoRequestSignal());
    const environment = getWebDemoEnvironment(window.location, "admin");
    await waitForWebDemoRequest(environment, signal);

    if (url.pathname.startsWith("/api/admin/")) {
      return handleAdminRequest(url, method, init, signal, environment);
    }

    if (url.pathname.startsWith("/api/files/")) {
      assertWebDemoRequestAvailable(environment, signal);
      if (environment.persona !== "admin") {
        return json({ error: { code: "FORBIDDEN", message: "演示会话没有管理员权限。" } }, 403);
      }
      return handleFileAssetRequest(url);
    }

    return originalFetch(input, init);
  }) as typeof window.fetch;
}

function isE2eFixtureRoute() {
  if (window.location.pathname !== "/admin/posts/editor") return false;

  const params = new URLSearchParams(window.location.search);
  if (params.get("slug") === "react-hooks-deep-dive") {
    window.sessionStorage.setItem(E2E_FIXTURE_SESSION_KEY, "true");
    return true;
  }

  return window.sessionStorage.getItem(E2E_FIXTURE_SESSION_KEY) === "true";
}

declare global {
  interface Window {
    __adminDemoApiMockInstalled?: boolean;
  }
}

function normalizeRequest(input: RequestInfo | URL, init?: RequestInit) {
  try {
    const url =
      typeof input === "string" || input instanceof URL
        ? new URL(input, window.location.origin)
        : new URL(input.url, window.location.origin);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    return { url, method, signal };
  } catch {
    return null;
  }
}

const demoSearchSettings: AdminSearchSettings = {
  policy: structuredClone(DEFAULT_SEARCH_POLICY),
  quality: {},
  status: {
    rag: { available: true, qualityStatus: "not-run" },
  },
};
const demoSearchRuns = new Map<string, SearchValidationRun>();
const demoSearchRevision = { rag: 0 };

const demoOidcEnvironmentSettings: AdminOidcSettingsPayload = {
  revision: 0,
  updatedAt: null,
  source: "environment",
  settings: {
    providerName: "Authelia",
    issuer: "https://auth.example.com:8443",
    clientId: "blog",
    clientSecretConfigured: true,
    clientSecretStored: false,
    clientSecretSource: "environment",
    redirectUri: "https://blog.example.com:8443/api/admin-auth/oidc/callback",
    scopes: "openid profile email",
    portalUrl: "https://auth.example.com:8443",
    adminEmail: "author@example.com",
  },
  status: { configured: true, missing: [], invalid: [] },
};
let demoOidcSettings = structuredClone(demoOidcEnvironmentSettings);

const demoSiteFeatureSettings: AdminSiteFeatureSettings = {
  revision: 0,
  updatedAt: null,
  defaults: { assistant: { launcher: { enabled: true } } },
  settings: {
    assistant: { serviceEnabled: true, launcherEnabled: true },
  },
  resolved: {
    assistant: {
      serviceEnabled: true,
      launcherEnabled: true,
      publicLauncherEnabled: true,
    },
  },
};

function refreshDemoSiteFeatureResolution() {
  const assistant = demoSiteFeatureSettings.settings.assistant;
  demoSiteFeatureSettings.resolved.assistant = {
    serviceEnabled: assistant.serviceEnabled,
    launcherEnabled: assistant.launcherEnabled,
    publicLauncherEnabled: assistant.serviceEnabled && assistant.launcherEnabled,
  };
}

function syncDemoSiteFeatureSettings() {
  const state = getWebDemoSiteFeatureState();
  demoSiteFeatureSettings.revision = state.revision;
  demoSiteFeatureSettings.updatedAt = state.updatedAt;
  demoSiteFeatureSettings.settings.assistant = {
    serviceEnabled: state.serviceEnabled,
    launcherEnabled: state.launcherEnabled,
  };
  refreshDemoSiteFeatureResolution();
}

type DemoRagMetrics = {
  total: number;
  indexed: number | null;
  unindexed: number | null;
  outdated: number | null;
  failed: number | null;
  coverage: number | null;
};

function unifiedSyncStatus(url: URL) {
  const demoState = getWebDemoState(window.location, "admin");
  const scene = demoState.scene;
  const dataMode = demoState.data;
  const source = url.searchParams.get("source") ?? "all";
  const previous = url.searchParams.get("edition") === "previous";
  const available = scene !== "admin-sync-unconfigured";
  const invalidSnapshot = scene === "admin-sync-failed" && dataMode === "empty";
  const checking = demoPlaybookSyncStarted && !demoPlaybookSyncCancelled;
  const playbookState: PlaybookSyncState = checking
    ? "checking"
    : scene === "admin-sync-unconfigured"
      ? "unconfigured"
      : invalidSnapshot
        ? "invalid"
        : scene === "admin-sync-failed"
          ? "failed"
          : scene === "admin-sync-outdated"
            ? "stale"
            : scene === "admin-sync-disabled"
              ? "unavailable"
              : "current";
  const sourceStatus =
    playbookState === "unconfigured"
      ? "unconfigured"
      : playbookState === "invalid"
        ? "invalid"
        : playbookState === "failed"
          ? "failed"
          : playbookState === "unavailable"
            ? "unavailable"
            : "ready";
  const failureMessage =
    playbookState === "invalid"
      ? "Playbook 快照校验失败，当前版本未采用。"
      : playbookState === "failed"
        ? "GitHub 检查失败；保留上一次已采用快照。"
        : playbookState === "unconfigured"
          ? "尚未配置 Playbook 来源。"
          : null;
  const total = source === "blog" ? 299 : source === "playbook" ? 80 : 379;
  const metrics = (count: number): DemoRagMetrics => {
    const indexed = scene === "admin-sync-unindexed" ? 0 : Math.floor(count * 0.6);
    const outdated =
      scene === "admin-sync-unindexed"
        ? 0
        : scene === "admin-sync-outdated"
          ? count - indexed
          : Math.floor(count * 0.1);
    const failed = scene === "admin-sync-failed" ? Math.floor(count * 0.1) : 0;
    return {
      total: count,
      indexed: available ? indexed : null,
      unindexed: available ? count - indexed - outdated - failed : null,
      outdated: available ? outdated : null,
      failed: available ? failed : null,
      coverage: available && count ? indexed / count : null,
    };
  };
  const chunkMetrics = (counts: ReturnType<typeof metrics>) => ({
    total: counts.total * 3,
    indexed: counts.indexed === null ? null : counts.indexed * 3,
    unindexed: counts.unindexed === null ? null : counts.unindexed * 3,
    outdated: counts.outdated === null ? null : counts.outdated * 3,
    failed: counts.failed === null ? null : counts.failed * 3,
    coverage: counts.coverage,
  });
  const contents = metrics(total);
  const chunks = chunkMetrics(contents);
  const blogContents = metrics(source === "playbook" ? 0 : 299);
  const playbookContents = metrics(source === "blog" ? 0 : 80);
  const blogCoverage = metrics(299);
  const playbookCoverage = metrics(80);
  const isIncomplete = (metrics: DemoRagMetrics) =>
    metrics.indexed === null ||
    metrics.unindexed !== 0 ||
    metrics.outdated !== 0 ||
    metrics.failed !== 0;
  const semanticStatus = !available
    ? "unavailable"
    : playbookCoverage.failed !== 0
      ? "failed"
      : isIncomplete(playbookCoverage)
        ? "pending"
        : "ready";
  const currentContentHash = "c".repeat(64);
  const previousContentHash = "d".repeat(64);
  const currentSnapshot = {
    slot: "current" as const,
    provider: "github",
    repository: "IvanLi-CN/style-playbook-skills",
    ref: "main",
    commit: "a".repeat(40),
    contentHash: currentContentHash,
    checkedAt: now - 600000,
    adoptedAt: now - 600000,
    taskId: DEMO_PLAYBOOK_TASK_ID,
    edition: currentContentHash,
    editionDigest: currentContentHash,
    source: { releaseId: "100", tag: "v2.4.3" },
    sourceReleaseId: "100",
    sourceTag: "v2.4.3",
    generatedAt: new Date(now - 600000).toISOString(),
  };
  const previousSnapshot = {
    ...currentSnapshot,
    slot: "previous" as const,
    commit: "b".repeat(40),
    contentHash: previousContentHash,
    adoptedAt: now - 1_800_000,
    taskId: null,
    edition: previousContentHash,
    editionDigest: previousContentHash,
    generatedAt: new Date(now - 1_800_000).toISOString(),
  };
  const current = available ? currentSnapshot : null;
  const selectedEdition = previous ? previousSnapshot : current;
  const playbookTaskStatus = demoPlaybookSyncCancelled
    ? "cancelled"
    : playbookState === "checking"
      ? "running"
      : playbookState === "current"
        ? "success"
        : "failed";
  const playbookTask = {
    id: DEMO_PLAYBOOK_TASK_ID,
    kind: "sync",
    source: "playbook",
    origin: "manual",
    requestKey: "demo-playbook",
    target: JSON.stringify({ source: "playbook" }),
    result: JSON.stringify({
      sourceStatus,
      ...(playbookState === "stale" ? { comparison: "stale" } : {}),
      ...(failureMessage ? { error: failureMessage } : {}),
    }),
    status: playbookTaskStatus,
    phase:
      playbookState === "checking"
        ? "fetch"
        : playbookState === "stale"
          ? "compare"
          : playbookState === "invalid"
            ? "validate"
            : playbookState === "unconfigured"
              ? "configure"
              : playbookState === "unavailable"
                ? "unavailable"
                : "adopted",
    total: 80,
    processed: playbookState === "checking" ? 24 : playbookState === "current" ? 80 : 0,
    failed: playbookState === "failed" || playbookState === "invalid" ? 1 : 0,
    error: failureMessage,
    startedAt: now - 600000,
    finishedAt: playbookState === "checking" && !demoPlaybookSyncCancelled ? null : now - 1000,
    cancelRequested: demoPlaybookSyncCancelled,
    ownerToken: null,
    ownerHost: null,
    ownerPid: null,
    leaseUntil: null,
  };
  const ragTask = {
    id: DEMO_RAG_TASK_ID,
    kind: "rag",
    source: source === "blog" ? "local" : "playbook",
    origin: "manual",
    requestKey: "demo",
    target: "{}",
    result: null,
    status: demoIndexCancelled ? "cancelled" : demoIndexStarted ? "running" : "success",
    phase: demoIndexStarted ? "embedding" : "success",
    total: 240,
    processed: demoIndexStarted || demoIndexCancelled ? 144 : 240,
    failed: 0,
    error: null,
    startedAt: now - 600000,
    finishedAt: demoIndexStarted && !demoIndexCancelled ? null : now - 1000,
    cancelRequested: demoIndexCancelled,
    ownerToken: null,
    ownerHost: null,
    ownerPid: null,
    leaseUntil: null,
  };
  const incompleteSources = !available
    ? source === "blog"
      ? ["blog"]
      : source === "playbook"
        ? ["playbook"]
        : ["blog", "playbook"]
    : source === "blog"
      ? isIncomplete(blogContents)
        ? ["blog"]
        : []
      : source === "playbook"
        ? isIncomplete(playbookContents)
          ? ["playbook"]
          : []
        : [
            ...(isIncomplete(blogContents) ? ["blog"] : []),
            ...(isIncomplete(playbookContents) ? ["playbook"] : []),
          ];
  return {
    observedAt: now,
    summary: {
      registeredSources: 2,
      enabledSources:
        scene === "admin-sync-disabled" || scene === "admin-sync-unconfigured" ? 1 : 2,
      total: 404,
      totalSyncs: scene === "admin-sync-history" ? 12 : 2,
      trackingSince: now - 86400000,
      lastSyncTime: now - 600000,
    },
    content: {
      byType: { post: 27, memo: 292, project: 5, topic: 40, experience: 20, policy: 20 },
      bySource: { local: 324, playbook: 80 },
    },
    sources: [
      {
        name: "local",
        type: "local",
        enabled: true,
        total: 324,
        lastCheckAt: now - 600000,
        lastSuccessAt: now - 600000,
      },
      {
        name: "playbook",
        type: "playbook",
        enabled: scene !== "admin-sync-disabled" && scene !== "admin-sync-unconfigured",
        total: 80,
        lastCheckAt: playbookState === "unconfigured" ? null : now - 600000,
        lastSuccessAt: current ? now - 600000 : null,
      },
    ],
    playbook: {
      adopted: Boolean(current),
      state: playbookState,
      sourceStatus,
      repository: currentSnapshot.repository,
      ref: currentSnapshot.ref,
      adoptedAt: current?.adoptedAt ?? null,
      current,
      previous: previousSnapshot,
      lexical: { status: current ? "ready" : "unavailable", count: 80 },
      semantic: {
        status: semanticStatus,
        lastError: failureMessage,
      },
      lastCheckAt: playbookState === "unconfigured" ? null : now - 600000,
      lastSuccessAt: current ? now - 600000 : null,
    },
    rag: {
      contents,
      chunks,
      available,
      reason: available ? null : "embedding-unconfigured",
      identity: {
        source,
        type: "all",
        access: "public",
        blogWatermark: 1,
        playbook: selectedEdition
          ? {
              edition: selectedEdition.contentHash,
              sourceReleaseId: selectedEdition.commit,
              sourceTag: selectedEdition.ref,
            }
          : null,
        fingerprint: "d".repeat(64),
        model: "BAAI/bge-m3",
        configuredDim: null,
        policy: { version: 1, chunking: true, size: 1400, overlap: 200 },
      },
      bySource: [
        {
          source: "blog",
          contents: blogCoverage,
          chunks: chunkMetrics(blogCoverage),
          available,
        },
        {
          source: "playbook",
          contents: playbookCoverage,
          chunks: chunkMetrics(playbookCoverage),
          available,
        },
      ],
      details: [],
      missingSources: !available ? ["playbook"] : [],
      incompleteSources,
      lastIndexedAt: now - 600000,
    },
    tasks: { items: [playbookTask, ragTask], total: 2 },
    policy: { rag: { available } },
  };
}

/** Deterministic 64-hex digest so demo fingerprints look like content hashes. */
function demoDigest(seed: string): string {
  let hash = 2166136261;
  const bytes: string[] = [];
  for (let index = 0; index < 32; index += 1) {
    hash ^= seed.charCodeAt(index % seed.length) + index;
    hash = Math.imul(hash, 16777619);
    bytes.push(((hash >>> 24) & 0xff).toString(16).padStart(2, "0"));
  }
  return bytes.join("");
}

/** Canonical Markdown document used by the demo revision history. */
function demoDocument(input: {
  title: string;
  slug: string;
  date: string;
  updateDate?: string;
  draft: boolean;
  public: boolean;
  archivedAt?: string;
  category?: string;
  tags: string[];
  body: string;
}): string {
  const lines = [
    "---",
    `title: ${input.title}`,
    `slug: ${input.slug}`,
    `date: '${input.date}'`,
    ...(input.updateDate ? [`updateDate: '${input.updateDate}'`] : []),
    `draft: ${input.draft}`,
    `public: ${input.public}`,
    ...(input.archivedAt ? [`archivedAt: '${input.archivedAt}'`] : []),
    ...(input.category ? [`category: ${input.category}`] : []),
    ...(input.tags.length > 0 ? ["tags:", ...input.tags.map((tag) => `  - ${tag}`)] : []),
    "---",
    "",
    input.body,
  ];
  return `${lines.join("\n")}\n`;
}

/** Authored body of a demo document: everything after its frontmatter block. */
function demoDocumentBody(document: string): string {
  const match = /^---\n[\s\S]*?\n---\n+/u.exec(document);
  return match ? document.slice(match[0].length) : document;
}

/**
 * One complete revision side.
 *
 * The service stores all fourteen snapshot fields and the editor restores them, so
 * a partial stub would break the demo's snapshot-to-draft flow.
 */
function demoSnapshot(input: {
  slug: string;
  title: string;
  body: string;
  /** ISO day the content was first published. */
  date: string;
  updateDate?: string;
  draft?: boolean;
  public?: boolean;
  archivedAt?: string;
  category?: string;
  tags?: string[];
  author?: string;
  image?: string;
  metadata?: string;
  excerpt?: string;
}): ContentRevisionSnapshot {
  return {
    slug: input.slug,
    title: input.title,
    excerpt: input.excerpt ?? input.body.replaceAll("#", "").trim().slice(0, 84),
    body: input.body,
    publishDate: Date.parse(input.date),
    updateDate: input.updateDate ? Date.parse(input.updateDate) : null,
    draft: input.draft ?? false,
    public: input.public ?? true,
    archivedAt: input.archivedAt ? Date.parse(input.archivedAt) : null,
    category: input.category ?? null,
    tags: input.tags ?? [],
    author: input.author ?? "Ivan",
    image: input.image ?? null,
    metadata: input.metadata ?? null,
  };
}

const demoHooksAfter = postBodies.hooks;
const demoHooksBefore = demoHooksAfter
  .replace(
    "- Effect 只同步外部系统，不承担派生状态计算。",
    "- Effect 可以在必要时承担派生状态计算。"
  )
  .replace(
    "> 依赖数组不是优化开关，它描述 Effect 读取到的响应式输入。",
    "> 依赖数组是性能优化开关，用来跳过不需要的 Effect。"
  )
  .replace(
    "这篇文章记录 Hook 使用边界、重构策略和常见排错路径。",
    "这篇文章记录 Hook 的常见写法。"
  );
const demoHooksDraft = demoHooksAfter
  .replace("draft: false", "draft: true")
  .replace("public: true", "public: false");
const demoHooksBase = {
  slug: "react-hooks-deep-dive",
  title: "React Hooks 深度解析",
  date: "2026-12-09",
  category: "frontend",
  tags: ["React", "Hooks"],
};

const demoRedisBase = {
  slug: "redis-caching-strategies",
  title: "Redis 缓存策略与坑位",
  date: "2026-12-01",
  category: "backend",
  tags: ["Redis", "Backend"],
};
const demoRedisBefore = demoDocument({
  title: "Redis 缓存策略与坑位",
  slug: "redis-caching-strategies",
  date: "2026-12-01",
  draft: false,
  public: true,
  category: "backend",
  tags: ["Redis", "Backend"],
  body: "缓存不是简单地把查询结果放进 Redis。\n\n## 失效策略\n\n短 TTL 适合热读数据。",
});
const demoRedisAfter = demoDocument({
  title: "Redis 缓存策略与坑位",
  slug: "redis-caching-strategies",
  date: "2026-12-01",
  updateDate: "2026-12-12",
  draft: false,
  public: true,
  category: "backend",
  tags: ["Redis", "Backend"],
  body: postBodies.redis,
});

// The memo revision reuses the memo that already exists in the demo file tree.
const demoMemoBase = {
  slug: "01-local-development-environment-setup",
  title: "Local Development Environment Setup",
  date: "2026-12-10",
  tags: ["Web Demo", "验证"],
};
const demoMemoDocument = demoDocument({
  title: demoMemoBase.title,
  slug: demoMemoBase.slug,
  date: demoMemoBase.date,
  draft: false,
  public: true,
  tags: demoMemoBase.tags,
  body: postBodies.memoLocalDev,
});

const demoPlaybookTopicBefore = `---
title: Web Demo 主题
visibility: public
---

## 目标

说明 Web Demo 的只读边界。

## 验证步骤

- 打开页面
`;
const demoPlaybookTopicAfter = `---
title: Web Demo 主题
visibility: public
---

## 目标

说明 Web Demo 的只读边界，并覆盖修订历史的查看路径。

## 验证步骤

- 打开修订历史列表，按内容域筛选。
- 切换行内与双栏，确认没有合并入口。
`;
const demoPlaybookChecklist = `# 检查清单

- 打开修订历史列表
- 切换行内与双栏
- 确认没有合并入口
`;

// An archived post is not in the live posts list, so this fixture has no live row.
const demoArchivedBase = {
  slug: "2025-api-design-retro",
  title: "2025 API 设计复盘",
  date: "2026-11-02",
  category: "backend",
  tags: ["API", "复盘"],
};
const demoArchivedDocument = demoDocument({
  title: demoArchivedBase.title,
  slug: demoArchivedBase.slug,
  date: demoArchivedBase.date,
  draft: false,
  public: true,
  category: demoArchivedBase.category,
  tags: demoArchivedBase.tags,
  body: "# 2025 API 设计复盘\n\n复盘接口版本策略与兼容边界。",
});
const demoArchivedDocumentAfter = demoDocument({
  title: demoArchivedBase.title,
  slug: demoArchivedBase.slug,
  date: demoArchivedBase.date,
  updateDate: "2026-12-13",
  draft: false,
  public: true,
  archivedAt: "2026-12-13",
  category: demoArchivedBase.category,
  tags: demoArchivedBase.tags,
  body: "# 2025 API 设计复盘\n\n复盘接口版本策略与兼容边界，并归档旧接口清单。",
});

/** Newest first; the API returns the same ordering. */
const demoContentHistory: ContentHistoryDetailDto[] = [
  {
    id: "demo-rev-hooks-3",
    domain: "post",
    contentKey: "post-1",
    revision: 3,
    slug: "react-hooks-deep-dive",
    changeKind: "update",
    batchId: null,
    createdAt: new Date(now - 25 * 60_000).toISOString(),
    actorKind: "mcp",
    actorId: "pat-demo-agent",
    surface: "mcp",
    tool: "post.update",
    requestId: "req-demo-hooks-3",
    approvalId: null,
    reason: "补充 Effect 边界与依赖数组的说明",
    contentHash: demoDigest("hooks-3"),
    payloadVersion: 1,
    payloadUnavailable: false,
    afterUnavailable: false,
    before: demoSnapshot({ ...demoHooksBase, body: demoDocumentBody(demoHooksBefore) }),
    after: demoSnapshot({
      ...demoHooksBase,
      updateDate: "2026-12-16",
      body: demoDocumentBody(demoHooksAfter),
    }),
    documents: [
      {
        path: "blog/react-hooks-deep-dive.md",
        before: demoHooksBefore,
        after: demoHooksAfter,
        binary: false,
        changed: true,
      },
    ],
    media: [
      {
        path: "/uploads/images/demo-hooks-cover.png",
        role: "cover",
        sha256: demoDigest("hooks-cover"),
        originalName: "demo-hooks-cover.png",
        mime: "image/png",
        available: true,
      },
    ],
  },
  {
    id: "demo-rev-hooks-2",
    domain: "post",
    contentKey: "post-1",
    revision: 2,
    slug: "react-hooks-deep-dive",
    changeKind: "publish",
    batchId: null,
    createdAt: new Date(now - 3 * 60 * 60_000).toISOString(),
    actorKind: "admin",
    actorId: "demo-admin",
    surface: "admin",
    tool: null,
    requestId: null,
    approvalId: null,
    reason: null,
    contentHash: demoDigest("hooks-2"),
    payloadUnavailable: false,
    afterUnavailable: false,
    payloadVersion: 1,
    before: demoSnapshot({
      ...demoHooksBase,
      draft: true,
      public: false,
      body: demoDocumentBody(demoHooksDraft),
    }),
    after: demoSnapshot({ ...demoHooksBase, body: demoDocumentBody(demoHooksAfter) }),
    documents: [
      {
        path: "blog/react-hooks-deep-dive.md",
        before: demoHooksDraft,
        after: demoHooksAfter,
        binary: false,
        changed: true,
      },
    ],
    media: [],
  },
  {
    id: "demo-rev-redis-1",
    domain: "post",
    contentKey: "post-5",
    revision: 1,
    slug: "redis-caching-strategies",
    changeKind: "update",
    batchId: null,
    createdAt: new Date(now - 26 * 60 * 60_000).toISOString(),
    actorKind: "admin",
    actorId: "demo-admin",
    surface: "admin",
    tool: null,
    requestId: null,
    approvalId: null,
    reason: null,
    contentHash: demoDigest("redis-1"),
    payloadUnavailable: false,
    afterUnavailable: false,
    payloadVersion: 1,
    before: demoSnapshot({ ...demoRedisBase, body: demoDocumentBody(demoRedisBefore) }),
    after: demoSnapshot({
      ...demoRedisBase,
      updateDate: "2026-12-12",
      body: demoDocumentBody(demoRedisAfter),
    }),
    documents: [
      {
        path: "blog/redis-caching-strategies.md",
        before: demoRedisBefore,
        after: demoRedisAfter,
        binary: false,
        changed: true,
      },
    ],
    media: [
      {
        path: "/uploads/images/demo-redis-diagram.png",
        role: "content",
        sha256: demoDigest("redis-diagram"),
        originalName: "demo-redis-diagram.png",
        mime: "image/png",
        available: false,
      },
    ],
  },
  {
    id: "demo-rev-memo-1",
    domain: "memo",
    contentKey: demoMemoBase.slug,
    revision: 1,
    slug: demoMemoBase.slug,
    changeKind: "create",
    batchId: null,
    createdAt: new Date(now - 2 * 24 * 60 * 60_000).toISOString(),
    actorKind: "mcp",
    actorId: "pat-demo-agent",
    surface: "mcp",
    tool: "memo.create",
    requestId: "req-demo-memo-1",
    approvalId: null,
    reason: "记录 Web Demo 剪藏流程的验证结论",
    contentHash: demoDigest("memo-1"),
    payloadUnavailable: false,
    afterUnavailable: false,
    payloadVersion: 1,
    before: null,
    after: demoSnapshot({ ...demoMemoBase, body: demoDocumentBody(demoMemoDocument) }),
    documents: [
      {
        path: `Memos/${demoMemoBase.slug}.md`,
        before: null,
        after: demoMemoDocument,
        binary: false,
        changed: true,
      },
    ],
    media: [],
  },
  {
    id: "demo-rev-playbook-4",
    domain: "playbook_topic",
    contentKey: "topic:demo-topic",
    revision: 4,
    slug: "demo-topic",
    changeKind: "update_draft",
    batchId: null,
    createdAt: new Date(now - 52 * 60 * 60_000).toISOString(),
    actorKind: "mcp",
    actorId: "pat-demo-agent",
    surface: "mcp",
    tool: "playbook.update_draft",
    requestId: "req-demo-topic-4",
    approvalId: null,
    reason: "收敛主题边界并补充验证步骤",
    contentHash: demoDigest("topic-4"),
    payloadVersion: 1,
    payloadUnavailable: false,
    afterUnavailable: false,
    // Playbook states carry the object identity, its document path and fingerprint.
    before: {
      kind: "topic",
      slug: "demo-topic",
      path: "topics/demo-topic.md",
      contentHash: demoDigest("topic-3"),
      revision: 3,
    },
    after: {
      kind: "topic",
      slug: "demo-topic",
      path: "topics/demo-topic.md",
      contentHash: demoDigest("topic-4"),
      revision: 4,
    },
    documents: [
      {
        path: "topics/demo-topic.md",
        before: demoPlaybookTopicBefore,
        after: demoPlaybookTopicAfter,
        binary: false,
        changed: true,
      },
      {
        path: "resources/checklist.md",
        before: null,
        after: demoPlaybookChecklist,
        binary: false,
        changed: true,
      },
    ],
    media: [],
  },
  {
    id: "demo-rev-archived-1",
    domain: "post",
    contentKey: "post-archived-1",
    revision: 1,
    slug: demoArchivedBase.slug,
    changeKind: "archive",
    batchId: null,
    createdAt: new Date(now - 3 * 24 * 60 * 60_000).toISOString(),
    actorKind: "admin",
    actorId: "demo-admin",
    surface: "admin",
    tool: null,
    requestId: null,
    approvalId: null,
    reason: null,
    contentHash: demoDigest("archived-1"),
    payloadUnavailable: false,
    afterUnavailable: false,
    payloadVersion: 1,
    before: demoSnapshot({
      ...demoArchivedBase,
      body: demoDocumentBody(demoArchivedDocument),
    }),
    after: demoSnapshot({
      ...demoArchivedBase,
      updateDate: "2026-12-13",
      archivedAt: "2026-12-13",
      body: demoDocumentBody(demoArchivedDocumentAfter),
    }),
    documents: [
      {
        path: `blog/${demoArchivedBase.slug}.md`,
        before: demoArchivedDocument,
        after: demoArchivedDocumentAfter,
        binary: false,
        changed: true,
      },
    ],
    media: [],
  },
];

function demoHistoryItem(entry: ContentHistoryDetailDto): ContentHistoryItemDto {
  return {
    id: entry.id,
    domain: entry.domain,
    contentKey: entry.contentKey,
    revision: entry.revision,
    slug: entry.slug,
    changeKind: entry.changeKind,
    batchId: entry.batchId,
    createdAt: entry.createdAt,
    actorKind: entry.actorKind,
    actorId: entry.actorId,
    surface: entry.surface,
    tool: entry.tool,
    requestId: entry.requestId,
    approvalId: entry.approvalId,
    reason: entry.reason,
    contentHash: entry.contentHash,
    payloadVersion: entry.payloadVersion,
  };
}

/** Enum vocabularies of the admin router; an unknown value is a caller error, not a page. */
const DEMO_HISTORY_DOMAINS = [
  "post",
  "memo",
  "project",
  "playbook_topic",
  "playbook_project",
  "playbook_policy",
] as const satisfies readonly ContentRevisionDomain[];

const DEMO_HISTORY_CHANGE_KINDS = [
  "create",
  "update",
  "publish",
  "unpublish",
  "archive",
  "restore",
  "delete",
  "repo_pull",
  "repo_remote_delete",
  "create_draft",
  "update_draft",
  "withdraw",
  "publish_batch",
  "pull",
  "rollback",
] as const satisfies readonly ContentRevisionChangeKind[];

const DEMO_HISTORY_ACTOR_KINDS = [
  "admin",
  "mcp",
  "assistant",
  "command",
  "system",
] as const satisfies readonly ContentRevisionActorKind[];

function demoBadRequest(message: string) {
  return json({ error: { code: "BAD_REQUEST", message } }, 400);
}

/** Reads one optional enum parameter: undefined when absent, null when unknown. */
function demoHistoryEnum<T extends string>(url: URL, key: string, allowed: readonly T[]) {
  const raw = url.searchParams.get(key);
  if (raw === null || raw === "") return undefined;
  return allowed.includes(raw as T) ? (raw as T) : null;
}

/** Reads one optional epoch-millisecond parameter: undefined when absent, null when invalid. */
function demoHistoryTime(url: URL, key: string) {
  const raw = url.searchParams.get(key);
  if (raw === null || raw === "") return undefined;
  const value = Number(raw);
  return Number.isInteger(value) ? value : null;
}

type DemoHistoryFilter = {
  domain?: ContentRevisionDomain;
  changeKind?: ContentRevisionChangeKind;
  actorKind?: ContentRevisionActorKind;
  from?: number;
  to?: number;
};

/** Same validation as the router: unknown enums, bad times and inverted windows are 400s. */
function demoHistoryFilter(url: URL): DemoHistoryFilter | { message: string } {
  const domain = demoHistoryEnum(url, "domain", DEMO_HISTORY_DOMAINS);
  if (domain === null) return { message: "domain 参数无效" };
  const changeKind = demoHistoryEnum(url, "changeKind", DEMO_HISTORY_CHANGE_KINDS);
  if (changeKind === null) return { message: "changeKind 参数无效" };
  const actorKind = demoHistoryEnum(url, "actorKind", DEMO_HISTORY_ACTOR_KINDS);
  if (actorKind === null) return { message: "actorKind 参数无效" };
  const from = demoHistoryTime(url, "from");
  if (from === null) return { message: "from 参数无效" };
  const to = demoHistoryTime(url, "to");
  if (to === null) return { message: "to 参数无效" };
  if (from !== undefined && to !== undefined && from > to) return { message: "from 必须不晚于 to" };
  return { domain, changeKind, actorKind, from, to };
}

/** A supplied filter string is 1–200 characters; the router rejects anything else. */
function demoHistoryText(
  url: URL,
  key: string
): { value: string | undefined } | { message: string } {
  const raw = url.searchParams.get(key);
  if (raw === null) return { value: undefined };
  if (raw.length === 0 || raw.length > 200) return { message: `${key} 参数无效` };
  return { value: raw };
}

function demoHistoryEntries() {
  return getWebDemoState(window.location, "admin").data === "empty" ? [] : demoContentHistory;
}

function listDemoContentHistory(url: URL) {
  const filter = demoHistoryFilter(url);
  if ("message" in filter) return demoBadRequest(filter.message);
  const limitParam = url.searchParams.get("limit");
  const limit = limitParam === null || limitParam === "" ? 20 : Number(limitParam);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return demoBadRequest("limit 参数无效");

  const slug = demoHistoryText(url, "slug");
  if ("message" in slug) return demoBadRequest(slug.message);
  const actorId = demoHistoryText(url, "actorId");
  if ("message" in actorId) return demoBadRequest(actorId.message);
  const contentKey = demoHistoryText(url, "contentKey");
  if ("message" in contentKey) return demoBadRequest(contentKey.message);
  let entries = demoHistoryEntries();
  if (filter.domain) entries = entries.filter((entry) => entry.domain === filter.domain);
  if (filter.changeKind)
    entries = entries.filter((entry) => entry.changeKind === filter.changeKind);
  if (filter.actorKind) entries = entries.filter((entry) => entry.actorKind === filter.actorKind);
  if (slug.value) entries = entries.filter((entry) => entry.slug === slug.value);
  if (actorId.value) entries = entries.filter((entry) => entry.actorId === actorId.value);
  if (contentKey.value) entries = entries.filter((entry) => entry.contentKey === contentKey.value);
  const { from, to } = filter;
  if (from !== undefined) entries = entries.filter((entry) => Date.parse(entry.createdAt) >= from);
  if (to !== undefined) entries = entries.filter((entry) => Date.parse(entry.createdAt) <= to);

  // The cursor is `epochMillis:id`; an id can contain colons, so split on the first one.
  // Only an empty or overlong cursor is a bad request: the service treats a value
  // that does not decode as absent and returns the first page.
  const rawCursor = url.searchParams.get("cursor");
  if (rawCursor !== null && (rawCursor.length === 0 || rawCursor.length > 200))
    return demoBadRequest("cursor 参数无效");
  const separator = rawCursor?.indexOf(":") ?? -1;
  const cursorTime = rawCursor ? Number(rawCursor.slice(0, separator)) : Number.NaN;
  const cursorId = rawCursor && separator > 0 ? rawCursor.slice(separator + 1) : "";
  if (separator > 0 && Number.isFinite(cursorTime) && cursorId) {
    entries = entries.filter((entry) => {
      const createdAt = Date.parse(entry.createdAt);
      return createdAt < cursorTime || (createdAt === cursorTime && entry.id < cursorId);
    });
  }

  const page = entries.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(demoHistoryItem),
    nextCursor: entries.length > limit && last ? `${Date.parse(last.createdAt)}:${last.id}` : null,
  };
}
/** Calendar day at an offset east of UTC; the service buckets days the same way. */
function demoDayKeyAtOffset(value: number, offsetMinutes: number): string {
  const date = new Date(value + offsetMinutes * 60_000);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

/** Revisions per local day in an inclusive window, mirroring contentRevisionDayCounts. */
function listDemoContentHistoryDays(url: URL) {
  const filter = demoHistoryFilter(url);
  if ("message" in filter) return demoBadRequest(filter.message);
  if (filter.from === undefined || filter.to === undefined)
    return demoBadRequest("from 与 to 必填");
  const { from, to } = filter;
  const rawOffset = url.searchParams.get("offsetMinutes");
  const offsetMinutes =
    rawOffset === null || rawOffset === "" ? -new Date().getTimezoneOffset() : Number(rawOffset);
  if (!Number.isInteger(offsetMinutes) || Math.abs(offsetMinutes) > 14 * 60)
    return demoBadRequest("offsetMinutes 参数无效");
  const counts = new Map<string, number>();
  for (const entry of demoHistoryEntries()) {
    if (filter.domain && entry.domain !== filter.domain) continue;
    if (filter.actorKind && entry.actorKind !== filter.actorKind) continue;
    const createdAt = Date.parse(entry.createdAt);
    if (createdAt < from || createdAt > to) continue;
    const key = demoDayKeyAtOffset(createdAt, offsetMinutes);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return {
    days: [...counts]
      .map(([date, count]) => ({ date, count }))
      .sort((left, right) => left.date.localeCompare(right.date)),
  };
}

async function handleAdminRequest(
  url: URL,
  method: string,
  init?: RequestInit,
  signal?: AbortSignal,
  environment?: WebDemoEnvironment
) {
  const path = url.pathname;
  const body = await readJsonBody(init);
  if (environment) assertWebDemoRequestAvailable(environment, signal);

  if (path === "/api/admin/session") {
    const state = getWebDemoState(window.location, "admin");
    const persona = environment?.persona ?? state.persona;
    return json({
      user:
        persona === "guest"
          ? null
          : {
              id: persona === "admin" ? "demo-admin" : "demo-user",
              nickname: persona === "admin" ? "Ivan" : "Demo User",
              email: persona === "admin" ? "author@example.com" : "user@example.com",
            },
      isAdmin: persona === "admin",
    });
  }
  if (environment?.persona !== "admin") {
    return json({ error: { code: "FORBIDDEN", message: "演示会话没有管理员权限。" } }, 403);
  }
  if (path.startsWith("/api/admin/playbook/")) {
    const playbookResponse = handleDemoPlaybookRequest(path, method, body);
    if (playbookResponse) return playbookResponse;
  }
  if (path === "/api/admin/github-binding" && method === "GET") {
    const binding = environment.githubBinding === "bound";
    return json({
      binding: binding
        ? {
            id: "demo-admin-binding",
            adminUserId: "demo-admin",
            githubId: "demo-admin-github",
            githubLogin: "ivan-demo",
            displayName: "Ivan",
            avatarUrl: "/site-assets/default-avatar.svg",
            profileUrl: "https://github.com/example",
            createdAt: now - 86_400_000,
            updatedAt: now,
          }
        : null,
      lastEvent: binding
        ? {
            id: "demo-admin-binding-event",
            adminUserId: "demo-admin",
            githubId: "demo-admin-github",
            action: "bind",
            result: "success",
            errorCode: null,
            createdAt: now,
          }
        : null,
    });
  }
  if (path === "/api/admin/github-binding/simulate" && method === "POST") {
    recordWebDemoMutation("模拟绑定 GitHub", "绑定状态写入当前 Web Demo 内存。");
    return json({ success: true, message: "演示绑定已完成" });
  }
  if (path === "/api/admin/github-binding/unbind" && method === "POST") {
    recordWebDemoMutation("解绑 GitHub 管理员身份", "解绑状态写入当前 Web Demo 内存。");
    return json({ success: true, message: "GitHub 管理员身份已解绑" });
  }
  if (path === "/api/admin/dashboard/stats") return json(dashboardStats());
  if (path === "/api/admin/dashboard/recent-activity") return json(recentActivity());
  if (path === "/api/admin/dashboard/ai-usage" && method === "GET") {
    return json(demoDashboardAiUsage());
  }
  if (path === "/api/admin/users" && method === "GET") {
    const search = (url.searchParams.get("search") ?? "").trim().toLocaleLowerCase();
    const users = search
      ? demoUsageUsers.filter((item) =>
          `${item.displayName} ${item.email ?? ""}`.toLocaleLowerCase().includes(search)
        )
      : demoUsageUsers;
    return json({
      users,
      total: demoUsageUsers.length,
      policy: demoUsagePolicy,
    } satisfies AdminUsersResponse);
  }
  const resetUserMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/(?:quota-reset|reset-quota)$/u);
  if (resetUserMatch && method === "POST") {
    const user = demoUsageUsers.find((item) => item.id === decodeURIComponent(resetUserMatch[1]));
    if (!user) return json({ error: { code: "NOT_FOUND", message: "前台用户不存在" } }, 404);
    user.quota = {
      ...user.quota,
      cycleId: `${user.id}-new-cycle`,
      cycleStartAt: Date.now(),
      tokenHour: 0,
      tokenWeek: 0,
      questionHour: 0,
      questionWeek: 0,
    };
    syncDemoQuotaStatuses();
    recordWebDemoMutation("恢复单用户额度", `${user.displayName} 建立了新的个人额度周期。`);
    return json({ success: true, resetAt: Date.now(), quota: user.quota });
  }
  if (path === "/api/admin/ai-usage" && method === "GET") return json(demoAiUsageOverview(url));
  if (path === "/api/admin/ai-usage/policy") {
    if (method === "GET") return json(demoUsagePolicy);
    if (method === "PUT") {
      Object.assign(demoUsagePolicy, body);
      syncDemoQuotaStatuses();
      recordWebDemoMutation("保存全局 AI 额度策略", "仅更新隔离 Web Demo 内存配置。");
      return json(demoUsagePolicy);
    }
  }
  if (path === "/api/admin/project-status/overview" && method === "GET") {
    return json(projectStatusOverview());
  }
  if (path === "/api/admin/project-status/history" && method === "GET") {
    return json(projectStatusHistory());
  }
  if (path === "/api/admin/project-status/trigger" && method === "POST") {
    if (demoProjectStatusStartedAt && Date.now() - demoProjectStatusStartedAt < 1800) {
      return json({ error: { code: "CONFLICT", message: "项目入口状态检查正在运行" } }, 409);
    }
    demoProjectStatusStartedAt = Date.now();
    recordWebDemoMutation("启动项目入口状态检查", "共享项目目录中的外部入口（模拟）");
    return json(
      {
        success: true,
        queued: true,
        runKey: "project-entry-status",
      } satisfies ProjectStatusTriggerResponse,
      202
    );
  }
  if (path.startsWith("/api/admin/preview/memos/") && method === "GET") {
    const slug = decodeURIComponent(path.split("/").at(-1) ?? "");
    const memo = consoleWebDemoPreviewStore.get(slug, "admin");
    if (!memo) return json({ error: { code: "NOT_FOUND", message: "Memo 不存在" } }, 404);
    return json({ kind: "memo", ...memo });
  }
  if (path === "/api/admin/posts" && method === "GET") return json(listPosts(url));
  if (path === "/api/admin/posts" && method === "POST") return json(createPostFromBody(body));
  if (path.startsWith("/api/admin/posts/by-slug/")) {
    return json(findPostBySlug(decodeURIComponent(path.split("/").at(-1) ?? "")));
  }
  if (path.startsWith("/api/admin/posts/") && method === "GET") {
    return json(findPostById(decodeURIComponent(path.split("/").at(-1) ?? "")));
  }
  if (path.startsWith("/api/admin/posts/") && method === "PATCH") {
    return json(updatePostFromBody(decodeURIComponent(path.split("/").at(-1) ?? ""), body));
  }
  if (path === "/api/admin/posts/batch")
    return json({ success: true, message: "已更新文章", affectedCount: bodyIds(body).length });
  if (path === "/api/admin/posts/vectorize") return json({ success: true, queued: true });
  if (path === "/api/admin/content-history" && method === "GET") {
    const result = listDemoContentHistory(url);
    return result instanceof Response ? result : json(result);
  }
  if (path === "/api/admin/content-history/days" && method === "GET") {
    const result = listDemoContentHistoryDays(url);
    return result instanceof Response ? result : json(result);
  }
  if (path === "/api/admin/content-history/get" && method === "GET") {
    const id = url.searchParams.get("id") ?? "";
    // The router accepts 1–200 characters; a longer id fails validation, not lookup.
    if (!id || id.length > 200) return demoBadRequest("id 参数无效");
    // Empty-data mode hides every record, exactly like the list.
    const revision = demoHistoryEntries().find((entry) => entry.id === id);
    if (!revision)
      return json({ error: { code: "NOT_FOUND", message: "Revision not found" } }, 404);
    return json(revision);
  }
  if (path === "/api/admin/comments") {
    const status = url.searchParams.get("status") || "all";
    const targetType = url.searchParams.get("targetType") || "all";
    const search = (url.searchParams.get("search") || "").toLowerCase();
    const filtered = comments.filter((comment) => {
      if (status === "deleted" && !comment.deleted) return false;
      if (
        status !== "all" &&
        status !== "deleted" &&
        (comment.deleted || comment.status !== status)
      )
        return false;
      if (
        search &&
        !`${comment.content} ${comment.authorName} ${comment.authorEmail}`
          .toLowerCase()
          .includes(search)
      )
        return false;
      if (targetType !== "all" && comment.targetType !== targetType) return false;
      return true;
    });
    return json({ comments: filtered, pagination: pagination(filtered.length) });
  }
  if (path === "/api/admin/comments/batch" && method === "POST") {
    const ids = bodyIds(body);
    const action = String(body.action || "");
    const expectedRevisions =
      body.expectedRevisions && typeof body.expectedRevisions === "object"
        ? (body.expectedRevisions as Record<string, unknown>)
        : {};
    const results = ids.map((id) => {
      const comment = comments.find((item) => item.id === id);
      if (!comment) return { id, result: "failed", reason: "not_found" };
      const expected = expectedRevisions[id];
      if (typeof expected === "number" && expected !== comment.revision)
        return { id, result: "skipped", reason: "revision_conflict" };
      if (action === "delete") {
        if (comment.deleted) return { id, result: "skipped", reason: "deleted" };
        comment.deleted = true;
        comment.deletedAt = Date.now();
      } else if (action === "restore") {
        if (!comment.deleted) return { id, result: "skipped", reason: "not_deleted" };
        comment.deleted = false;
        comment.deletedAt = null;
        comment.status = comment.authorRole === "admin" ? "approved" : "pending";
      } else if (comment.deleted) {
        return { id, result: "skipped", reason: "deleted" };
      } else {
        comment.status =
          action === "approve" ? "approved" : action === "reject" ? "rejected" : "pending";
      }
      comment.revision += 1;
      return { id, result: "success" };
    });
    recordWebDemoMutation("批量处理评论", `${ids.length} 条 · ${action}`);
    return json({ success: true, results });
  }
  if (path.startsWith("/api/admin/comments/")) {
    const id = decodeURIComponent(path.split("/").at(-1) || "");
    const comment = comments.find((item) => item.id === id);
    if (!comment) return json({ error: { code: "NOT_FOUND", message: "评论不存在" } }, 404);
    if (typeof body.expectedRevision === "number" && body.expectedRevision !== comment.revision) {
      return json(
        { error: { code: "CONFLICT", message: "评论已被其他操作更新，请刷新后重试" } },
        409
      );
    }
    if (method === "DELETE") {
      if (comment.deleted) return json({ success: true, message: "评论已软删除" });
      comment.deleted = true;
      comment.deletedAt = Date.now();
      comment.revision += 1;
      return json({ success: true, message: "评论已软删除" });
    }
    if (method === "PATCH") {
      if (body.action === "restore") {
        if (!comment.deleted) return json({ success: true, message: "评论无需恢复" });
        comment.deleted = false;
        comment.deletedAt = null;
        comment.status = comment.authorRole === "admin" ? "approved" : "pending";
      } else if (comment.deleted && body.status === "approved") {
        return json({ error: { code: "CONFLICT", message: "已删除评论不能直接通过" } }, 409);
      } else if (!comment.deleted) {
        if (typeof body.content === "string" && body.content.trim()) {
          comment.content = body.content.trim();
        }
        if (typeof body.status === "string") {
          comment.status = body.status as typeof comment.status;
        }
      }
      comment.revision += 1;
      return json({
        success: true,
        message: typeof body.content === "string" ? "评论内容已更新" : "评论状态已更新",
      });
    }
    return json({ success: true, message: "评论状态已更新" });
  }
  if (path.startsWith("/api/admin/content-repo/")) {
    const demoRepo = {
      repository: "IvanLi-CN/blog-contents",
      ref: "main",
      commit: "0f1e2d3c4b5a69788796a5b4c3d2e1f001122334",
    };
    const demoItems = [
      {
        path: "blog/content-repo-sync.md",
        contentId: "demo-post-content-repo-sync",
        kind: "post",
        state: "to-push",
        localHash: "hash-local-1",
        baselineHash: "hash-base-1",
        remoteSha: "remote-sha-1",
        baselineSha: "remote-sha-1",
        changedMedia: [],
        missingMedia: [],
      },
      {
        path: "blog/merge-demo.md",
        contentId: "demo-post-merge-demo",
        kind: "post",
        state: "merge-conflict",
        localHash: "hash-local-2",
        baselineHash: "hash-base-2",
        remoteSha: "remote-sha-2",
        baselineSha: "remote-sha-2",
        changedMedia: ["blog/assets/cover.png"],
        missingMedia: [],
      },
      {
        path: "Memos/2026_demo.md",
        contentId: "demo-memo-2026",
        kind: "memo",
        state: "synced",
        localHash: "hash-local-3",
        baselineHash: "hash-base-3",
        remoteSha: "remote-sha-3",
        baselineSha: "remote-sha-3",
        changedMedia: [],
        missingMedia: [],
      },
      {
        path: "blog/remote-only.md",
        contentId: null,
        kind: "post",
        state: "remote-new",
        localHash: null,
        baselineHash: null,
        remoteSha: "remote-sha-4",
        baselineSha: null,
        changedMedia: [],
        missingMedia: [],
      },
      ...DEMO_PUSH_CONTENTS.slice(1).map((content, index) => ({
        path: content.path,
        contentId: content.contentId,
        kind: "post" as const,
        state: "to-push" as const,
        localHash: `hash-local-demo-${index + 2}`,
        baselineHash: `hash-base-demo-${index + 2}`,
        remoteSha: `remote-sha-demo-${index + 2}`,
        baselineSha: `remote-sha-demo-${index + 2}`,
        changedMedia: [],
        missingMedia: [],
      })),
    ] as const;
    if (path === "/api/admin/content-repo/status")
      return json({
        configured: getWebDemoState(window.location, "admin").scene !== "admin-repo-unconfigured",
        ...demoRepo,
        baselines: 3,
      });
    if (path === "/api/admin/content-repo/check")
      return json({
        status: "checked",
        ...demoRepo,
        items: demoItems.map((item) =>
          demoResolvedHashes.has(item.path)
            ? { ...item, state: "to-push" as const, localHash: demoResolvedHashes.get(item.path) }
            : item
        ),
        counts: {
          synced: 1,
          "to-push": DEMO_PUSH_CONTENTS.length,
          "to-pull": 0,
          "remote-new": 1,
          "remote-deleted": 0,
          "merge-conflict": 1,
        },
      });
    if (path === "/api/admin/content-repo/media/remote") return demoMediaResponse();
    if (path === "/api/admin/content-repo/media") {
      const target = url.searchParams.get("path") ?? demoItems[1].path;
      return json({
        status: "ready",
        path: target,
        items: [
          {
            path: "blog/assets/cover.png",
            mime: "image/png",
            localSha: "local-media-sha",
            remoteSha: "remote-media-sha",
            changed: true,
            missing: false,
          },
        ],
      });
    }
    if (path === "/api/admin/content-repo/diff") {
      const target = url.searchParams.get("path") ?? demoItems[1].path;
      return json({
        status: "ready",
        path: target,
        state: "merge-conflict",
        baseText: demoMergeDocument("base"),
        localText: demoMergeDocument("local"),
        remoteText: demoMergeDocument("remote"),
        mergedText: null,
        regions: demoMergeRegions,
        conflictingFields: ["title", "tags"],
        bodyConflicts: demoMergeRegions.filter((region) => region.kind === "conflict").length - 2,
      });
    }
    if (method === "POST" && path === "/api/admin/content-repo/resolve") {
      const targetPath = typeof body.path === "string" ? body.path : null;
      const text = typeof body.text === "string" ? body.text : null;
      if (!targetPath || text === null)
        return json({ error: "path and text are required" }, { status: 400 });
      const contentHash = `hash-${text.length}`;
      demoResolvedHashes.set(targetPath, contentHash);
      recordWebDemoMutation("保存到内容库", "写入本地数据库（模拟）");
      return json({ status: "saved", path: targetPath, contentHash }, 200);
    }
    if (path.startsWith("/api/admin/content-repo/tasks/")) {
      const rest = path.slice("/api/admin/content-repo/tasks/".length);
      if (rest.endsWith("/retry")) {
        demoContentTaskStarted = true;
        demoContentTaskCancelled = false;
        recordWebDemoMutation("重试内容仓库任务", "只处理失败与未处理项（模拟）");
        return json({
          status: "started",
          operation: demoContentTaskOperation,
          taskId: DEMO_CONTENT_TASK_ID,
        });
      }
      return json(demoContentTaskProgress());
    }
    if (
      method === "POST" &&
      [
        "/api/admin/content-repo/merge",
        "/api/admin/content-repo/push",
        "/api/admin/content-repo/pull",
      ].includes(path) &&
      demoContentTaskSummary().status === "running"
    )
      return json({
        status: "busy",
        taskId: DEMO_CONTENT_TASK_ID,
        operation: demoContentTaskSummary().operation,
      });
    if (method === "POST" && path === "/api/admin/content-repo/merge") {
      demoContentTaskOperation = "merge";
      demoContentTaskStarted = true;
      demoContentTaskCancelled = false;
      recordWebDemoMutation("尝试自动合并", "冲突未裁决（模拟）");
      return json({ status: "started", operation: "merge", taskId: DEMO_CONTENT_TASK_ID }, 202);
    }
    if (method === "POST" && path === "/api/admin/content-repo/push") {
      demoContentTaskOperation = "push";
      demoContentTaskStarted = true;
      demoContentTaskCancelled = false;
      recordWebDemoMutation("推送内容", "写入仓库（模拟）");
      return json({ status: "started", operation: "push", taskId: DEMO_CONTENT_TASK_ID }, 202);
    }
    if (method === "POST" && path === "/api/admin/content-repo/pull") {
      demoContentTaskOperation = "pull";
      demoContentTaskStarted = true;
      demoContentTaskCancelled = false;
      recordWebDemoMutation("拉取内容", "写入内容库（模拟）");
      return json({ status: "started", operation: "pull", taskId: DEMO_CONTENT_TASK_ID }, 202);
    }
    if (method === "POST" && path === "/api/admin/content-repo/accept-remote") {
      recordWebDemoMutation("接受远端新增", "建立内容（模拟）");
      return json(
        { status: "accepted", ...demoRepo, paths: [demoItems[3].path], skipped: [] },
        200
      );
    }
    if (method === "POST" && path === "/api/admin/content-repo/remove-remote-deleted") {
      recordWebDemoMutation("确认远端删除", "删除内容（模拟）");
      return json({ status: "removed", ...demoRepo, paths: [], skipped: [] }, 200);
    }
    return json({ error: "not found" }, 404);
  }
  if (path === "/api/admin/content-sync/status") return json(unifiedSyncStatus(url));
  if (
    (path === "/api/admin/content-sync/trigger" &&
      method === "POST" &&
      body?.source === "playbook") ||
    (path === "/api/admin/content-sync/playbook/trigger" && method === "POST")
  ) {
    demoPlaybookSyncStarted = true;
    demoPlaybookSyncCancelled = false;
    recordWebDemoMutation("启动 Playbook 检查", "持久任务已入队（模拟）");
    return json(
      {
        success: true,
        queued: true,
        taskId: DEMO_PLAYBOOK_TASK_ID,
        status: unifiedSyncStatus(url),
      },
      200
    );
  }
  if (path === "/api/admin/content-sync/trigger" && method === "POST") {
    recordWebDemoMutation("启动内容同步", `${String(body?.source ?? "all")}（模拟）`);
    return json({ success: true, queued: true, message: "任务已加入队列" }, 200);
  }
  if (path === "/api/admin/content-sync/rag/trigger") {
    demoIndexStarted = true;
    demoIndexCancelled = false;
    recordWebDemoMutation("启动 RAG 索引", `${String(body.source)} · ${String(body.mode)}（模拟）`);
    return json(
      {
        taskIds: [DEMO_RAG_TASK_ID],
        results: [{ source: body.source, taskId: DEMO_RAG_TASK_ID }],
      },
      202
    );
  }
  if (path === "/api/admin/content-sync/tasks") {
    const items = demoContentTasks();
    return json({ items, total: items.length });
  }
  if (path.startsWith("/api/admin/content-sync/tasks/") && path.endsWith("/progress"))
    return json(demoContentTaskProgress());
  if (
    method === "POST" &&
    path.startsWith("/api/admin/content-sync/tasks/") &&
    path.endsWith("/retry")
  ) {
    demoContentTaskStarted = true;
    demoContentTaskCancelled = false;
    recordWebDemoMutation("重试内容仓库任务", "只处理失败与未处理项（模拟）");
    return json({
      status: "started",
      operation: demoContentTaskOperation,
      taskId: DEMO_CONTENT_TASK_ID,
    });
  }
  if (path.startsWith("/api/admin/content-sync/tasks/") && path.endsWith("/cancel")) {
    const taskId = decodeURIComponent(path.split("/").at(-2) ?? "");
    if (taskId === DEMO_CONTENT_TASK_ID) {
      demoContentTaskCancelled = true;
      recordWebDemoMutation("取消内容仓库任务", "保留已处理项目（模拟）");
      return json({ taskId, status: "cancelled" });
    }
    if (taskId === DEMO_PLAYBOOK_TASK_ID) {
      demoPlaybookSyncCancelled = true;
      recordWebDemoMutation("取消 Playbook 检查", "保留上一次已采用快照");
      return json({ taskId, status: "cancelled" });
    }
    demoIndexCancelled = true;
    recordWebDemoMutation("取消 RAG 任务", "保留已成功的模拟分块");
    return json({ taskId: DEMO_RAG_TASK_ID, status: "cancelled" });
  }
  if (path === "/api/admin/content-sync/manager-stats")
    return json({ registeredSources: 2, enabledSources: 2, activeJobs: 1 });
  if (path === "/api/admin/content-sync/content-stats")
    return json({ posts: posts.length, memos: 2, tags: tagSummaries.length });
  if (path === "/api/admin/content-sync/sources-status") return json(sourceStatuses());
  if (path === "/api/admin/content-sync/progress") return json(syncProgress());
  if (path === "/api/admin/content-sync/logs") return json(syncLogs());
  if (path === "/api/admin/content-sync/history") return json(syncHistory());
  if (path === "/api/admin/content-sync/vectorization-stats")
    return json({
      indexed: 2,
      outdated: 1,
      unindexed: 1,
      lastIndexedAt: now - 15 * 60 * 1000,
      model: "BAAI/bge-m3",
      dim: 1024,
    } satisfies VectorizationStats);
  if (path.startsWith("/api/admin/content-sync/"))
    return json({ success: true, message: "任务已加入队列" });
  if (path === "/api/admin/jobs") return json(jobs());
  if (path === "/api/admin/jobs/runs") return json(jobRuns());
  if (path.startsWith("/api/admin/jobs/runs/") && path.endsWith("/log")) {
    return json({
      exists: true,
      content: "demo job started\ncontent sync completed\nvector index refreshed",
    });
  }
  if (path.startsWith("/api/admin/jobs/runs/")) return json(jobRuns()[0]);
  if (path === "/api/admin/jobs/trigger") return json({ success: true, message: "任务已触发" });
  if (path === "/api/admin/pats" && method === "GET") {
    const includeRevoked = url.searchParams.get("includeRevoked") === "true";
    return json(includeRevoked ? pats : pats.filter((row) => !row.token.revokedAt));
  }
  if (path === "/api/admin/pats" && method === "POST") {
    const scopeError = patScopeValidationError(body);
    if (scopeError) return scopeError;
    return json(createPatFromBody(body));
  }
  const revokePatMatch = path.match(/^\/api\/admin\/pats\/([^/]+)\/revoke$/);
  if (revokePatMatch && method === "POST") {
    const id = decodeURIComponent(revokePatMatch[1]);
    const row = pats.find((entry) => entry.token.id === id);
    if (!row) return json({ error: { code: "NOT_FOUND", message: "令牌不存在" } }, 404);
    if (!row.token.revokedAt) {
      row.token.revokedAt = Date.now();
      row.token.updatedAt = Date.now();
    }
    return json({ success: true });
  }
  const updatePatMatch = path.match(/^\/api\/admin\/pats\/([^/]+)$/);
  if (updatePatMatch && (method === "PATCH" || method === "PUT")) {
    const id = decodeURIComponent(updatePatMatch[1]);
    const row = pats.find((entry) => entry.token.id === id);
    if (!row) return json({ message: "令牌不存在" }, 404);
    const scopeError = patScopeValidationError(body);
    if (scopeError) return scopeError;
    if (typeof body.label === "string") row.token.label = body.label.trim() || null;
    if (Array.isArray(body.scopes)) {
      row.token.scopes = body.scopes.filter(
        (scope): scope is PersonalAccessTokenListRow["token"]["scopes"][number] =>
          typeof scope === "string"
      );
    }
    row.token.updatedAt = Date.now();
    return json({ record: row.token });
  }
  if (path === "/api/admin/tags/overview")
    return json({
      groups: tagGroups,
      tagSummaries,
      tagIcons: {},
      categoryIcons: {},
      initialModel: "openai/gpt-4.1-mini",
    });
  if (path === "/api/admin/tags/descriptions") {
    if (method === "GET")
      return json({ descriptions: demoTagDescriptions, dormant: demoDormantTags });
    if (method === "POST") {
      const tag = String(body?.tag ?? "").trim();
      if (!tag) return json({ error: { code: "BAD_REQUEST", message: "tag required" } }, 400);
      demoTagDescriptions[tag] = typeof body?.description === "string" ? body.description : "";
      return json({ ok: true });
    }
    if (method === "DELETE") {
      const tag = String(body?.tag ?? "").trim();
      if (!tag) return json({ error: { code: "BAD_REQUEST", message: "tag required" } }, 400);
      demoDormantTags = demoDormantTags.filter((row) => row.id !== tag);
      delete demoTagDescriptions[tag];
      return json({ ok: true, removed: true });
    }
    return json({ error: { code: "METHOD_NOT_ALLOWED", message: "method not allowed" } }, 405);
  }
  if (path === "/api/admin/tags/organize")
    return json({
      success: true,
      data: { groups: tagGroups, notes: "已按内容主题整理", model: "openai/gpt-4.1-mini" },
    });
  if (path === "/api/admin/tag-icons/overview")
    return json({
      groups: [
        {
          key: "frontend",
          title: "Frontend",
          tags: [{ name: "React", lastSegment: "React", count: 1 }],
        },
      ],
      iconsMap: {},
      categoryIcons: {},
    });
  if (path.startsWith("/api/admin/tag-icons/")) return json({ success: true });
  if (path === "/api/admin/search-settings") {
    if (method === "PUT") {
      const parsed = searchPolicySchema.safeParse(body);
      if (!parsed.success)
        return json({ error: { code: "BAD_REQUEST", message: "预算格式不正确" } }, 400);
      for (const mode of ["rag"] as const)
        if (JSON.stringify(parsed.data[mode]) !== JSON.stringify(demoSearchSettings.policy[mode])) {
          demoSearchRevision[mode]++;
          delete demoSearchSettings.quality[mode];
          demoSearchSettings.status[mode] = {
            available: parsed.data[mode].enabled,
            ...(parsed.data[mode].enabled ? {} : { reason: "disabled" as const }),
            qualityStatus: "not-run",
          };
        }
      demoSearchSettings.policy = parsed.data;
      recordWebDemoMutation("保存搜索设置", "仅更新演示内存配置");
    }
    return json(demoSearchSettings);
  }
  if (path === "/api/admin/oidc-settings") {
    if (method === "PUT") {
      if (body?.expectedRevision !== demoOidcSettings.revision) {
        return json(
          { error: { code: "OIDC_SETTINGS_CONFLICT", message: "OIDC 配置已被其他窗口更新" } },
          409
        );
      }
      const fields = ["providerName", "issuer", "clientId", "redirectUri", "scopes"] as const;
      if (fields.some((field) => typeof body?.[field] !== "string" || !body[field].trim())) {
        return json(
          { error: { code: "OIDC_SETTINGS_INVALID", message: "OIDC 配置格式不正确" } },
          400
        );
      }
      const clearSecret = body?.clearClientSecret === true;
      const secretInput = typeof body?.clientSecret === "string" ? body.clientSecret.trim() : "";
      const clientSecretConfigured = clearSecret
        ? demoOidcEnvironmentSettings.settings.clientSecretConfigured
        : Boolean(secretInput) || demoOidcSettings.settings.clientSecretConfigured;
      demoOidcSettings = {
        revision: demoOidcSettings.revision + 1,
        updatedAt: Date.now(),
        source: "database",
        settings: {
          providerName: body.providerName.trim(),
          issuer: body.issuer.trim(),
          clientId: body.clientId.trim(),
          clientSecretConfigured,
          clientSecretStored: clearSecret
            ? false
            : Boolean(secretInput) || demoOidcSettings.settings.clientSecretStored,
          clientSecretSource: clientSecretConfigured
            ? secretInput
              ? "database"
              : demoOidcSettings.settings.clientSecretSource
            : "none",
          redirectUri: body.redirectUri.trim(),
          scopes: body.scopes.trim(),
          portalUrl: body.portalUrl?.trim() || body.issuer.trim(),
          adminEmail: demoOidcSettings.settings.adminEmail,
        },
        status: {
          configured: clientSecretConfigured,
          missing: clientSecretConfigured ? [] : ["OIDC_CLIENT_SECRET"],
          invalid: [],
        },
      };
      recordWebDemoMutation("保存 OIDC 配置", "仅更新隔离 Web Demo 内存配置");
    }
    if (method === "DELETE") {
      const expectedRevision = Number(url.searchParams.get("expectedRevision") ?? "0");
      if (expectedRevision !== demoOidcSettings.revision) {
        return json(
          { error: { code: "OIDC_SETTINGS_CONFLICT", message: "OIDC 配置已被其他窗口更新" } },
          409
        );
      }
      demoOidcSettings = structuredClone(demoOidcEnvironmentSettings);
      recordWebDemoMutation("恢复 OIDC 环境变量配置", "仅更新隔离 Web Demo 内存配置");
    }
    return json(demoOidcSettings);
  }
  if (path === "/api/admin/site-features") {
    syncDemoSiteFeatureSettings();
    if (method === "PUT") {
      if (body?.expectedRevision !== demoSiteFeatureSettings.revision) {
        return json(
          { error: { code: "SITE_FEATURE_SETTINGS_CONFLICT", message: "配置已被其他窗口更新" } },
          409
        );
      }
      const assistant = body?.assistant;
      if (
        typeof assistant?.serviceEnabled !== "boolean" ||
        typeof assistant?.launcherEnabled !== "boolean"
      ) {
        return json({ error: { code: "BAD_REQUEST", message: "站点功能配置格式不正确" } }, 400);
      }
      demoSiteFeatureSettings.settings.assistant = assistant;
      demoSiteFeatureSettings.revision += 1;
      demoSiteFeatureSettings.updatedAt = Date.now();
      refreshDemoSiteFeatureResolution();
      setWebDemoSiteFeatureState({
        revision: demoSiteFeatureSettings.revision,
        updatedAt: demoSiteFeatureSettings.updatedAt,
        serviceEnabled: assistant.serviceEnabled,
        launcherEnabled: assistant.launcherEnabled,
      });
      recordWebDemoMutation("保存站点功能", "仅更新隔离 Web Demo 内存配置");
    }
    return json(demoSiteFeatureSettings);
  }
  if (path === "/api/admin/search-settings/validate" && method === "POST") {
    const mode = aiSearchModeSchema.safeParse(body?.mode);
    if (!mode.success)
      return json({ error: { code: "BAD_REQUEST", message: "不支持的搜索模式" } }, 400);
    const revision = demoSearchRevision[mode.data];
    const run: SearchValidationRun = {
      id: crypto.randomUUID(),
      mode: mode.data,
      fingerprint: `demo-${revision}`,
      status: "running",
      completed: 0,
      total: 4,
      startedAt: Date.now(),
    };
    demoSearchRuns.set(run.id, run);
    recordWebDemoMutation("启动搜索验证", `${mode.data} 固定合成样例（模拟）`);
    return json(run, 202);
  }
  if (path.startsWith("/api/admin/search-settings/validation/")) {
    const run = demoSearchRuns.get(path.split("/").at(-1) ?? "");
    if (!run) return json({ error: { code: "NOT_FOUND", message: "验证记录不存在" } }, 404);
    if (run.status === "running") {
      run.completed = Math.min(4, Math.floor((Date.now() - run.startedAt) / 500));
      if (run.completed === 4) {
        run.finishedAt = Date.now();
        run.status =
          run.fingerprint === `demo-${demoSearchRevision[run.mode]}` ? "passed" : "stale";
        if (run.status === "passed") {
          demoSearchSettings.quality[run.mode] = {
            fingerprint: run.fingerprint,
            passed: true,
            validatedAt: run.finishedAt,
          };
          demoSearchSettings.status[run.mode] = {
            available: true,
            qualityStatus: "passed",
          };
        }
      }
    }
    return json(run);
  }
  if (path === "/api/admin/llm-settings") {
    if (method === "PUT") {
      applyDemoLlmSettingsUpdate(body as AdminLlmSettingsUpdateInput);
      for (const mode of ["rag"] as const) {
        demoSearchRevision[mode]++;
        delete demoSearchSettings.quality[mode];
        demoSearchSettings.status[mode] = {
          available: demoSearchSettings.policy[mode].enabled,
          ...(demoSearchSettings.policy[mode].enabled ? {} : { reason: "disabled" as const }),
          qualityStatus: "stale",
        };
      }
    }
    return json(llmSettings);
  }
  if (path === "/api/admin/llm-settings/test") {
    const request = body as AdminLlmSettingsTestRequest;
    const tierSettings = request.settings[request.tier];
    const tierLabel =
      request.tier === "chat" ? "对话" : request.tier === "embedding" ? "嵌入" : "重排序";
    const effectiveModel =
      tierSettings.model.trim() || llmSettings.resolved[request.tier].model?.trim() || "";
    if (!effectiveModel) {
      return json({ error: { code: "BAD_REQUEST", message: "请先选择要测试的模型" } }, 400);
    }
    const allowedModel = llmModels().some(
      (model) => model.id === effectiveModel && model.capabilities.includes(request.tier)
    );
    if (!allowedModel) {
      return json(
        {
          error: {
            code: "PROVIDER_TEST_FAILED",
            message: `${tierLabel}模型测试失败：403 Forbidden {"error":{"code":"model_not_allowed","message":"model not allowed","param":null,"type":"permission_error"}}`,
          },
        },
        502
      );
    }
    const embeddingBaseUrl = request.settings.embedding.useCustomProvider
      ? request.settings.embedding.baseUrl
      : request.settings.chat.baseUrl;
    const rerankBaseUrl = request.settings.rerank.useCustomProvider
      ? request.settings.rerank.baseUrl
      : embeddingBaseUrl;
    return json({
      tier: request.tier,
      ok: true,
      model: effectiveModel,
      baseUrl:
        request.tier === "chat"
          ? request.settings.chat.baseUrl
          : request.tier === "embedding"
            ? embeddingBaseUrl
            : rerankBaseUrl,
      summary: `${tierLabel}模型测试通过`,
      details: [`模型：${effectiveModel}`, "Demo 响应：184ms"],
    });
  }
  if (path === "/api/admin/llm/models")
    return json({ source: url.searchParams.get("source") ?? "upstream", models: llmModels() });
  if (path === "/api/admin/files/sources") return json(fileSources());
  if (path === "/api/admin/files/tree")
    return json({
      source: sourceParam(url),
      path: pathParam(url),
      items: listDirectory(sourceParam(url), pathParam(url)),
    });
  if (path === "/api/admin/files/read") return json(readFile(sourceParam(url), pathParam(url)));
  if (path === "/api/admin/files/write")
    return delayedJson(() => writeFile(body), 180, 200, signal);
  if (path === "/api/admin/files/create-directory")
    return delayedJson(() => createDirectory(body), 180, 200, signal);
  if (path === "/api/admin/files/rename")
    return delayedJson(() => renameFile(body), 320, 200, signal);
  if (path === "/api/admin/files/move")
    return handleFileMutation(() => moveEntries(body), 220, signal);
  if (path === "/api/admin/files/copy")
    return handleFileMutation(() => copyEntries(body), 220, signal);
  if (path === "/api/admin/files/delete")
    return handleFileMutation(() => deleteEntries(body), 220, signal);

  return json({ error: { message: `未实现的 demo API: ${path}` } }, 404);
}

const DEMO_MEDIA_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAYAAACZBDirAAAE1ElEQVR42u3dsQ2AMBAEQTdDAXSAqIE66D8zTexHTOB89Cdt6nWc9y7f9bzp4+Pj45vyLQfk4+MTQAfk4+MTQAfk4+MTQAfk4+MTQAfk4+MTQAfk4+MTQAfk4+MTQAPz8fEJoIH5+PgE0MB8fHwCaGA+Pj4BNDAfH58AGpiPj08ADczHxyeABubj4xNAA/Px8Qmggfn4+ATQwHx8fALIx8fHNxRAg/Dx8f3VJ4B8fHwC6IB8fHwC6IB8fHwC6IB8fHwC6IB8fHwC6IB8fHwC6IB8fHwC6IB8fHwCaGA+Pj4BNDAfH58AGpiPj08ADczHxyeABubj4xNAA/Px8Qmggfn4+ATQwHx8fAJoYD4+PgE0MB8fnwDy8fHxTQXQIHx8fH6Fc0A+Pj4BdEA+Pj4BdEA+Pj4BdEA+Pj4BdEA+Pj4BdEA+Pj4BNDAfH58AGpiPj08ADczHxyeABubj4xNAA/Px8Qmggfn4+ATQwHx8fAJoYD4+PgE0MB8fnwAamI+PTwANzMfHJ4B8fHx8AsjHx8fXBtAgfHx8foVzQD4+PgF0QD4+PgF0QD4+PgF0QD4+PgF0QD4+PgF0QD4+PgE0MB8fnwAamI+PTwANzMfHJ4AG5uPjE0AD8/HxCaCB+fj4BNDAfHx8AmhgPj4+ATQwHx+fABqYj49PAA3Mx8cngHx8fHwCyMfHx9cG0CB8fHx+hXNAPj4+AXRAPj4+AXRAPj4+AXRAPj4+AXRAPj4+AXRAPj4+ATQwHx+fABqYj49PAA3Mx8cngAbm4+MTQAPz8fEJoIH5+PgE0MB8fHwCaGA+Pj4BNDAfH58AGpiPj08ADczHxyeAfHx8fALIx8fH1wbQIHx8fH6Fc0A+Pj4BdEA+Pj4BdEA+Pj4BdEA+Pj4BdEA+Pj4BdEA+Pj4BNDAfH58AGpiPj08ADczHxyeABubj4xNAA/Px8Qmggfn4+ATQwHx8fAJoYD4+PgE0MB8fnwAamI+PTwANzMfHJ4B8fHx8AsjHx8fXBtAgfHx8foVzQD4+PgF0QD4+PgF0QD4+PgF0QD4+PgF0QD4+PgF0QD4+PgE0MB8fnwAamI+PTwANzMfHJ4AG5uPjE0AD8/HxCaCB+fj4BNDAfHx8AmhgPj4+ATQwHx+fABqYj49PAA3Mx8cngHx8fHwCyMfHx9cG0CB8fHx+hXNAPj4+AXRAPj4+AXRAPj4+AXRAPj4+AXRAPj4+AXRAPj4+ATQwHx+fABqYj49PAA3Mx8cngAbm4+MTQAPz8fEJoIH5+PgE0MB8fHwCaGA+Pj4BNDAfH58AGpiPj08ADczHxyeAfHx8fALIx8fH1wbQIHx8fH6Fc0A+Pj4BdEA+Pj4BdEA+Pj4BdEA+Pj4BdEA+Pj4BdEA+Pj4BNDAfH58AGpiPj08ADczHxyeABubj4xNAA/Px8Qmggfn4+ATQwHx8fAJoYD4+PgE0MB8fnwAamI+PTwANzMfHJ4B8fHx8AsjHx8fXBtAgfHx8foVzQD4+PgF0QD4+PgF0QD4+PgF0QD4+PgF0QD4+PgF0QD4+PgE0MB8fnwAamI+PTwANzMfHJ4AG5uPjE0AD8/HxCaCB+fj4BNDAfHx8AmhgPj4+ATQwHx+fABqYj49PAA3Mx8cngHx8fHwCyMfHx5e+D6h7UlD+z/KnAAAAAElFTkSuQmCC";

function demoMediaResponse() {
  const raw = atob(DEMO_MEDIA_PNG);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return new Response(bytes, {
    headers: { "content-type": "image/png", "cache-control": "no-store" },
  });
}

function handleFileAssetRequest(url: URL) {
  if (/\.(png|jpe?g|gif|webp|avif)$/iu.test(url.pathname)) return demoMediaResponse();
  return json({ url: url.pathname });
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function delayedJson(
  data: unknown | (() => unknown),
  delayMs: number,
  status = 200,
  signal?: AbortSignal
) {
  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createDemoAbortError());
      return;
    }
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(createDemoAbortError());
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      try {
        resolve(json(typeof data === "function" ? data() : data, status));
      } catch (error) {
        reject(error);
      }
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function handleFileMutation(handler: () => unknown, delayMs = 0, signal?: AbortSignal) {
  try {
    return await delayedJson(handler, delayMs, 200, signal);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    if (error instanceof DemoApiError) {
      return json({ error: { message: error.message } }, error.status);
    }

    return json(
      {
        error: {
          message: error instanceof Error ? error.message : "文件操作失败",
        },
      },
      500
    );
  }
}

function createDemoAbortError() {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The request was aborted.", "AbortError");
  }
  const error = new Error("The request was aborted.");
  error.name = "AbortError";
  return error;
}

async function readJsonBody(init?: RequestInit) {
  if (!init?.body || typeof init.body !== "string") return {};
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function createPost(
  id: string,
  slug: string,
  title: string,
  body: string,
  overrides: Partial<AdminPost> = {}
): AdminPost {
  const excerptSource = body.replace(/^---\n[\s\S]*?\n---\n?/, "");
  return {
    id,
    slug,
    type: "post",
    title,
    excerpt: excerptSource.replaceAll("#", "").slice(0, 84),
    body,
    publishDate: now - 7 * 86_400_000,
    updateDate: now - 900_000,
    draft: false,
    public: true,
    category: "notes",
    tags: "Blog",
    author: "Ivan",
    image: null,
    metadata: null,
    dataSource: overrides.source ?? "local",
    contentHash: `${id}-hash`,
    lastModified: now - 900_000,
    source: "local",
    filePath: `blog/${slug}.md`,
    ...overrides,
  };
}

function listPosts(url: URL) {
  const status = url.searchParams.get("status");
  const search = url.searchParams.get("search")?.toLowerCase() ?? "";
  const dataMode = getWebDemoState(window.location, "admin").data;
  let visible = dataMode === "empty" ? [] : [...posts];
  if (dataMode === "dense") {
    visible = [
      ...visible,
      ...visible.map((post, index) => ({
        ...post,
        id: `${post.id}-dense-${index + 1}`,
        slug: `${post.slug}-dense-${index + 1}`,
        title: `${post.title} · 样例 ${index + 1}`,
      })),
    ];
  }
  if (status === "draft") visible = visible.filter((post) => post.draft);
  if (status === "published") visible = visible.filter((post) => !post.draft && post.public);
  if (search) {
    visible = visible.filter((post) => `${post.title} ${post.slug}`.toLowerCase().includes(search));
  }
  return { posts: visible, pagination: pagination(visible.length) };
}

function findPostById(id: string) {
  const post = posts.find((item) => item.id === id);
  if (!post) return { error: { message: "文章不存在" } };
  return post;
}

function findPostBySlug(slug: string) {
  const post = posts.find((item) => item.slug === slug);
  if (!post) return { error: { message: "文章不存在" } };
  return post;
}

function createPostFromBody(body: Record<string, unknown>) {
  const title = String(body.title ?? "未命名文章");
  const slug = String(body.slug ?? title.toLowerCase().replace(/\s+/g, "-"));
  const post = createPost(`post-${posts.length + 1}`, slug, title, String(body.body ?? ""));
  posts = [post, ...posts];
  fileContents.set(`${post.source}:${post.filePath}`, post.body);
  return { success: true, message: "文章已创建", post };
}

function updatePostFromBody(id: string, body: Record<string, unknown>) {
  posts = posts.map((post) =>
    post.id === id
      ? {
          ...post,
          title: String(body.title ?? post.title),
          body: String(body.body ?? post.body),
          excerpt: String(body.excerpt ?? post.excerpt ?? ""),
          draft: Boolean(body.draft ?? post.draft),
          public: Boolean(body.public ?? post.public),
          updateDate: Date.now(),
        }
      : post
  );
  return { success: true, message: "文章已保存" };
}

function bodyIds(body: Record<string, unknown>) {
  return Array.isArray(body.ids)
    ? body.ids.filter((id): id is string => typeof id === "string")
    : [];
}

function pagination(total: number) {
  return { page: 1, limit: 20, total, totalPages: 1 };
}

function dashboardStats(): DashboardStats {
  const dataMode = getWebDemoState(window.location, "admin").data;
  if (dataMode === "empty") {
    return {
      posts: { total: 0, published: 0, draft: 0 },
      comments: { total: 0, approved: 0, pending: 0 },
      users: { total: 0 },
      activity: { verificationCodes: 0 },
    };
  }

  const visiblePosts = dataMode === "dense" ? posts.length * 2 : posts.length;
  return {
    posts: {
      total: visiblePosts,
      published:
        dataMode === "dense"
          ? posts.filter((post) => post.public && !post.draft).length * 2
          : posts.filter((post) => post.public && !post.draft).length,
      draft:
        dataMode === "dense"
          ? posts.filter((post) => post.draft).length * 2
          : posts.filter((post) => post.draft).length,
    },
    comments: {
      total: comments.filter((comment) => !comment.deleted).length,
      approved: comments.filter((comment) => !comment.deleted && comment.status === "approved")
        .length,
      pending: comments.filter((comment) => !comment.deleted && comment.status === "pending")
        .length,
    },
    users: { total: 1 },
    activity: { verificationCodes: 0 },
  };
}

function recentActivity() {
  return [
    {
      type: "post",
      id: "activity-1",
      title: "React Hooks 深度解析",
      action: "updated",
      status: "published",
      createdAt: now - 900_000,
    },
    {
      type: "comment",
      id: "activity-2",
      content: "新评论等待审核",
      action: "created",
      status: "pending",
      createdAt: now - 7_200_000,
    },
    {
      type: "memo",
      id: "activity-3",
      title: "weekly-retro.md",
      action: "synced",
      status: "success",
      createdAt: now - 14_400_000,
    },
  ];
}

function fileSources(): DataSourceInfo[] {
  return [{ name: "local", type: "local", enabled: true, description: "本地内容目录" }];
}

function listDirectory(source: string, path: string): FileItem[] {
  const normalized = path.replace(/^\/+|\/+$/g, "");
  const prefix = normalized ? `${source}:${normalized}/` : `${source}:`;
  const children = new Map<string, FileItem>();
  for (const key of directoryPaths) {
    if (!key.startsWith(prefix)) continue;
    const relative = key.slice(prefix.length);
    const [name] = relative.split("/");
    if (!name || children.has(name)) continue;
    const childPath = normalized ? `${normalized}/${name}` : name;
    children.set(name, {
      name,
      path: childPath,
      type: "directory",
      count: countImmediateChildren(source, childPath),
      lastModified: now - 900_000,
    });
  }
  for (const key of fileContents.keys()) {
    if (!key.startsWith(prefix)) continue;
    const relative = key.slice(prefix.length);
    const [name] = relative.split("/");
    if (!name) continue;
    const childPath = normalized ? `${normalized}/${name}` : name;
    const isDirectory = relative.includes("/");
    children.set(name, {
      name,
      path: childPath,
      type: isDirectory ? "directory" : "file",
      count: isDirectory ? countImmediateChildren(source, childPath) : undefined,
      size: isDirectory
        ? undefined
        : new TextEncoder().encode(fileContents.get(key) ?? "").byteLength,
      extension: isDirectory ? undefined : getAdminFileExtension(name),
      contentKind: isDirectory ? undefined : getAdminFileContentKind(name),
      lastModified: now - 900_000,
    });
  }
  return [...children.values()];
}

function countImmediateChildren(source: string, path: string) {
  const normalized = path.replace(/^\/+|\/+$/g, "");
  const prefix = normalized ? `${source}:${normalized}/` : `${source}:`;
  const children = new Set<string>();

  for (const key of directoryPaths) {
    if (!key.startsWith(prefix)) continue;
    const [name] = key.slice(prefix.length).split("/");
    if (name) children.add(name);
  }

  for (const key of fileContents.keys()) {
    if (!key.startsWith(prefix)) continue;
    const [name] = key.slice(prefix.length).split("/");
    if (name) children.add(name);
  }

  return children.size;
}

function addParentDirectoriesFromKey(key: string) {
  const separatorIndex = key.indexOf(":");
  if (separatorIndex < 0) return;
  const source = key.slice(0, separatorIndex);
  const path = key.slice(separatorIndex + 1);
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    directoryPaths.add(`${source}:${current}`);
  }
}

function isDemoMarkdownPath(path: string) {
  const lowerPath = path.toLowerCase();
  return lowerPath.endsWith(".md") || lowerPath.endsWith(".markdown") || lowerPath.endsWith(".mdx");
}

function isDemoPathInside(path: string, rootPath: string) {
  const normalizedPath = normalizeDemoPath(path);
  const normalizedRoot = normalizeDemoPath(rootPath);
  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`);
}

function rebaseDemoRelocatedMarkdownLinks(source: string, oldPath: string, newPath: string) {
  const normalizedNewPath = normalizeDemoPath(newPath);
  const prefix = `${source}:${normalizedNewPath}`;

  for (const [key, content] of Array.from(fileContents.entries())) {
    if (key !== prefix && !key.startsWith(`${prefix}/`)) continue;

    const markdownPath = key.slice(`${source}:`.length);
    if (!isDemoMarkdownPath(markdownPath)) continue;

    const oldMarkdownPath =
      markdownPath === normalizedNewPath
        ? normalizeDemoPath(oldPath)
        : normalizeDemoPath(`${oldPath}${markdownPath.slice(normalizedNewPath.length)}`);
    const rebased = rebasePersistedLocalLinks(content, oldMarkdownPath, markdownPath);
    if (rebased.changed) {
      fileContents.set(key, rebased.content);
    }
  }
}

function rebaseDemoInboundReferences(
  source: string,
  movedPairs: Array<{ oldPath: string; newPath: string }>,
  rootPaths?: string[]
) {
  for (const [key, originalContent] of Array.from(fileContents.entries())) {
    const markdownPath = key.slice(`${source}:`.length);
    if (!isDemoMarkdownPath(markdownPath)) continue;
    if (
      rootPaths?.length &&
      !rootPaths.some((rootPath) => isDemoPathInside(markdownPath, rootPath))
    ) {
      continue;
    }

    let content = originalContent;
    let changed = false;
    for (const pair of movedPairs) {
      const rebased = rebasePersistedLocalReferences(
        content,
        markdownPath,
        pair.oldPath,
        pair.newPath
      );
      content = rebased.content;
      changed ||= rebased.changed;
    }

    if (changed) {
      fileContents.set(key, content);
    }
  }
}

function readFile(source: string, path: string) {
  const content = fileContents.get(`${source}:${path}`);
  if (content === undefined) return { error: { message: "文件不存在" } };
  const contentKind = getAdminFileContentKind(path);
  if (contentKind === "unsupported") {
    return { error: { message: `文件类型不受支持：${path}` } };
  }
  const size = new TextEncoder().encode(content).byteLength;
  if (size > ADMIN_TEXT_FILE_SIZE_LIMIT_BYTES) {
    return { error: { message: `文件过大，禁止直接打开：${path}（最大支持 2 MiB）` } };
  }
  return { source, path, content, contentKind, size };
}

function writeFile(body: Record<string, unknown>) {
  const source = String(body.source ?? "local");
  const path = String(body.path ?? "blog/untitled.md");
  const content = String(body.content ?? "");
  fileContents.set(`${source}:${path}`, content);
  addParentDirectoriesFromKey(`${source}:${path}`);
  return { success: true, message: "文件已保存", path };
}

function createDirectory(body: Record<string, unknown>) {
  const source = String(body.source ?? "local");
  const path = normalizeDemoPath(String(body.path ?? "blog/new-folder"));
  directoryPaths.add(`${source}:${path}`);
  addParentDirectoriesFromKey(`${source}:${path}/.keep`);
  return { success: true, source, path };
}

function renameFile(body: Record<string, unknown>) {
  const source = String(body.source ?? "local");
  const oldPath = normalizeDemoPath(String(body.oldPath ?? ""));
  const newName = String(body.newName ?? "").trim();
  const parent = oldPath.includes("/") ? oldPath.slice(0, oldPath.lastIndexOf("/")) : "";
  const newPath = parent ? `${parent}/${newName}` : newName;
  const oldKey = `${source}:${oldPath}`;
  const newKey = `${source}:${newPath}`;

  if (oldKey !== newKey && (fileContents.has(newKey) || directoryPaths.has(newKey))) {
    throw new DemoApiError(`目标已存在: ${newPath}`, 409);
  }

  if (fileContents.has(oldKey)) {
    const content = fileContents.get(oldKey) ?? "";
    fileContents.delete(oldKey);
    fileContents.set(newKey, content);
    addParentDirectoriesFromKey(newKey);
    rebaseDemoRelocatedMarkdownLinks(source, oldPath, newPath);
    rebaseDemoInboundReferences(source, [{ oldPath, newPath }]);
    return { success: true, source, oldPath, newName };
  }

  if (directoryPaths.has(oldKey)) {
    const movedDirectories = new Map<string, string>();
    for (const key of directoryPaths) {
      if (key === oldKey || key.startsWith(`${oldKey}/`)) {
        movedDirectories.set(key, `${newKey}${key.slice(oldKey.length)}`);
      }
    }
    for (const key of movedDirectories.keys()) directoryPaths.delete(key);
    for (const key of movedDirectories.values()) directoryPaths.add(key);

    const movedFiles = new Map<string, string>();
    for (const key of fileContents.keys()) {
      if (key.startsWith(`${oldKey}/`)) {
        movedFiles.set(key, `${newKey}${key.slice(oldKey.length)}`);
      }
    }
    for (const [from, to] of movedFiles) {
      const content = fileContents.get(from) ?? "";
      fileContents.delete(from);
      fileContents.set(to, content);
    }
    addParentDirectoriesFromKey(`${newKey}/.keep`);
    rebaseDemoRelocatedMarkdownLinks(source, oldPath, newPath);
    rebaseDemoInboundReferences(source, [{ oldPath, newPath }]);
    return { success: true, source, oldPath, newName };
  }

  return { success: false, source, oldPath, newName };
}

function moveEntries(body: Record<string, unknown>) {
  const source = String(body.source ?? "local");
  const destinationPath = normalizeDemoPath(String(body.destinationPath ?? ""));
  const paths = parseDemoPathList(body.paths);
  const normalizedPaths = assertNoNestedDemoSelection(paths);
  const operations = normalizedPaths.map((currentPath) =>
    planDemoRelocation(source, currentPath, destinationPath, "move")
  );
  assertUniqueTargets(
    operations.map((operation) => operation.nextPath),
    "批量移动目标存在重名冲突"
  );

  for (const operation of operations) {
    applyRelocation(source, operation.path, operation.nextPath, "move");
    rebaseDemoRelocatedMarkdownLinks(source, operation.path, operation.nextPath);
  }
  rebaseDemoInboundReferences(
    source,
    operations.map(({ path, nextPath }) => ({ oldPath: path, newPath: nextPath }))
  );

  return {
    success: true,
    source,
    destinationPath,
    moved: operations.map(({ path, nextPath, type }) => ({ path, nextPath, type })),
  };
}

function copyEntries(body: Record<string, unknown>) {
  const source = String(body.source ?? "local");
  const destinationPath = normalizeDemoPath(String(body.destinationPath ?? ""));
  const paths = parseDemoPathList(body.paths);
  const normalizedPaths = assertNoNestedDemoSelection(paths);
  const operations = normalizedPaths.map((currentPath) =>
    planDemoRelocation(source, currentPath, destinationPath, "copy")
  );
  assertUniqueTargets(
    operations.map((operation) => operation.nextPath),
    "批量复制目标存在重名冲突"
  );

  for (const operation of operations) {
    applyRelocation(source, operation.path, operation.nextPath, "copy");
    rebaseDemoRelocatedMarkdownLinks(source, operation.path, operation.nextPath);
  }
  const copiedPairs = operations.map(({ path, nextPath }) => ({
    oldPath: path,
    newPath: nextPath,
  }));
  rebaseDemoInboundReferences(
    source,
    copiedPairs,
    operations.map((operation) => operation.nextPath)
  );

  return {
    success: true,
    source,
    destinationPath,
    copied: operations.map(({ path, nextPath, type }) => ({ path, nextPath, type })),
  };
}

function deleteEntries(body: Record<string, unknown>) {
  const source = String(body.source ?? "local");
  const entries = Array.isArray(body.entries)
    ? body.entries.map((entry) => ({
        path: normalizeDemoPath(String((entry as Record<string, unknown>).path ?? "")),
        type:
          (entry as Record<string, unknown>).type === "directory" ? "directory" : ("file" as const),
      }))
    : [];

  if (entries.length === 0) {
    throw new DemoApiError("至少选择一个删除目标");
  }

  const normalizedPaths = assertNoNestedDemoSelection(entries.map((entry) => entry.path));
  const deleted = normalizedPaths.map((currentPath) => {
    const declaredType =
      entries.find((entry) => normalizeDemoPath(entry.path) === currentPath)?.type ?? "file";
    const actualType = getDemoEntryType(source, currentPath);
    if (!actualType) {
      throw new DemoApiError(`源路径不存在: ${currentPath}`, 404);
    }
    if (declaredType !== actualType) {
      throw new DemoApiError("删除目标类型与实际文件系统类型不一致");
    }
    if (actualType === "directory" && hasDemoDescendants(source, currentPath)) {
      throw new DemoApiError(`目录不为空，无法删除: ${currentPath}`);
    }

    removeDemoEntry(source, currentPath, actualType);
    return { path: currentPath, type: actualType };
  });

  return {
    success: true,
    source,
    deleted,
  };
}

function parseDemoPathList(value: unknown) {
  const paths = Array.isArray(value)
    ? value.map((item) => normalizeDemoPath(String(item ?? ""))).filter(Boolean)
    : [];
  if (paths.length === 0) {
    throw new DemoApiError("至少选择一个目标");
  }
  return paths;
}

function normalizeDemoPath(path: string) {
  return path.replace(/^\/+|\/+$/g, "");
}

function assertNoNestedDemoSelection(paths: string[]) {
  const normalizedPaths = Array.from(new Set(paths.filter(Boolean))).sort((left, right) =>
    left.localeCompare(right)
  );

  for (let index = 0; index < normalizedPaths.length; index += 1) {
    for (let nestedIndex = index + 1; nestedIndex < normalizedPaths.length; nestedIndex += 1) {
      if (isDemoPathAncestor(normalizedPaths[index], normalizedPaths[nestedIndex])) {
        throw new DemoApiError("不能同时操作父目录与其子项");
      }
    }
  }

  return normalizedPaths;
}

function isDemoPathAncestor(path: string, targetPath: string) {
  return Boolean(path && targetPath && path !== targetPath && targetPath.startsWith(`${path}/`));
}

function getDemoEntryType(source: string, path: string): "file" | "directory" | null {
  const normalizedPath = normalizeDemoPath(path);
  if (!normalizedPath) return null;

  if (fileContents.has(`${source}:${normalizedPath}`)) {
    return "file";
  }

  if (directoryPaths.has(`${source}:${normalizedPath}`)) {
    return "directory";
  }

  const prefix = `${source}:${normalizedPath}/`;
  for (const key of directoryPaths) {
    if (key.startsWith(prefix)) return "directory";
  }
  for (const key of fileContents.keys()) {
    if (key.startsWith(prefix)) return "directory";
  }

  return null;
}

function hasDemoDescendants(source: string, path: string) {
  const normalizedPath = normalizeDemoPath(path);
  const prefix = `${source}:${normalizedPath}/`;
  for (const key of directoryPaths) {
    if (key.startsWith(prefix)) return true;
  }
  for (const key of fileContents.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

function demoEntryExists(source: string, path: string) {
  return getDemoEntryType(source, path) !== null;
}

function assertDemoDirectoryTargetExists(source: string, path: string) {
  const normalizedPath = normalizeDemoPath(path);
  if (!normalizedPath) return;

  const targetType = getDemoEntryType(source, normalizedPath);
  if (targetType === null) {
    throw new DemoApiError("目标目录不存在", 404);
  }
  if (targetType !== "directory") {
    throw new DemoApiError("目标路径不是目录");
  }
}

function planDemoRelocation(
  source: string,
  currentPath: string,
  destinationPath: string,
  mode: "move" | "copy"
) {
  const normalizedPath = normalizeDemoPath(currentPath);
  const normalizedDestinationPath = normalizeDemoPath(destinationPath);
  const type = getDemoEntryType(source, normalizedPath);
  if (!type) {
    throw new DemoApiError(`源路径不存在: ${normalizedPath}`, 404);
  }

  assertDemoDirectoryTargetExists(source, normalizedDestinationPath);

  if (type === "directory" && isDemoPathAncestor(normalizedPath, normalizedDestinationPath)) {
    throw new DemoApiError(
      mode === "move" ? "不能将目录移动到其自身或后代目录内" : "不能将目录复制到其自身或后代目录内"
    );
  }

  const itemName = normalizedPath.split("/").pop() ?? normalizedPath;
  const nextPath = normalizeDemoPath(
    normalizedDestinationPath ? `${normalizedDestinationPath}/${itemName}` : itemName
  );

  if (mode === "move" && nextPath === normalizedPath) {
    throw new DemoApiError("目标目录与原目录相同");
  }

  if (demoEntryExists(source, nextPath)) {
    throw new DemoApiError(`目标已存在: ${nextPath}`, 409);
  }

  return {
    path: normalizedPath,
    nextPath,
    type,
  };
}

function assertUniqueTargets(paths: string[], message: string) {
  const seen = new Set<string>();
  for (const path of paths) {
    if (seen.has(path)) {
      throw new DemoApiError(message, 409);
    }
    seen.add(path);
  }
}

function applyRelocation(source: string, fromPath: string, toPath: string, mode: "move" | "copy") {
  const normalizedFromPath = normalizeDemoPath(fromPath);
  const normalizedToPath = normalizeDemoPath(toPath);
  const type = getDemoEntryType(source, normalizedFromPath);
  if (!type) {
    throw new DemoApiError(`源路径不存在: ${normalizedFromPath}`, 404);
  }

  if (type === "file") {
    const fromKey = `${source}:${normalizedFromPath}`;
    const toKey = `${source}:${normalizedToPath}`;
    const content = fileContents.get(fromKey);
    if (content === undefined) {
      throw new DemoApiError(`源路径不存在: ${normalizedFromPath}`, 404);
    }

    fileContents.set(toKey, content);
    addParentDirectoriesFromKey(toKey);
    if (mode === "move") {
      fileContents.delete(fromKey);
    }
    return;
  }

  const directoryMappings = collectDirectoryMappings(source, normalizedFromPath, normalizedToPath);
  const fileMappings = collectFileMappings(source, normalizedFromPath, normalizedToPath);

  for (const { toKey } of directoryMappings) {
    directoryPaths.add(toKey);
  }
  for (const { fromKey, toKey } of fileMappings) {
    const content = fileContents.get(fromKey);
    if (content !== undefined) {
      fileContents.set(toKey, content);
      addParentDirectoriesFromKey(toKey);
    }
  }

  if (mode === "move") {
    for (const { fromKey } of directoryMappings) {
      directoryPaths.delete(fromKey);
    }
    for (const { fromKey } of fileMappings) {
      fileContents.delete(fromKey);
    }
  }
}

function collectDirectoryMappings(source: string, fromPath: string, toPath: string) {
  const fromKey = `${source}:${fromPath}`;
  const prefix = `${fromKey}/`;
  const candidates = Array.from(directoryPaths)
    .filter((key) => key === fromKey || key.startsWith(prefix))
    .sort((left, right) => left.localeCompare(right));

  if (candidates.length === 0) {
    candidates.push(fromKey);
  }

  return candidates.map((currentKey) => ({
    fromKey: currentKey,
    toKey: `${source}:${toPath}${currentKey.slice(fromKey.length)}`,
  }));
}

function collectFileMappings(source: string, fromPath: string, toPath: string) {
  const fromKey = `${source}:${fromPath}`;
  const prefix = `${fromKey}/`;
  return Array.from(fileContents.keys())
    .filter((key) => key.startsWith(prefix))
    .sort((left, right) => left.localeCompare(right))
    .map((currentKey) => ({
      fromKey: currentKey,
      toKey: `${source}:${toPath}${currentKey.slice(fromKey.length)}`,
    }));
}

function removeDemoEntry(source: string, path: string, type: "file" | "directory") {
  const normalizedPath = normalizeDemoPath(path);
  if (type === "file") {
    fileContents.delete(`${source}:${normalizedPath}`);
    return;
  }

  directoryPaths.delete(`${source}:${normalizedPath}`);
}

function sourceParam(url: URL) {
  return url.searchParams.get("source") ?? "local";
}

function pathParam(url: URL) {
  return url.searchParams.get("path") ?? "";
}

function sourceStatuses(): ContentSyncSourceStatus[] {
  const playbookStatus = {
    name: "playbook" as const,
    type: "playbook" as const,
    adopted: true,
    current: {
      edition: "16a8b0657c998acc8e7c6371b4a74983a52dd1da61da4ceb9d31e7124d88fdce",
      sourceReleaseId: "100",
      sourceTag: "v3.0.0",
      generatedAt: new Date(now - 600_000).toISOString(),
    },
    previous: null,
    lexical: { status: "ready", count: 3 },
    semantic: {
      model: "text-embedding-3-small",
      total: 5,
      ready: 4,
      pending: 1,
      failed: 0,
    },
    history: [
      {
        id: "playbook-log-1",
        status: "success",
        operation: "sync",
        message: "Playbook 内容检查完成",
        data: { phase: "adopted" },
        createdAt: now - 600_000,
      },
    ],
    editions: [
      {
        edition: "16a8b0657c998acc8e7c6371b4a74983a52dd1da61da4ceb9d31e7124d88fdce",
        sourceReleaseId: "100",
        sourceTag: "v3.0.0",
        generatedAt: new Date(now - 600_000).toISOString(),
      },
    ],
  } satisfies PlaybookContentSyncStatus;
  return [
    {
      name: "local",
      type: "local",
      priority: 10,
      enabled: true,
      online: true,
      totalItems: 128,
      lastSync: now - 900_000,
    },
    {
      name: "playbook",
      type: "playbook",
      priority: 20,
      enabled: true,
      online: true,
      totalItems: 3,
      lastSync: now - 600_000,
      metadata: playbookStatus,
    },
  ];
}

function syncProgress(): SyncProgress {
  return {
    status: "idle",
    progress: 100,
    currentStep: "等待下一次同步",
    processedItems: 174,
    totalItems: 174,
    startTime: now - 1_800_000,
  };
}

function syncLogs(): SyncLog[] {
  return [
    {
      id: "log-1",
      sourceType: "local",
      sourceName: "local",
      operation: "scan",
      status: "success",
      message: "扫描 128 个 Markdown 文件",
      createdAt: now - 900_000,
    },
  ];
}

function syncHistory(): SyncHistoryEntry[] {
  return [
    {
      success: true,
      startTime: now - 3_600_000,
      endTime: now - 3_540_000,
      duration: 60_000,
      sources: ["local"],
      stats: { posts: 4 },
      errorCount: 0,
    },
  ];
}

function jobs(): JobOverview[] {
  const manualRunFinishedAt =
    demoProjectStatusStartedAt !== null && Date.now() - demoProjectStatusStartedAt >= 1800
      ? demoProjectStatusStartedAt + 1800
      : null;
  return [
    {
      key: "content-sync",
      name: "内容同步",
      scheduleText: "每 30 分钟",
      lastRunAt: now - 3_600_000,
      nextRunAt: now + 1_800_000,
      running: false,
    },
    {
      key: "vectorize",
      name: "向量索引",
      scheduleText: "每天 03:00",
      lastRunAt: now - 12 * 3_600_000,
      nextRunAt: now + 9 * 3_600_000,
      running: false,
    },
    {
      key: "project-entry-status",
      name: "项目入口状态检查",
      scheduleText: "每 6 小时",
      lastRunAt: manualRunFinishedAt ?? now - 2_400_000,
      nextRunAt: now + 19_200_000,
      running: Boolean(
        demoProjectStatusStartedAt && Date.now() - demoProjectStatusStartedAt < 1800
      ),
    },
  ];
}

function projectStatusOverview(): ProjectStatusOverviewResponse {
  const dataMode = getWebDemoState(window.location, "admin").data;
  const entries = getProjectStatusCatalogEntries();
  const runId = "demo-project-status-run-1";
  const results: ProjectStatusResultDto[] = entries.map((entry, index) => {
    const status: ProjectStatusResultDto["status"] =
      dataMode === "empty"
        ? "unknown"
        : dataMode === "dense" || dataMode === "motion"
          ? "available"
          : index === 3 || index === 19
            ? "unavailable"
            : index === 8
              ? "unknown"
              : "available";
    const freshness: ProjectStatusResultDto["freshness"] =
      dataMode === "empty"
        ? "unknown"
        : dataMode === "fixture" && index === 12
          ? "stale"
          : status === "unknown"
            ? "unknown"
            : "fresh";
    return {
      id: `demo-status-result-${index + 1}`,
      runId,
      entryKey: entry.entryKey,
      projectSlug: entry.projectSlug,
      projectTitle: entry.projectTitle,
      domain: entry.domain,
      entryKind: entry.kind,
      entryLabel: entry.label,
      href: entry.href,
      status,
      freshness,
      attempted: status !== "unknown",
      httpStatus: status === "unavailable" ? 503 : status === "available" ? 200 : null,
      finalUrl:
        status === "available" && dataMode === "fixture" && index === 2 ? `${entry.href}/` : null,
      redirected: status === "available" && dataMode === "fixture" && index === 2,
      latencyMs: status === "unknown" ? null : 120 + index * 7,
      attemptCount: status === "unavailable" ? 2 : status === "unknown" ? 0 : 1,
      errorKind:
        status === "unavailable" ? "http_503" : status === "unknown" ? "batch_timeout" : null,
      errorMessage:
        status === "unavailable"
          ? "目标返回 HTTP 503"
          : status === "unknown"
            ? "批次截止时间已到"
            : null,
      checkedAt:
        status === "unknown"
          ? null
          : dataMode === "fixture" && index === 12
            ? now - 13 * 60 * 60 * 1000
            : now - 20 * 60 * 1000,
    };
  });
  const activeStartedAt = demoProjectStatusStartedAt;
  const active = activeStartedAt !== null && Date.now() - activeStartedAt < 1800;
  const manualRunFinished = activeStartedAt !== null && !active;
  const activeAttemptedCount = active
    ? Math.min(entries.length - 1, Math.floor((Date.now() - (activeStartedAt ?? Date.now())) / 300))
    : 0;
  const activeRunId = "demo-project-status-run-active";
  const manualRunId = "demo-project-status-run-manual";
  const currentResults = active
    ? results.map((result, index) =>
        index < activeAttemptedCount
          ? { ...result, runId: activeRunId }
          : {
              ...result,
              runId: activeRunId,
              status: "unknown" as const,
              freshness: "unknown" as const,
              attempted: false,
              httpStatus: null,
              finalUrl: null,
              redirected: false,
              latencyMs: null,
              attemptCount: 0,
              errorKind: null,
              errorMessage: null,
              checkedAt: null,
            }
      )
    : manualRunFinished
      ? results.map((result) => ({ ...result, runId: manualRunId }))
      : results;
  const activeAttemptedResults = currentResults.slice(0, activeAttemptedCount);
  const manualAttemptedCount = currentResults.filter((result) => result.attempted).length;
  const latestRun = manualRunFinished
    ? {
        id: manualRunId,
        status:
          manualAttemptedCount === entries.length ? ("completed" as const) : ("partial" as const),
        triggeredBy: "manual" as const,
        targetCount: entries.length,
        attemptedCount: manualAttemptedCount,
        availableCount: currentResults.filter((result) => result.status === "available").length,
        unavailableCount: currentResults.filter((result) => result.status === "unavailable").length,
        startedAt: activeStartedAt,
        finishedAt: activeStartedAt + 1800,
        durationMs: 1800,
        errorMessage: null,
      }
    : dataMode === "empty"
      ? null
      : {
          id: runId,
          status: "partial" as const,
          triggeredBy: "scheduler" as const,
          targetCount: entries.length,
          attemptedCount: entries.length - 1,
          availableCount: results.filter((result) => result.status === "available").length,
          unavailableCount: results.filter((result) => result.status === "unavailable").length,
          startedAt: now - 2_400_000,
          finishedAt: now - 2_330_000,
          durationMs: 70_000,
          errorMessage: null,
        };
  return {
    catalog: entries.map((entry) => ({
      entryKey: entry.entryKey,
      projectSlug: entry.projectSlug,
      projectTitle: entry.projectTitle,
      domain: entry.domain,
      entryKind: entry.kind,
      entryLabel: entry.label,
      href: entry.href,
    })),
    latestRun,
    activeRun: active
      ? {
          id: activeRunId,
          status: "running" as const,
          triggeredBy: "manual" as const,
          targetCount: entries.length,
          attemptedCount: activeAttemptedCount,
          availableCount: activeAttemptedResults.filter((result) => result.status === "available")
            .length,
          unavailableCount: activeAttemptedResults.filter(
            (result) => result.status === "unavailable"
          ).length,
          startedAt: activeStartedAt ?? Date.now(),
          finishedAt: null,
          durationMs: null,
          errorMessage: null,
        }
      : null,
    summary: {
      total: currentResults.length,
      available: currentResults.filter(
        (result) => result.status === "available" && result.freshness !== "stale"
      ).length,
      unavailable: currentResults.filter((result) => result.status === "unavailable").length,
      unknown: currentResults.filter((result) => result.status === "unknown").length,
      stale: currentResults.filter((result) => result.freshness === "stale").length,
    },
    results: currentResults,
  };
}

function projectStatusHistory(): ProjectStatusHistoryResponse {
  const overview = projectStatusOverview();
  return {
    runs: [
      ...(overview.activeRun ? [{ ...overview.activeRun, results: overview.results }] : []),
      ...(overview.latestRun
        ? [
            { ...overview.latestRun, results: overview.results },
            {
              ...overview.latestRun,
              id: "demo-project-status-run-previous",
              triggeredBy: "manual" as const,
              status: "partial" as const,
              startedAt: now - 8 * 60 * 60 * 1000,
              finishedAt: now - 8 * 60 * 60 * 1000 + 120_000,
              durationMs: 120_000,
              attemptedCount: 39,
              results: overview.results.map((result) => ({
                ...result,
                runId: "demo-project-status-run-previous",
              })),
            },
          ]
        : []),
    ],
  };
}

function jobRuns(): JobRun[] {
  return [
    {
      id: "run-1",
      jobKey: "content-sync",
      jobName: "内容同步",
      status: "success",
      triggeredBy: "scheduler",
      attempt: 1,
      startedAt: now - 3_600_000,
      finishedAt: now - 3_540_000,
      logPath: "/tmp/demo.log",
      logDeleted: false,
      errorMessage: null,
    },
  ];
}

function createPat(
  id: string,
  label: string,
  createdAt: number,
  revokedAt: number | null
): PersonalAccessTokenListRow {
  return {
    token: {
      id,
      userId: "demo-user",
      label,
      scopes: ["content.read_public"],
      createdAt,
      updatedAt: createdAt,
      revokedAt,
      lastUsedAt: revokedAt ? null : now - 600_000,
    },
    user: {
      id: "demo-user",
      email: "author@example.com",
      name: "Ivan",
      createdAt: now - 30 * 86_400_000,
    },
  };
}

function createPatFromBody(body: Record<string, unknown>) {
  const row = createPat(
    `pat-${pats.length + 1}`,
    String(body.label ?? "Demo token"),
    Date.now(),
    null
  );
  if (Array.isArray(body.scopes)) {
    row.token.scopes = body.scopes.filter(
      (scope): scope is PersonalAccessTokenListRow["token"]["scopes"][number] =>
        typeof scope === "string"
    );
  }
  pats = [row, ...pats];
  return { token: "blog_demo_pat_once_visible_token", record: row.token };
}

function patScopeValidationError(body: Record<string, unknown>) {
  if (body.scopes === undefined) return null;
  if (!Array.isArray(body.scopes)) {
    return json(
      { error: { code: "BAD_REQUEST", message: "Personal access token scopes must be an array" } },
      400
    );
  }
  const scopes: string[] = [];
  for (const scope of body.scopes) {
    if (!isPatScope(scope)) {
      return json({ error: { code: "BAD_REQUEST", message: "Unknown tool capability" } }, 400);
    }
    scopes.push(scope);
  }
  if (missingPatScopePrerequisites(scopes).length === 0) return null;
  return json({ error: { code: "BAD_REQUEST", message: "所选权限缺少前置权限" } }, 400);
}

function llmModels() {
  return [
    { id: "openai/gpt-4.1-mini", name: "GPT-4.1 mini", provider: "OpenAI", capabilities: ["chat"] },
    {
      id: "anthropic/claude-3.5-haiku",
      name: "Claude 3.5 Haiku",
      provider: "Anthropic",
      capabilities: ["chat"],
    },
    {
      id: "text-embedding-3-small",
      name: "text-embedding-3-small",
      provider: "OpenAI",
      capabilities: ["embedding"],
    },
    {
      id: "cohere/rerank-3.5",
      name: "Rerank 3.5",
      provider: "Cohere",
      capabilities: ["rerank"],
    },
  ];
}
