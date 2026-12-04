#!/usr/bin/env bun

/**
 * 清除管理员 OIDC 绑定。
 *
 * 用法：
 *   bun run admin:oidc:reset --force
 */

import { resetAdminOidcBinding } from "@/lib/admin-oidc";
import { loadWorktreeEnvFileIfPresent } from "@/lib/worktree-env";

loadWorktreeEnvFileIfPresent();

if (!process.argv.includes("--force")) {
  console.error("Refusing to reset the administrator OIDC binding without --force.");
  console.error("Usage: bun run admin:oidc:reset --force");
  process.exit(2);
}

const result = await resetAdminOidcBinding();
console.log(
  result.removed === 0
    ? "No administrator OIDC binding was present."
    : `Removed ${result.removed} administrator OIDC binding(s).`
);
