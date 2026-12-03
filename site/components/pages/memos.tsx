import { PublicMemoComposerIsland, usePublicMemoAuth } from "@console-memo-authoring";
import type { loadmemos } from "../../lib/page-data/memos";
import MemoTimeline from "../MemoTimeline";
export default function MemosPage(data: Awaited<ReturnType<typeof loadmemos>>) {
  const {
    isConsoleWebDemo,
    isMemoListWebDemo,
    snapshot,
    isConsoleRuntime,
    initialIsAdmin,
    initialAuthorMemos,
    initialEditSlug,
    initialMemosHasMore,
    initialMemosNextCursor,
    initialMemosHasNewer,
    initialMemosPreviousCursor,
    initialMemosError,
    localSourceEnabled,
    localMemoRootPath,
    renderedMemos,
    renderedMemosHasMore,
    renderedMemosNextCursor,
  } = data;
  // The page arrives with the identity the server resolved, but the Demo lets the
  // operator change it afterwards. Follow the live session so an upgrade mounts
  // the admin authoring surface and a downgrade falls back without a reload.
  const { isAdmin } = usePublicMemoAuth(initialIsAdmin);
  const memoAuthoringPage = isConsoleRuntime || isMemoListWebDemo;
  // Keep the island mounted when the page arrived as admin: it owns the public
  // timeline shown after a downgrade, so unmounting it would strand the page on
  // server data that no longer applies.
  const mountMemoAuthoring = memoAuthoringPage && (isAdmin || initialIsAdmin);

  return (
    <section className="nature-container memo-stream-page px-1 py-8 sm:px-6 sm:py-12 lg:py-16">
      <div className="mb-8 text-center sm:mb-12">
        <span className="nature-kicker justify-center">
          {isMemoListWebDemo ? "Interactive Web Demo" : "Flow Notes"}
        </span>
        <h1 className="nature-title mt-4 text-4xl sm:text-5xl lg:text-6xl">Memos</h1>
        <p className="nature-muted mx-auto mt-4 max-w-2xl text-base sm:text-lg">
          {isMemoListWebDemo
            ? "本地模拟数据默认从最新记录开始；切换预设可测试中段双向加载与卡片定位。"
            : "记录想法、灵感和日常思考的快速笔记"}
        </p>
      </div>

      {mountMemoAuthoring ? (
        <PublicMemoComposerIsland
          initialIsAdmin={initialIsAdmin}
          initialMemos={initialAuthorMemos}
          refreshOnMount={isConsoleWebDemo}
          initialEditSlug={initialEditSlug}
          initialHasMore={initialMemosHasMore}
          initialNextCursor={initialMemosNextCursor}
          initialHasNewer={initialMemosHasNewer}
          initialPreviousCursor={initialMemosPreviousCursor}
          localSourceEnabled={localSourceEnabled}
          localMemoRootPath={localMemoRootPath}
        />
      ) : null}

      {!mountMemoAuthoring ? (
        <MemoTimeline
          source={isMemoListWebDemo ? "demo" : isConsoleRuntime ? "database" : "snapshot"}
          initialMemos={renderedMemos}
          initialHasMore={renderedMemosHasMore}
          initialNextCursor={renderedMemosNextCursor}
          initialHasNewer={isConsoleRuntime || isMemoListWebDemo ? initialMemosHasNewer : false}
          initialPreviousCursor={
            isConsoleRuntime || isMemoListWebDemo ? initialMemosPreviousCursor : null
          }
          initialError={initialMemosError}
          snapshotVersion={isConsoleRuntime ? undefined : snapshot?.generatedAt}
          iconMap={snapshot?.tags.tagIconMap ?? {}}
          iconSvgMap={snapshot?.tags.tagIconSvgMap ?? {}}
        />
      ) : null}
    </section>
  );
}
