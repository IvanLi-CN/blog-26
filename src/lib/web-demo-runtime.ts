import { setThemePreference } from "./theme";
import {
  type AssistantMarkdownScene,
  assistantMarkdownSceneNames,
  assistantMarkdownSceneOptions,
} from "./web-demo-scenes";

export const WEB_DEMO_STATE_EVENT = "web-demo:state-change";
export const WEB_DEMO_ACTION_EVENT = "web-demo:action";
export const WEB_DEMO_MOTION_EVENT = "web-demo:motion-change";
export const WEB_DEMO_ROUTE_EVENT = "web-demo:route-change";
export const WEB_DEMO_MUTATION_EVENT = "web-demo:mutation";
export const WEB_DEMO_CLIPPING_SLUG = "memo-web-demo-1181";
export const WEB_DEMO_QUICK_EDIT_SLUG = "memo-web-demo-1182";
export const WEB_DEMO_SITE_FEATURE_STATE_KEY = "web-demo-site-feature-state-v1";

const WEB_DEMO_SESSION_KEY = "web-demo-global-environment";

export type WebDemoApp = "public" | "admin";
export type WebDemoPersona = "guest" | "user" | "admin";
export type WebDemoConnection = "online" | "offline";
export type WebDemoDelayMode = "normal" | "slow" | "custom";
export type WebDemoThemeSelection = "light" | "dark" | "system";
export type WebDemoMotionPreference = "system" | "reduce";
export type WebDemoGithubBinding = "unbound" | "bound";

/** @deprecated Use WebDemoConnection and WebDemoDelayMode for new code. */
export type WebDemoNetwork = "healthy" | "slow" | "offline";

export type WebDemoDataMode = "fixture" | "dense" | "empty" | "motion";
export type WebDemoScene =
  | AssistantMarkdownScene
  | "public-reading"
  | "comments-target-unavailable"
  | "comments-avatar-failure"
  | "memo-middle"
  | "memo-quick-edit"
  | "memo-newest"
  | "memo-oldest"
  | "memo-network-fault"
  | "memo-system-share-success"
  | "clipping-ready"
  | "clipping-processing"
  | "clipping-translation-failure"
  | "clipping-previous-version"
  | "clipping-long-article"
  | "playbook-index"
  | "playbook-topic"
  | "search-ready"
  | "search-rewrite-ready"
  | "search-ai-unavailable"
  | "search-index-unavailable"
  | "assistant-ready"
  | "assistant-archived"
  | "assistant-generating"
  | "assistant-quota-exhausted"
  | "assistant-expired"
  | "assistant-failure"
  | "assistant-reconnecting"
  | "admin-login-oidc"
  | "admin-login-otp"
  | "admin-oidc-settings"
  | "admin-dashboard"
  | "admin-editor"
  | "admin-sync-unindexed"
  | "admin-sync-partial"
  | "admin-sync-outdated"
  | "admin-sync-failed"
  | "admin-sync-unconfigured"
  | "admin-sync-disabled"
  | "admin-repo-running-push"
  | "admin-repo-running-pull"
  | "admin-repo-partial"
  | "admin-repo-complete"
  | "admin-repo-unconfigured"
  | "admin-repo-legacy"
  | "admin-merge-batch"
  | "admin-sync-history"
  | "system-share-loading"
  | "system-share-confirmation"
  | "system-share-publishing"
  | "system-share-success"
  | "system-share-error"
  | "system-share-response-loss"
  | "system-share-empty"
  | "system-share-auth-required"
  | "system-share-storage-failure"
  | "system-share-attachments"
  | "system-share-clipping"
  | "system-share-guest"
  | "mains-aegis-preview-ready"
  | "mains-aegis-preview-loading"
  | "mains-aegis-preview-error"
  | "mains-aegis-preview-expanded";

export type WebDemoSceneState = {
  scene: WebDemoScene;
  data: WebDemoDataMode;
};

export type WebDemoEnvironment = {
  persona: WebDemoPersona;
  githubBinding: WebDemoGithubBinding;
  connection: WebDemoConnection;
  delay: WebDemoDelayMode;
  delayMs: number;
  theme: WebDemoThemeSelection;
  motion: WebDemoMotionPreference;
};

export type WebDemoSiteFeatureState = {
  revision: number;
  updatedAt: number | null;
  serviceEnabled: boolean;
  launcherEnabled: boolean;
};

const defaultWebDemoSiteFeatureState: WebDemoSiteFeatureState = {
  revision: 0,
  updatedAt: null,
  serviceEnabled: true,
  launcherEnabled: true,
};

/** Compatibility snapshot for existing scene consumers. New code should use WebDemoRuntimeState. */
export type WebDemoState = WebDemoSceneState & {
  persona: WebDemoPersona;
  /** Optional for legacy in-memory consumers; normalized states always include it. */
  githubBinding?: WebDemoGithubBinding;
  network: WebDemoNetwork;
};

export type WebDemoRuntimeState = {
  sceneState: WebDemoSceneState;
  environment: WebDemoEnvironment;
};

export type WebDemoStateChangeKey =
  | "scene"
  | "data"
  | "persona"
  | "githubBinding"
  | "connection"
  | "delay"
  | "theme"
  | "motion";

export type WebDemoStateChangeDetail = {
  state: WebDemoState;
  sceneState: WebDemoSceneState;
  environment: WebDemoEnvironment;
  changed: WebDemoStateChangeKey[];
};

export type WebDemoAction = "refresh-data" | "simulate-save" | "reset-state" | "clear-mutations";

export type WebDemoActionDetail = {
  action: WebDemoAction;
  label: string;
  at: number;
};

export type WebDemoMutation = {
  id: string;
  label: string;
  detail: string;
  at: number;
};

export type WebDemoSceneOption = {
  value: WebDemoScene;
  label: string;
  description: string;
};

const stateKeys = {
  scene: "d_scene",
  data: "d_data",
  persona: "d_persona",
  githubBinding: "d_github_binding",
  connection: "d_connection",
  delay: "d_delay",
  delayMs: "d_delay_ms",
  theme: "d_theme",
  motion: "d_motion",
  legacyNetwork: "d_network",
} as const;

const defaultSceneState: WebDemoSceneState = {
  scene: "public-reading",
  data: "fixture",
};

