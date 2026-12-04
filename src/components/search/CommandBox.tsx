"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import Icon from "@/components/ui/Icon";
import {
  createClientRequestId,
  executeTool as defaultExecuteTool,
  listTools,
} from "@/lib/command/client";
import type {
  CommandToolDescriptor,
  ExecuteToolOptions,
  ToolApproval,
  ToolResult,
} from "@/lib/command/contracts";
import {
  PUBLIC_ASSISTANT_OPEN_EVENT,
  PUBLIC_COMMAND_BOX_NAVIGATE_EVENT,
  PUBLIC_COMMAND_BOX_OPEN_EVENT,
} from "@/lib/command/events";
import { toPublicApiUrl, toPublicSitePath } from "@/lib/public-runtime-url";
import { webDemoFetch } from "@/lib/web-demo-fetch";
import {
  buildCommandOptions,
  type CommandContentRef,
  type CommandOption,
  type CommandPrincipal,
  type CommandUsage,
  type ComposeMode,
  commandOptionId,
} from "./command-options";
import "./CommandBox.css";

type CommandBoxExecute = (
  name: string,
  input: unknown,
  options?: ExecuteToolOptions
) => Promise<ToolResult<unknown>>;

type CommandBoxList = (options?: { signal?: AbortSignal }) => Promise<CommandToolDescriptor[]>;

export type CommandBoxProps = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  principal?: CommandPrincipal;
  currentContent?: CommandContentRef | null;
  initialText?: string;
  navigate?: (href: string) => void;
  execute?: CommandBoxExecute;
  list?: CommandBoxList;
  className?: string;
};

type ApprovalState = {
  tool: string;
  input: Record<string, unknown>;
  approval: ToolApproval;
  keepOpen?: boolean;
  onSuccess?: (data: unknown) => void;
};

type ToolComposeState = {
  tool: string;
  label: string;
  description?: string;
};

type CommandToast = {
  message: string;
  tone: "success" | "info" | "error";
  action?: { label: string; run: () => void };
};

const COMMAND_USAGE_KEY = "public-command-box:usage:v1";
const MEMO_TOAST_KEY = "public-command-box:memo-created";
const DEFAULT_HEADER_SHORTCUT = "Ctrl K";

function detectHeaderShortcut() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘K"
    : DEFAULT_HEADER_SHORTCUT;
}

function useHeaderShortcut() {
  const [shortcut, setShortcut] = useState(DEFAULT_HEADER_SHORTCUT);
  useEffect(() => {
    setShortcut(detectHeaderShortcut());
  }, []);
  return shortcut;
}

function readCommandUsage(): CommandUsage {
  if (typeof window === "undefined") return {};
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(COMMAND_USAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const usage: CommandUsage = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      if (!("count" in value) || typeof value.count !== "number") continue;
      if (!("lastAt" in value) || typeof value.lastAt !== "number") continue;
      usage[id] = { count: value.count, lastAt: value.lastAt };
    }
    return usage;
  } catch {
    return {};
  }
}

function writeCommandUsage(usage: CommandUsage) {
  try {
    window.localStorage.setItem(COMMAND_USAGE_KEY, JSON.stringify(usage));
  } catch {
    // Storage can be unavailable in private or restricted contexts.
  }
}

function toolInputSkeleton(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return {};
  if (!("properties" in schema)) return {};
  const properties = schema.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return {};
  const required = new Set<string>(
    "required" in schema && Array.isArray(schema.required)
      ? schema.required.filter((value): value is string => typeof value === "string")
      : []
  );
  const skeleton: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(properties)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    if ("default" in raw && raw.default !== undefined) {
      skeleton[key] = raw.default;
      continue;
    }
    if (!required.has(key)) continue;
    if ("enum" in raw && Array.isArray(raw.enum) && raw.enum.length > 0) {
      skeleton[key] = raw.enum[0];
      continue;
    }
    if (!("type" in raw)) continue;
    switch (raw.type) {
      case "string":
        skeleton[key] = "";
        break;
      case "integer":
      case "number":
        skeleton[key] = 0;
        break;
      case "boolean":
        skeleton[key] = false;
        break;
      case "array":
        skeleton[key] = [];
        break;
      case "object":
        skeleton[key] = {};
        break;
    }
  }
  return skeleton;
}

