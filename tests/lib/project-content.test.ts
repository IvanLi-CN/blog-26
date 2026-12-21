import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fluxPurrModelArtifacts,
  isolappurrModelArtifacts,
  mainsAegisModelArtifacts,
} from "../../site/components/projects/handwritten/artifacts";
import { handwrittenProjectContent } from "../../site/components/projects/handwritten/content";
import {
  agentVmSectionIds,
  tokenNeSectionIds,
} from "../../site/components/projects/handwritten/section-ids";
import {
  extractProjectDetailSummary,
  extractProjectToc,
  resolveProjectBody,
  resolveProjectDetailBody,
  validateProjectMdxImports,
} from "../../site/lib/project-content-utils";
import {
  getProjectCardEntries,
  getProjectPublicEntries,
  projectCatalog,
} from "../../site/lib/projects";
import { catalogOnlyProjectSlugs, migratedProjectSlugs } from "../fixtures/project-content";

describe("project content contracts", () => {
  test("migrated projects have slug-bound MDX bodies", () => {
    const contentDir = join(process.cwd(), "site/content/projects");
    const catalogSlugs = projectCatalog.map((project) => project.slug).sort();
    const classifiedSlugs = [...migratedProjectSlugs, ...catalogOnlyProjectSlugs].sort();
    expect(classifiedSlugs).toEqual(catalogSlugs);

    const mdxSlugs = readdirSync(contentDir)
      .filter((file) => file.endsWith(".mdx"))
      .map((file) => file.replace(/\.mdx$/, ""))
      .sort();
    expect(mdxSlugs).toEqual([...migratedProjectSlugs].sort());

    for (const slug of migratedProjectSlugs) {
      const source = readFileSync(join(contentDir, `${slug}.mdx`), "utf8");
      expect(source).toMatch(new RegExp(`^---\\nslug: ${slug}\\n(?:[^\\n]*\\n)*---\\n`));
      expect(source).toMatch(/^## /m);
      expect(source).not.toContain("项目是什么");
    }
  });

  test("handwritten bodies keep section ids aligned with their MDX TOC", () => {
    const sectionIds = {
      ...Object.fromEntries(
        Object.entries(handwrittenProjectContent).map(([slug, content]) => [
          slug,
          content.sections.map((section) => section.id),
        ])
      ),
      "agent-vm": Object.values(agentVmSectionIds),
      "token-ne": Object.values(tokenNeSectionIds),
    };
    for (const [slug, ids] of Object.entries(sectionIds)) {
      const source = readFileSync(
        join(process.cwd(), "site/content/projects", `${slug}.mdx`),
        "utf8"
      );
      expect(ids).toEqual(extractProjectToc(source).map((item) => item.slug));
    }
  });

  test("STEP previews use explicit same-origin model assets and JavaScript modules", () => {
    const publicRoot = join(process.cwd(), "public");
    const fluxRoot = join(publicRoot, "projects/flux-purr");
    const modelViewerSource = readFileSync(join(fluxRoot, "model-viewer.js"), "utf8");
    const standaloneViewerSource = readFileSync(join(fluxRoot, "viewer.html"), "utf8");
    const componentSource = readFileSync(
      join(process.cwd(), "src/components/project-content-blocks.tsx"),
      "utf8"
    );
    const expectedModelUrls = {
      "isolappurr-usb-hub": [
        "/projects/isolappurr-usb-hub/Isolapurr-4-Button-Print.step",
        "/projects/isolappurr-usb-hub/Isolapurr-Bottom.step",
        "/projects/isolappurr-usb-hub/Isolapurr-Iframe.step",
      ],
      "flux-purr": [
        "/projects/flux-purr/flux-purr-5p6-Bottom.step",
        "/projects/flux-purr/flux-purr-5p6-Iframe.step",
        "/projects/flux-purr/flux-purr-Joystick.step",
      ],
      "mains-aegis": [
        "/projects/mains-aegis/MainsAegis-Btns.step",
        "/projects/mains-aegis/MainsAegis-Joystick.step",
      ],
    } as const;

    expect(existsSync(join(fluxRoot, "online-3d-viewer.js"))).toBe(true);
    expect(existsSync(join(fluxRoot, "online-3d-viewer.mjs"))).toBe(false);
    expect(modelViewerSource).toContain('from "./online-3d-viewer.js"');
    expect(modelViewerSource).not.toContain(".mjs");
    expect(standaloneViewerSource).toContain('type="module"');
    expect(standaloneViewerSource).toContain('from "./online-3d-viewer.js"');
    expect(standaloneViewerSource).not.toContain(".mjs");
    expect(componentSource).toContain("modelUrl={active.modelUrl}");
    expect(componentSource).not.toContain("previewUrl.match");
    expect(componentSource).not.toContain("flux-purr-5p6-Bottom.step");

    const modelArtifacts = {
      "isolappurr-usb-hub": isolappurrModelArtifacts,
      "flux-purr": fluxPurrModelArtifacts,
      "mains-aegis": mainsAegisModelArtifacts,
    } as const;

    for (const [slug, modelUrls] of Object.entries(expectedModelUrls)) {
      const declaredModelUrls = modelArtifacts[slug as keyof typeof modelArtifacts]
        .filter((item) => item.previewKind === "model")
        .map((item) => item.modelUrl);
      expect(declaredModelUrls).toEqual(modelUrls);
      for (const modelUrl of modelUrls) {
        expect(existsSync(join(publicRoot, modelUrl.slice(1)))).toBe(true);
      }
    }
  });

  test("missing project bodies preserve catalog-only fallback", () => {
    const compiledBodies = {
      "../content/projects/migrated.mdx": { default: "compiled body" },
    };
    const sourceBodies = {
      "../content/projects/migrated.mdx": "## One\n\n## Two\n\n## Three",
    };

    expect(resolveProjectBody("not-yet-migrated", compiledBodies, sourceBodies)).toBeNull();
    expect(resolveProjectBody("migrated", compiledBodies, sourceBodies)).toEqual({
      Content: "compiled body",
      toc: [
        { depth: 2, text: "One", slug: "one" },
        { depth: 2, text: "Two", slug: "two" },
        { depth: 2, text: "Three", slug: "three" },
      ],
    });

    expect(
      resolveProjectDetailBody(null, {
        description: "目录描述",
        highlights: ["亮点一", "亮点二"],
      })
    ).toEqual({
      kind: "catalog",
      description: "目录描述",
      highlights: ["亮点一", "亮点二"],
    });

    const detailSource = readFileSync(
      join(process.cwd(), "site/components/pages/project.tsx"),
      "utf8"
    );
    expect(detailSource).toContain("project-catalog-fallback");
  });

  test("card shortcuts use online entry, docs, then repository precedence", () => {
    const project = projectCatalog.find((item) => item.slug === "token-ne");
    expect(project).toBeDefined();
    if (!project) throw new Error("Token ne catalog entry is missing");
    expect(getProjectCardEntries(project)).toEqual([
      {
        kind: "demo",
        label: "Demo",
        href: "https://ivanli-cn.github.io/token-ne/",
      },
      {
        kind: "repository",
        label: "开源仓库",
        href: "https://github.com/IvanLi-CN/token-ne",
      },
    ]);

    const docsProject = projectCatalog.find((item) => item.slug === "iso-usb-hub");
    expect(docsProject).toBeDefined();
    if (!docsProject) throw new Error("IsolaRail catalog entry is missing");
    expect(getProjectCardEntries(docsProject).map((entry) => entry.kind)).toEqual([
      "site",
      "officialDocs",
      "repository",
    ]);
  });

  test("detail entries keep all available positions", () => {
    const project = projectCatalog.find((item) => item.slug === "token-ne");
    expect(project).toBeDefined();
    if (!project) throw new Error("Token ne catalog entry is missing");
    expect(getProjectPublicEntries(project).map((entry) => entry.kind)).toEqual([
      "demo",
      "repository",
    ]);
  });

  test("confirmed production and demo destinations stay in the catalog", () => {
    const expected = {
      "tavily-hikari": {
        site: "https://tavily.ivanli.cc/",
      },
      "octo-rill": {
        site: "https://octo-rill.ivanli.cc/",
        demo: "https://ivanli-cn.github.io/octo-rill/demo/",
      },
      "blog-26": {
        site: "https://ivanli.cc/",
      },
      "flux-purr": {
        site: "https://flux-purr.ivanli.cc/",
        demo: "https://flux-purr-demo.ivanli.cc/",
      },
      "iso-usb-hub": {
        site: "https://isolarail.ivanli.cc/",
        officialDocs: "https://isolarail.ivanli.cc/docs/",
        repository: "https://github.com/IvanLi-CN/isolarail",
      },
      xp: {
        site: "https://xp.ivanli.cc/",
      },
      dockrev: {
        site: "https://dockrev.ivanli.cc/",
        demo: "https://ivanli-cn.github.io/dockrev/demo/",
      },
      oidrune: {
        repository: "https://github.com/IvanLi-CN/oidrune",
      },
      "televy-backup": {
        repository: "https://github.com/IvanLi-CN/televy-backup",
      },
    } as const;

    for (const [slug, destinations] of Object.entries(expected)) {
      const project = projectCatalog.find((item) => item.slug === slug);
      expect(project).toBeDefined();
      if (!project) throw new Error(`${slug} catalog entry is missing`);

      const entries = getProjectPublicEntries(project);
      for (const [kind, href] of Object.entries(destinations)) {
        const entryKind = kind === "officialDocs" ? "officialDocs" : kind;
        expect(entries.find((entry) => entry.kind === entryKind)?.href).toBe(href);
      }
    }
  });

  test("KaisouMail uses the confirmed production site", () => {
    const project = projectCatalog.find((item) => item.slug === "kaisoumail");
    expect(project).toBeDefined();
    if (!project) throw new Error("KaisouMail catalog entry is missing");

    expect(getProjectCardEntries(project)[0]).toEqual({
      kind: "site",
      label: "项目站点",
      href: "https://km.707979.xyz/",
    });
    expect(getProjectPublicEntries(project).map((entry) => entry.href)).not.toContain(
      "https://cfm.707979.xyz/"
    );
  });

  test("homepage featured logos keep the approved official assets", () => {
    const logoDir = join(process.cwd(), "site/assets/projects/logos");
    const expectedHashes = {
      "token-ne-product-mark.svg":
        "1fd428a777b33e386772989884d0e850c81e2dde5c96997e50771e3724af7fee",
      "token-ne-product-mark-dark.svg":
        "394f5c9b50a9dd62c5148d1988882fd5cdb9481f3620b43f89f4b43eb21a39fc",
      "spotibind-logo-monochrome.svg":
        "0a3a4f2544f310d55cee0bfaaf1c2c3a1093f2de11be9b8c95cdc3719c6a4344",
      "kaisoumail-brand-symbol.png":
        "0356e54a04aac8fc9a5382dffdb5506ce16ffd2a1bdb5697700e5c6845f1bcd3",
      "kaisoumail-brand-symbol-on-dark.png":
        "b10cadde3896b03f1cba9f562bb0c49f54685a3eadf26d2db406521891781fb2",
      "tuckmark-mark-square-light.svg":
        "3307a6a7dacfa99cefb8632762da69821049b727b6306f887c511f92e4e0ff4e",
      "tuckmark-mark-square-dark.svg":
        "9727cbb9889d052224001bc6009501ef4797b445b23fcada86c6f367cdeaa3b0",
      "xp-logo-monochrome.svg": "339520812e23050a05137e776ce2a50d87a1c15fc7f0e1971ab5a5963354a5f3",
    } as const;

    for (const [fileName, expectedHash] of Object.entries(expectedHashes)) {
      const filePath = join(logoDir, fileName);
      expect(existsSync(filePath)).toBe(true);
      const actualHash = createHash("sha256").update(readFileSync(filePath)).digest("hex");
      expect(actualHash).toBe(expectedHash);
    }

    const homepageSource = readFileSync(
      join(process.cwd(), "site/components/pages/home.tsx"),
      "utf8"
    );
    expect(homepageSource).toContain("featuredProjectLogos");
    expect(homepageSource).not.toContain("loadlynxLogo");
  });

  test("TOC requires three headings and nests H3", () => {
    expect(extractProjectToc("## One\n\n### Child\n\n## Two")).toEqual([
      { depth: 2, text: "One", slug: "one" },
      { depth: 3, text: "Child", slug: "child" },
      { depth: 2, text: "Two", slug: "two" },
    ]);
    expect(extractProjectToc("## One\n\n## Two")).toEqual([]);
  });

  test("TOC follows Astro heading IDs and ignores fenced code", () => {
    expect(
      extractProjectToc(
        "## 设计取舍：保留证据\n\n```md\n## 伪标题\n```\n\n## 设计取舍：保留证据\n\n### 子项"
      )
    ).toEqual([
      { depth: 2, text: "设计取舍：保留证据", slug: "设计取舍保留证据" },
      { depth: 2, text: "设计取舍：保留证据", slug: "设计取舍保留证据-1" },
      { depth: 3, text: "子项", slug: "子项" },
    ]);
  });

  test("detail summaries come from MDX frontmatter", () => {
    expect(
      extractProjectDetailSummary(
        '---\nslug: demo\ndetailSummary: "这是详情摘要，并保留正文链接。"\n---\n\n## 定位\n\n正文。'
      )
    ).toBe("这是详情摘要，并保留正文链接。");
    expect(extractProjectDetailSummary("---\nslug: demo\n---\n\n## 定位\n\n正文。")).toBeNull();
  });

  test("project list and detail summaries stay separate", () => {
    const project = projectCatalog.find((item) => item.slug === "octo-rill");
    expect(project?.summary).toBe("关心项目的 Release 与活动工作区。");
    const source = readFileSync(join(process.cwd(), "site/content/projects/octo-rill.mdx"), "utf8");
    expect(extractProjectDetailSummary(source)).toBe(
      "OctoRill 是面向个人用户的 GitHub 活动工作区。它围绕“我关心的项目最近发布了什么、有哪些活动”组织阅读路径：关心仓库的 Release、获星与关注、按本地自然日生成的日报和 Inbox 入口。GitHub 仍是事实来源，评论、合并和通知处理回到 GitHub 完成。"
    );
    expect(project?.summary).not.toBe(extractProjectDetailSummary(source));
  });

  test("project list summaries stay concise", () => {
    for (const project of projectCatalog) {
      expect(project.summary.length).toBeLessThanOrEqual(32);
    }
  });

  test("migrated projects provide substantial detail summaries", () => {
    const contentDir = join(process.cwd(), "site/content/projects");

    for (const slug of migratedProjectSlugs) {
      const project = projectCatalog.find((item) => item.slug === slug);
      const source = readFileSync(join(contentDir, `${slug}.mdx`), "utf8");
      const detailSummary = extractProjectDetailSummary(source);

      expect(detailSummary).toBeTruthy();
      expect(detailSummary?.length ?? 0).toBeGreaterThan(100);
      expect(detailSummary).not.toBe(project?.summary);
    }
  });

  test("TOC uses rendered text for inline Markdown links", () => {
    expect(extractProjectToc("## [API docs](https://example.com)\n\n## Two\n\n## Three")).toEqual([
      { depth: 2, text: "API docs", slug: "api-docs" },
      { depth: 2, text: "Two", slug: "two" },
      { depth: 2, text: "Three", slug: "three" },
    ]);
  });

  test("MDX component imports stay within the reviewed allowlist", () => {
    expect(() =>
      validateProjectMdxImports(
        'import { ProjectFacts } from "../../../src/components/project-content-blocks";',
        "token-ne.mdx"
      )
    ).not.toThrow();
    expect(() =>
      validateProjectMdxImports(
        'import Button from "../../../src/components/ui/Button";',
        "example.mdx"
      )
    ).toThrow(/unsupported site component/);
    expect(() =>
      validateProjectMdxImports(
        'import {\n  Button\n} from "../../../src/components/ui/Button";',
        "example.mdx"
      )
    ).toThrow(/unsupported site component/);
    expect(() =>
      validateProjectMdxImports(
        'import { Button } from "../../../src/components/ui/Button"; // trailing comment',
        "example.mdx"
      )
    ).toThrow(/unsupported site component/);
    expect(() =>
      validateProjectMdxImports(
        'import { Button } from "../../../src/components/ui/Button"; /*\n  trailing comment\n*/',
        "example.mdx"
      )
    ).toThrow(/unsupported site component/);
  });
});
