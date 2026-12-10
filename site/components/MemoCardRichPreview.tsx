import { MarkdownRenderer } from "@/components/common/MarkdownRenderer";
import { stripMatchingLeadingTitleHeading } from "@/lib/markdown-utils";
import { buildMemoCardPreview } from "@/lib/memo-card-preview";
import type { PublicMediaContext } from "@/lib/public-media";

const RICH_CONTENT_PATTERN =
  /(^|\n)\s*(?:#{1,6}\s|```|~~~|\$\$|!\[|<table\b|<details\b|<dl\b|\|.+\||>\s|[-*+]\s+\[[ xX]\])|\*\*[^*]+\*\*|\[[^\]\n]+\]\([^)\n]+\)|\bhttps?:\/\/[^\s<]+|\bwww\.[^\s<]+/m;

function stripFootnotePreviewMarkup(content: string) {
  return content
    .replace(/\[\^\d+\]/g, "")
    .replace(/^\[\^\d+\]:.*$/gm, "")
    .trim();
}

function cardPreviewContent(content: string | null | undefined, title: string | null | undefined) {
  return buildMemoCardPreview(
    stripFootnotePreviewMarkup(stripMatchingLeadingTitleHeading(content ?? "", title))
  );
}

export function hasMemoCardRichPreview(
  content: string | null | undefined,
  title: string | null | undefined
) {
  if (!content?.trim()) return false;
  const preview = cardPreviewContent(content, title);
  return preview.length > 0 && RICH_CONTENT_PATTERN.test(preview);
}

const LINK_CONTENT_PATTERN =
  /\[[^\]\n]+\]\([^)\n]+\)|\[[^\]\n]+\]\[[^\]\n]*\]|\bhttps?:\/\/[^\s<]+|\bwww\.[^\s<]+|\bmailto:[^\s<]+/m;

export function hasMemoCardLinkPreview(
  content: string | null | undefined,
  title: string | null | undefined
) {
  if (!content?.trim()) return false;
  return LINK_CONTENT_PATTERN.test(cardPreviewContent(content, title));
}

export default function MemoCardRichPreview({
  content,
  title,
  articlePath,
  memoSlug,
  publicAssetVersion,
}: {
  content: string | null | undefined;
  title: string | null | undefined;
  articlePath?: string;
  memoSlug?: string;
  publicAssetVersion?: string | null;
}) {
  if (!hasMemoCardRichPreview(content, title)) return null;

  const publicMediaContext: PublicMediaContext | undefined =
    memoSlug && articlePath ? { kind: "memo", slug: memoSlug, filePath: articlePath } : undefined;

  return (
    <div className="memo-card-rich" data-testid="memo-card-rich-preview">
      <MarkdownRenderer
        content={cardPreviewContent(content, title)}
        instanceId={memoSlug}
        variant="memo"
        surface="public"
        articlePath={articlePath}
        publicMediaContext={publicMediaContext}
        publicAssetVersion={publicAssetVersion}
        removeTags
        rewritePublicSitePaths
        enableCodeFolding={false}
        enableImageLightbox
      />
    </div>
  );
}
