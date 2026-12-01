"use client";

import { House, Paperclip, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MilkdownEditor, type MilkdownEditorRef } from "@/components/memos/MilkdownEditor";
import {
  composeSystemShareMemoContent,
  normalizeSystemShareEditor,
  SYSTEM_SHARE_TTL_MS,
  type SystemShareFile,
  stripSystemShareClippingMarker,
  validateSystemShareFiles,
} from "@/lib/system-share";
import { webDemoFetch } from "@/lib/web-demo-fetch";
import type { WebDemoStateChangeDetail } from "@/lib/web-demo-runtime";
import { toPublicApiUrl } from "../lib/runtime-urls";
import { queueSystemShareSuccessNotice } from "../lib/system-share-notice";
import {
  clearPendingSystemShare,
  ensurePendingSystemShareOriginal,
  type PendingSystemShare,
  readPendingSystemShare,
  replacePendingSystemShare,
  updatePendingSystemShare,
} from "../lib/system-share-store";
import SystemShareEmptyArt from "./SystemShareEmptyArt";
import { showSystemShareError, showSystemShareProgress } from "./SystemShareToast";
import "./SystemShareConfirmation.css";

type AuthUser = { isAdmin?: boolean } | null;

class SystemShareHttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "SystemShareHttpError";
  }
}

type PublishResponse = {
  ok: true;
  duplicate: boolean;
  memoId: string;
  memo: { id: string; slug: string; title: string | null; isPublic: boolean };
  classification: "clipping" | "memo";
};

const SYSTEM_SHARE_RETURN_PATH = "/share";

function adminContinuationHref() {
  return `/admin/?returnTo=${encodeURIComponent(SYSTEM_SHARE_RETURN_PATH)}`;
}

async function readJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await webDemoFetch(url, { credentials: "include", ...init }, "admin");
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      payload &&
      typeof payload === "object" &&
      "error" in payload &&
      typeof payload.error === "string"
        ? payload.error
        : `请求失败（${response.status}）`;
    throw new SystemShareHttpError(message, response.status);
  }
  return payload as T;
}

/** Demo scenes that seed a pending share, mapped to the legacy `d_share` modes. */
const DEMO_SCENE_SHARE_MODE: Record<string, string> = {
  "system-share-loading": "text",
  "system-share-confirmation": "text",
  "system-share-publishing": "text",
  "system-share-success": "text",
  "system-share-error": "error",
  "system-share-response-loss": "text",
  "system-share-clipping": "url",
  "system-share-attachments": "file",
  // The login gate and the visitor view describe the route with no usable share
  // for this identity. Seeding one would let the pending branch win and render
  // the admin form under a label that promises a signed-out state.
};

/** Demo presets that describe a page with no usable pending share. */
const DEMO_EMPTY_STATE_SCENES = ["system-share-empty", "system-share-storage-failure"];

/** Presets that exist to show a publish stage, so they publish on arrival. */
const DEMO_AUTO_SUBMIT_SCENES = [
  "system-share-publishing",
  "system-share-success",
  "system-share-error",
  "system-share-response-loss",
];

function demoShareScene(search: string) {
  return new URLSearchParams(search).get("d_scene") ?? "";
}

function demoPending(search: string): PendingSystemShare | null {
  const params = new URLSearchParams(search);
  const mode = params.get("d_share") ?? DEMO_SCENE_SHARE_MODE[demoShareScene(search)];
  if (!mode) return null;
  const now = Date.now();
  const submissionIds: Record<string, string> = {
    mixed: "00000000-0000-4000-8000-000000000001",
    error: "00000000-0000-4000-8000-000000000002",
    url: "00000000-0000-4000-8000-000000000003",
    file: "00000000-0000-4000-8000-000000000004",
    text: "00000000-0000-4000-8000-000000000005",
  };
  const pending: PendingSystemShare = {
    version: 2,
    submissionId: params.get("d_submission") || submissionIds[mode] || submissionIds.text,
    createdAt: now,
    expiresAt: now + SYSTEM_SHARE_TTL_MS,
    title: mode === "file" ? "会议记录附件" : "从系统分享来的灵感",
    text:
      mode === "url" || mode === "mixed"
        ? "https://example.com/reading-note\n\n分享时附带的剪藏备注。"
        : "把这段文字整理成一条可以继续编辑的闪念。",
    url: mode === "url" || mode === "mixed" ? "https://example.com/reading-note" : "",
    tags: [],
    isPublic: false,
    files: [],
  };
  if (mode === "file" || mode === "mixed") {
    pending.files = [
      {
        name: "分享附件.txt",
        type: "text/plain",
        size: 32,
        lastModified: now,
        blob: new Blob(["这是 Web Demo 的受控附件。"], { type: "text/plain" }),
      },
    ];
  }
  return pending;
}

