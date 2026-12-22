import type { AiUsageContext } from "@/lib/ai-usage";
import {
  type ContentSearchEnvelope,
  type ContentSearchExecutionContext,
  contentSearchInputSchema,
  executeContentModes,
} from "./content-search";

export type SearchQueryContext = Pick<
  ContentSearchExecutionContext,
  "isAdmin" | "publishedOnly" | "canReadPrivate" | "signal" | "metering" | "transport"
>;

/**
 * Shared entry point for `search.query` and the assistant's internal search.
 *
 * Visibility, degradation, ranking, and metering stay in `executeContentModes`;
 * callers only supply the principal's scope and optional usage context.
 */
export function executeSearchQuery(
  raw: unknown,
  context: SearchQueryContext = {}
): Promise<ContentSearchEnvelope> {
  const input = contentSearchInputSchema.parse(raw);
  return executeContentModes(input, context);
}

/** Metering for a surface that is not a personal assistant question. */
export function searchQueryMetering(isAdmin: boolean): AiUsageContext {
  return {
    feature: "search-query",
    isAdmin,
    chargePersonalQuota: false,
    chargeQuestion: false,
  };
}
