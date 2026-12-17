import path from "node:path";
import { isLocalContentEnabled, SYSTEM_CONFIG } from "@/config/paths";
import { vectorizeAll } from "@/lib/ai/vectorization";
import { runAiUsageMaintenance } from "@/lib/ai-usage";
import { isDatabaseContentAuthority } from "@/lib/content-authority";
import { getContentSourceManager, LocalContentSource } from "@/lib/content-sources";
import { resolveJobLogsBaseDir } from "@/lib/job-logger";
import { runTagBackfill } from "@/lib/tag-backfill/apply";
import {
  CONTENT_REVISION_RETENTION_MS,
  pruneContentRevisions,
} from "@/server/services/content-revision-service";
import { runProjectStatusCheck } from "@/server/services/project-status";

export type Logger = {
  info: (message: string, data?: Record<string, unknown>) => void;
  error: (message: string, data?: Record<string, unknown>) => void;
};

export type IntervalSchedule = { kind: "interval"; everyMs: number };
export type DailyAtSchedule = { kind: "dailyAt"; hour: number; minute?: number };
export type JobSchedule = IntervalSchedule | DailyAtSchedule;

export type JobDefinition = {
  key: string;
  name: string;
  description?: string;
  schedule: JobSchedule;
  runOnStart?: boolean;
  run: (
    log: Logger,
    context?: {
      schedulerOwnerToken?: string;
      signal?: AbortSignal;
      triggeredBy?: "scheduler" | "manual";
    }
  ) => Promise<void>;
};

function computeNextRunFrom(now: number, s: JobSchedule): number {
  if (s.kind === "interval") return now + s.everyMs;
  const d = new Date(now);
  const minute = s.minute ?? 0;
  const _target = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), s.hour, minute, 0, 0)
  );
  // Use local time instead of UTC to be consistent with admin expectations
  const local = new Date(now);
  const localTarget = new Date(
    local.getFullYear(),
    local.getMonth(),
    local.getDate(),
    s.hour,
    minute,
    0,
    0
  );
  let t = localTarget.getTime();
  if (t <= now) {
    const next = new Date(localTarget);
    next.setDate(next.getDate() + 1);
    t = next.getTime();
  }
  return t;
}

export function nextRunTime(now: number, schedule: JobSchedule) {
  return computeNextRunFrom(now, schedule);
}

async function ensureContentSourcesRegistered() {
  const manager = getContentSourceManager();
  if (isDatabaseContentAuthority()) return manager;
  const sources = manager.getSources();
  if (sources.length > 0) return manager;

  if (isLocalContentEnabled()) {
    const basePath = SYSTEM_CONFIG.local.basePath;
    if (!basePath) {
      throw new Error("Local content source reported as enabled but base path is missing.");
    }
    const localConfig = LocalContentSource.createDefaultConfig("local", 50, {
      contentPath: basePath,
    });
    const localSource = new LocalContentSource(localConfig);
    await manager.registerSource(localSource);
  }
  return manager;
}

