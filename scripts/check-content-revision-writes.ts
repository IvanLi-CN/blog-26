import { Glob } from "bun";

/**
 * Content writes must record a revision in the same block, or say why they do not.
 * The check is per call site: a recorder elsewhere in the file does not cover a new
 * write, and a mention inside a comment or string does not count either. A recorder
 * anywhere in the innermost block counts, including one in a nested helper.
 */
const CONTENT_TABLES = "posts|playbookContentObjects|playbookDrafts";
/**
 * Cheap file prefilter. It must also list the snake_case names `RAW_WRITE` matches,
 * or a file writing only raw SQL is skipped before that scan runs.
 */
const TABLE_MENTION = new RegExp(`${CONTENT_TABLES}|playbook_content_objects|playbook_drafts`);
/** An aliased import hides the table name from the write pattern below. */
const TABLE_ALIAS = new RegExp(String.raw`\b(?:${CONTENT_TABLES})\s+as\s+[A-Za-z_$]`, "u");

/** Direct recorders and the indirect one that passes `revision` into the writer. */
const RECORDERS = [
  "recordContentRevision(",
  "recordDraftRevision(",
  "recordPlaybookRevision(",
  "revision: { changeKind:",
];

/** Inline opt-out for a write that is genuinely not an authored content mutation. */
const EXEMPT_MARKER = "revision-exempt:";

/** Whole-file exemptions for modules whose content write is not an authored change. */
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

const WRITE = new RegExp(
  String.raw`\.(?:insert|update|delete)\(\s*(?:${CONTENT_TABLES})\s*\)`,
  "gu"
);

/** Raw SQL that writes a content table, which no drizzle call site would reveal. */
const RAW_WRITE =
  /(?:\.run|\.exec|\.prepare)\(\s*[`"']\s*(?:insert\s+(?:into\s+)?|update\s+|delete\s+from\s+)(posts|playbook_content_objects|playbook_drafts)\b/giu;

/**
 * Blank comments and string bodies while keeping every index in place, so braces
 * inside them never look like code and line numbers stay true.
 */
function stripNonCode(source: string, blankStrings = true): string {
  const out = source.split("");
  let index = 0;
  const blank = (from: number, to: number) => {
    for (let cursor = from; cursor < to; cursor += 1) if (out[cursor] !== "\n") out[cursor] = " ";
  };
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", index);
      const stop = end === -1 ? source.length : end;
      blank(index, stop);
      index = stop;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end === -1 ? source.length : end + 2;
      blank(index, stop);
      index = stop;
      continue;
    }
    if (blankStrings && (char === '"' || char === "'" || char === "`")) {
      let cursor = index + 1;
      while (cursor < source.length) {
        if (source[cursor] === "\\") {
          cursor += 2;
          continue;
        }
        if (source[cursor] === char) break;
        cursor += 1;
      }
      blank(index + 1, Math.min(cursor, source.length));
      index = cursor + 1;
      continue;
    }
    index += 1;
  }
  return out.join("");
}

/** Every `{...}` range, so a write can be matched to the innermost block holding it. */
function blockRanges(code: string): Array<{ start: number; end: number }> {
  const stack: number[] = [];
  const ranges: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < code.length; index += 1) {
    if (code[index] === "{") stack.push(index);
    else if (code[index] === "}") {
      const start = stack.pop();
      if (start !== undefined) ranges.push({ start, end: index });
    }
  }
  return ranges;
}

const files = await Array.fromAsync(new Glob("src/**/*.ts").scan(process.cwd()));
const violations: string[] = [];

for (const file of files.sort()) {
  if (file.includes(".test.")) continue;
  if (EXEMPT.has(file)) continue;
  const source = await Bun.file(file).text();
  if (!TABLE_MENTION.test(source)) continue;
  const code = stripNonCode(source);
  // Raw SQL lives inside a string, which `code` blanks: this copy keeps strings.
  const commentFree = stripNonCode(source, false);
  const lines = source.split("\n");
  const blocks = blockRanges(code);
  const reported = new Set<number>();

  const lineOf = (position: number) => code.slice(0, position).split("\n").length - 1;
  const exemptAt = (line: number) =>
    (lines[line] ?? "").includes(EXEMPT_MARKER) || (lines[line - 1] ?? "").includes(EXEMPT_MARKER);
  const report = (line: number, detail: string) => {
    if (reported.has(line)) return;
    reported.add(line);
    violations.push(`${file}:${line + 1}: ${detail}`);
  };

  for (const match of code.matchAll(WRITE)) {
    const position = match.index ?? 0;
    const line = lineOf(position);
    if (exemptAt(line)) continue;
    const scope = blocks
      .filter((block) => block.start < position && block.end > position)
      .sort((left, right) => right.start - left.start)[0];
    // The block is matched in stripped code, so a comment or string that merely
    // mentions a recorder cannot cover the write.
    const scopeText = scope ? code.slice(scope.start, scope.end + 1) : code;
    if (!RECORDERS.some((recorder) => scopeText.includes(recorder)))
      report(line, `content-table write ${match[0]} without a revision recorder in its block`);
  }

  // A statement split across lines still starts at its call site; the regex sees
  // the whole file, so a multi-line template string cannot hide it.
  for (const match of commentFree.matchAll(RAW_WRITE)) {
    const line = lineOf(match.index ?? 0);
    if (!exemptAt(line)) report(line, "raw SQL write to a content table");
  }

  // An alias would make `db.update(renamed).…` invisible to the scan above, so the
  // import itself is the violation: import the table under its own name.
  for (const [line, text] of lines.entries()) {
    if (TABLE_ALIAS.test(text) && !exemptAt(line))
      report(line, "content table imported under an alias the write scan cannot follow");
  }
}

if (violations.length > 0) {
  console.error("Content tables are written without a revision recorder:");
  for (const violation of violations) console.error(`  ${violation}`);
  console.error(
    `Record a revision beside the write, add a "${EXEMPT_MARKER} <reason>" comment, or exempt the file with a reason.`
  );
  process.exit(1);
}
