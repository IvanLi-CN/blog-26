import { expect, test } from "bun:test";
import { detectWysiwygSupport, spliceMarkdownBlocks } from "./wysiwyg";

test("accepts the supported GFM subset", () => {
  const markdown = [
    "# Topic",
    "",
    "- [x] done",
    "- [ ] todo",
    "",
    "| A | B |",
    "| - | - |",
    "| 1 | 2 |",
    "",
    "```ts",
    "const value = 1;",
    "```",
    "",
    "> quote with **bold** and `code`",
  ].join("\n");

  expect(detectWysiwygSupport(markdown)).toEqual({ supported: true });
});

test("rejects raw HTML and other unsupported structures", () => {
  const support = detectWysiwygSupport("# Topic\n\n<div>raw</div>\n");
  expect(support.supported).toBe(false);
  if (support.supported) return;
  expect(support.nodeTypes).toEqual(["html"]);
});

test("splices only the changed top-level block", () => {
  const original = "# Topic\n\nFirst paragraph stays byte-identical.\n\nSecond paragraph.\n";
  const edited = "# Topic\n\nFirst paragraph stays byte-identical.\n\nSecond paragraph changed.\n";
  const result = spliceMarkdownBlocks(original, edited);

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.changedBlocks).toBe(1);
  expect(result.body).toContain("First paragraph stays byte-identical.");
  expect(result.body).toContain("Second paragraph changed.");
  expect(result.body).not.toContain("Second paragraph.\n");
});

test("keeps the original body when no block changed", () => {
  const original = "# Topic\n\nSame body.\n";
  const result = spliceMarkdownBlocks(original, "# Topic\n\nSame body.\n\n");
  expect(result).toEqual({ ok: true, body: original, changedBlocks: 0 });
});

test("refuses to splice when the block count changes", () => {
  const result = spliceMarkdownBlocks(
    "# Topic\n\nOne block.\n",
    "# Topic\n\nOne block.\n\nNew block.\n"
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.reason).toContain("顶层块数量");
});

test("rejects a splice that would absorb the following block", () => {
  const result = spliceMarkdownBlocks("# Title\nSome text\n", "Title\n\nSome text\n");
  expect(result.ok).toBe(false);
});
