import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });

// React DOM must load after the DOM globals exist so its input-change plugin
// uses the browser input path instead of the IE polyfill.
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { cleanup, fireEvent, render, waitFor } = await import("@testing-library/react");
const { TagsPage } = await import("./tags");

const originalFetch = globalThis.fetch;
const originalConfirm = window.confirm;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  window.confirm = originalConfirm;
});

describe("TagsPage descriptions", () => {
  test("keeps a failed tag save visible after another tag saves successfully", async () => {
    const betaGate = Promise.withResolvers<void>();
    let descriptionsGetCount = 0;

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
        if (init?.method !== "POST") descriptionsGetCount += 1;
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
    expect(inputs[0].disabled).toBe(false);

    fireEvent.change(inputs[0], { target: { value: "alpha description" } });
    fireEvent.change(inputs[1], { target: { value: "beta description" } });
    expect(inputs[0].value).toBe("alpha description");
    expect(inputs[1].value).toBe("beta description");
    fireEvent.click(saveButtons[0]);
    fireEvent.click(saveButtons[1]);

    await waitFor(() => {
      expect(view.getByText(/Alpha：Alpha failed/)).toBeTruthy();
    });
    betaGate.resolve();
    await waitFor(() => {
      expect(view.getByText(/标签描述已保存/)).toBeTruthy();
    });
    await waitFor(() => {
      expect(descriptionsGetCount).toBeGreaterThanOrEqual(2);
    });
    expect(view.getByText(/Alpha：Alpha failed/)).toBeTruthy();
    expect(inputs[0]?.value).toBe("alpha description");
  });

  test("blocks saving a dormant tag while cleanup is pending and clears its state", async () => {
    const deleteGate = Promise.withResolvers<void>();
    let descriptionPosts = 0;
    let deleteRequests = 0;
    let deleted = false;
    window.confirm = () => true;

    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/admin/tags/overview") {
        return Response.json({
          groups: [],
          tagSummaries: [],
          tagIcons: {},
          categoryIcons: {},
          initialModel: null,
        });
      }
      if (url.pathname === "/api/admin/tags/descriptions") {
        if (init?.method === "POST") {
          descriptionPosts += 1;
          return Response.json(
            { error: { code: "INTERNAL", message: "Legacy failed" } },
            { status: 500 }
          );
        }
        if (init?.method === "DELETE") {
          deleteRequests += 1;
          await deleteGate.promise;
          deleted = true;
          return Response.json({ ok: true, removed: true });
        }
        if (deleted) return Response.json({ descriptions: {}, dormant: [] });
        return Response.json({
          descriptions: { "Legacy/Tag": "old" },
          dormant: [
            {
              id: " Legacy/Tag ",
              icon: null,
              description: "old",
              categoryKey: null,
              categoryTitle: null,
            },
          ],
        });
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
      expect(view.getByPlaceholderText("Markdown 描述（可留空）")).toBeTruthy();
    });
    const input = view.getByPlaceholderText("Markdown 描述（可留空）") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "updated" } });
    fireEvent.click(view.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(view.getByText(/Legacy\/Tag：Legacy failed/)).toBeTruthy();
    });

    fireEvent.click(view.getByRole("button", { name: "清理" }));
    await waitFor(() => {
      expect(deleteRequests).toBe(1);
      expect((view.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
      expect(
        (view.getByPlaceholderText("Markdown 描述（可留空）") as HTMLInputElement).disabled
      ).toBe(true);
    });

    deleteGate.resolve();
    await waitFor(() => {
      expect(view.getByText(/已清理休眠的标签增强信息/)).toBeTruthy();
      expect(view.queryByPlaceholderText("Markdown 描述（可留空）")).toBeNull();
      expect(view.queryByText(/Legacy\/Tag：Legacy failed/)).toBeNull();
    });
    expect(descriptionPosts).toBe(1);
  });
});
