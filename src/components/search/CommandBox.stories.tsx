import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fireEvent, userEvent, within } from "storybook/test";
import "@/styles/globals.css";
import "@/styles/nature-restored.css";
import type {
  CommandToolDescriptor,
  ExecuteToolOptions,
  ToolResult,
} from "@/lib/command/contracts";
import CommandBox, { type CommandBoxProps } from "./CommandBox";

const meta = {
  title: "Public/Command Box",
  component: CommandBox,
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    publicSurface: true,
    backgrounds: {
      default: "public light",
      values: [
        { name: "public light", value: "#edf4ef" },
        { name: "public dark", value: "#0f1613" },
      ],
    },
    docs: {
      description: {
        component:
          "The shared public command box used by the header, mobile entry, and the search page input. Stories cover empty, typing, plain-input command matching, curated commands, reader scope, approval, and keyboard focus.",
      },
    },
  },
} satisfies Meta<typeof CommandBox>;

export default meta;
type Story = StoryObj<typeof meta>;

const noSurface = async (): Promise<CommandToolDescriptor[]> => [];
const unexpectedExecute = async (): Promise<ToolResult> => ({
  status: "error",
  error: { code: "UNEXPECTED", message: "Storybook does not call tools." },
});

function StoryShell({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="min-h-screen bg-[color:var(--nature-bg)] p-6 text-[color:var(--nature-text)]"
      data-visual-evidence-surface="component"
      data-visual-evidence-target="command-box"
    >
      <div className="mx-auto max-w-3xl">
        <p className="text-sm text-[color:var(--nature-text-soft)]">
          命令框以浮层呈现；下方内容用于确认页面没有为通知或浮层预留布局。
        </p>
        <div className="mt-6 h-40 rounded-[var(--nature-radius-md)] border border-[color:var(--nature-line)] bg-[rgba(var(--nature-surface-rgb),0.6)]" />
      </div>
      {children}
    </div>
  );
}

function StatefulCommandBox(props: Partial<CommandBoxProps>) {
  const [open, setOpen] = useState(true);
  return (
    <CommandBox
      open={open}
      onOpenChange={setOpen}
      principal="admin"
      list={noSurface}
      execute={unexpectedExecute}
      navigate={() => undefined}
      {...props}
    />
  );
}

export const Empty: Story = {
  name: "空输入建议",
  render: () => (
    <StoryShell>
      <StatefulCommandBox initialText="" />
    </StoryShell>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(document.activeElement).toBe(canvas.getByRole("combobox", { name: "命令输入" }));
    await expect(canvas.getByTestId("command-option-new-post")).toBeVisible();
    await expect(canvas.getByTestId("command-option-open-admin")).toBeVisible();
  },
};

export const ReaderEmpty: Story = {
  name: "读者空状态",
  render: () => (
    <StoryShell>
      <StatefulCommandBox principal="reader" initialText="" />
    </StoryShell>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(document.activeElement).toBe(canvas.getByRole("combobox", { name: "命令输入" }));
    await expect(canvas.getByTestId("command-box-empty")).toBeVisible();
  },
};

export const AdminOptions: Story = {
  name: "管理员三选项",
  render: () => (
    <StoryShell>
      <StatefulCommandBox initialText="Arch Linux" />
    </StoryShell>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const options = canvas.getAllByRole("option");
    await expect(options).toHaveLength(3);
    await expect(options[0]).toHaveTextContent("AI 搜索");
    await expect(options[1]).toHaveTextContent("创建闪念");
    await expect(options[2]).toHaveTextContent("创建文章");
    await expect(options[0]).toHaveAttribute("aria-selected", "true");
  },
};

export const ReaderScope: Story = {
  name: "读者/访客",
  render: () => (
    <StoryShell>
      <StatefulCommandBox principal="reader" initialText="Arch Linux" />
    </StoryShell>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const options = canvas.getAllByRole("option");
    await expect(options).toHaveLength(1);
    await expect(options[0]).toHaveTextContent("AI 搜索");
  },
};

export const CuratedCommands: Story = {
  name: "> 命令",
  render: () => (
    <StoryShell>
      <StatefulCommandBox initialText=">" currentContent={{ kind: "post", slug: "arch-notes" }} />
    </StoryShell>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId("command-option-new-post")).toBeVisible();
    await expect(canvas.getByTestId("command-option-open-admin")).toBeVisible();
    await expect(canvas.getByTestId("command-option-publish-current")).toBeVisible();
    await expect(canvas.getByTestId("command-option-site-features")).toBeVisible();
  },
};

export const MatchedCommands: Story = {
  name: "普通输入匹配命令",
  render: () => (
    <StoryShell>
      <StatefulCommandBox initialText="后台" />
    </StoryShell>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const options = canvas.getAllByRole("option");
    await expect(options[0]).toHaveAttribute("id", "command-option-open-admin");
    await expect(options[0]).toHaveTextContent("进入管理后台");
    await expect(options[0]).toHaveAttribute("aria-selected", "true");
  },
};

export const ApprovalPreview: Story = {
  name: "审批预览",
  render: () => (
    <StoryShell>
      <StatefulCommandBox
        initialText=">发布"
        currentContent={{ kind: "post", slug: "arch-notes" }}
        execute={async (_name: string, _input: unknown, options?: ExecuteToolOptions) =>
          options?.approvalId
            ? { status: "ok", data: { slug: "arch-notes" } }
            : {
                status: "approval_required",
                approval: {
                  id: "approval-story",
                  expiresAt: Date.now() + 300_000,
                  summary: "发布文章 arch-notes",
                  preview: { before: "draft", after: "public", affects: ["posts", "search"] },
                },
              }
        }
      />
    </StoryShell>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByTestId("command-option-publish-current"));
    await expect(await canvas.findByTestId("command-box-approval")).toBeVisible();
    await expect(document.activeElement).toBe(canvas.getByTestId("command-box-confirm"));
  },
};

export const KeyboardFocus: Story = {
  name: "键盘焦点",
  render: () => (
    <StoryShell>
      <StatefulCommandBox initialText="Arch" />
    </StoryShell>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = canvas.getByRole("combobox", { name: "命令输入" });
    await expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await expect(input).toHaveAttribute(
      "aria-activedescendant",
      expect.stringContaining("command-option-create-memo")
    );
    await expect(canvas.getByRole("option", { name: /创建闪念/ })).toHaveAttribute(
      "aria-selected",
      "true"
    );
  },
};
