import { useSearch } from "@tanstack/react-router";
import { useMemo } from "react";
import type {
  ContentRevisionActorKind,
  ContentRevisionChangeKind,
  ContentRevisionDomain,
} from "@/server/services/content-revision-service";
import type { DateRangeValue } from "~/components/date-range-picker";

/** Display names shared by the revision list and the revision detail page. */
export const DOMAIN_LABELS = {
  post: "文章",
  project: "项目",
  memo: "Memo",
  playbook_topic: "Playbook 主题",
  playbook_project: "Playbook 项目",
  playbook_policy: "Playbook 策略",
} satisfies Record<ContentRevisionDomain, string>;

export const CHANGE_LABELS = {
  create: "创建",
  update: "更新",
  publish: "发布",
  unpublish: "取消发布",
  archive: "归档",
  restore: "恢复",
  delete: "删除",
  repo_pull: "仓库拉取",
  repo_remote_delete: "仓库删除",
  create_draft: "新建草稿",
  update_draft: "更新草稿",
  withdraw: "撤回草稿",
  publish_batch: "批次发布",
  pull: "拉取",
  rollback: "回滚",
} satisfies Record<ContentRevisionChangeKind, string>;

export const ACTOR_LABELS = {
  admin: "管理员",
  mcp: "MCP",
  assistant: "助手",
  command: "命令",
  system: "系统",
} satisfies Record<ContentRevisionActorKind, string>;

/** Filters that describe the list query; the URL search is their only state. */
export interface HistorySearch {
  domain?: ContentRevisionDomain;
  changeKind?: ContentRevisionChangeKind;
  slug?: string;
  from?: number;
  to?: number;
}

export function label(map: Record<string, string>, value: string) {
  return map[value] ?? value;
}

/** Narrows an untrusted string to one of `map`'s keys, so unknown values never reach the API. */
export function enumValue<T extends string>(map: Record<T, string>, value: unknown): T | undefined {
  return typeof value === "string" && Object.hasOwn(map, value) ? (value as T) : undefined;
}

function readTime(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  // The API takes epoch milliseconds; a fraction would fail its integer schema.
  return Number.isInteger(parsed) ? parsed : undefined;
}

/** Drops unknown filters so an edited URL cannot reach the API as an invalid enum. */
export function normalizeHistorySearch(input: Record<string, unknown>): HistorySearch {
  const search: HistorySearch = {};
  const domain = enumValue(DOMAIN_LABELS, input.domain);
  if (domain) search.domain = domain;
  const changeKind = enumValue(CHANGE_LABELS, input.changeKind);
  if (changeKind) search.changeKind = changeKind;
  if (typeof input.slug === "string" && input.slug.trim()) {
    search.slug = input.slug.trim();
  }
  const from = readTime(input.from);
  const to = readTime(input.to);
  if (from !== undefined && to !== undefined && from <= to) {
    search.from = from;
    search.to = to;
  }
  return search;
}

/** The picker only presents a completed range; a half range would hide rows. */
export function historyRange(search: HistorySearch): DateRangeValue | null {
  if (search.from === undefined || search.to === undefined) return null;
  return { start: search.from, end: search.to };
}

/** One key per filter combination, used to remember the list scroll position. */
export function historySearchKey(search: HistorySearch): string {
  return JSON.stringify([
    search.domain ?? null,
    search.changeKind ?? null,
    search.slug ?? null,
    search.from ?? null,
    search.to ?? null,
  ]);
}

/**
 * Route validation only merges defaults and keeps unknown parameters, so both
 * pages normalize the raw search before it reaches the API or a link.
 */
export function useHistorySearch(): HistorySearch {
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  return useMemo(() => normalizeHistorySearch(raw), [raw]);
}
