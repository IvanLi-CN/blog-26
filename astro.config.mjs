import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import mdx from "@astrojs/mdx";
import node from "@astrojs/node";
import react from "@astrojs/react";
import { compile } from "@mdx-js/mdx";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import rehypeSlug from "rehype-slug";

const sitePort = Number(process.env.SITE_PORT || 25093);
const siteHost = process.env.SITE_HOST || "127.0.0.1";
const astroCacheDir = process.env.ASTRO_CACHE_DIR || "./.astro";
const viteCacheDir = process.env.VITE_CACHE_DIR || "./node_modules/.vite";
const configuredSiteUrl = process.env.PUBLIC_SITE_URL ?? "";
const configuredSiteBasePath = process.env.PUBLIC_SITE_BASE_PATH ?? "";
const buildTarget = process.env.BLOG_BUILD_TARGET || "public";
if (buildTarget !== "public" && buildTarget !== "console") {
  throw new Error(`Unsupported BLOG_BUILD_TARGET: ${buildTarget}`);
}
const consoleBuild = buildTarget === "console";
const webDemoRuntime = process.env.WEB_DEMO_BUILD === "true";
// The public Web Demo is a static artifact. `WEB_DEMO_BUILD` selects the demo
// fixtures and Inspector; only the console still needs a Node server runtime.
// The console Demo runs standalone because `scripts/preview-web-demo.ts` spawns
// its entry directly; the live console is mounted as middleware instead.
const serverRuntime = consoleBuild;
const standaloneRuntime = consoleBuild && webDemoRuntime;
const webDemoEdition = webDemoRuntime
  ? JSON.parse(
      await readFile(
        resolve(process.env.PLAYBOOK_SEED_PATH || "site/generated/playbook-edition.json"),
        "utf8"
      )
    ).edition
  : undefined;
const webDemoPlaybookBase = webDemoEdition
  ? `/playbook/editions/${encodeURIComponent(webDemoEdition.source.tag)}/${webDemoEdition.source.releaseId}/${webDemoEdition.editionDigest}`
  : "";
const astroOutDir =
  process.env.ASTRO_OUT_DIR ||
  (consoleBuild ? "./console-dist" : webDemoRuntime ? "./web-demo-site-dist" : "./site-dist");

function normalizeBasePath(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value === "/") return "";
  const withLeadingSlash = value.startsWith("/") ? value : `/${value}`;
  const normalized = withLeadingSlash.replace(/\/+$/, "");
  return normalized === "/" ? "" : normalized;
}

function deriveBasePathFromSiteUrl(rawSiteUrl) {
  const siteUrl = typeof rawSiteUrl === "string" ? rawSiteUrl.trim() : "";
  if (!siteUrl) return "";

  try {
    return normalizeBasePath(new URL(siteUrl).pathname);
  } catch {
    return "";
  }
}

function resolveAstroSite(rawSiteUrl, rawBasePath) {
  const siteUrl = typeof rawSiteUrl === "string" ? rawSiteUrl.trim() : "";
  if (!siteUrl) return undefined;

  try {
    const url = new URL(siteUrl);
    const basePath = normalizeBasePath(rawBasePath);
    if (basePath && (url.pathname === basePath || url.pathname === `${basePath}/`)) {
      url.pathname = "/";
      url.search = "";
      url.hash = "";
    }
    return url.toString();
  } catch {
    return siteUrl;
  }
}

const astroBasePath =
  normalizeBasePath(configuredSiteBasePath) || deriveBasePathFromSiteUrl(configuredSiteUrl);
const astroSiteUrl = resolveAstroSite(configuredSiteUrl, astroBasePath);
const memoAuthoringModule = "@console-memo-authoring";
const memoAuthoringImplementation = resolve("./site/components/PublicMemoAuthoring.tsx");
const memoAuthoringPublicStub = resolve("./site/components/PublicMemoAuthoring.public.tsx");
const webDemoInspectorModule =
  process.env.WEB_DEMO_BUILD === "true"
    ? resolve("./src/components/WebDemoInspector.tsx")
    : resolve("./src/components/WebDemoInspector.disabled.tsx");
const clippingReaderModule =
  process.env.WEB_DEMO_BUILD === "true"
    ? resolve("./site/components/ClippingWebDemo.tsx")
    : resolve("./src/components/memos/ClippingDetail.tsx");
const publicMdxPrefix = "\0shared-public-mdx:";

