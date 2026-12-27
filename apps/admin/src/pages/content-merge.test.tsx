import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { undo as undoCommand } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { type ReactNode, useMemo, useState } from "react";

const noop = () => undefined;

import type {
  ContentRepoDiffPayload,
  ContentRepoSyncItem,
  ContentTaskItem,
  PlaybookDiffResult,
} from "@/lib/admin-api-client";
import { adminApi } from "@/lib/admin-api-client";
import { buildPlaybookMergeRegions } from "@/lib/playbook/merge-regions";
import { AppShellSidebarContext, type AppShellSidebarPanel } from "~/components/app-shell";
import type { ContentMergeHandle } from "~/components/content-merge-handle";
import {
  ContentMergePage,
  ContentRepoDiffView,
  eligibleContentIds,
  FileTaskChip,
  pruneActionableSelection,
} from "./content-merge";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

const ImmediateIntersectionObserver = class {
  root = null;
  rootMargin = "";
  thresholds = [];
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(target: Element) {
    this.callback(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver
    );
  }
  unobserve() {
    // No observer bookkeeping is needed for immediate intersection.
  }
  disconnect() {
    // No observer bookkeeping is needed for immediate intersection.
  }
  takeRecords() {
    return [];
  }
};
globalThis.IntersectionObserver =
  ImmediateIntersectionObserver as unknown as typeof IntersectionObserver;

afterEach(() => {
  cleanup();
});

function diffPayload(overrides: Partial<ContentRepoDiffPayload> = {}): ContentRepoDiffPayload {
  return {
    status: "ready",
    path: "blog/merge-demo.md",
    state: "merge-conflict",
    baseText: "base line",
    localText: "local line",
    remoteText: "remote line",
    mergedText: null,
    conflictingFields: [],
    bodyConflicts: 0,
    ...overrides,
  };
}

describe("ContentRepoDiffView", () => {
  test("renders the side-by-side diff and the shared ancestor", () => {
    const { getByTestId, getByText } = render(
      <ContentRepoDiffView diff={diffPayload()} mode="inline" onModeChange={noop} />
    );
    expect(getByTestId("content-repo-diff")).toBeTruthy();
    expect(getByTestId("content-merge-editor")).toBeTruthy();
    expect(getByText("整篇采用远端")).toBeTruthy();
    expect(getByText("行内")).toBeTruthy();
    expect(getByText("base line")).toBeTruthy();
  });

  test("shows the merge preview when the sides merged cleanly", () => {
    const { getByText } = render(
      <ContentRepoDiffView
        diff={diffPayload({ mergedText: "merged result" })}
        mode="inline"
        onModeChange={noop}
      />
    );
    expect(getByText("合并预览")).toBeTruthy();
    expect(getByText("merged result")).toBeTruthy();
  });

  test("explains why no comparison is available", () => {
    const { getByText } = render(
      <ContentRepoDiffView
        diff={{ status: "failed", path: "blog/x.md", message: "Attachment is unavailable" }}
        mode="inline"
        onModeChange={noop}
      />
    );
    expect(getByText("Attachment is unavailable")).toBeTruthy();
  });
});

