#!/usr/bin/env bun

/**
 * Content file garbage collection.
 *
 *   bun scripts/content-files-gc.ts              # dry run
 *   bun scripts/content-files-gc.ts --apply      # delete unreferenced files
 *   bun scripts/content-files-gc.ts --grace-hours=48
 *   bun scripts/content-files-gc.ts --rebuild-roots  # rebuild revision roots first
 *
 * Revision roots are read from `content_revision_files`, so applying deletion
 * always sees the bytes an unexpired revision still pins.
 */
import { initializeDB } from "@/lib/db";
import { CONTENT_FILE_GC_GRACE_MS, runContentFileGc } from "@/server/services/content-file-gc";
import { rebuildContentRevisionFiles } from "@/server/services/content-revision-service";

const args = process.argv.slice(2);
const unknown = args.filter(
  (arg) => arg !== "--apply" && arg !== "--rebuild-roots" && !arg.startsWith("--grace-hours=")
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

await initializeDB();
// Deletion never trusts a stale root set: it rebuilds roots first and aborts when a
// payload cannot be parsed, so the bytes an unexpired revision pins are always held.
if (!dryRun || args.includes("--rebuild-roots")) {
  console.log(JSON.stringify({ rebuiltRoots: rebuildContentRevisionFiles() }, null, 2));
}
const report = await runContentFileGc({ dryRun, graceMs });
console.log(JSON.stringify(report, null, 2));
// A ref without a file record means the index no longer explains those
// bytes: the same corrupted state fails `content:files:rebuild`.
if (report.failed.length > 0 || report.missingRefs.length > 0) process.exitCode = 1;
