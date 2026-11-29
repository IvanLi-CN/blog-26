"use client";

import { Check, LoaderCircle, LogIn, RefreshCw, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { type Id, ToastContainer, type ToastOptions, toast, Zoom } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import { WEB_DEMO_STATE_EVENT, type WebDemoStateChangeDetail } from "@/lib/web-demo-runtime";
import { consumeSystemShareSuccessNotice } from "../lib/system-share-notice";
import "./SystemShareToast.css";

export const SYSTEM_SHARE_TOAST_ID = "system-share-publish";

type ToastTone = "progress" | "success" | "error";

/**
 * The notice docks under the chrome that owns the top of the current page: the
 * `发布 Memo` header on the confirmation route, the public site header on the
 * destination Memo page. Measuring the rendered chrome lets the device safe
 * area be inherited instead of restated. Once that chrome scrolls away the
 * notice stays at the top safe area, so scrolling never moves the notice
 * relative to the user. See UX.md.
 */
const NOTICE_GAP_PX = 8;

function focusToastTestId(testId: string) {
  if (typeof document === "undefined") return;
  const focus = () => {
    const target = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    if (!target) return false;
    target.focus();
    return true;
  };
  queueMicrotask(() => {
    if (focus()) return;
    window.requestAnimationFrame(() => focus());
  });
}

function ToastBody({
  tone,
  message,
  onRetry,
  actionLabel = "重试",
  onClose,
}: {
  tone: ToastTone;
  message: ReactNode;
  onRetry?: () => void;
  actionLabel?: string;
  onClose?: () => void;
}) {
  const Icon = tone === "progress" ? LoaderCircle : tone === "success" ? Check : TriangleAlert;

  function handleRetry() {
    onRetry?.();
    if (typeof window !== "undefined") {
      const deadline = Date.now() + 5000;
      let sawProgress = false;
      const focusRetryLifecycle = () => {
        const progress = document.querySelector<HTMLElement>(
          '[data-testid="system-share-toast-progress"]'
        );
        if (progress) {
          sawProgress = true;
          progress.focus();
        }
        const retry = document.querySelector<HTMLButtonElement>(
          '[data-testid="system-share-toast-retry"]'
        );
        if (retry && sawProgress) {
          retry.focus();
          return;
        }
        if (Date.now() < deadline) window.setTimeout(focusRetryLifecycle, 32);
      };
      window.setTimeout(focusRetryLifecycle, 0);
    }
  }

  return (
    <div
      className="system-share-toast-body"
      data-testid={`system-share-toast-${tone}`}
      tabIndex={tone === "progress" ? -1 : undefined}
    >
      <Icon
        className={`system-share-toast-icon system-share-toast-icon-${tone}`}
        aria-hidden="true"
      />
      <div className="system-share-toast-copy">
        <span>{message}</span>
        {onRetry ? (
          <button
            className="system-share-toast-retry"
            type="button"
            data-testid="system-share-toast-retry"
            onClick={handleRetry}
          >
            {actionLabel === "登录" ? (
              <LogIn aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
            {actionLabel}
          </button>
        ) : null}
        {onClose ? (
          <button
            className="system-share-toast-close"
            type="button"
            aria-label="关闭提示"
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function SystemShareToastViewport() {
  useEffect(() => {
    // The confirmation document hands its success notice to the destination;
    // only the destination path consumes it, once.
    const message = consumeSystemShareSuccessNotice(window.location.pathname);
    if (message) {
      showSystemShareSuccess(message);
      return;
    }
    // The Demo needs this surface on demand: a scene names the destination state
    // instead of requiring the operator to publish first. Only the Web Demo build
    // honours it, so the live product cannot fabricate a success notice.
    if (document.documentElement.dataset.webDemoBuild !== "true") return;
    const showForScene = () => {
      const scene = new URLSearchParams(window.location.search).get("d_scene");
      if (scene === "memo-system-share-success") showSystemShareSuccess("发布成功");
    };
    showForScene();
    // The Inspector switches scenes through history.replaceState, which does not
    // reload the document. This island lives outside the routed content, so it
    // cannot rely on the route refetch and must follow the state event itself.
    const handleStateChange = (event: Event) => {
      const changed = (event as CustomEvent<WebDemoStateChangeDetail>).detail?.changed;
      if (!changed?.includes("scene")) return;
      showForScene();
    };
    window.addEventListener(WEB_DEMO_STATE_EVENT, handleStateChange);
    return () => window.removeEventListener(WEB_DEMO_STATE_EVENT, handleStateChange);
  }, []);

  useEffect(() => {
    if (typeof document === "undefined" || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    let frame = 0;
    // A notice is docked once, when it appears, and then holds that screen
    // position until it is dismissed, so scrolling neither drags it along nor
    // lets it fall into the content. With no notice on screen the inline offset
    // is withdrawn, letting the stylesheet default — which carries
    // `env(safe-area-inset-top)` — own the safe area. See UX.md.
    let docked = false;

    const removeOffset = () => root.style.removeProperty("--system-share-notice-top");

    const measureAndDock = () => {
      const anchor =
        document.querySelector<HTMLElement>(".system-share-page-header") ??
        document.querySelector<HTMLElement>(".nature-site-header[data-public-header]");
      const anchorBottom = anchor?.getBoundingClientRect().bottom;
      // Chrome that already scrolled off cannot be docked against; fall back to
      // the stylesheet default rather than inventing an offset.
      if (typeof anchorBottom !== "number" || anchorBottom <= 0) {
        removeOffset();
        return;
      }
      root.style.setProperty(
        "--system-share-notice-top",
        `${Math.round(anchorBottom + NOTICE_GAP_PX)}px`
      );
    };

    const updateOffset = () => {
      const hasNotice = Boolean(
        document.querySelector(".system-share-toast-container .system-share-toast")
      );
      if (hasNotice) {
        if (!docked) {
          docked = true;
          measureAndDock();
        }
        return;
      }
      docked = false;
      removeOffset();
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateOffset);
    };

    // The toast container is created by Toastify after this effect runs, so
    // observe the document body rather than a node captured here, and never
    // miss the insertion that needs docking.
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    // A viewport change invalidates the measurement.
    const redock = () => {
      docked = false;
      schedule();
    };
    window.addEventListener("resize", redock);
    schedule();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", redock);
      removeOffset();
    };
  }, []);

  return (
    <ToastContainer
      containerId={SYSTEM_SHARE_TOAST_ID}
      position="bottom-center"
      transition={Zoom}
      newestOnTop
      closeOnClick={false}
      pauseOnFocusLoss={false}
      pauseOnHover={false}
      draggable={false}
      limit={1}
      icon={false}
      closeButton={false}
      toastClassName={() => "system-share-toast"}
      className="system-share-toast-container"
      theme="light"
    />
  );
}

export function showSystemShareProgress(message = "正在发布…") {
  const options: ToastOptions = {
    containerId: SYSTEM_SHARE_TOAST_ID,
    toastId: SYSTEM_SHARE_TOAST_ID,
    closeButton: false,
    autoClose: false,
    closeOnClick: false,
    role: "status",
    isLoading: true,
  };
  const render = <ToastBody tone="progress" message={message} />;
  if (toast.isActive(SYSTEM_SHARE_TOAST_ID)) {
    toast.update(SYSTEM_SHARE_TOAST_ID, { ...options, render, type: "default" });
    focusToastTestId("system-share-toast-progress");
    return SYSTEM_SHARE_TOAST_ID;
  }
  const id = toast.loading(render, options);
  focusToastTestId("system-share-toast-progress");
  return id;
}

export function showSystemShareSuccess(message = "发布成功") {
  const options: ToastOptions = {
    containerId: SYSTEM_SHARE_TOAST_ID,
    toastId: SYSTEM_SHARE_TOAST_ID,
    closeButton: false,
    autoClose: 3200,
    closeOnClick: false,
    type: "success",
    role: "status",
    delay: 0,
  };
  const render = (
    <ToastBody tone="success" message={message} onClose={() => dismissSystemShareToast()} />
  );
  if (toast.isActive(SYSTEM_SHARE_TOAST_ID)) {
    toast.update(SYSTEM_SHARE_TOAST_ID, { ...options, render });
    return SYSTEM_SHARE_TOAST_ID;
  }
  return toast(render, options);
}

export function showSystemShareError(message: string, onRetry: () => void, actionLabel = "重试") {
  const options: ToastOptions = {
    containerId: SYSTEM_SHARE_TOAST_ID,
    toastId: SYSTEM_SHARE_TOAST_ID,
    closeButton: false,
    autoClose: false,
    closeOnClick: false,
    type: "error",
    role: "alert",
  };
  const render = (
    <ToastBody
      tone="error"
      message={message}
      actionLabel={actionLabel}
      onRetry={onRetry}
      onClose={() => dismissSystemShareToast()}
    />
  );
  if (toast.isActive(SYSTEM_SHARE_TOAST_ID)) {
    toast.update(SYSTEM_SHARE_TOAST_ID, { ...options, render });
    focusToastTestId("system-share-toast-retry");
    return SYSTEM_SHARE_TOAST_ID;
  }
  const id = toast(render, options);
  focusToastTestId("system-share-toast-retry");
  return id;
}

export function dismissSystemShareToast(id?: Id) {
  toast.dismiss(id ?? SYSTEM_SHARE_TOAST_ID);
}
