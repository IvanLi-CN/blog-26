import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ReactNode, useEffect, useState } from "react";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import "@/styles/globals.css";
import "@/styles/nature-restored.css";
import { QuickMemoEditModal } from "./QuickMemoEditModal";

const memoMarkdown = [
  "# Sample memo",
  "",
  "A short memo used to exercise the edit dialog.",
  "",
  "https://example.com/",
  "",
  "- First list item",
  "- Second list item",
].join("\n");

function PublicMemoModalShell({
  children,
  theme = "dark",
}: {
  children: ReactNode;
  theme?: "light" | "dark";
}) {
  useEffect(() => {
    const root = document.documentElement;
    const previousPreference = root.dataset.uiPreference;
    const previousTheme = root.dataset.uiTheme;
    const previousDataTheme = root.dataset.theme;
    const previousColorScheme = root.style.colorScheme;
    const previousDark = root.classList.contains("dark");

    root.dataset.uiPreference = theme;
    root.dataset.uiTheme = theme;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    root.classList.toggle("dark", theme === "dark");

    return () => {
      if (previousPreference) root.dataset.uiPreference = previousPreference;
      else delete root.dataset.uiPreference;
      if (previousTheme) root.dataset.uiTheme = previousTheme;
      else delete root.dataset.uiTheme;
      if (previousDataTheme) root.dataset.theme = previousDataTheme;
      else delete root.dataset.theme;
      root.style.colorScheme = previousColorScheme;
      root.classList.toggle("dark", previousDark);
    };
  }, [theme]);

  return (
    <div
      className="nature-app-shell min-h-screen bg-[color:var(--nature-bg)] text-[color:var(--nature-text)]"
      data-ui-theme={theme}
      data-theme={theme}
      data-visual-evidence-surface
    >
      <main className="nature-main py-10">
        <div className="nature-reading-container space-y-8">
          <div className="nature-panel px-5 py-4">
            <h2 className="text-lg font-semibold text-[color:var(--nature-text-strong)]">
              Memo 编辑弹窗
            </h2>
            <p className="text-sm text-[color:var(--nature-text-soft)]">
              这一状态直接渲染真实编辑器，保留 WYSIWYG、源码与双栏三种排版。
            </p>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}

function QuickMemoModalStory({ theme = "dark" }: { theme?: "light" | "dark" }) {
  return (
    <PublicMemoModalShell theme={theme}>
      <QuickMemoEditModal
        open
        onClose={() => undefined}
        onSave={async () => undefined}
        memoTitle="Sample memo"
        initialContent={memoMarkdown}
        initialIsPublic={false}
      />
    </PublicMemoModalShell>
  );
}

function QuickMemoSourceSaveStory() {
  const [savedContent, setSavedContent] = useState("");

  return (
    <PublicMemoModalShell>
      <output data-testid="memo-saved-content" hidden>
        {savedContent}
      </output>
      <QuickMemoEditModal
        open
        onClose={() => undefined}
        onSave={async (values) => setSavedContent(values.content)}
        memoTitle="Sample memo"
        initialContent={memoMarkdown}
        initialIsPublic={false}
      />
    </PublicMemoModalShell>
  );
}

const meta = {
  title: "Public/Memo Edit Modal",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    publicSurface: true,
    docs: {
      description: {
        component:
          "Real Memo quick-edit modal states: WYSIWYG, source, split editor with an explicit left gutter, and the narrow-viewport variants.",
      },
    },
  },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

function getDialog(canvasElement: HTMLElement) {
  return within(canvasElement).getByRole("dialog", { name: "编辑 Memo" });
}

export const Default: Story = {
  name: "WYSIWYG",
  render: () => <QuickMemoModalStory />,
  play: async ({ canvasElement }) => {
    const dialog = getDialog(canvasElement);
    await expect(within(dialog).getByRole("group", { name: "编辑模式" })).toBeVisible();
    await expect(within(dialog).getByTestId("quick-memo-edit-editor")).toBeVisible();
    const prose = dialog.querySelector<HTMLElement>(".ProseMirror");
    if (!prose) throw new Error("WYSIWYG surface did not render");
    expect(Number.parseFloat(getComputedStyle(prose).paddingLeft)).toBeGreaterThanOrEqual(60);
    await waitFor(() => expect(document.activeElement).toBe(prose));
  },
};

export const Source: Story = {
  name: "源码",
  render: () => <QuickMemoModalStory />,
  play: async ({ canvasElement }) => {
    const dialog = getDialog(canvasElement);
    await userEvent.click(within(dialog).getByRole("button", { name: "源码" }));
    const textarea = within(dialog).getByTestId("quick-memo-edit-source");
    await expect(textarea).toBeVisible();
    await expect(within(dialog).getByTestId("quick-memo-edit-source-pane")).toBeVisible();
    await waitFor(() => expect(document.activeElement).toBe(textarea));
    expect(dialog.querySelector(".milkdown")).toBeNull();
  },
};

export const Split: Story = {
  name: "双栏",
  render: () => <QuickMemoModalStory />,
  globals: { viewport: { value: "memoDesktop", isRotated: false } },
  play: async ({ canvasElement }) => {
    const dialog = getDialog(canvasElement);
    const splitButton = within(dialog).getByRole("button", { name: "双栏" });
    if (window.innerWidth < 1400) {
      expect((splitButton as HTMLButtonElement).disabled).toBe(true);
      return;
    }
    await userEvent.click(splitButton);
    const panel = within(dialog).getByTestId("quick-memo-edit-panel");
    await expect(panel).toHaveAttribute("data-editor-mode", "split");
    if (window.innerWidth >= 760) {
      expect(panel.getBoundingClientRect().width).toBeGreaterThan(672);
    }
    const split = within(dialog).getByTestId("quick-memo-edit-split");
    await expect(split).toBeVisible();
    expect(split.querySelectorAll(".quick-memo-edit-split-pane").length).toBe(2);
    await expect(within(dialog).getByTestId("quick-memo-edit-source")).toBeVisible();
    await expect(within(dialog).getByTestId("quick-memo-edit-split-preview")).toBeVisible();
  },
};

export const SourceMobile: Story = {
  name: "源码（393px）",
  render: () => <QuickMemoModalStory />,
  globals: { viewport: { value: "memo393", isRotated: false } },
  play: async ({ canvasElement }) => {
    const dialog = getDialog(canvasElement);
    await userEvent.click(within(dialog).getByRole("button", { name: "源码" }));
    await expect(within(dialog).getByTestId("quick-memo-edit-source")).toBeVisible();
    const modes = within(dialog)
      .getAllByRole("button")
      .filter((button) => ["WYSIWYG", "源码", "双栏"].includes(button.textContent?.trim() ?? ""));
    expect(modes.length).toBe(3);
    const minimumModeHeight = window.innerWidth < 640 ? 44 : 36;
    for (const mode of modes) {
      expect(mode.getBoundingClientRect().height).toBeGreaterThanOrEqual(minimumModeHeight);
    }
    expect(
      (within(dialog).getByRole("button", { name: "双栏" }) as HTMLButtonElement).disabled
    ).toBe(window.innerWidth < 1400);
  },
};

export const SourceSave: Story = {
  name: "源码保存",
  render: () => <QuickMemoSourceSaveStory />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const dialog = getDialog(canvasElement);
    await userEvent.click(within(dialog).getByRole("button", { name: "源码" }));
    const textarea = within(dialog).getByTestId("quick-memo-edit-source");
    fireEvent.change(textarea, { target: { value: "# 源码保存测试" } });
    await waitFor(() => expect((textarea as HTMLTextAreaElement).value).toBe("# 源码保存测试"));
    await userEvent.click(within(dialog).getByRole("button", { name: "保存更改" }));
    await expect(canvas.getByTestId("memo-saved-content")).toHaveTextContent("# 源码保存测试");
  },
};
