#!/usr/bin/env bun

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd();
const FONT_DIR = resolve(ROOT, process.env.PUBLIC_FONT_OUTPUT_DIR || "src/generated/public-fonts");
const CSS_PATH = resolve(FONT_DIR, "fonts.css");
const FORBIDDEN_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"] as const;
const FONT_PACKAGES = [
  { id: "noto-sans-sc", family: "Noto Sans SC" },
  { id: "noto-serif-sc", family: "Noto Serif SC" },
] as const;

export type VerifyPublicFontsOptions = {
  root?: string;
  siteDist?: string;
  cssPath?: string;
};

function fail(message: string): never {
  throw new Error(message);
}

function assertNoExternalFonts(file: string, content: string) {
  for (const host of FORBIDDEN_HOSTS) {
    if (content.includes(host)) fail(`${file} still references ${host}`);
  }
}

function listFiles(directory: string) {
  if (!existsSync(directory)) return [];
  const files: string[] = [];
  const walk = (relativeDir: string) => {
    const absoluteDir = resolve(directory, relativeDir);
    for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
      const next = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(next);
      else files.push(resolve(directory, next));
    }
  };
  walk("");
  return files;
}

export function verifyPublicFonts(options: VerifyPublicFontsOptions = {}) {
  const root = options.root ?? ROOT;
  const cssPath = options.cssPath ?? CSS_PATH;
  const siteDist = options.siteDist ?? resolve(root, "site-dist");
  if (!existsSync(cssPath)) {
    fail(`Missing generated font CSS: ${cssPath}. Run \`bun run public:fonts\` first.`);
  }

  const css = readFileSync(cssPath, "utf8");
  assertNoExternalFonts(cssPath, css);

  const faces = [
    ...css.matchAll(/(?:\/\* (\S+) (\[[^\]]+\]|[a-z-]+) \*\/\s*)?@font-face\s*\{([\s\S]*?)\}/g),
  ].map((match) => ({
    id: match[1],
    key: match[2],
    body: match[3],
  }));
  if (faces.length === 0) fail(`${cssPath} contains no @font-face rules`);

  let expectedFaceCount = 0;
  for (const { id, family } of FONT_PACKAGES) {
    const unicode = JSON.parse(
      readFileSync(resolve(root, `node_modules/@fontsource-variable/${id}/unicode.json`), "utf8")
    ) as Record<string, string>;
    expectedFaceCount += Object.keys(unicode).length;
    for (const [key, unicodeRange] of Object.entries(unicode)) {
      const face = faces.find((entry) => entry.id === id && entry.key === key);
      if (!face) fail(`Missing generated @font-face for ${id} ${key}`);
      if (!face.body.includes(`font-family: "${family}"`))
        fail(`${id} ${key} uses the wrong font-family`);
      if (!face.body.includes("font-display: swap"))
        fail(`${id} ${key} must use font-display: swap`);
      if (!face.body.includes("font-weight: 100 900"))
        fail(`${id} ${key} must preserve the variable weight axis`);
      if (!face.body.includes(`unicode-range: ${unicodeRange}`))
        fail(`${id} ${key} unicode-range differs from the source package`);
      // Bind the src to this family and slice. A file that merely exists proves
      // nothing: a sibling slice or the other family's file would serve the
      // wrong glyphs and silently fall back per character.
      const expectedSource = `./${id}-${key.replace(/^\[|\]$/g, "")}.woff2`;
      const source = /url\("?([^")]+)"?\)/.exec(face.body)?.[1];
      if (source !== expectedSource)
        fail(`${id} ${key} points at ${source}; expected ${expectedSource}`);
      const fontPath = resolve(FONT_DIR, expectedSource);
      if (!existsSync(fontPath)) fail(`Missing generated font file: ${fontPath}`);
    }
  }
  if (faces.length !== expectedFaceCount) {
    fail(`Expected ${expectedFaceCount} local @font-face rules; found ${faces.length}`);
  }

  const generatedFiles = readdirSync(FONT_DIR).filter((name) => name.endsWith(".woff2"));
  if (generatedFiles.length !== expectedFaceCount) {
    fail(`Expected ${expectedFaceCount} WOFF2 files; found ${generatedFiles.length}`);
  }

  if (existsSync(siteDist)) {
    for (const file of listFiles(siteDist)) {
      // The console build is SSR: its head markup lives in server chunk `.mjs`
      // files, so skipping that extension would leave the console gate blind.
      if (!/\.(?:html|css|mjs|js|json|xml)$/.test(file)) continue;
      assertNoExternalFonts(file, readFileSync(file, "utf8"));
    }
  } else if (process.env.PUBLIC_FONT_REQUIRE_DIST) {
    // Build entries ask for this directory explicitly; a missing dist must not
    // turn the artifact scan into a silent no-op that reports success.
    fail(`Missing built site directory: ${siteDist}. Run the Astro build before verifying fonts.`);
  }

  return `Verified ${faces.length} local @font-face rules with full unicode-range coverage and ${generatedFiles.length} WOFF2 files.`;
}

if (import.meta.main) {
  try {
    console.log(
      verifyPublicFonts({
        siteDist: process.env.PUBLIC_FONT_VERIFY_DIST
          ? resolve(process.env.PUBLIC_FONT_VERIFY_DIST)
          : undefined,
      })
    );
  } catch (error) {
    console.error("[public-fonts]", error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
