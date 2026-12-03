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

describe("MarkdownRenderer memo safety and semantics", () => {
  test("scopes footnote ids and keeps aria references resolvable", () => {
    const content = "A[^1]\n\n[^1]: note";
    const first = render(<MarkdownRenderer content={content} variant="memo" instanceId="memo-a" />);
    const second = render(
      <MarkdownRenderer content={content} variant="memo" instanceId="memo-b" />
    );
    const firstRef = first.container.querySelector("a[data-footnote-ref]");
    const secondRef = second.container.querySelector("a[data-footnote-ref]");

    expect(firstRef?.id).not.toBe(secondRef?.id);
    const targetId = firstRef?.getAttribute("href")?.slice(1);
    expect(targetId).toBeTruthy();
    if (!targetId) throw new Error("Missing footnote target");
    expect(first.container.querySelector(`[id="${targetId}"]`)).not.toBeNull();
    const describedBy = firstRef.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    if (!describedBy) throw new Error("Missing footnote description");
    expect(first.container.querySelector(`[id="${describedBy}"]`)).not.toBeNull();
    const back = first.container.querySelector("a[data-footnote-backref]");
    expect(back?.getAttribute("href")).toBe(`#${firstRef.id}`);
  });

  test("does not parse single-dollar currency as math in the memo variant", () => {
    const { container } = render(
      <MarkdownRenderer content={"花了 $20 买了 $30 的东西"} variant="memo" />
    );

    expect(container.querySelector(".katex")).toBeNull();
  });

  test("keeps allowed semantic HTML and strips unsafe image sources", () => {
    const { container } = render(
      <MarkdownRenderer
        content={
          '<mark>重点</mark>\n\n<details open><summary>More</summary><p>Body</p></details>\n\n| Left | Right |\n| :--- | ---: |\n| 1 | 2 |\n\n![safe](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)\n\n<img src="data:text/html,<script>alert(1)</script>" />'
        }
      />
    );

    expect(container.querySelector("mark")?.textContent).toBe("重点");
    expect(container.querySelector("details")?.hasAttribute("open")).toBe(true);
    expect(container.querySelector('th[style*="text-align: left"]')).not.toBeNull();
    expect(container.querySelector('td[style*="text-align: right"]')).not.toBeNull();
    const sources = [...container.querySelectorAll("img")].map(
      (image) => image.getAttribute("src") ?? ""
    );
    expect(sources.some((src) => src.startsWith("data:image/"))).toBe(true);
    expect(
      sources.every((src) => !src.includes("javascript:") && !src.startsWith("data:text/html"))
    ).toBe(true);
  });
});
