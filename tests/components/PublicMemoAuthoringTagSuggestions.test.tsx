import { afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });

let editorProps: { tagSuggestions?: string[] } | null = null;
let modalProps: { tagSuggestions?: string[] } | null = null;

mock.module("@/components/memos/QuickMemoEditor", () => ({
  QuickMemoEditor: (props: { tagSuggestions?: string[] }) => {
    editorProps = props;
    return null;
  },
}));

mock.module("@/components/memos/QuickMemoEditModal", () => ({
  QuickMemoEditModal: (props: { tagSuggestions?: string[] }) => {
    modalProps = props;
    return null;
  },
}));

// Dynamic import ensures the component-level module mocks are registered first.
const { PublicMemoComposerIsland } = await import("../../site/components/PublicMemoAuthoring");

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  editorProps = null;
  modalProps = null;
});

describe("PublicMemoComposerIsland tag suggestions", () => {
  test("forwards shared tag suggestions to the composer and edit modal", async () => {
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/public/auth/me") {
        return Response.json({
          id: "admin",
          nickname: "admin",
          email: "",
          avatarUrl: "",
          isAdmin: true,
        });
      }
      if (url.pathname === "/api/admin/tags/overview") {
        return Response.json({ tagSummaries: [{ name: "React" }] });
      }
      return Response.json({
        memos: [],
        hasMore: false,
        nextCursor: null,
        hasPrevious: false,
        previousCursor: null,
      });
    }) as typeof fetch;

    render(
      <PublicMemoComposerIsland
        initialIsAdmin
        initialMemos={[
          {
            id: "memo-1",
            slug: "memo-1",
            title: "Memo",
            content: "Body",
            isPublic: true,
            tags: [],
          },
        ]}
        localSourceEnabled={false}
      />
    );

    await waitFor(() => expect(editorProps?.tagSuggestions).toEqual(["React"]));
    await waitFor(() => expect(modalProps?.tagSuggestions).toEqual(["React"]));
  });
});
