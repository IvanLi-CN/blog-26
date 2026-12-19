#!/usr/bin/env bun

import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { SEARCH_DEMO_DOCUMENTS } from "../src/lib/search/web-demo-fixtures";

const repoRoot = resolve(import.meta.dir, "..");
const generatedRoot = resolve(process.env.WEB_DEMO_DATA_DIR || "dev-data/web-demo");
const siteDist = resolve(process.env.WEB_DEMO_SITE_DIST_DIR || "web-demo-site-dist");
const consoleSiteDist = resolve(
  process.env.WEB_DEMO_CONSOLE_SITE_DIST_DIR || "web-demo-console-site-dist"
);
const adminDist = resolve(process.env.WEB_DEMO_ADMIN_DIST_DIR || "web-demo-admin-dist");
const publicSnapshotPath = resolve(generatedRoot, "public-snapshot.json");
const playbookBundleDir = resolve(generatedRoot, "playbook-fixture");

function assertGeneratedPath(path: string, label: string, exactPaths: string[] = []) {
  const root = resolve(repoRoot, "dev-data");
  const candidate = resolve(path);
  const prefix = `${root}/`;
  const isAllowedExactPath = exactPaths.some((allowedPath) => candidate === resolve(allowedPath));
  if (
    !isAllowedExactPath &&
    !candidate.startsWith(prefix) &&
    !candidate.startsWith(`${resolve(repoRoot, ".tmp")}/`)
  ) {
    throw new Error(
      `${label} must stay inside dev-data/ or .tmp/: ${relative(repoRoot, candidate)}`
    );
  }
}

