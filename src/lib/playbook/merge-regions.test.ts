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
        id: "topic:demo|body|4",
        base: "基线正文",
        local: "内容库正文",
        remote: "远端正文",
        baseLine: 4,
        localLine: 4,
        remoteLine: 4,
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
      "topic:demo|body|4",
    ]);
    expect(conflictRegions[0]).toMatchObject({
      local: "title: 内容库标题",
      remote: "title: 远端标题",
      base: "title: 标题",
    });
    expect(conflictRegions[1]).toMatchObject({
      local: "内容库正文",
      remote: "远端正文",
      base: "基线正文",
    });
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

  test("remote deletion keeps local when the editor text is unchanged", () => {
    const baseText = "---\ntitle: 旧标题\n---\n正文\n";
    const localText = "---\ntitle: 新标题\n---\n正文\n";
    const remoteText = "---\n---\n正文\n";
    const item = conflict({
      id: "topic:demo|frontmatter|title",
      target: "frontmatter",
      field: "title",
      section: null,
      base: "旧标题",
      local: "新标题",
      remote: null,
      baseLine: 2,
      localLine: 2,
      remoteLine: null,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("local frontmatter deletion is not dropped", () => {
    const baseText = "---\ntitle: 旧标题\n---\n正文\n";
    const localText = "---\n---\n正文\n";
    const remoteText = "---\ntitle: 新标题\n---\n正文\n";
    const item = conflict({
      id: "topic:demo|frontmatter|title",
      target: "frontmatter",
      field: "title",
      section: null,
      base: "旧标题",
      local: null,
      remote: "新标题",
      baseLine: 2,
      localLine: null,
      remoteLine: 2,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    const region = regions.find((entry) => entry.kind === "conflict");
    expect(region).toMatchObject({ local: "", remote: "title: 新标题" });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("empty-side body deletion does not consume the next line", () => {
    const localText = "---\n---\nA\nC\n";
    const remoteText = "---\n---\nA\nX\nC\n";
    const baseText = "---\n---\nA\nB\nC\n";
    const item = conflict({
      id: "topic:demo|body|2",
      base: "B",
      local: "",
      remote: "X",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(regions.find((entry) => entry.kind === "conflict")).toMatchObject({
      local: "",
      remote: "X",
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("block scalar fields keep blank lines and indentless sequences", () => {
    const baseText = "---\ndescription: |-\n  first\n\n  base\n---\nbody\n";
    const localText = "---\ndescription: |-\n  first\n\n  local\n---\nbody\n";
    const remoteText = "---\ndescription: |-\n  first\n\n  remote\n---\nbody\n";
    const item = conflict({
      id: "topic:demo|frontmatter|description",
      target: "frontmatter",
      field: "description",
      section: null,
      base: "first\n\nbase",
      local: "first\n\nlocal",
      remote: "first\n\nremote",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(regions.find((entry) => entry.kind === "conflict")).toMatchObject({
      local: "description: |-\n  first\n\n  local",
      remote: "description: |-\n  first\n\n  remote",
    });
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");

    const tagsBase = "---\ntags:\n- a\n- b\n---\nbody\n";
    const tagsLocal = "---\ntags:\n- a\n- local\n---\nbody\n";
    const tagsRemote = "---\ntags:\n- a\n- remote\n---\nbody\n";
    const tags = conflict({
      id: "topic:demo|frontmatter|tags",
      target: "frontmatter",
      field: "tags",
      section: null,
      base: "a\nb",
      local: "a\nlocal",
      remote: "a\nremote",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
    });
    const tagRegions = buildPlaybookMergeRegions({
      localText: tagsLocal,
      remoteText: tagsRemote,
      baseText: tagsBase,
      conflicts: [tags],
    });
    expect(tagRegions.find((entry) => entry.kind === "conflict")).toMatchObject({
      local: "tags:\n- a\n- local",
      remote: "tags:\n- a\n- remote",
    });
    expect(derivePlaybookResolutions(tagRegions, tagsRemote).get(tags.id)).toBe("remote");
  });

  test("indented frontmatter delimiter does not shift body conflicts", () => {
    const baseText = "---\ndescription: |\n  ---\n  same\n---\nbody\nold\n";
    const localText = "---\ndescription: |\n  ---\n  same\n---\nbody\nlocal\n";
    const remoteText = "---\ndescription: |\n  ---\n  same\n---\nbody\nremote\n";
    const item = conflict({
      id: "topic:demo|body|2",
      base: "old",
      local: "local",
      remote: "remote",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(regions.find((entry) => entry.kind === "conflict")).toMatchObject({
      local: "local",
      remote: "remote",
    });
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("normalizes CRLF and resolves prefix-related conflicts", () => {
    const baseText = "---\ntitle: 标题\r\n---\r\n正文\r\n";
    const localText = "---\ntitle: Foo\r\n---\r\n正文\r\n";
    const remoteText = "---\ntitle: Foo Bar\r\n---\r\n正文\r\n";
    const item = conflict({
      id: "topic:demo|frontmatter|title",
      target: "frontmatter",
      field: "title",
      section: null,
      base: "标题",
      local: "Foo",
      remote: "Foo Bar",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("preserves binary sides for whole-file conflicts", () => {
    const item = conflict({
      id: "topic:demo|file",
      target: "file",
      base: "base64:AAA=",
      local: "base64:BBB=",
      remote: "base64:CCC=",
    });
    const regions = buildPlaybookMergeRegions({
      localText: null,
      remoteText: null,
      baseText: null,
      conflicts: [item],
    });
    expect(regions[0]).toMatchObject({
      local: "base64:BBB=",
      remote: "base64:CCC=",
      base: "base64:AAA=",
    });
    expect(derivePlaybookResolutions(regions, "base64:CCC=").get(item.id)).toBe("remote");
  });

  test("keeps CRLF body conflicts aligned after frontmatter", () => {
    const baseText = "---\ntitle: 标题\n---\n\n# 标题\n\n基线正文\n".replace(/\n/g, "\r\n");
    const localText = "---\ntitle: 标题\n---\n\n# 标题\n\n内容库正文\n".replace(/\n/g, "\r\n");
    const remoteText = "---\ntitle: 标题\n---\n\n# 标题\n\n远端正文\n".replace(/\n/g, "\r\n");
    const item = conflict({
      id: "topic:demo|body|4",
      base: "基线正文\r",
      local: "内容库正文\r",
      remote: "远端正文\r",
      baseLine: 4,
      localLine: 4,
      remoteLine: 4,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(regions.find((entry) => entry.kind === "conflict")).toMatchObject({
      local: "内容库正文",
      remote: "远端正文",
      base: "基线正文",
    });
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("does not infer a non-empty side from matching stable text", () => {
    const baseText = "---\ntitle: 标题\n---\n\nA\nB\nC\n";
    const localText = "---\ntitle: 标题\n---\n\nA\nC\n";
    const remoteText = "---\ntitle: 标题\n---\n\nA\nC\nC\n";
    const localDeletion = conflict({
      id: "topic:demo|body|3",
      base: "B",
      local: "",
      remote: "C",
      baseLine: 3,
      localLine: 3,
      remoteLine: 3,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [localDeletion],
    });
    expect(derivePlaybookResolutions(regions, localText).get(localDeletion.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(localDeletion.id)).toBe("remote");

    const remoteDeletion = conflict({
      id: "topic:demo|body|3",
      base: "B",
      local: "C",
      remote: "",
      baseLine: 3,
      localLine: 3,
      remoteLine: 3,
    });
    const reverseRegions = buildPlaybookMergeRegions({
      localText: remoteText,
      remoteText: localText,
      baseText,
      conflicts: [remoteDeletion],
    });
    expect(derivePlaybookResolutions(reverseRegions, remoteText).get(remoteDeletion.id)).toBe(
      "local"
    );
    expect(derivePlaybookResolutions(reverseRegions, localText).get(remoteDeletion.id)).toBe(
      "remote"
    );
  });

  test("resolves consecutive zero-width local conflicts from remote text", () => {
    const baseText = "---\ntitle: 标题\n---\n\nA\nB\nD\nC\n";
    const localText = "---\ntitle: 标题\n---\n\nA\nC\n";
    const remoteText = "---\ntitle: 标题\n---\n\nA\nX\nY\nC\n";
    const conflicts = [
      conflict({
        id: "topic:demo|body|3",
        base: "B",
        local: "",
        remote: "X",
        baseLine: 3,
        localLine: 3,
        remoteLine: 3,
      }),
      conflict({
        id: "topic:demo|body|4",
        base: "D",
        local: "",
        remote: "Y",
        baseLine: 4,
        localLine: 3,
        remoteLine: 4,
      }),
    ];
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts,
    });
    const choices = derivePlaybookResolutions(regions, remoteText);
    expect(choices.get(conflicts[0].id)).toBe("remote");
    expect(choices.get(conflicts[1].id)).toBe("remote");
  });
});
