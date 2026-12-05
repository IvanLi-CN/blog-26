#!/usr/bin/env bun

/**
 * Clear the administrator OIDC binding.
 *
 * Usage:
 *   bun run admin:oidc:reset --force
 */

import { resetAdminOidcBinding } from "@/lib/admin-oidc";
import { loadWorktreeEnvFileIfPresent } from "@/lib/worktree-env";

loadWorktreeEnvFileIfPresent();

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(`Clear the administrator OIDC binding.

Usage:
  bun run admin:oidc:reset --force

The reset removes the (issuer, subject) binding and records an audit event.
The next login matching ADMIN_EMAIL can bind again.`);
  process.exit(0);
}

if (!args.includes("--force")) {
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
