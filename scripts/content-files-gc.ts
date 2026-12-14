#!/usr/bin/env bun

/**
 * Content file garbage collection.
 *
 *   bun scripts/content-files-gc.ts              # dry run
 *   bun scripts/content-files-gc.ts --apply      # delete unreferenced files
 *   bun scripts/content-files-gc.ts --apply --allow-unrooted
 *   bun scripts/content-files-gc.ts --grace-hours=48
 *
 * The CLI cannot read the content-revision table yet. Applying deletion without
 * revision roots could remove bytes still pinned by an unexpired revision, so
 * `--apply` additionally requires `--allow-unrooted`.
 */
import { initializeDB } from "@/lib/db";
import { CONTENT_FILE_GC_GRACE_MS, runContentFileGc } from "@/server/services/content-file-gc";

const args = process.argv.slice(2);
const unknown = args.filter(
  (arg) => arg !== "--apply" && arg !== "--allow-unrooted" && !arg.startsWith("--grace-hours=")
);
if (unknown.length > 0) {
  console.error(`Unrecognized arguments: ${unknown.join(", ")}`);
  process.exit(2);
}
const dryRun = !args.includes("--apply");
const graceArgs = args.filter((arg) => arg.startsWith("--grace-hours="));
if (graceArgs.length > 1) {
  console.error("Pass --grace-hours at most once.");
  process.exit(2);
}
const graceArg = graceArgs[0];
let graceMs = CONTENT_FILE_GC_GRACE_MS;
if (graceArg) {
  const raw = graceArg.slice("--grace-hours=".length);
  if (!/^\d+$/u.test(raw)) {
    console.error("Invalid --grace-hours value; expected a non-negative integer.");
    process.exit(2);
  }
  graceMs = Number(raw) * 60 * 60 * 1000;
}
if (!dryRun && !args.includes("--allow-unrooted")) {
  console.error(
    "Refusing --apply without revision roots. Use --allow-unrooted only after confirming no unexpired content revision pins files."
  );
  process.exit(2);
}

await initializeDB();
const report = await runContentFileGc({ dryRun, graceMs });
console.log(JSON.stringify(report, null, 2));
// A ref without a file record means the index no longer explains those
// bytes: the same corrupted state fails `content:files:rebuild`.
if (report.failed.length > 0 || report.missingRefs.length > 0) process.exitCode = 1;
