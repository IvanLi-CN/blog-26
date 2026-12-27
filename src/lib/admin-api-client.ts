import type { PatScope } from "@/lib/pat-scope-rules";
import type {
  ContentRevisionActorKind,
  ContentRevisionChangeKind,
  ContentRevisionDayActivity,
  ContentRevisionDetail,
  ContentRevisionDomain,
  ContentRevisionListItem,
} from "@/server/services/content-revision-service";
import type { UnifiedContentSyncStatus } from "@/server/services/content-sync-status";

/** Admin transport shape: revision timestamps are ISO strings, not epoch millis. */
export type ContentHistoryItemDto = Omit<ContentRevisionListItem, "createdAt"> & {
  createdAt: string;
};
export type ContentHistoryDetailDto = Omit<ContentRevisionDetail, "createdAt"> & {
  createdAt: string;
};

export type { UnifiedContentSyncStatus };

export type PlaybookSyncState =
  | "unconfigured"
  | "current"
  | "checking"
  | "stale"
  | "failed"
  | "invalid"
  | "unavailable";

import type {
  AdminLlmCatalogResponse,
  AdminLlmSettingsPayload,
  AdminLlmSettingsTestResponse,
  AdminLlmSettingsUpdateInput,
  LlmTier,
} from "@/lib/llm-settings";
import type { ClippingReading } from "@/lib/memo-clipping";
import type {
  PlaybookMergeChoice,
  PlaybookMergeConflict,
  PlaybookMergeResolution,
} from "@/lib/playbook/merge";
import type { PlaybookSourceProgress } from "@/lib/playbook/source-snapshot";
import type {
  ProjectStatusHistoryResponse,
  ProjectStatusOverviewResponse,
  ProjectStatusTriggerResponse,
} from "@/lib/project-status";
import type {
  PlaybookActionError,
  PlaybookMirrorRetryResult,
  PlaybookObjectDetail,
  PlaybookObjectRef,
  PlaybookObjectSummary,
  PlaybookPreviewView,
  PlaybookPublishResult,
  PlaybookPullActionResult,
  PlaybookResourceView,
  PlaybookStatusResult,
} from "@/server/services/playbook-actions";
import type {
  PlaybookDiffFileText,
  PlaybookDiffItem,
  PlaybookDiffResult,
  PlaybookDiffState,
} from "@/server/services/playbook-pull";

export type { PlaybookSourceProgress };

import type { TagGroup } from "@/types/tag-groups";
import type { TagSummary } from "@/types/tags";
import type { AdminOidcSettingsPayload, AdminOidcSettingsUpdateInput } from "./admin-oidc-settings";
import type { LlmModelOption, LlmModelSource } from "./llm-models";
import type { PlaybookObjectKind } from "./playbook/authoring";
import type { PublicMediaCollection } from "./public-media";
import type {
  AdminSearchSettings,
  AiSearchMode,
  SearchPolicy,
  SearchValidationRun,
} from "./search/settings";
import { getWebDemoRequestSignal, isWebDemoAbortError } from "./web-demo-runtime";

export interface AdminUser {
  id: string;
  nickname: string;
  email: string;
  avatarUrl?: string;
}

export interface AdminSession {
  user: AdminUser | null;
  isAdmin: boolean;
}

export interface AdminSiteFeatureSettings {
  revision: number;
  updatedAt: number | null;
  defaults: {
    assistant: { launcher: { enabled: boolean } };
  };
  settings: {
    assistant: {
      serviceEnabled: boolean;
      launcherEnabled: boolean;
    };
  };
  resolved: {
    assistant: {
      serviceEnabled: boolean;
      launcherEnabled: boolean;
      publicLauncherEnabled: boolean;
    };
  };
}

export type {
  PlaybookActionError,
  PlaybookDiffFileText,
  PlaybookDiffItem,
  PlaybookDiffResult,
  PlaybookDiffState,
  PlaybookMergeChoice,
  PlaybookMergeConflict,
  PlaybookMergeResolution,
  PlaybookMirrorRetryResult,
  PlaybookObjectDetail,
  PlaybookObjectKind,
  PlaybookObjectRef,
  PlaybookObjectSummary,
  PlaybookPreviewView,
  PlaybookPublishResult,
  PlaybookPullActionResult,
  PlaybookResourceView,
  PlaybookStatusResult,
};

export interface PlaybookCreateRequest {
  kind: PlaybookObjectKind;
  slug: string;
  frontmatter?: Record<string, unknown>;
  body: string;
  record?: Record<string, unknown>;
  resources?: Array<{ path: string; text?: string; base64?: string }>;
}

export interface PlaybookUpdateRequest {
  baseHash?: string | null;
  baseCommit?: string | null;
  frontmatter?: Record<string, unknown>;
  body?: string;
  record?: Record<string, unknown>;
}

export interface PlaybookPublishRequest {
  objects: Array<{
    kind: PlaybookObjectKind;
    slug: string;
    resolutions?: PlaybookMergeResolution[];
  }>;
}

export type {
  ProjectStatusHistoryResponse,
  ProjectStatusOverviewResponse,
  ProjectStatusTriggerResponse,
};

export interface AdminApiErrorShape {
  error?: {
    code?: string;
    message?: string;
    details?: unknown;
  };
}

export interface AdminValidationIssue {
  code?: string;
  message?: string;
  path?: Array<string | number>;
  minimum?: number;
  inclusive?: boolean;
  origin?: string;
}

export class AdminApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;

  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function describeValidationIssue(issue: AdminValidationIssue): string | null {
  const message = issue.message?.trim();
  if (message) {
    return message;
  }

  const path = Array.isArray(issue.path) ? issue.path.join(".") : "";
  if (path === "body") {
    return "内容不能为空";
  }

  return null;
}

function getFriendlyErrorMessage(data: AdminApiErrorShape, fallback: string) {
  const issues = Array.isArray(data?.error?.details)
    ? (data.error?.details as AdminValidationIssue[])
    : null;

  if (issues?.length) {
    const firstMessage = describeValidationIssue(issues[0]);
    if (firstMessage) {
      return firstMessage;
    }
  }

  return data?.error?.message || fallback;
}

export type Pagination = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export type DashboardStats = {
  posts: { total: number; published: number; draft: number };
  comments: { total: number; approved: number; pending: number };
  users: { total: number };
  activity: { verificationCodes: number };
};

