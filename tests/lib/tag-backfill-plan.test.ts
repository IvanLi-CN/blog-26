import { describe, expect, it } from "bun:test";
import { type ContentRow, planRow } from "../../scripts/backfill-content-tags";

function row(
  overrides: Partial<ContentRow> & Pick<ContentRow, "type" | "body" | "tags">
): ContentRow {
  return {
    id: overrides.slug ?? "row",
    slug: overrides.slug ?? "row",
    title: null,
    excerpt: null,
    archived_at: null,
    content_hash: "",
    last_modified: null,
    public: 1,
    draft: 0,
    ...overrides,
  };
}

describe("backfill planner", () => {
  it("keeps a manual tag that only appears as part of a longer inline tag", () => {
    const plan = planRow(
      row({ type: "memo", body: "我用了 #foobar 工具", tags: '["foo","foobar"]' })
    );

    expect(plan.nextTags).toEqual(["foo", "foobar"]);
    expect(plan.dropped).toEqual([]);
  });

  it("keeps a post tag whose only mention is a longer inline tag in the body", () => {
    const plan = planRow(row({ type: "post", body: "见 #Tools/CLI 文档", tags: '["Tools"]' }));

    expect(plan.nextTags).toEqual(["Tools"]);
  });

  it("drops a stored value that only appears inside a URL hash fragment", () => {
    const plan = planRow(
      row({
        type: "memo",
        body: "参考 [文档](https://example.com/x#release-notes) 与 #笔记",
        tags: '["release-notes","笔记"]',
      })
    );

    expect(plan.nextTags).toEqual(["笔记"]);
    expect(plan.dropped).toEqual([{ tag: "release-notes", reason: "boundary" }]);
  });

  it("drops a numeric value only when the body actually carries it as a tag", () => {
    const unmentioned = planRow(row({ type: "memo", body: "2024 年复盘", tags: '["2024"]' }));
    const mentioned = planRow(row({ type: "memo", body: "Issue #2024 已修", tags: '["2024"]' }));

    expect(unmentioned.nextTags).toEqual(["2024"]);
    expect(mentioned.nextTags).toEqual([]);
    expect(mentioned.dropped).toEqual([{ tag: "2024", reason: "numeric" }]);
  });

  it("rewrites every synonym occurrence in a memo body so a second run is a no-op", () => {
    const first = planRow(
      row({
        type: "memo",
        body: "两个 #Open-Source 与 #Open-Source 都在这里",
        tags: '["Open-Source"]',
      })
    );

    expect(first.nextTags).toEqual(["OpenSource"]);
    expect(first.nextBody).toBe("两个 #OpenSource 与 #OpenSource 都在这里");

    const second = planRow({
      ...row({ type: "memo" }),
      body: first.nextBody,
      tags: JSON.stringify(first.nextTags),
    });
    expect(second.nextTags).toEqual(["OpenSource"]);
    expect(second.nextBody).toBe(first.nextBody);
  });

  it("collapses two synonyms that map to the same target", () => {
    const plan = planRow(
      row({
        type: "memo",
        body: "#Open-Source 与 #OpenSource",
        tags: '["Open-Source","OpenSource"]',
      })
    );

    expect(plan.nextTags).toEqual(["OpenSource"]);
  });

  it("leaves post bodies untouched and never derives post tags from the body", () => {
    const plan = planRow(row({ type: "post", body: "正文 #正文标签", tags: "[]" }));

    expect(plan.nextBody).toBe("正文 #正文标签");
    expect(plan.nextTags).toEqual([]);
    expect(plan.filled).toEqual([]);
  });

  it("keeps a stored value that sits inside a fenced block on an unpublished row", () => {
    const plan = planRow(
      row({
        type: "memo",
        public: 0,
        body: "说明\n\n```\n#React\n```\n",
        tags: '["React"]',
      })
    );

    expect(plan.nextTags).toEqual(["React"]);
  });
});
