import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import "@/styles/nature-restored.css";
import type { SearchMode } from "@/lib/search/settings";
import SearchModeControl, { SearchModeFallbackNote } from "./SearchModeControl";

const meta = {
  title: "Public/Search Mode",
  component: SearchModeControl,
  tags: ["autodocs"],
  parameters: { publicSurface: true, layout: "centered" },
  decorators: [
    (Story) => (
      <div data-visual-evidence-surface className="bg-[color:var(--nature-bg)] p-6">
        <div data-visual-evidence-target className="w-[320px]">
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta<typeof SearchModeControl>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Rag: Story = { args: { mode: "rag", onModeChange: () => undefined } };
export const Off: Story = { args: { mode: "keyword", onModeChange: () => undefined } };
export const Fallback: Story = {
  args: { mode: "rag", onModeChange: () => undefined },
  render: (args) => {
    return (
      <div className="space-y-2">
        <SearchModeControl {...args} />
        <SearchModeFallbackNote mode="rag" effectiveMode="keyword" reason="unvalidated" />
      </div>
    );
  },
};
export const Bootstrap: Story = { args: { mode: "rag", disabled: true } };
export const Switching: Story = {
  args: { mode: "keyword" },
  render: () => {
    const [mode, setMode] = useState<SearchMode>("keyword");
    return <SearchModeControl mode={mode} onModeChange={setMode} />;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("switch", { name: "智能搜索" }));
    await expect(canvas.getByRole("switch", { name: "智能搜索" })).toBeChecked();
  },
};
