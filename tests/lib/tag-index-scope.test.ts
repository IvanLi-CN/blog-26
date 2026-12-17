import { describe, expect, it } from "bun:test";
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
});
