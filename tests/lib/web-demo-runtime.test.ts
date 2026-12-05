import { describe, expect, it } from "bun:test";
import {
  assertWebDemoRequestAvailable,
  getDefaultWebDemoState,
  getWebDemoEditSlug,
  getWebDemoEnvironment,
  getWebDemoRequestDelayMs,
  getWebDemoRuntimeState,
  getWebDemoSceneOptions,
  getWebDemoScenePersona,
  getWebDemoShareUrl,
  getWebDemoState,
  getWebDemoStateChangeKeys,
  getWebDemoSurfacePath,
  getWebDemoSurfaceScene,
  getWebDemoSurfaces,
  normalizeWebDemoEnvironment,
  normalizeWebDemoState,
  subscribeWebDemoRequestChanges,
  WEB_DEMO_STATE_EVENT,
} from "../../src/lib/web-demo-runtime";

describe("Web Demo runtime state", () => {
  it("reads the optional quick-edit slug from shareable route state", () => {
    expect(getWebDemoEditSlug({ pathname: "/memos/", search: "?d_edit=memo-web-demo-1182" })).toBe(
      "memo-web-demo-1182"
    );
    expect(getWebDemoEditSlug({ pathname: "/memos/", search: "?d_edit=%20" })).toBeNull();
  });

  it("reads inspector state from shareable d_* parameters", () => {
    const environment = getWebDemoEnvironment({
      pathname: "/memos/",
      search:
        "?d_scene=memo-oldest&d_persona=admin&d_github_binding=bound&d_connection=offline&d_delay=custom&d_delay_ms=2300&d_theme=dark&d_motion=reduce&d_data=dense",
    });

    expect(environment).toEqual({
      persona: "admin",
      githubBinding: "bound",
      connection: "offline",
      delay: "custom",
      delayMs: 2300,
      theme: "dark",
      motion: "reduce",
    });

    expect(
      getWebDemoState({
        pathname: "/memos/",
        search: "?d_scene=memo-oldest&d_persona=admin&d_network=offline&d_data=dense",
      })
    ).toEqual({
      scene: "memo-oldest",
      persona: "admin",
      githubBinding: "unbound",
      network: "offline",
      data: "dense",
    });
  });

  it("starts Memo Web Demo at the newest boundary so the composer stays reachable", () => {
    expect(getDefaultWebDemoState("/memos/").scene).toBe("memo-newest");
    expect(getWebDemoSceneOptions("/memos/")[0]?.value).toBe("memo-newest");
  });

  it("opens the admin login with OIDC enabled and offers both login presets", () => {
    expect(getDefaultWebDemoState("/admin/login")).toMatchObject({
      scene: "admin-login-oidc",
      persona: "guest",
    });
    expect(getWebDemoSceneOptions("/admin/login", "admin").map((option) => option.value)).toEqual([
      "admin-login-oidc",
      "admin-login-otp",
    ]);
    expect(getWebDemoScenePersona("admin-login-oidc")).toBe("guest");
    expect(getWebDemoScenePersona("admin-login-otp")).toBe("guest");
    expect(getWebDemoScenePersona("admin-oidc-settings")).toBe("admin");
    expect(getDefaultWebDemoState("/admin/oidc-settings").scene).toBe("admin-oidc-settings");
    expect(
      getWebDemoSceneOptions("/admin/oidc-settings", "admin").map((option) => option.value)
    ).toEqual(["admin-oidc-settings"]);
    expect(
      getWebDemoSceneOptions("/admin/dashboard", "admin").map((option) => option.value)
    ).not.toContain("admin-login-oidc");
  });

  it("normalizes invalid or cross-app states to the current formal route", () => {
    expect(getDefaultWebDemoState("/admin/dashboard")).toMatchObject({
      scene: "admin-dashboard",
      persona: "admin",
    });
    expect(
      normalizeWebDemoState(
        { scene: "memo-newest", network: "healthy" },
        "/admin/dashboard",
        "admin"
      ).scene
    ).toBe("admin-dashboard");
    expect(
      normalizeWebDemoState(
        { scene: "memo-network-fault", network: "healthy" },
        "/memos/",
        "public"
      )
    ).toMatchObject({ scene: "memo-network-fault", network: "healthy" });
  });

  it("keeps share URLs on the current product route", () => {
    const location = {
      href: "http://127.0.0.1:38110/memos/?source=review",
      pathname: "/memos/",
      search: "?source=review",
    } as Location;
    const url = getWebDemoShareUrl(
      { scene: "memo-middle", persona: "guest", network: "slow", data: "fixture" },
      location
    );

    expect(new URL(url).pathname).toBe("/memos/");
    expect(url).toContain("d_scene=memo-middle");
    expect(url).toContain("d_connection=online");
    expect(url).toContain("d_delay=slow");
    expect(url).toContain("d_github_binding=unbound");
    expect(url).not.toContain("d_network=");

    const boundUrl = getWebDemoShareUrl(
      {
        scene: "memo-middle",
        persona: "admin",
        githubBinding: "bound",
        network: "healthy",
        data: "fixture",
      },
      location
    );
    expect(boundUrl).toContain("d_github_binding=bound");
  });

  it("propagates Inspector state to a destination without losing conversation identity", () => {
    const state = getWebDemoState({
      pathname: "/",
      search: "?d_scene=assistant-markdown-code&d_persona=admin&d_data=dense",
    });
    const destination = new URL("https://demo.example/chat/?conversation=demo-code#history");
    const shared = new URL(getWebDemoShareUrl(state, destination));

    expect(shared.pathname).toBe("/chat/");
    expect(shared.searchParams.get("conversation")).toBe("demo-code");
    expect(shared.hash).toBe("#history");
    expect(getWebDemoState(shared)).toEqual(state);
    expect(destination.search).toBe("?conversation=demo-code");

    const runtime = getWebDemoRuntimeState({
      pathname: "/",
      search:
        "?d_scene=assistant-markdown-code&d_persona=admin&d_data=dense&d_github_binding=bound&d_connection=online&d_delay=custom&d_delay_ms=1700&d_theme=dark&d_motion=reduce",
    });
    const fullStateUrl = new URL(getWebDemoShareUrl(runtime, destination));
    expect(getWebDemoRuntimeState(fullStateUrl)).toEqual(runtime);
    expect(fullStateUrl.searchParams.get("conversation")).toBe("demo-code");
    expect(fullStateUrl.hash).toBe("#history");
  });

  it("exposes route-specific scene choices for public and admin surfaces", () => {
    expect(getWebDemoSceneOptions("/memos/", "public").map((option) => option.value)).toContain(
      "memo-network-fault"
    );
    expect(getWebDemoSceneOptions("/memos/", "public").map((option) => option.value)).toContain(
      "memo-quick-edit"
    );
    // The destination success notice is rendered by the console artifact's Toast
    // viewport. The public artifact does not mount it, so offering the preset there
    // would advertise a state that can never render.
    expect(getWebDemoSceneOptions("/memos/", "public").map((option) => option.value)).not.toContain(
      "memo-system-share-success"
    );
    // The opposite direction is asserted end to end: the console preview must offer
    // this preset on a seeded Memo, which only `app`-aware browser state can show.
    // The surface list is what the operator navigates by, so a surface must only
    // be offered by an artifact that builds its route.
    expect(getWebDemoSurfaces("console").map(({ id }) => id)).toEqual([
      "share",
      "memo-detail",
      "memo-list",
      "assistant",
      "search",
      "playbook",
      "admin-login",
      "admin-oidc-settings",
      "admin",
      "home",
    ]);
    expect(getWebDemoSurfaces("public").map(({ id }) => id)).toEqual([
      "memo-detail",
      "memo-list",
      "assistant",
      "search",
      "playbook",
      "home",
    ]);
    // Every offered surface must resolve to a path, and a surface that opens a
    // preset must name the identity that preset is authored for.
    for (const surface of getWebDemoSurfaces("console")) {
      expect(getWebDemoSurfacePath(surface, "console")).toBeTruthy();
    }
    for (const surface of getWebDemoSurfaces("public")) {
      expect(getWebDemoSurfacePath(surface, "public")).toBeTruthy();
    }
    const shareSurface = getWebDemoSurfaces("console").find(({ id }) => id === "share");
    expect(shareSurface && getWebDemoSurfaceScene(shareSurface)).toBe("system-share-confirmation");
    const loginSurface = getWebDemoSurfaces("console").find(({ id }) => id === "admin-login");
    expect(loginSurface && getWebDemoSurfaceScene(loginSurface)).toBe("admin-login-oidc");
    // The persona mapping is bidirectional: the share form's presets require the
    // admin, and leaving a visitor preset must restore it.
    expect(getWebDemoScenePersona("system-share-guest")).toBe("guest");
    expect(getWebDemoScenePersona("system-share-auth-required")).toBe("guest");
    expect(getWebDemoScenePersona("system-share-confirmation")).toBe("admin");
    expect(getWebDemoScenePersona("system-share-attachments")).toBe("admin");
    expect(
      getWebDemoSceneOptions("/memos/console-demo-clipping-durable-workflows/", "public").map(
        (option) => option.value
      )
    ).toContain("comments-avatar-failure");
    expect(
      getWebDemoSceneOptions("/admin/dashboard", "admin").map((option) => option.value)
    ).toEqual(["admin-dashboard", "admin-editor"]);
    // The share surface must expose every stage of its flow, not only the happy
    // path: reading, form, in-flight, success, retry, recovery, the content
    // shapes, and the states with no usable pending share.
    expect(getWebDemoSceneOptions("/share", "public").map((option) => option.value)).toEqual([
      "system-share-loading",
      "system-share-confirmation",
      "system-share-publishing",
      "system-share-success",
      "system-share-error",
      "system-share-response-loss",
      "system-share-clipping",
      "system-share-attachments",
      "system-share-empty",
      "system-share-auth-required",
      "system-share-storage-failure",
      "system-share-guest",
    ]);
    expect(getWebDemoSceneOptions("/chat", "public").map((option) => option.value)).toEqual([
      "assistant-ready",
      "assistant-archived",
      "assistant-generating",
      "assistant-quota-exhausted",
      "assistant-expired",
      "assistant-failure",
      "assistant-reconnecting",
      "assistant-markdown-complete",
      "assistant-markdown-code",
      "assistant-markdown-safety",
      "assistant-markdown-incremental",
      "assistant-markdown-failed",
      "assistant-markdown-stopped",
      "assistant-markdown-final",
    ]);
  });

  it("keeps environment controls independent and applies request policy", () => {
    const environment = normalizeWebDemoEnvironment({
      persona: "user",
      connection: "online",
      delay: "custom",
      delayMs: 30_000,
      theme: "dark",
      motion: "reduce",
    });

    expect(environment).toEqual({
      persona: "user",
      githubBinding: "unbound",
      connection: "online",
      delay: "custom",
      delayMs: 30_000,
      theme: "dark",
      motion: "reduce",
    });
    expect(getWebDemoRequestDelayMs(environment)).toBe(30_000);
    expect(getWebDemoRequestDelayMs({ ...environment, delay: "slow" })).toBe(1500);
    expect(getWebDemoRequestDelayMs({ ...environment, delay: "normal" })).toBe(0);

    expect(() => assertWebDemoRequestAvailable({ ...environment, connection: "offline" })).toThrow(
      "Failed to fetch"
    );
    const controller = new AbortController();
    controller.abort();
    expect(() => assertWebDemoRequestAvailable(environment, controller.signal)).toThrow("aborted");
  });

  it("reports environment changes without treating them as scene or data changes", () => {
    const previous = {
      sceneState: { scene: "memo-middle" as const, data: "fixture" as const },
      environment: normalizeWebDemoEnvironment({}),
    };
    const next = {
      sceneState: previous.sceneState,
      environment: normalizeWebDemoEnvironment({ theme: "dark", motion: "reduce" }),
    };

    expect(getWebDemoStateChangeKeys(previous, next)).toEqual(["theme", "motion"]);
  });

  it("notifies request consumers when the simulated GitHub binding changes", () => {
    const dataset: Record<string, string> = { webDemoBuild: "true" };
    const listeners = new Map<string, Set<(event: Event) => void>>();
    const fakeWindow = {
      addEventListener(type: string, listener: (event: Event) => void) {
        const current = listeners.get(type) ?? new Set();
        current.add(listener);
        listeners.set(type, current);
      },
      removeEventListener(type: string, listener: (event: Event) => void) {
        listeners.get(type)?.delete(listener);
      },
      dispatchEvent(event: Event) {
        listeners.get(event.type)?.forEach((listener) => {
          listener(event);
        });
        return true;
      },
    };
    const fakeDocument = { documentElement: { dataset } };
    const originalWindow = (globalThis as { window?: unknown }).window;
    const originalDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { window?: unknown }).window = fakeWindow;
    (globalThis as { document?: unknown }).document = fakeDocument;
    try {
      const seen: string[][] = [];
      const unsubscribe = subscribeWebDemoRequestChanges((detail) =>
        seen.push(detail?.changed ?? [])
      );
      fakeWindow.dispatchEvent(
        new CustomEvent(WEB_DEMO_STATE_EVENT, { detail: { changed: ["theme"] } })
      );
      expect(seen).toEqual([]);
      fakeWindow.dispatchEvent(
        new CustomEvent(WEB_DEMO_STATE_EVENT, { detail: { changed: ["githubBinding"] } })
      );
      expect(seen).toEqual([["githubBinding"]]);

      unsubscribe();
      fakeWindow.dispatchEvent(
        new CustomEvent(WEB_DEMO_STATE_EVENT, { detail: { changed: ["persona"] } })
      );
      expect(seen).toEqual([["githubBinding"]]);
    } finally {
      (globalThis as { window?: unknown }).window = originalWindow;
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });
});
