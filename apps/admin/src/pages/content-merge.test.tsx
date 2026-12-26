import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";

const noop = () => undefined;

import type {
  ContentRepoDiffPayload,
  ContentRepoSyncItem,
  ContentTaskItem,
} from "@/lib/admin-api-client";
import { buildPlaybookMergeRegions } from "@/lib/playbook/merge-regions";
import type { ContentMergeHandle } from "~/components/content-merge-handle";
import {
  ContentRepoDiffView,
  eligibleContentIds,
  FileTaskChip,
  pruneActionableSelection,
} from "./content-merge";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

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
