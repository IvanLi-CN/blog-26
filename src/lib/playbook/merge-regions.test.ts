import { describe, expect, test } from "bun:test";
import type { PlaybookMergeConflict } from "./merge";
import {
  adjustPlaybookJsonInsert,
  buildPlaybookMergeRegions,
  derivePlaybookResolutions,
} from "./merge-regions";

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

function jsonFieldLine(text: string, field: string) {
  return text.split("\n").findIndex((line) => line.includes(`"${field}":`)) + 1;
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
    expect(region).toMatchObject({ local: "", remote: "title: 新标题\n" });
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
      remote: "X\n",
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

  test("keeps trailing blank lines for keep-chomping block scalars", () => {
    const baseText = "---\ntitle: T\nnotes: |+\n  line\n\n---\nBody\n";
    const localText = "---\ntitle: T\nnotes: |+\n  line\n\n---\nBody\n";
    const remoteText = "---\ntitle: T\nnotes: |+\n  line\n\n\n---\nBody\n";
    const item = conflict({
      id: "topic:demo|frontmatter|notes",
      target: "frontmatter",
      field: "notes",
      section: null,
      base: "line",
      local: "line",
      remote: "line",
      baseLine: 3,
      localLine: 3,
      remoteLine: 3,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    const region = regions.find((entry) => entry.kind === "conflict");
    expect(region).toMatchObject({
      local: "notes: |+\n  line\n",
      remote: "notes: |+\n  line\n\n",
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("requires the edited JSON value to match canonically equal sides", () => {
    const region = {
      kind: "conflict" as const,
      conflictId: "project:demo|stack",
      base: '  "stack": { "a": 1, "b": 2 },',
      local: '  "stack": { "a": 1, "b": 2 },',
      remote: '  "stack": { "b": 2, "a": 1 },',
      field: "stack",
      format: "json" as const,
    };
    const regions = [
      { kind: "stable" as const, text: "{\n" },
      region,
      { kind: "stable" as const, text: '\n  "other": true\n}\n' },
    ];
    expect(
      derivePlaybookResolutions(
        regions,
        '{\n  "stack": { "a": 1, "b": 2 },\n  "other": true\n}\n'
      ).get(region.conflictId)
    ).toBe("local");
    expect(
      derivePlaybookResolutions(
        regions,
        '{\n  "stack": { "a": 1, "b": 3 },\n  "other": true\n}\n'
      ).get(region.conflictId)
    ).toBeUndefined();
    expect(
      derivePlaybookResolutions(regions, '{\n  "other": true\n}\n').get(region.conflictId)
    ).toBeUndefined();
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

  test("resolves local frontmatter deletion of non-last and last fields from remote text", () => {
    const baseText = "---\ntitle: 旧标题\ndescription: D\n---\n正文\n";
    const localText = "---\ndescription: D\n---\n正文\n";
    const remoteText = "---\ntitle: 新标题\ndescription: D\n---\n正文\n";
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
    expect(regions.find((region) => region.kind === "conflict")).toMatchObject({
      local: "",
      remote: "title: 新标题\n",
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");

    const lastBase = "---\ntitle: T\ndescription: 旧描述\n---\n正文\n";
    const lastLocal = "---\ntitle: T\n---\n正文\n";
    const lastRemote = "---\ntitle: T\ndescription: 新描述\n---\n正文\n";
    const lastConflict = conflict({
      id: "topic:demo|frontmatter|description",
      target: "frontmatter",
      field: "description",
      section: null,
      base: "旧描述",
      local: null,
      remote: "新描述",
      baseLine: 3,
      localLine: null,
      remoteLine: 3,
    });
    const lastRegions = buildPlaybookMergeRegions({
      localText: lastLocal,
      remoteText: lastRemote,
      baseText: lastBase,
      conflicts: [lastConflict],
    });
    expect(derivePlaybookResolutions(lastRegions, lastLocal).get(lastConflict.id)).toBe("local");
    expect(derivePlaybookResolutions(lastRegions, lastRemote).get(lastConflict.id)).toBe("remote");
  });

  test("builds JSON record field spans without swallowing sibling fields", () => {
    const jsonPath = "skills/style-playbook/references/data/projects/demo.json";
    const make = (framework: string, description: string) =>
      `${JSON.stringify(
        {
          slug: "demo",
          project: "Demo",
          description,
          stack: { framework },
          insights: { tags: ["demo"] },
        },
        null,
        2
      )}\n`;
    const baseText = make("Astro", "Base");
    const localText = make("Next", "Local");
    const remoteText = make("Vue", "Remote");
    const stackConflict = conflict({
      id: "project:demo|stack",
      path: jsonPath,
      target: "frontmatter",
      field: "stack",
      section: null,
      base: JSON.stringify({ framework: "Astro" }, null, 2),
      local: JSON.stringify({ framework: "Next" }, null, 2),
      remote: JSON.stringify({ framework: "Vue" }, null, 2),
      baseLine: jsonFieldLine(baseText, "stack"),
      localLine: jsonFieldLine(localText, "stack"),
      remoteLine: jsonFieldLine(remoteText, "stack"),
    });
    const descriptionConflict = conflict({
      id: "project:demo|description",
      path: jsonPath,
      target: "frontmatter",
      field: "description",
      section: null,
      base: "Base",
      local: "Local",
      remote: "Remote",
      baseLine: jsonFieldLine(baseText, "description"),
      localLine: jsonFieldLine(localText, "description"),
      remoteLine: jsonFieldLine(remoteText, "description"),
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [stackConflict, descriptionConflict],
    });
    const stackRegion = regions.find(
      (region) => region.kind === "conflict" && region.conflictId === stackConflict.id
    );
    expect(stackRegion).toMatchObject({ field: "stack", format: "json" });
    if (stackRegion?.kind !== "conflict") throw new Error("stack region missing");
    expect(stackRegion.local).toBe('  "stack": {\n    "framework": "Next"\n  },');
    expect(derivePlaybookResolutions(regions, localText).get(stackConflict.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(stackConflict.id)).toBe("remote");
    expect(derivePlaybookResolutions(regions, remoteText).get(descriptionConflict.id)).toBe(
      "remote"
    );
  });

  test("resolves a deleted JSON record field from the remote text", () => {
    const jsonPath = "skills/style-playbook/references/data/projects/demo.json";
    const make = (description?: string) =>
      `${JSON.stringify(
        {
          slug: "demo",
          project: "Demo",
          ...(description === undefined ? {} : { description }),
          source: "https://example.com/demo",
        },
        null,
        2
      )}\n`;
    const baseText = make("Base");
    const localText = make();
    const remoteText = make("Remote");
    const item = conflict({
      id: "project:demo|description",
      path: jsonPath,
      target: "frontmatter",
      field: "description",
      section: null,
      base: "Base",
      local: null,
      remote: "Remote",
      baseLine: jsonFieldLine(baseText, "description"),
      localLine: null,
      remoteLine: jsonFieldLine(remoteText, "description"),
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(regions.find((region) => region.kind === "conflict")).toMatchObject({
      local: "",
      remote: '  "description": "Remote",\n',
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("normalizes CRLF and BOM text in regions for editor matching", () => {
    const prefix = "\uFEFF";
    const baseText = `${prefix}---\r\n---\r\nA\r\nB\r\nC\r\n`;
    const localText = `${prefix}---\r\n---\r\nA\r\nC\r\n`;
    const remoteText = `${prefix}---\r\n---\r\nA\r\nX\r\nC\r\n`;
    const item = conflict({
      id: "topic:demo|body|2",
      base: "B",
      local: "",
      remote: "X",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
      baseLineCount: 1,
      localLineCount: 0,
      remoteLineCount: 1,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    const render = (side: "local" | "remote") =>
      regions.map((region) => (region.kind === "stable" ? region.text : region[side])).join("");
    const normalized = (text: string) => text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
    expect(render("local")).toBe(normalized(localText));
    expect(render("remote")).toBe(normalized(remoteText));
    expect(regions.find((region) => region.kind === "conflict")).toMatchObject({
      local: "",
      remote: "X\n",
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("distinguishes blank body conflict lines from deletion", () => {
    const baseText = "---\n---\nA\nB\nC\n";
    const localText = "---\n---\nA\n\nC\n";
    const remoteText = "---\n---\nA\nX\nC\n";
    const item = conflict({
      id: "topic:demo|body|2",
      base: "B",
      local: "",
      remote: "X",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
      baseLineCount: 1,
      localLineCount: 1,
      remoteLineCount: 1,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(regions.find((region) => region.kind === "conflict")).toMatchObject({
      local: "\n",
      remote: "X\n",
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");

    const deletion = conflict({
      id: "topic:demo|body|2",
      base: "B",
      local: "",
      remote: "",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
      baseLineCount: 1,
      localLineCount: 1,
      remoteLineCount: 0,
    });
    const deletedRemoteText = "---\n---\nA\nC\n";
    const deletionRegions = buildPlaybookMergeRegions({
      localText,
      remoteText: deletedRemoteText,
      baseText,
      conflicts: [deletion],
    });
    expect(deletionRegions.find((region) => region.kind === "conflict")).toMatchObject({
      local: "\n",
      remote: "",
    });
    expect(derivePlaybookResolutions(deletionRegions, localText).get(deletion.id)).toBe("local");
    expect(derivePlaybookResolutions(deletionRegions, deletedRemoteText).get(deletion.id)).toBe(
      "remote"
    );
  });

  test("adjusts JSON field commas for replacement and insertion", () => {
    const jsonPath = "skills/style-playbook/references/data/projects/demo.json";
    const make = (value: Record<string, unknown>) => `${JSON.stringify(value, null, 2)}\n`;
    const baseText = make({ slug: "demo", description: "Base" });
    const localLast = make({ slug: "demo", description: "Local" });
    const remoteNonLast = make({
      slug: "demo",
      description: "Remote",
      source: "https://example.com/demo",
    });
    const lastConflict = conflict({
      id: "project:demo|description",
      path: jsonPath,
      target: "frontmatter",
      field: "description",
      section: null,
      base: "Base",
      local: "Local",
      remote: "Remote",
      baseLine: jsonFieldLine(baseText, "description"),
      localLine: jsonFieldLine(localLast, "description"),
      remoteLine: jsonFieldLine(remoteNonLast, "description"),
    });
    const lastRegions = buildPlaybookMergeRegions({
      localText: localLast,
      remoteText: remoteNonLast,
      baseText,
      conflicts: [lastConflict],
    });
    const lastRegion = lastRegions.find(
      (region) => region.kind === "conflict" && region.conflictId === lastConflict.id
    );
    if (lastRegion?.kind !== "conflict") throw new Error("last JSON region missing");
    const lastFrom = localLast.indexOf(lastRegion.local);
    const adjustedLast = adjustPlaybookJsonInsert({
      text: localLast,
      from: lastFrom,
      to: lastFrom + lastRegion.local.length,
      value: lastRegion.remote,
      region: lastRegion,
    });
    expect(
      JSON.parse(
        localLast.slice(0, lastFrom) +
          adjustedLast +
          localLast.slice(lastFrom + lastRegion.local.length)
      )
    ).toMatchObject({ description: "Remote" });

    const localNonLast = make({
      slug: "demo",
      description: "Local",
      source: "https://example.com/demo",
    });
    const remoteLast = make({ slug: "demo", description: "Remote" });
    const baseNonLast = make({
      slug: "demo",
      description: "Base",
      source: "https://example.com/demo",
    });
    const nonLastConflict = conflict({
      ...lastConflict,
      baseLine: jsonFieldLine(baseNonLast, "description"),
      localLine: jsonFieldLine(localNonLast, "description"),
      remoteLine: jsonFieldLine(remoteLast, "description"),
    });
    const nonLastRegions = buildPlaybookMergeRegions({
      localText: localNonLast,
      remoteText: remoteLast,
      baseText: baseNonLast,
      conflicts: [nonLastConflict],
    });
    const nonLastRegion = nonLastRegions.find(
      (region) => region.kind === "conflict" && region.conflictId === nonLastConflict.id
    );
    if (nonLastRegion?.kind !== "conflict") throw new Error("non-last JSON region missing");
    const nonLastFrom = localNonLast.indexOf(nonLastRegion.local);
    const adjustedNonLast = adjustPlaybookJsonInsert({
      text: localNonLast,
      from: nonLastFrom,
      to: nonLastFrom + nonLastRegion.local.length,
      value: nonLastRegion.remote,
      region: nonLastRegion,
    });
    expect(
      JSON.parse(
        localNonLast.slice(0, nonLastFrom) +
          adjustedNonLast +
          localNonLast.slice(nonLastFrom + nonLastRegion.local.length)
      )
    ).toMatchObject({ description: "Remote" });

    const insertLocal = make({ slug: "demo", project: "Demo" });
    const insertRemote = make({ slug: "demo", project: "Demo", description: "Remote" });
    const insertConflict = conflict({
      ...lastConflict,
      base: null,
      local: null,
      remote: "Remote",
      baseLine: null,
      localLine: null,
      remoteLine: jsonFieldLine(insertRemote, "description"),
    });
    const insertRegions = buildPlaybookMergeRegions({
      localText: insertLocal,
      remoteText: insertRemote,
      baseText: insertLocal,
      conflicts: [insertConflict],
    });
    const insertRegion = insertRegions.find(
      (region) => region.kind === "conflict" && region.conflictId === insertConflict.id
    );
    if (insertRegion?.kind !== "conflict") throw new Error("insert JSON region missing");
    const closingLine = insertLocal.lastIndexOf("\n}") + 1;
    const adjustedInsert = adjustPlaybookJsonInsert({
      text: insertLocal,
      from: closingLine,
      to: closingLine,
      value: insertRegion.remote,
      region: insertRegion,
    });
    expect(
      JSON.parse(
        insertLocal.slice(0, closingLine) + adjustedInsert + insertLocal.slice(closingLine)
      )
    ).toMatchObject({ description: "Remote", project: "Demo" });
  });

  test("anchors deleted JSON fields only at top-level properties", () => {
    const jsonPath = "skills/style-playbook/references/data/projects/demo.json";
    const make = (value: Record<string, unknown>) => `${JSON.stringify(value, null, 2)}\n`;
    const baseText = make({
      slug: "demo",
      description: "Base",
      source: "https://example.com/demo",
    });
    const localText = make({
      slug: "demo",
      extra: { source: "nested" },
      source: "https://example.com/demo",
    });
    const remoteText = make({
      slug: "demo",
      description: "Remote",
      source: "https://example.com/demo",
    });
    const item = conflict({
      id: "project:demo|description",
      path: jsonPath,
      target: "frontmatter",
      field: "description",
      section: null,
      base: "Base",
      local: null,
      remote: "Remote",
      baseLine: jsonFieldLine(baseText, "description"),
      localLine: null,
      remoteLine: jsonFieldLine(remoteText, "description"),
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    const rendered = regions
      .map((region) => (region.kind === "stable" ? region.text : region.remote))
      .join("");
    const parsed = JSON.parse(rendered) as Record<string, unknown>;
    expect(parsed.description).toBe("Remote");
    expect(parsed.extra).toEqual({ source: "nested" });
  });

  test("anchors deleted frontmatter fields at top-level keys only", () => {
    const baseText = "---\ntitle: Base\ncover: BaseCover\ntags:\n  - a\n---\nBody\n";
    const localText = "---\ntitle: Local\nmeta:\n  tags: nested\ntags:\n  - a\n---\nBody\n";
    const remoteText = "---\ntitle: Remote\ncover: RemoteCover\ntags:\n  - a\n---\nBody\n";
    const item = conflict({
      id: "topic:demo|frontmatter|cover",
      target: "frontmatter",
      field: "cover",
      section: null,
      base: "BaseCover",
      local: null,
      remote: "RemoteCover",
      baseLine: 3,
      localLine: null,
      remoteLine: 3,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    const rendered = regions
      .map((region) => (region.kind === "stable" ? region.text : region.remote))
      .join("");
    expect(rendered).toContain("meta:\n  tags: nested\ncover: RemoteCover\ntags:\n  - a");
  });

  test("anchors deleted BOM JSON fields before the next surviving field", () => {
    const prefix = "\uFEFF";
    const make = (value: Record<string, unknown>) => `${prefix}${JSON.stringify(value, null, 2)}\n`;
    const baseText = make({
      slug: "demo",
      description: "Base",
      source: "https://example.com/demo",
    });
    const localText = make({ slug: "demo", source: "https://example.com/demo" });
    const remoteText = make({
      slug: "demo",
      description: "Remote",
      source: "https://example.com/demo",
    });
    const item = conflict({
      id: "project:demo|description",
      path: "skills/style-playbook/references/data/projects/demo.json",
      target: "frontmatter",
      field: "description",
      section: null,
      base: "Base",
      local: null,
      remote: "Remote",
      baseLine: 3,
      localLine: null,
      remoteLine: 3,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    const rendered = regions
      .map((region) => (region.kind === "stable" ? region.text : region.remote))
      .join("");
    expect(rendered.indexOf('"description"')).toBeLessThan(rendered.indexOf('"source"'));
    expect(JSON.parse(rendered)).toMatchObject({
      description: "Remote",
      source: "https://example.com/demo",
    });
  });

  test("does not add a comma when a JSON conflict deletes a field", () => {
    const region = {
      kind: "conflict" as const,
      conflictId: "project:demo|description",
      base: '  "description": "Base",',
      local: '  "description": "Local",',
      remote: "",
      field: "description",
      format: "json" as const,
    };
    expect(
      adjustPlaybookJsonInsert({
        text: '{\n  "description": "Local",\n  "source": "x"\n}\n',
        from: 4,
        to: 4,
        value: "",
        region,
      })
    ).toBe("");
  });

  test("does not default hybrid conflict text to local", () => {
    const baseText = "---\n---\nA\nB\nC\n";
    const localText = "---\n---\nA\nL\nC\n";
    const remoteText = "---\n---\nA\nR\nC\n";
    const item = conflict({
      id: "topic:demo|body|2",
      base: "B",
      local: "L",
      remote: "R",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
      baseLineCount: 1,
      localLineCount: 1,
      remoteLineCount: 1,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
    expect(
      derivePlaybookResolutions(regions, "---\n---\nA\nHYBRID\nC\n").get(item.id)
    ).toBeUndefined();
    expect(derivePlaybookResolutions(regions, "---\n---\nA\nHYBRID").get(item.id)).toBeUndefined();
  });

  test("does not treat adjacent conflicts as matching stable context", () => {
    const baseText = "---\ntitle: Base\ndescription: BaseDesc\nowner: Owner\n---\nBody\n";
    const localText = "---\nowner: Owner\n---\nBody\n";
    const remoteText =
      "---\ntitle: RemoteTitle\ndescription: RemoteDesc\nowner: Owner\n---\nBody\n";
    const conflicts = [
      conflict({
        id: "topic:demo|frontmatter|title",
        target: "frontmatter",
        field: "title",
        section: null,
        base: "Base",
        local: null,
        remote: "RemoteTitle",
        baseLine: 2,
        remoteLine: 2,
        localLine: null,
      }),
      conflict({
        id: "topic:demo|frontmatter|description",
        target: "frontmatter",
        field: "description",
        section: null,
        base: "BaseDesc",
        local: null,
        remote: "RemoteDesc",
        baseLine: 3,
        remoteLine: 3,
        localLine: null,
      }),
    ];
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts,
    });
    expect(derivePlaybookResolutions(regions, localText).get(conflicts[0].id)).toBe("local");
    expect(derivePlaybookResolutions(regions, localText).get(conflicts[1].id)).toBe("local");
    const hybrid = "---\nHYBRID\nowner: Owner\n---\nBody\n";
    expect(derivePlaybookResolutions(regions, hybrid).get(conflicts[0].id)).toBeUndefined();
    expect(derivePlaybookResolutions(regions, hybrid).get(conflicts[1].id)).toBeUndefined();
  });

  test("orders zero-width local deletions before same-line conflicts", () => {
    const baseText = "---\ntitle: Base\ndescription: BaseDesc\n---\nBody\n";
    const localText = "---\ndescription: LocalDesc\n---\nBody\n";
    const remoteText = "---\ntitle: RemoteTitle\ndescription: RemoteDesc\n---\nBody\n";
    const conflicts = [
      conflict({
        id: "topic:demo|frontmatter|description",
        target: "frontmatter",
        field: "description",
        section: null,
        base: "BaseDesc",
        local: "LocalDesc",
        remote: "RemoteDesc",
        baseLine: 3,
        remoteLine: 3,
        localLine: 2,
      }),
      conflict({
        id: "topic:demo|frontmatter|title",
        target: "frontmatter",
        field: "title",
        section: null,
        base: "Base",
        local: null,
        remote: "RemoteTitle",
        baseLine: 2,
        remoteLine: 2,
        localLine: null,
      }),
    ];
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts,
    });
    const rendered = regions
      .map((region) => (region.kind === "stable" ? region.text : region.remote))
      .join("");
    expect(rendered).toBe(remoteText);
    expect(derivePlaybookResolutions(regions, rendered).get(conflicts[1].id)).toBe("remote");
  });

  test("resolves remote conflicts when the following stable block is local-only", () => {
    const baseText = "A\nB\nC\n";
    const localText = "A\nC_local\n";
    const remoteText = "A\nX\nC\n";
    const item = conflict({
      id: "topic:demo|body|2",
      base: "B",
      local: "",
      remote: "X",
      baseLine: 2,
      remoteLine: 2,
      localLine: 2,
      baseLineCount: 1,
      remoteLineCount: 1,
      localLineCount: 0,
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

  test("resolves remote deletions after earlier local-only stable changes", () => {
    for (const withFollowingLine of [false, true]) {
      const baseText = withFollowingLine ? "---\n---\nA\nB\nC\nD\nE\n" : "---\n---\nA\nB\nC\nD\n";
      const localText = withFollowingLine ? "---\n---\nA\nB\nC\nE\n" : "---\n---\nA\nB\nC\n";
      const remoteText = withFollowingLine ? "---\n---\nX\nB\nC\nY\nE\n" : "---\n---\nX\nB\nC\nY\n";
      const item = conflict({
        id: "topic:demo|body|4",
        base: "D",
        local: "",
        remote: "Y",
        baseLine: 4,
        localLine: 4,
        remoteLine: 4,
        baseLineCount: 1,
        localLineCount: 0,
        remoteLineCount: 1,
      });
      const regions = buildPlaybookMergeRegions({
        localText,
        remoteText,
        baseText,
        conflicts: [item],
      });
      expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
      expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
    }
  });

  test("resolves EOF deletion conflicts without a trailing newline", () => {
    const baseText = "---\n---\na\nB";
    const localText = "---\n---\na";
    const remoteText = "---\n---\na\nR";
    const item = conflict({
      id: "topic:demo|body|2",
      base: "B",
      local: "",
      remote: "R",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
      baseLineCount: 1,
      localLineCount: 0,
      remoteLineCount: 1,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(regions.find((region) => region.kind === "conflict")).toMatchObject({
      local: "",
      remote: "R",
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("avoids synthetic newlines for EOF blank-line conflicts", () => {
    const baseText = "---\n---\nA";
    const localText = "---\n---\nA\n";
    const remoteText = "---\n---\nA\nX";
    const item = conflict({
      id: "topic:demo|body|2",
      base: "",
      local: "",
      remote: "X",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
      baseLineCount: 0,
      localLineCount: 1,
      remoteLineCount: 1,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(regions.find((region) => region.kind === "conflict")).toMatchObject({
      base: "",
      local: "",
      remote: "X",
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("preserves multi-line body conflict regions and resolutions", () => {
    const baseText = "---\n---\nA\nB1\n\nC\n";
    const localText = "---\n---\nA\nL1\n\nC\n";
    const remoteText = "---\n---\nA\nR1\nR2\nC\n";
    const item = conflict({
      id: "topic:demo|body|2",
      base: "B1\n",
      local: "L1\n",
      remote: "R1\nR2",
      baseLine: 2,
      localLine: 2,
      remoteLine: 2,
      baseLineCount: 2,
      localLineCount: 2,
      remoteLineCount: 2,
    });
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts: [item],
    });
    expect(regions.find((region) => region.kind === "conflict")).toMatchObject({
      base: "B1\n",
      local: "L1\n",
      remote: "R1\nR2",
    });
    expect(derivePlaybookResolutions(regions, localText).get(item.id)).toBe("local");
    expect(derivePlaybookResolutions(regions, remoteText).get(item.id)).toBe("remote");
  });

  test("adjusts JSON insertion before a following field", () => {
    const text = '{\n  "slug": "demo",\n  "project": "Demo",\n  "source": "x"\n}\n';
    const anchor = text.indexOf('  "source"');
    const region = {
      kind: "conflict" as const,
      base: "",
      local: "",
      remote: '  "description": "Remote"',
      field: "description",
      format: "json" as const,
    };
    for (const value of ['  "description": "Remote"', '  "description": "Remote",\n']) {
      const insert = adjustPlaybookJsonInsert({
        text,
        from: anchor,
        to: anchor,
        value,
        region,
      });
      const rendered = text.slice(0, anchor) + insert + text.slice(anchor);
      expect(JSON.parse(rendered)).toMatchObject({ description: "Remote", source: "x" });
    }
  });
});