export const jobDefinitions: JobDefinition[] = [
  {
    key: "incremental-sync",
    name: "定时增量同步",
    description: "每30分钟增量同步内容源",
    schedule: { kind: "interval", everyMs: 30 * 60 * 1000 },
    run: async (log, context) => {
      if (isDatabaseContentAuthority()) {
        log.info("sync_skipped", { reason: "database-authority" });
        return;
      }
      const manager = await ensureContentSourcesRegistered();
      const sources = manager.getSources();
      if (sources.length === 0) {
        log.info("sync_skipped", { reason: "no_sources" });
        return;
      }
      const abortSync = () => {
        void manager.cancelSync();
      };
      context?.signal?.addEventListener("abort", abortSync, { once: true });
      log.info("sync_started");
      try {
        const res = await manager.syncAll(false);
        const noSourcesError =
          res.errors.length > 0 &&
          res.errors.every((err) =>
            typeof err.message === "string" ? err.message.includes("没有启用的内容源") : false
          );
        if (noSourcesError) {
          log.info("sync_skipped", { reason: "no_sources" });
          return;
        }

        log.info("sync_completed", {
          stats: res.stats,
          errors: res.errors,
          warnings: res.warnings ?? [],
        });
        if (res.errors.length > 0) {
          log.error("sync_errors", {
            count: res.errors.length,
            samples: res.errors.slice(0, 3),
          });
        }
      } finally {
        context?.signal?.removeEventListener("abort", abortSync);
      }
    },
  },
  {
    key: "incremental-vectorize",
    name: "定时增量向量化",
    description: "每1小时对增量内容进行向量化",
    schedule: { kind: "interval", everyMs: 60 * 60 * 1000 },
    run: async (log, context) => {
      log.info("vectorization_started", { mode: "incremental" });
      const { stats } = await vectorizeAll({ isFull: false, signal: context?.signal });
      log.info("vectorization_completed", {
        processed: stats.processed,
        success: stats.success,
        failed: stats.failed,
      });
      if (stats.failed > 0) {
        log.error("vectorization_failures", { failed: stats.failed });
      }
    },
  },
  {
    key: "ai-usage-maintenance",
    name: "AI 用量维护",
    description: "每天汇总 AI 用量并清理九十天前的明细",
    schedule: { kind: "dailyAt", hour: 2, minute: 0 },
    run: async (log) => {
      const result = await runAiUsageMaintenance();
      log.info("ai_usage_maintenance_completed", {
        rollupDays: result.rollups.length,
        rollupRecords: result.rollups.reduce((total, rollup) => total + rollup.records, 0),
        rollupDimensions: result.rollups.reduce((total, rollup) => total + rollup.dimensions, 0),
        deletedDetails: result.cleanup.deleted,
      });
    },
  },
  {
    key: "cleanup-job-logs",
    name: "清理执行日志",
    description: "每天清理7天前的任务执行日志",
    schedule: { kind: "dailyAt", hour: 3, minute: 0 },
    run: async (log) => {
      // 实际清理在 scheduler 内部统一处理（删除文件并回写 DB 标记）
      log.info("cleanup_scheduled", { keepDays: 7 });
    },
  },
  {
    key: "content-revision-prune",
    name: "清理内容修订历史",
    description: "每天清理三十天前的内容修订，并级联删除其文件根",
    schedule: { kind: "dailyAt", hour: 4, minute: 0 },
    run: async (log) => {
      const result = await pruneContentRevisions();
      log.info("content_revisions_pruned", {
        deleted: result.deleted,
        cutoff: new Date(result.cutoff).toISOString(),
        retentionMs: CONTENT_REVISION_RETENTION_MS,
      });
    },
  },
  {
    key: "project-entry-status",
    name: "项目入口状态检查",
    description: "启动时检查一次，之后每6小时检查共享目录中的外部入口",
    schedule: { kind: "interval", everyMs: 6 * 60 * 60 * 1000 },
    runOnStart: true,
    run: async (log, context) => {
      log.info("project_status_started");
      const result = await runProjectStatusCheck(context?.triggeredBy ?? "scheduler", {
        schedulerOwnerToken: context?.schedulerOwnerToken,
        signal: context?.signal,
      });
      log.info("project_status_completed", result);
    },
  },
  {
    key: "tags-backfill",
    name: "标签回填",
    description: "按写入规则重建存量标签；定时只巡检并记录漂移，手动触发才写入",
    schedule: { kind: "dailyAt", hour: 4, minute: 30 },
    run: async (log, context) => {
      // 定时只读：按天写入会把写路径缺陷掩盖成「数据自己好了」，人工触发才改数据。
      const mode = context?.triggeredBy === "manual" ? "apply" : "dry-run";
      const result = runTagBackfill({
        dbPath: path.resolve(process.cwd(), process.env.DB_PATH || "./sqlite.db"),
        backupDir: path.join(resolveJobLogsBaseDir(), "tag-backfill"),
        mode,
      });
      const counts = {
        candidateTags: result.candidateTags,
        changedRows: result.changedRows,
        filled: result.filled,
        dropped: result.dropped,
        renamed: result.renamed,
        bodyRewrites: result.bodyRewrites,
        orphanGroups: result.orphanGroups,
      };
      if (mode === "dry-run") {
        if (result.changedRows > 0 || result.orphanGroups > 0) {
          log.error("tag_backfill_drift", counts);
        } else {
          log.info("tag_backfill_clean", counts);
        }
        return;
      }
      log.info("tag_backfill_applied", {
        ...counts,
        appliedRows: result.appliedRows,
        backup: result.backupPath,
      });
    },
  },
];
