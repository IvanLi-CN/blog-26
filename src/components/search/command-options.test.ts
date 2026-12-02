import { describe, expect, test } from "bun:test";
import type { CommandToolDescriptor } from "@/lib/command/contracts";
import { buildCommandOptions, type CommandOption } from "./command-options";

function tool(name: string, title: string): CommandToolDescriptor {
  return {
    name,
    title,
    description: title,
    inputJsonSchema: { type: "object" },
    capabilities: [],
    approval: "none",
    readOnly: true,
  };
}

function ids(options: CommandOption[]) {
  return options.map((option) => option.id);
}

function adminOptions(text: string, tools: readonly CommandToolDescriptor[] = []) {
  return buildCommandOptions({ text, principal: "admin", currentContent: null, tools });
}

describe("plain command matching", () => {
  for (const query of ["后台", "admin", "管理", "进入后台管理", "dash"]) {
    test(`${query} ranks the admin dashboard first`, () => {
      expect(ids(adminOptions(query))[0]).toBe("open-admin");
    });
  }

  test("word-order variant still outranks unrelated matches", () => {
    expect(ids(adminOptions("进入后台管理"))).toEqual(
      expect.arrayContaining(["open-admin", "ai-search", "create-memo", "create-post"])
    );
  });

  test("article and memo queries rank their commands first", () => {
    expect(ids(adminOptions("post"))[0]).toBe("new-post");
    expect(ids(adminOptions("memo"))[0]).toBe("new-memo");
    expect(ids(adminOptions("创建文章"))[0]).toBe("create-post");
    expect(ids(adminOptions("文章"))[0]).toBe("create-post");
  });

  test("unmatched text keeps the natural language options in order", () => {
    expect(ids(adminOptions("Arch Linux"))).toEqual(["ai-search", "create-memo", "create-post"]);
  });

  test("readers never get admin commands from plain matching", () => {
    const options = buildCommandOptions({
      text: "后台",
      principal: "reader",
      currentContent: null,
    });

    expect(ids(options)).toEqual(["ai-search"]);
  });

  test("every plain command carries key, Chinese, and English fields", () => {
    for (const option of adminOptions("后台")) {
      expect(option.match?.key?.length ?? 0).toBeGreaterThan(0);
      expect(option.match?.zh?.primary.length ?? 0).toBeGreaterThan(0);
      expect(option.match?.en?.primary.length ?? 0).toBeGreaterThan(0);
    }
  });
});

describe("explicit command matching", () => {
  test("command list keeps every authorized command and still filters", () => {
    const all = adminOptions(">", [tool("memo.list", "List memos")]);
    expect(ids(all)[0]).toBe("new-post");
    expect(ids(all)).toContain("curated-search");
    expect(ids(all)).toContain("tool-memo.list");

    const filtered = adminOptions(">admin", [tool("memo.list", "List memos")]);
    expect(ids(filtered)[0]).toBe("open-admin");
    expect(ids(filtered)).not.toContain("tool-memo.list");
  });

  test("English tool titles are searchable", () => {
    const options = adminOptions(">List memos", [tool("memo.list", "List memos")]);

    expect(ids(options)).toEqual(["tool-memo.list"]);
  });

  test("tools expose key, Chinese, and English fields", () => {
    const options = adminOptions(">", [tool("memo.list", "List memos")]);
    for (const option of options) {
      expect(option.match?.key?.length ?? 0).toBeGreaterThan(0);
      expect(option.match?.zh?.primary.length ?? 0).toBeGreaterThan(0);
      expect(option.match?.en?.primary.length ?? 0).toBeGreaterThan(0);
    }

    expect(ids(adminOptions(">闪念", [tool("memo.list", "List memos")]))).toContain(
      "tool-memo.list"
    );
  });

  test("tool namespace queries surface catalog tools", () => {
    const options = adminOptions(">memo", [tool("memo.list", "List memos")]);

    expect(ids(options)).toEqual(
      expect.arrayContaining(["new-memo", "open-memos", "tool-memo.list"])
    );
  });

  test("readers only see the curated search command", () => {
    const options = buildCommandOptions({ text: ">", principal: "reader", currentContent: null });

    expect(ids(options)).toEqual(["curated-search"]);
  });
});