const defaultEnvironment: WebDemoEnvironment = {
  persona: "guest",
  githubBinding: "unbound",
  connection: "online",
  delay: "normal",
  delayMs: 1500,
  theme: "system",
  motion: "system",
};

const scenes = [
  ...assistantMarkdownSceneNames,
  "public-reading",
  "comments-target-unavailable",
  "comments-avatar-failure",
  "memo-middle",
  "memo-quick-edit",
  "memo-newest",
  "memo-oldest",
  "memo-network-fault",
  "memo-system-share-success",
  "clipping-ready",
  "clipping-processing",
  "clipping-translation-failure",
  "clipping-previous-version",
  "clipping-long-article",
  "playbook-index",
  "playbook-topic",
  "search-ready",
  "search-rewrite-ready",
  "search-ai-unavailable",
  "search-index-unavailable",
  "assistant-ready",
  "assistant-archived",
  "assistant-generating",
  "assistant-quota-exhausted",
  "assistant-expired",
  "assistant-failure",
  "assistant-reconnecting",
  "admin-login-oidc",
  "admin-login-otp",
  "admin-oidc-settings",
  "admin-dashboard",
  "admin-editor",
  "admin-sync-unindexed",
  "admin-sync-partial",
  "admin-sync-outdated",
  "admin-sync-failed",
  "admin-sync-unconfigured",
  "admin-sync-disabled",
  "admin-repo-running-push",
  "admin-repo-running-pull",
  "admin-repo-partial",
  "admin-repo-complete",
  "admin-repo-unconfigured",
  "admin-repo-legacy",
  "admin-merge-batch",
  "admin-sync-history",
  "system-share-loading",
  "system-share-confirmation",
  "system-share-publishing",
  "system-share-success",
  "system-share-error",
  "system-share-response-loss",
  "system-share-empty",
  "system-share-auth-required",
  "system-share-storage-failure",
  "system-share-attachments",
  "system-share-clipping",
  "system-share-guest",
  "mains-aegis-preview-ready",
  "mains-aegis-preview-loading",
  "mains-aegis-preview-error",
  "mains-aegis-preview-expanded",
] as const satisfies readonly WebDemoScene[];
const personas = ["guest", "user", "admin"] as const satisfies readonly WebDemoPersona[];
const githubBindings = ["unbound", "bound"] as const satisfies readonly WebDemoGithubBinding[];
const connections = ["online", "offline"] as const satisfies readonly WebDemoConnection[];
const delays = ["normal", "slow", "custom"] as const satisfies readonly WebDemoDelayMode[];
const themes = ["light", "dark", "system"] as const satisfies readonly WebDemoThemeSelection[];
const motions = ["system", "reduce"] as const satisfies readonly WebDemoMotionPreference[];
const dataModes = [
  "fixture",
  "dense",
  "empty",
  "motion",
] as const satisfies readonly WebDemoDataMode[];

function isValue<T extends string>(
  value: string | null | undefined,
  values: readonly T[]
): value is T {
  return value !== null && value !== undefined && values.includes(value as T);
}

function getLocation(location?: Pick<Location, "pathname" | "search">) {
  if (location) return location;
  return window.location;
}

export function getWebDemoEditSlug(location?: Pick<Location, "pathname" | "search">) {
  return new URLSearchParams(getLocation(location).search).get("d_edit")?.trim() || null;
}

function clampDelayMs(value: number) {
  return Math.min(30_000, Math.max(0, Math.trunc(value)));
}

function isValidDelayMs(value: string | null | undefined): value is string {
  if (!value || !/^\d+$/.test(value)) return false;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 30_000;
}

function readSessionEnvironment(): Partial<WebDemoEnvironment> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(WEB_DEMO_SESSION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<WebDemoEnvironment>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeSessionEnvironment(environment: WebDemoEnvironment) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(WEB_DEMO_SESSION_KEY, JSON.stringify(environment));
  } catch {
    // Session storage is an optional reproduction aid; URL state remains authoritative.
  }
}

export function getWebDemoSiteFeatureState(): WebDemoSiteFeatureState {
  if (typeof window === "undefined") return { ...defaultWebDemoSiteFeatureState };
  try {
    const raw = JSON.parse(
      window.sessionStorage.getItem(WEB_DEMO_SITE_FEATURE_STATE_KEY) || "null"
    ) as Partial<WebDemoSiteFeatureState> | null;
    if (!raw || typeof raw !== "object") return { ...defaultWebDemoSiteFeatureState };
    return {
      revision:
        typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 0
          ? raw.revision
          : defaultWebDemoSiteFeatureState.revision,
      updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : null,
      serviceEnabled:
        typeof raw.serviceEnabled === "boolean"
          ? raw.serviceEnabled
          : defaultWebDemoSiteFeatureState.serviceEnabled,
      launcherEnabled:
        typeof raw.launcherEnabled === "boolean"
          ? raw.launcherEnabled
          : defaultWebDemoSiteFeatureState.launcherEnabled,
    };
  } catch {
    return { ...defaultWebDemoSiteFeatureState };
  }
}

export function setWebDemoSiteFeatureState(state: WebDemoSiteFeatureState) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(WEB_DEMO_SITE_FEATURE_STATE_KEY, JSON.stringify(state));
  } catch {
    // Session storage is an optional bridge between the separate Demo builds.
  }
}

function legacyNetworkToEnvironment(
  network: WebDemoNetwork
): Pick<WebDemoEnvironment, "connection" | "delay"> {
  if (network === "offline") return { connection: "offline", delay: "normal" };
  return { connection: "online", delay: network === "slow" ? "slow" : "normal" };
}

function environmentToLegacyNetwork(environment: WebDemoEnvironment): WebDemoNetwork {
  if (environment.connection === "offline") return "offline";
  return environment.delay === "slow" ? "slow" : "healthy";
}