function parseCurrentContent(): CommandContentRef | null {
  if (typeof document === "undefined") return null;
  const postSlug = document
    .querySelector<HTMLElement>("[data-post-slug]")
    ?.dataset.postSlug?.trim();
  if (postSlug) return { kind: "post", slug: postSlug };
  const memoSlug = document
    .querySelector<HTMLElement>("[data-memo-slug]")
    ?.dataset.memoSlug?.trim();
  if (memoSlug) return { kind: "memo", slug: memoSlug };
  return null;
}

function publicPath(path: string) {
  return toPublicSitePath(path) ?? path;
}

function pickString(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/** Tolerates both slug-first and id-only create responses while the tool lands. */
export function memoHrefFromResult(data: unknown) {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const memo =
    record.memo && typeof record.memo === "object"
      ? (record.memo as Record<string, unknown>)
      : null;
  const ref = pickString(
    record.slug,
    memo?.slug,
    record.memoSlug,
    record.id,
    memo?.id,
    record.memoId
  );
  return ref ? publicPath(`/memos/${encodeURIComponent(ref)}`) : null;
}

export function openCommandBox(text = "") {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(PUBLIC_COMMAND_BOX_OPEN_EVENT, { detail: { text } }));
}

function navigateCommandBox(href: string) {
  if (typeof window === "undefined") return;
  const event = new CustomEvent(PUBLIC_COMMAND_BOX_NAVIGATE_EVENT, {
    detail: { href },
    cancelable: true,
  });
  if (window.dispatchEvent(event)) window.location.assign(href);
}

