import { describe, expect, test } from "bun:test";
import { prepareDocumentWrite } from "./document-save";

describe("prepareDocumentWrite", () => {
  test("returns frontmatter and body from a valid document", () => {
    const result = prepareDocumentWrite("---\ntitle: 示例\n---\n\n正文");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.frontmatter).toEqual({ title: "示例" });
    expect(result.document.body).toBe("\n正文");
  });

  test("blocks saving when frontmatter has an error", () => {
    const result = prepareDocumentWrite("---\ntitle: [unclosed\n---\n\n正文");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.some((diagnostic) => diagnostic.severity === "error")).toBe(true);
  });

  test("skips frontmatter style fixes when the adapter opts out", () => {
    const content = "---\ntags:\n    - one\n---\n\n正文";
    const fixed = prepareDocumentWrite(content);
    const untouched = prepareDocumentWrite(content, { fixFrontmatterStyle: false });
    expect(fixed.ok && untouched.ok).toBe(true);
    if (!fixed.ok || !untouched.ok) return;
    expect(fixed.document.fixedFields.length).toBeGreaterThan(0);
    expect(untouched.document.fixedFields).toEqual([]);
    expect(untouched.document.content).toBe(content);
    expect(untouched.document.frontmatter).toEqual({ tags: ["one"] });
  });
});
