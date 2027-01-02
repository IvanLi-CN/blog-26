#!/usr/bin/env bun

import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

export const EDGEONE_PUBLIC_CACHE_CONTROL = {
  html: "public, max-age=60, must-revalidate",
  immutable: "public, max-age=31536000, immutable",
  revalidate: "public, max-age=0, must-revalidate",
} as const;

type EdgeoneHeaderRule = {
  source: string;
  headers: { key: string; value: string }[];
};

export type EdgeoneCacheConfig = { headers: EdgeoneHeaderRule[] };

const HTML_ROUTE_PATTERNS = [
  "/",
  "/about/",
  "/search/",
  "/chat/",
  "/tags/*",
  "/posts/*",
  "/projects/*",
  "/playbook/*",
  "/memos/",
  "/memos/:slug/",
] as const;

const HTML_FILE_ROUTE_PATTERNS = [
  "/",
  "/about/",
  "/search/",
  "/chat/",
  "/share/",
  "/tags/*",
  "/posts/",
  "/posts/:slug/",
  "/projects/",
  "/projects/:slug/",
  "/projects/:slug/:file.html",
  "/playbook/",
  "/playbook/editions/*",
  "/playbook/topics/",
  "/playbook/topics/:slug/",
  "/playbook/projects/",
  "/playbook/projects/:slug/",
  "/playbook/policies/",
  "/playbook/policies/:slug/",
  "/memos/",
  "/memos/:slug/",
] as const;

const SKIPPED_PUBLIC_HTML_ROUTE_PATTERNS = ["/share/"] as const;
// RSS is a redirect alias for /feed.xml; it does not need a dedicated cache rule.
const SKIPPED_PUBLIC_ASSET_PATHS = new Set(["share-target-sw.js", "rss.xml"]);

const PLAYBOOK_POLICY_SOURCE = "/_content/playbook/:version/:digest/policies/*";

const DYNAMIC_ROOT_PATHS = new Set(["api", "admin", "mcp"]);
const DYNAMIC_ROUTE_PROBES = [
  "/api",
  "/api/",
  "/api/health",
  "/api/public/snapshot",
  "/api/public/content-bundle",
  "/api/probe",
  "/api/probe/probe",
  "/api/probe.xml",
  "/api/probe.ico",
  "/admin",
  "/admin/",
  "/admin/index.html",
  "/admin/probe",
  "/admin/probe.xml",
  "/admin/probe.ico",
  "/mcp",
  "/mcp/",
  "/mcp/probe",
  "/mcp/probe.xml",
  "/mcp/probe.ico",
] as const;

export function normalizeBasePath(raw = "") {
  const value = raw.trim();
  if (!value || value === "/") return "";
  const withLeadingSlash = value.startsWith("/") ? value : `/${value}`;
  const normalized = withLeadingSlash.replace(/\/+$/, "");
  return normalized === "/" ? "" : normalized;
}

function scopedPath(basePath: string, path: string) {
  const base = normalizeBasePath(basePath);
  return base ? (path === "/" ? `${base}/` : `${base}${path}`) : path;
}

function isVersionedAsset(path: string) {
  return (
    path.startsWith("_astro/") ||
    path.startsWith("_content/assets/") ||
    /^_content\/playbook\/v?\d+\.\d+\.\d+\/[a-f0-9]{64}\//.test(path) ||
    /^pwa\/[a-f0-9]{16}\//.test(path)
  );
}

function isDynamicRouteOutput(path: string) {
  const root = path.split("/", 1)[0] ?? "";
  return DYNAMIC_ROOT_PATHS.has(root);
}

function versionedPwaDirectory(path: string) {
  const match = /^pwa\/([a-f0-9]{16})\//.exec(path);
  return match ? `pwa/${match[1]}` : undefined;
}

function rule(source: string, value: string): EdgeoneHeaderRule {
  return { source, headers: [{ key: "Cache-Control", value }] };
}

