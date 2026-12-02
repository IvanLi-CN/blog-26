import { resolve } from "node:path";
import type { StorybookConfig } from "@storybook/react-vite";
import tailwindcss from "@tailwindcss/vite";
import { mergeConfig } from "vite";

const repoRoot = resolve(import.meta.dirname, "..");

const config: StorybookConfig = {
  stories: ["../apps/admin/src/**/*.stories.@(ts|tsx|mdx)", "../src/**/*.stories.@(ts|tsx|mdx)"],
  staticDirs: [{ from: "../public", to: "/" }],
  addons: ["@storybook/addon-docs"],
  framework: {
    name: "@storybook/react-vite",
    options: {},
  },
  viteFinal: async (baseConfig) =>
    mergeConfig(baseConfig, {
      plugins: [tailwindcss()],
      // Base64 hashes can accidentally contain URL patterns blocked by browser content filters.
      build: { rollupOptions: { output: { hashCharacters: "hex" } } },
      resolve: {
        alias: {
          "@": resolve(repoRoot, "src"),
          "@clipping-reader": resolve(repoRoot, "src/components/memos/ClippingDetail.tsx"),
          "~": resolve(repoRoot, "apps/admin/src"),
        },
      },
    }),
};

export default config;
