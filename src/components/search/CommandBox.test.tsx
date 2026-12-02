import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  CommandToolDescriptor,
  ExecuteToolOptions,
  ToolResult,
} from "@/lib/command/contracts";
import CommandBox, { CommandBoxTrigger, memoHrefFromResult } from "./CommandBox";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

const MEMO_TOAST_KEY = "public-command-box:memo-created";

const emptySurface = async (): Promise<CommandToolDescriptor[]> => [];

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

type ExecuteMock = (
  name: string,
  input: unknown,
  options?: ExecuteToolOptions
) => Promise<ToolResult>;

function renderBox(
  props: Partial<Parameters<typeof CommandBox>[0]> = {},
  execute: ExecuteMock = async () => ({
    status: "error",
    error: { code: "UNEXPECTED", message: "unexpected tool call" },
  })
) {
  return render(
    <CommandBox
      defaultOpen
      principal="admin"
      list={emptySurface}
      execute={execute}
      navigate={() => undefined}
      {...props}
    />
  );
}

function catalogTool(
  name: string,
  title: string,
  inputJsonSchema: unknown = { type: "object" }
): CommandToolDescriptor {
  return {
    name,
    title,
    description: title,
    inputJsonSchema,
    capabilities: [],
    approval: "none",
    readOnly: true,
  };
}

describe("CommandBox natural language", () => {
  test("an admin sees AI search, create memo, and create post, and Enter defaults to RAG search", async () => {
    const navigated: string[] = [];
    const view = renderBox({
      initialText: "Arch Linux",
      navigate: (href) => navigated.push(href),
    });

    const input = view.getByRole("combobox", { name: "命令输入" });
    const options = view.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining("AI 搜索"),
      expect.stringContaining("创建闪念"),
      expect.stringContaining("创建文章"),
    ]);
    expect(input.getAttribute("aria-activedescendant")).toContain("command-option-ai-search");

    const user = userEvent.setup({ document: window.document });
    await user.click(input);
    await user.keyboard("{Enter}");
    expect(navigated).toEqual(["/search?q=Arch%20Linux&mode=rag"]);
  });

  test("readers only see the AI search option", () => {
    const view = renderBox({ principal: "reader", initialText: "Arch" });
    const labels = view.getAllByRole("option").map((option) => option.textContent ?? "");
    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain("AI 搜索");
    expect(labels.join(" ")).not.toContain("创建");
  });

  test("creating a memo posts the text as the body and navigates to the created memo", async () => {
    const calls: Array<{ name: string; input: unknown }> = [];
    const navigated: string[] = [];
    const view = renderBox(
      {
        initialText: "今天的部署记录",
        navigate: (href) => navigated.push(href),
      },
      async (name, input) => {
        calls.push({ name, input });
        return { status: "ok", data: { id: "memo-123" } };
      }
    );

    const memoInput = view.getByRole("combobox", { name: "命令输入" });
    const user = userEvent.setup({ document: window.document });
    await user.click(memoInput);
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(memoInput.getAttribute("aria-activedescendant")).toContain(
        "command-option-create-memo"
      )
    );
    await user.keyboard("{Enter}");

    await waitFor(() => expect(navigated).toEqual(["/memos/memo-123/"]));
    expect(calls).toEqual([{ name: "memo.create", input: { body: "今天的部署记录" } }]);
    const pending = JSON.parse(window.sessionStorage.getItem(MEMO_TOAST_KEY) ?? "null") as {
      href?: string;
      ref?: string;
    } | null;
    expect(pending).toEqual(expect.objectContaining({ href: "/memos/memo-123/", ref: "memo-123" }));
  });

  test("tolerates a create response that only carries a slug", () => {
    expect(memoHrefFromResult({ memo: { slug: "hello-world" } })).toBe("/memos/hello-world/");
    expect(memoHrefFromResult({ slug: "direct" })).toBe("/memos/direct/");
    expect(memoHrefFromResult({})).toBeNull();
  });

  test("question mark hands the current text to the assistant without navigating", async () => {
    const navigated: string[] = [];
    const view = renderBox({
      initialText: "?如何组织部署文档",
      navigate: (href) => navigated.push(href),
    });
    const assistantEvents: CustomEvent[] = [];
    const listener = (event: Event) => assistantEvents.push(event as CustomEvent);
    window.addEventListener("public-assistant:open", listener);

    const user = userEvent.setup({ document: window.document });
    await user.click(view.getByRole("combobox", { name: "命令输入" }));
    await user.keyboard("{Enter}");

    expect(navigated).toEqual([]);
    expect(assistantEvents).toHaveLength(1);
    expect(assistantEvents[0]?.detail).toEqual({ prompt: "如何组织部署文档" });
    window.removeEventListener("public-assistant:open", listener);
  });
});

