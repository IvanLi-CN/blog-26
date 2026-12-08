import { describe, expect, it } from "bun:test";
import { timelinePreviews } from "../../site/lib/route-data-utils";

type MemoPreviewItem = {
  type: "memo";
  title: string;
  excerpt: string | null;
  content: string | null;
};

describe("timelinePreviews", () => {
  it("strips a plain leading title from a stored memo excerpt", () => {
    const [item] = timelinePreviews<MemoPreviewItem>([
      {
        type: "memo" as const,
        title: "周末复盘",
        excerpt: "周末复盘\n\n本周的重点。",
        content: "# 周末复盘\n\n本周的重点。",
      },
    ]);
    expect(item?.excerpt).toBe("本周的重点。");
  });

  it("preserves code text in a stored memo excerpt", () => {
    const [item] = timelinePreviews<MemoPreviewItem>([
      {
        type: "memo" as const,
        title: "代码",
        excerpt: "const x = a*b*c;",
        content: "正文。",
      },
    ]);
    expect(item?.excerpt).toBe("const x = a*b*c;");
  });
});
