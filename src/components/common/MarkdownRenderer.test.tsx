import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { MarkdownRenderer } from "./MarkdownRenderer";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

afterEach(() => {
  cleanup();
});

describe("MarkdownRenderer empty content", () => {
  test("uses the theme-aware faint text class for its placeholder", () => {
    const { getByText } = render(<MarkdownRenderer content="" />);

    expect(getByText("暂无内容").className).toContain("nature-faint");
  });
});

describe("MarkdownRenderer memo variant", () => {
  test("renders the shared memo prose surface without article sizing classes", () => {
    const { container } = render(<MarkdownRenderer content={"# Heading\n\nBody"} variant="memo" />);
    const root = container.firstElementChild;
    const heading = container.querySelector("h1");
    const paragraph = container.querySelector("p");

    expect(root?.classList.contains("memo-prose")).toBe(true);
    if (!heading || !paragraph) throw new Error("Memo markdown did not render");
    expect(heading.className).toBe("");
    expect(paragraph.className).toBe("");
  });

  test("keeps the article presentation classes on the article variant", () => {
    const { container } = render(<MarkdownRenderer content={"# Heading\n\nBody"} />);
    const heading = container.querySelector("h1");
    const paragraph = container.querySelector("p");

    if (!heading || !paragraph) throw new Error("Article markdown did not render");
    expect(heading.className).toContain("text-3xl");
    expect(paragraph.className).toContain("leading-8");
  });
});