function fileMetadata(file: File): SystemShareFile & { blob: Blob } {
  return {
    name: file.name,
    type: file.type || "application/octet-stream",
    size: file.size,
    lastModified: file.lastModified,
    blob: file,
  };
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

function rawShareValue(value: string) {
  return value.trim() || "（空）";
}

function projectPendingForEditor(value: PendingSystemShare): PendingSystemShare {
  const normalized = normalizeSystemShareEditor(value);
  return {
    ...value,
    // The editor receives one canonical Memo field. A clipping keeps its target
    // as the first line so the authored content remains self-identifying.
    text: composeSystemShareMemoContent(normalized),
    isPublic: normalized.isPublic,
  };
}

function SharePageHeader() {
  return (
    <header className="system-share-page-header flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="nature-title mt-2 text-3xl sm:text-4xl">发布 Memo</h1>
      </div>
      <a
        className="nature-icon-button inline-flex shrink-0"
        href="/"
        aria-label="返回首页"
        title="返回首页"
        data-testid="system-share-home"
      >
        <House className="size-5" aria-hidden="true" />
      </a>
    </header>
  );
}

export default function SystemShareConfirmation() {
  const [pending, setPending] = useState<PendingSystemShare | null>(null);
  const [originalPending, setOriginalPending] = useState<PendingSystemShare | null>(null);
  const [user, setUser] = useState<AuthUser>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [successLocked, setSuccessLocked] = useState(false);
  const [originalOpen, setOriginalOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitLock = useRef(false);
  const submitRef = useRef<() => Promise<void>>(async () => undefined);
  const memoEditorRef = useRef<MilkdownEditorRef>(null);
  const initializedSubmissionId = useRef<string | null>(null);
  // The page load and an identity change can both read the session; only the
  // latest read may win, or a slow load would restore the identity it started with.
  const authVersion = useRef(0);
  // A preset may publish on arrival to show its stage, but the operator (or a
  // test) taking over must cancel that: two publishes would turn the intended
  // failure into a duplicate success and navigate away.
  const manualSubmit = useRef(false);
  // The preset publishes once, on arrival. Without this, the effect re-runs when
  // `submitting` flips back to false after a failure and publishes a second time;
  // the Demo injects its failure only once, so that retry would succeed and turn
  // the intended failure state into a success navigation.
  const presetSubmitted = useRef(false);

  const [text, setText] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  // A Demo scene names a page state, so it is read once per document load; the
  // listener below reloads the page when the Inspector switches scenes.
  const demoScene = typeof window === "undefined" ? "" : demoShareScene(window.location.search);

  useEffect(() => {
    let active = true;
    // The reading scene exists to inspect the staged surface itself, so it must
    // not race the load it is meant to show, and the loading flag must stay on.
    const isReadingScene =
      document.documentElement.dataset.webDemoBuild === "true" &&
      demoScene === "system-share-loading";
    const load = async () => {
      const isWebDemoBuild = document.documentElement.dataset.webDemoBuild === "true";
      if (
        new URLSearchParams(window.location.search).get("error") === "storage" ||
        (isWebDemoBuild &&
          demoShareScene(window.location.search) === "system-share-storage-failure")
      ) {
        setError("浏览器无法保存这次分享，请检查存储权限后重新发起系统分享。");
      }
      const isWebDemo = document.documentElement.dataset.webDemoBuild === "true";
      // Switching scenes reloads the document, which re-evaluates this gate.
      if (isReadingScene) return;
      let nextPending = await readPendingSystemShare();
      if (isWebDemo) {
        // These presets are about the surface when there is no share at all, so
        // an older demo slot must not leak into them.
        if (DEMO_EMPTY_STATE_SCENES.includes(demoScene)) {
          await clearPendingSystemShare();
          nextPending = null;
        } else {
          // Otherwise the scene decides the demo data, so a reload under a
          // different scene must reseed even when a slot already exists. The
          // same identity keeps the slot, so a refresh keeps the operator's edits.
          const seeded = demoPending(window.location.search);
          if (seeded && nextPending?.submissionId !== seeded.submissionId) {
            await replacePendingSystemShare(seeded);
            nextPending = { ...seeded, original: seeded };
          }
        }
      }
      if (nextPending && !nextPending.original) {
        const migrated = await ensurePendingSystemShareOriginal(nextPending);
        nextPending = migrated ?? nextPending;
      }
      const rawPending = nextPending?.original
        ? { ...nextPending, ...nextPending.original, original: nextPending.original }
        : nextPending;
      if (nextPending) nextPending = projectPendingForEditor(nextPending);
      const authRequest = ++authVersion.current;
      let nextUser: AuthUser = null;
      try {
        nextUser = await readJson<AuthUser>(toPublicApiUrl("/api/public/auth/me"));
      } catch (nextError) {
        if (
          !(nextError instanceof SystemShareHttpError) ||
          ![401, 403].includes(nextError.status)
        ) {
          throw nextError;
        }
      }
      if (!active) return;
      setOriginalPending(rawPending);
      // Seed the editor state in the same render as the pending share. Milkdown
      // initializes asynchronously and must not mount once with an empty value.
      setText(nextPending?.text ?? "");
      setIsPublic(nextPending?.isPublic ?? false);
      setPending(nextPending);
      if (authRequest === authVersion.current) setUser(nextUser);
    };
    load()
      .catch((nextError) => {
        if (active)
          setError(nextError instanceof Error ? nextError.message : "无法读取待处理分享。");
      })
      .finally(() => {
        if (active && !isReadingScene) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [demoScene]);

  useEffect(() => {
    if (document.documentElement.dataset.webDemoBuild !== "true") return;
    const handleStateChange = (event: Event) => {
      const detail = (event as CustomEvent<WebDemoStateChangeDetail>).detail;
      if (!detail?.changed?.includes("scene")) return;
      // A scene names a page state, and the URL already carries it by the time
      // this event fires. Reload so the page is rebuilt from that state instead
      // of layering a new flow over the previous scene's slot, timers, and toast.
      window.location.reload();
    };
    // The literal (not the exported constant) keeps this listener reachable:
    // importing a re-exported `const` lets the bundler drop the subscription.
    window.addEventListener("web-demo:state-change", handleStateChange);
    return () => window.removeEventListener("web-demo:state-change", handleStateChange);
  }, []);

  useEffect(() => {
    if (document.documentElement.dataset.webDemoBuild !== "true") return;
    let active = true;
    const handleIdentityChange = (event: Event) => {
      const changed = (event as CustomEvent<WebDemoStateChangeDetail>).detail?.changed ?? [];
      if (!changed.includes("persona") && !changed.includes("githubBinding")) return;
      // Only the session is re-read: the pending slot belongs to this browser and
      // must keep the operator's edits while the identity changes under it.
      const authRequest = ++authVersion.current;
      void readJson<AuthUser>(toPublicApiUrl("/api/public/auth/me"))
        .then((nextUser) => {
          if (active && authRequest === authVersion.current) setUser(nextUser);
        })
        .catch(() => {
          if (active && authRequest === authVersion.current) setUser(null);
        });
    };
    window.addEventListener("web-demo:state-change", handleIdentityChange);
    return () => {
      active = false;
      window.removeEventListener("web-demo:state-change", handleIdentityChange);
    };
  }, []);

  useEffect(() => {
    if (document.documentElement.dataset.webDemoBuild !== "true") return;
    if (!pending || !user?.isAdmin || successLocked || submitting) return;
    if (!DEMO_AUTO_SUBMIT_SCENES.includes(demoScene)) return;
    // An explicit `d_submission` means the caller drives this one by hand, so the
    // preset must stay out of the way instead of consuming the staged response.
    if (new URLSearchParams(window.location.search).has("d_submission")) return;
    if (manualSubmit.current || presetSubmitted.current) return;
    presetSubmitted.current = true;
    const timer = window.setTimeout(() => {
      if (manualSubmit.current) return;
      void submitRef.current();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [pending, user, successLocked, submitting, demoScene]);

  useEffect(() => {
    if (!pending) {
      initializedSubmissionId.current = null;
      return;
    }
    if (initializedSubmissionId.current === pending.submissionId) return;
    initializedSubmissionId.current = pending.submissionId;
    setText(pending.text);
    setIsPublic(pending.isPublic);
  }, [pending]);

  function persistPatch(patch: Parameters<typeof updatePendingSystemShare>[1]) {
    if (!pending) return;
    setPending((current) => (current ? { ...current, ...patch, version: 2 } : current));
    void updatePendingSystemShare(pending.submissionId, patch).catch((nextError) => {
      setError(nextError instanceof Error ? nextError.message : "无法保存当前编辑。请重试。");
    });
  }

  function setMemoContent(value: string) {
    if (!pending) return;
    const previous = normalizeSystemShareEditor({
      title: pending.title,
      text: pending.text,
      url: pending.url,
      tags: pending.tags,
      isPublic: pending.isPublic,
      files: pending.files,
    });
    const next = normalizeSystemShareEditor({
      title: pending.title,
      text: value,
      url: "",
      tags: pending.tags,
      isPublic,
      files: pending.files,
    });
    const nextText =
      previous.classification === "clipping" && next.classification === "memo"
        ? stripSystemShareClippingMarker(value)
        : next.classification === "clipping"
          ? next.text
          : value;
    setText(nextText);
    setError(null);
    persistPatch({ text: nextText, url: next.url ?? "" });
  }

  async function cancel() {
    try {
      if (pending) await clearPendingSystemShare(pending.submissionId);
      setOriginalPending(null);
      setPending(null);
      window.location.replace("/memos");
    } catch (nextError) {
      const message = nextError instanceof Error ? nextError.message : "无法取消当前分享，请重试。";
      showSystemShareError(`取消失败：${message}`, () => void cancel());
    }
  }

  async function addFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? []).map(fileMetadata);
    event.target.value = "";
    if (!selected.length || !pending) return;
    const nextFiles = [...pending.files, ...selected];
    const validation = validateSystemShareFiles(nextFiles);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    persistPatch({ files: nextFiles });
    setError(null);
  }

  function removeFile(index: number) {
    if (!pending) return;
    persistPatch({ files: pending.files.filter((_, fileIndex) => fileIndex !== index) });
  }

  function releaseSubmitLock() {
    submitLock.current = false;
    setSubmitting(false);
  }

  async function submitCurrent() {
    if (!pending || !user?.isAdmin || successLocked || submitLock.current) return;
    submitLock.current = true;
    setSubmitting(true);
    setError(null);
    showSystemShareProgress();
    let currentPending: PendingSystemShare | null;
    try {
      currentPending = await readPendingSystemShare();
    } catch (nextError) {
      const message =
        nextError instanceof Error ? nextError.message : "无法读取当前分享，请刷新后重试。";
      showSystemShareError(message, () => window.location.reload(), "刷新");
      releaseSubmitLock();
      return;
    }
    if (!currentPending || currentPending.submissionId !== pending.submissionId) {
      const message = "这条分享已被新的系统分享替换，请刷新页面后继续。";
      showSystemShareError(message, () => window.location.reload(), "刷新");
      releaseSubmitLock();
      return;
    }
    const validation = validateSystemShareFiles(pending.files);
    if (!validation.ok) {
      showSystemShareError(validation.error, () => void submitRef.current());
      releaseSubmitLock();
      return;
    }
    try {
      const editorContent = memoEditorRef.current?.getMarkdown() ?? text;
      const editorNormalized = normalizeSystemShareEditor({
        title: pending.title,
        text: editorContent,
        url: "",
        tags: pending.tags,
        isPublic,
        files: pending.files,
      });
      const submittedText =
        editorNormalized.classification === "clipping" ? editorNormalized.text : editorContent;
      const form = new FormData();
      form.set("submissionId", pending.submissionId);
      form.set("title", pending.title);
      form.set("text", submittedText);
      form.set("url", editorNormalized.url ?? "");
      form.set("tags", JSON.stringify(pending.tags));
      form.set("isPublic", String(isPublic));
      for (const file of pending.files) {
        form.append(
          "files",
          new File([file.blob], file.name, { type: file.type, lastModified: file.lastModified })
        );
      }
      const result = await readJson<PublishResponse>(toPublicApiUrl("/api/public/system-share"), {
        method: "POST",
        body: form,
      });
      setSuccessLocked(true);
      // UX.md: results arrive immediately and the success notice is delivered
      // once across the navigation, so the confirmation page never stalls to
      // display it. Clearing the slot is bounded so slow storage cannot delay
      // the navigation the administrator already completed.
      const detailPath = `/memos/${encodeURIComponent(result.memo.slug)}`;
      queueSystemShareSuccessNotice(
        result.duplicate ? "已恢复此前发布的内容" : "发布成功",
        detailPath
      );
      let releaseCleanup: () => void = () => undefined;
      const cleanupDeadline = new Promise<void>((resolve) => {
        releaseCleanup = resolve;
      });
      const timer = window.setTimeout(releaseCleanup, 250);
      await Promise.race([
        clearPendingSystemShare(pending.submissionId).catch((cleanupError) => {
          console.warn("[system-share] failed to clear the published pending share", cleanupError);
        }),
        cleanupDeadline,
      ]);
      window.clearTimeout(timer);
      window.location.replace(detailPath);
    } catch (nextError) {
      if (nextError instanceof SystemShareHttpError && [401, 403].includes(nextError.status)) {
        showSystemShareError(
          "登录状态已失效，请进入控制台登录后继续。",
          () => {
            window.location.replace(adminContinuationHref());
          },
          "登录"
        );
        return;
      }
      const message = nextError instanceof Error ? nextError.message : "发布失败，请重试。";
      showSystemShareError(message, () => void submitRef.current());
    } finally {
      releaseSubmitLock();
    }
  }

  submitRef.current = submitCurrent;

  if (loading) {
    return (
      <main
        className="nature-container system-share-page max-w-4xl"
        data-testid="system-share-loading"
        aria-busy="true"
      >
        <SharePageHeader />
        <div className="nature-panel system-share-reading-panel">
          <div className="quick-memo-edit-header system-share-memo-editor-header">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="quick-memo-edit-title">编辑 Memo</h2>
              <p className="system-share-reading-status" role="status">
                <span className="nature-spinner system-share-reading-spinner" aria-hidden="true" />
                <span className="system-share-reading-title">正在读取待处理分享…</span>
              </p>
              <p className="system-share-reading-copy">正在校验登录状态并恢复这次分享，请稍候。</p>
            </div>
          </div>
          <div className="system-share-reading-body" aria-hidden="true">
            <div className="system-share-memo-editor-body">
              <div className="system-share-memo-editor-content-column min-w-0">
                <section className="system-share-memo-editor-content-section">
                  <span className="block text-sm font-medium">Memo 内容</span>
                  <div className="system-share-reading-editor">
                    <span className="nature-skeleton system-share-reading-line" />
                    <span className="nature-skeleton system-share-reading-line" />
                    <span className="nature-skeleton system-share-reading-line system-share-reading-line-short" />
                  </div>
                  <div className="system-share-reading-meta">
                    <span className="nature-skeleton system-share-reading-hint" />
                    <span className="nature-skeleton system-share-reading-hint" />
                  </div>
                </section>
              </div>
              <aside className="system-share-memo-attachments">
                <section>
                  <div className="system-share-attachments-header">
                    <span className="block text-sm font-medium">附件</span>
                    <span className="nature-skeleton system-share-reading-action" />
                  </div>
                  <div className="system-share-reading-row" />
                </section>
              </aside>
            </div>
          </div>
          <div className="system-share-reading-footer" aria-hidden="true">
            <span className="nature-skeleton system-share-reading-switch" />
            <div className="system-share-reading-actions">
              <span className="nature-skeleton system-share-reading-action" />
              <span className="nature-skeleton system-share-reading-action" />
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (error && !pending) {
    return (
      <main
        className="nature-container system-share-page max-w-2xl"
        data-testid="system-share-error"
      >
        <SharePageHeader />
        <div className="nature-panel system-share-state-panel">
          <h2 className="nature-title text-2xl">无法读取待处理分享</h2>
          <p className="system-share-state-copy" role="alert">
            {error}
          </p>
          <button
            className="nature-button nature-button-primary"
            type="button"
            onClick={() => window.location.reload()}
          >
            重新加载
          </button>
        </div>
      </main>
    );
  }

  if (!user?.isAdmin) {
    return (
      <main
        className="nature-container max-w-2xl px-4 py-12"
        data-testid="system-share-auth-required"
      >
        <span className="nature-kicker">System Share</span>
        <h1 className="nature-title mt-3 text-3xl">登录后继续发布</h1>
        <p className="nature-muted mt-3">分享内容已保存在当前浏览器，登录控制台后可以继续发布。</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <a
            className="nature-button nature-button-primary inline-flex"
            href={adminContinuationHref()}
          >
            打开控制台
          </a>
          <button
            className="nature-button nature-button-outline"
            type="button"
            onClick={() => void cancel()}
          >
            取消分享
          </button>
        </div>
      </main>
    );
  }

  // Nothing is waiting and the visitor is signed in: this is the empty state. It
  // follows the auth gate so a signed-out visitor is told to sign in rather than
  // that nothing is waiting, which would hide the share already stored locally.
  if (!pending) {
    return (
      <main
        className="nature-container system-share-page max-w-2xl"
        data-testid="system-share-empty"
      >
        <SharePageHeader />
        <div className="nature-panel system-share-state-panel system-share-empty-panel">
          <SystemShareEmptyArt />
          <h2 className="nature-title text-2xl">没有待处理分享</h2>
          <p className="system-share-state-copy">
            这里还没有可以发布的分享。用系统分享把内容发到本站，它会先在这里等你确认，再发布成
            Memo。
          </p>
        </div>
      </main>
    );
  }

  const rawShare = originalPending ?? pending;

  return (
    <main className="nature-container system-share-page max-w-4xl" data-testid="system-share-page">
      <SharePageHeader />

      <details
        className="nature-panel system-share-original mb-3 overflow-hidden"
        data-testid="system-share-original"
        open={originalOpen}
        onToggle={(event) => setOriginalOpen(event.currentTarget.open)}
      >
        <summary
          className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden"
          data-testid="system-share-original-toggle"
        >
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-2">
              <strong className="text-sm font-semibold">原始分享数据</strong>
              <span className="nature-chip nature-chip-warning text-xs">只读</span>
            </span>
            <span className="nature-muted mt-1 block text-xs">接收快照</span>
          </span>
          <span className="nature-muted shrink-0 text-xs">
            {originalOpen ? "收起" : "展开查看"}
          </span>
        </summary>
        <div className="border-t border-[color:var(--nature-line)] px-4 py-4 sm:px-5 sm:py-5">
          <dl className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-[color:var(--nature-text-soft)]">
                标题
              </dt>
              <dd className="mt-1 break-words text-sm">{rawShareValue(rawShare.title)}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-[color:var(--nature-text-soft)]">
                网址
              </dt>
              <dd className="mt-1 break-all text-sm">{rawShareValue(rawShare.url)}</dd>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-[color:var(--nature-text-soft)]">
                正文 / 备注
              </dt>
              <dd className="nature-surface-inset mt-1 max-h-40 overflow-auto px-3 py-2">
                <pre className="m-0 whitespace-pre-wrap break-words font-[inherit] text-sm leading-6">
                  {rawShareValue(rawShare.text)}
                </pre>
              </dd>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-[color:var(--nature-text-soft)]">
                文件
              </dt>
              <dd className="mt-1 text-sm">
                {rawShare.files.length ? (
                  <ul className="space-y-2">
                    {rawShare.files.map((file) => (
                      <li
                        className="flex min-w-0 items-start gap-2"
                        key={`${file.name}-${file.size}-${file.lastModified ?? 0}`}
                      >
                        <Paperclip className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 break-words">
                          {file.name}
                          <span className="nature-muted ml-2">{formatFileSize(file.size)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="nature-muted">无文件</span>
                )}
              </dd>
            </div>
          </dl>
        </div>
      </details>

      {error ? (
        <div
          className="nature-chip-danger mb-3 block rounded-[var(--nature-radius-md)] px-4 py-3 text-sm leading-6"
          role="alert"
          data-testid="system-share-inline-error"
        >
          {error}
        </div>
      ) : null}

      <form
        className="nature-panel system-share-memo-form"
        onSubmit={(event) => {
          event.preventDefault();
          manualSubmit.current = true;
          void submitCurrent();
        }}
        data-testid="system-share-memo-editor"
        aria-labelledby="system-share-memo-editor-title"
      >
        <div className="quick-memo-edit-header system-share-memo-editor-header">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="system-share-memo-editor-title" className="quick-memo-edit-title">
                编辑 Memo
              </h2>
            </div>
          </div>
        </div>

        <div className="system-share-memo-editor-body" data-testid="system-share-memo-editor-body">
          <div className="system-share-memo-editor-content-column min-w-0">
            <section
              className="system-share-memo-editor-content-section"
              data-testid="system-share-memo-editor-content"
            >
              <span className="block text-sm font-medium">Memo 内容</span>
              <div
                className="quick-memo-edit-container mt-2"
                data-testid="system-share-memo-editor-surface"
              >
                <MilkdownEditor
                  ref={memoEditorRef}
                  content={text}
                  onChange={setMemoContent}
                  placeholder="写下这条 Memo…"
                  articlePath={`system-share/${pending.submissionId}.md`}
                  contentSource="local"
                  editorId="system-share-memo-editor"
                  className="quick-memo-edit-editor system-share-memo-editor"
                  ariaLabel="Memo 内容"
                  readOnly={submitting || successLocked}
                />
              </div>
              <div
                className="mt-1 flex flex-wrap justify-between gap-2 px-1 text-xs text-[color:var(--nature-text-soft)]"
                data-testid="system-share-memo-editor-meta"
              >
                <span>{text.length} 字符</span>
                <span>支持 Markdown</span>
              </div>
            </section>
          </div>

          <aside className="system-share-memo-attachments">
            <section>
              <div className="system-share-attachments-header">
                <span
                  className="block text-sm font-medium"
                  data-testid="system-share-attachments-title"
                >
                  附件
                </span>
                <label
                  className="system-share-file-picker nature-button nature-button-outline inline-flex min-h-11 shrink-0 cursor-pointer items-center"
                  title="添加附件"
                >
                  <Paperclip aria-hidden="true" />
                  <span>添加附件</span>
                  <input
                    className="sr-only"
                    type="file"
                    multiple
                    aria-label="添加附件"
                    onChange={(event) => void addFiles(event)}
                    disabled={submitting || successLocked}
                  />
                </label>
              </div>
              <ul className="system-share-files" data-testid="system-share-files">
                {pending.files.length ? (
                  pending.files.map((file, index) => (
                    <li
                      className="flex items-start gap-2 text-sm"
                      data-testid={`system-share-file-row-${index}`}
                      key={`${file.name}-${file.size}-${file.lastModified ?? 0}`}
                    >
                      <Paperclip className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 flex-1 break-words">
                        {file.name}
                        <span className="nature-muted ml-2">{formatFileSize(file.size)}</span>
                      </span>
                      <button
                        className="nature-icon-button"
                        type="button"
                        aria-label={`移除 ${file.name}`}
                        onClick={() => removeFile(index)}
                        disabled={submitting || successLocked}
                      >
                        <Trash2 aria-hidden="true" />
                      </button>
                    </li>
                  ))
                ) : (
                  <li className="nature-muted text-sm" data-testid="system-share-empty-attachments">
                    无附件
                  </li>
                )}
              </ul>
            </section>
          </aside>
        </div>

        <footer className="quick-memo-edit-footer system-share-memo-footer">
          <div className="system-share-memo-footer-row">
            <label className="quick-memo-edit-visibility">
              <span className="quick-memo-edit-switch-hitbox">
                <input
                  className="nature-switch-input peer quick-memo-edit-switch-input"
                  type="checkbox"
                  checked={isPublic}
                  onChange={(event) => {
                    const nextValue = event.target.checked;
                    setIsPublic(nextValue);
                    persistPatch({ isPublic: nextValue });
                  }}
                  disabled={submitting || successLocked}
                  aria-label="公开发布"
                />
                <span
                  className="nature-switch pointer-events-none"
                  data-state={isPublic ? "checked" : "unchecked"}
                  aria-disabled={submitting || successLocked ? "true" : "false"}
                />
              </span>
              <span className="quick-memo-edit-visibility-label">
                {isPublic ? "公开发布" : "私有保存"}
              </span>
            </label>
            <div className="quick-memo-edit-actions">
              <button
                className="nature-button nature-button-ghost quick-memo-edit-action"
                type="button"
                onClick={() => void cancel()}
                disabled={submitting || successLocked}
              >
                取消
              </button>
              <button
                className="nature-button nature-button-primary quick-memo-edit-action"
                type="submit"
                disabled={submitting || successLocked}
                data-testid="system-share-submit"
              >
                {submitting ? "发布中…" : successLocked ? "已发布" : "发布 Memo"}
              </button>
            </div>
          </div>
          <div className="nature-muted system-share-memo-footer-note mt-2 text-xs">
            默认私有；公开后才会进入公开时间线。
          </div>
        </footer>
      </form>
    </main>
  );
}
