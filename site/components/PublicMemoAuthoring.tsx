"use client";

import { ClippingDetail } from "@clipping-reader";
import { useCallback, useEffect, useRef, useState } from "react";
import CommentSectionWithProvider from "@/components/comments/CommentSectionWithProvider";
import MarkdownRenderer from "@/components/common/MarkdownRenderer";
import type { ClippingArticle } from "@/components/memos/ClippingDetail";
import { MemoTypeBadge } from "@/components/memos/MemoTypeBadge";
import { QuickMemoEditModal } from "@/components/memos/QuickMemoEditModal";
import { type QuickMemoData, QuickMemoEditor } from "@/components/memos/QuickMemoEditor";
import Icon from "@/components/ui/Icon";
import {
  buildMemoExcerpt,
  MEMO_EXCERPT_MAX_LENGTH,
  stripMatchingLeadingTitleHeading,
  toMemoTitleText,
} from "@/lib/markdown-utils";
import type { ClippingReading } from "@/lib/memo-clipping";
import { getMemoPresentation } from "@/lib/memo-presentation";
import { normalizePublicErrorCode, publicErrorMessage } from "@/lib/public-error-presets";
import type { PublicMediaContext } from "@/lib/public-media";
import { webDemoFetch } from "@/lib/web-demo-fetch";
import { WEB_DEMO_STATE_EVENT } from "@/lib/web-demo-runtime";
import {
  adminMemoRecordSchema,
  parseMemoPage,
  publicMemoCardSchema,
  toMemoCardRecord,
} from "../lib/memo-pagination";
import { toPublicApiUrl, toPublicSitePath } from "../lib/runtime-urls";
import type { MemoCardRecord } from "./MemoCard";
import MemoCardRichPreview, { hasMemoCardLinkPreview } from "./MemoCardRichPreview";
import { MEMO_PAGE_SIZE } from "./MemoPagination";
import MemoTimeline from "./MemoTimeline";
import VirtualizedMemoList from "./VirtualizedMemoList";

type PublicMemoRecord = {
  id: string;
  slug: string;
  title?: string | null;
  content: string;
  excerpt?: string | null;
  isPublic: boolean;
  canComment?: boolean;
  draft?: boolean;
  tags: string[];
  filePath?: string;
  source?: string;
  clipping?: ClippingReading;
  canDiscuss?: boolean;
  authoredContent?: string;
  authoredTitle?: string;
  createdAt?: string;
  publishedAt?: string | null;
  updatedAt?: string | null;
};

type PublicMemoListResponse = {
  items?: PublicMemoRecord[];
  memos?: PublicMemoRecord[];
  hasMore?: boolean;
  nextCursor?: string | null;
  hasPrevious?: boolean;
  previousCursor?: string | null;
};

class PublicRequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "PublicRequestError";
  }
}

function withMemoExcerpt(memo: PublicMemoRecord): PublicMemoRecord {
  return {
    ...memo,
    excerpt: memo.excerpt ?? buildMemoExcerpt(memo.content, memo.title, MEMO_EXCERPT_MAX_LENGTH),
  };
}

function sameMemo(left: PublicMemoRecord, right: PublicMemoRecord) {
  return left.id === right.id || left.slug === right.slug;
}

function sameMemoSnapshot(left: PublicMemoRecord, right: PublicMemoRecord) {
  return (
    (left.title?.trim() || null) === (right.title?.trim() || null) &&
    left.isPublic === right.isPublic &&
    left.tags.join("\u0000") === right.tags.join("\u0000") &&
    left.content === right.content
  );
}

