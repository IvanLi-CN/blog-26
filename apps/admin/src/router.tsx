import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";
import { AppShell } from "~/components/app-shell";
import { AiUsagePage } from "~/pages/ai-usage";
import { CommentsPage } from "~/pages/comments";
import { ContentSyncPage } from "~/pages/content-sync";
import { ContentSyncMergePage } from "~/pages/content-sync-merge";
import { DashboardPage } from "~/pages/dashboard";
import { EditorPage } from "~/pages/editor";
import { GithubBindingPage } from "~/pages/github-binding";
import { HistoryPage } from "~/pages/history";
import { HistoryRevisionPage } from "~/pages/history-revision";
import { normalizeHistorySearch } from "~/pages/history-shared";
import { LlmSettingsPage } from "~/pages/llm-settings";
import { AdminLoginPage } from "~/pages/login";
import { OidcSettingsPage } from "~/pages/oidc-settings";
import { PatsPage } from "~/pages/pats";
import { PlaybookPage } from "~/pages/playbook";
import { PostsPage } from "~/pages/posts";
import { MemoPreviewPage, PostPreviewPage } from "~/pages/preview";
import { ProjectStatusPage } from "~/pages/project-status";
import { ScheduleDetailPage } from "~/pages/schedule-detail";
import { ScheduleRunDetailPage } from "~/pages/schedule-run-detail";
import { SchedulesPage } from "~/pages/schedules";
import { SiteFeaturesPage } from "~/pages/site-features";
import { TagIconsPage } from "~/pages/tag-icons";
import { TagsPage } from "~/pages/tags";
import { UsersPage } from "~/pages/users";

const rootRoute = createRootRoute({
  component: AppShell,
  notFoundComponent: () => (
    <div className="rounded-2xl border border-border bg-card p-10 text-center">
      <h1 className="text-3xl font-semibold">页面不存在</h1>
      <p className="mt-3 text-sm text-muted-foreground">这个后台路由没有匹配到内容。</p>
    </div>
  ),
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    if (typeof window !== "undefined") {
      const returnTo = new URLSearchParams(window.location.search).get("returnTo");
      if (returnTo === "/share") {
        throw redirect({ href: returnTo });
      }
    }
    throw redirect({ to: "/dashboard" });
  },
});

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "dashboard",
  component: DashboardPage,
});
const postsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "posts",
  component: PostsPage,
});
const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "posts/editor",
  component: EditorPage,
});
const commentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "comments",
  component: CommentsPage,
});
const githubBindingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "github-binding",
  component: GithubBindingPage,
});
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "login",
  component: AdminLoginPage,
});
const contentMergeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "content-merge",
  beforeLoad: () => {
    throw redirect({ to: "/content-sync/$source/merge", params: { source: "blog" }, search: true });
  },
});
const contentSyncRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "content-sync",
  component: ContentSyncPage,
});
const contentSyncMergeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "content-sync/$source/merge",
  component: ContentSyncMergePage,
  beforeLoad: ({ params }) => {
    if (params.source !== "blog" && params.source !== "playbook") {
      throw redirect({
        to: "/content-sync/$source/merge",
        params: { source: "blog" },
        search: true,
      });
    }
  },
});
const contentSyncMergeLegacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "content-sync/merge",
  beforeLoad: ({ search }) => {
    const source = (search as { source?: unknown }).source === "playbook" ? "playbook" : "blog";
    throw redirect({ to: "/content-sync/$source/merge", params: { source }, search: true });
  },
});
const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "history",
  component: HistoryPage,
  validateSearch: normalizeHistorySearch,
});
const historyRevisionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "history/$revisionId",
  component: HistoryRevisionPage,
  validateSearch: normalizeHistorySearch,
});
const playbookRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "playbook",
  component: PlaybookPage,
});
const schedulesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "schedules",
  component: SchedulesPage,
});
const projectStatusRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "project-status",
  component: ProjectStatusPage,
});
const scheduleDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "schedules/$key",
  component: ScheduleDetailPage,
});
const scheduleRunRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "schedules/runs/$id",
  component: ScheduleRunDetailPage,
});
const tagsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "tags",
  component: TagsPage,
});
const tagIconsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "tag-icons",
  component: TagIconsPage,
});
const patsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "pats",
  component: PatsPage,
});
const llmSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "llm-settings",
  component: LlmSettingsPage,
});
const oidcSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "oidc-settings",
  component: OidcSettingsPage,
});
const siteFeaturesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "site-features",
  component: SiteFeaturesPage,
});
const usersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "users",
  component: UsersPage,
});
const aiUsageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "ai-usage",
  component: AiUsagePage,
});
const postPreviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "preview/posts/$slug",
  component: PostPreviewPage,
});
const memoPreviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "preview/memos/$slug",
  component: MemoPreviewPage,
});

const dataSyncAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "data-sync",
  beforeLoad: () => {
    throw redirect({ to: "/content-sync" });
  },
});

const cacheAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "cache",
  beforeLoad: () => {
    throw redirect({ to: "/content-sync" });
  },
});

export const routeTree = rootRoute.addChildren([
  indexRoute,
  dashboardRoute,
  postsRoute,
  editorRoute,
  commentsRoute,
  githubBindingRoute,
  loginRoute,
  contentMergeRoute,
  contentSyncRoute,
  contentSyncMergeRoute,
  contentSyncMergeLegacyRoute,
  historyRoute,
  historyRevisionRoute,
  playbookRoute,
  schedulesRoute,
  projectStatusRoute,
  scheduleDetailRoute,
  scheduleRunRoute,
  tagsRoute,
  tagIconsRoute,
  patsRoute,
  llmSettingsRoute,
  oidcSettingsRoute,
  siteFeaturesRoute,
  usersRoute,
  aiUsageRoute,
  postPreviewRoute,
  memoPreviewRoute,
  dataSyncAliasRoute,
  cacheAliasRoute,
]);

export const router = createRouter({
  routeTree,
  basepath: "/admin",
  defaultPreload: "intent",
  scrollRestoration: true,
  notFoundMode: "root",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