async function readCommandPrincipal(): Promise<CommandPrincipal> {
  try {
    const response = await webDemoFetch(toPublicApiUrl("/api/public/frontend-auth/me"), {
      credentials: "include",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return "visitor";
    const payload = (await response.json()) as {
      authenticated?: boolean;
      principal?: { isAdmin?: boolean };
    };
    if (!payload.authenticated || !payload.principal) return "visitor";
    return payload.principal.isAdmin ? "admin" : "reader";
  } catch {
    return "visitor";
  }
}

function readPendingMemoToast(): { href: string; ref: string; title?: string } | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(MEMO_TOAST_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(MEMO_TOAST_KEY);
    const parsed = JSON.parse(raw) as { href?: unknown; ref?: unknown; title?: unknown };
    const href = pickString(parsed.href);
    const ref = pickString(parsed.ref);
    if (!href || !ref) return null;
    return { href, ref, title: pickString(parsed.title) ?? undefined };
  } catch {
    return null;
  }
}

function writePendingMemoToast(value: { href: string; ref: string; title?: string }) {
  try {
    window.sessionStorage.setItem(MEMO_TOAST_KEY, JSON.stringify(value));
  } catch {
    // The toast is an enhancement; navigation still succeeds.
  }
}

function formatPreview(preview: unknown) {
  if (preview === undefined || preview === null) return null;
  if (typeof preview === "string") return preview.slice(0, 4000);
  try {
    return JSON.stringify(preview, null, 2).slice(0, 4000);
  } catch {
    return String(preview).slice(0, 4000);
  }
}

export default function CommandBox({
  open,
  defaultOpen = false,
  onOpenChange,
  principal: principalOverride,
  currentContent,
  initialText = "",
  navigate = navigateCommandBox,
  execute = defaultExecuteTool,
  list = listTools,
  className,
}: CommandBoxProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = open ?? internalOpen;
  const [text, setText] = useState(initialText);
  const [composeMode, setComposeMode] = useState<ComposeMode>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [principal, setPrincipal] = useState<CommandPrincipal>(principalOverride ?? "visitor");
  const [domContent, setDomContent] = useState<CommandContentRef | null>(null);
  const [commandSurface, setCommandSurface] = useState<Set<string> | null>(null);
  const [toolDescriptors, setToolDescriptors] = useState<CommandToolDescriptor[]>([]);
  const [usage, setUsage] = useState<CommandUsage>(() => readCommandUsage());
  const [toolCompose, setToolCompose] = useState<ToolComposeState | null>(null);
  const [toolInput, setToolInput] = useState("");
  const [toolResult, setToolResult] = useState<unknown>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approval, setApproval] = useState<ApprovalState | null>(null);
  const [toast, setToast] = useState<CommandToast | null>(null);
  const listId = useId();
  const helpId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const toolInputRef = useRef<HTMLTextAreaElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const retryRef = useRef<(() => void) | null>(null);
  const loadedPrincipalRef = useRef<CommandPrincipal | null>(null);
  const pendingToastLoadedRef = useRef(false);
  const headerShortcut = useHeaderShortcut();

  const setOpenState = useCallback(
    (next: boolean) => {
      if (open === undefined) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange, open]
  );

  const openWithText = useCallback(
    (nextText: string) => {
      setText(nextText);
      setActiveIndex(0);
      setComposeMode(null);
      setApproval(null);
      setToolCompose(null);
      setToolResult(undefined);
      setToolInput("");
      setError(null);
      setOpenState(true);
    },
    [setOpenState]
  );

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: unknown }>).detail;
      openWithText(typeof detail?.text === "string" ? detail.text : "");
    };
    window.addEventListener(PUBLIC_COMMAND_BOX_OPEN_EVENT, handler);
    return () => window.removeEventListener(PUBLIC_COMMAND_BOX_OPEN_EVENT, handler);
  }, [openWithText]);

  useEffect(() => {
    if (principalOverride) {
      setPrincipal(principalOverride);
      return;
    }
    let active = true;
    void readCommandPrincipal().then((next) => {
      if (active) setPrincipal(next);
    });
    return () => {
      active = false;
    };
  }, [principalOverride]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the publish action reads the current runTool closure.
  useEffect(() => {
    if (pendingToastLoadedRef.current) return;
    pendingToastLoadedRef.current = true;
    const pending = readPendingMemoToast();
    if (!pending) return;
    setToast({
      message: pending.title ? `闪念已创建：${pending.title}` : "闪念已创建",
      tone: "success",
      action: {
        label: "发布",
        run: () => {
          void runTool(
            "memo.publish",
            { slug: pending.ref },
            {
              onSuccess: () => setToast({ message: "闪念已发布", tone: "success" }),
            }
          );
        },
      },
    });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 9000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!isOpen) return;
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDomContent(parseCurrentContent());
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) return;
    setApproval(null);
    setError(null);
    setComposeMode(null);
    setToolCompose(null);
    setToolResult(undefined);
    setToolInput("");
    returnFocusRef.current?.focus?.();
    returnFocusRef.current = null;
  }, [isOpen]);

  useEffect(() => {
    if (!approval) return;
    const frame = window.requestAnimationFrame(() => confirmRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [approval]);

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (isOpen) {
          inputRef.current?.focus();
          return;
        }
        openWithText("");
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isOpen, openWithText]);

  const effectiveContent = currentContent ?? domContent;

  const options = useMemo(
    () =>
      buildCommandOptions({
        text,
        principal,
        currentContent: effectiveContent,
        composeMode,
        commandSurface,
        tools: toolDescriptors,
        usage,
      }),
    [commandSurface, composeMode, effectiveContent, principal, text, toolDescriptors, usage]
  );
  useEffect(() => {
    if (!isOpen) return;
    if (loadedPrincipalRef.current === principal) return;
    loadedPrincipalRef.current = principal;
    const controller = new AbortController();
    void list({ signal: controller.signal })
      .then((descriptors) => {
        if (controller.signal.aborted) return;
        setToolDescriptors(descriptors);
        const names = descriptors.map((descriptor) => descriptor.name);
        setCommandSurface(names.length > 0 ? new Set(names) : null);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        loadedPrincipalRef.current = null;
        setToolDescriptors([]);
        setCommandSurface(null);
      });
    return () => {
      controller.abort();
      if (loadedPrincipalRef.current === principal) loadedPrincipalRef.current = null;
    };
  }, [isOpen, list, principal]);

  const go = useCallback(
    (href: string) => {
      setOpenState(false);
      navigate(href);
    },
    [navigate, setOpenState]
  );

  const rememberCommand = useCallback((id: string) => {
    setUsage((previous) => {
      const current = previous[id];
      const next = {
        ...previous,
        [id]: { count: (current?.count ?? 0) + 1, lastAt: Date.now() },
      };
      writeCommandUsage(next);
      return next;
    });
  }, []);

  async function runTool(
    tool: string,
    input: Record<string, unknown>,
    options?: { onSuccess?: (data: unknown) => void; clientRequestId?: string }
  ) {
    const clientRequestId = options?.clientRequestId ?? createClientRequestId();
    setOpenState(true);
    setBusy(true);
    setError(null);
    retryRef.current = () => {
      void runTool(tool, input, { ...options, clientRequestId });
    };
    const result = await execute(tool, input, { clientRequestId });
    setBusy(false);
    if (result.status === "approval_required") {
      setApproval({ tool, input, approval: result.approval, onSuccess: options?.onSuccess });
      return;
    }
    if (result.status === "error") {
      setError(result.error.message);
      return;
    }
    retryRef.current = null;
    setApproval(null);
    setOpenState(false);
    options?.onSuccess?.(result.data);
  }

  async function confirmApproval() {
    if (!approval || busy) return;
    setBusy(true);
    setError(null);
    const result = await execute(approval.tool, approval.input, {
      approvalId: approval.approval.id,
      clientRequestId: createClientRequestId(),
    });
    setBusy(false);
    if (result.status === "approval_required") {
      setApproval((current) => (current ? { ...current, approval: result.approval } : current));
      return;
    }
    if (result.status === "error") {
      setError(result.error.message);
      return;
    }
    const onSuccess = approval.onSuccess;
    setApproval(null);
    if (!approval.keepOpen) setOpenState(false);
    onSuccess?.(result.data);
  }

  async function runGenericTool(
    tool: string,
    input: Record<string, unknown>,
    clientRequestId = createClientRequestId()
  ) {
    setBusy(true);
    setError(null);
    retryRef.current = () => {
      void runGenericTool(tool, input, clientRequestId);
    };
    const result = await execute(tool, input, { clientRequestId });
    setBusy(false);
    if (result.status === "approval_required") {
      setApproval({
        tool,
        input,
        approval: result.approval,
        keepOpen: true,
        onSuccess: (data) => {
          setToolCompose(null);
          setToolResult(data);
        },
      });
      return;
    }
    if (result.status === "error") {
      setError(result.error.message);
      return;
    }
    retryRef.current = null;
    setToolCompose(null);
    setToolResult(result.data);
    setOpenState(true);
  }

  function executeToolCompose() {
    if (!toolCompose) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(toolInput);
    } catch {
      setError("参数必须是 JSON");
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      setError("参数必须是 JSON 对象");
      return;
    }
    void runGenericTool(toolCompose.tool, parsed as Record<string, unknown>);
  }

  async function createMemo(value: string, clientRequestId = createClientRequestId()) {
    const body = value.trim();
    if (!body) return;
    setBusy(true);
    setError(null);
    retryRef.current = () => {
      void createMemo(value, clientRequestId);
    };
    const result = await execute("memo.create", { body }, { clientRequestId });
    setBusy(false);
    if (result.status === "approval_required") {
      setApproval({
        tool: "memo.create",
        input: { body },
        approval: result.approval,
      });
      return;
    }
    if (result.status === "error") {
      setError(result.error.message);
      return;
    }
    const href = memoHrefFromResult(result.data);
    if (!href) {
      setError("闪念已创建，但响应缺少可跳转的标识。请输入内容重试或到后台查看。");
      return;
    }
    const record =
      result.data && typeof result.data === "object"
        ? (result.data as Record<string, unknown>)
        : {};
    const memo =
      record.memo && typeof record.memo === "object"
        ? (record.memo as Record<string, unknown>)
        : null;
    const ref = pickString(record.slug, memo?.slug, record.id, memo?.id, record.memoId) ?? "";
    writePendingMemoToast({
      href,
      ref,
      title: pickString(record.title, memo?.title) ?? undefined,
    });
    retryRef.current = null;
    go(href);
  }

  function executeOption(option: CommandOption) {
    if (option.disabled) return;
    rememberCommand(option.id);
    const action = option.action;
    switch (action.kind) {
      case "search": {
        const query = action.query.trim();
        const searchPath = publicPath("/search").replace(/\/$/, "");
        go(query ? `${searchPath}?q=${encodeURIComponent(query)}&mode=rag` : searchPath);
        return;
      }
      case "navigate":
        go(publicPath(action.href));
        return;
      case "create-memo":
        void createMemo(action.text);
        return;
      case "create-post": {
        const title = action.title.trim();
        go(
          publicPath(
            title ? `/admin/posts/editor?title=${encodeURIComponent(title)}` : "/admin/posts/editor"
          )
        );
        return;
      }
      case "assistant":
        setOpenState(false);
        window.dispatchEvent(
          new CustomEvent(PUBLIC_ASSISTANT_OPEN_EVENT, { detail: { prompt: action.prompt } })
        );
        return;
      case "compose":
        setComposeMode(action.target);
        setText("");
        setActiveIndex(0);
        setError(null);
        inputRef.current?.focus();
        return;
      case "tool":
        if (action.generic) {
          const schema = action.inputJsonSchema;
          const required =
            schema &&
            typeof schema === "object" &&
            !Array.isArray(schema) &&
            "required" in schema &&
            Array.isArray(schema.required)
              ? schema.required
              : [];
          const skeleton = toolInputSkeleton(schema);
          if (required.length === 0) {
            void runGenericTool(action.tool, skeleton);
            return;
          }
          setToolCompose({
            tool: action.tool,
            label: option.label,
            description: option.description,
          });
          setToolInput(JSON.stringify(skeleton, null, 2));
          setToolResult(undefined);
          setError(null);
          requestAnimationFrame(() => toolInputRef.current?.focus());
          return;
        }
        void runTool(action.tool, action.input, {
          onSuccess: () => {
            if (action.success === "reload") {
              window.location.reload();
              return;
            }
            go(publicPath(action.success === "posts" ? "/posts" : "/memos"));
          },
        });
        return;
    }
  }

  const moveActive = (delta: number) => {
    if (options.length === 0) return;
    let next = activeIndex;
    for (let step = 0; step < options.length; step += 1) {
      next = (next + delta + options.length) % options.length;
      if (!options[next]?.disabled) {
        setActiveIndex(next);
        return;
      }
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (approval) {
      if (event.key === "Escape") {
        event.preventDefault();
        setApproval(null);
      }
      return;
    }
    if (toolCompose || toolResult !== undefined) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (options.length === 0) return;
      if (event.shiftKey) moveActive(-1);
      else moveActive(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      const first = options.findIndex((option) => !option.disabled);
      if (first >= 0) setActiveIndex(first);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      for (let index = options.length - 1; index >= 0; index -= 1) {
        if (!options[index]?.disabled) {
          setActiveIndex(index);
          return;
        }
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setOpenState(false);
      return;
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      const option = options[activeIndex];
      if (!option || option.disabled) return;
      event.preventDefault();
      executeOption(option);
    }
  };

  const placeholder = composeMode
    ? composeMode === "memo"
      ? "输入闪念正文后回车…"
      : "输入文章标题后回车…"
    : approval
      ? "确认下方操作"
      : "搜索，或输入 > 命令、? 交给助手";

  const optionCount = options.length;
  const activeOption = options[activeIndex];
  const preview = approval ? formatPreview(approval.approval.preview) : null;
  const dialog =
    isOpen && typeof document !== "undefined"
      ? createPortal(
          <DialogPrimitive.Root open={isOpen} onOpenChange={setOpenState} modal>
            <div className="nature-command-overlay" data-testid="command-box-overlay">
              <DialogPrimitive.Overlay className="nature-command-backdrop" />
              <DialogPrimitive.Content
                ref={dialogRef}
                aria-label="命令框"
                aria-busy={busy || undefined}
                className={`nature-command-dialog ${className ?? ""}`}
                data-testid="command-box-dialog"
                onEscapeKeyDown={(event) => {
                  if (!approval) return;
                  event.preventDefault();
                  setApproval(null);
                }}
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  const input = inputRef.current;
                  if (!input) return;
                  input.focus({ preventScroll: true });
                  input.setSelectionRange(input.value.length, input.value.length);
                }}
              >
                <DialogPrimitive.Title className="sr-only">命令框</DialogPrimitive.Title>
                <div className="nature-command-input-row">
                  <Icon
                    name={
                      toolCompose
                        ? "tabler:tool"
                        : approval
                          ? "tabler:shield-check"
                          : "tabler:command"
                    }
                    className="h-5 w-5 shrink-0 text-[color:var(--nature-text-faint)]"
                  />
                  <input
                    ref={inputRef}
                    type="text"
                    role="combobox"
                    aria-label="命令输入"
                    aria-autocomplete="list"
                    aria-expanded={
                      !approval && !toolCompose && toolResult === undefined && optionCount > 0
                    }
                    aria-controls={
                      !approval && !toolCompose && toolResult === undefined && optionCount > 0
                        ? listId
                        : undefined
                    }
                    aria-activedescendant={
                      !approval && !toolCompose && toolResult === undefined && activeOption
                        ? commandOptionId(activeOption)
                        : undefined
                    }
                    aria-describedby={helpId}
                    className="nature-command-input"
                    value={text}
                    placeholder={placeholder}
                    autoComplete="off"
                    spellCheck={false}
                    readOnly={
                      Boolean(approval) || Boolean(toolCompose) || toolResult !== undefined || busy
                    }
                    onChange={(event) => {
                      setText(event.target.value);
                      setActiveIndex(0);
                      setComposeMode(null);
                      setError(null);
                    }}
                    onKeyDown={handleInputKeyDown}
                    data-testid="command-box-input"
                  />
                  <kbd className="nature-command-kbd">Esc</kbd>
                </div>

                <div className="nature-command-results" data-testid="command-box-results">
                  {toolResult !== undefined ? (
                    <div className="nature-command-tool" data-testid="command-box-result">
                      <div className="nature-command-hint">命令结果</div>
                      <pre className="nature-command-preview">{formatPreview(toolResult)}</pre>
                      <div className="nature-command-approval-actions">
                        <button
                          type="button"
                          className="nature-button nature-button-outline text-sm"
                          onClick={() => {
                            setToolResult(undefined);
                            setOpenState(false);
                          }}
                        >
                          关闭
                        </button>
                      </div>
                    </div>
                  ) : toolCompose && !approval ? (
                    <div className="nature-command-tool" data-testid="command-box-tool">
                      <div className="nature-command-hint">输入 JSON 参数，⌘↵ 执行</div>
                      {toolCompose.description ? (
                        <p className="nature-command-tool-description">{toolCompose.description}</p>
                      ) : null}
                      <textarea
                        ref={toolInputRef}
                        className="nature-command-json-input"
                        value={toolInput}
                        spellCheck={false}
                        aria-label={`${toolCompose.label} 参数`}
                        onChange={(event) => setToolInput(event.target.value)}
                        onKeyDown={(event) => {
                          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                            event.preventDefault();
                            executeToolCompose();
                          }
                        }}
                        data-testid="command-box-tool-input"
                      />
                      <div className="nature-command-approval-actions">
                        <button
                          type="button"
                          className="nature-button nature-button-primary text-sm"
                          disabled={busy}
                          onClick={executeToolCompose}
                          data-testid="command-box-tool-execute"
                        >
                          {busy ? "执行中…" : "执行"}
                        </button>
                        <button
                          type="button"
                          className="nature-button nature-button-outline text-sm"
                          disabled={busy}
                          onClick={() => {
                            setToolCompose(null);
                            setToolInput("");
                            setError(null);
                          }}
                        >
                          返回
                        </button>
                      </div>
                      {error ? (
                        <div
                          role="alert"
                          className="nature-command-error"
                          data-testid="command-box-error"
                        >
                          <span>{error}</span>
                        </div>
                      ) : null}
                    </div>
                  ) : approval ? (
                    <div className="nature-command-approval" data-testid="command-box-approval">
                      <div className="nature-command-approval-heading">
                        <span className="nature-kicker px-2 py-0.5 text-[0.7rem]">需要确认</span>
                        <p>{approval.approval.summary}</p>
                      </div>
                      {preview ? <pre className="nature-command-preview">{preview}</pre> : null}
                      {error ? (
                        <div
                          role="alert"
                          className="nature-command-error"
                          data-testid="command-box-approval-error"
                        >
                          <span>{error}</span>
                        </div>
                      ) : null}
                      <div className="nature-command-approval-actions">
                        <button
                          ref={confirmRef}
                          type="button"
                          className="nature-button nature-button-primary text-sm"
                          disabled={busy}
                          onClick={() => void confirmApproval()}
                          data-testid="command-box-confirm"
                        >
                          {busy ? "执行中…" : "确认执行"}
                        </button>
                        <button
                          type="button"
                          className="nature-button nature-button-outline text-sm"
                          disabled={busy}
                          onClick={() => setApproval(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="nature-command-body">
                      <div id={helpId} className="sr-only" data-testid="command-box-hint">
                        {text.trimStart().startsWith(">")
                          ? "> 命令：输入关键词筛选全部命令"
                          : text.startsWith("?") || text.startsWith("？")
                            ? "? 把当前文字交给知识助手"
                            : composeMode
                              ? "回车创建，Esc 返回"
                              : !text.trim() && optionCount > 0
                                ? "选择指令，或输入关键词搜索"
                                : "回车 AI 搜索；> 命令；? 助手"}
                      </div>
                      {optionCount > 0 ? (
                        <div
                          id={listId}
                          role="listbox"
                          aria-label="命令选项"
                          className="nature-command-list"
                        >
                          {options.map((option, index) => (
                            <button
                              key={option.id}
                              type="button"
                              id={commandOptionId(option)}
                              role="option"
                              tabIndex={-1}
                              aria-selected={index === activeIndex}
                              aria-disabled={option.disabled || undefined}
                              className={`nature-command-option${index === activeIndex ? " is-active" : ""}${option.disabled ? " is-disabled" : ""}`}
                              onMouseMove={() => {
                                if (!option.disabled && index !== activeIndex)
                                  setActiveIndex(index);
                              }}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => executeOption(option)}
                              data-testid={`command-option-${option.id}`}
                            >
                              <span className="nature-command-option-icon" aria-hidden="true">
                                <Icon name={option.icon} className="h-4 w-4" />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium">
                                  {option.label}
                                </span>
                                {option.description ? (
                                  <span className="block truncate text-xs text-[color:var(--nature-text-soft)]">
                                    {option.description}
                                  </span>
                                ) : null}
                              </span>
                              {index === activeIndex && !option.disabled ? (
                                <kbd className="nature-command-kbd">↵</kbd>
                              ) : null}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="nature-command-empty" data-testid="command-box-empty">
                          <p className="text-sm text-[color:var(--nature-text-soft)]">
                            {text.trim()
                              ? "没有匹配的命令。"
                              : "输入关键词开始搜索，或输入 > 浏览命令、? 交给助手。"}
                          </p>
                        </div>
                      )}
                      {error ? (
                        <div
                          role="alert"
                          className="nature-command-error"
                          data-testid="command-box-error"
                        >
                          <span>{error}</span>
                          {retryRef.current ? (
                            <button
                              type="button"
                              className="nature-button nature-button-outline text-xs"
                              onClick={() => retryRef.current?.()}
                              data-testid="command-box-retry"
                            >
                              重试
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  )}

                  <footer className="nature-command-footer" aria-hidden="true">
                    <span>
                      <kbd className="nature-command-kbd">↑↓</kbd> 选择
                    </span>
                    <span>
                      <kbd className="nature-command-kbd">↵</kbd> 执行
                    </span>
                    <span>
                      <kbd className="nature-command-kbd">Esc</kbd> 关闭
                    </span>
                    {!approval ? <span className="ml-auto">{headerShortcut}</span> : null}
                  </footer>
                </div>
              </DialogPrimitive.Content>
            </div>
          </DialogPrimitive.Root>,
          document.body
        )
      : null;

  const toastView =
    toast && typeof document !== "undefined"
      ? createPortal(
          <div
            role={toast.tone === "error" ? "alert" : "status"}
            className="nature-command-toast nature-surface"
            data-testid="command-box-toast"
          >
            <Icon
              name={toast.tone === "error" ? "tabler:alert-circle" : "tabler:circle-check"}
              className="h-5 w-5 shrink-0 text-[color:var(--nature-accent-strong)]"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 text-sm">{toast.message}</span>
            {toast.action ? (
              <button
                type="button"
                className="nature-button nature-button-outline text-sm"
                onClick={() => {
                  const action = toast.action;
                  setToast(null);
                  action?.run();
                }}
              >
                {toast.action.label}
              </button>
            ) : null}
            <button
              type="button"
              className="nature-icon-button inline-flex h-8 w-8"
              aria-label="关闭通知"
              onClick={() => setToast(null)}
            >
              <Icon name="tabler:x" className="h-4 w-4" />
            </button>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      {dialog}
      {toastView}
    </>
  );
}

function TriggerIcon() {
  return <Icon name="tabler:search" className="h-5 w-5 text-[color:var(--nature-text-faint)]" />;
}

export type CommandBoxTriggerProps = {
  variant?: "header" | "icon" | "page";
  value?: string;
  className?: string;
  inputId?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  placeholder?: string;
  label?: string;
};

export function CommandBoxTrigger({
  variant = "header",
  value = "",
  className,
  inputId,
  inputRef,
  placeholder = "搜索文章...",
  label = "搜索",
}: CommandBoxTriggerProps) {
  const headerShortcut = useHeaderShortcut();
  if (variant === "icon") {
    return (
      <button
        type="button"
        className={`nature-header-search-link nature-icon-button inline-flex ${className ?? ""}`}
        aria-label={label}
        aria-haspopup="dialog"
        onClick={() => openCommandBox("")}
        data-testid="command-box-trigger-icon"
      >
        <Icon name="tabler:search" className="nature-header-tool-icon h-5 w-5" />
      </button>
    );
  }

  if (variant === "page") {
    return (
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        value={value}
        readOnly
        placeholder={placeholder}
        className="nature-input self-stretch cursor-pointer"
        aria-label={label}
        aria-haspopup="dialog"
        data-search-query-input
        data-testid="command-box-trigger-page"
        onClick={() => openCommandBox(value)}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
            event.preventDefault();
            openCommandBox(value);
            return;
          }
          if (event.key.length === 1) {
            event.preventDefault();
            openCommandBox(`${value}${event.key}`);
          }
        }}
      />
    );
  }

  return (
    <button
      type="button"
      className={`nature-header-search-form nature-input-shell nature-header-search min-w-[18rem] w-auto text-left 2xl:min-w-[20rem] ${className ?? ""}`}
      aria-label="打开命令框"
      aria-haspopup="dialog"
      onClick={() => openCommandBox("")}
      data-testid="command-box-trigger-header"
    >
      <TriggerIcon />
      <span className="min-w-0 flex-1 truncate text-sm text-[color:var(--nature-text-faint)]">
        {placeholder}
      </span>
      <kbd className="nature-command-kbd hidden sm:inline-flex">{headerShortcut}</kbd>
    </button>
  );
}