export function getDefaultWebDemoSceneState(pathname = ""): WebDemoSceneState {
  if (pathname.startsWith("/projects/mains-aegis")) {
    return { ...defaultSceneState, scene: "mains-aegis-preview-ready" };
  }
  if (pathname.startsWith("/share"))
    return { ...defaultSceneState, scene: "system-share-confirmation" };
  if (pathname.startsWith("/admin/oidc-settings"))
    return { ...defaultSceneState, scene: "admin-oidc-settings" };
  if (isAdminLoginPath(pathname)) return { ...defaultSceneState, scene: "admin-login-oidc" };
  if (pathname.startsWith("/admin")) return { ...defaultSceneState, scene: "admin-dashboard" };
  if (pathname.startsWith("/playbook/topics/"))
    return { ...defaultSceneState, scene: "playbook-topic" };
  if (pathname.startsWith("/playbook")) return { ...defaultSceneState, scene: "playbook-index" };
  if (isClippingWebDemoPath(pathname)) return { ...defaultSceneState, scene: "clipping-ready" };
  if (pathname.startsWith("/memos")) return { ...defaultSceneState, scene: "memo-newest" };
  if (pathname.startsWith("/search")) return { ...defaultSceneState, scene: "search-ready" };
  if (pathname.startsWith("/chat")) return { ...defaultSceneState, scene: "assistant-ready" };
  return { ...defaultSceneState };
}

export function isClippingWebDemoPath(pathname: string) {
  return pathname.replace(/\/$/, "").endsWith(`/memos/${WEB_DEMO_CLIPPING_SLUG}`);
}

function isAdminLoginPath(pathname: string) {
  return (
    pathname === "/login" ||
    pathname.startsWith("/login/") ||
    pathname === "/admin/login" ||
    pathname.startsWith("/admin/login/")
  );
}

export function getDefaultWebDemoEnvironment(pathname = "", app: WebDemoApp = "public") {
  // The console artifact also renders its product routes as the administrator:
  // the memo data and the share API both default to the admin identity there, so a
  // `guest` default would label private content as 未登录 and make the next publish
  // fail with 403. The public artifact keeps the visitor default.
  const consoleDemo =
    app === "admin" ||
    (typeof document !== "undefined" &&
      document.documentElement.dataset.consoleWebDemoBuild === "true");
  return {
    ...defaultEnvironment,
    persona: isAdminLoginPath(pathname)
      ? "guest"
      : pathname.startsWith("/admin") || consoleDemo
        ? "admin"
        : "guest",
  } satisfies WebDemoEnvironment;
}

export function normalizeWebDemoEnvironment(
  environment: Partial<WebDemoEnvironment>,
  pathname = "",
  app: WebDemoApp = pathname.startsWith("/admin") ? "admin" : "public"
): WebDemoEnvironment {
  const fallback = getDefaultWebDemoEnvironment(pathname, app);
  const delayMs = Number.isSafeInteger(environment.delayMs)
    ? clampDelayMs(environment.delayMs as number)
    : fallback.delayMs;
  return {
    persona: isValue(environment.persona, personas) ? environment.persona : fallback.persona,
    githubBinding: isValue(environment.githubBinding, githubBindings)
      ? environment.githubBinding
      : fallback.githubBinding,
    connection: isValue(environment.connection, connections)
      ? environment.connection
      : fallback.connection,
    delay: isValue(environment.delay, delays) ? environment.delay : fallback.delay,
    delayMs,
    theme: isValue(environment.theme, themes) ? environment.theme : fallback.theme,
    motion: isValue(environment.motion, motions) ? environment.motion : fallback.motion,
  };
}

export function normalizeWebDemoSceneState(
  state: Partial<WebDemoSceneState>,
  pathname = "",
  app: WebDemoApp = pathname.startsWith("/admin") ? "admin" : "public"
): WebDemoSceneState {
  const fallback = getDefaultWebDemoSceneState(pathname);
  let scene = isValue(state.scene, scenes) ? state.scene : fallback.scene;
  if (
    app === "admin" &&
    (scene.startsWith("memo-") || scene.startsWith("clipping-") || scene.startsWith("comments-"))
  )
    scene = "admin-dashboard";
  if (app === "public" && scene.startsWith("admin-")) scene = fallback.scene;
  if (isAdminLoginPath(pathname)) {
    if (!scene.startsWith("admin-login-")) scene = fallback.scene;
  } else if (scene.startsWith("admin-login-")) {
    scene = fallback.scene;
  }
  if (pathname.startsWith("/admin/oidc-settings")) {
    if (scene !== "admin-oidc-settings") scene = fallback.scene;
  } else if (scene === "admin-oidc-settings") {
    scene = fallback.scene;
  }
  if (!pathname.startsWith("/projects/mains-aegis") && scene.startsWith("mains-aegis-")) {
    scene = fallback.scene;
  }
  if (app === "public" && scene.startsWith("clipping-") && !isClippingWebDemoPath(pathname)) {
    scene = fallback.scene;
  }
  if (
    isClippingWebDemoPath(pathname) &&
    !scene.startsWith("clipping-") &&
    !scene.startsWith("comments-") &&
    !scene.startsWith("assistant-markdown-")
  )
    scene = fallback.scene;
  return {
    scene,
    data: isValue(state.data, dataModes) ? state.data : fallback.data,
  };
}

export function getDefaultWebDemoState(pathname = ""): WebDemoState {
  const app: WebDemoApp = pathname.startsWith("/admin") ? "admin" : "public";
  return toLegacyWebDemoState({
    sceneState: getDefaultWebDemoSceneState(pathname),
    environment: getDefaultWebDemoEnvironment(pathname, app),
  });
}

export function normalizeWebDemoState(
  state: Partial<WebDemoState>,
  pathname = "",
  app: WebDemoApp = pathname.startsWith("/admin") ? "admin" : "public"
): WebDemoState {
  const legacyNetwork = isValue(state.network, ["healthy", "slow", "offline"] as const)
    ? state.network
    : undefined;
  const environment = normalizeWebDemoEnvironment(
    {
      persona: state.persona,
      githubBinding: state.githubBinding,
      ...(legacyNetwork ? legacyNetworkToEnvironment(legacyNetwork) : {}),
    },
    pathname,
    app
  );
  return toLegacyWebDemoState({
    sceneState: normalizeWebDemoSceneState(state, pathname, app),
    environment,
  });
}