describe("CommandBox curated commands", () => {
  test("shows curated commands for admins and only search for readers", () => {
    const admin = renderBox({ initialText: ">" });
    const adminLabels = admin.getAllByRole("option").map((option) => option.textContent ?? "");
    expect(adminLabels.join(" ")).toContain("新建文章");
    expect(adminLabels.join(" ")).toContain("新建闪念");
    expect(adminLabels.join(" ")).toContain("进入管理后台");
    expect(adminLabels.join(" ")).toContain("打开后台文章");
    expect(adminLabels.join(" ")).toContain("站点功能");
    cleanup();

    const reader = renderBox({ principal: "reader", initialText: ">" });
    const readerLabels = reader.getAllByRole("option").map((option) => option.textContent ?? "");
    expect(readerLabels).toHaveLength(1);
    expect(readerLabels[0]).toContain("搜索");
  });

  test("empty admin input suggests curated commands and arrow keys move the active option", async () => {
    const view = renderBox({ initialText: "" });
    const input = view.getByTestId("command-box-input");

    expect(view.getByTestId("command-option-new-post")).toBeTruthy();
    expect(view.getByTestId("command-option-open-admin")).toBeTruthy();
    expect(view.queryByTestId("command-option-curated-search")).toBeNull();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() =>
      expect(input.getAttribute("aria-activedescendant")).toContain("command-option-new-memo")
    );
  });

  test("empty reader input keeps the exploration empty state", () => {
    const view = renderBox({ principal: "reader", initialText: "" });

    expect(view.queryAllByRole("option")).toHaveLength(0);
    expect(view.getByTestId("command-box-empty")).toBeTruthy();
  });

  test("curated admin console command opens the dashboard", () => {
    const navigated: string[] = [];
    const view = renderBox({
      initialText: ">admin",
      navigate: (href) => navigated.push(href),
    });

    fireEvent.click(view.getByTestId("command-option-open-admin"));

    expect(navigated).toEqual(["/admin/dashboard"]);
    expect(view.queryByTestId("command-box-input")).toBeNull();
  });

  test("plain admin query ranks the dashboard command and Enter opens it", async () => {
    const navigated: string[] = [];
    const view = renderBox({
      initialText: "后台",
      navigate: (href) => navigated.push(href),
    });

    expect(view.getAllByRole("option")[0]?.id).toBe("command-option-open-admin");

    const user = userEvent.setup({ document: window.document });
    await user.click(view.getByTestId("command-box-input"));
    await user.keyboard("{Enter}");

    expect(navigated).toEqual(["/admin/dashboard"]);
  });

  test("curated new-post opens the blank admin editor without asking for a title", () => {
    const navigated: string[] = [];
    const view = renderBox({
      initialText: ">",
      navigate: (href) => navigated.push(href),
    });

    fireEvent.click(view.getByTestId("command-option-new-post"));

    expect(navigated).toEqual(["/admin/posts/editor"]);
    expect(view.queryByTestId("command-box-input")).toBeNull();
  });

  test("natural-language create post opens the editor with the text as title", () => {
    const navigated: string[] = [];
    const view = renderBox({
      initialText: "Arch Linux",
      navigate: (href) => navigated.push(href),
    });

    fireEvent.click(view.getByTestId("command-option-create-post"));

    expect(navigated).toEqual(["/admin/posts/editor?title=Arch%20Linux"]);
  });

  test("lists every authorized catalog tool and executes a no-input command", async () => {
    const calls: Array<{ name: string; input: unknown }> = [];
    const view = renderBox(
      {
        initialText: ">",
        list: async () => [
          catalogTool("memo.list", "List memos"),
          catalogTool("memo.get", "Get memo", {
            type: "object",
            properties: { slug: { type: "string" } },
            required: ["slug"],
          }),
        ],
      },
      async (name, input) => {
        calls.push({ name, input });
        return { status: "ok", data: { name, input } };
      }
    );

    await waitFor(() => expect(view.getByTestId("command-option-tool-memo.list")).toBeTruthy());
    expect(view.getAllByRole("option").map((option) => option.textContent ?? "")).toEqual(
      expect.arrayContaining([
        expect.stringContaining("闪念列表"),
        expect.stringContaining("读取闪念"),
      ])
    );

    fireEvent.click(view.getByTestId("command-option-tool-memo.list"));

    await waitFor(() => expect(view.getByTestId("command-box-result")).toBeTruthy());
    expect(calls).toEqual([{ name: "memo.list", input: {} }]);
  });

  test("asks for JSON arguments when a catalog command requires input", async () => {
    const calls: Array<{ name: string; input: unknown }> = [];
    const view = renderBox(
      {
        initialText: ">",
        list: async () => [
          catalogTool("memo.get", "Get memo", {
            type: "object",
            properties: { slug: { type: "string" } },
            required: ["slug"],
          }),
        ],
      },
      async (name, input) => {
        calls.push({ name, input });
        return { status: "ok", data: { name, input } };
      }
    );

    await waitFor(() => expect(view.getByTestId("command-option-tool-memo.get")).toBeTruthy());
    fireEvent.click(view.getByTestId("command-option-tool-memo.get"));

    expect(view.getByTestId("command-box-tool")).toBeTruthy();
    const user = userEvent.setup({ document: window.document });
    const toolInput = view.getByTestId("command-box-tool-input");
    await user.clear(toolInput);
    await user.type(toolInput, '{{"slug":"arch-notes"}');
    expect((toolInput as HTMLTextAreaElement).value).toBe('{"slug":"arch-notes"}');
    fireEvent.click(view.getByTestId("command-box-tool-execute"));

    await waitFor(() => expect(view.getByTestId("command-box-result")).toBeTruthy());
    expect(calls).toEqual([{ name: "memo.get", input: { slug: "arch-notes" } }]);
  });

  test("places recently used commands before unused ones", async () => {
    window.localStorage.setItem(
      "public-command-box:usage:v1",
      JSON.stringify({ "tool-memo.list": { count: 1, lastAt: Date.now() } })
    );
    const view = renderBox({
      initialText: ">",
      list: async () => [
        catalogTool("memo.get", "Get memo"),
        catalogTool("memo.list", "List memos"),
      ],
    });

    await waitFor(() => expect(view.getByTestId("command-option-tool-memo.list")).toBeTruthy());
    expect(view.getAllByRole("option")[0]?.id).toBe("command-option-tool-memo.list");
  });

  test("publish shows the approval preview and executes once with the approval id", async () => {
    const calls: Array<{ name: string; approvalId?: string }> = [];
    const view = renderBox(
      {
        initialText: ">发布",
        currentContent: { kind: "post", slug: "arch-notes" },
      },
      async (name, _input, options) => {
        calls.push({ name, approvalId: options?.approvalId });
        if (!options?.approvalId) {
          return {
            status: "approval_required",
            approval: {
              id: "approval-1",
              expiresAt: Date.now() + 300_000,
              summary: "发布文章 arch-notes",
              preview: { slug: "arch-notes", before: "draft", after: "public" },
            },
          };
        }
        return { status: "ok", data: { slug: "arch-notes" } };
      }
    );

    fireEvent.click(view.getByTestId("command-option-publish-current"));
    await waitFor(() => expect(view.getByTestId("command-box-approval")).toBeTruthy());
    expect(view.getByTestId("command-box-approval").textContent).toContain("发布文章 arch-notes");

    fireEvent.click(view.getByTestId("command-box-confirm"));
    await waitFor(() =>
      expect(calls).toEqual([
        { name: "post.publish", approvalId: undefined },
        { name: "post.publish", approvalId: "approval-1" },
      ])
    );
  });

  test("shows a generic approval challenge and an approval error instead of the composer", async () => {
    const calls: Array<{ name: string; approvalId?: string }> = [];
    const descriptor: CommandToolDescriptor = {
      ...catalogTool("memo.publish", "Publish memo", {
        type: "object",
        properties: { slug: { type: "string" } },
        required: ["slug"],
      }),
      approval: "required",
    };
    const view = renderBox(
      {
        initialText: ">",
        list: async () => [descriptor],
      },
      async (name, _input, options) => {
        calls.push({ name, approvalId: options?.approvalId });
        if (!options?.approvalId) {
          return {
            status: "approval_required",
            approval: {
              id: "approval-generic",
              expiresAt: Date.now() + 300_000,
              summary: "发布闪念 arch",
              preview: { slug: "arch", before: "draft", after: "public" },
            },
          };
        }
        return {
          status: "error",
          error: { code: "APPROVAL_EXPIRED", message: "审批已过期" },
        };
      }
    );

    await waitFor(() => expect(view.getByTestId("command-option-tool-memo.publish")).toBeTruthy());
    fireEvent.click(view.getByTestId("command-option-tool-memo.publish"));
    const toolInput = view.getByTestId("command-box-tool-input");
    fireEvent.change(toolInput, { target: { value: '{"slug":"arch"}' } });
    fireEvent.click(view.getByTestId("command-box-tool-execute"));

    await waitFor(() => expect(view.getByTestId("command-box-approval")).toBeTruthy());
    expect(view.queryByTestId("command-box-tool")).toBeNull();
    fireEvent.click(view.getByTestId("command-box-confirm"));
    await waitFor(() =>
      expect(view.getByTestId("command-box-approval-error").textContent).toContain("审批已过期")
    );
    expect(calls).toEqual([
      { name: "memo.publish", approvalId: undefined },
      { name: "memo.publish", approvalId: "approval-generic" },
    ]);
  });

  test("does not seed optional JSON fields into the tool composer", async () => {
    const descriptor = catalogTool("memo.list", "List memos", {
      type: "object",
      properties: {
        page: { type: "integer" },
        search: { type: "string" },
        scope: { type: "string", enum: ["public", "private"] },
      },
      required: ["page"],
    });
    const view = renderBox({
      initialText: ">",
      list: async () => [descriptor],
    });

    await waitFor(() => expect(view.getByTestId("command-option-tool-memo.list")).toBeTruthy());
    fireEvent.click(view.getByTestId("command-option-tool-memo.list"));
    const input = view.getByTestId("command-box-tool-input") as HTMLTextAreaElement;
    const skeleton = JSON.parse(input.value) as Record<string, unknown>;
    expect(skeleton).toEqual({ page: 0 });
    expect(skeleton).not.toHaveProperty("search");
    expect(skeleton).not.toHaveProperty("scope");
  });

  test("reuses the generic tool request id when retrying a failed call", async () => {
    const requestIds: Array<string | undefined> = [];
    const descriptor = catalogTool("memo.list", "List memos", {
      type: "object",
      properties: {},
    });
    const view = renderBox(
      {
        initialText: ">",
        list: async () => [descriptor],
      },
      async (_name, _input, options) => {
        requestIds.push(options?.clientRequestId);
        return {
          status: "error",
          error: { code: "UPSTREAM_FAILED", message: "暂时不可用" },
        };
      }
    );

    await waitFor(() => expect(view.getByTestId("command-option-tool-memo.list")).toBeTruthy());
    fireEvent.click(view.getByTestId("command-option-tool-memo.list"));
    await waitFor(() => expect(view.getByTestId("command-box-retry")).toBeTruthy());
    fireEvent.click(view.getByTestId("command-box-retry"));
    await waitFor(() => expect(requestIds).toHaveLength(2));
    expect(requestIds[0]).toBeTruthy();
    expect(requestIds[1]).toBe(requestIds[0]);
  });
});