export function createEdgeoneCacheConfig(basePath: string, staticFiles: readonly string[]) {
  const cacheableStaticFiles = staticFiles
    .map((path) => path.replaceAll("\\", "/").replace(/^\.\//, ""))
    .filter(Boolean)
    .filter((path) => !isDynamicRouteOutput(path));
  validateHtmlFiles(cacheableStaticFiles, basePath);
  const versionedPwaDirectories = [
    ...new Set(
      cacheableStaticFiles
        .map(versionedPwaDirectory)
        .filter((path): path is string => path !== undefined)
    ),
  ].sort();
  const hasContentAssetFiles = cacheableStaticFiles.some((path) =>
    path.startsWith("_content/assets/")
  );
  const htmlRules = HTML_ROUTE_PATTERNS.map((path) =>
    rule(scopedPath(basePath, path), EDGEONE_PUBLIC_CACHE_CONTROL.html)
  );
  const playbookEditionDirectories = [
    ...new Set(
      cacheableStaticFiles
        .filter((path) => /^_content\/playbook\/v?\d+\.\d+\.\d+\/[a-f0-9]{64}\//.test(path))
        .map((path) => path.split("/").slice(0, 4).join("/"))
    ),
  ].sort();
  const versionedRules = [
    ...playbookEditionDirectories.map((path) =>
      rule(scopedPath(basePath, `/${path}/*`), EDGEONE_PUBLIC_CACHE_CONTROL.immutable)
    ),
    rule(scopedPath(basePath, "/_astro/*"), EDGEONE_PUBLIC_CACHE_CONTROL.immutable),
    ...(hasContentAssetFiles
      ? [rule(scopedPath(basePath, "/_content/assets/*"), EDGEONE_PUBLIC_CACHE_CONTROL.immutable)]
      : []),
    ...versionedPwaDirectories.map((path) =>
      rule(scopedPath(basePath, `/${path}/*`), EDGEONE_PUBLIC_CACHE_CONTROL.immutable)
    ),
    ...(playbookEditionDirectories.length > 0
      ? [
          {
            source: scopedPath(basePath, PLAYBOOK_POLICY_SOURCE),
            headers: [
              { key: "Cache-Control", value: EDGEONE_PUBLIC_CACHE_CONTROL.immutable },
              { key: "Content-Type", value: "text/plain; charset=utf-8" },
              { key: "Content-Disposition", value: "attachment" },
              { key: "X-Content-Type-Options", value: "nosniff" },
            ],
          },
        ]
      : []),
  ];
  const unversionedFiles = cacheableStaticFiles
    .filter((path) => path && !path.endsWith(".html") && path !== "CNAME")
    .filter((path) => !isVersionedAsset(path))
    .sort();
  const exactAssetSources = new Set<string>();
  const assetRootSources = new Set<string>();
  const postRouteAssetSources = new Set<string>();
  const projectRouteAssetSources = new Set<string>();
  const pwaAssetRootSources = new Set<string>();
  const rootAssetSources = new Set<string>();
  const tagFeedSources = new Set<string>();

  for (const path of unversionedFiles) {
    if (SKIPPED_PUBLIC_ASSET_PATHS.has(path)) continue;
    const parent = dirname(path).replaceAll("\\", "/");
    const exactSource = scopedPath(basePath, `/${path}`);

    if (path.startsWith("tags/") && path.endsWith("/feed.xml")) {
      const source = path === "tags/feed.xml" ? "/tags/feed.xml" : "/tags/*/feed.xml";
      tagFeedSources.add(scopedPath(basePath, source));
      continue;
    }

    const basename = basenameOf(path);
    if (path.startsWith("site-assets/")) {
      rootAssetSources.add(scopedPath(basePath, "/site-assets/*"));
      continue;
    }

    if (parent === "." && ["site.webmanifest", "sitemap.xml"].includes(basename)) {
      rootAssetSources.add(exactSource);
      continue;
    }

    // One wildcard keeps both root feeds on the same revalidate policy without
    // spending two of EdgeOne's limited header-rule slots.
    if (parent === "." && (basename === "feed.json" || basename === "feed.xml")) {
      rootAssetSources.add(scopedPath(basePath, "/feed.*"));
      continue;
    }

    const [root, slug] = path.split("/");
    const overlapsHtmlRoute = htmlRules.some(({ source }) =>
      edgeoneSourceMatches(source, exactSource)
    );

    const pathSegments = path.split("/");

    if (root === "posts" && slug && pathSegments.length >= 3 && extname(path)) {
      const source = pathSegments.length === 3 ? "/posts/:slug/:asset" : "/posts/:slug/:parent/*";
      postRouteAssetSources.add(scopedPath(basePath, source));
      continue;
    }

    if (root === "projects") {
      if (extname(path)) {
        const source =
          pathSegments.length === 3
            ? "/projects/:slug/:asset"
            : pathSegments.length > 3
              ? "/projects/:slug/:parent/*"
              : undefined;
        if (source) projectRouteAssetSources.add(scopedPath(basePath, source));
        else exactAssetSources.add(exactSource);
      } else {
        exactAssetSources.add(exactSource);
      }
      continue;
    }

    if (root === "tags") {
      exactAssetSources.add(exactSource);
      continue;
    }

    if (root === "_content") {
      if (path.startsWith("_content/playbook/")) {
        assetRootSources.add(scopedPath(basePath, "/_content/playbook/*"));
      } else if (path.startsWith("_content/routes/")) {
        // Static route JSON shares its URL path with the public route data
        // fallback function. EdgeOne header rules apply to static responses;
        // the fallback function sets cache-control: no-store itself.
        assetRootSources.add(scopedPath(basePath, "/_content/routes/*"));
      } else {
        exactAssetSources.add(exactSource);
      }
      continue;
    }

    if (overlapsHtmlRoute) {
      exactAssetSources.add(exactSource);
      continue;
    }

    if (root === "pwa") {
      const source = parent === "pwa" ? exactSource : scopedPath(basePath, `/${parent}/*`);
      pwaAssetRootSources.add(source);
      continue;
    }

    if (parent === ".") {
      const basename = path.slice(path.lastIndexOf("/") + 1);
      if (DYNAMIC_ROOT_PATHS.has(basename)) continue;
      rootAssetSources.add(scopedPath(basePath, `/${basename}`));
      continue;
    }

    if (!root) {
      exactAssetSources.add(exactSource);
      continue;
    }
    assetRootSources.add(scopedPath(basePath, `/${root}/*`));
  }

  const watermarkSources = [
    scopedPath(basePath, "/watermark-ivanli.svg"),
    scopedPath(basePath, "/watermark-ivanli-a.v1.svg"),
    scopedPath(basePath, "/watermark-ivanli-b.v1.svg"),
    scopedPath(basePath, "/watermark-ivanli-a.light.v3.svg"),
    scopedPath(basePath, "/watermark-ivanli-a.dark.v3.svg"),
    scopedPath(basePath, "/watermark-ivanli-b.light.v3.svg"),
    scopedPath(basePath, "/watermark-ivanli-b.dark.v3.svg"),
    scopedPath(basePath, "/watermark-ivanli-a.light.v4.svg"),
    scopedPath(basePath, "/watermark-ivanli-a.dark.v4.svg"),
    scopedPath(basePath, "/watermark-ivanli-a.light.v5.svg"),
    scopedPath(basePath, "/watermark-ivanli-a.dark.v5.svg"),
  ];
  if (watermarkSources.every((source) => rootAssetSources.has(source))) {
    for (const source of watermarkSources) rootAssetSources.delete(source);
    rootAssetSources.add(scopedPath(basePath, "/watermark-ivanli*.svg"));
  }

  const config: EdgeoneCacheConfig = {
    headers: [
      // Root assets precede HTML routes; route-specific assets and versioned rules follow.
      ...[...assetRootSources]
        .sort()
        .map((source) => rule(source, EDGEONE_PUBLIC_CACHE_CONTROL.revalidate)),
      ...[...rootAssetSources]
        .sort()
        .map((source) => rule(source, EDGEONE_PUBLIC_CACHE_CONTROL.revalidate)),
      ...htmlRules,
      ...[...tagFeedSources]
        .sort()
        .map((source) => rule(source, EDGEONE_PUBLIC_CACHE_CONTROL.revalidate)),
      ...[...projectRouteAssetSources]
        .sort()
        .map((source) => rule(source, EDGEONE_PUBLIC_CACHE_CONTROL.revalidate)),
      ...[...postRouteAssetSources]
        .sort()
        .map((source) => rule(source, EDGEONE_PUBLIC_CACHE_CONTROL.revalidate)),
      ...[...pwaAssetRootSources]
        .sort()
        .map((source) => rule(source, EDGEONE_PUBLIC_CACHE_CONTROL.revalidate)),
      ...[...exactAssetSources]
        .sort()
        .map((source) => rule(source, EDGEONE_PUBLIC_CACHE_CONTROL.revalidate)),
      ...versionedRules,
    ],
  };

  if (config.headers.length > 30) {
    throw new Error(
      `EdgeOne cache policy needs ${config.headers.length} header rules; the limit is 30: ${config.headers.map(({ source }) => source).join(", ")}`
    );
  }

  const normalizedBase = normalizeBasePath(basePath);
  for (const headerRule of config.headers) {
    if (headerRule.source.split("*").length > 2) {
      throw new Error(`EdgeOne source may contain at most one wildcard: ${headerRule.source}`);
    }
    if (!headerRule.source.startsWith("/")) {
      throw new Error(`EdgeOne source must start with /: ${headerRule.source}`);
    }
    if (normalizedBase && !headerRule.source.startsWith(`${normalizedBase}/`)) {
      throw new Error(`EdgeOne source escaped the public base path: ${headerRule.source}`);
    }
  }

  const dynamicRoutePaths = new Set(
    DYNAMIC_ROUTE_PROBES.flatMap((path) => [path, scopedPath(basePath, path)])
  );
  const dynamicRouteMatches = [...dynamicRoutePaths].filter((path) =>
    config.headers.some(({ source }) => edgeoneSourceMatches(source, path))
  );
  if (dynamicRouteMatches.length > 0) {
    throw new Error(
      `EdgeOne cache policy must not match dynamic routes: ${dynamicRouteMatches.join(", ")}`
    );
  }

  return config;
}

function basenameOf(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

function edgeoneSourceMatches(source: string, pathname: string) {
  const placeholder = "__EDGEONE_PARAM__";
  const escaped = source
    .replace(/:[A-Za-z][A-Za-z0-9_]*/g, placeholder)
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*")
    .replaceAll(placeholder, "[^/]+");
  return new RegExp(`^${escaped}$`).test(pathname);
}

export function findEdgeoneCacheRule(config: EdgeoneCacheConfig, pathname: string) {
  for (let index = config.headers.length - 1; index >= 0; index -= 1) {
    const headerRule = config.headers[index];
    if (headerRule && edgeoneSourceMatches(headerRule.source, pathname)) return headerRule;
  }
}

export async function collectStaticFiles(root: string, directory = root): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) return collectStaticFiles(root, absolute);
      if (!entry.isFile()) return [];
      return [relative(root, absolute).split(sep).join("/")];
    })
  );
  return nested.flat();
}

