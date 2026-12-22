import { describe, expect, it } from "bun:test";
import { isTagCompletionBlocked, type TagCompletionPosition } from "../milkdown-tag-completion";

function position(
  options: { isTextblock?: boolean; parentCode?: boolean; markCode?: boolean } = {}
): TagCompletionPosition {
  return {
    parent: {
      isTextblock: options.isTextblock ?? true,
      type: { spec: { code: options.parentCode ?? false } },
    },
    marks: () => [{ type: { spec: { code: options.markCode ?? false } } }],
  };
}

describe("isTagCompletionBlocked", () => {
  it("allows tag completion in a normal text block", () => {
    expect(isTagCompletionBlocked(position())).toBe(false);
  });

  it("blocks completion inside code blocks and inline code marks", () => {
    expect(isTagCompletionBlocked(position({ parentCode: true }))).toBe(true);
    expect(isTagCompletionBlocked(position({ markCode: true }))).toBe(true);
    expect(isTagCompletionBlocked(position({ isTextblock: false }))).toBe(true);
  });
});
