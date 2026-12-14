#!/usr/bin/env bun

/**
 * Rebuild `content_file_refs` from content media manifests.
 *
 *   bun scripts/content-files-rebuild.ts
 *
 * The rebuild never reads path bytes and never creates file records. Content
 * without a manifest is reported and skipped; use the migration backfill for
 * legacy rows.
 */
import { initializeDB } from "@/lib/db";
import { rebuildContentFileRefs } from "@/server/services/content-file-index";

await initializeDB();
const report = rebuildContentFileRefs();
console.log(JSON.stringify(report, null, 2));
// `skipped` counts contents that still had media but lost their manifest: the
// rebuild drops their refs, so the index no longer protects those bytes.
if (report.missingFiles.length > 0 || report.skipped > 0) process.exitCode = 1;
