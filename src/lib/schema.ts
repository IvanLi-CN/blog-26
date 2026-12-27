import { relations, sql } from "drizzle-orm";
import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// 适配实际数据库结构
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name"),
  createdAt: integer("created_at").notNull(),
});

export const readers = sqliteTable(
  "readers",
  {
    id: text("id").primaryKey(),
    githubId: text("github_id").notNull(),
    githubLogin: text("github_login").notNull(),
    displayName: text("display_name"),
    avatarUrl: text("avatar_url"),
    profileUrl: text("profile_url"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    githubIdUnique: uniqueIndex("readers_github_id_unique").on(table.githubId),
    loginIndex: index("readers_github_login_idx").on(table.githubLogin),
  })
);

export const readerSessions = sqliteTable(
  "reader_sessions",
  {
    id: text("id").primaryKey(),
    readerId: text("reader_id")
      .notNull()
      .references(() => readers.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    revokedAt: integer("revoked_at"),
  },
  (table) => ({
    tokenUnique: uniqueIndex("reader_sessions_token_unique").on(table.tokenHash),
    readerIndex: index("reader_sessions_reader_idx").on(table.readerId),
    expiryIndex: index("reader_sessions_expiry_idx").on(table.expiresAt),
  })
);

export const readerOAuthAttempts = sqliteTable(
  "reader_oauth_attempts",
  {
    id: text("id").primaryKey(),
    stateHash: text("state_hash").notNull(),
    codeVerifier: text("code_verifier").notNull(),
    returnTo: text("return_to").notNull(),
    purpose: text("purpose", { enum: ["reader_login", "admin_binding"] })
      .notNull()
      .default("reader_login"),
    adminUserId: text("admin_user_id"),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    consumedAt: integer("consumed_at"),
  },
  (table) => ({
    stateUnique: uniqueIndex("reader_oauth_attempts_state_unique").on(table.stateHash),
    expiryIndex: index("reader_oauth_attempts_expiry_idx").on(table.expiresAt),
  })
);

export const adminGithubBindings = sqliteTable(
  "admin_github_bindings",
  {
    id: text("id").primaryKey(),
    adminUserId: text("admin_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    githubId: text("github_id").notNull(),
    githubLogin: text("github_login").notNull(),
    displayName: text("display_name"),
    avatarUrl: text("avatar_url"),
    profileUrl: text("profile_url"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    adminUnique: uniqueIndex("admin_github_bindings_admin_unique").on(table.adminUserId),
    githubUnique: uniqueIndex("admin_github_bindings_github_unique").on(table.githubId),
  })
);

export const adminGithubBindingEvents = sqliteTable(
  "admin_github_binding_events",
  {
    id: text("id").primaryKey(),
    adminUserId: text("admin_user_id").notNull(),
    githubId: text("github_id"),
    action: text("action", { enum: ["bind", "unbind"] }).notNull(),
    result: text("result", { enum: ["success", "cancelled", "conflict", "failure"] }).notNull(),
    errorCode: text("error_code"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => ({
    adminTimeIndex: index("admin_github_binding_events_admin_time_idx").on(
      table.adminUserId,
      table.createdAt
    ),
    githubTimeIndex: index("admin_github_binding_events_github_time_idx").on(
      table.githubId,
      table.createdAt
    ),
  })
);

export const adminOidcIdentities = sqliteTable(
  "admin_oidc_identities",
  {
    id: text("id").primaryKey(),
    adminUserId: text("admin_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    adminUnique: uniqueIndex("admin_oidc_identities_admin_unique").on(table.adminUserId),
    issuerSubjectUnique: uniqueIndex("admin_oidc_identities_issuer_subject_unique").on(
      table.issuer,
      table.subject
    ),
  })
);

export const adminOidcAttempts = sqliteTable(
  "admin_oidc_attempts",
  {
    id: text("id").primaryKey(),
    stateHash: text("state_hash").notNull(),
    nonce: text("nonce").notNull(),
    codeVerifier: text("code_verifier").notNull(),
    returnTo: text("return_to").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    consumedAt: integer("consumed_at"),
  },
  (table) => ({
    stateUnique: uniqueIndex("admin_oidc_attempts_state_unique").on(table.stateHash),
    expiryIndex: index("admin_oidc_attempts_expiry_idx").on(table.expiresAt),
  })
);

export const adminOidcEvents = sqliteTable(
  "admin_oidc_events",
  {
    id: text("id").primaryKey(),
    adminUserId: text("admin_user_id").references(() => users.id, { onDelete: "set null" }),
    issuer: text("issuer"),
    subject: text("subject"),
    action: text("action", {
      enum: ["bind", "reset", "login_success", "login_failure", "break_glass"],
    }).notNull(),
    result: text("result", { enum: ["success", "failure", "rejected"] }).notNull(),
    errorCode: text("error_code"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => ({
    adminTimeIndex: index("admin_oidc_events_admin_time_idx").on(
      table.adminUserId,
      table.createdAt
    ),
    timeIndex: index("admin_oidc_events_time_idx").on(table.createdAt),
  })
);

export const commentMigrationState = sqliteTable("comment_migration_state", {
  id: text("id").primaryKey(),
  status: text("status", { enum: ["pending", "running", "blocked", "complete"] }).notNull(),
  scanned: integer("scanned").notNull().default(0),
  repaired: integer("repaired").notNull().default(0),
  errorCount: integer("error_count").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
  lastError: text("last_error"),
});

export const frontendUsers = sqliteTable(
  "frontend_users",
  {
    id: text("id").primaryKey(),
    adminUserId: text("admin_user_id").references(() => users.id, { onDelete: "cascade" }),
    isAdmin: integer("is_admin", { mode: "boolean" }).notNull().default(false),
    displayName: text("display_name").notNull(),
    email: text("email"),
    avatarUrl: text("avatar_url").notNull(),
    profileUrl: text("profile_url"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    adminUserUnique: uniqueIndex("frontend_users_admin_user_unique").on(table.adminUserId),
    adminIndex: index("frontend_users_admin_idx").on(table.isAdmin),
  })
);

export const frontendIdentityLinks = sqliteTable(
  "frontend_identity_links",
  {
    id: text("id").primaryKey(),
    frontendUserId: text("frontend_user_id")
      .notNull()
      .references(() => frontendUsers.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["admin", "github"] }).notNull(),
    providerSubject: text("provider_subject").notNull(),
    providerLogin: text("provider_login"),
    adminUserId: text("admin_user_id").references(() => users.id, { onDelete: "cascade" }),
    readerId: text("reader_id").references(() => readers.id, { onDelete: "cascade" }),
    displayName: text("display_name"),
    email: text("email"),
    avatarUrl: text("avatar_url"),
    profileUrl: text("profile_url"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    providerSubjectUnique: uniqueIndex("frontend_identity_links_provider_subject_unique").on(
      table.provider,
      table.providerSubject
    ),
    frontendUserIndex: index("frontend_identity_links_frontend_user_idx").on(table.frontendUserId),
    adminUserUnique: uniqueIndex("frontend_identity_links_admin_user_unique").on(table.adminUserId),
    readerUnique: uniqueIndex("frontend_identity_links_reader_unique").on(table.readerId),
  })
);

export const frontendSessions = sqliteTable(
  "frontend_sessions",
  {
    id: text("id").primaryKey(),
    frontendUserId: text("frontend_user_id")
      .notNull()
      .references(() => frontendUsers.id, { onDelete: "cascade" }),
    authSource: text("auth_source", { enum: ["admin", "github"] })
      .notNull()
      .default("admin"),
    tokenHash: text("token_hash").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    revokedAt: integer("revoked_at"),
  },
  (table) => ({
    tokenUnique: uniqueIndex("frontend_sessions_token_unique").on(table.tokenHash),
    userIndex: index("frontend_sessions_user_idx").on(table.frontendUserId),
    expiryIndex: index("frontend_sessions_expiry_idx").on(table.expiresAt),
  })
);

export const assistantConversations = sqliteTable(
  "assistant_conversations",
  {
    id: text("id").primaryKey(),
    frontendUserId: text("frontend_user_id")
      .notNull()
      .references(() => frontendUsers.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["general", "clipping"] })
      .notNull()
      .default("general"),
    title: text("title"),
    clippingMemoId: text("clipping_memo_id"),
    clippingVersionId: text("clipping_version_id"),
    status: text("status", { enum: ["active", "expired", "deleted"] })
      .notNull()
      .default("active"),
    createdAt: integer("created_at").notNull(),
    lastUserMessageAt: integer("last_user_message_at"),
    expiresAt: integer("expires_at"),
    deletedAt: integer("deleted_at"),
  },
  (table) => ({
    ownerTimeIndex: index("assistant_conversations_owner_time_idx").on(
      table.frontendUserId,
      table.createdAt
    ),
    statusExpiryIndex: index("assistant_conversations_status_expiry_idx").on(
      table.status,
      table.expiresAt
    ),
    clippingIndex: index("assistant_conversations_clipping_idx").on(
      table.frontendUserId,
      table.clippingMemoId,
      table.clippingVersionId
    ),
  })
);

export const assistantMessages = sqliteTable(
  "assistant_messages",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => assistantConversations.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    role: text("role", { enum: ["user", "assistant", "system", "tool"] }).notNull(),
    content: text("content").notNull(),
    status: text("status", {
      enum: ["pending", "streaming", "completed", "failed", "cancelled"],
    })
      .notNull()
      .default("completed"),
    clientRequestId: text("client_request_id"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    completedAt: integer("completed_at"),
    approvals: text("approvals"),
  },
  (table) => ({
    conversationSequenceUnique: uniqueIndex("assistant_messages_conversation_sequence_unique").on(
      table.conversationId,
      table.sequence
    ),
    conversationIndex: index("assistant_messages_conversation_idx").on(
      table.conversationId,
      table.createdAt
    ),
    requestIndex: index("assistant_messages_request_idx").on(
      table.conversationId,
      table.clientRequestId
    ),
    clientRequestIndex: index("assistant_messages_client_request_idx").on(table.clientRequestId),
  })
);

export const assistantMessageCitations = sqliteTable(
  "assistant_message_citations",
  {
    id: text("id").primaryKey(),
    messageId: text("message_id")
      .notNull()
      .references(() => assistantMessages.id, { onDelete: "cascade" }),
    source: text("source", { enum: ["blog", "playbook", "web"] }).notNull(),
    sourceId: text("source_id"),
    sourceType: text("source_type"),
    slug: text("slug"),
    title: text("title").notNull(),
    href: text("href").notNull(),
    location: text("location"),
    snippet: text("snippet"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => ({
    messageIndex: index("assistant_message_citations_message_idx").on(
      table.messageId,
      table.createdAt
    ),
  })
);

export const assistantGenerationJobs = sqliteTable(
  "assistant_generation_jobs",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => assistantConversations.id, { onDelete: "cascade" }),
    userMessageId: text("user_message_id").references(() => assistantMessages.id, {
      onDelete: "set null",
    }),
    assistantMessageId: text("assistant_message_id").references(() => assistantMessages.id, {
      onDelete: "set null",
    }),
    requestId: text("request_id").notNull(),
    status: text("status", {
      enum: ["queued", "running", "completed", "failed", "cancelled"],
    })
      .notNull()
      .default("queued"),
    attempt: integer("attempt").notNull().default(1),
    leaseUntil: integer("lease_until"),
    cancelRequested: integer("cancel_requested", { mode: "boolean" }).notNull().default(false),
    startedAt: integer("started_at"),
    finishedAt: integer("finished_at"),
    errorCode: text("error_code"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    requestUnique: uniqueIndex("assistant_generation_jobs_request_unique").on(table.requestId),
    conversationIndex: index("assistant_generation_jobs_conversation_idx").on(
      table.conversationId,
      table.createdAt
    ),
    statusLeaseIndex: index("assistant_generation_jobs_status_lease_idx").on(
      table.status,
      table.leaseUntil
    ),
    userMessageIndex: index("assistant_generation_jobs_user_message_idx").on(table.userMessageId),
  })
);

export const aiUsageRecords = sqliteTable(
  "ai_usage_records",
  {
    id: text("id").primaryKey(),
    frontendUserId: text("frontend_user_id").references(() => frontendUsers.id, {
      onDelete: "set null",
    }),
    conversationId: text("conversation_id").references(() => assistantConversations.id, {
      onDelete: "set null",
    }),
    generationJobId: text("generation_job_id").references(() => assistantGenerationJobs.id, {
      onDelete: "set null",
    }),
    feature: text("feature").notNull(),
    provider: text("provider"),
    model: text("model"),
    status: text("status", {
      enum: ["success", "failure", "cancelled", "missing", "incomplete"],
    }).notNull(),
    inputTokens: integer("input_tokens"),
    cachedInputTokens: integer("cached_input_tokens"),
    outputTokens: integer("output_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    totalTokens: integer("total_tokens"),
    estimated: integer("estimated", { mode: "boolean" }).notNull().default(false),
    usageComplete: integer("usage_complete", { mode: "boolean" }).notNull().default(false),
    idempotencyKey: text("idempotency_key"),
    occurredAt: integer("occurred_at").notNull(),
    createdAt: integer("created_at").notNull(),
    rawUsage: text("raw_usage"),
  },
  (table) => ({
    idempotencyUnique: uniqueIndex("ai_usage_records_idempotency_unique").on(table.idempotencyKey),
    occurredIndex: index("ai_usage_records_occurred_idx").on(table.occurredAt),
    userOccurredIndex: index("ai_usage_records_user_occurred_idx").on(
      table.frontendUserId,
      table.occurredAt
    ),
    featureIndex: index("ai_usage_records_feature_idx").on(table.feature, table.occurredAt),
  })
);

export const aiUsageDailySummaries = sqliteTable(
  "ai_usage_daily_summaries",
  {
    id: text("id").primaryKey(),
    day: text("day").notNull(),
    timezone: text("timezone").notNull(),
    frontendUserId: text("frontend_user_id").references(() => frontendUsers.id, {
      onDelete: "set null",
    }),
    feature: text("feature").notNull(),
    provider: text("provider"),
    model: text("model"),
    callCount: integer("call_count").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    totalTokens: integer("total_tokens").notNull().default(0),
    estimatedCallCount: integer("estimated_call_count").notNull().default(0),
    incompleteCallCount: integer("incomplete_call_count").notNull().default(0),
    successCallCount: integer("success_call_count").notNull().default(0),
    failureCallCount: integer("failure_call_count").notNull().default(0),
    cancelledCallCount: integer("cancelled_call_count").notNull().default(0),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    dimensionUnique: uniqueIndex("ai_usage_daily_summaries_dimension_unique").on(
      table.day,
      table.timezone,
      table.frontendUserId,
      table.feature,
      table.provider,
      table.model
    ),
    dayIndex: index("ai_usage_daily_summaries_day_idx").on(table.day),
  })
);

export const assistantQuotaPolicies = sqliteTable(
  "assistant_quota_policies",
  {
    id: text("id").primaryKey(),
    scope: text("scope", { enum: ["global"] })
      .notNull()
      .default("global"),
    tokenHourlyLimit: integer("token_hourly_limit").notNull(),
    tokenWeeklyLimit: integer("token_weekly_limit").notNull(),
    questionHourlyLimit: integer("question_hourly_limit").notNull(),
    questionWeeklyLimit: integer("question_weekly_limit").notNull(),
    maxConversations: integer("max_conversations").notNull(),
    retentionMs: integer("retention_ms").notNull(),
    timezone: text("timezone").notNull().default("UTC"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    scopeUnique: uniqueIndex("assistant_quota_policies_scope_unique").on(table.scope),
  })
);

export const assistantQuotaResets = sqliteTable(
  "assistant_quota_resets",
  {
    id: text("id").primaryKey(),
    frontendUserId: text("frontend_user_id")
      .notNull()
      .references(() => frontendUsers.id, { onDelete: "cascade" }),
    reason: text("reason", { enum: ["manual", "window"] }).notNull(),
    resetAt: integer("reset_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => ({
    userTimeIndex: index("assistant_quota_resets_user_time_idx").on(
      table.frontendUserId,
      table.resetAt
    ),
  })
);

export const assistantMigrationState = sqliteTable("assistant_migration_state", {
  id: text("id").primaryKey(),
  status: text("status", { enum: ["pending", "running", "blocked", "complete"] }).notNull(),
  sourceVersion: text("source_version").notNull(),
  cursor: text("cursor"),
  scanned: integer("scanned").notNull().default(0),
  migrated: integer("migrated").notNull().default(0),
  quarantined: integer("quarantined").notNull().default(0),
  errorCount: integer("error_count").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
  lastError: text("last_error"),
});

// 临时适配现有数据库schema
export const comments = sqliteTable(
  "comments",
  {
    id: text("id").primaryKey(),
    content: text("content").notNull(),
    postSlug: text("post_slug").notNull(),
    targetType: text("target_type", { enum: ["article", "memo", "project"] })
      .notNull()
      .default("article"),
    targetKey: text("target_key").notNull().default(""),
    authorName: text("author_name").notNull(),
    authorEmail: text("author_email"),
    readerId: text("reader_id").references(() => readers.id, { onDelete: "set null" }),
    frontendUserId: text("frontend_user_id").references(() => frontendUsers.id, {
      onDelete: "set null",
    }),
    authorRole: text("author_role", { enum: ["reader", "admin"] })
      .notNull()
      .default("reader"),
    authorGithubId: text("author_github_id"),
    parentId: text("parent_id"),
    rootId: text("root_id"),
    status: text("status", { enum: ["pending", "approved", "rejected"] })
      .notNull()
      .default("pending"),
    deletedAt: integer("deleted_at"),
    revision: integer("revision").notNull().default(1),
    submissionKey: text("submission_key"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => ({
    targetStatusIndex: index("comments_target_status_idx").on(
      table.targetType,
      table.targetKey,
      table.status,
      table.createdAt
    ),
    readerIndex: index("comments_reader_idx").on(table.readerId, table.createdAt),
    frontendUserIndex: index("comments_frontend_user_idx").on(
      table.frontendUserId,
      table.createdAt
    ),
    rootIndex: index("comments_root_idx").on(table.rootId, table.createdAt),
    submissionUnique: uniqueIndex("comments_reader_submission_unique").on(
      table.readerId,
      table.submissionKey
    ),
  })
);

// 文章缓存表
export const posts = sqliteTable(
  "posts",
  {
    id: text("id").primaryKey(), // 文件路径作为唯一标识
    slug: text("slug").notNull(),
    type: text("type").notNull(), // post/project
    title: text("title").notNull(),
    excerpt: text("excerpt"),
    body: text("body").notNull(), // markdown 纯文本内容
    publishDate: integer("publish_date").notNull(),
    updateDate: integer("update_date"),
    draft: integer("draft", { mode: "boolean" }).notNull().default(false),
    public: integer("public", { mode: "boolean" }).notNull().default(false),
    // Archived content keeps its identity and body but leaves every default list,
    // public reading surface, search, and RAG corpus (ADR 0050).
    archivedAt: integer("archived_at"),
    category: text("category"),
    tags: text("tags"), // JSON 字符串存储标签数组
    author: text("author"),
    image: text("image"),
    metadata: text("metadata"), // JSON 字符串存储其他元数据
    dataSource: text("data_source"), // local/database
    createdVia: text("created_via"), // authoring channel, e.g. mcp
    contentHash: text("content_hash").notNull(),
    // 新增字段（通过迁移添加）
    lastModified: integer("last_modified").notNull().default(0),
    source: text("source").notNull().default("local"),
    filePath: text("file_path").notNull().default(""),
  },
  // slug 是阅读 URL 的唯一来源，且只在同一类型内唯一（ADR 0046）。
  (table) => ({
    typeSlugUnique: uniqueIndex("posts_type_slug_unique").on(table.type, table.slug),
  })
);

// 向量化文件表
// Rebuildable clipping indexes. Canonical materials live in the managed content directory.
export const memoClippings = sqliteTable("memo_clippings", {
  id: text("id").primaryKey(),
  memoId: text("memo_id").notNull().unique(),
  creatorId: text("creator_id"),
  revision: integer("revision").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
  targetUrl: text("target_url"),
  currentVersionId: text("current_version_id"),
  conversationId: text("conversation_id"),
  manifest: text("manifest").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const memoClippingVersions = sqliteTable(
  "memo_clipping_versions",
  {
    id: text("id").primaryKey(),
    clippingId: text("clipping_id").notNull(),
    revision: integer("revision").notNull(),
    targetUrl: text("target_url").notNull(),
    createdAt: integer("created_at").notNull(),
    status: text("status").notNull(),
    metadata: text("metadata").notNull(),
  },
  (table) => [index("memo_clipping_versions_clipping_idx").on(table.clippingId)]
);

// 向量化文件表
export const vectorizedFiles = sqliteTable("vectorized_files", {
  filepath: text("filepath").primaryKey(),
  slug: text("slug").notNull(),
  contentHash: text("content_hash").notNull(),
  lastModifiedTime: integer("last_modified_time").notNull(),
  contentUpdatedAt: integer("content_updated_at").notNull(),
  indexedAt: integer("indexed_at").notNull(),
  modelName: text("model_name").notNull(),
  vector: blob("vector"), // BLOB 类型存储向量 embeddings
  errorMessage: text("error_message"), // 向量化失败原因
});

// 独立向量表（方案B）：post_embeddings
// 支持文档级（chunkIndex = -1）与 chunk 级索引
// post_id 引用 posts.id 并级联删除（ADR 0045）；写入方必须保证所属 post 存在。
//
// Content types that take part in semantic indexing. `project` is deliberately absent: it is
// not searchable content, so no writer maintains its vectors. Every reader and writer of
// `post_embeddings` must scope to this list, otherwise a stale row in an unindexed type skews
// aggregate state such as the admin reindex hint.
export const vectorizedContentTypes = ["post", "memo"] as const;
export type VectorizedContentType = (typeof vectorizedContentTypes)[number];

export const postEmbeddings = sqliteTable(
  "post_embeddings",
  {
    id: text("id").primaryKey(),
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    type: text("type").notNull(), // post | memo | project
    modelName: text("model_name").notNull(),
    dim: integer("dim").notNull(),
    contentHash: text("content_hash").notNull(),
    chunkIndex: integer("chunk_index"), // 文档级记录使用 -1
    vector: blob("vector"), // Float32Array -> BLOB
    errorMessage: text("error_message"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => ({
    uqPostModelChunk: uniqueIndex("post_embeddings_uq_post_model_chunk").on(
      t.postId,
      t.modelName,
      t.chunkIndex
    ),
    idxSlugModel: index("post_embeddings_idx_slug_model").on(t.slug, t.modelName),
    idxTypeModel: index("post_embeddings_idx_type_model").on(t.type, t.modelName),
  })
);

// Modern RAG projections share one identity model across blog and Playbook.
// Legacy post_embeddings remains untouched for search.ai.semantic compatibility.
export const searchSemanticEmbeddings = sqliteTable(
  "search_semantic_embeddings",
  {
    id: text("id").primaryKey(),
    source: text("source").notNull(), // blog | playbook
    contentId: text("content_id").notNull(),
    parentId: text("parent_id").notNull(),
    type: text("type").notNull(),
    slug: text("slug").notNull(),
    editionDigest: text("edition_digest"),
    sourceReleaseId: text("source_release_id"),
    sourceTag: text("source_tag"),
    location: text("location"),
    chunkIndex: integer("chunk_index").notNull().default(0),
    modelName: text("model_name").notNull(),
    dim: integer("dim").notNull(),
    contentHash: text("content_hash").notNull(),
    vector: blob("vector"),
    status: text("status").notNull().default("pending"), // pending | ready | failed
    errorMessage: text("error_message"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => ({
    identity: uniqueIndex("search_semantic_embeddings_identity").on(
      t.source,
      t.parentId,
      t.editionDigest,
      t.sourceReleaseId,
      t.sourceTag,
      t.modelName,
      t.chunkIndex
    ),
    sourceModel: index("search_semantic_embeddings_source_model_idx").on(t.source, t.modelName),
    edition: index("search_semantic_embeddings_edition_idx").on(
      t.editionDigest,
      t.sourceReleaseId,
      t.sourceTag
    ),
  })
);

// 标签元数据表（面向单个完整标签路径）
export const tags = sqliteTable("tags", {
  id: text("id").primaryKey(), // 完整标签（包含 / 分隔）
  categoryKey: text("category_key"), // 分组 key（slug-case）
  categoryTitle: text("category_title"), // 分组显示标题
  icon: text("icon"), // Iconify 图标 id
  description: text("description").notNull().default(""), // Markdown 描述
  postCount: integer("post_count").notNull().default(0), // 冗余计数，可按需更新
  memoCount: integer("memo_count").notNull().default(0), // 冗余计数，可按需更新
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// 分类元数据表
export const tagCategories = sqliteTable("tag_categories", {
  key: text("key").primaryKey(),
  title: text("title"),
  icon: text("icon"),
  description: text("description").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const llmSettings = sqliteTable("llm_settings", {
  id: text("id").primaryKey(),
  config: text("config").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const searchOutbox = sqliteTable("search_outbox", {
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  contentId: text("content_id").notNull(),
  operation: text("operation").notNull(),
});
export const searchContentVersions = sqliteTable("search_content_versions", {
  contentId: text("content_id").primaryKey(),
  version: integer("version").notNull(),
});
export const searchIndexState = sqliteTable("search_index_state", {
  id: text("id").primaryKey(),
  generation: text("generation").notNull(),
  checkpoint: integer("checkpoint").notNull(),
  schemaVersion: text("schema_version").notNull(),
});
export const searchSettings = sqliteTable("search_settings", {
  id: text("id").primaryKey(),
  config: text("config").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const siteFeatureSettings = sqliteTable("site_feature_settings", {
  id: text("id").primaryKey(),
  config: text("config").notNull(),
  revision: integer("revision").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const adminOidcSettings = sqliteTable("admin_oidc_settings", {
  id: text("id").primaryKey(),
  config: text("config").notNull(),
  revision: integer("revision").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// 反应表
export const reactions = sqliteTable("reactions", {
  id: text("id").primaryKey(),
  targetType: text("target_type").notNull(), // post/comment
  targetId: text("target_id").notNull(),
  userEmail: text("user_email").notNull(),
  emoji: text("emoji").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const emailVerificationCodes = sqliteTable("email_verification_codes", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  code: text("code").notNull(),
  expiresAt: integer("expires_at").notNull(), // UNIX timestamp
});

// Sessions 表 - 基于Session的认证系统
export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(), // session_id (UUID)
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  deviceInfo: text("device_info"), // 设备信息 (User-Agent)
  ipAddress: text("ip_address"), // 登录IP地址
  expiresAt: integer("expires_at").notNull(), // 过期时间 (UNIX timestamp)
  createdAt: integer("created_at").notNull(), // 创建时间
  updatedAt: integer("updated_at").notNull(), // 最后活跃时间
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true), // 是否活跃
});

export const systemShareSubmissions = sqliteTable("system_share_submissions", {
  submissionId: text("submission_id").primaryKey(),
  memoId: text("memo_id"),
  memoSlug: text("memo_slug"),
  classification: text("classification", { enum: ["clipping", "memo"] }),
  state: text("state", { enum: ["processing", "committing", "completed"] }).notNull(),
  leaseToken: text("lease_token"),
  leaseExpiresAt: integer("lease_expires_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const personalAccessTokens = sqliteTable(
  "personal_access_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label"),
    tokenHash: text("token_hash").notNull(),
    // JSON array of ToolCapability values chosen at creation time (ADR 0049).
    scopes: text("scopes").notNull().default('["content.read_public"]'),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    revokedAt: integer("revoked_at"),
    lastUsedAt: integer("last_used_at"),
  },
  (t) => ({
    tokenUnique: uniqueIndex("pat_token_unique").on(t.tokenHash),
    userIdx: index("pat_user_idx").on(t.userId),
    revokedIdx: index("pat_revoked_idx").on(t.revokedAt),
  })
);

// One-time interactive approval challenges for assistant/command mutations (ADR 0049).
export const toolApprovals = sqliteTable(
  "tool_approvals",
  {
    id: text("id").primaryKey(),
    principalKind: text("principal_kind").notNull(),
    principalId: text("principal_id").notNull().default(""),
    surface: text("surface").notNull(),
    tool: text("tool").notNull(),
    inputHash: text("input_hash").notNull(),
    /** Canonical request input used to execute exactly once after confirmation. */
    input: text("input"),
    summary: text("summary").notNull(),
    preview: text("preview").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    consumedAt: integer("consumed_at"),
    result: text("result"),
  },
  (t) => ({
    expiryIdx: index("tool_approvals_expiry_idx").on(t.expiresAt),
    principalIdx: index("tool_approvals_principal_idx").on(t.principalKind, t.principalId),
  })
);

// Append-only audit trail for mutation attempts (ADR 0049).
export const toolAudit = sqliteTable(
  "tool_audit",
  {
    id: text("id").primaryKey(),
    createdAt: integer("created_at").notNull(),
    principalKind: text("principal_kind").notNull(),
    principalId: text("principal_id").notNull().default(""),
    surface: text("surface").notNull(),
    tool: text("tool").notNull(),
    inputDigest: text("input_digest").notNull(),
    status: text("status").notNull(),
    errorCode: text("error_code"),
    requestId: text("request_id").notNull(),
    approvalId: text("approval_id"),
    durationMs: integer("duration_ms").notNull(),
  },
  (t) => ({
    createdAtIdx: index("tool_audit_created_at_idx").on(t.createdAt),
    toolIdx: index("tool_audit_tool_idx").on(t.tool),
    requestIdx: index("tool_audit_request_idx").on(t.requestId),
  })
);

// Short-lived replay cache for client-supplied mutation request ids (REQ-ITL-018).
export const toolIdempotency = sqliteTable(
  "tool_idempotency",
  {
    id: text("id").primaryKey(),
    principalKind: text("principal_kind").notNull(),
    principalId: text("principal_id").notNull().default(""),
    tool: text("tool").notNull(),
    clientRequestId: text("client_request_id").notNull(),
    result: text("result"),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => ({
    keyUnique: uniqueIndex("tool_idempotency_key_unique").on(
      t.principalKind,
      t.principalId,
      t.tool,
      t.clientRequestId
    ),
    expiryIdx: index("tool_idempotency_expiry_idx").on(t.expiresAt),
  })
);

// 关系定义
export const usersRelations = relations(users, ({ many }) => ({
  comments: many(comments),
  sessions: many(sessions),
  personalAccessTokens: many(personalAccessTokens),
  frontendIdentityLinks: many(frontendIdentityLinks),
  frontendUsers: many(frontendUsers),
}));

export const readersRelations = relations(readers, ({ many }) => ({
  comments: many(comments),
  sessions: many(readerSessions),
  frontendIdentityLinks: many(frontendIdentityLinks),
}));

export const frontendUsersRelations = relations(frontendUsers, ({ one, many }) => ({
  adminUser: one(users, {
    fields: [frontendUsers.adminUserId],
    references: [users.id],
  }),
  identityLinks: many(frontendIdentityLinks),
  sessions: many(frontendSessions),
  conversations: many(assistantConversations),
  usageRecords: many(aiUsageRecords),
  dailyUsageSummaries: many(aiUsageDailySummaries),
  quotaResets: many(assistantQuotaResets),
  comments: many(comments),
}));

export const frontendIdentityLinksRelations = relations(frontendIdentityLinks, ({ one }) => ({
  frontendUser: one(frontendUsers, {
    fields: [frontendIdentityLinks.frontendUserId],
    references: [frontendUsers.id],
  }),
  adminUser: one(users, {
    fields: [frontendIdentityLinks.adminUserId],
    references: [users.id],
  }),
  reader: one(readers, {
    fields: [frontendIdentityLinks.readerId],
    references: [readers.id],
  }),
}));

export const frontendSessionsRelations = relations(frontendSessions, ({ one }) => ({
  frontendUser: one(frontendUsers, {
    fields: [frontendSessions.frontendUserId],
    references: [frontendUsers.id],
  }),
}));

export const assistantConversationsRelations = relations(
  assistantConversations,
  ({ one, many }) => ({
    frontendUser: one(frontendUsers, {
      fields: [assistantConversations.frontendUserId],
      references: [frontendUsers.id],
    }),
    messages: many(assistantMessages),
    generationJobs: many(assistantGenerationJobs),
    usageRecords: many(aiUsageRecords),
  })
);

export const assistantMessagesRelations = relations(assistantMessages, ({ one, many }) => ({
  conversation: one(assistantConversations, {
    fields: [assistantMessages.conversationId],
    references: [assistantConversations.id],
  }),
  userGenerationJobs: many(assistantGenerationJobs, { relationName: "userMessage" }),
  assistantGenerationJobs: many(assistantGenerationJobs, { relationName: "assistantMessage" }),
}));

export const assistantGenerationJobsRelations = relations(
  assistantGenerationJobs,
  ({ one, many }) => ({
    conversation: one(assistantConversations, {
      fields: [assistantGenerationJobs.conversationId],
      references: [assistantConversations.id],
    }),
    userMessage: one(assistantMessages, {
      fields: [assistantGenerationJobs.userMessageId],
      references: [assistantMessages.id],
      relationName: "userMessage",
    }),
    assistantMessage: one(assistantMessages, {
      fields: [assistantGenerationJobs.assistantMessageId],
      references: [assistantMessages.id],
      relationName: "assistantMessage",
    }),
    usageRecords: many(aiUsageRecords),
  })
);

export const aiUsageRecordsRelations = relations(aiUsageRecords, ({ one }) => ({
  frontendUser: one(frontendUsers, {
    fields: [aiUsageRecords.frontendUserId],
    references: [frontendUsers.id],
  }),
  conversation: one(assistantConversations, {
    fields: [aiUsageRecords.conversationId],
    references: [assistantConversations.id],
  }),
  generationJob: one(assistantGenerationJobs, {
    fields: [aiUsageRecords.generationJobId],
    references: [assistantGenerationJobs.id],
  }),
}));

export const aiUsageDailySummariesRelations = relations(aiUsageDailySummaries, ({ one }) => ({
  frontendUser: one(frontendUsers, {
    fields: [aiUsageDailySummaries.frontendUserId],
    references: [frontendUsers.id],
  }),
}));

export const assistantQuotaResetsRelations = relations(assistantQuotaResets, ({ one }) => ({
  frontendUser: one(frontendUsers, {
    fields: [assistantQuotaResets.frontendUserId],
    references: [frontendUsers.id],
  }),
}));

export const readerSessionsRelations = relations(readerSessions, ({ one }) => ({
  reader: one(readers, {
    fields: [readerSessions.readerId],
    references: [readers.id],
  }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.id],
  }),
}));

export const personalAccessTokensRelations = relations(personalAccessTokens, ({ one }) => ({
  user: one(users, {
    fields: [personalAccessTokens.userId],
    references: [users.id],
  }),
}));

export const commentsRelations = relations(comments, ({ one, many }) => ({
  parent: one(comments, {
    fields: [comments.parentId],
    references: [comments.id],
    relationName: "replies",
  }),
  replies: many(comments, {
    relationName: "replies",
  }),
  reader: one(readers, {
    fields: [comments.readerId],
    references: [readers.id],
  }),
  frontendUser: one(frontendUsers, {
    fields: [comments.frontendUserId],
    references: [frontendUsers.id],
  }),
}));

export const reactionsRelations = relations(reactions, ({ one }) => ({
  author: one(users, {
    fields: [reactions.userEmail],
    references: [users.email],
  }),
}));

// 内容同步日志表
export const contentSyncLogs = sqliteTable("content_sync_logs", {
  id: text("id").primaryKey(),
  sourceType: text("source_type").notNull(), // local
  sourceName: text("source_name").notNull(),
  operation: text("operation").notNull(), // sync/create/update/delete
  status: text("status", { enum: ["success", "error", "warning"] }).notNull(),
  message: text("message").notNull(),
  filePath: text("file_path"), // 相关文件路径
  data: text("data"), // JSON 格式的额外数据
  createdAt: integer("created_at").notNull(),
});

// 内容同步状态表
export const contentSyncStatus = sqliteTable("content_sync_status", {
  sourceType: text("source_type").primaryKey(), // local
  sourceName: text("source_name").notNull(),
  lastSyncAt: integer("last_sync_at"),
  status: text("status", { enum: ["idle", "running", "success", "error", "cancelled"] })
    .notNull()
    .default("idle"),
  progress: integer("progress").notNull().default(0), // 0-100
  currentStep: text("current_step"),
  totalItems: integer("total_items").notNull().default(0),
  processedItems: integer("processed_items").notNull().default(0),
  errorMessage: text("error_message"),
  metadata: text("metadata"), // JSON 格式的额外状态信息
  updatedAt: integer("updated_at").notNull(),
});

export const jobRuns = sqliteTable(
  "job_runs",
  {
    id: text("id").primaryKey(),
    jobKey: text("job_key").notNull(),
    jobName: text("job_name").notNull(),
    status: text("status", { enum: ["running", "success", "error"] }).notNull(),
    triggeredBy: text("triggered_by", { enum: ["scheduler", "manual"] })
      .notNull()
      .default("scheduler"),
    attempt: integer("attempt").notNull().default(1),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at"),
    logPath: text("log_path").notNull(),
    logDeleted: integer("log_deleted", { mode: "boolean" }).notNull().default(false),
    errorMessage: text("error_message"),
  },
  (t) => ({
    jobKeyTimeIdx: index("job_runs_idx_job_time").on(t.jobKey, t.startedAt),
    statusIdx: index("job_runs_idx_status").on(t.status),
  })
);

export const jobSchedulerLeases = sqliteTable("job_scheduler_leases", {
  id: text("id").primaryKey(),
  ownerToken: text("owner_token").notNull(),
  heartbeatAt: integer("heartbeat_at").notNull(),
});

export const projectStatusRuns = sqliteTable(
  "project_status_runs",
  {
    id: text("id").primaryKey(),
    status: text("status", {
      enum: ["running", "completed", "partial", "interrupted", "error"],
    })
      .notNull()
      .default("running"),
    triggeredBy: text("triggered_by", { enum: ["scheduler", "manual"] })
      .notNull()
      .default("scheduler"),
    targetCount: integer("target_count").notNull().default(0),
    attemptedCount: integer("attempted_count").notNull().default(0),
    availableCount: integer("available_count").notNull().default(0),
    unavailableCount: integer("unavailable_count").notNull().default(0),
    startedAt: integer("started_at").notNull(),
    heartbeatAt: integer("heartbeat_at"),
    schedulerOwnerToken: text("scheduler_owner_token"),
    finishedAt: integer("finished_at"),
    errorMessage: text("error_message"),
  },
  (t) => ({
    statusTimeIdx: index("project_status_runs_idx_status_time").on(t.status, t.startedAt),
    startedTimeIdx: index("project_status_runs_idx_started_time").on(t.startedAt),
    runningUniqueIdx: uniqueIndex("project_status_runs_uq_running")
      .on(t.status)
      .where(sql`${t.status} = 'running'`),
  })
);

export const projectStatusResults = sqliteTable(
  "project_status_results",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    entryKey: text("entry_key").notNull(),
    projectSlug: text("project_slug").notNull(),
    projectTitle: text("project_title").notNull(),
    domain: text("domain").notNull(),
    entryKind: text("entry_kind").notNull(),
    entryLabel: text("entry_label").notNull(),
    href: text("href").notNull(),
    status: text("status", { enum: ["available", "unavailable", "unknown"] })
      .notNull()
      .default("unknown"),
    attempted: integer("attempted", { mode: "boolean" }).notNull().default(false),
    httpStatus: integer("http_status"),
    finalUrl: text("final_url"),
    redirected: integer("redirected", { mode: "boolean" }).notNull().default(false),
    latencyMs: integer("latency_ms"),
    attemptCount: integer("attempt_count").notNull().default(0),
    errorKind: text("error_kind"),
    errorMessage: text("error_message"),
    checkedAt: integer("checked_at"),
  },
  (t) => ({
    runEntryUnique: uniqueIndex("project_status_results_uq_run_entry").on(t.runId, t.entryKey),
    runIdx: index("project_status_results_idx_run").on(t.runId),
    entryIdx: index("project_status_results_idx_entry").on(t.entryKey),
    checkedIdx: index("project_status_results_idx_checked").on(t.checkedAt),
  })
);

// 类型导出
export type VectorizedFile = typeof vectorizedFiles.$inferSelect; // Infer type for selecting data
export type NewVectorizedFile = typeof vectorizedFiles.$inferInsert; // Infer type for inserting data
export type TagRecord = typeof tags.$inferSelect;
export type NewTagRecord = typeof tags.$inferInsert;

export type PostEmbedding = typeof postEmbeddings.$inferSelect;
export type NewPostEmbedding = typeof postEmbeddings.$inferInsert;
export type SearchSemanticEmbedding = typeof searchSemanticEmbeddings.$inferSelect;
export type NewSearchSemanticEmbedding = typeof searchSemanticEmbeddings.$inferInsert;

export type LlmSettingsRow = typeof llmSettings.$inferSelect;
export type NewLlmSettingsRow = typeof llmSettings.$inferInsert;

export type ContentSyncLog = typeof contentSyncLogs.$inferSelect;
export type NewContentSyncLog = typeof contentSyncLogs.$inferInsert;

export type ContentSyncStatus = typeof contentSyncStatus.$inferSelect;
export type NewContentSyncStatus = typeof contentSyncStatus.$inferInsert;

export type JobRun = typeof jobRuns.$inferSelect;
export type NewJobRun = typeof jobRuns.$inferInsert;

export type ProjectStatusRun = typeof projectStatusRuns.$inferSelect;
export type NewProjectStatusRun = typeof projectStatusRuns.$inferInsert;
export type ProjectStatusResult = typeof projectStatusResults.$inferSelect;
export type NewProjectStatusResult = typeof projectStatusResults.$inferInsert;

// Posts 类型导出
export type Post = typeof posts.$inferSelect;
export type NewPost = typeof posts.$inferInsert;

export type SystemShareSubmission = typeof systemShareSubmissions.$inferSelect;

export type PersonalAccessToken = typeof personalAccessTokens.$inferSelect;
export type NewPersonalAccessToken = typeof personalAccessTokens.$inferInsert;
export type ToolApprovalRow = typeof toolApprovals.$inferSelect;
export type ToolAuditRow = typeof toolAudit.$inferSelect;
export type ToolIdempotencyRow = typeof toolIdempotency.$inferSelect;

export type FrontendUser = typeof frontendUsers.$inferSelect;
export type NewFrontendUser = typeof frontendUsers.$inferInsert;
export type FrontendIdentityLink = typeof frontendIdentityLinks.$inferSelect;
export type FrontendSession = typeof frontendSessions.$inferSelect;
export type AssistantConversationRow = typeof assistantConversations.$inferSelect;
export type AssistantMessageRow = typeof assistantMessages.$inferSelect;
export type AssistantMessageCitationRow = typeof assistantMessageCitations.$inferSelect;
export type AssistantGenerationJobRow = typeof assistantGenerationJobs.$inferSelect;
export type AiUsageRecordRow = typeof aiUsageRecords.$inferSelect;
export type AiUsageDailySummaryRow = typeof aiUsageDailySummaries.$inferSelect;
export type AssistantQuotaPolicyRow = typeof assistantQuotaPolicies.$inferSelect;
export type AssistantQuotaResetRow = typeof assistantQuotaResets.$inferSelect;
export type AssistantMigrationStateRow = typeof assistantMigrationState.$inferSelect;

export const contentTasks = sqliteTable(
  "content_tasks",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    source: text("source").notNull(),
    requestKey: text("request_key").notNull(),
    origin: text("origin").notNull(),
    target: text("target").notNull(),
    result: text("result"),
    status: text("status").notNull(),
    phase: text("phase").notNull(),
    total: integer("total").notNull().default(0),
    processed: integer("processed").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    operation: text("operation"),
    skipped: integer("skipped").notNull().default(0),
    blocked: integer("blocked").notNull().default(0),
    conflicts: integer("conflicts").notNull().default(0),
    mediaTotal: integer("media_total").notNull().default(0),
    mediaProcessed: integer("media_processed").notNull().default(0),
    mediaFailed: integer("media_failed").notNull().default(0),
    currentPath: text("current_path"),
    updatedAt: integer("updated_at").notNull().default(0),
    error: text("error"),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at"),
    cancelRequested: integer("cancel_requested", { mode: "boolean" }).notNull().default(false),
    ownerToken: text("owner_token"),
    ownerHost: text("owner_host"),
    ownerPid: integer("owner_pid"),
    leaseUntil: integer("lease_until"),
  },
  (t) => ({
    sourceTime: index("content_tasks_source_time").on(t.source, t.startedAt),
    active: uniqueIndex("content_tasks_active_source")
      .on(t.kind, t.source)
      .where(sql`${t.status} IN ('queued','running')`),
  })
);

export const contentTaskItems = sqliteTable(
  "content_task_items",
  {
    taskId: text("task_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    path: text("path").notNull(),
    contentId: text("content_id"),
    kind: text("kind"),
    status: text("status").notNull(),
    reason: text("reason"),
    error: text("error"),
    mediaTotal: integer("media_total").notNull().default(0),
    mediaProcessed: integer("media_processed").notNull().default(0),
    mediaFailed: integer("media_failed").notNull().default(0),
    retryable: integer("retryable", { mode: "boolean" }).notNull().default(true),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => ({
    order: index("content_task_items_task_order").on(t.taskId, t.ordinal),
    status: index("content_task_items_task_status").on(t.taskId, t.status),
    primary: primaryKey({ columns: [t.taskId, t.path] }),
  })
);

export const playbookSnapshots = sqliteTable(
  "playbook_snapshots",
  {
    slot: text("slot", { enum: ["current", "previous"] }).primaryKey(),
    revision: integer("revision").notNull().default(0),
    provider: text("provider").notNull(),
    repository: text("repository").notNull(),
    ref: text("ref").notNull(),
    commit: text("commit").notNull(),
    contentHash: text("content_hash").notNull(),
    catalog: text("catalog").notNull(),
    search: text("search").notNull(),
    sourceSnapshot: text("source_snapshot"),
    sourceIdentity: text("source_identity"),
    publicProjectionHash: text("public_projection_hash"),
    adminCatalog: text("admin_catalog"),
    adminSearch: text("admin_search"),
    checkedAt: integer("checked_at").notNull(),
    adoptedAt: integer("adopted_at").notNull(),
    taskId: text("task_id"),
  },
  (t) => ({
    sourceTime: index("playbook_snapshots_source_time").on(t.provider, t.checkedAt),
  })
);

export const playbookDrafts = sqliteTable(
  "playbook_drafts",
  {
    key: text("key").primaryKey(),
    kind: text("kind").notNull(),
    slug: text("slug").notNull(),
    operation: text("operation").notNull(),
    targetSlug: text("target_slug"),
    baseHash: text("base_hash"),
    baseCommit: text("base_commit"),
    baseRevision: integer("base_revision"),
    status: text("status").notNull(),
    files: text("files").notNull(),
    baseFiles: text("base_files"),
    pushedHash: text("pushed_hash"),
    actor: text("actor").notNull(),
    source: text("source").notNull(),
    commit: text("commit"),
    error: text("error"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("playbook_drafts_status").on(t.status),
    index("playbook_drafts_target").on(t.kind, t.targetSlug),
  ]
);

export const playbookPublishBatches = sqliteTable(
  "playbook_publish_batches",
  {
    id: text("id").primaryKey(),
    revision: integer("revision"),
    actor: text("actor").notNull(),
    source: text("source").notNull(),
    status: text("status").notNull(),
    commit: text("commit"),
    mirrorStatus: text("mirror_status"),
    mirrorCommit: text("mirror_commit"),
    mirrorError: text("mirror_error"),
    mirrorPlan: text("mirror_plan"),
    errorCode: text("error_code"),
    error: text("error"),
    createdAt: integer("created_at").notNull(),
    completedAt: integer("completed_at"),
    durationMs: integer("duration_ms"),
  },
  (t) => [index("playbook_publish_batches_created").on(t.createdAt)]
);

export const playbookPublishBatchItems = sqliteTable(
  "playbook_publish_batch_items",
  {
    batchId: text("batch_id")
      .notNull()
      .references(() => playbookPublishBatches.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    slug: text("slug").notNull(),
    action: text("action").notNull(),
    status: text("status").notNull(),
    baseHash: text("base_hash"),
    baseCommit: text("base_commit"),
    commit: text("commit"),
    hash: text("hash"),
    errorCode: text("error_code"),
    error: text("error"),
    path: text("path"),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.batchId, t.key] }),
    index("playbook_publish_batch_items_object").on(t.kind, t.slug),
  ]
);

export const playbookActionAudits = sqliteTable(
  "playbook_action_audits",
  {
    id: text("id").primaryKey(),
    batchId: text("batch_id"),
    actor: text("actor").notNull(),
    source: text("source").notNull(),
    action: text("action").notNull(),
    kind: text("kind"),
    slug: text("slug"),
    result: text("result").notNull(),
    baseHash: text("base_hash"),
    commit: text("commit"),
    errorCode: text("error_code"),
    error: text("error"),
    reason: text("reason"),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at").notNull(),
    durationMs: integer("duration_ms").notNull(),
  },
  (t) => [
    index("playbook_action_audits_batch").on(t.batchId),
    index("playbook_action_audits_object").on(t.kind, t.slug),
    index("playbook_action_audits_started").on(t.startedAt),
  ]
);

export const playbookContentRevisions = sqliteTable(
  "playbook_content_revisions",
  {
    revision: integer("revision").primaryKey({ autoIncrement: true }),
    batchId: text("batch_id"),
    actor: text("actor").notNull(),
    source: text("source").notNull(),
    snapshotFingerprint: text("snapshot_fingerprint").notNull(),
    publicProjectionHash: text("public_projection_hash"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("playbook_content_revisions_created").on(t.createdAt)]
);

export const playbookContentObjects = sqliteTable(
  "playbook_content_objects",
  {
    key: text("key").primaryKey(),
    kind: text("kind", { enum: ["topic", "project", "policy"] }).notNull(),
    slug: text("slug").notNull(),
    path: text("path").notNull(),
    contentHash: text("content_hash").notNull(),
    revision: integer("revision").notNull(),
    payload: text("payload").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("playbook_content_objects_kind_slug").on(t.kind, t.slug),
    index("playbook_content_objects_path").on(t.path),
  ]
);

export const playbookSyncBaselines = sqliteTable("playbook_sync_baselines", {
  objectKey: text("object_key").primaryKey(),
  files: text("files").notNull(),
  remoteCommit: text("remote_commit").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const contentRepoBaselines = sqliteTable(
  "content_repo_baselines",
  {
    path: text("path").primaryKey(),
    contentId: text("content_id").notNull(),
    kind: text("kind").notNull(),
    contentHash: text("content_hash").notNull(),
    document: text("document"),
    media: text("media").notNull(),
    remoteBlobs: text("remote_blobs").notNull(),
    commitSha: text("commit_sha").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => ({
    content: index("content_repo_baselines_content").on(t.contentId),
  })
);

// Legacy path identity. New reads resolve `content_file_refs`; this table is
// kept for rollback and migration only until the retirement release.
export const contentMedia = sqliteTable("content_media", {
  path: text("path").primaryKey(),
  sha256: text("sha256").notNull(),
  bytes: integer("bytes").notNull(),
  mime: text("mime"),
  updatedAt: integer("updated_at").notNull(),
});

// Immutable file records, keyed by the bytes they describe. Paths are not
// identity: content pins a sha256 in `content_file_refs`, and the same bytes
// can be referenced by many paths. See ADR 0058.
export const contentFiles = sqliteTable("content_files", {
  sha256: text("sha256").primaryKey(),
  hashAlgo: text("hash_algo").notNull().default("sha256"),
  bytes: integer("bytes").notNull(),
  mime: text("mime"),
  storageKey: text("storage_key").notNull(),
  storageClass: text("storage_class").notNull().default("blob"),
  retentionClass: text("retention_class").notNull().default("content"),
  createdAt: integer("created_at").notNull(),
});

// One row per applied one-time data migration. DDL stays in drizzle/; this
// registry lets `bun run migrate` finish file-record backfill without a
// separate manual command.
export const dataMigrations = sqliteTable("data_migrations", {
  id: text("id").primaryKey(),
  status: text("status").notNull(),
  appliedAt: integer("applied_at").notNull(),
  detail: text("detail"),
});

// Derived index: content -> role/path -> pinned sha256. Rebuildable from the
// content media manifest; never the source of truth for a content reference.
export const contentFileRefs = sqliteTable(
  "content_file_refs",
  {
    contentKind: text("content_kind").notNull(),
    contentId: text("content_id").notNull(),
    role: text("role").notNull(),
    path: text("path").notNull(),
    sha256: text("sha256").references(() => contentFiles.sha256),
    originalName: text("original_name"),
    mime: text("mime"),
    indexedAt: integer("indexed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.contentKind, table.contentId, table.role, table.path] }),
    index("content_file_refs_sha").on(table.sha256),
  ]
);

export const contentTaskCounters = sqliteTable("content_task_counters", {
  source: text("source").primaryKey(),
  total: integer("total").notNull().default(0),
  trackingSince: integer("tracking_since").notNull(),
});

// Immutable content revisions. Rows outlive the content they describe and are
// never referenced by a foreign key. See docs/specs/content-revision-history.
/** Content domain a revision belongs to; the row id disambiguates the identity. */
export type ContentRevisionDomain =
  | "post"
  | "memo"
  | "project"
  | "playbook_topic"
  | "playbook_project"
  | "playbook_policy";

export type ContentRevisionChangeKind =
  | "create"
  | "update"
  | "publish"
  | "unpublish"
  | "archive"
  | "restore"
  | "delete"
  | "repo_pull"
  | "repo_remote_delete"
  | "create_draft"
  | "update_draft"
  | "withdraw"
  | "publish_batch"
  | "pull"
  | "rollback";

export type ContentRevisionActorKind = "admin" | "mcp" | "assistant" | "command" | "system";

export const contentRevisions = sqliteTable(
  "content_revisions",
  {
    id: text("id").primaryKey(),
    domain: text("domain").$type<ContentRevisionDomain>().notNull(),
    contentKey: text("content_key").notNull(),
    revision: integer("revision").notNull(),
    slug: text("slug").notNull(),
    changeKind: text("change_kind").$type<ContentRevisionChangeKind>().notNull(),
    batchId: text("batch_id"),
    createdAt: integer("created_at").notNull(),
    actorKind: text("actor_kind").$type<ContentRevisionActorKind>().notNull(),
    actorId: text("actor_id"),
    surface: text("surface").notNull(),
    tool: text("tool"),
    requestId: text("request_id"),
    approvalId: text("approval_id"),
    reason: text("reason"),
    contentHash: text("content_hash").notNull(),
    payloadVersion: integer("payload_version").notNull().default(1),
    payload: text("payload").notNull(),
  },
  (table) => [
    uniqueIndex("content_revisions_identity_revision").on(
      table.domain,
      table.contentKey,
      table.revision
    ),
    index("content_revisions_created").on(table.createdAt),
    index("content_revisions_content_created").on(table.contentKey, table.createdAt),
    index("content_revisions_slug_created").on(table.slug, table.createdAt),
    index("content_revisions_actor_created").on(table.actorKind, table.actorId, table.createdAt),
  ]
);

// Revision roots: the sha256 set a live revision pins or names. Rebuildable from
// the revision payloads; the file GC reads it and file deletion rechecks it.
export const contentRevisionFiles = sqliteTable(
  "content_revision_files",
  {
    revisionId: text("revision_id").notNull(),
    sha256: text("sha256").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.revisionId, table.sha256] }),
    index("content_revision_files_sha").on(table.sha256),
  ]
);
export const ragIndexManifests = sqliteTable("rag_index_manifests", {
  id: text("id").primaryKey(),
  source: text("source").notNull(),
  identity: text("identity").notNull(),
  targets: text("targets").notNull(),
  createdAt: integer("created_at").notNull(),
});
export const ragIndexTargets = sqliteTable(
  "rag_index_targets",
  {
    id: text("id").primaryKey(),
    source: text("source").notNull(),
    parentId: text("parent_id").notNull(),
    status: text("status").notNull(),
    taskId: text("task_id"),
    vectorId: text("vector_id"),
    vectorDigest: text("vector_digest"),
    dim: integer("dim"),
    error: text("error"),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("rag_index_targets_parent").on(table.source, table.parentId)]
);
export const ragIndexConfigs = sqliteTable("rag_index_configs", {
  fingerprint: text("fingerprint").primaryKey(),
  dim: integer("dim").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export * from "./schema-content-authority";
