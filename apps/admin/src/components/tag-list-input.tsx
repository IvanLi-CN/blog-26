import { Button, Input } from "~/components/ui";

export function appendTagSuggestion(value: string, tag: string): string {
  const baseParts = value.split(",");
  baseParts.pop();
  const prefix = baseParts.join(",").trim();
  const next = prefix ? `${prefix}, ${tag}` : tag;
  return `${next}, `;
}

/**
 * Comma-separated tag input with explicit suggestion chips. Suggestions append
 * to or complete the current token instead of replacing the whole value.
 */
export function TagListInput({
  value,
  onChange,
  suggestions,
  ariaLabel,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  suggestions: string[];
  ariaLabel: string;
  placeholder?: string;
}) {
  const parts = value.split(",");
  const currentToken = (parts.at(-1) ?? "").trim();
  const existing = new Set(parts.map((part) => part.trim().toLowerCase()).filter(Boolean));
  const currentTokenComplete =
    !value.trimEnd().endsWith(",") &&
    currentToken.length > 0 &&
    suggestions.some((tag) => tag.toLowerCase() === currentToken.toLowerCase());
  const query = currentTokenComplete ? "" : currentToken.toLowerCase();
  const filtered = suggestions
    .filter((tag) => !existing.has(tag.toLowerCase()))
    .filter((tag) => !query || tag.toLowerCase().includes(query))
    .slice(0, 8);

  const append = (tag: string) => {
    if (currentTokenComplete) {
      const prefix = value.trim().replace(/,$/, "").trim();
      onChange(prefix ? `${prefix}, ${tag}, ` : `${tag}, `);
      return;
    }
    onChange(appendTagSuggestion(value, tag));
  };

  return (
    <div>
      <Input
        value={value}
        aria-label={ariaLabel}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
      {filtered.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {filtered.map((tag) => (
            <Button
              key={tag}
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => append(tag)}
            >
              {tag}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
