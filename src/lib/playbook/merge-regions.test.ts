import { describe, expect, test } from "bun:test";
import type { PlaybookMergeConflict } from "./merge";
import { buildPlaybookMergeRegions, derivePlaybookResolutions } from "./merge-regions";

function conflict(overrides: Partial<PlaybookMergeConflict>): PlaybookMergeConflict {
  return {
    id: "topic:demo|body||1",
    key: "topic:demo",
    kind: "topic",
    slug: "demo",
    path: "skills/style-playbook/references/topics/demo/TOPIC.md",
    target: "body",
    field: null,
    section: "标题",
    base: null,
    remote: null,
    local: null,
    baseLine: null,
    remoteLine: null,
    localLine: null,
    ...overrides,
  };
}

describe("playbook merge regions", () => {
  test("builds frontmatter and body regions and derives choices from editor text", () => {
    const baseText = "---\ntitle: 标题\n---\n\n# 标题\n\n基线正文\n";
    const localText = "---\ntitle: 内容库标题\n---\n\n# 标题\n\n内容库正文\n";
    const remoteText = "---\ntitle: 远端标题\n---\n\n# 标题\n\n远端正文\n";
    const conflicts = [
      conflict({
        id: "topic:demo|frontmatter|title",
        target: "frontmatter",
        field: "title",
        section: null,
        base: "标题",
        local: "内容库标题",
        remote: "远端标题",
        baseLine: 2,
        localLine: 2,
        remoteLine: 2,
      }),
      conflict({
        id: "topic:demo|body|3",
        base: "基线正文",
        local: "内容库正文",
        remote: "远端正文",
        baseLine: 3,
        localLine: 3,
        remoteLine: 3,
      }),
    ];

    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts,
    });
    const conflictRegions = regions.filter((region) => region.kind === "conflict");
    expect(conflictRegions.map((region) => region.conflictId)).toEqual([
      "topic:demo|frontmatter|title",
      "topic:demo|body|3",
    ]);
    expect(derivePlaybookResolutions(regions, localText).get(conflicts[0].id)).toBe("local");
    expect(derivePlaybookResolutions(regions, localText).get(conflicts[1].id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(conflicts[0].id)).toBe("remote");
    expect(derivePlaybookResolutions(regions, remoteText).get(conflicts[1].id)).toBe("remote");
  });

  test("treats a whole-file conflict as one conflict region", () => {
    const conflictItem = conflict({
      id: "topic:demo|deleted",
      target: "file",
      base: "旧内容",
      local: "内容库内容",
      remote: null,
    });
    const regions = buildPlaybookMergeRegions({
      localText: "内容库内容",
      remoteText: null,
      baseText: "旧内容",
      conflicts: [conflictItem],
    });
    expect(regions).toHaveLength(1);
    expect(regions[0]).toMatchObject({
      kind: "conflict",
      conflictId: conflictItem.id,
      local: "内容库内容",
      remote: "",
      base: "旧内容",
    });
  });
});
