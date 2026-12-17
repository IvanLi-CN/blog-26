import { useId } from "react";
import type { SearchMode, SearchReason } from "@/lib/search/settings";
import { cn } from "@/lib/utils";

const fallbackReasonMessages: Record<SearchReason, string> = {
  "explicit-query": "此查询使用精确检索语法。",
  disabled: "AI 检索已停用。",
  unconfigured: "AI 模型尚未配置。",
  unvalidated: "AI 检索尚未通过质量验证。",
  timeout: "AI 检索超时。",
  "invalid-output": "AI 返回的结果未通过校验。",
  "budget-exceeded": "已达到检索资源预算。",
  unavailable: "AI 检索暂不可用。",
  "empty-query": "没有可检索的关键词。",
};

export function SearchModeFallbackNote({
  mode,
  effectiveMode,
  reason,
  isLoading = false,
}: {
  mode: SearchMode;
  effectiveMode?: SearchMode;
  reason?: SearchReason;
  isLoading?: boolean;
}) {
  if (isLoading || effectiveMode !== "keyword" || mode === "keyword") return null;
  return (
    <p
      role="status"
      data-search-fallback
      className="text-xs leading-5 text-[color:var(--nature-text-soft)]"
    >
      已使用原始关键词搜索。
      {fallbackReasonMessages[reason ?? "unavailable"]}
    </p>
  );
}

export default function SearchModeControl({
  mode,
  onModeChange,
  disabled = false,
}: {
  mode: SearchMode;
  onModeChange?: (mode: SearchMode) => void;
  disabled?: boolean;
}) {
  const switchId = useId();
  const interactive = !disabled && Boolean(onModeChange);
  const ragEnabled = mode === "rag";
  return (
    <div className="flex items-center gap-3">
      <label
        htmlFor={switchId}
        className={cn(
          "text-sm font-semibold",
          interactive ? "cursor-pointer" : "cursor-not-allowed"
        )}
      >
        智能搜索
      </label>
      <span className="relative inline-flex h-11 w-[3.1rem] shrink-0 items-center justify-center">
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          data-search-mode-switch
          checked={ragEnabled}
          aria-checked={ragEnabled}
          disabled={!interactive}
          onChange={(event) => onModeChange?.(event.target.checked ? "rag" : "keyword")}
          className="nature-switch-input peer absolute inset-0 m-0 cursor-inherit opacity-0"
        />
        <span
          className="nature-switch pointer-events-none"
          data-state={ragEnabled ? "checked" : "unchecked"}
          aria-disabled={interactive ? "false" : "true"}
        />
      </span>
    </div>
  );
}