export function getWebDemoEnvironment(
  location?: Pick<Location, "pathname" | "search">,
  app: WebDemoApp = location?.pathname.startsWith("/admin") ? "admin" : "public"
): WebDemoEnvironment {
  const currentLocation = getLocation(location);
  const params = new URLSearchParams(currentLocation.search);
  const session = readSessionEnvironment();
  const fallback = getDefaultWebDemoEnvironment(currentLocation.pathname, app);
  const personaParam = params.get(stateKeys.persona);
  const connectionParam = params.get(stateKeys.connection);
  const delayParam = params.get(stateKeys.delay);
  const delayMsParam = params.get(stateKeys.delayMs);
  const themeParam = params.get(stateKeys.theme);
  const motionParam = params.get(stateKeys.motion);
  const githubBindingParam = params.get(stateKeys.githubBinding);
  const legacyNetwork = params.get(stateKeys.legacyNetwork);
  const legacyEnvironment = isValue(legacyNetwork, ["healthy", "slow", "offline"] as const)
    ? legacyNetworkToEnvironment(legacyNetwork)
    : null;
  const hasNewConnection = isValue(connectionParam, connections);
  const hasNewDelay = isValue(delayParam, delays);
  const hasNewDelayMs = isValidDelayMs(delayMsParam);

  return normalizeWebDemoEnvironment(
    {
      persona: isValue(personaParam, personas)
        ? personaParam
        : isValue(session.persona, personas)
          ? session.persona
          : fallback.persona,
      githubBinding: isValue(githubBindingParam, githubBindings)
        ? githubBindingParam
        : isValue(session.githubBinding, githubBindings)
          ? session.githubBinding
          : fallback.githubBinding,
      connection: hasNewConnection
        ? connectionParam
        : (legacyEnvironment?.connection ??
          (isValue(session.connection, connections) ? session.connection : fallback.connection)),
      delay: hasNewDelay
        ? delayParam
        : (legacyEnvironment?.delay ??
          (isValue(session.delay, delays) ? session.delay : fallback.delay)),
      delayMs: hasNewDelayMs
        ? Number(delayMsParam)
        : Number.isSafeInteger(session.delayMs)
          ? session.delayMs
          : fallback.delayMs,
      theme: isValue(themeParam, themes)
        ? themeParam
        : isValue(session.theme, themes)
          ? session.theme
          : fallback.theme,
      motion: isValue(motionParam, motions)
        ? motionParam
        : isValue(session.motion, motions)
          ? session.motion
          : fallback.motion,
    },
    currentLocation.pathname,
    app
  );
}

export function getWebDemoSceneState(
  location?: Pick<Location, "pathname" | "search">,
  app: WebDemoApp = location?.pathname.startsWith("/admin") ? "admin" : "public"
): WebDemoSceneState {
  const currentLocation = getLocation(location);
  const params = new URLSearchParams(currentLocation.search);
  const sceneParam = params.get(stateKeys.scene);
  const dataParam = params.get(stateKeys.data);
  return normalizeWebDemoSceneState(
    {
      scene: sceneParam && isValue(sceneParam, scenes) ? sceneParam : undefined,
      data: dataParam && isValue(dataParam, dataModes) ? dataParam : undefined,
    },
    currentLocation.pathname,
    app
  );
}

export function getWebDemoRuntimeState(
  location?: Pick<Location, "pathname" | "search">,
  app: WebDemoApp = location?.pathname.startsWith("/admin") ? "admin" : "public"
): WebDemoRuntimeState {
  return {
    sceneState: getWebDemoSceneState(location, app),
    environment: getWebDemoEnvironment(location, app),
  };
}

export function getWebDemoState(
  location?: Pick<Location, "pathname" | "search">,
  app: WebDemoApp = location?.pathname.startsWith("/admin") ? "admin" : "public"
): WebDemoState {
  return toLegacyWebDemoState(getWebDemoRuntimeState(location, app));
}

function toLegacyWebDemoState(runtimeState: WebDemoRuntimeState): WebDemoState {
  return {
    ...runtimeState.sceneState,
    persona: runtimeState.environment.persona,
    githubBinding: runtimeState.environment.githubBinding,
    network: environmentToLegacyNetwork(runtimeState.environment),
  };
}

function runtimeFromLegacyState(
  state: WebDemoState,
  pathname: string,
  app: WebDemoApp
): WebDemoRuntimeState {
  return {
    sceneState: normalizeWebDemoSceneState(state, pathname, app),
    environment: normalizeWebDemoEnvironment(
      {
        persona: state.persona,
        githubBinding: state.githubBinding,
        ...legacyNetworkToEnvironment(state.network),
      },
      pathname,
      app
    ),
  };
}

/**
 * The Inspector's first level: the surfaces the Demo can drive. Each entry owns
 * one route the Demo can render, so an operator picks the page first and the
 * preset data second. Order is the reading order of the product.
 */
export type WebDemoSurfaceId =
  | "share"
  | "memo-detail"
  | "memo-list"
  | "assistant"
  | "search"
  | "playbook"
  | "admin-login"
  | "admin-oidc-settings"
  | "admin"
  | "home";

/**
 * The Demo ships as two artifacts: the public static site and the console bundle,
 * which also serves the admin SPA. A surface only exists in the artifact that
 * builds its route, so the list is derived from the active build instead of
 * offering pages that resolve to the 404 document.
 */
export type WebDemoSurfaceBuild = "public" | "console";

export type WebDemoSurface = {
  id: WebDemoSurfaceId;
  label: string;
  /** Path the Demo navigates to for this surface. `null` means "stay put". */
  path: Partial<Record<WebDemoSurfaceBuild, string>> | null;
  description: string;
};

const WEB_DEMO_SURFACES: WebDemoSurface[] = [
  {
    id: "share",
    label: "页面 · 系统分享确认",
    // The public build renders `/share` as the 404 document: the route is the
    // console's PWA share target.
    path: { console: "/share" },
    description: "控制台系统分享的确认与发布流程。",
  },
  {
    id: "memo-detail",
    label: "页面 · Memo 详情",
    // Seeded per build: the console seeds its own Memos, the public artifact only
    // builds the `memo-web-demo-*` records. A slug created by publishing does not
    // exist until a publish happens, so it cannot be a navigation target.
    path: {
      console: "/memos/console-demo-public-weekly-notes/",
      public: `/memos/${WEB_DEMO_CLIPPING_SLUG}/`,
    },
    description: "单条 Memo 的详情、评论与跨页成功提示。",
  },
  {
    id: "memo-list",
    label: "页面 · Memo 时间线",
    path: { public: "/memos/", console: "/memos/" },
    description: "时间线分页、快速编辑与网络故障。",
  },
  {
    id: "assistant",
    label: "页面 · 知识对话",
    path: { public: "/chat", console: "/chat" },
    description: "对话列表、生成过程与失败表面。",
  },
  {
    id: "search",
    label: "页面 · 搜索",
    path: { public: "/search", console: "/search" },
    description: "关键词、语义与 RAG 检索模式。",
  },
  {
    id: "playbook",
    label: "页面 · Playbook",
    path: { public: "/playbook", console: "/playbook" },
    description: "主题索引与固定版本主题详情。",
  },
  {
    id: "admin-login",
    label: "页面 · 管理员登录",
    path: { console: "/admin/login" },
    description: "管理员 OIDC 登录与邮箱验证码回退。",
  },
  {
    id: "admin-oidc-settings",
    label: "页面 · OIDC 设置",
    path: { console: "/admin/oidc-settings" },
    description: "OIDC Provider 配置、状态与密钥回退。",
  },
  {
    id: "admin",
    label: "页面 · 控制台",
    path: { console: "/admin" },
    description: "后台仪表盘、内容同步与合并。",
  },
  {
    id: "home",
    label: "页面 · 站内其它",
    path: { public: "/", console: "/" },
    description: "首页、文章等剩余公共页面。",
  },
];