export type ActivityItem = {
  type: "post" | "memo" | "comment" | "reaction" | "user";
  id: string;
  title?: string;
  content?: string;
  createdAt: string | number | null;
  action?: string;
  status?: string;
  timestamp?: number;
};

export type VectorizationStatus = "indexed" | "unindexed" | "outdated";

export interface VectorizationStats {
  indexed: number | null;
  outdated: number | null;
  unindexed: number | null;
  lastIndexedAt: number | string | null;
  model: string;
  dim: number | null;
}

export interface AdminPost {
  id: string;
  slug: string;
  type: string;
  title: string;
  excerpt: string | null;
  body: string;
  publishDate: number;
  updateDate: number | null;
  draft: boolean;
  public: boolean;
  category: string | null;
  tags: string | null;
  author: string | null;
  image: string | null;
  metadata: string | null;
  dataSource: string | null;
  contentHash: string;
  lastModified: number;
  source: string;
  filePath: string;
  vectorizationStatus?: VectorizationStatus;
}

export interface AdminPostsListResponse {
  posts: AdminPost[];
  pagination: Pagination;
}

export interface AdminComment {
  id: string;
  content: string;
  postSlug: string;
  authorName: string;
  authorEmail: string | null;
  authorRole?: "reader" | "admin";
  parentId: string | null;
  status: "pending" | "approved" | "rejected";
  targetType?: "article" | "memo" | "project";
  targetKey?: string;
  readerId?: string | null;
  deletedAt?: number | null;
  deleted?: boolean;
  revision?: number;
  createdAt: number;
}

export interface AdminCommentsListResponse {
  comments: AdminComment[];
  pagination: Pagination;
}

export interface AdminGithubBindingResponse {
  binding: {
    id: string;
    adminUserId: string;
    githubId: string;
    githubLogin: string;
    displayName: string | null;
    avatarUrl: string | null;
    profileUrl: string | null;
    createdAt: number;
    updatedAt: number;
  } | null;
  lastEvent: {
    id: string;
    adminUserId: string;
    githubId: string | null;
    action: "bind" | "unbind";
    result: "success" | "cancelled" | "conflict" | "failure";
    errorCode: string | null;
    createdAt: number;
  } | null;
}

export interface DataSourceInfo {
  name: string;
  type: "local";
  enabled: boolean;
  description?: string;
}

export interface FileItem {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  lastModified?: string | number;
  extension?: string;
  contentKind?: "markdown" | "text" | "unsupported";
  count?: number;
}

export interface FileTreeResponse {
  source: string;
  path: string;
  items: FileItem[];
}

export interface FileReadResponse {
  source: string;
  path: string;
  content: string;
  size?: number;
  contentKind?: "markdown" | "text";
}

export interface FileBatchResult {
  path: string;
  nextPath?: string;
  type: "file" | "directory";
}

export interface FileMoveResponse {
  success: boolean;
  source: string;
  destinationPath: string;
  moved: FileBatchResult[];
}

export interface FileCopyResponse {
  success: boolean;
  source: string;
  destinationPath: string;
  copied: FileBatchResult[];
}

export interface FileDeleteResponse {
  success: boolean;
  source: string;
  deleted: FileBatchResult[];
}

export interface ContentSyncSourceStatus {
  name: string;
  type: string;
  priority: number;
  enabled: boolean;
  online: boolean;
  totalItems: number;
  lastSync?: number;
  error?: string;
  metadata?: unknown;
}

export interface PlaybookContentSyncStatus {
  name: "playbook";
  type: "playbook";
  adopted: boolean;
  current: {
    edition: string;
    sourceReleaseId: string;
    sourceTag: string;
    generatedAt: string;
  } | null;
  previous: {
    edition: string;
    sourceReleaseId: string;
    sourceTag: string;
    generatedAt: string;
  } | null;
  lexical: { status: string; count: number };
  semantic: {
    model: string;
    total: number;
    ready: number;
    pending: number;
    failed: number;
    lastError?: string;
  };
  history: Array<{
    id: string;
    status: string;
    operation: string;
    message: string;
    data: unknown;
    createdAt: number;
  }>;
  editions: Array<{
    edition: string;
    sourceReleaseId: string;
    sourceTag: string;
    generatedAt: string;
  }>;
}

export interface ContentSyncTriggerResponse {
  success?: boolean;
  queued?: boolean;
  taskId?: string | null;
  status?: UnifiedContentSyncStatus | null;
  message?: string;
  [key: string]: unknown;
}

export interface SyncProgress {
  status: string;
  progress: number;
  currentStep: string;
  processedItems: number;
  totalItems: number;
  startTime: number;
  estimatedTimeRemaining?: number;
  error?: string;
}

export interface SyncLog {
  id: string;
  sourceType: string;
  sourceName: string;
  operation: string;
  status: string;
  message: string;
  filePath?: string | null;
  data?: unknown;
  createdAt: number;
}

export interface SyncHistoryEntry {
  success: boolean;
  startTime: number;
  endTime: number;
  duration: number;
  sources: string[];
  stats: Record<string, unknown>;
  errorCount: number;
}

export interface JobOverview {
  key: string;
  name: string;
  scheduleText: string;
  lastRunAt: number | null;
  nextRunAt: number | null;
  running: boolean;
}

export interface JobRun {
  id: string;
  jobKey: string;
  jobName: string;
  status: "running" | "success" | "error";
  triggeredBy: "scheduler" | "manual";
  attempt: number;
  startedAt: number;
  finishedAt: number | null;
  logPath: string;
  logDeleted: boolean;
  errorMessage: string | null;
}

export type AdminUsageRange = "today" | "7d" | "30d" | "90d" | "365d" | "custom";
export type AdminUsageGroupBy = "user" | "feature" | "model";
export type AdminUsageStatus = "success" | "failure" | "cancelled" | "missing" | "incomplete";

export interface AdminUsageMetric {
  callCount: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  estimatedCallCount: number;
  incompleteCallCount: number;
  successCallCount: number;
  failureCallCount: number;
  cancelledCallCount: number;
  actualCallCount: number;
  missingCallCount: number;
}

export interface AdminUsageRetention {
  detailRetentionDays: number;
  detailAvailableFrom: string;
  rangeCoverage: "detail" | "mixed" | "summary";
  resultFilterCoverage: "detail" | "mixed" | "summary";
}

