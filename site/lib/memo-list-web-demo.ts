import { getClippingWebDemoMemo } from "../../src/lib/clipping-web-demo";
import type { WebDemoDataMode, WebDemoScene } from "../../src/lib/web-demo-runtime";
import { WEB_DEMO_CLIPPING_SLUG } from "../../src/lib/web-demo-runtime";
import type { PublicMemoRecord } from "../../src/public-site/snapshot";
import { MEMO_LIST_WEB_DEMO_FIXTURES } from "./memo-list-web-demo-fixtures";

export const MEMO_LIST_WEB_DEMO_TOTAL = 2400;
export const MEMO_LIST_WEB_DEMO_INITIAL_START = 1180;
export const MEMO_LIST_WEB_DEMO_INITIAL_COUNT = 40;
export const MEMO_LIST_WEB_DEMO_PAGE_SIZE = 10;
export const MEMO_LIST_WEB_DEMO_DELAY_MS = 600;

// Lead the newest page with one of each rich surface so the Memo stream shows
// its actual layout range before the reader scrolls. The remaining fixtures
// keep their original order after these showcase entries.
const NEWEST_SHOWCASE_ORDER = [
  23, 28, 25, 24, 20, 21, 22, 26, 27, 29, 30, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  16, 17, 18, 19,
];

export type MemoListWebDemoDirection = "newer" | "older";

export type MemoListWebDemoPage = {
  memos: PublicMemoRecord[];
  hasMore: boolean;
  nextCursor: string | null;
  hasPrevious: boolean;
  previousCursor: string | null;
};

export type MemoListWebDemoState = {
  scene: WebDemoScene;
  data: WebDemoDataMode;
};

function clampStart(start: number) {
  return Math.max(0, Math.min(MEMO_LIST_WEB_DEMO_TOTAL, Math.trunc(start)));
}

function createMemo(index: number): PublicMemoRecord {
  if (process.env.PUBLIC_WEB_DEMO_BUILD === "true" && index === MEMO_LIST_WEB_DEMO_INITIAL_START)
    return getClippingWebDemoMemo();
  const number = index + 1;
  const suffix = String(number).padStart(4, "0");
  const excerpts = [
    `这是第 ${suffix} 条本地模拟闪念，用来观察靠近列表边界时页面如何自动读取下一页。`,
    `第 ${suffix} 条记录有更长一些的正文，用于模拟不同卡片高度。虚拟列表会测量真实内容高度，并在向上插入较新记录时保持正在阅读的卡片位置。这里的数据固定生成，不会写入数据库。`,
    `Web Demo 样例 ${suffix}：游标页之间保持连续顺序，卡片高度、标签数量与正文长度会按记录编号变化。\n\n第二段内容用于让滚动距离更接近日常浏览。`,
    `第 ${suffix} 条模拟记录。列表继续使用正式页面中的闪念卡片与主题样式。`,
  ];
  const createdAt = new Date(Date.UTC(2026, 8, 30, 12) - index * 60 * 60 * 1000).toISOString();
  const fixture = MEMO_LIST_WEB_DEMO_FIXTURES[index];
  const tags = fixture ? [...fixture.tags] : ["Web Demo", `列表/样例-${(index % 9) + 1}`];

  return {
    id: `memo-web-demo-${suffix}`,
    slug: `memo-web-demo-${suffix}`,
    title: fixture ? fixture.title : `时间线样例 ${suffix}`,
    excerpt: fixture?.excerpt ?? excerpts[index % excerpts.length] ?? excerpts[0] ?? "",
    content: fixture?.content ?? excerpts[index % excerpts.length] ?? "",
    tags,
    inlineTags: tags,
    isPublic: true,
    createdAt,
    publishedAt: null,
    updatedAt: null,
    dataSource: "web-demo",
    filePath: `demo/memos/${suffix}.md`,
    image: null,
    media: { primary: null, cover: null, content: [], attachments: [] },
  };
}

function createPage(start: number, count: number): PublicMemoRecord[] {
  const first = clampStart(start);
  const end = Math.min(MEMO_LIST_WEB_DEMO_TOTAL, first + count);
  return Array.from({ length: end - first }, (_, offset) => createMemo(first + offset));
}