/**
 * A preset may imply the identity it is meant to be seen as: the login gate needs
 * a signed-out visitor, and the guest view needs one too. Without this the page
 * keeps whatever persona the previous preset left behind.
 */
export function getWebDemoScenePersona(scene: WebDemoScene): WebDemoPersona | null {
  if (scene === "system-share-auth-required") return "guest";
  if (scene === "system-share-guest") return "guest";
  if (scene === "admin-login-oidc" || scene === "admin-login-otp") return "guest";
  if (scene === "admin-oidc-settings") return "admin";
  // The share flow's remaining presets are authored for the admin form. Without
  // this, choosing one after a visitor preset keeps `persona=guest` and renders
  // the login gate under a label that promises the confirmation form.
  if (
    scene === "system-share-confirmation" ||
    scene === "system-share-publishing" ||
    scene === "system-share-success" ||
    scene === "system-share-error" ||
    scene === "system-share-response-loss" ||
    scene === "system-share-clipping" ||
    scene === "system-share-attachments"
  ) {
    return "admin";
  }
  return null;
}

export function getWebDemoSurfaceBuild(app: WebDemoApp): WebDemoSurfaceBuild {
  // An admin Inspector only ever mounts in the console artifact (the admin SPA),
  // and that document carries no console marker: it is a separate Vite entry that
  // only sets `data-web-demo-build`. Trust `app` there instead of the marker.
  if (app === "admin") return "console";
  if (typeof document === "undefined") return "public";
  // The console artifact also serves the public product routes, so the artifact
  // marker decides; `app` only names which Inspector variant is mounted.
  return document.documentElement.dataset.consoleWebDemoBuild === "true" ? "console" : "public";
}

/** Surfaces whose route exists in the given Demo artifact. */
export function getWebDemoSurfaces(build: WebDemoSurfaceBuild): WebDemoSurface[] {
  return WEB_DEMO_SURFACES.filter((surface) => Boolean(surface.path?.[build]));
}

/** Which surface the current path belongs to. */
export function getWebDemoSurfaceId(pathname: string): WebDemoSurfaceId {
  if (pathname.startsWith("/share")) return "share";
  if (pathname.replace(/\/+$/, "") === "/memos") return "memo-list";
  if (pathname.startsWith("/memos")) return "memo-detail";
  if (pathname.startsWith("/chat")) return "assistant";
  if (pathname.startsWith("/search")) return "search";
  if (pathname.startsWith("/playbook")) return "playbook";
  if (pathname.startsWith("/admin/oidc-settings")) return "admin-oidc-settings";
  if (isAdminLoginPath(pathname)) return "admin-login";
  if (pathname.startsWith("/admin")) return "admin";
  return "home";
}

export function getWebDemoSurface(id: WebDemoSurfaceId): WebDemoSurface | undefined {
  return WEB_DEMO_SURFACES.find((surface) => surface.id === id);
}

/**
 * The preset a surface opens with. A surface navigates to a bare path, so it must
 * carry the state that demonstrates it; otherwise the page renders its default
 * (empty) state while the Inspector claims that preset is selected.
 */
export function getWebDemoSurfaceScene(surface: WebDemoSurface): WebDemoScene | null {
  if (surface.id === "share") return "system-share-confirmation";
  if (surface.id === "admin-login") return "admin-login-oidc";
  if (surface.id === "admin-oidc-settings") return "admin-oidc-settings";
  return null;
}

export function getWebDemoSurfacePath(
  surface: WebDemoSurface,
  build: WebDemoSurfaceBuild
): string | null {
  return surface.path?.[build] ?? null;
}