describe("CommandBox keyboard and focus", () => {
  test("keeps the caret at the end when opening with existing text", async () => {
    const view = renderBox({ initialText: ">admin" });
    const input = view.getByTestId("command-box-input") as HTMLInputElement;

    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.selectionStart).toBe(input.value.length);
    expect(input.selectionEnd).toBe(input.value.length);
  });

  test("ArrowDown moves the active option and Escape returns focus to the trigger", async () => {
    const view = render(
      <>
        <CommandBoxTrigger variant="icon" />
        <CommandBox
          principal="admin"
          list={emptySurface}
          execute={async () => ({
            status: "error",
            error: { code: "UNEXPECTED", message: "unexpected" },
          })}
          navigate={() => undefined}
        />
      </>
    );
    const trigger = view.getByRole("button", { name: "搜索" });
    trigger.focus();
    fireEvent.click(trigger);

    const input = await view.findByRole("combobox", { name: "命令输入" });
    expect(document.activeElement).toBe(input);

    const user = userEvent.setup({ document: window.document });
    await user.click(input);
    await user.type(input, "Arch");
    await waitFor(() => expect(view.getAllByRole("option")).toHaveLength(3));
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(input.getAttribute("aria-activedescendant")).toContain("command-option-create-memo")
    );
    expect(view.getByRole("listbox").getAttribute("aria-label")).toBe("命令选项");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(view.queryByTestId("command-box-dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  test("global Cmd/Ctrl+K opens the command box", async () => {
    const view = render(
      <CommandBox
        principal="reader"
        list={emptySurface}
        execute={async () => ({
          status: "error",
          error: { code: "UNEXPECTED", message: "unexpected" },
        })}
        navigate={() => undefined}
      />
    );
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const input = await view.findByRole("combobox", { name: "命令输入" });
    expect(document.activeElement).toBe(input);
  });
});
