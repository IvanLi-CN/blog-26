import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });

const { default: KnowledgeAssistant } = await import("../../site/components/KnowledgeAssistant");

const originalFetch = globalThis.fetch;

const quota = {
  policy: {
    maxConversations: 3,
    retentionMs: 86_400_000,
    tokenHourlyLimit: 10_000,
    tokenWeeklyLimit: 50_000,
    questionHourlyLimit: 20,
    questionWeeklyLimit: 100,
  },
  tokenHour: 0,
  tokenWeek: 0,
  questionHour: 0,
  questionWeek: 0,
  activeConversationCount: 0,
  unlimited: false,
  tokenHourlyRemaining: 10_000,
  tokenWeeklyRemaining: 50_000,
  questionHourlyRemaining: 20,
  questionWeeklyRemaining: 100,
};

const auth = {
  authenticated: true,
  loggedOut: false,
  expiresAt: Date.now() + 86_400_000,
  principal: {
    id: "test-user",
    kind: "reader",
    isAdmin: false,
    displayName: "Test User",
    email: "test@example.com",
    avatarUrl: "",
    profileUrl: null,
    adminUserId: null,
    readerId: "test-reader",
    github: null,
  },
};

function conversation(id: string, kind: "general" | "clipping", clippingMemoId: string | null) {
  return {
    id,
    frontendUserId: "test-user",
    kind,
    title: id,
    clippingMemoId,
    clippingSlug: kind === "clipping" ? clippingMemoId : null,
    clippingVersionId: null,
    status: "active",
    createdAt: 1,
    lastUserMessageAt: 1,
    expiresAt: Date.now() + 86_400_000,
    deletedAt: null,
  };
}

function snapshot(id: string) {
  return {
    conversation: conversation(id, "general", null),
    messages: [],
    generationJobs: [],
    activeGenerationJob: null,
  };
}

function assistantMessage(
  conversationId: string,
  id: string,
  status: "pending" | "streaming" | "completed" | "failed" | "cancelled",
  content = ""
) {
  return {
    id,
    conversationId,
    sequence: 1,
    role: "assistant" as const,
    content,
    status,
    clientRequestId: null,
    createdAt: 1,
    updatedAt: 1,
    completedAt: status === "pending" || status === "streaming" ? null : 1,
    citations: [],
  };
}

function generationJob(conversationId: string, id: string, assistantMessageId: string) {
  return {
    id,
    conversationId,
    userMessageId: null,
    assistantMessageId,
    requestId: `${id}-request`,
    status: "running" as const,
    attempt: 1,
    leaseUntil: null,
    cancelRequested: false,
    startedAt: 1,
    finishedAt: null,
    errorCode: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status });
}

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  window.sessionStorage.clear();
  window.history.replaceState({}, "", "/");
  document.documentElement.removeAttribute("data-web-demo-build");
  document.body.replaceChildren();
});