function uniqueMemos(memos: PublicMemoRecord[]) {
  const seen = new Set<string>();
  return memos.filter((memo) => {
    const key = memo.id || memo.slug;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

type PublicAuthUser = {
  id: string;
  nickname: string;
  email: string;
  avatarUrl: string;
  isAdmin: boolean;
};

async function requestJson<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
  init?.signal?.throwIfAborted();
  const response = await webDemoFetch(input, {
    credentials: "include",
    ...init,
  });
  const payload = await response.json().catch(() => null);
  init?.signal?.throwIfAborted();
  if (!response.ok) {
    const errorPayload = payload as { error?: string | { message?: string } } | null;
    const message =
      typeof errorPayload?.error === "string"
        ? errorPayload.error
        : publicErrorMessage(normalizePublicErrorCode(null, response.status));
    throw new PublicRequestError(message, response.status);
  }
  return payload as T;
}

function useMemoRequest() {
  const controller = useRef(new AbortController());
  useEffect(() => {
    controller.current = new AbortController();
    const current = controller.current;
    const cancel = () => current.abort();
    document.addEventListener("astro:before-swap", cancel);
    return () => {
      document.removeEventListener("astro:before-swap", cancel);
      cancel();
    };
  }, []);
  return useCallback(
    <T,>(input: RequestInfo | URL, init?: RequestInit) =>
      requestJson<T>(input, { ...init, signal: controller.current.signal }),
    []
  );
}

function useAdminTagSuggestions(enabled: boolean) {
  const readJson = useMemoRequest();
  const [suggestions, setSuggestions] = useState<string[]>([]);
  useEffect(() => {
    if (!enabled) {
      setSuggestions([]);
      return;
    }
    let active = true;
    void readJson<{ tagSummaries?: Array<{ name?: string }> }>(
      toPublicApiUrl("/api/admin/tags/overview")
    )
      .then((data) => {
        if (!active) return;
        setSuggestions(
          (data.tagSummaries ?? [])
            .map((item) => item.name)
            .filter((name): name is string => typeof name === "string" && name.length > 0)
        );
      })
      .catch(() => {
        if (active) setSuggestions([]);
      });
    return () => {
      active = false;
    };
  }, [enabled, readJson]);
  return suggestions;
}

export function usePublicMemoAuth(initialIsAdmin = false) {
  const readJson = useMemoRequest();
  const requestGeneration = useRef(0);
  const [user, setUser] = useState<PublicAuthUser | null>(
    initialIsAdmin
      ? { id: "ssr-admin", nickname: "admin", email: "", avatarUrl: "", isAdmin: true }
      : null
  );
  const [isLoading, setIsLoading] = useState(!initialIsAdmin);
  const [isResolved, setIsResolved] = useState(false);
  const [isInitialAuthPending, setIsInitialAuthPending] = useState(true);

  const refetch = useCallback(() => {
    const isInitialRequest = requestGeneration.current === 0;
    const generation = ++requestGeneration.current;
    if (!isInitialRequest) {
      setUser(null);
      setIsInitialAuthPending(false);
    }
    setIsLoading(true);
    setIsResolved(false);
    void readJson<PublicAuthUser | null>(toPublicApiUrl("/api/public/auth/me"))
      .then((nextUser) => {
        if (generation !== requestGeneration.current) return;
        setUser(nextUser);
      })
      .catch(() => {
        if (generation !== requestGeneration.current) return;
        setUser(null);
      })
      .finally(() => {
        if (generation !== requestGeneration.current) return;
        setIsInitialAuthPending(false);
        setIsLoading(false);
        setIsResolved(true);
      });
  }, [readJson]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  useEffect(() => {
    const handleWebDemoStateChange = (event: Event) => {
      const changed = (event as CustomEvent<{ changed?: string[] }>).detail?.changed ?? [];
      if (changed.includes("persona")) refetch();
    };
    window.addEventListener(WEB_DEMO_STATE_EVENT, handleWebDemoStateChange);
    return () => window.removeEventListener(WEB_DEMO_STATE_EVENT, handleWebDemoStateChange);
  }, [refetch]);

  return {
    user,
    isAdmin: user?.isAdmin || false,
    isLoading,
    isResolved,
    isInitialAuthPending,
    refetch,
  };
}

function buildPreviewHref(slug: string) {
  return `/admin/preview/memos/${encodeURIComponent(slug)}`;
}

function buildMemoDetailHref(slug: string) {
  return toPublicSitePath(`/memos/${encodeURIComponent(slug)}`) ?? "/memos";
}

function useHideStaticSnapshot(selector: string, active: boolean) {
  useEffect(() => {
    if (!active || typeof document === "undefined") {
      return undefined;
    }

    const elements = Array.from(document.querySelectorAll<HTMLElement>(selector));
    const previous = elements.map((element) => element.style.display);
    for (const element of elements) {
      element.style.display = "none";
    }

    return () => {
      elements.forEach((element, index) => {
        element.style.display = previous[index] ?? "";
      });
    };
  }, [active, selector]);
}

function normalizeMemoPage(payload: unknown, direction: "newer" | "older") {
  return parseMemoPage(payload, direction, adminMemoRecordSchema, true);
}

function PublicMemoCard({
  memo,
  isLast,
  onEdit,
}: {
  memo: PublicMemoRecord;
  isLast: boolean;
  onEdit: (memo: PublicMemoRecord) => void;
}) {
  const presentation = getMemoPresentation(memo);
  const titleText = toMemoTitleText(memo.title);
  const hasLinkPreview = hasMemoCardLinkPreview(memo.content, memo.title);
  return (
    <article
      className="nature-timeline-item nature-mobile-reading-row"
      data-is-last={isLast}
      data-testid="admin-live-memo-card"
      data-id={memo.id}
      data-slug={memo.slug}
      data-source={memo.source ?? "local"}
      data-content-kind={presentation.kind}
    >
      <div className="nature-timeline-rail" aria-hidden="true">
        <div className="nature-timeline-node text-[color:var(--nature-secondary)]">
          <Icon name={presentation.icon} className="h-5 w-5" />
        </div>
        {!isLast ? <div className="nature-timeline-connector" /> : null}
      </div>
      <div className="nature-timeline-content">
        <div className="nature-panel nature-timeline-card px-4 py-4 sm:px-6 sm:py-5">
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-[color:var(--nature-text-soft)]">
            <span className="nature-timeline-type-icon inline-flex h-6 w-6 items-center justify-center rounded-full bg-[rgba(var(--nature-secondary-rgb),0.16)] text-[color:var(--nature-secondary)]">
              <Icon name={presentation.icon} className="h-3.5 w-3.5" />
            </span>
            {presentation.kind === "clipping" ? (
              <span className="sr-only sm:hidden">{presentation.label}</span>
            ) : null}
            <span
              className={`nature-chip ${memo.isPublic ? "nature-chip-info" : "nature-chip-warning"}`}
              data-testid={memo.isPublic ? "public-indicator" : "private-indicator"}
            >
              {memo.isPublic ? "Public" : "Draft / Private"}
            </span>
          </div>
          {titleText ? <h2 className="memo-title">{titleText}</h2> : null}
          {hasLinkPreview ? (
            <MemoCardRichPreview
              content={memo.content}
              title={memo.title}
              articlePath={memo.filePath}
              memoSlug={memo.slug}
            />
          ) : memo.excerpt ? (
            <p className={titleText ? "memo-excerpt" : "memo-excerpt memo-excerpt--flush"}>
              {memo.excerpt}
            </p>
          ) : null}
          {memo.clipping?.targetUrl ? (
            <a
              href={memo.clipping.targetUrl}
              target="_blank"
              rel="nofollow noopener noreferrer"
              className="nature-button nature-button-outline mt-3 min-h-11"
            >
              打开原网页 ↗
            </a>
          ) : null}
          <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
            <div
              className="min-w-0 flex flex-1 flex-wrap gap-2"
              data-testid="admin-live-memo-content"
            >
              {presentation.tags.map((tag) => (
                <span key={`${memo.id}-${tag}`} className="nature-chip">
                  #{tag}
                </span>
              ))}
            </div>
            <div
              className="flex w-full shrink-0 items-center justify-end gap-2 sm:w-auto"
              data-testid="admin-live-memo-actions"
            >
              <a
                className="nature-icon-button inline-flex min-h-11 min-w-11 shrink-0 p-0"
                href={buildMemoDetailHref(memo.slug)}
                aria-label="查看详情"
                title={presentation.kind === "clipping" ? "查看剪藏详情" : "查看 Memo 详情"}
              >
                <Icon name="tabler:eye" className="h-5 w-5" />
              </a>
              <button
                type="button"
                className="nature-icon-button inline-flex min-h-11 min-w-11 shrink-0 p-0"
                data-testid="admin-live-memo-edit"
                aria-label={`编辑 ${presentation.kind === "clipping" ? "剪藏" : "Memo"}`}
                title={`编辑 ${presentation.kind === "clipping" ? "剪藏" : "Memo"}`}
                onClick={() => onEdit(memo)}
              >
                <Icon name="tabler:edit" className="h-5 w-5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}

export function PublicMemoComposerIsland({
  localSourceEnabled = true,
  localMemoRootPath,
  initialIsAdmin = false,
  initialMemos = [],
  refreshOnMount = false,
  initialEditSlug = null,
  initialHasMore = false,
  initialNextCursor = null,
  initialHasNewer = false,
  initialPreviousCursor = null,
}: {
  localSourceEnabled?: boolean;
  localMemoRootPath?: string;
  initialIsAdmin?: boolean;
  initialMemos?: PublicMemoRecord[];
  refreshOnMount?: boolean;
  initialEditSlug?: string | null;
  initialHasMore?: boolean;
  initialNextCursor?: string | null;
  initialHasNewer?: boolean;
  initialPreviousCursor?: string | null;
}) {
  const readJson = useMemoRequest();
  const { user, isAdmin, isLoading } = usePublicMemoAuth(initialIsAdmin);
  const tagSuggestions = useAdminTagSuggestions(isAdmin);
  const [memos, setMemos] = useState<PublicMemoRecord[]>(initialMemos);
  const [isListLoading, setIsListLoading] = useState(initialIsAdmin && initialMemos.length === 0);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isLoadingNewer, setIsLoadingNewer] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [newerError, setNewerError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(initialIsAdmin ? initialHasMore : false);
  const [hasNewer, setHasNewer] = useState(initialIsAdmin ? initialHasNewer : false);
  const [nextCursor, setNextCursor] = useState<string | null>(
    initialIsAdmin ? initialNextCursor : null
  );
  const [previousCursor, setPreviousCursor] = useState<string | null>(
    initialIsAdmin ? initialPreviousCursor : null
  );
  const [creationFeedback, setCreationFeedback] = useState<string | null>(null);
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const [editingMemo, setEditingMemo] = useState<PublicMemoRecord | null>(null);
  const [isEditLoading, setIsEditLoading] = useState(false);
  const [isEditSaving, setIsEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const listRequestId = useRef(0);
  const listMutationVersion = useRef(0);
  const recentCreatedMemos = useRef(new Map<string, PublicMemoRecord>());
  const deferredMemos = useRef<PublicMemoRecord[]>([]);
  const editRequestId = useRef(0);
  const editReturnScrollY = useRef<number | null>(null);
  const autoOpenedEditSlug = useRef<string | null>(null);
  const loadingAppendCursor = useRef<string | null>(null);
  const pageRequestInFlight = useRef(false);
  const inFlightPageDirection = useRef<"newer" | "older" | null>(null);
  const queuedOppositePage = useRef<{
    cursor: string;
    direction: "newer" | "older";
    append?: boolean;
  } | null>(null);
  const refreshQueuedAfterPage = useRef(false);
  const requestMemoPageRef = useRef<
    | ((request: {
        cursor?: string;
        direction?: "newer" | "older";
        append?: boolean;
      }) => Promise<void>)
    | null
  >(null);
  const [listErrorPhase, setListErrorPhase] = useState<"initial" | "append" | null>(null);
  const [publicFallbackMemos, setPublicFallbackMemos] = useState<MemoCardRecord[]>([]);
  const [publicFallbackHasMore, setPublicFallbackHasMore] = useState(false);
  const [publicFallbackNextCursor, setPublicFallbackNextCursor] = useState<string | null>(null);
  const [publicFallbackHasNewer, setPublicFallbackHasNewer] = useState(false);
  const [publicFallbackPreviousCursor, setPublicFallbackPreviousCursor] = useState<string | null>(
    null
  );
  const [publicFallbackLoading, setPublicFallbackLoading] = useState(initialIsAdmin);
  const [publicFallbackError, setPublicFallbackError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialIsAdmin || isLoading || isAdmin) return;
    let active = true;
    setPublicFallbackLoading(true);
    setPublicFallbackError(null);
    void readJson<PublicMemoListResponse>(
      toPublicApiUrl("/api/public/memos?publicOnly=true&limit=10")
    )
      .then((result) => {
        if (!active) return;
        const page = parseMemoPage(result, "older", publicMemoCardSchema);
        setPublicFallbackMemos(page.memos.map(toMemoCardRecord));
        setPublicFallbackHasMore(page.hasMore);
        setPublicFallbackNextCursor(page.nextCursor);
        setPublicFallbackHasNewer(page.hasPrevious);
        setPublicFallbackPreviousCursor(page.previousCursor);
      })
      .catch((error) => {
        if (!active) return;
        setPublicFallbackError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (active) setPublicFallbackLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialIsAdmin, isAdmin, isLoading, readJson]);

  const requestMemoPage = useCallback(
    async ({
      cursor,
      direction = "older",
      append = false,
    }: {
      cursor?: string;
      direction?: "newer" | "older";
      append?: boolean;
    }) => {
      if (pageRequestInFlight.current) {
        if (!cursor && direction === "older" && !append) {
          refreshQueuedAfterPage.current = true;
        } else if (cursor && direction !== inFlightPageDirection.current) {
          queuedOppositePage.current = { cursor, direction, append };
        }
        return;
      }
      pageRequestInFlight.current = true;
      inFlightPageDirection.current = direction;
      const appendCursor = cursor ?? null;
      if (append && appendCursor && loadingAppendCursor.current === appendCursor) {
        pageRequestInFlight.current = false;
        inFlightPageDirection.current = null;
        return;
      }
      if (append && appendCursor) loadingAppendCursor.current = appendCursor;
      if (!append) loadingAppendCursor.current = null;
      const requestId = ++listRequestId.current;
      const mutationVersion = listMutationVersion.current;
      if (direction === "newer") setNewerError(null);
      else {
        setListError(null);
        setListErrorPhase(null);
      }
      setIsListLoading(direction === "older" && !append);
      setIsLoadingMore(direction === "older" && append);
      setIsLoadingNewer(direction === "newer");

      const params = new URLSearchParams({
        publicOnly: "false",
        limit: String(MEMO_PAGE_SIZE),
        direction,
      });
      if (cursor) params.set("cursor", cursor);

      try {
        const result = await readJson<PublicMemoListResponse>(
          toPublicApiUrl(`/api/public/memos?${params.toString()}`)
        );
        if (requestId !== listRequestId.current) return;
        if (mutationVersion !== listMutationVersion.current) return;
        const page = normalizeMemoPage(result, direction);
        const serverMemos = page.memos.map((memo) => {
          const createdEntry = Array.from(recentCreatedMemos.current.entries()).find(
            ([, created]) => sameMemo(created, memo)
          );
          if (!createdEntry) return withMemoExcerpt(memo);
          if (sameMemoSnapshot(createdEntry[1], memo)) {
            recentCreatedMemos.current.delete(createdEntry[0]);
            return withMemoExcerpt(memo);
          }
          return createdEntry[1];
        });

        if (direction === "newer") {
          setMemos((current) => uniqueMemos([...serverMemos, ...current]));
          setHasNewer(page.hasMore);
          setPreviousCursor(page.previousCursor);
        } else if (!append) {
          const missingCreated = Array.from(recentCreatedMemos.current.values()).reverse();
          const combined = uniqueMemos([
            ...missingCreated,
            ...serverMemos.filter(
              (memo) => !missingCreated.some((created) => sameMemo(created, memo))
            ),
          ]);
          const visible = combined.slice(0, MEMO_PAGE_SIZE);
          deferredMemos.current = combined.slice(MEMO_PAGE_SIZE);
          setMemos(visible);
          setHasMore(page.hasMore || deferredMemos.current.length > 0);
          setHasNewer(page.hasPrevious);
          setPreviousCursor(page.previousCursor);
        } else {
          const continuation = [...deferredMemos.current, ...serverMemos];
          deferredMemos.current = [];
          setMemos((current) => uniqueMemos([...current, ...continuation]));
          setHasMore(page.hasMore);
        }
        if (direction === "older") setNextCursor(page.nextCursor);
      } catch (error) {
        if (
          requestId === listRequestId.current &&
          mutationVersion === listMutationVersion.current
        ) {
          const message = error instanceof Error ? error.message : String(error);
          if (direction === "newer") setNewerError(message);
          else {
            setListError(message);
            setListErrorPhase(append ? "append" : "initial");
          }
        }
      } finally {
        pageRequestInFlight.current = false;
        inFlightPageDirection.current = null;
        if (append && appendCursor && loadingAppendCursor.current === appendCursor) {
          loadingAppendCursor.current = null;
        }
        const isCurrentRequest = requestId === listRequestId.current;
        const shouldRefresh = isCurrentRequest && refreshQueuedAfterPage.current;
        refreshQueuedAfterPage.current = false;
        const queuedPage = isCurrentRequest ? queuedOppositePage.current : null;
        queuedOppositePage.current = null;
        if (isCurrentRequest) {
          setIsListLoading(false);
          setIsLoadingMore(false);
          setIsLoadingNewer(false);
        }
        if (shouldRefresh) void requestMemoPageRef.current?.({});
        else if (isCurrentRequest && queuedPage) {
          void requestMemoPageRef.current?.(queuedPage);
        }
      }
    },
    [readJson]
  );
  requestMemoPageRef.current = requestMemoPage;

  useEffect(() => {
    if (!isAdmin) return;
    if (!refreshOnMount && initialIsAdmin && initialMemos.length > 0) return;
    void requestMemoPage({});
    return () => {
      listRequestId.current += 1;
    };
  }, [initialIsAdmin, initialMemos.length, isAdmin, refreshOnMount, requestMemoPage]);

  const refreshList = useCallback(() => {
    void requestMemoPage({});
  }, [requestMemoPage]);

  const handleSave = useCallback(
    async (data: QuickMemoData) => {
      setCreationFeedback(null);
      const result = await readJson<PublicMemoRecord>(toPublicApiUrl("/api/public/memos"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(data),
      });
      const createdMemo = withMemoExcerpt(result);
      recentCreatedMemos.current.set(createdMemo.id || createdMemo.slug, createdMemo);
      listMutationVersion.current += 1;
      setCreationFeedback(
        data.isPublic
          ? "公开 Memo 已保存；公开时间线将在下次发布后更新。"
          : "私有 Memo 已保存，仅管理员可见。"
      );
      setHasMore(false);
      setHasNewer(false);
      deferredMemos.current = [];
      setMemos((current) =>
        [createdMemo, ...current.filter((memo) => !sameMemo(memo, createdMemo))].slice(
          0,
          MEMO_PAGE_SIZE
        )
      );
      setNextCursor(null);
      setPreviousCursor(null);
      void requestMemoPage({});
    },
    [readJson, requestMemoPage]
  );

  const handleEdit = useCallback(
    async (memo: PublicMemoRecord) => {
      const requestId = ++editRequestId.current;
      editReturnScrollY.current = window.scrollY;
      setEditingSlug(memo.slug);
      setEditingMemo(null);
      setIsEditLoading(true);
      setEditError(null);
      try {
        const fullMemo = await readJson<PublicMemoRecord>(
          toPublicApiUrl(`/api/public/memos/${encodeURIComponent(memo.slug)}`)
        );
        if (requestId === editRequestId.current) setEditingMemo(fullMemo);
      } catch (error) {
        if (requestId === editRequestId.current) {
          setEditError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (requestId === editRequestId.current) setIsEditLoading(false);
      }
    },
    [readJson]
  );

  useEffect(() => {
    if (!initialEditSlug) {
      autoOpenedEditSlug.current = null;
      return;
    }
    if (!isAdmin || autoOpenedEditSlug.current === initialEditSlug) return;

    autoOpenedEditSlug.current = initialEditSlug;
    const memo =
      memos.find((item) => item.slug === initialEditSlug) ??
      ({
        id: initialEditSlug,
        slug: initialEditSlug,
        content: "",
        isPublic: true,
        tags: [],
      } satisfies PublicMemoRecord);
    void handleEdit(memo);
  }, [handleEdit, initialEditSlug, isAdmin, memos]);

  const closeEdit = useCallback(() => {
    const returnScrollY = editReturnScrollY.current;
    editRequestId.current += 1;
    editReturnScrollY.current = null;
    setEditingSlug(null);
    setEditingMemo(null);
    setIsEditLoading(false);
    setEditError(null);
    if (returnScrollY !== null) {
      window.requestAnimationFrame(() => {
        window.scrollTo(0, returnScrollY);
        window.requestAnimationFrame(() => window.scrollTo(0, returnScrollY));
      });
    }
  }, []);

  const saveEditedMemo = useCallback(
    async (values: { content: string; isPublic: boolean }) => {
      if (!editingMemo || !editingSlug) throw new Error("Memo 尚未加载完成，请重试。");
      setEditError(null);
      setIsEditSaving(true);
      try {
        const updated = await readJson<PublicMemoRecord>(
          toPublicApiUrl(`/api/public/memos/${encodeURIComponent(editingSlug)}`),
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              id: editingMemo.id,
              content: values.content,
              isPublic: values.isPublic,
              title: editingMemo.authoredTitle ?? editingMemo.title ?? "",
              tags: editingMemo.tags,
            }),
          }
        );
        const updatedMemo = withMemoExcerpt({
          ...editingMemo,
          ...updated,
          excerpt: buildMemoExcerpt(updated.content, updated.title, MEMO_EXCERPT_MAX_LENGTH),
        });
        listMutationVersion.current += 1;
        setEditingMemo(updatedMemo);
        setMemos((current) =>
          current.map((memo) => (sameMemo(memo, updatedMemo) ? { ...memo, ...updatedMemo } : memo))
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setEditError(message);
        throw error;
      } finally {
        setIsEditSaving(false);
      }
    },
    [editingMemo, editingSlug, readJson]
  );

  const isListBusy = isListLoading || isLoadingMore || isLoadingNewer;
  const emptyMessage = isListLoading
    ? "正在加载实时 Memo 列表…"
    : listError
      ? "暂时无法加载实时 Memo。"
      : "当前没有可管理的 Memo。";

  const loadNewerMemoPage = useCallback(() => {
    if (previousCursor) {
      return requestMemoPage({ cursor: previousCursor, direction: "newer" });
    }
  }, [previousCursor, requestMemoPage]);

  const loadNextMemoPage = useCallback(async () => {
    if (nextCursor) {
      await requestMemoPage({ cursor: nextCursor, append: true });
      return;
    }
    if (deferredMemos.current.length > 0) {
      setMemos((current) => uniqueMemos([...current, ...deferredMemos.current]));
      deferredMemos.current = [];
      setHasMore(false);
    }
  }, [nextCursor, requestMemoPage]);

  const retryMemoPage = useCallback(() => {
    if (listErrorPhase === "append" && nextCursor) {
      return requestMemoPage({ cursor: nextCursor, append: true });
    }
    return requestMemoPage({});
  }, [listErrorPhase, nextCursor, requestMemoPage]);
  const retryNewerMemoPage = useCallback(() => {
    if (previousCursor) {
      return requestMemoPage({ cursor: previousCursor, direction: "newer" });
    }
  }, [previousCursor, requestMemoPage]);

  if (isLoading && !user) return null;

  if (!isAdmin) {
    if (publicFallbackLoading) {
      return (
        <p className="nature-muted mb-8" role="status">
          正在加载公开 Memo…
        </p>
      );
    }
    return (
      <MemoTimeline
        source="database"
        initialMemos={publicFallbackMemos}
        initialHasMore={publicFallbackHasMore}
        initialNextCursor={publicFallbackNextCursor}
        initialHasNewer={publicFallbackHasNewer}
        initialPreviousCursor={publicFallbackPreviousCursor}
        initialError={publicFallbackError}
        iconMap={{}}
        iconSvgMap={{}}
      />
    );
  }

  return (
    <section
      className="mb-8 space-y-4 max-[374px]:mb-6 max-[374px]:space-y-3"
      data-testid="public-memo-composer"
    >
      <div className="flex items-center gap-2 text-sm text-[color:var(--nature-text-soft)]">
        <Icon
          name="tabler:shield-check"
          className="h-4 w-4 text-[color:var(--nature-accent-strong)]"
        />
        <span>管理员模式</span>
      </div>
      <QuickMemoEditor
        onSave={handleSave}
        localSourceEnabled={localSourceEnabled}
        localMemoRootPath={localMemoRootPath}
        tagSuggestions={tagSuggestions}
        className="mb-0 sm:mb-0"
      />

      {creationFeedback ? (
        <div className="nature-alert nature-alert-success" role="status" aria-live="polite">
          <span>{creationFeedback}</span>
        </div>
      ) : null}

      <section
        aria-labelledby="admin-live-memos-heading"
        className="mt-8 max-[374px]:mt-6"
        data-testid="admin-live-memo-list"
      >
        <header className="mb-4 max-[374px]:mb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2
                id="admin-live-memos-heading"
                className="text-base font-semibold text-[color:var(--nature-text)]"
              >
                实时 Memo
              </h2>
              <p className="text-sm text-[color:var(--nature-text-soft)]">
                当前已保存内容；公开时间线仍展示上次发布的快照。
              </p>
            </div>
            <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:justify-end">
              <p className="text-sm text-[color:var(--nature-text-soft)]" aria-live="polite">
                {isListBusy ? "正在更新列表…" : `${memos.length} 条已显示`}
              </p>
              <button
                type="button"
                className="nature-button nature-button-outline min-h-11 gap-2 px-3 sm:min-h-9"
                onClick={refreshList}
                disabled={isListBusy}
              >
                <Icon name="tabler:refresh" className="h-4 w-4" />
                刷新列表
              </button>
            </div>
          </div>
        </header>

        {memos.length === 0 ? (
          <div className="nature-empty">
            <p>{emptyMessage}</p>
          </div>
        ) : null}
        <VirtualizedMemoList
          items={memos}
          getKey={(memo) => memo.id || memo.slug}
          testId="admin-live-memo-list-items"
          renderItem={(memo, _index, isLast) => (
            <PublicMemoCard memo={memo} isLast={isLast} onEdit={(item) => void handleEdit(item)} />
          )}
          newer={{
            hasMore: hasNewer,
            isLoading: isLoadingNewer,
            error: newerError,
            onLoad: loadNewerMemoPage,
            onRetry: retryNewerMemoPage,
          }}
          older={{
            hasMore,
            isLoading: isLoadingMore,
            error: listError,
            onLoad: loadNextMemoPage,
            onRetry: retryMemoPage,
          }}
          sentinelTestIds={{
            newer: "admin-memo-pagination-sentinel-newer",
            older: "admin-memo-pagination-sentinel",
          }}
        />
      </section>

      <QuickMemoEditModal
        open={Boolean(editingSlug)}
        onClose={closeEdit}
        onSave={saveEditedMemo}
        memoTitle={editingMemo?.title ?? undefined}
        initialContent={editingMemo?.authoredContent ?? editingMemo?.content ?? ""}
        initialIsPublic={editingMemo?.isPublic ?? true}
        articlePath={editingMemo?.filePath ?? (editingSlug ? `${editingSlug}.md` : "")}
        tagSuggestions={tagSuggestions}
        isLoading={isEditLoading}
        isSaving={isEditSaving}
        errorMessage={editError ?? undefined}
      />
    </section>
  );
}

export function PublicMemoDetailControlsIsland({
  slug,
  initialMemo,
  initialIsAdmin = false,
  initialClippingArticle,
  publicMediaContext,
  hideChat = true,
}: {
  slug: string;
  initialMemo?: PublicMemoRecord;
  initialIsAdmin?: boolean;
  initialClippingArticle?: ClippingArticle | null;
  publicMediaContext?: PublicMediaContext;
  hideChat?: boolean;
}) {
  const readJson = useMemoRequest();
  const { user, isAdmin, isLoading, isResolved, isInitialAuthPending } =
    usePublicMemoAuth(initialIsAdmin);
  const [memo, setMemo] = useState<PublicMemoRecord | null>(initialMemo ?? null);
  const [isPublicFallback, setIsPublicFallback] = useState(false);
  const [isFetching, setIsFetching] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Trust the server-rendered admin state only while the client auth check is
  // still in flight. Once it resolves, a logout or session downgrade must
  // remove the live private view instead of leaving the SSR snapshot visible.
  const effectiveIsAdmin = isAdmin || (initialIsAdmin && isInitialAuthPending);
  const tagSuggestions = useAdminTagSuggestions(effectiveIsAdmin);
  useHideStaticSnapshot(
    "[data-public-memo-static-shell]",
    initialIsAdmin || effectiveIsAdmin || Boolean(memo?.canDiscuss)
  );

  useEffect(() => {
    if (!initialIsAdmin || !isResolved || isAdmin) return;
    const controller = new AbortController();
    let active = true;
    const cancel = () => controller.abort();
    document.addEventListener("astro:before-swap", cancel);
    setMemo(null);
    setIsPublicFallback(false);
    void requestJson<PublicMemoRecord>(
      toPublicApiUrl(`/api/public/memos/${encodeURIComponent(slug)}`),
      { signal: controller.signal }
    )
      .then((publicMemo) => {
        if (!active) return;
        setMemo(publicMemo);
        setIsPublicFallback(true);
      })
      .catch(() => {
        // Private and draft Memos remain absent from the public projection.
      });
    return () => {
      active = false;
      document.removeEventListener("astro:before-swap", cancel);
      controller.abort();
    };
  }, [initialIsAdmin, isAdmin, isResolved, slug]);

  const loadMemo = useCallback(async () => {
    setIsFetching(true);
    setErrorMessage(null);
    try {
      const result = await readJson<PublicMemoRecord>(
        toPublicApiUrl(`/api/public/memos/${encodeURIComponent(slug)}`)
      );
      setMemo(result);
    } catch (error) {
      if (error instanceof PublicRequestError && error.status === 404) {
        setMemo(null);
        setIsPublicFallback(false);
      } else if (!initialMemo) {
        setMemo(null);
      }
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setIsFetching(false);
    }
  }, [initialMemo, readJson, slug]);

  useEffect(() => {
    if (!isResolved || !user) return;
    void loadMemo();
  }, [isResolved, user, loadMemo]);

  useEffect(() => {
    if (!effectiveIsAdmin || !isResolved || isFetching || memo) return;
    document.querySelectorAll<HTMLElement>("[data-public-memo-static-shell]").forEach((element) => {
      element.remove();
    });
  }, [effectiveIsAdmin, isFetching, isResolved, memo]);

  const handleSave = useCallback(
    async (values: { content: string; isPublic: boolean }) => {
      if (!memo) return;
      setErrorMessage(null);
      try {
        const updated = await readJson<PublicMemoRecord>(
          toPublicApiUrl(`/api/public/memos/${encodeURIComponent(slug)}`),
          {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
            },
            body: JSON.stringify({
              id: memo.id,
              content: values.content,
              isPublic: values.isPublic,
              title: memo.authoredTitle ?? memo.title,
              tags: memo.tags,
            }),
          }
        );
        setMemo(updated);
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : String(error));
        throw error;
      }
    },
    [memo, readJson, slug]
  );

  const handleDelete = useCallback(async () => {
    if (!memo || isDeleting) return;
    const confirmed = window.confirm(`确认删除 “${memo.title || memo.slug}” 吗？此操作不可撤销。`);
    if (!confirmed) return;
    setIsDeleting(true);
    setErrorMessage(null);
    try {
      await readJson<{ success: boolean }>(
        toPublicApiUrl(`/api/public/memos/${encodeURIComponent(slug)}`),
        {
          method: "DELETE",
        }
      );
      const target = new URL(toPublicSitePath("/memos") ?? "/memos", window.location.href);
      window.history.pushState({ publicCsr: true }, "", target);
      window.dispatchEvent(new PopStateEvent("popstate"));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setIsDeleting(false);
    }
  }, [isDeleting, memo, readJson, slug]);

  const detailBody = memo ? stripMatchingLeadingTitleHeading(memo.content, memo.title) : "";
  const detailPresentation = getMemoPresentation(memo ?? {});
  const canComment = Boolean(memo?.canComment ?? (memo?.isPublic && memo?.draft !== true));
  const detailHeader = memo ? (
    <header className="space-y-4" data-testid="public-memo-detail-heading">
      <div className="flex flex-wrap items-center gap-2 text-xs text-[color:var(--nature-text-soft)]">
        <span className={`nature-chip ${memo.isPublic ? "nature-chip-info" : "nature-chip-warn"}`}>
          {memo.isPublic ? "Public" : "Draft / Private"}
        </span>
        <MemoTypeBadge record={memo} />
      </div>
      {memo.title?.trim() ? <h1 className="memo-title mt-5">{memo.title}</h1> : null}
      {detailPresentation.tags.length > 0 ? (
        <div className="mt-5 flex flex-wrap gap-2">
          {detailPresentation.tags.map((tag) => (
            <span key={`${memo.id}-${tag}`} className="nature-chip">
              #{tag}
            </span>
          ))}
        </div>
      ) : null}
    </header>
  ) : null;

  if ((isLoading && !memo) || (!effectiveIsAdmin && !memo?.canDiscuss && !isPublicFallback)) {
    return null;
  }

  const adminToolbar = effectiveIsAdmin ? (
    <div
      className="mb-7 flex flex-wrap items-center justify-between gap-3 border-b border-[color:var(--nature-line)] pb-5"
      data-testid="public-memo-detail-status"
    >
      <div className="min-w-0 space-y-1">
        <div className="flex items-center gap-2 text-sm text-[color:var(--nature-text-soft)]">
          <Icon
            name="tabler:shield-check"
            className="h-4 w-4 text-[color:var(--nature-accent-strong)]"
          />
          <span>Console Memo 详情</span>
        </div>
        <p className="text-sm text-[color:var(--nature-text-soft)]">
          当前身份：管理员；显示最新保存内容，公开页面显示最近发布版本。
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="nature-button nature-button-outline"
          onClick={() => void loadMemo()}
          disabled={isFetching}
        >
          刷新当前内容
        </button>
        <a className="nature-button nature-button-outline" href={buildPreviewHref(slug)}>
          打开专用预览
        </a>
        <button
          type="button"
          className="nature-button"
          onClick={() => setModalOpen(true)}
          disabled={!memo || isFetching}
        >
          编辑 {detailPresentation.kind === "clipping" ? "剪藏" : "Memo"}
        </button>
        <button
          type="button"
          className="nature-button nature-button-danger"
          data-testid="admin-live-memo-delete"
          onClick={() => void handleDelete()}
          disabled={!memo || isDeleting}
        >
          删除 {detailPresentation.kind === "clipping" ? "剪藏" : "Memo"}
        </button>
      </div>
    </div>
  ) : null;

  return (
    <section className="mb-6 space-y-6" data-testid="public-memo-detail-controls">
      {memo ? (
        memo.clipping ? (
          <article>
            <div data-testid="public-memo-detail-body">
              <ClippingDetail
                key={memo.slug}
                slug={memo.slug}
                memoId={memo.id}
                memoContent={detailBody}
                header={
                  <>
                    {adminToolbar}
                    {detailHeader}
                  </>
                }
                initialArticle={
                  isPublicFallback
                    ? { reading: memo.clipping, source: null, translation: null }
                    : (initialClippingArticle ?? {
                        reading: memo.clipping,
                        source: null,
                        translation: null,
                      })
                }
                live
                initialCanDiscuss={Boolean(memo.canDiscuss || effectiveIsAdmin)}
                // Console details use the public Nature shell; Admin Preview owns admin styling.
                surface="public"
                publicMediaContext={publicMediaContext}
                commentsTarget={{ type: "memo", key: memo.slug }}
                commentsCanCompose={canComment}
                hideChat={hideChat}
                onTitleChange={(title) =>
                  setMemo((current) =>
                    current && current.title !== title ? { ...current, title } : current
                  )
                }
              />
            </div>
          </article>
        ) : (
          <div className="memo-authoring-detail-layout">
            <article className="memo-authoring-detail-main">
              <div
                className="nature-panel nature-mobile-reading-surface memo-detail-card px-4 py-7 sm:px-8"
                data-testid="public-memo-detail-card"
              >
                {adminToolbar}
                {detailHeader}
                <div className="mt-6" data-testid="public-memo-detail-body">
                  <MarkdownRenderer
                    content={detailBody}
                    instanceId={memo.slug}
                    variant="memo"
                    enableMath={true}
                    enableMermaid={true}
                    enableCodeFolding={true}
                    removeTags={true}
                    rewritePublicSitePaths={true}
                    articlePath={memo.filePath ?? ""}
                    contentSource="local"
                    publicMediaContext={publicMediaContext}
                  />
                </div>
              </div>
            </article>
            <aside className="memo-authoring-detail-comments">
              <CommentSectionWithProvider
                postSlug={memo.slug}
                target={{ type: "memo", key: memo.slug }}
                allowCompose={canComment}
              />
            </aside>
          </div>
        )
      ) : null}

      {errorMessage ? (
        <div className="nature-alert nature-alert-error">
          <span>{errorMessage}</span>
        </div>
      ) : null}

      {effectiveIsAdmin ? (
        <QuickMemoEditModal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          onSave={handleSave}
          memoTitle={memo?.title ?? undefined}
          initialContent={memo?.authoredContent ?? memo?.content}
          initialIsPublic={memo?.isPublic}
          tagSuggestions={tagSuggestions}
          articlePath={memo?.filePath ?? ""}
          contentSource="local"
          isLoading={isFetching}
        />
      ) : null}
    </section>
  );
}
