import { describe, expect, test } from "bun:test";
import {
  buildMemoExcerpt,
  deriveContentTitle,
  extractTextExcerpt,
  extractTextSummary,
} from "@/lib/markdown-utils";
import { authoredExcerpt } from "./content-authority-writer";

describe("authoredExcerpt", () => {
  test("turns a clipping projection into plain text without Markdown artifacts", () => {
    const content = [
      "<https://example.com/article>",
      "",
      "---",
      "",
      "**Agent 摘要**",
      "",
      "主旨：示例文章介绍屏幕共享增强工具。",
      "",
      "关键观点：提供缩放画面、指针高亮和点击波纹；无需插件，兼容常见会议软件。",
    ].join("\n");

    expect(buildMemoExcerpt(content)).toBe(
      "https://example.com/article\n\nAgent 摘要\n\n主旨：示例文章介绍屏幕共享增强工具。\n\n关键观点：提供缩放画面、指针高亮和点击波纹；无需插件，兼容常见会议软件。"
    );
  });

  test("keeps link text instead of the Markdown destination", () => {
    const content =
      "工具入口 [https://example.com/](https://example.com/keys) 备用：<https://api.example.com/> https://docs.example.com/profile";

    expect(authoredExcerpt(content)).toBe(
      "工具入口 https://example.com/ 备用：https://api.example.com/ https://docs.example.com/profile"
    );
  });

  test("preserves underscores inside URLs and identifiers", () => {
    expect(authoredExcerpt("https://docs.example.com/foo_bar_baz")).toBe(
      "https://docs.example.com/foo_bar_baz"
    );
    expect(authoredExcerpt("snake_case_name and _italic_")).toBe("snake_case_name and italic");
  });

  test("keeps fenced code text but leaves code out of single-line summaries", () => {
    const content = "```ts\nconst durable = true;\n```";

    expect(buildMemoExcerpt(content)).toBe("const durable = true;");
    expect(authoredExcerpt(content)).toBe("");
    expect(extractTextSummary(content, 200)).toBe("");
  });

  test("keeps HTML line breaks and normalizes CRLF", () => {
    expect(extractTextExcerpt("第一行<br>第二行", 200)).toBe("第一行\n第二行");
    expect(extractTextExcerpt("line1\r\n\r\nline2", 200)).toBe("line1\n\nline2");
  });

  test("strips a leading title heading from a memo excerpt", () => {
    expect(buildMemoExcerpt("# Title\n\nBody paragraph.", "Title")).toBe("Body paragraph.");
  });

  test("derives a code-preserving title when prose is absent", () => {
    expect(deriveContentTitle("```ts\nconst durable = true;\n```")).toBe("const durable = true;");
  });

  test("keeps the requested excerpt length as a hard cap", () => {
    const excerpt = extractTextExcerpt("a".repeat(300), 20);
    expect(excerpt.length).toBeLessThanOrEqual(20);
    expect(excerpt.endsWith("...")).toBe(true);
  });
});
