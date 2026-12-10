import { describe, expect, it } from "bun:test";
import { stripMatchingLeadingTitleHeading, toMemoTitleText } from "@/lib/markdown-utils";

describe("stripMatchingLeadingTitleHeading", () => {
  it("removes a matching leading atx h1 from memo detail content", () => {
    expect(
      stripMatchingLeadingTitleHeading(
        "# Local Memo\n\nA memo fixture stored in the local content tree.",
        "Local Memo"
      )
    ).toBe("A memo fixture stored in the local content tree.");
  });

  it("removes a matching leading setext h1 from memo detail content", () => {
    expect(
      stripMatchingLeadingTitleHeading("Local Memo\n=====\n\nBody paragraph", "Local Memo")
    ).toBe("Body paragraph");
  });

  it("keeps the body unchanged when the leading heading differs from the shell title", () => {
    const content = "# Another Title\n\nBody paragraph";
    expect(stripMatchingLeadingTitleHeading(content, "Local Memo")).toBe(content);
  });

  it("does not strip deeper heading levels", () => {
    const content = "#### Local Memo\n\nBody paragraph";
    expect(stripMatchingLeadingTitleHeading(content, "Local Memo")).toBe(content);
  });

  it("strips a matching leading H2 or H3 title", () => {
    expect(stripMatchingLeadingTitleHeading("## Local Memo\n\nBody paragraph", "Local Memo")).toBe(
      "Body paragraph"
    );
    expect(stripMatchingLeadingTitleHeading("### Local Memo\n\nBody paragraph", "Local Memo")).toBe(
      "Body paragraph"
    );
  });

  it("preserves the body when no outer title exists", () => {
    const content = "### Local Memo\n\nBody paragraph";
    expect(stripMatchingLeadingTitleHeading(content, null)).toBe(content);
  });
});

describe("toMemoTitleText", () => {
  it("turns a Markdown link into its label", () => {
    expect(toMemoTitleText("[https://example.com/](https://example.com/keys)")).toBe(
      "https://example.com/"
    );
  });

  it("keeps plain titles unchanged", () => {
    expect(toMemoTitleText("周末复盘")).toBe("周末复盘");
  });

  it("drops an image-only title", () => {
    expect(toMemoTitleText("![cover](https://example.com/cover.png)")).toBe("");
  });
});
