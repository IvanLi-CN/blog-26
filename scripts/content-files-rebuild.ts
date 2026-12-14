#!/usr/bin/env bun

/**
 * Rebuild `content_file_refs` from content media manifests.
 *
 *   bun scripts/content-files-rebuild.ts                       # dry run
 *   bun scripts/content-files-rebuild.ts --apply               # replace the index
 *   bun scripts/content-files-rebuild.ts --apply --allow-skipped
 *
 * The rebuild never reads path bytes and never creates file records. Content
 * without a manifest is reported and skipped; `--apply` refuses to run while
 * any such content still holds media, because dropping its refs would expose
 * those bytes to the next GC.
 */
import { initializeDB } from "@/lib/db";
import { rebuildContentFileRefs } from "@/server/services/content-file-index";

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== "--apply" && arg !== "--allow-skipped");
if (unknown.length > 0) {
  console.error(`Unrecognized arguments: ${unknown.join(", ")}`);
  process.exit(2);
}
const dryRun = !args.includes("--apply");

await initializeDB();
const preview = rebuildContentFileRefs({ dryRun: true });
if (!dryRun && preview.skipped > 0 && !args.includes("--allow-skipped")) {
  console.error(
    `Refusing --apply: ${preview.skipped} content(s) still hold media but lost their manifest. Restore the manifests or pass --allow-skipped.`
  );
  process.exit(2);
}
const report = dryRun ? preview : rebuildContentFileRefs();
console.log(JSON.stringify(report, null, 2));
// A manifest entry without a file record loses its ref: the index no longer
// protects those bytes, so the command reports it.
if (report.missingFiles.length > 0) process.exitCode = 1;
