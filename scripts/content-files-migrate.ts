#!/usr/bin/env bun

/**
 * Dry-run the immutable file-record backfill.
 *
 *   bun scripts/content-files-migrate.ts
 *
 * The supported apply path is `bun run migrate`: it runs the same backfill and
 * records `content-files-v1` in `data_migrations`. This command never writes.
 */
import { initializeDB } from "@/lib/db";
import { backfillContentFiles } from "@/server/services/content-file-migration";

if (process.argv.includes("--apply")) {
  console.error("Use `bun run migrate` to apply the content file backfill.");
  process.exit(1);
}

await initializeDB();
const report = await backfillContentFiles({ apply: false });
console.log(JSON.stringify(report, null, 2));
if (report.issues.length > 0 || report.unresolvedRefs.length > 0) process.exitCode = 1;
