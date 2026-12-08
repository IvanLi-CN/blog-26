import { describe, expect, test } from "bun:test";
import {
  buildMemoExcerpt,
  buildStoredMemoExcerpt,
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

  test("does not let an unmatched HTML tag strip span paragraphs", () => {
    expect(extractTextExcerpt("版本 < 2.0\n\n> 引用内容\n\n结束", 200)).toBe(
      "版本 < 2.0\n\n引用内容\n\n结束"
    );
  });

  test("preserves angle brackets inside inline code", () => {
    expect(extractTextSummary("使用 `Array<string>` 作为返回类型")).toBe(
      "使用 Array<string> 作为返回类型"
    );
  });

  test("preserves email and non-http autolinks", () => {
    expect(extractTextSummary("联系 <dev@example.com> 获取")).toBe("联系 dev@example.com 获取");
    expect(extractTextSummary("<tel:+8613800000000>")).toBe("tel:+8613800000000");
  });

  test("keeps stored code text when the excerpt is already plain", () => {
    expect(buildStoredMemoExcerpt("const x = a*b*c;", null, 200)).toBe("const x = a*b*c;");
    expect(buildStoredMemoExcerpt("# install deps\nsudo apt install -y git", null, 200)).toBe(
      "# install deps\nsudo apt install -y git"
    );
  });

  test("strips a plain leading title from a stored excerpt", () => {
    expect(buildStoredMemoExcerpt("周末复盘\n\n本周的重点。", "周末复盘", 200)).toBe(
      "本周的重点。"
    );
  });

  test("does not strip a different leading heading", () => {
    expect(buildMemoExcerpt("# Other\n\nBody", "Title")).toBe("Other\n\nBody");
  });

  test("cuts a multi-paragraph excerpt at the paragraph break", () => {
    const first = "甲".repeat(120);
    const second = "乙".repeat(120);
    expect(extractTextExcerpt(`${first}\n\n${second}`, 200)).toBe(`${first}...`);
  });

  test("honors very small excerpt caps", () => {
    expect(extractTextExcerpt("abcdef", 3)).toBe("abc");
    expect(extractTextExcerpt("abcdef", 2)).toBe("ab");
  });

  test("derives a title without a truncation marker", () => {
    const title = deriveContentTitle("a".repeat(120));
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("...")).toBe(false);
  });
});
