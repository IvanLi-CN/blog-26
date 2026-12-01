import {
  autoFixFrontmatterStyle,
  parseFrontmatterDocument,
  updateFrontmatterDocument,
  validateFrontmatterText,
} from "@/lib/frontmatter-document";
import type { PrepareDocumentResult } from "./document-types";

/**
 * Shared save preparation: parse the document, optionally normalize the
 * frontmatter style, validate it, and only then hand structured fields to a
 * domain adapter. Errors block the write and keep the current input.
 */
export function prepareDocumentWrite(
  content: string,
  options: { fixFrontmatterStyle?: boolean } = {}
): PrepareDocumentResult {
  const parsed = parseFrontmatterDocument(content);
  const fix =
    options.fixFrontmatterStyle === false
      ? { frontmatterText: parsed.frontmatterText, fixedFields: [] as string[] }
      : autoFixFrontmatterStyle(parsed.frontmatterText);
  const normalizedContent =
    fix.frontmatterText === parsed.frontmatterText
      ? content
      : updateFrontmatterDocument(content, fix.frontmatterText);
  const final =
    fix.frontmatterText === parsed.frontmatterText
      ? parsed
      : parseFrontmatterDocument(normalizedContent);
  const diagnostics = validateFrontmatterText(final.frontmatterText).diagnostics;

  if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
    return { ok: false, diagnostics };
  }

  return {
    ok: true,
    document: {
      content: normalizedContent,
      frontmatter: final.frontmatter,
      frontmatterText: final.frontmatterText,
      body: final.body,
      fixedFields: fix.fixedFields,
      diagnostics,
    },
  };
}