export function getWebDemoSceneOptions(pathname: string, app: WebDemoApp): WebDemoSceneOption[] {
  if (pathname.startsWith("/admin/oidc-settings")) {
    return [
      {
        value: "admin-oidc-settings",
        label: "OIDC 配置 · 已启用",
        description: "数据库或环境变量中的 Provider 配置与密钥状态。",
      },
    ];
  }
  if (isAdminLoginPath(pathname)) {
    return [
      {
        value: "admin-login-oidc",
        label: "登录 · OIDC 已启用",
        description: "显示 Authelia 登录入口，邮箱验证码关闭。",
      },
      {
        value: "admin-login-otp",
        label: "登录 · OIDC 未启用",
        description: "关闭 OIDC，显示邮箱验证码登录。",
      },
    ];
  }
  if (pathname.startsWith("/share")) {
    return [
      {
        value: "system-share-loading",
        label: "系统分享 · 读取中",
        description: "页头、编辑 Memo 标题、忙状态与同构骨架，不出现整页加载位移。",
      },
      {
        value: "system-share-confirmation",
        label: "系统分享 · 确认",
        description: "可编辑的系统分享确认表单，默认私有；切换后自动播种待处理分享。",
      },
      {
        value: "system-share-publishing",
        label: "系统分享 · 发布中",
        description: "顶部浮层 Toast 显示正在发布，页面几何不变，操作区只读。",
      },
      {
        value: "system-share-success",
        label: "系统分享 · 发布成功",
        description: "立即跳转详情页，成功提示在目标页顶部出现并自动消失。",
      },
      {
        value: "system-share-error",
        label: "系统分享 · 失败重试",
        description: "失败提示留在原地，提供重试与关闭，重试复用原内容。",
      },
      {
        value: "system-share-response-loss",
        label: "系统分享 · 响应丢失后重试",
        description: "响应在服务端已落库后丢失，重试按同一提交身份恢复。",
      },
      {
        value: "system-share-clipping",
        label: "系统分享 · 剪藏内容",
        description: "URL 分享进入单编辑器剪藏形态，保留目标链接与备注。",
      },
      {
        value: "system-share-attachments",
        label: "系统分享 · 带附件",
        description: "附件区带一个文件，发布控制仍留在首屏。",
      },
      {
        value: "system-share-empty",
        label: "系统分享 · 没有待处理分享",
        description: "槽位为空或已过期时的空态。",
      },
      {
        value: "system-share-auth-required",
        label: "系统分享 · 需要登录",
        description: "分享已保存在本机，登录控制台后可继续。",
      },
      {
        value: "system-share-storage-failure",
        label: "系统分享 · 读取失败",
        description: "浏览器无法保存或读取本次分享时的错误态。",
      },
      {
        value: "system-share-guest",
        label: "系统分享 · 访客视角",
        description: "未登录访客打开确认页时看到的登录引导。",
      },
    ];
  }
  if (app === "admin") {
    return [
      {
        value: "admin-dashboard",
        label: "后台 · 仪表盘",
        description: "统计卡片、近期活动和权限状态。",
      },
      {
        value: "admin-editor",
        label: "后台 · 编辑器",
        description: "文件树、编辑器和模拟保存反馈。",
      },
      ...(pathname.startsWith("/admin/content-sync") || pathname.startsWith("/admin/content-merge")
        ? (
            [
              "running-push",
              "running-pull",
              "partial",
              "complete",
              "unconfigured",
              "legacy",
            ] as const
          ).map((state) => ({
            value: `admin-repo-${state}` as WebDemoScene,
            label: `内容仓库 · ${state}`,
            description: "内容仓库任务进度场景。",
          }))
        : []),
      ...(pathname.startsWith("/admin/content-merge")
        ? [
            {
              value: "admin-merge-batch" as WebDemoScene,
              label: "内容合并 · 批量选择",
              description: "批量选择和合并操作。",
            },
          ]
        : []),
      ...(pathname.startsWith("/admin/content-sync")
        ? (
            [
              "unindexed",
              "partial",
              "outdated",
              "failed",
              "unconfigured",
              "disabled",
              "history",
            ] as const
          ).map((state) => ({
            value: `admin-sync-${state}` as WebDemoScene,
            label: `内容同步 · ${state}`,
            description: "公开 RAG 双单位覆盖与持久任务场景。",
          }))
        : []),
    ];
  }

  if (pathname.startsWith("/chat")) {
    return [
      {
        value: "assistant-ready",
        label: "助手 · 可用",
        description: "已登录用户可以查看会话、额度和公开知识回答。",
      },
      {
        value: "assistant-archived",
        label: "助手 · 归档 Toast",
        description: "展示归档后顶部居中的可撤销 Toast 和倒计时进度条。",
      },
      {
        value: "assistant-generating",
        label: "助手 · 生成中",
        description: "保留会话切换、停止生成和展开页面能力。",
      },
      {
        value: "assistant-quota-exhausted",
        label: "助手 · 额度耗尽",
        description: "显示 Token/问题额度耗尽后的受控错误。",
      },
      {
        value: "assistant-expired",
        label: "助手 · 对话过期",
        description: "过期会话不再展示正文，允许新建对话。",
      },
      {
        value: "assistant-failure",
        label: "助手 · 生成失败",
        description: "保留失败消息和可恢复的重试入口。",
      },
      {
        value: "assistant-reconnecting",
        label: "助手 · 重连中",
        description: "模拟快照读取失败时的重连提示。",
      },
      ...assistantMarkdownSceneOptions,
    ];
  }

  if (pathname.startsWith("/search")) {
    return [
      {
        value: "search-ready",
        label: "搜索 · RAG 补充",
        description: "先显示全文命中，再展示 RAG 语义补充。",
      },
      {
        value: "search-rewrite-ready",
        label: "搜索 · AI 改写补充",
        description: "先显示全文命中，再展示 AI 改写带来的补充结果。",
      },
      {
        value: "search-ai-unavailable",
        label: "搜索 · AI 不可用",
        description: "保留所选模式，使用原始关键词回退。",
      },
      {
        value: "search-index-unavailable",
        label: "搜索 · 索引故障",
        description: "显示受控错误，区别于成功空列表。",
      },
    ];
  }

  if (isClippingWebDemoPath(pathname)) {
    return [
      ...assistantMarkdownSceneOptions,
      {
        value: "clipping-ready",
        label: "剪藏 · 已完成",
        description: "原文、摘要、译文与文章对话。",
      },
      {
        value: "clipping-processing",
        label: "剪藏 · 正在翻译",
        description: "摘要已完成，显示分段进度和部分译文。",
      },
      {
        value: "clipping-translation-failure",
        label: "剪藏 · 翻译失败",
        description: "保留原文与摘要，可模拟重新处理。",
      },
      {
        value: "clipping-previous-version",
        label: "剪藏 · 旧版本回退",
        description: "显示旧成功材料的真实来源与版本历史。",
      },
      {
        value: "clipping-long-article",
        label: "剪藏 · 长文章",
        description: "章节、宽表格、代码和独立对话滚动。",
      },
      {
        value: "comments-target-unavailable",
        label: "评论 · 目标不可用",
        description: "目标不存在时隐藏评论输入并显示独立状态。",
      },
      {
        value: "comments-avatar-failure",
        label: "评论 · 头像回退",
        description: "头像 URL 失败时使用本地默认头像。",
      },
    ];
  }

  if (pathname.startsWith("/memos")) {
    // The cross-page success notice is rendered by the console's Toast viewport,
    // which the public artifact does not mount, so offering the preset there would
    // advertise a state that can never appear.
    const entries: WebDemoSceneOption[] = [
      {
        value: "memo-newest",
        label: "Memos · 最新边界",
        description: "从最新记录开始，验证向旧记录加载。",
      },
      {
        value: "memo-middle",
        label: "Memos · 中段窗口",
        description: "从中间游标开始，向两端连续加载。",
      },
      {
        value: "memo-quick-edit",
        label: "Memos · 快速编辑",
        description: "以管理员身份直接打开一条 Memo 的快速编辑弹窗。",
      },
      {
        value: "memo-oldest",
        label: "Memos · 最旧边界",
        description: "从最旧记录开始，验证向新记录加载。",
      },
      {
        value: "memo-network-fault",
        label: "Memos · 网络故障",
        description: "加载下一页时返回可恢复的模拟错误。",
      },
      {
        value: "comments-target-unavailable",
        label: "评论 · 目标不可用",
        description: "目标不存在时隐藏评论输入并显示独立状态。",
      },
      {
        value: "comments-avatar-failure",
        label: "评论 · 头像回退",
        description: "头像 URL 失败时使用本地默认头像。",
      },
    ];
    if (getWebDemoSurfaceBuild(app) === "console") {
      entries.splice(entries.length - 2, 0, {
        value: "memo-system-share-success",
        label: "Memos · 系统分享成功提示",
        description: "在详情页顶部显示跨页成功提示，并自动消失。",
      });
    }
    return entries;
  }

  if (pathname.startsWith("/playbook/topics/")) {
    return [
      {
        value: "playbook-topic",
        label: "Playbook · 主题详情",
        description: "固定版本的主题正文和资源。",
      },
      {
        value: "playbook-index",
        label: "Playbook · 主题索引",
        description: "主题目录、版本信息和检索入口。",
      },
    ];
  }

  if (pathname.startsWith("/playbook")) {
    return [
      {
        value: "playbook-index",
        label: "Playbook · 主题索引",
        description: "主题目录、版本信息和检索入口。",
      },
      {
        value: "playbook-topic",
        label: "Playbook · 主题详情",
        description: "固定版本的主题正文和资源。",
      },
    ];
  }

  if (pathname.startsWith("/projects/mains-aegis")) {
    return [
      {
        value: "mains-aegis-preview-ready",
        label: "Mains Aegis · 已加载",
        description: "文件预览正常显示，适合核对默认布局。",
      },
      {
        value: "mains-aegis-preview-loading",
        label: "Mains Aegis · 加载中",
        description: "保留预览骨架、进度提示和切换中的状态。",
      },
      {
        value: "mains-aegis-preview-error",
        label: "Mains Aegis · 加载失败",
        description: "显示可恢复的加载错误和重新加载入口。",
      },
      {
        value: "mains-aegis-preview-expanded",
        label: "Mains Aegis · 放大预览",
        description: "直接打开全视口文件浏览浮层。",
      },
    ];
  }

  return [
    ...assistantMarkdownSceneOptions,
    {
      value: "public-reading",
      label: "公共站点 · 阅读",
      description: "正式公共页面的只读模拟状态。",
    },
    {
      value: "comments-target-unavailable",
      label: "评论 · 目标不可用",
      description: "目标不存在时隐藏评论输入并显示独立状态。",
    },
    {
      value: "comments-avatar-failure",
      label: "评论 · 头像回退",
      description: "头像 URL 失败时使用本地默认头像。",
    },
  ];
}

