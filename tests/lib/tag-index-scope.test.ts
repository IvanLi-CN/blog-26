import { describe, expect, it } from "bun:test";
import { formatTagCounts } from "../../site/lib/format";
import { selectTagPlaybookSections } from "../../site/lib/page-data/tag";
import { getGroupedTags } from "../../site/lib/public-site";
import { trimRouteSnapshot } from "../../site/lib/route-data-utils";
import { rebuildSnapshotTags } from "../../src/lib/snapshot-tags";
import { projectTagsFixture } from "./project-tags-fixture";

describe("public tag index scope", () => {
  it("lists dated content tags in the index and keeps project-only tags routable", () => {
    const snapshot = rebuildSnapshotTags(projectTagsFixture());
    const names = snapshot.tags.summaries.map((tag) => tag.name);
    expect(names).toContain("Harness");
    expect(snapshot.tags.summaries.find((tag) => tag.name === "Harness")?.postCount).toBe(0);
    expect(snapshot.tags.summaries.find((tag) => tag.name === "Harness")?.memoCount).toBe(0);

    const index = trimRouteSnapshot(snapshot, "tags", "/tags/");
    const indexedNames = index?.tags.summaries.map((tag) => tag.name) ?? [];
    expect(indexedNames).toContain("React");
    expect(indexedNames).toContain("MemoOnly");
    expect(indexedNames).not.toContain("Harness");

    const groupedNames = getGroupedTags(snapshot).flatMap((group) =>
      group.items.map((item) => item.name)
    );
    expect(groupedNames).toContain("React");
    expect(groupedNames).not.toContain("Harness");

    const detail = trimRouteSnapshot(snapshot, "tag", "/tags/Harness");
    expect(detail?.tags.summaries.map((tag) => tag.name)).toEqual(["Harness"]);
  });

  it("indexes public topic categories and keeps playbook project tags detail-only", () => {
    const base = projectTagsFixture();
    const snapshot = rebuildSnapshotTags({
      ...base,
      tags: {
        ...base.tags,
        playbook: {
          topics: [{ slug: "topic-one", categories: ["Develop/Rust"] }],
          projects: [{ slug: "alpha", tags: ["Develop/Rust/Embedded"] }],
        },
      },
    });

    const index = trimRouteSnapshot(snapshot, "tags", "/tags/");
    const indexedNames = index?.tags.summaries.map((tag) => tag.name) ?? [];
    expect(indexedNames).toContain("Develop");
    expect(indexedNames).toContain("Develop/Rust");

    const embedded = snapshot.tags.summaries.find((tag) => tag.name === "Develop/Rust/Embedded");
    expect(embedded?.topicCount).toBe(0);
    expect(embedded?.playbookProjectCount).toBe(1);
    expect(indexedNames).not.toContain("Develop/Rust/Embedded");

    const detail = trimRouteSnapshot(snapshot, "tag", "/tags/Develop/Rust/Embedded");
    expect(detail?.tags.summaries.map((tag) => tag.name)).toEqual(["Develop/Rust/Embedded"]);
  });

  it("formats all public tag type counts", () => {
    expect(
      formatTagCounts({
        postCount: 2,
        memoCount: 1,
        topicCount: 3,
        playbookProjectCount: 1,
        projectCount: 4,
      })
    ).toBe("2 篇文章 · 1 条闪念 · 3 个主题 · 1 个项目实践 · 4 个项目");
    expect(
      formatTagCounts({
        postCount: 0,
        memoCount: 0,
        topicCount: 1,
        playbookProjectCount: 0,
        projectCount: 0,
      })
    ).toBe("1 个主题");
  });

  it("selects tag Playbook sections from snapshot declarations with slug fallbacks", () => {
    const base = projectTagsFixture();
    const snapshot = rebuildSnapshotTags({
      ...base,
      tags: {
        ...base.tags,
        playbook: {
          topics: [
            { slug: "delivery", categories: ["Develop/Rust"], title: "可靠交付" },
            { slug: "raw-topic", categories: ["Develop/Rust"] },
          ],
          projects: [
            {
              slug: "sample-project",
              tags: ["Develop/Rust"],
              name: "Sample Project",
            },
            { slug: "raw-project", tags: ["Develop/Rust"] },
          ],
        },
      },
    });

    expect(selectTagPlaybookSections(snapshot, "Develop/Rust")).toEqual({
      playbookTopics: [
        { slug: "delivery", token: "可靠交付" },
        { slug: "raw-topic", token: "raw-topic" },
      ],
      playbookProjects: [
        { slug: "sample-project", name: "Sample Project" },
        { slug: "raw-project", name: "raw-project" },
      ],
    });
  });

  it("groups unconfigured hierarchical tags by their first segment", () => {
    const base = projectTagsFixture();
    const snapshot = rebuildSnapshotTags({
      ...base,
      posts: [
        {
          ...base.posts[0],
          tags: ["React", "Engineering", "Engineering/Architecture"],
        },
      ],
      tags: {
        ...base.tags,
        // 配置命中的标签即便第一段能自动成组，也必须留在配置分组里。
        groups: [
          { key: "frameworks", title: "Frameworks", tags: ["React", "Engineering/Architecture"] },
        ],
      },
    });

    const layout = getGroupedTags(snapshot).map((group) => ({
      key: group.key,
      names: group.items.map((item) => item.name),
    }));

    // 配置分组在前，自动分组居中，Other 始终收尾。
    expect(layout).toEqual([
      { key: "frameworks", names: ["Engineering/Architecture", "React"] },
      // 组内按 lastSegment 排序，与 Other 的现有排序一致。
      { key: "auto:Engineering", names: ["Engineering"] },
      { key: "other", names: ["MemoOnly"] },
    ]);
  });

  it("merges an auto group into a configured group that already uses its title", () => {
    const base = projectTagsFixture();
    const snapshot = rebuildSnapshotTags({
      ...base,
      posts: [{ ...base.posts[0], tags: ["Systems/Linux", "Systems/Kernel"] }],
      tags: {
        ...base.tags,
        groups: [{ key: "ops", title: "Systems", tags: ["Systems/Linux"] }],
      },
    });

    const layout = getGroupedTags(snapshot).map((group) => ({
      key: group.key,
      names: group.items.map((item) => item.name),
    }));

    // 同名只渲染一个分区，裸父段与子标签都落进配置分组。
    expect(layout).toEqual([
      { key: "ops", names: ["Systems/Kernel", "Systems/Linux", "Systems"] },
      { key: "other", names: ["MemoOnly", "React"] },
    ]);
  });
});
