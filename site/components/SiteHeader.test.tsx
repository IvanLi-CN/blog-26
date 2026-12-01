import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import SiteHeader from "./SiteHeader";

describe("SiteHeader", () => {
  test("renders a no-script search affordance before the command box hydrates", () => {
    const html = renderToString(<SiteHeader pathname="/" />);

    expect(html).toContain("<noscript>");
    expect(html).toContain('action="/search/"');
    expect(html).toContain('name="q"');
    expect(html).not.toContain('data-testid="command-box-trigger-header"');
    expect(html).not.toContain('data-testid="command-box-trigger-icon"');
  });
});