export function getWebDemoStateChangeKeys(
  previous: WebDemoRuntimeState,
  next: WebDemoRuntimeState
): WebDemoStateChangeKey[] {
  const changed: WebDemoStateChangeKey[] = [];
  if (previous.sceneState.scene !== next.sceneState.scene) changed.push("scene");
  if (previous.sceneState.data !== next.sceneState.data) changed.push("data");
  if (previous.environment.persona !== next.environment.persona) changed.push("persona");
  if (previous.environment.githubBinding !== next.environment.githubBinding)
    changed.push("githubBinding");
  if (previous.environment.connection !== next.environment.connection) changed.push("connection");
  if (
    previous.environment.delay !== next.environment.delay ||
    previous.environment.delayMs !== next.environment.delayMs
  ) {
    changed.push("delay");
  }
  if (previous.environment.theme !== next.environment.theme) changed.push("theme");
  if (previous.environment.motion !== next.environment.motion) changed.push("motion");
  return changed;
}

function emitWebDemoStateChange(next: WebDemoRuntimeState, previous: WebDemoRuntimeState) {
  const detail: WebDemoStateChangeDetail = {
    state: toLegacyWebDemoState(next),
    sceneState: next.sceneState,
    environment: next.environment,
    changed: getWebDemoStateChangeKeys(previous, next),
  };
  window.dispatchEvent(new CustomEvent<WebDemoStateChangeDetail>(WEB_DEMO_STATE_EVENT, { detail }));
}

export function writeWebDemoRuntimeStateToLocation(
  runtimeState: WebDemoRuntimeState,
  location = window.location
) {
  const url = new URL(location.href);
  const { sceneState, environment } = runtimeState;
  url.searchParams.set(stateKeys.scene, sceneState.scene);
  url.searchParams.set(stateKeys.data, sceneState.data);
  url.searchParams.set(stateKeys.persona, environment.persona);
  url.searchParams.set(stateKeys.githubBinding, environment.githubBinding);
  url.searchParams.set(stateKeys.connection, environment.connection);
  url.searchParams.set(stateKeys.delay, environment.delay);
  url.searchParams.set(stateKeys.delayMs, String(environment.delayMs));
  url.searchParams.set(stateKeys.theme, environment.theme);
  url.searchParams.set(stateKeys.motion, environment.motion);
  url.searchParams.delete(stateKeys.legacyNetwork);
  window.history.replaceState(window.history.state, "", url);
}

export function writeWebDemoStateToLocation(state: WebDemoState, location = window.location) {
  writeWebDemoRuntimeStateToLocation(
    runtimeFromLegacyState(
      state,
      location.pathname,
      location.pathname.startsWith("/admin") ? "admin" : "public"
    ),
    location
  );
}

export function getWebDemoShareUrl(
  state: WebDemoState | WebDemoRuntimeState,
  location: Pick<Location, "href" | "pathname"> = window.location
) {
  const runtimeState =
    "environment" in state
      ? state
      : runtimeFromLegacyState(
          state,
          location.pathname,
          location.pathname.startsWith("/admin") ? "admin" : "public"
        );
  const url = new URL(location.href);
  const { sceneState, environment } = runtimeState;
  url.searchParams.set(stateKeys.scene, sceneState.scene);
  url.searchParams.set(stateKeys.data, sceneState.data);
  url.searchParams.set(stateKeys.persona, environment.persona);
  url.searchParams.set(stateKeys.githubBinding, environment.githubBinding);
  url.searchParams.set(stateKeys.connection, environment.connection);
  url.searchParams.set(stateKeys.delay, environment.delay);
  url.searchParams.set(stateKeys.delayMs, String(environment.delayMs));
  url.searchParams.set(stateKeys.theme, environment.theme);
  url.searchParams.set(stateKeys.motion, environment.motion);
  url.searchParams.delete(stateKeys.legacyNetwork);
  return url.toString();
}