describe("ContentRepoDiffView modes", () => {
  test("switches between inline, split and three-way comparison", () => {
    const seen: string[] = [];
    const { getByText, queryByTestId, rerender } = render(
      <ContentRepoDiffView
        diff={diffPayload()}
        mode="inline"
        onModeChange={(mode) => seen.push(mode)}
      />
    );
    expect(queryByTestId("content-merge-editor")).toBeTruthy();
    fireEvent.click(getByText("双栏"));
    fireEvent.click(getByText("三路"));
    expect(seen).toEqual(["split", "three"]);
    rerender(<ContentRepoDiffView diff={diffPayload()} mode="split" onModeChange={noop} />);
    expect(queryByTestId("content-split-merge")).toBeTruthy();
    expect(getByText("整篇采用远端")).toBeTruthy();
    rerender(
      <ContentRepoDiffView
        diff={diffPayload({
          regions: [
            { kind: "stable", text: "base line" },
            { kind: "conflict", base: "base line", local: "local line", remote: "remote line" },
          ],
        })}
        mode="three"
        onModeChange={noop}
      />
    );
    expect(queryByTestId("content-three-way-merge")).toBeTruthy();
    expect(getByText(/已解决 0\/1/u)).toBeTruthy();
  });

  test("keeps the result selection when whole-document adoption does not change text", () => {
    const { getByTestId, getByText } = render(
      <ContentRepoDiffView
        diff={diffPayload({
          localText: "local line",
          remoteText: "remote line",
          baseText: "base line",
          regions: [
            { kind: "stable", text: "" },
            { kind: "conflict", base: "base line", local: "local line", remote: "remote line" },
          ],
        })}
        mode="three"
        onModeChange={noop}
      />
    );
    const resultContent = getByTestId("content-three-way-merge").querySelectorAll(".cm-content")[1];
    if (!resultContent) throw new Error("three-way result pane missing");
    const resultEditor = EditorView.findFromDOM(resultContent);
    if (!resultEditor) throw new Error("three-way result editor missing");
    resultEditor.dispatch({ selection: { anchor: 2 } });
    fireEvent.click(getByText("整篇采用内容库"));
    expect(resultEditor.state.selection.main.head).toBe(2);
    expect(getByText(/已解决 1\/1/u)).toBeTruthy();
  });

  test("resolves restored local chunks after a read-only whole-document round trip", () => {
    for (const mode of ["inline", "split"] as const) {
      let handle: ContentMergeHandle | null = null;
      const { getByText, unmount } = render(
        <ContentRepoDiffView
          diff={diffPayload({ localText: "local line", remoteText: "remote line" })}
          mode={mode}
          onModeChange={noop}
          onReady={(next) => {
            handle = next;
          }}
          readOnly
        />
      );
      fireEvent.click(getByText("整篇采用远端"));
      expect(handle?.getText()).toBe("remote line");
      expect(handle?.pending().unresolved).toBe(0);
      fireEvent.click(getByText("整篇回到内容库"));
      expect(handle?.getText()).toBe("local line");
      expect(handle?.pending().unresolved).toBe(0);
      unmount();
    }
  });

  test("restores inline local chunks for CRLF documents", () => {
    let handle: ContentMergeHandle | null = null;
    const { getByText } = render(
      <ContentRepoDiffView
        diff={diffPayload({
          localText: "A\r\nC\r\n",
          remoteText: "A\r\nX\r\nC\r\n",
          baseText: "A\r\nB\r\nC\r\n",
        })}
        mode="inline"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    expect(handle?.pending().unresolved).toBe(1);
    fireEvent.click(getByText("整篇回到内容库"));
    expect(handle?.pending().unresolved).toBe(0);
    expect(handle?.getText()).toBe("A\nC\n");
  });

  test("resolves an empty-side conflict in three-way mode", () => {
    let handle: ContentMergeHandle | null = null;
    const { getByTitle, getByText } = render(
      <ContentRepoDiffView
        diff={diffPayload({
          localText: "A\nC\n",
          remoteText: "A\nX\nC\n",
          baseText: "A\nB\nC\n",
          regions: [
            { kind: "stable", text: "A\n" },
            { kind: "conflict", base: "B", local: "", remote: "X\n" },
            { kind: "stable", text: "C\n" },
          ],
        })}
        mode="three"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    expect(handle?.pending().unresolved).toBe(1);
    fireEvent.click(getByTitle("采用远端"));
    expect(handle?.getText()).toBe("A\nX\nC\n");
    expect(handle?.pending().unresolved).toBe(0);
    expect(getByText(/已解决 1\/1/u)).toBeTruthy();
    fireEvent.click(getByText("整篇采用内容库"));
    expect(handle?.getText()).toBe("A\nC\n");
    fireEvent.click(getByText("整篇采用远端"));
    expect(handle?.getText()).toBe("A\nX\nC\n");
  });

  test("resolves line-joined zero-width conflicts without leaving synthetic newlines", () => {
    for (const input of [
      {
        localText: "C\n",
        remoteText: "X\nC\n",
        baseText: "B\nC\n",
        regions: [
          { kind: "conflict" as const, base: "B", local: "", remote: "X" },
          { kind: "stable" as const, text: "C\n" },
        ],
        expectedRemote: "X\nC\n",
      },
      {
        localText: "A\nC\n",
        remoteText: "A\nX\nC\n",
        baseText: "A\nB\nC\n",
        regions: [
          { kind: "stable" as const, text: "A" },
          { kind: "conflict" as const, base: "B", local: "", remote: "X" },
          { kind: "stable" as const, text: "C\n" },
        ],
        expectedRemote: "A\nX\nC\n",
      },
    ]) {
      let handle: ContentMergeHandle | null = null;
      const { getByTitle, getByText, unmount } = render(
        <ContentRepoDiffView
          diff={diffPayload(input)}
          mode="three"
          onModeChange={noop}
          onReady={(next) => {
            handle = next;
          }}
          readOnly
        />
      );
      fireEvent.click(getByTitle("采用远端"));
      expect(handle?.getText()).toBe(input.expectedRemote);
      fireEvent.click(getByText("整篇采用远端"));
      expect(handle?.getText()).toBe(input.expectedRemote);
      fireEvent.click(getByText("整篇采用内容库"));
      expect(handle?.getText()).toBe(input.localText);
      unmount();
    }
  });

  test("keeps JSON field conflicts valid when the local field is last", () => {
    let handle: ContentMergeHandle | null = null;
    const localText = '{\n  "slug": "demo",\n  "description": "Local"\n}\n';
    const remoteText = '{\n  "slug": "demo",\n  "description": "Remote",\n  "source": "x"\n}\n';
    const { getByTitle } = render(
      <ContentRepoDiffView
        diff={diffPayload({
          localText,
          remoteText,
          baseText: '{\n  "slug": "demo",\n  "description": "Base"\n}\n',
          regions: [
            { kind: "stable", text: '{\n  "slug": "demo",\n' },
            {
              kind: "conflict",
              base: '  "description": "Base"',
              local: '  "description": "Local"',
              remote: '  "description": "Remote",',
              field: "description",
              format: "json",
            },
            { kind: "stable", text: "\n}\n" },
          ],
        })}
        mode="three"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    fireEvent.click(getByTitle("采用远端"));
    expect(JSON.parse(handle?.getText() ?? "")).toMatchObject({ description: "Remote" });
  });

  test("keeps deleted JSON sibling fields valid across whole-document decisions", () => {
    let handle: ContentMergeHandle | null = null;
    const baseText = '{\n  "a": 1,\n  "b": 2,\n  "c": 3\n}\n';
    const localText = '{\n  "a": 1\n}\n';
    const remoteText = '{\n  "a": 1,\n  "b": 20,\n  "c": 30\n}\n';
    const conflicts = [
      {
        id: "project:demo|b",
        key: "project:demo",
        kind: "project" as const,
        slug: "demo",
        path: "skills/demo.json",
        target: "frontmatter" as const,
        field: "b",
        section: null,
        base: "2",
        local: null,
        remote: "20",
        baseLine: 3,
        localLine: null,
        remoteLine: 3,
      },
      {
        id: "project:demo|c",
        key: "project:demo",
        kind: "project" as const,
        slug: "demo",
        path: "skills/demo.json",
        target: "frontmatter" as const,
        field: "c",
        section: null,
        base: "3",
        local: null,
        remote: "30",
        baseLine: 4,
        localLine: null,
        remoteLine: 4,
      },
    ];
    const regions = buildPlaybookMergeRegions({
      localText,
      remoteText,
      baseText,
      conflicts,
    });
    const { getAllByTitle, getByText } = render(
      <ContentRepoDiffView
        diff={diffPayload({ baseText, localText, remoteText, regions })}
        mode="three"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    fireEvent.click(getAllByTitle("采用远端")[0] as HTMLElement);
    fireEvent.click(getByText("整篇采用远端"));
    expect(JSON.parse(handle?.getText() ?? "")).toEqual({ a: 1, b: 20, c: 30 });
    fireEvent.click(getByText("整篇采用远端"));
    expect(JSON.parse(handle?.getText() ?? "")).toEqual({ a: 1, b: 20, c: 30 });
    fireEvent.click(getByText("整篇采用内容库"));
    expect(JSON.parse(handle?.getText() ?? "")).toEqual({ a: 1 });
  });

  test("removes the preceding comma when JSON resolution deletes the last field", () => {
    let handle: ContentMergeHandle | null = null;
    const baseText = '{\n  "slug": "demo",\n  "description": "Base"\n}\n';
    const localText = '{\n  "slug": "demo",\n  "description": "Local"\n}\n';
    const remoteText = '{\n  "slug": "demo"\n}\n';
    const conflicts = [
      {
        id: "project:demo|description",
        key: "project:demo",
        kind: "project" as const,
        slug: "demo",
        path: "skills/demo.json",
        target: "frontmatter" as const,
        field: "description",
        section: null,
        base: "Base",
        local: "Local",
        remote: null,
        baseLine: 3,
        localLine: 3,
        remoteLine: null,
      },
    ];
    const regions = buildPlaybookMergeRegions({ localText, remoteText, baseText, conflicts });
    const { getByTitle } = render(
      <ContentRepoDiffView
        diff={diffPayload({ baseText, localText, remoteText, regions })}
        mode="three"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    fireEvent.click(getByTitle("采用远端"));
    expect(JSON.parse(handle?.getText() ?? "")).toEqual({ slug: "demo" });
  });

  test("keeps split-merge pending counts after pushing an earlier chunk", () => {
    let handle: ContentMergeHandle | null = null;
    const { getAllByText, unmount } = render(
      <ContentRepoDiffView
        diff={diffPayload({
          localText: "local-one\nsame\nlocal-two\n",
          remoteText: "remote-one-longer\nsame\nremote-two\n",
        })}
        mode="split"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    expect(handle?.pending().unresolved).toBe(2);
    const localButtons = getAllByText("本");
    expect(localButtons).toHaveLength(2);
    fireEvent.mouseDown(localButtons[1] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(1);
    fireEvent.mouseDown(getAllByText("→")[0] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(0);
    unmount();
  });

  test("tracks identical split-merge chunks independently", () => {
    const localText = "same\nlocal-one\nsame\nlocal-one\n";
    const remoteText = "same\nremote-one\nsame\nremote-one\n";
    let handle: ContentMergeHandle | null = null;
    const { getAllByText, unmount } = render(
      <ContentRepoDiffView
        diff={diffPayload({ localText, remoteText })}
        mode="split"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    expect(handle?.pending()).toEqual({ unresolved: 2, total: 2 });
    fireEvent.mouseDown(getAllByText("本")[0] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(1);
    fireEvent.mouseDown(getAllByText("本")[1] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(0);
    unmount();

    const second = render(
      <ContentRepoDiffView
        diff={diffPayload({ localText, remoteText })}
        mode="split"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    fireEvent.mouseDown(second.getAllByText("本")[1] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(1);
    fireEvent.mouseDown(second.getAllByText("←")[0] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(0);
    expect(handle?.getText()).toBe("same\nremote-one\nsame\nlocal-one\n");
    second.unmount();
  });

  test("tracks identical inline chunks independently", () => {
    const localText = "same\nlocal-one\nsame\nlocal-one\n";
    const remoteText = "same\nremote-one\nsame\nremote-one\n";
    let handle: ContentMergeHandle | null = null;
    const { getAllByText, unmount } = render(
      <ContentRepoDiffView
        diff={diffPayload({ localText, remoteText })}
        mode="inline"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    expect(handle?.pending()).toEqual({ unresolved: 2, total: 2 });
    fireEvent.mouseDown(getAllByText("采用内容库")[1] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(1);
    fireEvent.mouseDown(getAllByText("采用远端")[0] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(0);
    expect(handle?.getText()).toBe("same\nremote-one\nsame\nlocal-one\n");
    unmount();

    const stale = render(
      <ContentRepoDiffView
        diff={diffPayload({ localText, remoteText })}
        mode="inline"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    fireEvent.mouseDown(stale.getAllByText("采用远端")[0] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(1);
    fireEvent.mouseDown(stale.getAllByText("采用内容库")[0] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(0);
    expect(handle?.getText()).toBe("same\nremote-one\nsame\nlocal-one\n");
    stale.unmount();
  });

  test("remaps split local choices when an earlier identical chunk is edited", () => {
    const localText = "same\nlocal-one\nsame\nlocal-one\n";
    const remoteText = "same\nremote-one\nsame\nremote-one\n";
    let handle: ContentMergeHandle | null = null;
    const { getAllByText, getByTestId, unmount } = render(
      <ContentRepoDiffView
        diff={diffPayload({ localText, remoteText })}
        mode="split"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
      />
    );
    fireEvent.mouseDown(getAllByText("本")[1] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(1);
    const localContent = getByTestId("content-split-merge").querySelectorAll(".cm-content")[1];
    if (!localContent) throw new Error("split editor content missing");
    const editor = EditorView.findFromDOM(localContent);
    if (!editor) throw new Error("split editor view missing");
    const start = localText.indexOf("local-one");
    editor.dispatch({
      changes: { from: start, to: start + "local-one".length, insert: "local-one!" },
    });
    expect(handle?.pending().unresolved).toBe(1);
    unmount();
  });

  test("remaps inline local choices after replacing a document ending without a newline", () => {
    let handle: ContentMergeHandle | null = null;
    const { getByText } = render(
      <ContentRepoDiffView
        diff={diffPayload({ localText: "same\nlocal-one", remoteText: "same\nremote-one" })}
        mode="inline"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
        readOnly
      />
    );
    fireEvent.mouseDown(getByText("采用内容库"));
    expect(handle?.pending().unresolved).toBe(0);
    fireEvent.click(getByText("整篇采用远端"));
    expect(handle?.getText()).toBe("same\nremote-one");
    expect(handle?.pending().unresolved).toBe(0);
  });

  test("undoes inline and split local choices and adoptions", async () => {
    const flush = () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      return promise;
    };
    const undo = async (target: Element) => {
      fireEvent.keyDown(target, { key: "z", code: "KeyZ", metaKey: true });
      fireEvent.keyDown(target, { key: "z", code: "KeyZ", ctrlKey: true });
      await flush();
    };
    let inlineHandle: ContentMergeHandle | null = null;
    const inline = render(
      <ContentRepoDiffView
        diff={diffPayload({ localText: "local line", remoteText: "remote line" })}
        mode="inline"
        onModeChange={noop}
        onReady={(next) => {
          inlineHandle = next;
        }}
        readOnly
      />
    );
    const inlineContent = inline.getByTestId("content-merge-editor").querySelector(".cm-content");
    if (!inlineContent) throw new Error("inline editor content missing");
    expect(inlineHandle?.pending().unresolved).toBe(1);
    fireEvent.mouseDown(inline.getByText("采用内容库"));
    expect(inlineHandle?.pending().unresolved).toBe(0);
    await undo(inlineContent);
    expect(inlineHandle?.pending().unresolved).toBe(1);
    fireEvent.click(inline.getByText("整篇回到内容库"));
    expect(inlineHandle?.pending().unresolved).toBe(0);
    await undo(inlineContent);
    expect(inlineHandle?.pending().unresolved).toBe(1);
    inline.unmount();

    let splitHandle: ContentMergeHandle | null = null;
    const split = render(
      <ContentRepoDiffView
        diff={diffPayload({
          localText: "local-one\nsame\nlocal-two\n",
          remoteText: "remote-one-longer\nsame\nremote-two\n",
        })}
        mode="split"
        onModeChange={noop}
        onReady={(next) => {
          splitHandle = next;
        }}
        readOnly
      />
    );
    expect(splitHandle?.pending().unresolved).toBe(2);
    fireEvent.mouseDown(split.getAllByText("本")[0] as HTMLElement);
    expect(splitHandle?.pending().unresolved).toBe(1);
    const splitContent = split
      .getByTestId("content-split-merge")
      .querySelectorAll(".cm-content")[1];
    if (!splitContent) throw new Error("split editor content missing");
    await undo(splitContent);
    expect(splitHandle?.pending().unresolved).toBe(2);
    fireEvent.mouseDown(split.getAllByText("←")[0] as HTMLElement);
    expect(splitHandle?.getText()).toBe("remote-one-longer\nsame\nlocal-two\n");
    expect(splitHandle?.pending().unresolved).toBe(1);
    await undo(splitContent);
    expect(splitHandle?.getText()).toBe("local-one\nsame\nlocal-two\n");
    expect(splitHandle?.pending().unresolved).toBe(2);
    split.unmount();
  });

  test("syncs split choices when the remote pane changes and ignores push history in local undo", async () => {
    const flush = () => {
      return Promise.resolve().then(() => undefined);
    };
    const localText = "same\nlocal-one\nsame\nlocal-one\n";
    const remoteText = "same\nremote-one\nsame\nremote-one\n";
    let handle: ContentMergeHandle | null = null;
    const view = render(
      <ContentRepoDiffView
        diff={diffPayload({ localText, remoteText })}
        mode="split"
        onModeChange={noop}
        onReady={(next) => {
          handle = next;
        }}
      />
    );
    const panes = view.getByTestId("content-split-merge").querySelectorAll(".cm-content");
    const remoteContent = panes[0];
    const localContent = panes[1];
    if (!remoteContent || !localContent) throw new Error("split editor panes missing");
    const remoteEditor = EditorView.findFromDOM(remoteContent);
    if (!remoteEditor) throw new Error("remote split editor missing");
    fireEvent.mouseDown(view.getAllByText("本")[1] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(1);
    const start = remoteText.indexOf("remote-one");
    remoteEditor.dispatch({
      changes: { from: start, to: start + "remote-one".length, insert: "remote-one!" },
    });
    expect(handle?.pending().unresolved).toBe(1);
    fireEvent.mouseDown(view.getAllByText("←")[0] as HTMLElement);
    expect(handle?.pending().unresolved).toBe(0);
    view.unmount();

    let pushHandle: ContentMergeHandle | null = null;
    const pushView = render(
      <ContentRepoDiffView
        diff={diffPayload({ localText, remoteText })}
        mode="split"
        onModeChange={noop}
        onReady={(next) => {
          pushHandle = next;
        }}
      />
    );
    const pushLocalContent = pushView
      .getByTestId("content-split-merge")
      .querySelectorAll(".cm-content")[1];
    if (!pushLocalContent) throw new Error("split local editor missing");
    fireEvent.mouseDown(pushView.getAllByText("本")[1] as HTMLElement);
    expect(pushHandle?.pending().unresolved).toBe(1);
    fireEvent.mouseDown(pushView.getAllByText("→")[0] as HTMLElement);
    expect(pushHandle?.pending().unresolved).toBe(0);
    const pushLocalEditor = EditorView.findFromDOM(pushLocalContent);
    if (!pushLocalEditor) throw new Error("split local editor view missing");
    undoCommand(pushLocalEditor);
    await flush();
    expect(pushHandle?.pending().unresolved).toBe(0);
    pushView.unmount();
  });

  test("restores previous choices when undoing whole-document remote adoption", async () => {
    const flush = () => {
      return Promise.resolve().then(() => undefined);
    };
    const undo = async (target: Element) => {
      fireEvent.keyDown(target, { key: "z", code: "KeyZ", metaKey: true });
      fireEvent.keyDown(target, { key: "z", code: "KeyZ", ctrlKey: true });
      await flush();
    };
    let inlineHandle: ContentMergeHandle | null = null;
    const inline = render(
      <ContentRepoDiffView
        diff={diffPayload({
          localText: "local-one\nsame\nlocal-two\n",
          remoteText: "remote-one\nsame\nremote-two\n",
        })}
        mode="inline"
        onModeChange={noop}
        onReady={(next) => {
          inlineHandle = next;
        }}
        readOnly
      />
    );
    for (const button of inline.getAllByText("采用内容库")) fireEvent.mouseDown(button);
    expect(inlineHandle?.pending().unresolved).toBe(0);
    fireEvent.click(inline.getByText("整篇采用远端"));
    expect(inlineHandle?.pending().unresolved).toBe(0);
    const inlineContent = inline.getByTestId("content-merge-editor").querySelector(".cm-content");
    if (!inlineContent) throw new Error("inline editor content missing");
    await undo(inlineContent);
    expect(inlineHandle?.getText()).toBe("local-one\nsame\nlocal-two\n");
    expect(inlineHandle?.pending().unresolved).toBe(0);
    inline.unmount();

    let splitHandle: ContentMergeHandle | null = null;
    const split = render(
      <ContentRepoDiffView
        diff={diffPayload({
          localText: "local-one\nsame\nlocal-two\n",
          remoteText: "remote-one\nsame\nremote-two\n",
        })}
        mode="split"
        onModeChange={noop}
        onReady={(next) => {
          splitHandle = next;
        }}
        readOnly
      />
    );
    for (const button of split.getAllByText("本")) fireEvent.mouseDown(button);
    expect(splitHandle?.pending().unresolved).toBe(0);
    fireEvent.click(split.getByText("整篇采用远端"));
    expect(splitHandle?.pending().unresolved).toBe(0);
    const splitContent = split
      .getByTestId("content-split-merge")
      .querySelectorAll(".cm-content")[1];
    if (!splitContent) throw new Error("split editor content missing");
    await undo(splitContent);
    expect(splitHandle?.getText()).toBe("local-one\nsame\nlocal-two\n");
    expect(splitHandle?.pending().unresolved).toBe(0);
    split.unmount();
  });
});

function repoItem(overrides: Partial<ContentRepoSyncItem> = {}): ContentRepoSyncItem {
  return {
    path: "blog/a.md",
    contentId: "content-a",
    kind: "post",
    state: "to-push",
    localHash: "local-a",
    baselineHash: "base-a",
    remoteSha: "remote-a",
    baselineSha: "base-a",
    changedMedia: [],
    missingMedia: [],
    ...overrides,
  };
}

function SidebarHost({ children }: { children: ReactNode }) {
  const [panel, setPanel] = useState<AppShellSidebarPanel | null>(null);
  const value = useMemo(
    () => ({
      sidebarMode: "nav" as const,
      setSidebarMode: noop,
      setRouteSidebar: setPanel,
      setFloatingFooter: noop,
      setWorkspaceLayout: noop,
    }),
    []
  );
  return (
    <AppShellSidebarContext.Provider value={value}>
      {children}
      {panel ? <div data-testid="test-sidebar">{panel.content}</div> : null}
    </AppShellSidebarContext.Provider>
  );
}

function renderPlaybookMergePage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SidebarHost>
        <ContentMergePage source="playbook" embedded />
      </SidebarHost>
    </QueryClientProvider>
  );
}

function playbookFileConflict(path: string, local: string, remote: string, base: string) {
  const conflict = {
    id: `topic:demo|${path}`,
    key: "topic:demo",
    kind: "topic" as const,
    slug: "demo",
    path,
    target: "file" as const,
    field: null,
    section: null,
    base,
    remote,
    local,
    baseLine: null,
    remoteLine: null,
    localLine: null,
  };
  return {
    conflict,
    file: {
      path,
      local,
      remote,
      base,
      regions: buildPlaybookMergeRegions({
        localText: local,
        remoteText: remote,
        baseText: base,
        conflicts: [conflict],
      }),
    },
  };
}

function emptyPlaybookCounts(overrides: Partial<PlaybookDiffResult["counts"]> = {}) {
  return {
    synced: 0,
    "to-push": 0,
    "to-pull": 0,
    "remote-new": 0,
    "remote-deleted": 0,
    "merge-conflict": 0,
    ...overrides,
  };
}

describe("ContentMergePage Playbook adapter", () => {
  test("records per-file conflict choices and pulls only after every file resolves", async () => {
    const first = playbookFileConflict(
      "skills/topic/demo/a.md",
      "a local\n",
      "a remote\n",
      "a base\n"
    );
    const second = playbookFileConflict(
      "skills/topic/demo/b.md",
      "b local\n",
      "b remote\n",
      "b base\n"
    );
    const diff: PlaybookDiffResult = {
      status: "ready",
      repository: "IvanLi-CN/style-playbook-skills",
      ref: "main",
      commit: "remote-commit",
      localCommit: "local-commit",
      counts: emptyPlaybookCounts({ "merge-conflict": 1 }),
      items: [
        {
          key: "topic:demo",
          kind: "topic",
          slug: "demo",
          path: first.file.path,
          state: "merge-conflict",
          localHash: "local-demo",
          baselineHash: "base-demo",
          remoteHash: "remote-demo",
          conflicts: [first.conflict, second.conflict],
          files: [first.file, second.file],
        },
      ],
    };
    const getDiffSpy = spyOn(adminApi, "getPlaybookDiff").mockResolvedValue(diff);
    const pullSpy = spyOn(adminApi, "pullPlaybook").mockResolvedValue({
      batchId: "pull-1",
      status: "merged",
      revision: 7,
      conflicts: [],
    });
    const view = renderPlaybookMergePage();
    try {
      const firstCard = await waitFor(() => view.getByTestId(`file-card-${first.file.path}`));
      const secondCard = await waitFor(() => view.getByTestId(`file-card-${second.file.path}`));
      fireEvent.click(within(firstCard).getByText("三路"));
      await waitFor(() => expect(within(firstCard).getByTitle("采用远端")).toBeTruthy());
      fireEvent.click(within(firstCard).getByTitle("采用远端"));
      fireEvent.click(within(firstCard).getByText("保存"));
      await waitFor(() => expect(view.getByText(/已记录该文件裁决/)).toBeTruthy());
      expect(pullSpy).not.toHaveBeenCalled();
      const diffCallsBeforeResync = getDiffSpy.mock.calls.length;
      fireEvent.click(view.getByText("重新同步"));
      await waitFor(() =>
        expect(getDiffSpy.mock.calls.length).toBeGreaterThan(diffCallsBeforeResync)
      );

      fireEvent.click(within(secondCard).getByTitle("采用远端"));
      fireEvent.click(within(secondCard).getByText("保存"));
      await waitFor(() => expect(pullSpy).toHaveBeenCalledTimes(1));
      expect(pullSpy).toHaveBeenCalledWith({
        objects: [
          {
            kind: "topic",
            slug: "demo",
            resolutions: [
              { conflictId: first.conflict.id, choice: "remote" },
              { conflictId: second.conflict.id, choice: "remote" },
            ],
          },
        ],
      });
      await waitFor(() => expect(view.getByText(/已合并并写入内容库（revision 7）/)).toBeTruthy());
    } finally {
      getDiffSpy.mockRestore();
      pullSpy.mockRestore();
    }
  });

  test("saves a Playbook conflict from the default inline mode", async () => {
    const file = playbookFileConflict(
      "skills/topic/demo/TOPIC.md",
      "# Topic: Demo\n\nlocal text\n",
      "# Topic: Demo\n\nremote text\n",
      "# Topic: Demo\n\nbase text\n"
    );
    const diff: PlaybookDiffResult = {
      status: "ready",
      repository: "IvanLi-CN/style-playbook-skills",
      ref: "main",
      commit: "remote-commit",
      localCommit: "local-commit",
      counts: emptyPlaybookCounts({ "merge-conflict": 1 }),
      items: [
        {
          key: "topic:demo",
          kind: "topic",
          slug: "demo",
          path: file.file.path,
          state: "merge-conflict",
          localHash: "local-demo",
          baselineHash: "base-demo",
          remoteHash: "remote-demo",
          conflicts: [file.conflict],
          files: [file.file],
        },
      ],
    };
    const getDiffSpy = spyOn(adminApi, "getPlaybookDiff").mockResolvedValue(diff);
    const pullSpy = spyOn(adminApi, "pullPlaybook").mockResolvedValue({
      batchId: "pull-inline",
      status: "merged",
      revision: 9,
      conflicts: [],
    });
    const view = renderPlaybookMergePage();
    try {
      const card = await waitFor(() => view.getByTestId(`file-card-${file.file.path}`));
      await waitFor(() => expect(within(card).getByText("采用远端")).toBeTruthy());
      fireEvent.mouseDown(within(card).getByText("采用远端"));
      await waitFor(() => expect(within(card).queryByText("这一处差异")).toBeNull());
      fireEvent.click(within(card).getByText("保存"));
      await waitFor(() => expect(pullSpy).toHaveBeenCalledTimes(1));
      expect(pullSpy).toHaveBeenCalledWith({
        objects: [
          {
            kind: "topic",
            slug: "demo",
            resolutions: [{ conflictId: file.conflict.id, choice: "remote" }],
          },
        ],
      });
    } finally {
      getDiffSpy.mockRestore();
      pullSpy.mockRestore();
    }
  });

  test("maps accept, remove and resync to Playbook object pulls", async () => {
    const diff: PlaybookDiffResult = {
      status: "ready",
      repository: "IvanLi-CN/style-playbook-skills",
      ref: "main",
      commit: "remote-commit",
      localCommit: "local-commit",
      counts: emptyPlaybookCounts({ "remote-new": 1, "remote-deleted": 1 }),
      items: [
        {
          key: "topic:new",
          kind: "topic",
          slug: "new",
          path: "skills/topic/new/TOPIC.md",
          state: "remote-new",
          localHash: null,
          baselineHash: null,
          remoteHash: "remote-new",
          conflicts: [],
          files: [
            {
              path: "skills/topic/new/TOPIC.md",
              local: null,
              remote: "# Topic: New\n",
              base: null,
              regions: [],
            },
          ],
        },
        {
          key: "topic:old",
          kind: "topic",
          slug: "old",
          path: "skills/topic/old/TOPIC.md",
          state: "remote-deleted",
          localHash: "local-old",
          baselineHash: "base-old",
          remoteHash: null,
          conflicts: [],
          files: [
            {
              path: "skills/topic/old/TOPIC.md",
              local: "# Topic: Old\n",
              remote: null,
              base: "# Topic: Old\n",
              regions: [],
            },
          ],
        },
      ],
    };
    const getDiffSpy = spyOn(adminApi, "getPlaybookDiff").mockResolvedValue(diff);
    const pullSpy = spyOn(adminApi, "pullPlaybook").mockResolvedValue({
      batchId: "pull-2",
      status: "merged",
      revision: 8,
      conflicts: [],
    });
    const view = renderPlaybookMergePage();
    try {
      const newCard = await waitFor(() => view.getByTestId("file-card-skills/topic/new/TOPIC.md"));
      const oldCard = await waitFor(() => view.getByTestId("file-card-skills/topic/old/TOPIC.md"));
      fireEvent.click(within(newCard).getByText("接受远端新增"));
      await waitFor(() => expect(pullSpy).toHaveBeenCalledTimes(1));
      expect(pullSpy).toHaveBeenLastCalledWith({
        objects: [{ kind: "topic", slug: "new" }],
      });
      fireEvent.click(within(oldCard).getByText("确认远端删除"));
      await waitFor(() => expect(pullSpy).toHaveBeenCalledTimes(2));
      expect(pullSpy).toHaveBeenLastCalledWith({
        objects: [{ kind: "topic", slug: "old" }],
      });
      const beforeResync = getDiffSpy.mock.calls.length;
      fireEvent.click(view.getByText("重新同步"));
      await waitFor(() => expect(getDiffSpy.mock.calls.length).toBeGreaterThan(beforeResync));
    } finally {
      getDiffSpy.mockRestore();
      pullSpy.mockRestore();
    }
  });
});

describe("batch selection helpers", () => {
  test("selects only document rows whose state matches and drops media rows", () => {
    const rows = [
      { key: "blog/a.md", path: "blog/a.md", label: "文章" as const, item: repoItem() },
      {
        key: "blog/b.md",
        path: "blog/b.md",
        label: "文章" as const,
        item: repoItem({ path: "blog/b.md", contentId: "content-b", state: "to-pull" }),
      },
      {
        key: "blog/c.md",
        path: "blog/c.md",
        label: "文章" as const,
        item: repoItem({ path: "blog/c.md", contentId: null, state: "remote-new" }),
      },
      {
        key: "blog/assets/a.png",
        path: "blog/assets/a.png",
        label: "附件" as const,
        item: repoItem({ path: "blog/assets/a.png", contentId: "content-a", state: "to-push" }),
        media: { path: "blog/assets/a.png", missing: false },
      },
    ];
    expect(eligibleContentIds(rows, "to-push")).toEqual(["content-a"]);
    expect(eligibleContentIds(rows, "to-pull")).toEqual(["content-b"]);
    expect(eligibleContentIds(rows, "merge-conflict")).toEqual([]);
  });

  test("deduplicates object ids shared by multiple changed files", () => {
    const rows = [
      { key: "a.md", path: "a.md", label: "执念" as const, item: repoItem({ path: "a.md" }) },
      { key: "b.md", path: "b.md", label: "执念" as const, item: repoItem({ path: "b.md" }) },
    ];
    expect(eligibleContentIds(rows, "to-push")).toEqual(["content-a"]);
  });

  test("keeps only still-actionable content ids after a refresh", () => {
    const next = pruneActionableSelection(
      ["content-a", "content-b", "content-c", "content-d"],
      [
        repoItem({ contentId: "content-a", state: "to-push" }),
        repoItem({ path: "blog/b.md", contentId: "content-b", state: "to-pull" }),
        repoItem({ path: "blog/c.md", contentId: "content-c", state: "synced" }),
        repoItem({ path: "blog/d.md", contentId: "content-d", state: "remote-deleted" }),
      ]
    );
    expect([...next]).toEqual(["content-a", "content-b"]);
  });
});

describe("FileTaskChip", () => {
  const item = (overrides: Partial<ContentTaskItem> = {}): ContentTaskItem => ({
    path: "blog/a.md",
    contentId: "content-a",
    kind: "post",
    status: "running",
    reason: null,
    error: null,
    mediaTotal: 0,
    mediaProcessed: 0,
    mediaFailed: 0,
    retryable: false,
    updatedAt: Date.now(),
    ...overrides,
  });

  for (const [status, label] of [
    ["uploaded", "已上传"],
    ["success", "成功"],
    ["skipped", "跳过"],
    ["blocked", "需处理"],
    ["conflict", "冲突"],
    ["failed", "失败"],
  ] as const) {
    test(`renders the ${status} file status in Chinese`, () => {
      const { getByTestId, getByText } = render(<FileTaskChip item={item({ status })} />);
      expect(getByTestId("file-card-task-status").getAttribute("data-task-item-status")).toBe(
        status
      );
      expect(getByText(label)).toBeTruthy();
    });
  }

  test("shows media progress only when the item carries attachments", () => {
    const { getByTestId, rerender } = render(
      <FileTaskChip item={item({ status: "success", mediaTotal: 3, mediaProcessed: 2 })} />
    );
    expect(getByTestId("file-card-task-status").textContent).toContain("附件 2/3");
    rerender(<FileTaskChip item={item({ status: "success" })} />);
    expect(getByTestId("file-card-task-status").textContent).not.toContain("附件");
  });
});
