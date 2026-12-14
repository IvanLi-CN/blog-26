import { describe, expect, it } from "bun:test";
import {
  buildInternalAssetSourcePath,
  buildPublicAssetPath,
  buildPublicMediaAssetUrl,
  buildPublicMediaPresentations,
  getPublicMediaCardFallbackUrl,
  getPublicMediaWatermarkVersion,
  migratePublicMediaV4ToV5,
  resolveContentMediaPath,
  rewritePublicContentMediaUrls,
  stripPublicMediaRenderId,
  supportsPublicMediaPresentations,
} from "@/lib/public-media";

describe("public-media", () => {
  describe("file version", () => {
    it("adds the pinned sha prefix to public and internal asset URLs", () => {
      const sha256 = "a".repeat(64);
      const publicUrl = buildPublicAssetPath({
        kind: "post",
        slug: "post-a",
        mediaHash: "deadbeef",
        variant: "cover",
        ext: "webp",
        sha256,
      });
      expect(publicUrl).toBe("/api/public/assets/post/post-a/deadbeef/cover.webp?v=aaaaaaaaaaaa");

      const internalUrl = buildInternalAssetSourcePath({
        kind: "post",
        slug: "post-a",
        mediaHash: "deadbeef",
        scope: "admin-preview",
        sha256,
      });
      expect(internalUrl).toBe(
        "/_internal/assets/source/post/post-a/deadbeef?scope=admin-preview&v=aaaaaaaaaaaa"
      );
    });
  });

  describe("resolveContentMediaPath", () => {
    it("decodes encoded path segments before resolving local media paths", () => {
      expect(
        resolveContentMediaPath(
          "assets/SW2303+INA138%20实现高侧检流的原理图_9fee4a4e-8bd7-4eab-811d-45a1f83d8f86.png",
          "Hardware/造一个支持隔离、PD 供电的全速 USB-C HUB Rev.2.md"
        )
      ).toBe(
        "Hardware/assets/SW2303+INA138 实现高侧检流的原理图_9fee4a4e-8bd7-4eab-811d-45a1f83d8f86.png"
      );
    });

    it("preserves undecodable segments instead of throwing", () => {
      expect(resolveContentMediaPath("./assets/100%bad.png", "blog/post.md")).toBe(
        "blog/assets/100%bad.png"
      );
    });

    it("rejects encoded forward slashes before they can become traversal separators", () => {
      expect(resolveContentMediaPath("assets%2f..%2f..%2fsecret.png", "blog/post.md")).toBeNull();
    });

    it("rejects encoded backslashes before they can become traversal separators", () => {
      expect(resolveContentMediaPath("assets%5C..%5Csecret.png", "blog/post.md")).toBeNull();
    });

    it("rejects encoded dot segments before they can become traversal operators", () => {
      expect(resolveContentMediaPath("assets/%2e%2e/%2e%2e/secret.png", "blog/post.md")).toBeNull();
      expect(resolveContentMediaPath("assets/.%2E/secret.png", "blog/post.md")).toBeNull();
    });

    it("collapses plain dot segments while rejecting traversal above the content root", () => {
      expect(resolveContentMediaPath("assets/../secret.png", "blog/post.md")).toBe(
        "blog/secret.png"
      );
      expect(
        resolveContentMediaPath(
          "api/public/assets/memo/62570257-c8d8-4d55-b034-3de3c73a311c/9b8d6f41/wm-b-v2/content.webp",
          "Memos/demo.md"
        )
      ).toBeNull();
      expect(resolveContentMediaPath("../../secret.png", "blog/post.md")).toBeNull();
      expect(resolveContentMediaPath("/../secret.png", "blog/post.md")).toBeNull();
    });

    it("treats legacy /api/files paths as content-root-relative media paths", () => {
      expect(
        resolveContentMediaPath("/api/files/webdav/Memos/assets/inline-123.png", "Memos/demo.md")
      ).toBe("Memos/assets/inline-123.png");
    });
  });

  describe("rewritePublicContentMediaUrls", () => {
    it("rewrites legacy files-api markdown images to facade urls", () => {
      const content = "![inline](/api/files/webdav/Memos/assets/inline-123.png)";
      const rewritten = rewritePublicContentMediaUrls(content, {
        kind: "memo",
        slug: "demo-memo",
        filePath: "Memos/demo.md",
      });

      expect(rewritten).toContain("/api/public/assets/memo/demo-memo/");
      expect(rewritten).not.toContain("/api/files/");
    });

    it("carries the pinned sha version into rewritten content urls", () => {
      const sha256 = "abcdef123456".padEnd(64, "0");
      const rewritten = rewritePublicContentMediaUrls(
        "![inline](/api/files/webdav/Memos/assets/inline-123.png)",
        {
          kind: "memo",
          slug: "demo-memo",
          filePath: "Memos/demo.md",
          pinnedShaByPath: new Map([["Memos/assets/inline-123.png", sha256]]),
        }
      );
      expect(rewritten).toContain("?v=abcdef123456");
    });

    it("rewrites legacy files-api html video and poster urls to facade urls", () => {
      const content =
        '<video controls src="/api/files/webdav/Memos/assets/clip.mp4" poster="/api/files/webdav/Memos/assets/poster.png"></video>';
      const rewritten = rewritePublicContentMediaUrls(content, {
        kind: "memo",
        slug: "demo-memo",
        filePath: "Memos/demo.md",
      });

      expect(rewritten).toContain("/api/public/assets/memo/demo-memo/");
      expect(rewritten).not.toContain("/api/files/");
      expect(rewritten).toContain("/play.mp4");
      expect(rewritten).toContain("/content.webp");
    });

    it("rewrites markdown media links to indexed facade urls", () => {
      const content = ["[photo](./assets/photo.png)", '[clip](./assets/clip.mp4 "Demo clip")'].join(
        "\n"
      );
      const rewritten = rewritePublicContentMediaUrls(content, {
        kind: "post",
        slug: "demo-post",
        filePath: "blog/demo-post.md",
      });

      expect(rewritten).toContain("/api/public/assets/post/demo-post/");
      expect(rewritten).toContain("/content.webp");
      expect(rewritten).toContain("/play.mp4");
      expect(rewritten).not.toContain("./assets/photo.png");
      expect(rewritten).not.toContain("./assets/clip.mp4");
    });

    it("rewrites admin preview markdown media links to the admin preview assets facade", () => {
      const content = "![photo](./assets/photo.png)";
      const rewritten = rewritePublicContentMediaUrls(content, {
        kind: "post",
        slug: "demo-post",
        filePath: "blog/demo-post.md",
        assetScope: "admin-preview",
      });

      expect(rewritten).toContain("/api/admin/preview/assets/post/demo-post/");
      expect(rewritten).not.toContain("/api/public/assets/post/demo-post/");
    });

    it("rewrites html anchor media links to indexed facade urls", () => {
      const content = [
        '<a href="./assets/photo.png">Photo</a>',
        '<a href="./assets/clip.mp4#watch">Clip</a>',
      ].join("\n");
      const rewritten = rewritePublicContentMediaUrls(content, {
        kind: "memo",
        slug: "demo-memo",
        filePath: "Memos/demo.md",
      });

      expect(rewritten).toContain("/api/public/assets/memo/demo-memo/");
      expect(rewritten).toContain("/content.webp");
      expect(rewritten).toContain("/play.mp4");
      expect(rewritten).not.toContain("./assets/photo.png");
      expect(rewritten).not.toContain("./assets/clip.mp4#watch");
    });

    it("keeps packaged static media links unchanged", () => {
      const content =
        "![photo](/_content/assets/post/demo-post/abcd1234/wm-b-v2/content.webp?v=snapshot-1)";

      expect(
        rewritePublicContentMediaUrls(content, {
          kind: "post",
          slug: "demo-post",
          filePath: "blog/demo-post.md",
        })
      ).toBe(content);
    });
  });

  describe("watermark presentations", () => {
    const context = {
      kind: "post" as const,
      slug: "demo-post",
      filePath: "blog/demo-post.md",
    };

    it("keeps list cover cards clean while watermarking other cover variants", () => {
      const coverContext = { ...context, watermarkRenderVersion: "v5" as const };

      expect(
        buildPublicMediaAssetUrl({
          context: coverContext,
          mediaPath: "./assets/photo.png",
          role: "cover",
          variant: "card",
        })
      ).toContain("/demo-post/");
      expect(
        buildPublicMediaAssetUrl({
          context: coverContext,
          mediaPath: "./assets/photo.png",
          role: "cover",
          variant: "card",
          renderId: "wm-a-v5",
        })
      ).toContain("/wm-a-v5/card.webp");
      expect(
        buildPublicMediaPresentations({
          context: coverContext,
          mediaPath: "blog/assets/photo.png",
          sourcePath: "blog/assets/photo.png",
          role: "cover",
          variant: "card",
        })
      ).toBeUndefined();

      expect(
        buildPublicMediaAssetUrl({
          context: coverContext,
          mediaPath: "./assets/photo.png",
          role: "cover",
          variant: "cover",
        })
      ).toContain("/wm-b-v5/cover.webp");

      const presentations = buildPublicMediaPresentations({
        context: coverContext,
        mediaPath: "blog/assets/photo.png",
        sourcePath: "blog/assets/photo.png",
        role: "cover",
        variant: "cover",
      });
      expect(presentations?.a).toContain("/wm-a-v5/cover.webp");
      expect(presentations?.b).toContain("/wm-b-v5/cover.webp");

      const adminCoverContext = { ...coverContext, assetScope: "admin-preview" as const };
      expect(
        buildPublicMediaAssetUrl({
          context: adminCoverContext,
          mediaPath: "./assets/photo.png",
          role: "cover",
          variant: "card",
        })
      ).toContain("/wm-a-v5/card.webp");
      expect(
        buildPublicMediaPresentations({
          context: adminCoverContext,
          mediaPath: "blog/assets/photo.png",
          sourcePath: "blog/assets/photo.png",
          role: "cover",
          variant: "card",
        })?.a
      ).toContain("/wm-a-v5/card.webp");
    });

    it("does not rewrite external media URLs while stripping facade render IDs", () => {
      const external =
        "https://cdn.example.test/api/public/assets/post/demo/abc123/wm-a-v5/card.webp";

      expect(stripPublicMediaRenderId(external)).toBe(external);
      for (const uri of [
        "ftp://cdn.example.test/api/public/assets/post/demo/abc123/wm-a-v5/card.webp",
        "blob:https://cdn.example.test/api/public/assets/post/demo/abc123/wm-a-v5/card.webp",
        "DATA:image/png;base64,abc",
      ]) {
        expect(stripPublicMediaRenderId(uri)).toBe(uri);
      }
      expect(
        stripPublicMediaRenderId("/api/public/assets/post/demo/abc123/wm-a-v5/card.webp")
      ).toBe("/api/public/assets/post/demo/abc123/card.webp");
      expect(
        getPublicMediaCardFallbackUrl(
          "/_content/assets/post/demo/abc123/wm-b-v4/cover.webp?version=1"
        )
      ).toBe("/_content/assets/post/demo/abc123/card.webp?version=1");
      expect(getPublicMediaCardFallbackUrl("/legacy/cover.webp")).toBe("/legacy/cover.webp");
    });

    it("does not migrate versioned paths in external media URLs", () => {
      for (const uri of [
        "https://cdn.example.test/api/public/assets/post/demo/abc123/wm-a-v4/content.webp",
        "ftp://cdn.example.test/api/public/assets/post/demo/abc123/wm-a-v4/content.webp",
        "blob:https://cdn.example.test/api/public/assets/post/demo/abc123/wm-a-v4/content.webp",
        "data:image/png;base64,abc",
      ]) {
        expect(migratePublicMediaV4ToV5(uri)).toBe(uri);
      }

      expect(
        migratePublicMediaV4ToV5("/api/public/assets/post/demo/abc123/wm-a-v4/content.webp")
      ).toBe("/api/public/assets/post/demo/abc123/wm-a-v5/content.webp");
    });

    it("uses v5 A for cards and v5 B for larger usage defaults", () => {
      expect(
        buildPublicMediaAssetUrl({
          context,
          mediaPath: "./assets/photo.png",
          role: "content",
          variant: "card",
        })
      ).toContain("/wm-a-v5/card.webp");
      expect(
        buildPublicMediaAssetUrl({
          context,
          mediaPath: "./assets/photo.png",
          role: "content",
          variant: "content",
        })
      ).toContain("/wm-b-v5/content.webp");
    });

    it("enumerates A/B candidates from an already normalized source path", () => {
      const presentations = buildPublicMediaPresentations({
        context,
        mediaPath: "blog/assets/photo.png",
        sourcePath: "blog/assets/photo.png",
        role: "content",
        variant: "content",
      });

      expect(presentations).toEqual({
        a: expect.stringContaining("/demo-post/"),
        b: expect.stringContaining("/demo-post/"),
      });
      expect(presentations?.a).toContain("/wm-a-v5/content.webp");
      expect(presentations?.b).toContain("/wm-b-v5/content.webp");
      expect(presentations?.a).not.toContain("/blog/blog/");
    });

    it("keeps complete legacy v2 snapshots on their v2 candidate family", () => {
      const legacyContext = { ...context, watermarkRenderVersion: "v2" as const };
      const presentations = buildPublicMediaPresentations({
        context: legacyContext,
        mediaPath: "blog/assets/photo.png",
        sourcePath: "blog/assets/photo.png",
        role: "content",
        variant: "content",
      });

      expect(presentations?.a).toContain("/wm-a-v2/content.webp");
      expect(presentations?.b).toContain("/wm-b-v2/content.webp");
      expect(
        buildPublicMediaAssetUrl({
          context: legacyContext,
          mediaPath: "./assets/photo.png",
          role: "content",
          variant: "content",
        })
      ).toContain("/wm-b-v2/content.webp");
    });

    it("uses v5 defaults for admin previews while accepting explicit candidates", () => {
      const adminContext = { ...context, assetScope: "admin-preview" as const };
      expect(
        buildPublicMediaAssetUrl({
          context: adminContext,
          mediaPath: "./assets/photo.png",
          role: "content",
          variant: "content",
        })
      ).toContain("/wm-b-v5/content.webp");
      expect(
        buildPublicMediaAssetUrl({
          context: adminContext,
          mediaPath: "./assets/photo.png",
          role: "content",
          variant: "content",
          renderId: "wm-b-v1",
        })
      ).toContain("/wm-b-v1/content.webp");
    });

    it("keeps a legacy snapshot on the base facade path", () => {
      expect(
        buildPublicMediaAssetUrl({
          context: { ...context, supportsResponsiveWatermark: false },
          mediaPath: "./assets/photo.png",
          role: "content",
          variant: "content",
        })
      ).toContain("/content.webp");
      expect(
        buildPublicMediaAssetUrl({
          context: { ...context, supportsResponsiveWatermark: false },
          mediaPath: "./assets/photo.png",
          role: "content",
          variant: "content",
        })
      ).not.toContain("/wm-");
    });

    it("does not treat legacy v1 candidates as current responsive support", () => {
      const item = {
        hash: "abc123",
        kind: "image" as const,
        role: "content" as const,
        alt: null,
        sourcePath: "blog/assets/photo.png",
        variants: {},
        presentations: {
          content: {
            a: "/api/public/assets/post/demo-post/abc123/wm-a-v1/content.webp",
            b: "/api/public/assets/post/demo-post/abc123/wm-b-v1/content.webp",
          },
          full: {
            a: "/api/public/assets/post/demo-post/abc123/wm-a-v1/full.webp",
            b: "/api/public/assets/post/demo-post/abc123/wm-b-v1/full.webp",
          },
        },
        poster: null,
        playback: null,
        sources: [],
      };

      expect(
        supportsPublicMediaPresentations({
          primary: null,
          cover: null,
          content: [item],
          attachments: [],
        })
      ).toBe(false);
    });

    it("accepts complete current v2 candidates", () => {
      const item = {
        hash: "abc123",
        kind: "image" as const,
        role: "content" as const,
        alt: null,
        sourcePath: "blog/assets/photo.png",
        variants: {},
        presentations: {
          content: {
            a: "/api/public/assets/post/demo-post/abc123/wm-a-v2/content.webp",
            b: "/api/public/assets/post/demo-post/abc123/wm-b-v2/content.webp",
          },
          full: {
            a: "/api/public/assets/post/demo-post/abc123/wm-a-v2/full.webp",
            b: "/api/public/assets/post/demo-post/abc123/wm-b-v2/full.webp",
          },
        },
        poster: null,
        playback: null,
        sources: [],
      };

      const media = {
        primary: null,
        cover: null,
        content: [item],
        attachments: [],
      };
      expect(supportsPublicMediaPresentations(media)).toBe(true);
      expect(getPublicMediaWatermarkVersion(media)).toBe("v2");
    });

    it("accepts complete current v3 candidates", () => {
      const item = {
        hash: "abc123",
        kind: "image" as const,
        role: "content" as const,
        alt: null,
        sourcePath: "blog/assets/photo.png",
        variants: {},
        presentations: {
          content: {
            a: "/api/public/assets/post/demo-post/abc123/wm-a-v3/content.webp",
            b: "/api/public/assets/post/demo-post/abc123/wm-b-v3/content.webp",
          },
          full: {
            a: "/api/public/assets/post/demo-post/abc123/wm-a-v3/full.webp",
            b: "/api/public/assets/post/demo-post/abc123/wm-b-v3/full.webp",
          },
        },
        poster: null,
        playback: null,
        sources: [],
      };

      expect(
        supportsPublicMediaPresentations({
          primary: null,
          cover: null,
          content: [item],
          attachments: [],
        })
      ).toBe(true);
    });

    it("accepts complete current v4 candidates", () => {
      const item = {
        hash: "abc123",
        kind: "image" as const,
        role: "content" as const,
        alt: null,
        sourcePath: "blog/assets/photo.png",
        variants: {},
        presentations: {
          content: {
            a: "/api/public/assets/post/demo-post/abc123/wm-a-v4/content.webp",
            b: "/api/public/assets/post/demo-post/abc123/wm-b-v4/content.webp",
          },
          full: {
            a: "/api/public/assets/post/demo-post/abc123/wm-a-v4/full.webp",
            b: "/api/public/assets/post/demo-post/abc123/wm-b-v4/full.webp",
          },
        },
        poster: null,
        playback: null,
        sources: [],
      };

      const media = {
        primary: null,
        cover: null,
        content: [item],
        attachments: [],
      };
      expect(supportsPublicMediaPresentations(media)).toBe(true);
      expect(getPublicMediaWatermarkVersion(media)).toBe("v4");
    });

    it("rejects a cross-version watermark pair across content items", () => {
      const item = (version: "v2" | "v3" | "v4" | "v5") => ({
        hash: "abc123",
        kind: "image" as const,
        role: "content" as const,
        alt: null,
        sourcePath: "blog/assets/photo.png",
        variants: {},
        presentations: {
          content: {
            a: `/api/public/assets/post/demo-post/abc123/wm-a-${version}/content.webp`,
            b: `/api/public/assets/post/demo-post/abc123/wm-b-${version}/content.webp`,
          },
          full: {
            a: `/api/public/assets/post/demo-post/abc123/wm-a-${version}/full.webp`,
            b: `/api/public/assets/post/demo-post/abc123/wm-b-${version}/full.webp`,
          },
        },
        poster: null,
        playback: null,
        sources: [],
      });
      const media = {
        primary: null,
        cover: null,
        content: [item("v2"), item("v3")],
        attachments: [],
      };

      expect(supportsPublicMediaPresentations(media)).toBe(false);
      expect(getPublicMediaWatermarkVersion(media)).toBeNull();
    });
  });
});