function validateHtmlFiles(staticFiles: readonly string[], basePath: string) {
  const normalizedBase = normalizeBasePath(basePath);
  for (const file of staticFiles.filter((path) => path.endsWith(".html") && path !== "404.html")) {
    const urlPath =
      file === "index.html"
        ? "/"
        : file.endsWith("/index.html")
          ? `/${file.slice(0, -"/index.html".length)}/`
          : `/${file}`;
    const scoped = scopedPath(normalizedBase, urlPath);
    if (
      SKIPPED_PUBLIC_HTML_ROUTE_PATTERNS.some((source) =>
        edgeoneSourceMatches(scopedPath(normalizedBase, source), scoped)
      )
    )
      continue;
    const represented = HTML_FILE_ROUTE_PATTERNS.some((source) =>
      edgeoneSourceMatches(scopedPath(normalizedBase, source), scoped)
    );
    if (!represented) throw new Error(`Public HTML route has no EdgeOne HTML cache rule: ${file}`);
  }
}

export async function prepareEdgeonePwaConfig(
  options: { siteDistDir?: string; artifactDir?: string; basePath?: string } = {}
) {
  const siteDistDir = resolve(options.siteDistDir ?? "site-dist");
  const artifactDir = resolve(
    options.artifactDir ?? process.env.PUBLIC_EDGEONE_ARTIFACT_DIR ?? "edgeone-dist"
  );
  const basePath = options.basePath ?? process.env.PUBLIC_SITE_BASE_PATH ?? "";
  const staticFiles = await collectStaticFiles(siteDistDir);
  const config = createEdgeoneCacheConfig(basePath, staticFiles);
  await mkdir(artifactDir, { recursive: true });
  await writeFile(
    join(artifactDir, "edgeone.json"),
    `${JSON.stringify(config, null, 2)}\n`,
    "utf8"
  );
  await writeBasePathFunctionRoute(artifactDir, basePath);
  return config;
}

async function writeBasePathFunctionRoute(artifactDir: string, basePath: string) {
  const normalizedBase = normalizeBasePath(basePath);
  if (!normalizedBase) return;
  try {
    await stat(join(artifactDir, "edge-functions", "_content", "routes"));
  } catch {
    return;
  }
  const segments = normalizedBase.split("/").filter(Boolean);
  const targetDir = join(artifactDir, "edge-functions", ...segments, "_content", "routes");
  const relativeImport = `${"../".repeat(segments.length + 2)}_lib/public-route-fallback.js`;
  await mkdir(targetDir, { recursive: true });
  await writeFile(
    join(targetDir, "[[default]].js"),
    `import { createPublicRouteFallback } from "${relativeImport}";\n\nexport const onRequest = createPublicRouteFallback();\n`,
    "utf8"
  );
}

if (import.meta.main) {
  prepareEdgeonePwaConfig()
    .then((config) => {
      console.log(`Prepared EdgeOne public cache rules: ${config.headers.length}`);
    })
    .catch((error) => {
      console.error(
        "[prepare-edgeone-pwa-config]",
        error instanceof Error ? error.message : String(error)
      );
      process.exitCode = 1;
    });
}
