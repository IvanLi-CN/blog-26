import { createTRPCRouter } from "../../trpc";
import { adminCommentsRouter } from "./comments";
import { adminContentHistoryRouter } from "./content-history";
import { adminContentRepoRouter } from "./content-repo";
import { adminContentSyncRouter } from "./content-sync";
import { adminDashboardRouter } from "./dashboard";
import { filesRouter } from "./files";
import { adminGithubBindingRouter } from "./github-binding";
import { adminJobsRouter } from "./jobs";
import { adminPersonalAccessTokensRouter } from "./personal-access-tokens";
import { adminPostsRouter } from "./posts";
import { adminProjectStatusRouter } from "./project-status";
import { adminVectorizeRouter } from "./vectorize";

/**
 * 管理员路由
 * 整合所有管理员功能的子路由
 */
export const adminRouter = createTRPCRouter({
  dashboard: adminDashboardRouter,
  posts: adminPostsRouter,
  comments: adminCommentsRouter,
  githubBinding: adminGithubBindingRouter,
  contentSync: adminContentSyncRouter,
  contentRepo: adminContentRepoRouter,
  contentHistory: adminContentHistoryRouter,
  vectorize: adminVectorizeRouter,
  jobs: adminJobsRouter,
  files: filesRouter,
  personalAccessTokens: adminPersonalAccessTokensRouter,
  projectStatus: adminProjectStatusRouter,
});
