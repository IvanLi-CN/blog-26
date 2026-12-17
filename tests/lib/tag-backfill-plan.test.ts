import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { buildBackupPayload } from "../../src/lib/tag-backfill/apply";
import { type ContentRow, planRow } from "../../src/lib/tag-backfill/plan";

function row(
  overrides: Partial<ContentRow> & Pick<ContentRow, "type" | "body" | "tags">
): ContentRow {
  return {
    id: overrides.slug ?? "row",
    slug: overrides.slug ?? "row",
    title: null,
    excerpt: null,
    metadata: null,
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

    const second = planRow(
      row({ type: "memo", body: first.nextBody, tags: JSON.stringify(first.nextTags) })
    );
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

  it("merges a case-only variant of a parent tag and rewrites its occurrences", () => {
    const plan = planRow(
      row({
        type: "memo",
        body: "把 #tools 与 #tools/develop 分开写",
        tags: '["tools","tools/develop","Tools/CLI"]',
      })
    );

    expect(plan.nextTags).toEqual(["Tools", "Tools/develop", "Tools/CLI"]);
    expect(plan.nextBody).toBe("把 #Tools 与 #Tools/develop 分开写");

    const second = planRow(
      row({
        type: "memo",
        body: plan.nextBody,
        tags: JSON.stringify(plan.nextTags),
      })
    );
    expect(second.nextBody).toBe(plan.nextBody);
    expect(second.nextTags).toEqual(plan.nextTags);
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
  it("parses and rewrites the authored body of a clipping row, not the projection", () => {
    const plan = planRow(
      row({
        type: "memo",
        body: "剪藏摘要里提到 #投影词",
        metadata: JSON.stringify({ clipping: true, content: "真实正文 #Open-Source" }),
        tags: '["Open-Source"]',
      })
    );

    expect(plan.authoredInMetadata).toBe(true);
    expect(plan.nextAuthored).toBe("真实正文 #OpenSource");
    expect(plan.nextTags).toEqual(["OpenSource"]);
    // 投影不能承接改写，否则下一次投影重建会把旧值带回来。
    expect(plan.nextBody).toBe("剪藏摘要里提到 #投影词");
    expect(JSON.parse(plan.nextMetadata ?? "{}").content).toBe("真实正文 #OpenSource");
  });

  it("keeps an article tag that the body only mentions outside tag position", () => {
    const plan = planRow(row({ type: "post", body: "修复见 Issue #2024", tags: '["2024"]' }));

    expect(plan.nextTags).toEqual(["2024"]);
    expect(plan.dropped).toEqual([]);
  });

  it("drops a stored value whose shape cannot be a tag at all", () => {
    const plan = planRow(
      row({ type: "post", body: "正文", tags: '["design-tools-simulation)。TPS2121"]' })
    );

    expect(plan.nextTags).toEqual([]);
    expect(plan.dropped).toEqual([{ tag: "design-tools-simulation)。TPS2121", reason: "shape" }]);
  });

  it("keeps manual tags whose characters the tag system supports", () => {
    const plan = planRow(
      row({ type: "post", body: "正文", tags: '["Café/Roast","Node.js","USB-C PD + PPS","I²C"]' })
    );

    expect(plan.nextTags).toEqual(["Café/Roast", "Node.js", "USB-C PD + PPS", "I²C"]);
    expect(plan.dropped).toEqual([]);
  });

  it("keeps metadata.content in step with the body so a second run changes nothing", () => {
    const metadata = JSON.stringify({ content: "见 #Open-Source" });
    const first = planRow(
      row({ type: "memo", body: "见 #Open-Source", metadata, tags: '["Open-Source"]' })
    );

    expect(first.nextBody).toBe("见 #OpenSource");
    expect(JSON.parse(first.nextMetadata ?? "{}").content).toBe("见 #OpenSource");

    const second = planRow(
      row({
        type: "memo",
        body: first.nextBody,
        metadata: first.nextMetadata,
        tags: JSON.stringify(first.nextTags),
      })
    );

    expect(second.nextBody).toBe(first.nextBody);
    expect(second.nextMetadata).toBe(first.nextMetadata);
    expect(second.nextTags).toEqual(first.nextTags);
  });

  it("snapshots both sides of a synonym migration so the deleted row can be restored", () => {
    const sqlite = new Database(":memory:");
    sqlite.run(
      `CREATE TABLE tags (id TEXT PRIMARY KEY, category_key TEXT, category_title TEXT, icon TEXT,
                          description TEXT, post_count INTEGER, memo_count INTEGER,
                          created_at INTEGER, updated_at INTEGER)`
    );
    sqlite.run(
      `INSERT INTO tags (id, category_key, icon, description, post_count, memo_count, created_at, updated_at)
       VALUES ('Open-Source', 'src-group', 'mdi:source', 'Source description', 7, 9, 1, 1)`
    );

    const payload = buildBackupPayload(
      sqlite,
      [],
      [],
      [{ from: "Open-Source", to: "OpenSource", deleted: true }]
    );

    expect(payload.tagMigrations[0]).toMatchObject({
      from: "Open-Source",
      to: "OpenSource",
      deleted: true,
      fromRow: {
        category_key: "src-group",
        icon: "mdi:source",
        description: "Source description",
        post_count: 7,
        memo_count: 9,
      },
      toRow: null,
    });
    sqlite.close();
  });
});
