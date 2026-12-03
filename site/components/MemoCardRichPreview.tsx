import { MarkdownRenderer } from "@/components/common/MarkdownRenderer";

const RICH_CONTENT_PATTERN =
  /(^|\n)\s*(?:#{1,6}\s|```|~~~|\$\$|!\[|<table\b|<details\b|<dl\b|\|.+\||>\s|[-*+]\s+\[[ xX]\]|\[\^\d+)|\*\*[^*]+\*\*/m;

function stripLeadingTitle(content: string, title: string | null | undefined) {
  const [firstLine, ...rest] = content.trim().split("\n");
  const match = firstLine?.match(/^#{1,6}\s+(.+?)\s*#*$/u);
  if (match && (!title || match[1]?.trim() === title.trim())) {
    return rest.join("\n").trim();
  }
  return content.trim();
}

export function hasMemoCardRichPreview(
  content: string | null | undefined,
  title: string | null | undefined
) {
  if (!content?.trim()) return false;
  const preview = stripLeadingTitle(content, title);
  return preview.length > 0 && RICH_CONTENT_PATTERN.test(preview);
}

export default function MemoCardRichPreview({
  content,
  title,
}: {
  content: string | null | undefined;
  title: string | null | undefined;
}) {
  if (!hasMemoCardRichPreview(content, title)) return null;

  return (
    <div className="memo-card-rich" data-testid="memo-card-rich-preview">
      <MarkdownRenderer
        content={stripLeadingTitle(content ?? "", title)}
        variant="memo"
        surface="public"
        enableCodeFolding={false}
        enableImageLightbox
      />
    </div>
  );
}