export interface AdminUsageDetail {
  id: string;
  day: string;
  occurredAt: number;
  frontendUserId: string | null;
  feature: string;
  provider: string | null;
  model: string | null;
  status: AdminUsageStatus;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  estimated: boolean;
  usageComplete: boolean;
}

export interface AdminAiUsageOverview {
  timezone: string;
  range: { preset: AdminUsageRange; from: string; to: string; startAt: number; endAt: number };
  metric: AdminUsageMetric;
  trend: Array<AdminUsageMetric & { day: string }>;
  groups: Array<
    AdminUsageMetric & {
      key: string;
      label: string;
      frontendUserId: string | null;
      feature: string | null;
      model: string | null;
    }
  >;
  details: AdminUsageDetail[];
  detailTotal: number;
  detailsTruncated: boolean;
  facets: { users: Array<{ id: string; label: string }>; features: string[]; models: string[] };
  retention: AdminUsageRetention;
}

export interface AdminDashboardAiUsage {
  timezone: string;
  range: { from: string; to: string };
  metric: AdminUsageMetric;
  trend: Array<AdminUsageMetric & { day: string }>;
}

export interface AdminUsageUser {
  id: string;
  displayName: string;
  email: string | null;
  avatarUrl: string;
  profileUrl: string | null;
  isAdmin: boolean;
  identityProviders: string[];
  usage: {
    hour: AdminUsageMetric;
    week: AdminUsageMetric;
    allTime: AdminUsageMetric;
  };
  quota: {
    policy: {
      tokenHourlyLimit: number;
      tokenWeeklyLimit: number;
      questionHourlyLimit: number;
      questionWeeklyLimit: number;
      maxConversations: number;
      timezone: string;
    };
    cycleId: string;
    cycleStartAt: number;
    tokenHour: number;
    tokenWeek: number;
    questionHour: number;
    questionWeek: number;
  };
  quotaStatus: "unlimited" | "available" | "exhausted";
}

export interface AdminUsersResponse {
  users: AdminUsageUser[];
  total: number;
  policy: {
    id: string;
    scope: "global";
    tokenHourlyLimit: number;
    tokenWeeklyLimit: number;
    questionHourlyLimit: number;
    questionWeeklyLimit: number;
    maxConversations: number;
    retentionMs: number;
    timezone: string;
    createdAt: number;
    updatedAt: number;
  };
}

export type PersonalAccessTokenScope = PatScope;

export interface PersonalAccessTokenListRow {
  token: {
    id: string;
    userId: string;
    label: string | null;
    scopes: PersonalAccessTokenScope[];
    createdAt: number;
    updatedAt: number;
    revokedAt: number | null;
    lastUsedAt: number | null;
  };
  user: {
    id: string;
    email: string;
    name: string | null;
    createdAt: number;
  };
}

export interface TagsOverviewResponse {
  groups: TagGroup[];
  tagSummaries: TagSummary[];
  tagIcons: Record<string, string | null>;
  categoryIcons: Record<string, string | null>;
  initialModel: string | null;
}

export interface LlmModelsResponse {
  source: LlmModelSource;
  models: LlmModelOption[];
}

export interface TagIconOverviewGroup {
  key: string;
  title: string;
  tags: Array<{ name: string; lastSegment: string; count: number }>;
}

export interface DormantTagEnhancement {
  id: string;
  icon: string | null;
  description: string;
  categoryKey: string | null;
  categoryTitle: string | null;
}

export interface TagDescriptionsResponse {
  descriptions: Record<string, string>;
  dormant: DormantTagEnhancement[];
}

export interface TagIconsOverviewResponse {
  groups: TagIconOverviewGroup[];
  iconsMap: Record<string, string | null>;
  categoryIcons: Record<string, string | null>;
}

export interface AdminPreviewPost {
  kind: "post";
  id: string;
  slug: string;
  title: string;
  body: string;
  excerpt?: string | null;
  tags?: string[];
  category?: string | null;
  author?: string | null;
  publishDate?: string | number | null;
  updateDate?: string | number | null;
  image?: string | null;
  media?: PublicMediaCollection | null;
  draft?: boolean;
  public?: boolean;
  filePath?: string | null;
  source?: string | null;
  metadata?: unknown;
}

export interface AdminPreviewMemo {
  kind: "memo";
  id: string;
  slug: string;
  title: string;
  content: string;
  excerpt?: string | null;
  isPublic: boolean;
  tags?: string[];
  attachments?: Array<{ filename?: string; path: string; isImage?: boolean }>;
  image?: string | null;
  media?: PublicMediaCollection | null;
  filePath?: string | null;
  source?: string | null;
  createdAt: string;
  publishedAt?: string;
  updatedAt: string;
  clipping?: ClippingReading;
  authoredContent?: string;
  authoredTitle?: string;
}

async function fetchAdminResponse(
  path: string,
  init: RequestInit | undefined,
  accept: string
): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has("accept")) {
    headers.set("accept", accept);
  }
  if (init?.body && !headers.has("content-type") && !(init.body instanceof FormData)) {
    headers.set("content-type", "application/json");
  }
  let response: Response;
  try {
    const requestSignal = combineAbortSignals(init?.signal, getWebDemoRequestSignal());
    response = await fetch(path, {
      credentials: "same-origin",
      ...init,
      headers,
      ...(requestSignal ? { signal: requestSignal } : {}),
    });
  } catch (error) {
    if (isWebDemoAbortError(error)) throw error;
    throw new AdminApiError(
      "网络请求失败，请检查连接后重试",
      0,
      "NETWORK_ERROR",
      error instanceof Error ? { name: error.name } : undefined
    );
  }
  return response;
}

function parseAdminJson<T>(response: Response, text: string): T {
  let data = {} as T & AdminApiErrorShape;
  if (text) {
    try {
      data = JSON.parse(text) as T & AdminApiErrorShape;
    } catch {
      throw new AdminApiError(
        response.ok ? "服务器返回了无法解析的响应" : "服务器返回了异常响应，请稍后重试",
        response.status,
        "INVALID_JSON_RESPONSE"
      );
    }
  }

  if (!response.ok) {
    const message = getFriendlyErrorMessage(data, response.statusText || "请求失败");
    throw new AdminApiError(message, response.status, data?.error?.code, data?.error?.details);
  }

  return data as T;
}

async function adminRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetchAdminResponse(path, init, "application/json");
  return parseAdminJson<T>(response, await response.text());
}

