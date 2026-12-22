import { describe, expect, it } from "bun:test";
import {
  isInlineTagName,
  mergeAuthoredTags,
  parseContentTags,
  removeInlineTags,
} from "../tag-parser";

describe("tag-parser", () => {
  it("should extract hierarchical tags with positions", () => {
    const content = `标题\n\n讨论 #编程/Git 与 #学习/算法\n第二行包含 #工具/CLI 标签`;
    const result = parseContentTags(content);

    expect(result.tags).toHaveLength(3);

    const programming = result.tags.find((tag) => tag.name === "编程/Git");
    expect(programming).toBeDefined();
    expect(programming?.position).toMatchObject({ line: 3, column: 4, length: 7 });

    const learning = result.tags.find((tag) => tag.name === "学习/算法");
    expect(learning).toBeDefined();
    expect(learning?.position.line).toBe(3);
    expect(learning?.position.column).toBeGreaterThan(4);

    const tooling = result.tags.find((tag) => tag.name === "工具/CLI");
    expect(tooling).toBeDefined();
    expect(tooling?.position).toMatchObject({ line: 4, column: 7 });

    expect(result.cleanedContent).toBe(`标题\n\n讨论 与\n第二行包含 标签`);
  });

  it("should ignore URL hash fragments", () => {
    const content = "查看 https://example.com#section 并记录 #笔记";
    const result = parseContentTags(content);

    expect(result.tags.map((tag) => tag.name)).toEqual(["笔记"]);
  });

  it("should pair inline code by run length, not by the nearest backtick", () => {
    const content = "宏 `` `#include` #define `` 都用井号开头，真正的标签是 #笔记";
    const result = parseContentTags(content);

    expect(result.tags.map((tag) => tag.name)).toEqual(["笔记"]);
    expect(result.cleanedContent).toContain("#include");
  });

  it("should keep a quoted fence inside a plain fence from ending the block", () => {
    const content = [
      "```md",
      "> ```",
      "#quoted 是示例内容",
      "```",
      "",
      "示例外面的 #笔记 才是标签",
    ].join("\n");
    const result = parseContentTags(content);

    expect(result.tags.map((tag) => tag.name)).toEqual(["笔记"]);
  });

  it("should ignore hashtags inside fenced and inline code", () => {
    const content = [
      "```sh",
      "#nvm start",
      "#0 输出流",
      "```",
      "",
      "行内 `#安装` 是示例，真正的标签是 #笔记",
    ].join("\n");
    const result = parseContentTags(content);

    expect(result.tags.map((tag) => tag.name)).toEqual(["笔记"]);
  });

  it("should ignore fences that hang off a blockquote or a list item", () => {
    const content = [
      "> ```sh",
      "> #nvm install 20",
      "> ```",
      "- ```sh",
      "  #echo 输出",
      "  ```",
      "",
      "引用里贴的脚本不是标签，真正的标签是 #笔记",
    ].join("\n");
    const result = parseContentTags(content);

    expect(result.tags.map((tag) => tag.name)).toEqual(["笔记"]);
  });

  it("should keep a longer fence closed by its own marker, not by a nested example", () => {
    const content = [
      "````md",
      "```",
      "#install 示例",
      "```",
      "````",
      "",
      "示例外面的 #笔记 才是标签",
    ].join("\n");
    const result = parseContentTags(content);

    expect(result.tags.map((tag) => tag.name)).toEqual(["笔记"]);
  });

  it("should mask inline code wrapped in double backticks", () => {
    const content = "用 ``#双反引号`` 包住的反引号代码，真正的标签是 #笔记";
    const result = parseContentTags(content);

    expect(result.tags.map((tag) => tag.name)).toEqual(["笔记"]);
    expect(result.cleanedContent).toContain("#双反引号");
  });

  it("should reject numeric, hex color and identifier-attached hash fragments", () => {
    const content = [
      "Issue #2219 已修复，ffmpeg 输出 vost#0:0",
      'const palette = { green: "#00ff00" }',
      "工具 Tools#CLI 与路径 src/lib#片段 都不是标签",
      "真正的标签：#笔记 #硬件/USB",
    ].join("\n");
    const result = parseContentTags(content);

    expect(result.tags.map((tag) => tag.name)).toEqual(["笔记", "硬件/USB"]);
  });

  it("validates inline tag names with the same grammar as the parser", () => {
    expect(isInlineTagName("Develop/Rust")).toBe(true);
    expect(isInlineTagName("USB-C")).toBe(true);
    expect(isInlineTagName("Develop/Package/crates.io")).toBe(false);
    expect(isInlineTagName("USB-C PD + PPS")).toBe(false);
    expect(isInlineTagName("2026")).toBe(false);
    expect(isInlineTagName("#Legacy")).toBe(false);
  });

  it("should remove leading tag-only lines", () => {
    const content = `#标签/演示\n\n实际内容开始`;
    const cleaned = removeInlineTags(content);
    expect(cleaned).toBe("实际内容开始");
  });

  it("should not leave stray backslash when line starts with escaped tag", () => {
    const content = `Environment=LEGO_DISABLE_CNAME_SUPPORT=true\n\n\\#HomeLab #Software/Traefik #DevOps/Edgeone #DevOps/DNSPOD`;
    const result = parseContentTags(content);

    // 标签应当被正常解析
    expect(result.tags.map((t) => t.name)).toEqual([
      "HomeLab",
      "Software/Traefik",
      "DevOps/Edgeone",
      "DevOps/DNSPOD",
    ]);

    // 清理后的正文不应残留单独的 "\" 行
    expect(result.cleanedContent).toBe("Environment=LEGO_DISABLE_CNAME_SUPPORT=true");
  });
});

describe("mergeAuthoredTags", () => {
  it("keeps explicit tags and adds inline ones", () => {
    expect(mergeAuthoredTags(["显式"], "正文带 #内联 与 #显式")).toEqual(["显式", "内联"]);
  });

  it("ignores code regions and non-tag hashes like the read path does", () => {
    const body = ["```sh", "#nvm install", "```", "", "Issue #2219 与 `#00ff00`"].join("\n");
    expect(mergeAuthoredTags([], body)).toEqual([]);
  });

  it("drops a tag once the body no longer carries it", () => {
    const previous = "想法 #旧标签 #保留标签";
    expect(mergeAuthoredTags(["旧标签", "保留标签"], "想法 #保留标签", previous)).toEqual([
      "保留标签",
    ]);
  });

  it("keeps manual tags the body never mentioned", () => {
    expect(mergeAuthoredTags(["手工"], "想法 #内联", "旧想法")).toEqual(["手工", "内联"]);
  });
});
