import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MemoCard, { type MemoCardRecord } from "../../site/components/MemoCard";

const memo: MemoCardRecord = {
  id: "memo-prefetch-test",
  slug: "memo-prefetch-test",
  title: "Prefetch test",
  excerpt: "Memo card used to verify link prefetch behavior.",
  filePath: "",
  tags: ["Web Demo"],
  isPublic: true,
  createdAt: "2026-09-30T12:00:00.000Z",
  publishedAt: null,
};

describe("MemoCard", () => {
  test("disables link prefetch when requested by the Web Demo", () => {
    const markup = renderToStaticMarkup(createElement(MemoCard, { memo, disablePrefetch: true }));
    const links = [...markup.matchAll(/<a\b([^>]*)>/g)];

    expect(links.length).toBeGreaterThan(0);
    expect(
      links.every(([, attributes]) => attributes.includes('data-astro-prefetch="false"'))
    ).toBe(true);
  });

  test("renders Markdown links in a rich memo preview", () => {
    const linkedMemo: MemoCardRecord = {
      ...memo,
      title: "Linked memo",
      excerpt: "https://example.com/",
      preview: "Intro [https://example.com/](https://example.com/keys)",
    };

    const markup = renderToStaticMarkup(
      createElement(MemoCard, { memo: linkedMemo, disablePrefetch: true })
    );

    expect(markup).toContain('href="https://example.com/keys"');
    expect(markup).not.toContain("](https://example.com/keys)");
  });

  test("renders a Markdown-link title as plain text", () => {
    const linkedTitleMemo: MemoCardRecord = {
      ...memo,
      title: "[https://example.com/](https://example.com/keys)",
    };

    const markup = renderToStaticMarkup(
      createElement(MemoCard, { memo: linkedTitleMemo, disablePrefetch: true })
    );

    expect(markup).not.toContain("](https://example.com/keys)");
    expect(markup).toContain("https://example.com/");
  });
});