describe.serial("KnowledgeAssistant interaction boundaries", () => {
  test("keeps guest auth failures inside the content column as a themed alert", async () => {
    let authCalls = 0;

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") {
        authCalls += 1;
        return authCalls === 1
          ? json({ error: "Not found" }, 404)
          : json({ ...auth, authenticated: false, principal: null });
      }
      if (url.pathname === "/api/public/frontend-auth/bootstrap") {
        return json({ ...auth, authenticated: false, principal: null });
      }
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    const view = render(<KnowledgeAssistant fullPage />);
    const alert = await waitFor(() => view.getByRole("alert"));

    expect(alert.getAttribute("data-slot")).toBe("alert");
    expect(alert.closest(".knowledge-assistant-content")).toBeTruthy();
    expect(view.getByRole("heading", { name: "知识对话暂时不可用" })).toBeTruthy();
    expect(view.getByText("服务暂不可用，请稍后重试。")).toBeTruthy();
    expect(view.queryByText("Not found")).toBeNull();

    fireEvent.click(view.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(authCalls).toBe(2));
    await waitFor(() => expect(view.queryByTestId("assistant-request-error")).toBeNull());
    expect(view.getByTestId("assistant-guest-preview")).toBeTruthy();
  });

  test("does not let a delayed context refresh overwrite a newer conversation choice", async () => {
    let listCalls = 0;
    let releaseSecondList: (() => void) | undefined;
    const secondList = new Promise<void>((resolve) => {
      releaseSecondList = resolve;
    });
    const clipping = conversation("clip-a-conversation", "clipping", "clip-a");
    const general = conversation("general-conversation", "general", null);

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat" && init?.method !== "POST") {
        if (url.searchParams.has("conversation")) {
          const conversationId = url.searchParams.get("conversation");
          if (!conversationId) throw new Error("Missing conversation id");
          return json(snapshot(conversationId));
        }
        listCalls += 1;
        if (listCalls === 2) await secondList;
        return json({ conversations: [clipping, general], quota });
      }
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/posts/a/?clipping=clip-a");
    const clippingMarker = document.createElement("div");
    clippingMarker.dataset.assistantClippingSlug = "clip-a";
    document.body.append(clippingMarker);
    const view = render(<KnowledgeAssistant />);

    const fab = await waitFor(() => view.getByTestId("assistant-fab"));
    fireEvent.click(fab);
    await waitFor(() => view.getAllByRole("button", { name: /general-conversation/ })[0]);
    fireEvent.click(
      within(view.getByTestId("assistant-panel")).getByRole("button", { name: "关闭知识对话" })
    );
    document.dispatchEvent(new Event("astro:page-load"));
    await waitFor(() => expect(listCalls).toBe(2));
    fireEvent.click(fab);
    const generalButton = await waitFor(
      () => view.getAllByRole("button", { name: /general-conversation/ })[0]
    );
    fireEvent.click(generalButton);
    releaseSecondList?.();

    await waitFor(() => expect(generalButton.getAttribute("aria-current")).toBe("true"));
    expect(
      view.getAllByRole("button", { name: /clip-a-conversation/ })[0].getAttribute("aria-current")
    ).not.toBe("true");
  });

  test("preserves an explicit conversation when navigation starts with the panel open", async () => {
    let listCalls = 0;
    const clippingA = conversation("clip-a-conversation", "clipping", "clip-a");
    const clippingB = conversation("clip-b-conversation", "clipping", "clip-b");
    const general = conversation("general-conversation", "general", null);

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat" && init?.method !== "POST") {
        if (url.searchParams.has("conversation"))
          return json(snapshot(url.searchParams.get("conversation") ?? ""));
        listCalls += 1;
        return json({
          conversations: listCalls === 1 ? [clippingA, general] : [clippingB, general],
          quota,
        });
      }
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/posts/a/?clipping=clip-a");
    const clippingMarker = document.createElement("div");
    clippingMarker.dataset.assistantClippingSlug = "clip-a";
    document.body.append(clippingMarker);
    const view = render(<KnowledgeAssistant />);
    fireEvent.click(await waitFor(() => view.getByTestId("assistant-fab")));
    const generalButton = await waitFor(
      () => view.getAllByRole("button", { name: /general-conversation/ })[0]
    );
    fireEvent.click(generalButton);

    window.history.replaceState({}, "", "/posts/b/?clipping=clip-b");
    clippingMarker.dataset.assistantClippingSlug = "clip-b";
    document.dispatchEvent(new Event("astro:page-load"));
    await waitFor(() => expect(listCalls).toBe(2));
    await waitFor(() => expect(generalButton.getAttribute("aria-current")).toBe("true"));
    expect(
      view.getAllByRole("button", { name: /clip-b-conversation/ })[0].getAttribute("aria-current")
    ).not.toBe("true");
  });

  test("migrates a new draft after an idempotent replay even when the replay says it was not created", async () => {
    let postCalls = 0;
    let listCalls = 0;
    const postedBodies: Array<Record<string, unknown>> = [];
    const persisted = conversation("replayed-conversation", "general", null);

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat" && init?.method === "POST") {
        postCalls += 1;
        postedBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        if (postCalls === 1) throw new Error("response lost");
        return json(
          {
            status: "queued",
            conversationId: persisted.id,
            turnId: "replayed-turn",
            requestId: postedBodies[0].requestId,
            userMessageId: "replayed-user",
            assistantMessageId: "replayed-assistant",
            createdConversation: false,
          },
          202
        );
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation"))
        return json(snapshot(persisted.id));
      if (url.pathname === "/api/public/chat") {
        listCalls += 1;
        return json({ conversations: [persisted], quota });
      }
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    const view = render(<KnowledgeAssistant fullPage />);
    await waitFor(() => expect(listCalls).toBe(1));
    await waitFor(() => view.getAllByRole("button", { name: /replayed-conversation/ })[0]);
    await waitFor(() =>
      expect(view.getByRole("heading", { name: "replayed-conversation" })).toBeTruthy()
    );
    const newConversation = await waitFor(() => view.getByRole("button", { name: /新建对话/ }));
    const user = userEvent.setup({ document: window.document });
    fireEvent.click(newConversation);
    await waitFor(() => expect(view.getByRole("heading", { name: "新对话" })).toBeTruthy());
    const textarea = view.getByLabelText("知识对话问题") as HTMLTextAreaElement;
    await user.type(textarea, "保留这份问题");
    fireEvent.keyDown(view.getByLabelText("知识对话问题"), { key: "Enter" });
    await waitFor(() => expect(postCalls).toBe(1));
    expect(postedBodies[0].title).toBe("保留这份问题");
    const send = view.getByRole("button", { name: "发送" }) as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(false));

    fireEvent.click(send);
    await waitFor(() => expect(postCalls).toBe(2));
    await waitFor(() => {
      const rawState = window.sessionStorage.getItem("site-knowledge-assistant-ui:test-user");
      expect(rawState).toBeTruthy();
      const state = JSON.parse(rawState ?? "{}");
      expect(state.drafts[persisted.id]).toBeUndefined();
      expect(state.drafts.new).toBeUndefined();
    });
    expect(postedBodies[1].requestId).toBe(postedBodies[0].requestId);
  });

  test("migrates a continuation when the first conversation has no selected id", async () => {
    let postCalls = 0;
    let releasePost: (() => void) | undefined;
    const postResponse = new Promise<void>((resolve) => {
      releasePost = resolve;
    });
    const posted = conversation("first-conversation", "general", null);

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat" && init?.method === "POST") {
        postCalls += 1;
        await postResponse;
        return json(
          {
            status: "queued",
            conversationId: posted.id,
            turnId: "first-turn",
            requestId: JSON.parse(String(init.body)).requestId,
            userMessageId: "first-user",
            assistantMessageId: "first-assistant",
            createdConversation: false,
          },
          202
        );
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation"))
        return json(snapshot(posted.id));
      if (url.pathname === "/api/public/chat") return json({ conversations: [], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    const view = render(<KnowledgeAssistant fullPage />);
    await waitFor(() => expect(view.getByRole("heading", { name: "知识对话" })).toBeTruthy());
    const user = userEvent.setup({ document: window.document });
    const textarea = view.getByLabelText("知识对话问题") as HTMLTextAreaElement;
    await user.type(textarea, "首个问题");
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(postCalls).toBe(1));
    await user.clear(textarea);
    await user.type(textarea, "等待期间补充");
    releasePost?.();

    await waitFor(() => {
      const rawState = window.sessionStorage.getItem("site-knowledge-assistant-ui:test-user");
      expect(rawState).toBeTruthy();
      const state = JSON.parse(rawState ?? "{}");
      expect(state.drafts[posted.id]).toBe("等待期间补充");
      expect(state.drafts.new).toBeUndefined();
    });
  });

  test("rebinds an empty auto-prepared clipping conversation to the next clipping page", async () => {
    let listCalls = 0;
    let releaseSecondList: (() => void) | undefined;
    const secondList = new Promise<void>((resolve) => {
      releaseSecondList = resolve;
    });
    let postedBody: Record<string, unknown> | null = null;
    const created = conversation("clip-b-conversation", "clipping", "clip-b");

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/memos/clip-b/clipping/chat" && init?.method === "POST") {
        postedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return json(
          {
            status: "queued",
            conversationId: created.id,
            turnId: "clip-b-turn",
            requestId: postedBody.requestId,
            userMessageId: "clip-b-user",
            assistantMessageId: "clip-b-assistant",
            createdConversation: true,
          },
          202
        );
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation"))
        return json({ ...snapshot(created.id), conversation: created });
      if (url.pathname === "/api/public/chat") {
        listCalls += 1;
        if (listCalls === 2) await secondList;
        return json({ conversations: [], quota });
      }
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/posts/a/?clipping=clip-a");
    const clippingMarker = document.createElement("div");
    clippingMarker.dataset.assistantClippingSlug = "clip-a";
    document.body.append(clippingMarker);
    const view = render(<KnowledgeAssistant />);
    await waitFor(() => expect(listCalls).toBe(1));
    await waitFor(() => expect(view.getByTestId("assistant-fab")).toBeTruthy());
    fireEvent.click(view.getByTestId("assistant-fab"));
    await waitFor(() => expect(view.getByRole("heading", { name: "新对话" })).toBeTruthy());
    fireEvent.click(
      within(view.getByTestId("assistant-panel")).getByRole("button", { name: "关闭知识对话" })
    );

    window.history.replaceState({}, "", "/posts/b/?clipping=clip-b");
    clippingMarker.dataset.assistantClippingSlug = "clip-b";
    document.dispatchEvent(new Event("astro:page-load"));
    await waitFor(() => expect(listCalls).toBe(2));
    fireEvent.click(view.getByTestId("assistant-fab"));
    releaseSecondList?.();
    await waitFor(() => {
      const rawState = window.sessionStorage.getItem("site-knowledge-assistant-ui:test-user");
      expect(rawState).toBeTruthy();
      const state = JSON.parse(rawState ?? "{}");
      expect(state.newConversationContext.slug).toBe("clip-b");
    });

    fireEvent.click(view.getByTestId("assistant-fab"));
    const user = userEvent.setup({ document: window.document });
    const textarea = view.getByLabelText("知识对话问题") as HTMLTextAreaElement;
    await user.type(textarea, "询问 B");
    fireEvent.keyDown(view.getByLabelText("知识对话问题"), { key: "Enter" });

    await waitFor(() => expect(postedBody?.text).toBe("询问 B"));
    expect(postedBody?.requestId).toBeTruthy();
  });

  test("revalidates a clipping binding before loading history and continuing", async () => {
    let clippingReads = 0;
    let clippingPosts = 0;
    let listCalls = 0;
    const stale = conversation("stale-clipping", "clipping", "Memos/article.md");
    const current = conversation("current-clipping", "clipping", "Memos/article.md");
    const currentSnapshot = {
      ...snapshot(current.id),
      conversation: current,
    };

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/memos/article/clipping/chat") {
        if (init?.method === "POST") {
          clippingPosts += 1;
          return json(
            {
              status: "queued",
              conversationId: current.id,
              turnId: "current-turn",
              requestId: "current-request",
              userMessageId: "current-user",
              assistantMessageId: "current-assistant",
              createdConversation: false,
            },
            202
          );
        }
        clippingReads += 1;
        return json({
          messages: [],
          generating: false,
          partial: "",
          conversationId: current.id,
          error: null,
          errorCode: null,
        });
      }
      if (url.pathname === "/api/public/chat" && init?.method !== "POST") {
        if (url.searchParams.has("conversation")) return json(currentSnapshot);
        listCalls += 1;
        return json({ conversations: [listCalls === 1 ? stale : current], quota });
      }
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/posts/article/");
    const marker = document.createElement("div");
    marker.dataset.assistantClippingSlug = "article";
    marker.dataset.assistantClippingMemoId = "Memos/article.md";
    document.body.append(marker);
    const view = render(<KnowledgeAssistant />);
    await waitFor(() => expect(clippingReads).toBeGreaterThan(0));
    expect(view.getByTestId("assistant-fab")).toBeTruthy();
    fireEvent.click(view.getByTestId("assistant-fab"));
    const textarea = await waitFor(() => view.getByLabelText("知识对话问题"));
    const user = userEvent.setup({ document: window.document });
    await user.type(textarea, "继续当前文章讨论");
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(clippingPosts).toBe(1));
    expect(listCalls).toBeGreaterThanOrEqual(2);
  });

  test("keeps an explicitly selected old clipping conversation read-only", async () => {
    let clippingReads = 0;
    let clippingPosts = 0;
    let genericSnapshots = 0;
    let genericPosts = 0;
    const old = {
      ...conversation("old-clipping", "clipping", "Memos/article.md"),
      clippingSlug: "article",
    };
    const current = {
      ...conversation("current-clipping", "clipping", "Memos/article.md"),
      clippingSlug: "article",
    };
    const currentSnapshot = { ...snapshot(current.id), conversation: current };
    const oldSnapshot = { ...snapshot(old.id), conversation: old };

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/memos/article/clipping/chat") {
        if (init?.method === "POST") {
          clippingPosts += 1;
          return json(
            {
              status: "queued",
              conversationId: current.id,
              turnId: "current-turn",
              requestId: "current-request",
              userMessageId: "current-user",
              assistantMessageId: "current-assistant",
              createdConversation: false,
            },
            202
          );
        }
        clippingReads += 1;
        return json({
          messages: [],
          generating: false,
          partial: "",
          conversationId: current.id,
          error: null,
          errorCode: null,
        });
      }
      if (url.pathname === "/api/public/chat" && init?.method === "POST") {
        genericPosts += 1;
        throw new Error("clipping continuation must not use the generic assistant route");
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation")) {
        genericSnapshots += 1;
        return json(
          url.searchParams.get("conversation") === old.id ? oldSnapshot : currentSnapshot
        );
      }
      if (url.pathname === "/api/public/chat")
        return json({ conversations: [current, old], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    const view = render(<KnowledgeAssistant fullPage />);
    await waitFor(() => expect(genericSnapshots).toBeGreaterThan(0));
    await waitFor(() => expect(view.getByRole("heading", { name: current.id })).toBeTruthy());

    fireEvent.click(view.getAllByRole("button", { name: /old-clipping/ })[0]);
    await waitFor(() => expect(view.getByRole("heading", { name: old.id })).toBeTruthy());

    const user = userEvent.setup({ document: window.document });
    const textarea = view.getByLabelText("知识对话问题");
    await user.type(textarea, "继续当前文章讨论");
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(clippingReads).toBeGreaterThan(0));
    await waitFor(() => expect(view.getByRole("alert").textContent).toContain("仅支持查看"));
    expect(clippingPosts).toBe(0);
    expect(genericPosts).toBe(0);
  });

  test("uses an explicitly selected clipping conversation's own binding across pages", async () => {
    let clippingReads = 0;
    let clippingPosts = 0;
    let genericPosts = 0;
    const current = {
      ...conversation("current-article-a", "clipping", "Memos/article-a.md"),
      clippingSlug: "article-a",
    };
    const other = {
      ...conversation("other-article-b", "clipping", "Memos/article-b.md"),
      clippingSlug: "article-b",
    };
    const snapshots = new Map([
      [current.id, { ...snapshot(current.id), conversation: current }],
      [other.id, { ...snapshot(other.id), conversation: other }],
    ]);

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/memos/article-a/clipping/chat") {
        clippingReads += 1;
        return json({
          messages: [],
          generating: false,
          partial: "",
          conversationId: current.id,
          error: null,
          errorCode: null,
        });
      }
      if (url.pathname === "/api/public/memos/article-b/clipping/chat") {
        clippingReads += 1;
        if (init?.method === "POST") {
          clippingPosts += 1;
          return json(
            {
              status: "queued",
              conversationId: other.id,
              turnId: "other-turn",
              requestId: JSON.parse(String(init.body)).requestId,
              userMessageId: "other-user",
              assistantMessageId: "other-assistant",
              createdConversation: false,
            },
            202
          );
        }
        return json({
          messages: [],
          generating: false,
          partial: "",
          conversationId: other.id,
          error: null,
          errorCode: null,
        });
      }
      if (url.pathname === "/api/public/chat" && init?.method === "POST") {
        genericPosts += 1;
        throw new Error("explicit clipping selection must use its own adapter");
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation")) {
        return json(
          snapshots.get(url.searchParams.get("conversation") ?? "") ?? snapshot("missing")
        );
      }
      if (url.pathname === "/api/public/chat")
        return json({ conversations: [other, current], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/posts/article-a/?clipping=article-a");
    const marker = document.createElement("div");
    marker.dataset.assistantClippingSlug = "article-a";
    marker.dataset.assistantClippingMemoId = "Memos/article-a.md";
    document.body.append(marker);
    const view = render(<KnowledgeAssistant fullPage />);
    await waitFor(() => expect(view.getByRole("heading", { name: current.id })).toBeTruthy());
    expect(clippingReads).toBeGreaterThan(0);

    fireEvent.click(view.getAllByRole("button", { name: /other-article-b/ })[0]);
    await waitFor(() => expect(view.getByRole("heading", { name: other.id })).toBeTruthy());

    const user = userEvent.setup({ document: window.document });
    const textarea = view.getByLabelText("知识对话问题");
    await user.type(textarea, "继续 B 文章讨论");
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(clippingPosts).toBe(1));
    expect(genericPosts).toBe(0);
  });

  test("keeps a frozen general draft generic after navigating to a clipping page", async () => {
    let genericPosts = 0;
    let postedBody: Record<string, unknown> | null = null;
    const created = conversation("generic-after-navigation", "general", null);

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat" && init?.method === "POST") {
        genericPosts += 1;
        postedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return json(
          {
            status: "queued",
            conversationId: created.id,
            turnId: "generic-turn",
            requestId: postedBody.requestId,
            userMessageId: "generic-user",
            assistantMessageId: "generic-assistant",
            createdConversation: true,
          },
          202
        );
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation"))
        return json(snapshot(url.searchParams.get("conversation") ?? ""));
      if (url.pathname === "/api/public/chat") return json({ conversations: [], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    const view = render(<KnowledgeAssistant fullPage />);
    await waitFor(() => view.getByRole("button", { name: /新建对话/ }));
    fireEvent.click(view.getByRole("button", { name: /新建对话/ }));
    const user = userEvent.setup({ document: window.document });
    const textarea = view.getByLabelText("知识对话问题");
    await user.type(textarea, "保留为通用问题");

    window.history.replaceState({}, "", "/posts/article/?clipping=article");
    const marker = document.createElement("div");
    marker.dataset.assistantClippingSlug = "article";
    marker.dataset.assistantClippingMemoId = "Memos/article.md";
    document.body.append(marker);
    document.dispatchEvent(new Event("astro:page-load"));

    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(genericPosts).toBe(1));
    expect(postedBody?.kind).toBe("general");
    expect(postedBody?.conversationId).toBeNull();
  });

  test("keeps a frozen general draft generic when enlarging on a clipping page", async () => {
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat") return json({ conversations: [], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    const view = render(<KnowledgeAssistant />);
    fireEvent.click(await waitFor(() => view.getByTestId("assistant-fab")));
    fireEvent.click(await waitFor(() => view.getByRole("button", { name: "新建对话" })));
    const user = userEvent.setup({ document: window.document });
    await user.type(view.getByLabelText("知识对话问题"), "保留为通用问题");

    window.history.replaceState({}, "", "/posts/article/?clipping=article");
    const marker = document.createElement("div");
    marker.dataset.assistantClippingSlug = "article";
    marker.dataset.assistantClippingMemoId = "Memos/article.md";
    document.body.append(marker);

    let assignedUrl = "";
    const originalAssign = window.location.assign;
    Object.defineProperty(window.location, "assign", {
      configurable: true,
      writable: true,
      value: (value: string) => {
        assignedUrl = value;
      },
    });
    try {
      fireEvent.click(view.getByRole("button", { name: "展开完整页面" }));
    } finally {
      Object.defineProperty(window.location, "assign", {
        configurable: true,
        writable: true,
        value: originalAssign,
      });
    }

    const state = JSON.parse(
      window.sessionStorage.getItem("site-knowledge-assistant-ui:test-user") ?? "{}"
    );
    expect(state.newConversationContext).toBeNull();
    expect(state.newConversationContextFrozen).toBe(true);
    expect(assignedUrl).toContain("/chat");
    expect(assignedUrl).not.toContain("clipping=");
  });

  test("moves the stop action to the composer while a response is pending", async () => {
    const selected = conversation("generating-conversation", "general", null);
    const pendingMessage = assistantMessage(selected.id, "pending-assistant", "pending");
    const activeJob = generationJob(selected.id, "pending-job", pendingMessage.id);
    const generatingSnapshot = {
      conversation: selected,
      messages: [pendingMessage],
      generationJobs: [activeJob],
      activeGenerationJob: activeJob,
    };

    globalThis.fetch = (async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation"))
        return json(generatingSnapshot);
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/chat?conversation=generating-conversation");
    const view = render(<KnowledgeAssistant fullPage />);

    const stop = await waitFor(() => view.getByRole("button", { name: "停止生成" }));
    expect((stop as HTMLButtonElement).disabled).toBe(false);
    expect(view.getByTestId("assistant-messages").textContent).toContain(
      "正在根据当前对话整理可读的回答"
    );
    expect(
      view.container.querySelector('.knowledge-assistant-header [aria-label="停止生成"]')
    ).toBeNull();
  });

  test("stops the active generation before sending a non-empty draft", async () => {
    const selected = conversation("send-after-stop", "general", null);
    const pendingMessage = assistantMessage(selected.id, "pending-assistant", "streaming");
    const activeJob = generationJob(selected.id, "pending-job", pendingMessage.id);
    const generatingSnapshot = {
      conversation: selected,
      messages: [pendingMessage],
      generationJobs: [activeJob],
      activeGenerationJob: activeJob,
    };
    const completedSnapshot = snapshot(selected.id);
    let stopped = false;
    let stopSnapshotReads = 0;
    const postRequests: string[] = [];

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      const method = init?.method ?? "GET";
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat/stop") {
        postRequests.push(url.pathname);
        stopped = true;
        return json({
          stopped: true,
          generationJob: { ...activeJob, cancelRequested: true },
        });
      }
      if (url.pathname === "/api/public/chat" && method === "POST") {
        postRequests.push(url.pathname);
        return json({
          status: "queued",
          conversationId: selected.id,
          turnId: "new-turn",
          requestId: "request-id",
          userMessageId: "new-user",
          assistantMessageId: "new-assistant",
          createdConversation: false,
        });
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation")) {
        if (!stopped) return json(generatingSnapshot);
        stopSnapshotReads += 1;
        return json(
          stopSnapshotReads === 1
            ? {
                ...generatingSnapshot,
                activeGenerationJob: { ...activeJob, cancelRequested: true },
              }
            : completedSnapshot
        );
      }
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${method}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/chat?conversation=send-after-stop");
    const view = render(<KnowledgeAssistant fullPage />);
    const textarea = await waitFor(() => view.getByLabelText("知识对话问题"));
    const user = userEvent.setup({ document: window.document });
    await user.type(textarea, "新的问题");

    const send = view.getByRole("button", { name: "发送" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    await user.click(send);

    await waitFor(() =>
      expect(postRequests).toEqual(["/api/public/chat/stop", "/api/public/chat"])
    );
  });

  test("keeps replacement sends when a background poll overlaps stop confirmation", async () => {
    const selected = conversation("overlapping-stop-poll", "general", null);
    const pendingMessage = assistantMessage(selected.id, "pending-assistant", "streaming");
    const activeJob = generationJob(selected.id, "pending-job", pendingMessage.id);
    const generatingSnapshot = {
      conversation: selected,
      messages: [pendingMessage],
      generationJobs: [activeJob],
      activeGenerationJob: activeJob,
    };
    const completedSnapshot = snapshot(selected.id);
    const postRequests: string[] = [];
    let stopRequested = false;
    let stopSnapshotStarted = false;
    let releaseStopSnapshot: (() => void) | undefined;
    const stopSnapshotGate = new Promise<void>((resolve) => {
      releaseStopSnapshot = resolve;
    });

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      const method = init?.method ?? "GET";
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat/stop") {
        postRequests.push(url.pathname);
        stopRequested = true;
        return json({
          stopped: true,
          generationJob: { ...activeJob, cancelRequested: true },
        });
      }
      if (url.pathname === "/api/public/chat" && method === "POST") {
        postRequests.push(url.pathname);
        return json({
          status: "queued",
          conversationId: selected.id,
          turnId: "new-turn",
          requestId: "request-id",
          userMessageId: "new-user",
          assistantMessageId: "new-assistant",
          createdConversation: false,
        });
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation")) {
        if (!stopRequested) return json(generatingSnapshot);
        if (!stopSnapshotStarted) {
          stopSnapshotStarted = true;
          await stopSnapshotGate;
        }
        return json(completedSnapshot);
      }
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${method}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/chat?conversation=overlapping-stop-poll");
    const view = render(<KnowledgeAssistant fullPage />);
    const textarea = await waitFor(() => view.getByLabelText("知识对话问题"));
    const user = userEvent.setup({ document: window.document });
    await user.type(textarea, "新的问题");

    const sendPromise = user.click(view.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(stopRequested).toBe(true));
    await new Promise<void>((resolve) => window.setTimeout(resolve, 750));
    releaseStopSnapshot?.();
    await sendPromise;

    await waitFor(() =>
      expect(postRequests).toEqual(["/api/public/chat/stop", "/api/public/chat"])
    );
  });

  test("ignores repeated send actions while stopping the active generation", async () => {
    const selected = conversation("double-send-after-stop", "general", null);
    const pendingMessage = assistantMessage(selected.id, "pending-assistant", "streaming");
    const activeJob = generationJob(selected.id, "pending-job", pendingMessage.id);
    const generatingSnapshot = {
      conversation: selected,
      messages: [pendingMessage],
      generationJobs: [activeJob],
      activeGenerationJob: activeJob,
    };
    const completedSnapshot = snapshot(selected.id);
    let stopped = false;
    let stopCalls = 0;
    let submitCalls = 0;
    let releaseStop: (() => void) | undefined;
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      const method = init?.method ?? "GET";
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat/stop") {
        stopCalls += 1;
        await stopGate;
        stopped = true;
        return json({ stopped: true, generationJob: null });
      }
      if (url.pathname === "/api/public/chat" && method === "POST") {
        submitCalls += 1;
        return json({
          status: "queued",
          conversationId: selected.id,
          turnId: "new-turn",
          requestId: "request-id",
          userMessageId: "new-user",
          assistantMessageId: "new-assistant",
          createdConversation: false,
        });
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation"))
        return json(stopped ? completedSnapshot : generatingSnapshot);
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${method}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/chat?conversation=double-send-after-stop");
    const view = render(<KnowledgeAssistant fullPage />);
    const textarea = await waitFor(() => view.getByLabelText("知识对话问题"));
    const user = userEvent.setup({ document: window.document });
    await user.type(textarea, "新的问题");

    const send = view.getByRole("button", { name: "发送" });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(stopCalls).toBe(1));
    releaseStop?.();

    await waitFor(() => expect(submitCalls).toBe(1));
    expect(stopCalls).toBe(1);
  });

  test("does not render an empty cancelled message and shows failure recovery state", async () => {
    const selected = conversation("terminal-states", "general", null);
    const question = {
      ...assistantMessage(selected.id, "original-question", "completed", "原始问题"),
      role: "user" as const,
    };
    const cancelled = assistantMessage(selected.id, "cancelled-assistant", "cancelled");
    const failed = assistantMessage(selected.id, "failed-assistant", "failed", "已生成的部分");
    const cancelledJob = {
      ...generationJob(selected.id, "cancelled-job", cancelled.id),
      status: "cancelled" as const,
      cancelRequested: true,
      finishedAt: 1,
      errorCode: "cancelled-by-user",
    };

    globalThis.fetch = (async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation"))
        return json({
          conversation: selected,
          messages: [question, cancelled, failed],
          generationJobs: [cancelledJob],
          activeGenerationJob: null,
        });
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/chat?conversation=terminal-states");
    const view = render(<KnowledgeAssistant fullPage />);

    await waitFor(() =>
      expect(view.container.querySelector('[data-message-id="failed-assistant"]')).toBeTruthy()
    );
    expect((view.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(true);
    expect(view.container.querySelector('[data-message-id="cancelled-assistant"]')).toBeNull();
    expect(view.getByTestId("assistant-stop-status").textContent).toContain("已停止生成");
    expect(view.getByText("回答生成失败")).toBeTruthy();
    expect(view.getByText("已生成的部分")).toBeTruthy();
    expect(view.queryByText("查看错误详情")).toBeNull();
    expect(view.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  test("renders administrator generation diagnostics returned by the server", async () => {
    const selected = conversation("admin-failure", "general", null);
    const failed = assistantMessage(selected.id, "failed-for-admin", "failed");
    const failedJob = {
      ...generationJob(selected.id, "failed-job", failed.id),
      status: "failed" as const,
      finishedAt: 1,
      errorCode: "assistant-provider-unconfigured",
      failure: {
        message: "知识对话暂时不可用，请稍后重试。",
        diagnostic: {
          code: "assistant-provider-unconfigured",
          message: "聊天模型配置不完整。",
        },
      },
    };
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me")
        return json({ ...auth, principal: { ...auth.principal, isAdmin: true } });
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation"))
        return json({
          conversation: selected,
          messages: [failed],
          generationJobs: [failedJob],
          activeGenerationJob: null,
        });
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/chat?conversation=admin-failure&d_persona=admin");
    const view = render(<KnowledgeAssistant fullPage />);

    await waitFor(() =>
      expect(view.container.querySelector('[data-message-id="failed-for-admin"]')).toBeTruthy()
    );
    const alert = within(view.getByTestId("assistant-generation-failure"));
    expect(alert.getByText("查看错误详情")).toBeTruthy();
    expect(alert.getByText("聊天模型配置不完整。")).toBeTruthy();
    expect(alert.getByText("assistant-provider-unconfigured")).toBeTruthy();
    expect(alert.queryByRole("button", { name: "重试" })).toBeNull();
  });

  test("renders user text literally and assistant markdown inside isolated message bodies", async () => {
    const selected = conversation("rendered-conversation", "general", null);
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation")) {
        return json({
          conversation: selected,
          messages: [
            {
              id: "user-message",
              conversationId: selected.id,
              sequence: 1,
              role: "user",
              content: "**same**\nline two",
              status: "completed",
              clientRequestId: null,
              createdAt: 1,
              updatedAt: 1,
              completedAt: 1,
              citations: [],
            },
            {
              id: "assistant-message",
              conversationId: selected.id,
              sequence: 2,
              role: "assistant",
              content: "**same**\n\n> quoted",
              status: "completed",
              clientRequestId: null,
              createdAt: 2,
              updatedAt: 2,
              completedAt: 2,
              citations: [
                {
                  id: "citation-1",
                  messageId: "assistant-message",
                  source: "blog",
                  sourceId: null,
                  sourceType: "post",
                  slug: "post",
                  title: "来源标题",
                  href: "https://example.com/post",
                  location: null,
                  snippet: null,
                  createdAt: 2,
                },
              ],
            },
          ],
          generationJobs: [],
          activeGenerationJob: null,
        });
      }
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/chat?conversation=rendered-conversation");
    const view = render(<KnowledgeAssistant fullPage />);
    const userMessage = await waitFor(() => view.getByTestId("assistant-message-user"));
    const assistantMessage = await waitFor(() => view.getByTestId("assistant-message-assistant"));

    expect(userMessage.querySelector("[data-message-body]")?.textContent).toContain("**same**");
    expect(userMessage.querySelector("strong")).toBeNull();
    expect(assistantMessage.querySelector("[data-message-body]")?.textContent).toContain("same");
    expect(assistantMessage.querySelector("strong")?.textContent).toBe("same");
    expect(assistantMessage.querySelector("blockquote")).toBeTruthy();
    expect(assistantMessage.querySelectorAll("[data-message-body]")).toHaveLength(1);
    expect(within(assistantMessage).getByRole("list", { name: "回答来源" })).toBeTruthy();
    const processToggle = view.getByRole("button", { name: /思考过程/ });
    expect(processToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(processToggle);
    expect(processToggle.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByText("已整理 1 个可定位来源。")).toBeTruthy();
  });

  test("shows a pending approval card, confirms it, and reports the executed result", async () => {
    const selected = conversation("approval-conversation", "general", null);
    const approval = {
      id: "approval-1",
      tool: "post.publish",
      title: "Publish post",
      summary: "Publish post requires confirmation",
      preview: { slug: "release-notes", action: "publish" },
      status: "pending" as const,
      expiresAt: Date.now() + 300_000,
    };
    const confirmCalls: Array<{ pathname: string; body: unknown }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname.includes("/approvals/")) {
        confirmCalls.push({
          pathname: url.pathname,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return json({
          messageId: "approval-message",
          approval: {
            ...approval,
            status: "confirmed",
            result: { status: "ok", data: { slug: "release-notes" } },
          },
          result: { status: "ok", data: { slug: "release-notes" } },
        });
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation")) {
        return json({
          conversation: selected,
          messages: [
            {
              id: "approval-message",
              conversationId: selected.id,
              sequence: 1,
              role: "assistant",
              content: "准备发布。",
              status: "completed",
              clientRequestId: null,
              createdAt: 1,
              updatedAt: 1,
              completedAt: 1,
              citations: [],
              approvals: [approval],
            },
          ],
          generationJobs: [],
          activeGenerationJob: null,
        });
      }
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/chat?conversation=approval-conversation");
    const view = render(<KnowledgeAssistant fullPage />);
    const card = await waitFor(() => view.getByTestId("assistant-approval-card"));
    expect(within(card).getAllByText(/Publish post/).length).toBeGreaterThan(0);
    expect(view.getAllByTestId("assistant-approval-card")).toHaveLength(1);
    expect(within(card).getByText("release-notes")).toBeTruthy();
    expect(within(card).getByTestId("assistant-approval-cancel")).toBeTruthy();

    fireEvent.click(within(card).getByTestId("assistant-approval-confirm"));
    await waitFor(() => expect(view.getByTestId("assistant-approval-status")).toBeTruthy());
    expect(view.getByTestId("assistant-approval-status").textContent).toContain("已执行完成");
    expect(confirmCalls).toHaveLength(1);
    expect(confirmCalls[0].pathname).toBe(
      "/api/public/chat/conversations/approval-conversation/approvals/approval-1/confirm"
    );
    expect(confirmCalls[0].body).toEqual({ decision: "confirm" });
  });

  test("cancels through the conversation-scoped approval endpoint and shows the expired state", async () => {
    const selected = conversation("approval-cancel", "general", null);
    const approval = {
      id: "approval-cancel-1",
      tool: "post.publish",
      title: "Publish post",
      summary: "Publish post requires confirmation",
      preview: { slug: "release-notes", action: "publish" },
      status: "pending" as const,
      expiresAt: Date.now() + 300_000,
    };
    const cancelCalls: Array<{ pathname: string; body: unknown }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname.includes("/approvals/")) {
        cancelCalls.push({
          pathname: url.pathname,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return json({
          messageId: "approval-cancel-message",
          approval: {
            ...approval,
            status: "expired",
            result: {
              status: "error",
              error: { code: "APPROVAL_EXPIRED", message: "Approval cancelled" },
            },
          },
          result: {
            status: "error",
            error: { code: "APPROVAL_EXPIRED", message: "Approval cancelled" },
          },
        });
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation")) {
        return json({
          conversation: selected,
          messages: [
            {
              id: "approval-cancel-message",
              conversationId: selected.id,
              sequence: 1,
              role: "assistant",
              content: "准备发布。",
              status: "completed",
              clientRequestId: null,
              createdAt: 1,
              updatedAt: 1,
              completedAt: 1,
              citations: [],
              approvals: [approval],
            },
          ],
          generationJobs: [],
          activeGenerationJob: null,
        });
      }
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/chat?conversation=approval-cancel");
    const view = render(<KnowledgeAssistant fullPage />);
    const card = await waitFor(() => view.getByTestId("assistant-approval-card"));
    fireEvent.click(within(card).getByTestId("assistant-approval-cancel"));
    await waitFor(() => expect(card.getAttribute("data-status")).toBe("expired"));
    expect(within(card).queryByTestId("assistant-approval-confirm")).toBeNull();
    expect(within(card).queryByTestId("assistant-approval-cancel")).toBeNull();
    expect(view.getByTestId("assistant-approval-status").textContent).toContain(
      "审批已失效或已取消，未执行。"
    );
    expect(cancelCalls).toHaveLength(1);
    expect(cancelCalls[0].pathname).toBe(
      "/api/public/chat/conversations/approval-cancel/approvals/approval-cancel-1/confirm"
    );
    expect(cancelCalls[0].body).toEqual({ decision: "cancel" });
  });

  test("renders an already-expired approval without offering actions", async () => {
    const selected = conversation("approval-expired", "general", null);
    const approval = {
      id: "approval-expired-1",
      tool: "post.publish",
      title: "Publish post",
      summary: "Publish post requires confirmation",
      preview: { slug: "release-notes" },
      status: "expired" as const,
      expiresAt: Date.now() - 1000,
      result: {
        status: "error" as const,
        error: { code: "APPROVAL_EXPIRED", message: "This approval has expired" },
      },
    };
    const approvalCalls: string[] = [];
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname.includes("/approvals/")) {
        approvalCalls.push(url.pathname);
        return json({ error: "unexpected" }, 500);
      }
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation")) {
        return json({
          conversation: selected,
          messages: [
            {
              id: "approval-expired-message",
              conversationId: selected.id,
              sequence: 1,
              role: "assistant",
              content: "准备发布。",
              status: "completed",
              clientRequestId: null,
              createdAt: 1,
              updatedAt: 1,
              completedAt: 1,
              citations: [],
              approvals: [approval],
            },
          ],
          generationJobs: [],
          activeGenerationJob: null,
        });
      }
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    window.history.replaceState({}, "", "/chat?conversation=approval-expired");
    const view = render(<KnowledgeAssistant fullPage />);
    const card = await waitFor(() => view.getByTestId("assistant-approval-card"));
    expect(card.getAttribute("data-status")).toBe("expired");
    expect(within(card).queryByTestId("assistant-approval-confirm")).toBeNull();
    expect(within(card).queryByTestId("assistant-approval-cancel")).toBeNull();
    expect(within(card).getByTestId("assistant-approval-status").textContent).toContain(
      "审批已失效或已取消，未执行。"
    );
    expect(approvalCalls).toHaveLength(0);
  });

  test("renders an execution failure on the approval card", async () => {
    const selected = conversation("approval-failure", "general", null);
    const approval = {
      id: "approval-2",
      tool: "post.publish",
      title: "Publish post",
      summary: "Publish post requires confirmation",
      preview: { slug: "release-notes" },
      status: "pending" as const,
      expiresAt: Date.now() + 300_000,
    };
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/frontend-auth/me") return json(auth);
      if (url.pathname === "/api/public/chat/quota") return json(quota);
      if (url.pathname.includes("/approvals/"))
        return json({
          messageId: "approval-message",
          approval: {
            ...approval,
            status: "failed",
            result: { status: "error", error: { code: "CONFLICT", message: "发布冲突" } },
          },
          result: { status: "error", error: { code: "CONFLICT", message: "发布冲突" } },
        });
      if (url.pathname === "/api/public/chat" && url.searchParams.has("conversation")) {
        return json({
          conversation: selected,
          messages: [
            {
              id: "approval-message",
              conversationId: selected.id,
              sequence: 1,
              role: "assistant",
              content: "准备发布。",
              status: "completed",
              clientRequestId: null,
              createdAt: 1,
              updatedAt: 1,
              completedAt: 1,
              citations: [],
              approvals: [approval],
            },
          ],
          generationJobs: [],
          activeGenerationJob: null,
        });
      }
      if (url.pathname === "/api/public/chat") return json({ conversations: [selected], quota });
      throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? "GET"}`);
    }) as typeof fetch;

    window.history.replaceState({}, {}, "/chat?conversation=approval-failure");
    const view = render(<KnowledgeAssistant fullPage />);
    const card = await waitFor(() => view.getByTestId("assistant-approval-card"));
    fireEvent.click(within(card).getByTestId("assistant-approval-confirm"));
    await waitFor(() => expect(view.getByRole("alert")).toBeTruthy());
    expect(view.getByRole("alert").textContent).toContain("执行失败：发布冲突");
  });
});