function parseSseBlock(block: string): { event: string; data: unknown } | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice("event:".length).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trimStart());
  }
  if (dataLines.length === 0) return null;
  try {
    return { event, data: JSON.parse(dataLines.join("\n")) as unknown };
  } catch {
    return null;
  }
}

function parseProgressEvent(data: unknown): PlaybookSourceProgress | null {
  if (!data || typeof data !== "object" || !("phase" in data)) return null;
  if (typeof data.phase !== "string") return null;
  if (
    data.phase === "revision" ||
    data.phase === "tree" ||
    data.phase === "validate" ||
    data.phase === "project" ||
    data.phase === "switch"
  )
    return { phase: data.phase };
  if (data.phase !== "files" && data.phase !== "parse") return null;
  if (!("done" in data) || !("total" in data)) return null;
  if (typeof data.done !== "number" || typeof data.total !== "number") return null;
  return { phase: data.phase, done: data.done, total: data.total };
}

async function readAdminEventStream<T>(
  response: Response,
  onProgress?: (progress: PlaybookSourceProgress) => void
): Promise<T> {
  if (!response.body)
    throw new AdminApiError("流式响应不可读，请重试", response.status, "INVALID_STREAM");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const block = parseSseBlock(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf("\n\n");
        if (!block) continue;
        if (block.event === "progress") {
          const progress = parseProgressEvent(block.data);
          if (progress) onProgress?.(progress);
          continue;
        }
        if (block.event === "result") return block.data as T;
        if (block.event === "error") {
          // The error envelope is the same JSON body a non-streaming response would return.
          const shape = (
            block.data && typeof block.data === "object" ? block.data : {}
          ) as AdminApiErrorShape;
          throw new AdminApiError(
            getFriendlyErrorMessage(shape, "请求失败"),
            response.status,
            shape.error?.code,
            shape.error?.details
          );
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  throw new AdminApiError("流式响应在结果前结束，请重试", response.status, "STREAM_INCOMPLETE");
}

/** Playbook reads stream progress; servers that answer plain JSON still work unchanged. */
async function adminPlaybookRequest<T>(
  path: string,
  init: RequestInit | undefined,
  onProgress?: (progress: PlaybookSourceProgress) => void
): Promise<T> {
  const response = await fetchAdminResponse(path, init, "text/event-stream");
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream"))
    return readAdminEventStream<T>(response, onProgress);
  return parseAdminJson<T>(response, await response.text());
}

function combineAbortSignals(...signals: Array<AbortSignal | null | undefined>) {
  const activeSignals = signals.filter((signal): signal is AbortSignal => Boolean(signal));
  if (activeSignals.length <= 1) return activeSignals[0];
  if (typeof AbortSignal !== "undefined" && "any" in AbortSignal) {
    return (
      AbortSignal as typeof AbortSignal & { any: (signals: AbortSignal[]) => AbortSignal }
    ).any(activeSignals);
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const signal of activeSignals) {
    if (signal.aborted) {
      abort();
      break;
    }
    signal.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
}

function buildSearch(params: Record<string, string | number | boolean | undefined | null>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export interface ContentRepoSyncItem {
  path: string;
  /** Content library id; null for repository-only paths. */
  contentId: string | null;
  kind: "post" | "memo";
  state: "synced" | "to-push" | "to-pull" | "remote-new" | "remote-deleted" | "merge-conflict";
  localHash: string | null;
  baselineHash: string | null;
  remoteSha: string | null;
  baselineSha: string | null;
  changedMedia: string[];
  missingMedia: string[];
}

export interface ContentRepoCheckPayload {
  status: "checked" | "unconfigured" | "failed";
  repository: string | null;
  ref: string | null;
  commit?: string;
  items?: ContentRepoSyncItem[];
  counts?: Record<string, number>;
  playbookDiff?: PlaybookDiffResult;
  message?: string;
}

export interface ContentRepoStatusPayload {
  configured: boolean;
  repository: string | null;
  ref: string | null;
  baselines: number;
  message?: string;
}

export interface ContentRepoDiffPayload {
  status: "ready" | "unavailable" | "unconfigured" | "failed";
  path: string;
  state?: string;
  baseText?: string | null;
  localText?: string | null;
  remoteText?: string | null;
  mergedText?: string | null;
  conflictingFields?: string[];
  bodyConflicts?: number;
  fileConflicts?: number;
  regions?: (
    | { kind: "stable"; text: string }
    | {
        kind: "conflict";
        base: string;
        local: string;
        remote: string;
        field?: string | null;
        format?: "json";
      }
  )[];
  message?: string;
}

export type ContentTaskOperation = "push" | "pull" | "merge";

export interface ContentTaskSummary {
  id: string;
  kind: string;
  source: string;
  operation: ContentTaskOperation | null;
  origin: string;
  status: string;
  phase: string;
  total: number;
  processed: number;
  failed: number;
  skipped: number;
  blocked: number;
  conflicts: number;
  mediaTotal: number;
  mediaProcessed: number;
  mediaFailed: number;
  currentPath: string | null;
  percent: number | null;
  startedAt: number;
  finishedAt: number | null;
  cancelRequested: boolean;
  error: string | null;
}

export type ContentTaskItemStatus =
  | "pending"
  | "running"
  | "uploaded"
  | "success"
  | "unchanged"
  | "skipped"
  | "blocked"
  | "conflict"
  | "failed";

export interface ContentTaskItem {
  path: string;
  contentId: string | null;
  kind: string | null;
  status: ContentTaskItemStatus;
  reason: string | null;
  error: string | null;
  mediaTotal: number;
  mediaProcessed: number;
  mediaFailed: number;
  retryable: boolean;
  updatedAt: number;
}

export interface ContentTaskProgress {
  task: ContentTaskSummary;
  items: ContentTaskItem[];
  result: unknown;
}

export interface ContentRepoStartResult {
  status: "started" | "busy" | "unconfigured" | "failed";
  taskId?: string;
  operation: ContentTaskOperation;
  message?: string;
}

export interface ContentRepoActionPayload {
  status: string;
  repository?: string | null;
  ref?: string | null;
  commit?: string;
  merged?: string[];
  paths?: string[];
  conflicts?: { path: string; fields: string[]; bodyConflicts: number }[];
  skipped?: { path: string; reason: string }[];
  message?: string;
}

export const adminApi = {
  getContentRepoStatus: () =>
    adminRequest<ContentRepoStatusPayload>("/api/admin/content-repo/status"),
  checkContentRepo: () => adminRequest<ContentRepoCheckPayload>("/api/admin/content-repo/check"),
  getContentRepoMedia: (path: string) =>
    adminRequest<{
      status: "ready" | "unconfigured" | "failed";
      path: string;
      items?: {
        path: string;
        mime: string;
        localSha: string | null;
        remoteSha: string | null;
        changed: boolean;
        missing: boolean;
      }[];
      message?: string;
    }>(`/api/admin/content-repo/media?path=${encodeURIComponent(path)}`),
  adoptRemoteMedia: (input: { path: string; media: string }) =>
    adminRequest<{ status: string; path: string; mediaPath?: string; message?: string }>(
      "/api/admin/content-repo/media/adopt",
      { method: "POST", body: JSON.stringify(input) }
    ),
  resolveContentRepo: (input: { path: string; text: string }) =>
    adminRequest<{
      status: string;
      path: string;
      contentId?: string;
      contentHash?: string;
      message?: string;
    }>("/api/admin/content-repo/resolve", { method: "POST", body: JSON.stringify(input) }),
  getContentRepoDiff: (path: string) =>
    adminRequest<ContentRepoDiffPayload>(
      `/api/admin/content-repo/diff?path=${encodeURIComponent(path)}`
    ),
  pullContentRepo: (input: { ids?: string[] } = {}) =>
    adminRequest<ContentRepoStartResult>("/api/admin/content-repo/pull", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  pushContentRepo: (input: { ids?: string[]; all?: boolean } = {}) =>
    adminRequest<ContentRepoStartResult>("/api/admin/content-repo/push", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  mergeContentRepo: (input: { ids?: string[] } = {}) =>
    adminRequest<ContentRepoStartResult>("/api/admin/content-repo/merge", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  getContentTaskProgress: (taskId: string) =>
    adminRequest<ContentTaskProgress>(
      `/api/admin/content-repo/tasks/${encodeURIComponent(taskId)}/progress`
    ),
  retryContentRepoTask: (taskId: string) =>
    adminRequest<ContentRepoStartResult>(
      `/api/admin/content-repo/tasks/${encodeURIComponent(taskId)}/retry`,
      { method: "POST" }
    ),
  acceptRemoteContent: (input: { paths?: string[] } = {}) =>
    adminRequest<ContentRepoActionPayload>("/api/admin/content-repo/accept-remote", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  removeRemoteDeletedContent: (input: { paths?: string[] } = {}) =>
    adminRequest<ContentRepoActionPayload>("/api/admin/content-repo/remove-remote-deleted", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  session: () => adminRequest<AdminSession>("/api/admin/session"),
  listPlaybookObjects: (
    params: { kind?: PlaybookObjectKind } = {},
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<{ objects: PlaybookObjectSummary[] }>(
      `/api/admin/playbook/objects${buildSearch(params)}`,
      undefined,
      onProgress
    ),
  getPlaybookObject: (
    kind: PlaybookObjectKind,
    slug: string,
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookObjectDetail>(
      `/api/admin/playbook/objects/${kind}/${encodeURIComponent(slug)}`,
      undefined,
      onProgress
    ),
  createPlaybookObject: (
    input: PlaybookCreateRequest,
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookObjectSummary>(
      "/api/admin/playbook/objects",
      { method: "POST", body: JSON.stringify(input) },
      onProgress
    ),
  updatePlaybookObject: (
    kind: PlaybookObjectKind,
    slug: string,
    input: PlaybookUpdateRequest,
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookObjectSummary>(
      `/api/admin/playbook/objects/${kind}/${encodeURIComponent(slug)}`,
      { method: "PATCH", body: JSON.stringify(input) },
      onProgress
    ),
  deletePlaybookObject: (
    kind: PlaybookObjectKind,
    slug: string,
    input: Pick<PlaybookObjectRef, "baseHash" | "baseCommit"> = {},
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookObjectSummary>(
      `/api/admin/playbook/objects/${kind}/${encodeURIComponent(slug)}`,
      { method: "DELETE", body: JSON.stringify(input) },
      onProgress
    ),
  movePlaybookObject: (
    kind: PlaybookObjectKind,
    slug: string,
    input: Pick<PlaybookObjectRef, "baseHash" | "baseCommit"> & { toSlug: string },
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookObjectSummary>(
      `/api/admin/playbook/objects/${kind}/${encodeURIComponent(slug)}/move`,
      { method: "POST", body: JSON.stringify(input) },
      onProgress
    ),
  previewPlaybookObject: (
    kind: PlaybookObjectKind,
    slug: string,
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookPreviewView>(
      `/api/admin/playbook/objects/${kind}/${encodeURIComponent(slug)}/preview`,
      undefined,
      onProgress
    ),
  listPlaybookResources: (
    kind: PlaybookObjectKind,
    slug: string,
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<{ key: string; resources: PlaybookResourceView[] }>(
      `/api/admin/playbook/objects/${kind}/${encodeURIComponent(slug)}/resources`,
      undefined,
      onProgress
    ),
  readPlaybookResource: (
    kind: PlaybookObjectKind,
    slug: string,
    path: string,
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookResourceView>(
      `/api/admin/playbook/objects/${kind}/${encodeURIComponent(slug)}/resources${buildSearch({ path })}`,
      undefined,
      onProgress
    ),
  writePlaybookResource: (
    kind: PlaybookObjectKind,
    slug: string,
    input: {
      path: string;
      text?: string;
      base64?: string;
      baseHash?: string | null;
      baseCommit?: string | null;
    },
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookResourceView>(
      `/api/admin/playbook/objects/${kind}/${encodeURIComponent(slug)}/resources`,
      { method: "PUT", body: JSON.stringify(input) },
      onProgress
    ),
  deletePlaybookResource: (
    kind: PlaybookObjectKind,
    slug: string,
    input: { path: string; baseHash?: string | null; baseCommit?: string | null },
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<{ key: string; path: string }>(
      `/api/admin/playbook/objects/${kind}/${encodeURIComponent(slug)}/resources`,
      { method: "DELETE", body: JSON.stringify(input) },
      onProgress
    ),
  publishPlaybook: (
    input: PlaybookPublishRequest,
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookPublishResult>(
      "/api/admin/playbook/publish",
      { method: "POST", body: JSON.stringify(input) },
      onProgress
    ),
  pullPlaybook: (
    input: {
      objects?: Array<{
        kind: PlaybookObjectKind;
        slug: string;
        resolutions?: PlaybookMergeResolution[];
      }>;
    } = {},
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookPullActionResult>(
      "/api/admin/playbook/pull",
      { method: "POST", body: JSON.stringify(input) },
      onProgress
    ),
  getPlaybookDiff: (onProgress?: (progress: PlaybookSourceProgress) => void) =>
    adminPlaybookRequest<PlaybookDiffResult>("/api/admin/playbook/diff", undefined, onProgress),
  retryPlaybookMirror: (
    input: { batchId?: string; limit?: number } = {},
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookMirrorRetryResult>(
      "/api/admin/playbook/mirror/retry",
      { method: "POST", body: JSON.stringify(input) },
      onProgress
    ),
  getPlaybookAuthoringStatus: (
    params: { batchId?: string; kind?: PlaybookObjectKind; slug?: string; limit?: number } = {},
    onProgress?: (progress: PlaybookSourceProgress) => void
  ) =>
    adminPlaybookRequest<PlaybookStatusResult>(
      `/api/admin/playbook/status${buildSearch(params)}`,
      undefined,
      onProgress
    ),
  previewPost: (slug: string) =>
    adminRequest<AdminPreviewPost>(`/api/admin/preview/posts/${encodeURIComponent(slug)}`),
  previewMemo: (slug: string) =>
    adminRequest<AdminPreviewMemo>(`/api/admin/preview/memos/${encodeURIComponent(slug)}`),
  dashboardStats: () => adminRequest<DashboardStats>("/api/admin/dashboard/stats"),
  dashboardRecentActivity: (limit = 10) =>
    adminRequest<ActivityItem[]>(`/api/admin/dashboard/recent-activity${buildSearch({ limit })}`),
  dashboardAiUsage: () => adminRequest<AdminDashboardAiUsage>("/api/admin/dashboard/ai-usage"),
  listUsers: (search?: string) =>
    adminRequest<AdminUsersResponse>(`/api/admin/users${buildSearch({ search })}`),
  resetUserQuota: (userId: string) =>
    adminRequest<{
      success: boolean;
      resetAt: number;
      quota: AdminUsersResponse["users"][number]["quota"];
    }>(`/api/admin/users/${encodeURIComponent(userId)}/quota-reset`, { method: "POST" }),
  getAiUsage: (
    params: {
      range?: AdminUsageRange;
      from?: string;
      to?: string;
      groupBy?: AdminUsageGroupBy;
      user?: string;
      feature?: string;
      model?: string;
      status?: AdminUsageStatus;
    } = {}
  ) => adminRequest<AdminAiUsageOverview>(`/api/admin/ai-usage${buildSearch(params)}`),
  getAiUsagePolicy: () => adminRequest<AdminUsersResponse["policy"]>("/api/admin/ai-usage/policy"),
  updateAiUsagePolicy: (input: {
    tokenHourlyLimit: number;
    tokenWeeklyLimit: number;
    questionHourlyLimit: number;
    questionWeeklyLimit: number;
    maxConversations: number;
    retentionMs: number;
    timezone: string;
  }) =>
    adminRequest<AdminUsersResponse["policy"]>("/api/admin/ai-usage/policy", {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  getAdminOidcSettings: () => adminRequest<AdminOidcSettingsPayload>("/api/admin/oidc-settings"),
  updateAdminOidcSettings: (input: AdminOidcSettingsUpdateInput) =>
    adminRequest<AdminOidcSettingsPayload>("/api/admin/oidc-settings", {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  resetAdminOidcSettings: (expectedRevision: number) =>
    adminRequest<AdminOidcSettingsPayload>(
      `/api/admin/oidc-settings?expectedRevision=${encodeURIComponent(String(expectedRevision))}`,
      { method: "DELETE" }
    ),
  getSiteFeatureSettings: () => adminRequest<AdminSiteFeatureSettings>("/api/admin/site-features"),
  updateSiteFeatureSettings: (input: {
    expectedRevision: number;
    assistant: {
      serviceEnabled: boolean;
      launcherEnabled: boolean;
    };
  }) =>
    adminRequest<AdminSiteFeatureSettings>("/api/admin/site-features", {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  listPosts: (params: {
    page?: number;
    limit?: number;
    search?: string;
    status?: "all" | "published" | "draft";
    sortBy?: "publishDate" | "updateDate" | "title";
    sortOrder?: "asc" | "desc";
  }) => adminRequest<AdminPostsListResponse>(`/api/admin/posts${buildSearch(params)}`),
  getPost: (id: string) => adminRequest<AdminPost>(`/api/admin/posts/${encodeURIComponent(id)}`),
  getPostBySlug: (slug: string) =>
    adminRequest<AdminPost>(`/api/admin/posts/by-slug/${encodeURIComponent(slug)}`),
  createPost: (input: Record<string, unknown>) =>
    adminRequest<{ success: boolean; message: string; post: AdminPost }>("/api/admin/posts", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updatePost: (id: string, input: Record<string, unknown>) =>
    adminRequest<{ success: boolean; message: string }>(
      `/api/admin/posts/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      }
    ),
  deletePost: (id: string) =>
    adminRequest<{ success: boolean; message: string }>(
      `/api/admin/posts/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
      }
    ),
  batchUpdatePosts: (input: { ids: string[]; action: "publish" | "unpublish" | "delete" }) =>
    adminRequest<{ success: boolean; message: string; affectedCount: number }>(
      "/api/admin/posts/batch",
      {
        method: "POST",
        body: JSON.stringify(input),
      }
    ),
  vectorizePostBySlug: (slug: string) =>
    adminRequest<unknown>("/api/admin/posts/vectorize", {
      method: "POST",
      body: JSON.stringify({ slug }),
    }),
  listComments: (params: {
    page?: number;
    limit?: number;
    search?: string;
    status?: "all" | "approved" | "pending" | "rejected" | "deleted";
    targetType?: "article" | "memo" | "project";
    sortBy?: "createdAt" | "authorName";
    sortOrder?: "asc" | "desc";
  }) => adminRequest<AdminCommentsListResponse>(`/api/admin/comments${buildSearch(params)}`),
  getGithubBinding: () => adminRequest<AdminGithubBindingResponse>("/api/admin/github-binding"),
  simulateGithubBinding: () =>
    adminRequest<{ success: boolean; message: string }>("/api/admin/github-binding/simulate", {
      method: "POST",
    }),
  unbindGithubBinding: () =>
    adminRequest<{ success: boolean; message: string }>("/api/admin/github-binding/unbind", {
      method: "POST",
    }),
  updateComment: (id: string, input: Record<string, unknown>) =>
    adminRequest<{ success: boolean; message: string }>(
      `/api/admin/comments/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      }
    ),
  deleteComment: (id: string, expectedRevision?: number) =>
    adminRequest<{ success: boolean; message: string }>(
      `/api/admin/comments/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        body: JSON.stringify({ expectedRevision }),
      }
    ),
  batchUpdateComments: (input: {
    ids: string[];
    action: "approve" | "reject" | "pending" | "delete" | "restore";
    expectedRevisions?: Record<string, number>;
  }) =>
    adminRequest<{
      success: boolean;
      message?: string;
      results?: Array<{ id: string; result: string }>;
    }>("/api/admin/comments/batch", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  getContentSyncSystemConfig: () =>
    adminRequest<Record<string, unknown>>("/api/admin/content-sync/system-config"),
  getContentSyncStatus: (
    params: {
      source?: "all" | "blog" | "playbook";
      type?: "all" | "post" | "memo" | "clipping" | "topic" | "experience" | "policy";
      edition?: "current" | "previous";
    } = {}
  ) =>
    adminRequest<UnifiedContentSyncStatus>(`/api/admin/content-sync/status${buildSearch(params)}`),
  triggerRagIndex: (source: "all" | "blog" | "playbook", mode: "repair" | "rebuild") =>
    adminRequest<{
      taskIds: string[];
      results: { source: string; taskId?: string; error?: string }[];
    }>("/api/admin/content-sync/rag/trigger", {
      method: "POST",
      body: JSON.stringify({ source, mode }),
    }),
  cancelContentTask: (taskId: string) =>
    adminRequest(`/api/admin/content-sync/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: "POST",
    }),
  getContentSyncTasks: (
    params: {
      source?: "all" | "local" | "playbook" | "content-repo";
      kind?: "sync" | "rag";
      offset?: number;
      limit?: number;
    } = {}
  ) =>
    adminRequest<{ items: ContentTaskSummary[]; total: number }>(
      `/api/admin/content-sync/tasks${buildSearch(params)}`
    ),
  getContentSyncManagerStats: () =>
    adminRequest<Record<string, unknown>>("/api/admin/content-sync/manager-stats"),
  getContentSyncContentStats: () =>
    adminRequest<Record<string, unknown>>("/api/admin/content-sync/content-stats"),
  getContentSyncSourcesStatus: () =>
    adminRequest<ContentSyncSourceStatus[]>("/api/admin/content-sync/sources-status"),
  getContentSyncProgress: () =>
    adminRequest<SyncProgress | null>("/api/admin/content-sync/progress"),
  getContentSyncLogs: (params: { limit?: number; offset?: number }) =>
    adminRequest<SyncLog[]>(`/api/admin/content-sync/logs${buildSearch(params)}`),
  getContentSyncHistory: (params: { limit?: number }) =>
    adminRequest<SyncHistoryEntry[]>(`/api/admin/content-sync/history${buildSearch(params)}`),
  getVectorizationStats: () =>
    adminRequest<VectorizationStats>("/api/admin/content-sync/vectorization-stats"),
  triggerContentSync: (input: Record<string, unknown> = {}) =>
    adminRequest<ContentSyncTriggerResponse>("/api/admin/content-sync/trigger", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  triggerPlaybookSync: () =>
    adminRequest<ContentSyncTriggerResponse>("/api/admin/content-sync/playbook/trigger", {
      method: "POST",
    }),
  cancelContentSync: () =>
    adminRequest<{ success: boolean; message: string }>("/api/admin/content-sync/cancel", {
      method: "POST",
    }),
  triggerVectorizeAll: (input: { isFull?: boolean; model?: string; chunking?: boolean } = {}) =>
    adminRequest<Record<string, unknown>>("/api/admin/content-sync/vectorize", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  listJobs: () => adminRequest<JobOverview[]>("/api/admin/jobs"),
  listContentHistory: (
    params: {
      domain?: ContentRevisionDomain;
      changeKind?: ContentRevisionChangeKind;
      slug?: string;
      actorKind?: ContentRevisionActorKind;
      actorId?: string;
      contentKey?: string;
      from?: number;
      to?: number;
      limit?: number;
      cursor?: string;
    } = {}
  ) =>
    adminRequest<{ items: ContentHistoryItemDto[]; nextCursor: string | null }>(
      `/api/admin/content-history${buildSearch(params)}`
    ),
  /** Revisions per local calendar day, so the range picker can mark active days. */
  listContentHistoryDays: (params: {
    from: number;
    to: number;
    domain?: ContentRevisionDomain;
    actorKind?: ContentRevisionActorKind;
    /** The reader's offset east of UTC, so day buckets match its calendar. */
    offsetMinutes?: number;
  }) =>
    adminRequest<{ days: ContentRevisionDayActivity[] }>(
      `/api/admin/content-history/days${buildSearch(params)}`
    ),
  getContentHistoryRevision: (id: string) => {
    const revisionId = id.trim();
    // An empty id would ask the endpoint for a revision that cannot exist.
    if (!revisionId)
      return Promise.reject(new AdminApiError("修订 id 不能为空", 400, "BAD_REQUEST"));
    return adminRequest<ContentHistoryDetailDto>(
      `/api/admin/content-history/get${buildSearch({ id: revisionId })}`
    );
  },
  triggerJob: (key: string) =>
    adminRequest<Record<string, unknown>>("/api/admin/jobs/trigger", {
      method: "POST",
      body: JSON.stringify({ key }),
    }),
  listJobRuns: (params: { key?: string; limit?: number }) =>
    adminRequest<JobRun[]>(`/api/admin/jobs/runs${buildSearch(params)}`),
  getJobRun: (id: string) => adminRequest<JobRun>(`/api/admin/jobs/runs/${encodeURIComponent(id)}`),
  getJobRunLog: (id: string) =>
    adminRequest<{ exists: boolean; content: string }>(
      `/api/admin/jobs/runs/${encodeURIComponent(id)}/log`
    ),
  getProjectStatusOverview: () =>
    adminRequest<ProjectStatusOverviewResponse>("/api/admin/project-status/overview"),
  getProjectStatusHistory: (limit?: number) =>
    adminRequest<ProjectStatusHistoryResponse>(
      `/api/admin/project-status/history${buildSearch({ limit })}`
    ),
  triggerProjectStatusCheck: () =>
    adminRequest<ProjectStatusTriggerResponse>("/api/admin/project-status/trigger", {
      method: "POST",
    }),
  listPersonalAccessTokens: (includeRevoked = false) =>
    adminRequest<PersonalAccessTokenListRow[]>(`/api/admin/pats${buildSearch({ includeRevoked })}`),
  createPersonalAccessToken: (label?: string, scopes?: PersonalAccessTokenScope[]) =>
    adminRequest<{
      token: string;
      record: {
        id: string;
        userId: string;
        label: string | null;
        scopes: PersonalAccessTokenScope[];
      };
    }>("/api/admin/pats", {
      method: "POST",
      body: JSON.stringify({ label, ...(scopes ? { scopes } : {}) }),
    }),
  updatePersonalAccessToken: (tokenId: string, label: string, scopes: PersonalAccessTokenScope[]) =>
    adminRequest<{ record: PersonalAccessTokenListRow["token"] }>(
      `/api/admin/pats/${encodeURIComponent(tokenId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ label, scopes }),
      }
    ),
  revokePersonalAccessToken: (tokenId: string) =>
    adminRequest<{ success: boolean }>(`/api/admin/pats/${encodeURIComponent(tokenId)}/revoke`, {
      method: "POST",
    }),
  getTagsOverview: () => adminRequest<TagsOverviewResponse>("/api/admin/tags/overview"),
  getLlmModels: (source: LlmModelSource = "upstream", tier?: LlmTier) =>
    adminRequest<LlmModelsResponse>(`/api/admin/llm/models${buildSearch({ source, tier })}`),
  organizeTags: (input: Record<string, unknown>) =>
    adminRequest<{
      success: boolean;
      data?: { groups: TagGroup[]; notes?: string; model?: string; summaryTitle?: string };
    }>("/api/admin/tags/organize", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  saveTagGroups: (groups: TagGroup[]) =>
    adminRequest<{ success: boolean }>("/api/admin/tags/organize", {
      method: "PUT",
      body: JSON.stringify({ groups }),
    }),
  getTagIconsOverview: () =>
    adminRequest<TagIconsOverviewResponse>("/api/admin/tag-icons/overview"),
  getTagDescriptions: () => adminRequest<TagDescriptionsResponse>("/api/admin/tags/descriptions"),
  saveTagDescription: (input: { tag: string; description: string }) =>
    adminRequest<{ ok: boolean }>("/api/admin/tags/descriptions", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  removeDormantTagEnhancement: (tag: string) =>
    adminRequest<{ ok: boolean; removed: boolean }>("/api/admin/tags/descriptions", {
      method: "DELETE",
      body: JSON.stringify({ tag }),
    }),
  getSearchSettings: () => adminRequest<AdminSearchSettings>("/api/admin/search-settings"),
  updateSearchSettings: (policy: SearchPolicy) =>
    adminRequest<AdminSearchSettings>("/api/admin/search-settings", {
      method: "PUT",
      body: JSON.stringify(policy),
    }),
  validateSearchSettings: (mode: AiSearchMode) =>
    adminRequest<SearchValidationRun>("/api/admin/search-settings/validate", {
      method: "POST",
      body: JSON.stringify({ mode }),
    }),
  getSearchValidation: (id: string) =>
    adminRequest<SearchValidationRun>(
      `/api/admin/search-settings/validation/${encodeURIComponent(id)}`
    ),
  getLlmSettings: () => adminRequest<AdminLlmSettingsPayload>("/api/admin/llm-settings"),
  updateLlmSettings: (input: AdminLlmSettingsUpdateInput) =>
    adminRequest<AdminLlmSettingsPayload>("/api/admin/llm-settings", {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  getLlmCatalog: (tier?: LlmTier) =>
    adminRequest<AdminLlmCatalogResponse>(
      `/api/admin/llm-settings/catalog${buildSearch({ tier })}`
    ),
  testLlmSettings: (tier: LlmTier, settings: AdminLlmSettingsUpdateInput) =>
    adminRequest<AdminLlmSettingsTestResponse>("/api/admin/llm-settings/test", {
      method: "POST",
      body: JSON.stringify({ tier, settings }),
    }),
  suggestTagIcon: (input: {
    type: "tag" | "category";
    name?: string;
    key?: string;
    title?: string;
  }) =>
    adminRequest<Record<string, unknown>>("/api/admin/tag-icons/suggest", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  assignTagIcon: (input: {
    type: "tag" | "category";
    name?: string;
    key?: string;
    icon?: string;
  }) =>
    adminRequest<Record<string, unknown>>("/api/admin/tag-icons/assign", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  getFileSources: () => adminRequest<DataSourceInfo[]>("/api/admin/files/sources"),
  listDirectory: (source: string, path = "") =>
    adminRequest<FileTreeResponse>(`/api/admin/files/tree${buildSearch({ source, path })}`),
  readFile: (source: string, path: string) =>
    adminRequest<FileReadResponse>(`/api/admin/files/read${buildSearch({ source, path })}`),
  writeFile: (input: { source: string; path: string; content: string }) =>
    adminRequest<{ success: boolean; message: string; path: string }>("/api/admin/files/write", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  renameFile: (input: { source: string; oldPath: string; newName: string }) =>
    adminRequest<{
      success: boolean;
      source: string;
      oldPath: string;
      newName: string;
    }>("/api/admin/files/rename", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  createDirectory: (input: { source: string; path: string }) =>
    adminRequest<{ success: boolean; source: string; path: string }>(
      "/api/admin/files/create-directory",
      {
        method: "POST",
        body: JSON.stringify(input),
      }
    ),
  moveEntries: (input: { source: string; paths: string[]; destinationPath: string }) =>
    adminRequest<FileMoveResponse>("/api/admin/files/move", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  copyEntries: (input: { source: string; paths: string[]; destinationPath: string }) =>
    adminRequest<FileCopyResponse>("/api/admin/files/copy", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  deleteEntries: (input: {
    source: string;
    entries: Array<{ path: string; type: "file" | "directory" }>;
  }) =>
    adminRequest<FileDeleteResponse>("/api/admin/files/delete", {
      method: "POST",
      body: JSON.stringify(input),
    }),
};
