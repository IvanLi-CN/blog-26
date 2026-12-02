#!/usr/bin/env bun

/**
 * Builds the public site's Chinese font payload from local npm packages.
 *
 * Every upstream unicode-range slice is preserved, so the published artifact
 * covers the full Noto CJK character set. Posts, memos, clippings, search
 * results, and UI copy added later render without rebuilding fonts or fetching
 * a third-party font service.
 *
 * The package publishes one variable WOFF2 per slice. Browsers fetch only the
 * slices whose unicode-range matches rendered text, so the full payload never
 * stalls first paint.
 */

import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const DEFAULT_OUTPUT_DIR = resolve(ROOT, "src/generated/public-fonts");
const DEFAULT_PUBLIC_DIR = resolve(ROOT, "public/fonts");

type FontSource = {
  id: string;
  family: string;
  packageName: string;
  packageDir: string;
};

const FONT_SOURCES: FontSource[] = [
  {
    id: "noto-sans-sc",
    family: "Noto Sans SC",
    packageName: "@fontsource-variable/noto-sans-sc",
    packageDir: resolve(ROOT, "node_modules/@fontsource-variable/noto-sans-sc"),
  },
  {
    id: "noto-serif-sc",
    family: "Noto Serif SC",
    packageName: "@fontsource-variable/noto-serif-sc",
    packageDir: resolve(ROOT, "node_modules/@fontsource-variable/noto-serif-sc"),
  },
];

type Slice = {
  key: string;
  file: string;
  unicodeRange: string;
};

export type BuildPublicFontsOptions = {
  outputDir?: string;
  publicDir?: string;
};

function keyToFile(id: string, key: string) {
  return `${id}-${key.replace(/^\[|\]$/g, "")}-wght-normal.woff2`;
}

async function loadSlices(source: FontSource): Promise<Slice[]> {
  const unicode = JSON.parse(
    await readFile(join(source.packageDir, "unicode.json"), "utf8")
  ) as Record<string, string>;
  return Object.entries(unicode)
    .map(([key, unicodeRange]) => ({
      key,
      file: keyToFile(source.id, key),
      unicodeRange,
    }))
    .sort((left, right) => left.key.localeCompare(right.key, "en", { numeric: true }));
}

export async function buildPublicFonts(options: BuildPublicFontsOptions = {}) {
  const outputDir = options.outputDir ?? DEFAULT_OUTPUT_DIR;
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;
  const families = await Promise.all(
    FONT_SOURCES.map(async (source) => ({ source, slices: await loadSlices(source) }))
  );

  await rm(outputDir, { recursive: true, force: true });
  await mkdir(outputDir, { recursive: true });
  await mkdir(publicDir, { recursive: true });

  const cssRules: string[] = [];
  let fileCount = 0;
  let totalBytes = 0;

  for (const { source, slices } of families) {
    const available = new Set(await readdir(join(source.packageDir, "files")));
    for (const slice of slices) {
      if (!available.has(slice.file)) {
        throw new Error(`Missing source font slice: ${source.packageName}/${slice.file}`);
      }
      const sourcePath = join(source.packageDir, "files", slice.file);
      const outputName = `${source.id}-${slice.key.replace(/^\[|\]$/g, "")}.woff2`;
      await copyFile(sourcePath, join(outputDir, outputName));
      fileCount += 1;
      totalBytes += (await stat(sourcePath)).size;
      cssRules.push(
        [
          `/* ${source.id} ${slice.key} */`,
          "@font-face {",
          `  font-family: "${source.family}";`,
          "  font-style: normal;",
          "  font-display: swap;",
          "  font-weight: 100 900;",
          `  src: url("./${outputName}") format("woff2-variations");`,
          `  unicode-range: ${slice.unicodeRange};`,
          "}",
          "",
        ].join("\n")
      );
    }
  }

  const css = `${cssRules.join("\n")}\n`;
  await writeFile(join(outputDir, "fonts.css"), css);
  await copyFile(
    join(ROOT, "node_modules/@fontsource-variable/noto-sans-sc/LICENSE"),
    join(publicDir, "OFL-1.1.txt")
  );
  const digest = createHash("sha256").update(css).digest("hex").slice(0, 12);
  console.log(
    `[public-fonts] ${families.length} families, ${fileCount} unicode-range slices, ${Math.round(
      totalBytes / 1024
    )} KiB, digest ${digest}`
  );
  console.log(`[public-fonts] output: ${relative(ROOT, outputDir)}`);
  return { outputDir, fileCount, totalBytes, digest };
}

if (import.meta.main) {
  buildPublicFonts().catch((error) => {
    console.error("[public-fonts]", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