async function run(label: string, args: string[], env: NodeJS.ProcessEnv) {
  console.log(`\n== ${label} ==`);
  const child = Bun.spawn(["bun", ...args], {
    cwd: repoRoot,
    env,
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await child.exited;
  if (exitCode !== 0) throw new Error(`${label} failed with exit code ${exitCode}`);
}

async function assertFile(path: string) {
  const entry = await stat(path).catch(() => undefined);
  if (!entry?.isFile()) throw new Error(`Web Demo build is missing ${relative(repoRoot, path)}`);
}

async function assertMissing(path: string) {
  const entry = await stat(path).catch(() => undefined);
  if (entry) throw new Error(`Static Web Demo must not include ${relative(repoRoot, path)}`);
}

async function assertDirectory(path: string) {
  const entry = await stat(path).catch(() => undefined);
  if (!entry?.isDirectory()) {
    throw new Error(`Web Demo build is missing ${relative(repoRoot, path)}/`);
  }
}

export async function prepareWebDemoInputs() {
  assertGeneratedPath(generatedRoot, "WEB_DEMO_DATA_DIR");
  await rm(generatedRoot, { recursive: true, force: true });
  await mkdir(generatedRoot, { recursive: true });

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DB_PATH: relative(repoRoot, join(generatedRoot, "sqlite.db")),
    LOCAL_CONTENT_BASE_PATH: relative(repoRoot, join(generatedRoot, "local")),
    CONTENT_SOURCES: "local",
    PI_DURABLE_DB_PATH: relative(repoRoot, join(generatedRoot, "pi-durable.sqlite")),
    CLIPPING_CONTENT_BASE_PATH: relative(repoRoot, join(generatedRoot, "clippings")),
    CLIPPING_PROCESSOR_ENABLED: "false",
    PUBLIC_SNAPSHOT_PATH: relative(repoRoot, publicSnapshotPath),
    PLAYBOOK_BUNDLE_DIR: relative(repoRoot, playbookBundleDir),
    PLAYBOOK_WORK_DIR: relative(repoRoot, join(generatedRoot, "playbook-work")),
    WEB_DEMO_BUILD: "true",
    PUBLIC_WEB_DEMO_BUILD: "true",
    VITE_WEB_DEMO_BUILD: "true",
    ASTRO_OUT_DIR: relative(repoRoot, siteDist),
    ADMIN_OUT_DIR: relative(repoRoot, adminDist),
    ASTRO_CACHE_DIR: ".astro-web-demo",
    VITE_CACHE_DIR: "node_modules/.vite-web-demo",
    BLOG_BUILD_TARGET: "public",
    CONSOLE_WEB_DEMO_BUILD: "false",
    PUBLIC_API_BASE_URL: "",
    PUBLIC_ASSISTANT_LAUNCHER_DEFAULT: "true",
    // `webDemoFetch` mocks `/api/public/metrics/v1/*` by path, so these only
    // shape the visible endpoint. They must stay absolute: an empty base URL
    // removes the panel entirely instead of letting the Demo mock answer.
    PUBLIC_TOKEN_NE_METRICS_BASE_URL: "https://metrics.example.test",
    PUBLIC_TAVILY_HIKARI_METRICS_BASE_URL: "https://metrics.example.test",
    PUBLIC_OCTO_RILL_METRICS_BASE_URL: "https://metrics.example.test",
    PUBLIC_AGENT_VM_METRICS_BASE_URL: "https://metrics.example.test",
    PUBLIC_XP_METRICS_BASE_URL: "https://metrics.example.test",
  };

  await run("prepare deterministic local content", ["run", "migrate"], env);
  await run("complete deterministic comment backfill", ["run", "comments:backfill"], env);
  await run("seed deterministic local content", ["run", "seed"], env);
  await run("write deterministic local fixtures", ["scripts/generate-test-data.ts", "--dev"], env);
  for (const document of SEARCH_DEMO_DOCUMENTS.filter((entry) => entry.type === "post"))
    await writeFile(
      join(generatedRoot, "local", "blog", `${document.slug}.md`),
      `---\ntitle: ${JSON.stringify(document.title)}\nexcerpt: ${JSON.stringify(document.excerpt)}\npublic: true\npublishDate: 2026-01-01\n---\n\n${document.body}\n`
    );
  await run("sync deterministic local fixtures", ["run", "dev-sync:trigger"], env);
  await run("generate public snapshot", ["run", "public:export"], env);
  await run(
    "generate Playbook fixture",
    ["tests/lib/playbook-fixture.ts", playbookBundleDir, "--web-demo"],
    env
  );
  await run("prepare Playbook edition", ["run", "playbook:prepare"], env);
  await run("generate public assets", ["run", "generate:public-pwa"], env);
  await run("generate project posters", ["run", "generate:project-posters"], env);
  await run("generate project social previews", ["run", "generate:project-social-previews"], env);
  // The Demo imports the public site's font CSS, so generated faces must exist
  // before either Astro build starts.
  await run("generate public fonts", ["run", "public:fonts"], env);
  await run("generate version metadata", ["scripts/generate-version.ts"], env);
  return env;
}

async function main() {
  assertGeneratedPath(siteDist, "WEB_DEMO_SITE_DIST_DIR", [
    resolve(repoRoot, "web-demo-site-dist"),
  ]);
  assertGeneratedPath(consoleSiteDist, "WEB_DEMO_CONSOLE_SITE_DIST_DIR", [
    resolve(repoRoot, "web-demo-console-site-dist"),
  ]);
  assertGeneratedPath(adminDist, "WEB_DEMO_ADMIN_DIST_DIR", [
    resolve(repoRoot, "web-demo-admin-dist"),
  ]);
  await rm(siteDist, { recursive: true, force: true });
  await rm(consoleSiteDist, { recursive: true, force: true });
  await rm(adminDist, { recursive: true, force: true });
  await run("generate build version", ["scripts/generate-version.ts"], process.env);
  const env = await prepareWebDemoInputs();
  await run("build public Web Demo", ["x", "astro", "build"], env);
  // A fixed-path endpoint cannot opt out of prerendering in a static build, so
  // the non-console branch would publish a 200 "Not Found" asset at `/mcp`.
  // Remove it after the build: a static host then answers 404, which is what a
  // Demo without the MCP server should do.
  await rm(join(siteDist, "mcp"), { force: true });
  // The public Demo is pure front end: every `/api/public/assets/*` reference
  // becomes a real `_content/assets/*` file rendered from local content.
  await run("package public Demo media", ["scripts/package-web-demo-media.ts"], env);
  await run("build Console Web Demo", ["x", "astro", "build"], {
    ...env,
    ASTRO_OUT_DIR: relative(repoRoot, consoleSiteDist),
    ASTRO_CACHE_DIR: ".astro-web-demo-console",
    BLOG_BUILD_TARGET: "console",
    CONSOLE_WEB_DEMO_BUILD: "true",
    PUBLIC_WEB_DEMO_BUILD: "false",
  });
  await run(
    "build admin Web Demo",
    ["x", "vite", "build", "--config", "apps/admin/vite.config.ts", "--configLoader", "runner"],
    env
  );

  await Promise.all([
    // The public Demo is a static artifact: it must ship pages and no server entry.
    assertFile(join(siteDist, "index.html")),
    assertMissing(join(siteDist, "server", "entry.mjs")),
    assertDirectory(join(siteDist, "_content", "assets")),
    assertFile(join(consoleSiteDist, "server", "entry.mjs")),
    assertDirectory(join(consoleSiteDist, "client")),
    assertFile(join(adminDist, "index.html")),
  ]);
  await run("verify public fonts", ["run", "verify:public-fonts"], {
    ...env,
    PUBLIC_FONT_VERIFY_DIST: relative(repoRoot, siteDist),
    PUBLIC_FONT_REQUIRE_DIST: "1",
  });
  // A server-only endpoint that accidentally prerenders ships a 200 static
  // "Not Found" body. Fail on the endpoints instead of publishing one.
  for (const endpoint of ["mcp", "api", "api/public/page"])
    await assertMissing(join(siteDist, endpoint), `server-only endpoint /${endpoint}`);
  console.log(
    `\nWeb Demo build ready: ${relative(repoRoot, siteDist)} + ${relative(repoRoot, consoleSiteDist)} + ${relative(repoRoot, adminDist)}`
  );
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