export default defineConfig({
  integrations: [react(), mdx()],
  adapter: serverRuntime
    ? node({ mode: standaloneRuntime ? "standalone" : "middleware" })
    : undefined,
  output: serverRuntime ? "server" : "static",
  trailingSlash: serverRuntime ? "ignore" : "always",
  // The console serves the public API on a separate origin (ivanli.cc ->
  // console.ivanli.cc). Astro's form-oriented origin check rejects legitimate
  // cross-origin JSON DELETE requests before the API router can apply its
  // allowlist. Mutating public API routes enforce hasTrustedPublicOrigin.
  security: {
    checkOrigin: false,
  },
  srcDir: "./site",
  outDir: astroOutDir,
  site: astroSiteUrl,
  base: astroBasePath || undefined,
  cacheDir: astroCacheDir,
  devToolbar: { enabled: !webDemoRuntime },
  server: {
    host: siteHost,
    port: sitePort,
  },
  vite: {
    plugins: [
      {
        name: "shared-react-project-mdx",
        enforce: "pre",
        async resolveId(source, importer) {
          if (source.startsWith(publicMdxPrefix)) return source;
          if (importer?.startsWith(publicMdxPrefix)) {
            return this.resolve(
              source,
              importer.slice(publicMdxPrefix.length, -".public-react.js".length),
              { skipSelf: true }
            );
          }
          if (!source.endsWith("?public-react-mdx")) return;
          const path = source.slice(0, -"?public-react-mdx".length);
          return `${publicMdxPrefix}${resolve(importer ? resolve(importer, "..") : process.cwd(), path)}.public-react.js`;
        },
        async load(id) {
          if (!id.startsWith(publicMdxPrefix)) return;
          const file = id.slice(publicMdxPrefix.length, -".public-react.js".length);
          this.addWatchFile(file);
          const source = await readFile(file, "utf8");
          return String(
            await compile(source.replace(/^---\s*\n[\s\S]*?\n---\s*/, ""), {
              rehypePlugins: [rehypeSlug],
            })
          );
        },
        async transform(source, id) {
          if (!id.includes("?public-react-mdx")) return;
          return String(
            await compile(source.replace(/^---\s*\n[\s\S]*?\n---\s*/, ""), {
              rehypePlugins: [rehypeSlug],
            })
          );
        },
      },
      tailwindcss(),
    ],
    build: {
      // Font files are async presentation assets. Inlining the small CJK
      // unicode-range slices as base64 would bloat the render-blocking CSS.
      assetsInlineLimit(filePath) {
        return filePath.endsWith(".woff2") ? false : undefined;
      },
    },
    cacheDir: viteCacheDir,
    server: {
      hmr: {
        host: siteHost,
        clientPort: sitePort,
        protocol: "ws",
      },
      watch: {
        ignored: [
          "**/.astro-web-demo/**",
          "**/.astro-web-demo-dev/**",
          "**/web-demo-site-dist/**",
          "**/web-demo-site-dev-dist/**",
          "**/web-demo-admin-dist/**",
        ],
      },
    },
    resolve: {
      alias: [
        { find: "@clipping-reader", replacement: clippingReaderModule },
        { find: "@/components/WebDemoInspector", replacement: webDemoInspectorModule },
        { find: "@", replacement: resolve("./src") },
        {
          find: memoAuthoringModule,
          replacement:
            consoleBuild || webDemoRuntime ? memoAuthoringImplementation : memoAuthoringPublicStub,
        },
      ],
    },
    define: {
      "globalThis.__BLOG26_PUBLIC_WEB_DEMO_PLAYBOOK_BASE__": JSON.stringify(webDemoPlaybookBase),
      "process.env.PUBLIC_WEB_DEMO_PLAYBOOK_BASE": JSON.stringify(webDemoPlaybookBase),
      "process.env.PUBLIC_LUOSIMAO_SITE_KEY": JSON.stringify(
        process.env.PUBLIC_LUOSIMAO_SITE_KEY ?? ""
      ),
      "process.env.PUBLIC_API_BASE_URL": JSON.stringify(process.env.PUBLIC_API_BASE_URL ?? ""),
      "process.env.BLOG_BUILD_TARGET": JSON.stringify(buildTarget),
      "process.env.CONSOLE_WEB_DEMO_BUILD": JSON.stringify(
        process.env.CONSOLE_WEB_DEMO_BUILD ?? ""
      ),
      "process.env.WEB_DEMO_BUILD": JSON.stringify(process.env.WEB_DEMO_BUILD ?? ""),
      "process.env.PUBLIC_WEB_DEMO_BUILD": JSON.stringify(process.env.PUBLIC_WEB_DEMO_BUILD ?? ""),
      "process.env.PUBLIC_SITE_URL": JSON.stringify(process.env.PUBLIC_SITE_URL ?? ""),
      "process.env.PUBLIC_SITE_BASE_PATH": JSON.stringify(process.env.PUBLIC_SITE_BASE_PATH ?? ""),
      "process.env.PUBLIC_TOKEN_NE_METRICS_BASE_URL": JSON.stringify(
        process.env.PUBLIC_TOKEN_NE_METRICS_BASE_URL ?? ""
      ),
      "process.env.PUBLIC_TAVILY_HIKARI_METRICS_BASE_URL": JSON.stringify(
        process.env.PUBLIC_TAVILY_HIKARI_METRICS_BASE_URL ?? ""
      ),
      "process.env.PUBLIC_OCTO_RILL_METRICS_BASE_URL": JSON.stringify(
        process.env.PUBLIC_OCTO_RILL_METRICS_BASE_URL ?? ""
      ),
      "process.env.PUBLIC_AGENT_VM_METRICS_BASE_URL": JSON.stringify(
        process.env.PUBLIC_AGENT_VM_METRICS_BASE_URL ?? ""
      ),
      "process.env.PUBLIC_XP_METRICS_BASE_URL": JSON.stringify(
        process.env.PUBLIC_XP_METRICS_BASE_URL ?? ""
      ),
    },
  },
});