export function getMemoListWebDemoRecord(slug: string): PublicMemoRecord | null {
  const match = /^memo-web-demo-(\d{4})$/.exec(slug);
  const number = match?.[1] ? Number(match[1]) : Number.NaN;
  if (!Number.isInteger(number) || number < 1 || number > MEMO_LIST_WEB_DEMO_TOTAL) return null;
  return createMemo(number - 1);
}

export function getMemoListWebDemoRecords(): PublicMemoRecord[] {
  return createPage(0, MEMO_LIST_WEB_DEMO_TOTAL);
}

export function getMemoListWebDemoInitialPage(): MemoListWebDemoPage {
  return getMemoListWebDemoInitialPageForState({ scene: "memo-middle", data: "fixture" });
}

function emptyPage(): MemoListWebDemoPage {
  return {
    memos: [],
    hasMore: false,
    nextCursor: null,
    hasPrevious: false,
    previousCursor: null,
  };
}

export function getMemoListWebDemoInitialPageForState(
  state: MemoListWebDemoState
): MemoListWebDemoPage {
  if (state.data === "empty") return emptyPage();

  const start =
    state.scene === "memo-newest"
      ? 0
      : state.scene === "memo-oldest"
        ? MEMO_LIST_WEB_DEMO_TOTAL - MEMO_LIST_WEB_DEMO_INITIAL_COUNT
        : MEMO_LIST_WEB_DEMO_INITIAL_START;
  const count =
    state.data === "dense"
      ? 80
      : state.scene === "memo-newest"
        ? MEMO_LIST_WEB_DEMO_FIXTURES.length
        : MEMO_LIST_WEB_DEMO_INITIAL_COUNT;
  const end = Math.min(MEMO_LIST_WEB_DEMO_TOTAL, start + count);
  const memos = createPage(start, count);
  const orderedMemos =
    state.scene === "memo-newest"
      ? [
          ...NEWEST_SHOWCASE_ORDER.filter((index) => index < memos.length).map(
            (index) => memos[index]
          ),
          ...memos.filter((_, index) => !NEWEST_SHOWCASE_ORDER.includes(index)),
        ].filter((memo): memo is PublicMemoRecord => Boolean(memo))
      : memos;

  return {
    // The newest page leads with the clipping capability record so the public
    // list demonstrates the captured-source surface without hiding the
    // paginated Memo stream. This record is not part of the generated cursor
    // sequence and is not repeated by older pages.
    memos:
      state.scene === "memo-newest" ? [getClippingWebDemoMemo(), ...orderedMemos] : orderedMemos,
    hasMore: end < MEMO_LIST_WEB_DEMO_TOTAL,
    nextCursor: end < MEMO_LIST_WEB_DEMO_TOTAL ? String(end) : null,
    hasPrevious: start > 0,
    previousCursor: start > 0 ? String(Math.max(0, start - MEMO_LIST_WEB_DEMO_PAGE_SIZE)) : null,
  };
}

export function getMemoListWebDemoCursorPage(
  cursor: string | null,
  direction: MemoListWebDemoDirection
) {
  const parsedStart = cursor === null ? Number.NaN : Number(cursor);
  const start = Number.isSafeInteger(parsedStart)
    ? clampStart(parsedStart)
    : MEMO_LIST_WEB_DEMO_TOTAL;
  const end = Math.min(MEMO_LIST_WEB_DEMO_TOTAL, start + MEMO_LIST_WEB_DEMO_PAGE_SIZE);
  const memos = createPage(start, MEMO_LIST_WEB_DEMO_PAGE_SIZE).filter(
    (memo) => memo.slug !== WEB_DEMO_CLIPPING_SLUG
  );

  if (direction === "newer") {
    return {
      memos,
      hasMore: start > 0,
      previousCursor: start > 0 ? String(Math.max(0, start - MEMO_LIST_WEB_DEMO_PAGE_SIZE)) : null,
    };
  }

  return {
    memos,
    hasMore: end < MEMO_LIST_WEB_DEMO_TOTAL,
    nextCursor: end < MEMO_LIST_WEB_DEMO_TOTAL ? String(end) : null,
  };
}
