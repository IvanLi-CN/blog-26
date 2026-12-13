#!/usr/bin/env bun

/**
 * Content file garbage collection.
 *
 *   bun scripts/content-files-gc.ts              # dry run
 *   bun scripts/content-files-gc.ts --apply      # delete unreferenced files
 *   bun scripts/content-files-gc.ts --grace-hours=48
 *
 * Run after content revision cleanup so unexpired revision roots can be passed
 * by that job; this CLI has no revision table to read yet.
 */
import { initializeDB } from "@/lib/db";
import { CONTENT_FILE_GC_GRACE_MS, runContentFileGc } from "@/server/services/content-file-gc";

const args = new Set(process.argv.slice(2));
const dryRun = !args.has("--apply");
const graceArg = [...args].find((arg) => arg.startsWith("--grace-hours="));
const graceHours = graceArg ? Number(graceArg.split("=")[1]) : NaN;
const graceMs =
  Number.isFinite(graceHours) && graceHours >= 0
    ? graceHours * 60 * 60 * 1000
    : CONTENT_FILE_GC_GRACE_MS;

await initializeDB();
const report = await runContentFileGc({ dryRun, graceMs });
console.log(JSON.stringify(report, null, 2));