export function setWebDemoRuntimeState(
  next: WebDemoRuntimeState,
  options: { syncTheme?: boolean } = {}
) {
  const previous = getWebDemoRuntimeState(window.location);
  const normalized: WebDemoRuntimeState = {
    sceneState: normalizeWebDemoSceneState(next.sceneState, window.location.pathname),
    environment: normalizeWebDemoEnvironment(next.environment, window.location.pathname),
  };
  const changed = getWebDemoStateChangeKeys(previous, normalized);
  if (
    changed.some(
      (key) =>
        key === "data" ||
        key === "persona" ||
        key === "githubBinding" ||
        key === "connection" ||
        key === "delay"
    )
  ) {
    cancelWebDemoRequests();
  }
  writeWebDemoRuntimeStateToLocation(normalized);
  writeSessionEnvironment(normalized.environment);
  if (previous.environment.theme !== normalized.environment.theme && options.syncTheme !== false) {
    setThemePreference(normalized.environment.theme);
  }
  if (previous.environment.motion !== normalized.environment.motion) {
    document.documentElement.dataset.webDemoMotion = normalized.environment.motion;
    window.dispatchEvent(
      new CustomEvent<{ motion: WebDemoMotionPreference }>(WEB_DEMO_MOTION_EVENT, {
        detail: { motion: normalized.environment.motion },
      })
    );
  }
  emitWebDemoStateChange(normalized, previous);
}

export function setWebDemoState(state: WebDemoState) {
  setWebDemoRuntimeState(
    runtimeFromLegacyState(
      state,
      window.location.pathname,
      window.location.pathname.startsWith("/admin") ? "admin" : "public"
    )
  );
}

export function initializeWebDemoEnvironment(app: WebDemoApp) {
  const runtimeState = getWebDemoRuntimeState(window.location, app);
  writeSessionEnvironment(runtimeState.environment);
  // Boot restores a stored preference; there is no switch to show.
  setThemePreference(runtimeState.environment.theme, { animate: false });
  document.documentElement.dataset.webDemoPersona = runtimeState.environment.persona;
  document.documentElement.dataset.webDemoConnection = runtimeState.environment.connection;
  document.documentElement.dataset.webDemoDelay = runtimeState.environment.delay;
  document.documentElement.dataset.webDemoMotion = runtimeState.environment.motion;
  return runtimeState;
}

export function isWebDemoBuildEnabled() {
  return (
    typeof document !== "undefined" && document.documentElement.dataset.webDemoBuild === "true"
  );
}

export function subscribeWebDemoRequestChanges(
  onChange: (detail?: WebDemoStateChangeDetail) => void
) {
  if (!isWebDemoBuildEnabled()) return () => undefined;
  const handleChange = (event: Event) => {
    const detail = (event as CustomEvent<WebDemoStateChangeDetail>).detail;
    if (
      detail?.changed.some((key) =>
        ["scene", "data", "persona", "githubBinding", "connection", "delay"].includes(key)
      )
    ) {
      onChange(detail);
    }
  };
  window.addEventListener(WEB_DEMO_STATE_EVENT, handleChange);
  return () => window.removeEventListener(WEB_DEMO_STATE_EVENT, handleChange);
}

let webDemoRequestController: AbortController | null = null;

export function getWebDemoRequestSignal(): AbortSignal | undefined {
  if (typeof window === "undefined" || !isWebDemoBuildEnabled()) {
    return undefined;
  }

  if (!webDemoRequestController || webDemoRequestController.signal.aborted) {
    webDemoRequestController = new AbortController();
  }
  return webDemoRequestController.signal;
}

export function cancelWebDemoRequests() {
  webDemoRequestController?.abort();
  webDemoRequestController = null;
}

export function getWebDemoRequestDelayMs(environment: WebDemoEnvironment) {
  if (environment.delay === "slow") return 1500;
  if (environment.delay === "custom") return environment.delayMs;
  return 0;
}

function createAbortError() {
  if (typeof DOMException !== "undefined")
    return new DOMException("The request was aborted.", "AbortError");
  const error = new Error("The request was aborted.");
  error.name = "AbortError";
  return error;
}

export function isWebDemoAbortError(error: unknown) {
  return error instanceof Error && error.name === "AbortError";
}

export function assertWebDemoRequestAvailable(
  environment: WebDemoEnvironment,
  signal?: AbortSignal
) {
  if (signal?.aborted) throw createAbortError();
  if (environment.connection === "offline") throw new TypeError("Failed to fetch");
}

export function waitForWebDemoRequest(environment: WebDemoEnvironment, signal?: AbortSignal) {
  assertWebDemoRequestAvailable(environment, signal);
  const delayMs = getWebDemoRequestDelayMs(environment);
  if (delayMs === 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let timer = 0;
    const cleanup = () => {
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(createAbortError());
    };
    timer = window.setTimeout(() => {
      cleanup();
      if (signal?.aborted) reject(createAbortError());
      else resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function dispatchWebDemoAction(action: WebDemoAction, label: string) {
  const detail: WebDemoActionDetail = { action, label, at: Date.now() };
  window.dispatchEvent(new CustomEvent<WebDemoActionDetail>(WEB_DEMO_ACTION_EVENT, { detail }));
}

export function readWebDemoMutations(): WebDemoMutation[] {
  if (typeof window === "undefined") return [];
  return [...(window.__webDemoMutationLog ?? [])];
}

export function recordWebDemoMutation(label: string, detail: string): WebDemoMutation {
  const mutation: WebDemoMutation = {
    id: `mutation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    label,
    detail,
    at: Date.now(),
  };
  window.__webDemoMutationLog = [mutation, ...(window.__webDemoMutationLog ?? [])].slice(0, 8);
  window.dispatchEvent(new Event(WEB_DEMO_MUTATION_EVENT));
  return mutation;
}

declare global {
  interface Window {
    __webDemoMutationLog?: WebDemoMutation[];
  }
}
