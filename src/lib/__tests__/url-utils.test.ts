import { describe, expect, it } from "bun:test";
import { generateContentUrl, generatePostUrl } from "../url-utils";

describe("generatePostUrl", () => {
  describe("基本功能", () => {
    it("应该使用 frontmatter 中的 slug", () => {
      expect(generatePostUrl({ slug: "hello-world", title: "Hello" })).toBe("/posts/hello-world");
    });

    it("没有 slug 时由标题推导", () => {
      expect(generatePostUrl({ title: "My First Post" })).toBe("/posts/my-first-post");
    });

    it("没有标题时回退到文件名", () => {
      expect(generatePostUrl({}, "blog/fallback-name.md")).toBe("/posts/fallback-name");
    });

    it("两者都缺失时使用 untitled", () => {
      expect(generatePostUrl({})).toBe("/posts/untitled");
    });
  });

  describe("边界情况", () => {
    it("接受 null frontmatter", () => {
      expect(generatePostUrl(null as unknown as Record<string, unknown>)).toBe("/posts/untitled");
    });
  });
});

describe("generateContentUrl", () => {
  it("只为文章生成 URL", () => {
    expect(generateContentUrl("post", { slug: "a-post" })).toBe("/posts/a-post");
  });

  it("拒绝为 Memo 从路径生成 URL", () => {
    // Memo 的地址只来自内容库 slug（ADR 0046）。类型层面已排除该调用，这里固定运行期语义。
    expect(() =>
      generateContentUrl(
        "memo" as unknown as "post",
        "memos/test.md" as unknown as Record<string, unknown>
      )
    ).toThrow(/content library slug/u);
  });
});
