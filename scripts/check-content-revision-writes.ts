import { Glob } from "bun";

/**
 * Content writes must either record a revision or be listed here with a reason.
 * This is a boundary guard, not a proof of coverage: it fails when a file starts
 * writing content tables without the history recorder or an explicit exemption.
 */
/** Direct recorders and indirect ones that pass `revision` into the content writer. */
const RECORDERS = [
  "recordContentRevision(",
  "recordDraftRevision(",
  "recordPlaybookRevision(",
  "revision: {",
];

const WRITE_PATTERN =
  /\.(insert|update|delete)\(\s*(posts|playbookContentObjects|playbookDrafts)\s*\)/gu;

const EXEMPT = new Map<string, string>([
  ["src/lib/content-sources/manager.ts", "local content sync replaces the snapshot as a whole"],
  ["src/server/clipping/service.ts", "clipping marks an existing row, not authored content"],
  ["src/server/routers/admin/files.ts", "file snapshot restore rewrites the whole table"],
  ["src/server/services/content-cutover.ts", "one-off cutover import"],
  ["src/server/services/content-file-index.ts", "media manifest repair on an existing row"],
  [
    "src/server/services/playbook-action-store.ts",
    "low-level draft writer used by the recording action layer",
  ],
  [
    "src/server/services/tag-rename-service.ts",
    "global tag identity move; tags are not revisioned",
  ],
]);

const files = await Array.fromAsync(new Glob("src/**/*.ts").scan(process.cwd()));
const violations: string[] = [];

for (const file of files.sort()) {
  if (file.includes(".test.") || file.startsWith("src/server/services/content-revision-service.ts"))
    continue;
  const source = await Bun.file(file).text();
  if (!WRITE_PATTERN.test(source)) continue;
  WRITE_PATTERN.lastIndex = 0;
  if (EXEMPT.has(file)) continue;
  if (RECORDERS.some((recorder) => source.includes(recorder))) continue;
  violations.push(file);
}

if (violations.length > 0) {
  console.error("Content tables are written without a revision recorder:");
  for (const file of violations) console.error(`  ${file}`);
  console.error("Record a revision in the write path or add the file to EXEMPT with a reason.");
  process.exit(1);
}
