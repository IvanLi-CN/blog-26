import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { TagsPage } from "./tags";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

describe("TagsPage descriptions", () => {
  test("keeps a failed tag save visible after another tag saves successfully", async () => {
    const betaGate = Promise.withResolvers<void>();

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/admin/tags/overview") {
        return Response.json({
          groups: [],
          tagSummaries: [
            {
              name: "Alpha",
              segments: ["Alpha"],
              lastSegment: "Alpha",
              count: 0,
              postCount: 0,
              memoCount: 0,
              projectCount: 0,
              topicCount: 0,
              playbookProjectCount: 0,
            },
            {
              name: "Beta",
              segments: ["Beta"],
              lastSegment: "Beta",
              count: 0,
              postCount: 0,
              memoCount: 0,
              projectCount: 0,
              topicCount: 0,
              playbookProjectCount: 0,
            },
          ],
          tagIcons: {},
          categoryIcons: {},
          initialModel: null,
        });
      }
      if (url.pathname === "/api/admin/tags/descriptions") {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as { tag: string };
          if (body.tag === "Alpha") {
            return Response.json(
              { error: { code: "INTERNAL", message: "Alpha failed" } },
              { status: 500 }
            );
          }
          if (body.tag === "Beta") {
            await betaGate.promise;
            return Response.json({ ok: true });
          }
        }
        return Response.json({ descriptions: {}, dormant: [] });
      }
      if (url.pathname === "/api/admin/llm/models") {
        return Response.json({ source: "upstream", models: [] });
      }
      return Response.json({});
    }) as typeof fetch;

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <TagsPage />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(view.getAllByPlaceholderText("Markdown 描述（可留空）")).toHaveLength(2);
    });
    const inputs = view.getAllByPlaceholderText("Markdown 描述（可留空）") as HTMLInputElement[];
    const saveButtons = view
      .getAllByRole("button")
      .filter((button) => button.textContent?.trim() === "保存");
    expect(saveButtons).toHaveLength(2);

    fireEvent.change(inputs[0], { target: { value: "alpha description" } });
    fireEvent.change(inputs[1], { target: { value: "beta description" } });
    fireEvent.click(saveButtons[0]);
    fireEvent.click(saveButtons[1]);

    await waitFor(() => {
      expect(view.getByText(/Alpha：Alpha failed/)).toBeTruthy();
    });
    betaGate.resolve();
    await waitFor(() => {
      expect(view.getByText(/标签描述已保存/)).toBeTruthy();
    });
    expect(view.getByText(/Alpha：Alpha failed/)).toBeTruthy();
  });
});
