import { createHash } from "node:crypto";

/**
 * Deterministic JSON serialization: object keys sorted, `undefined` dropped.
 * Approval binding and audit digests must not depend on client key order.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? "null" : encoded;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
  return `{${entries.join(",")}}`;
}

/** Irreversible digest used for approval binding and audit input summaries. */
export function digestToolInput(input: unknown): string {
  return createHash("sha256").update(stableStringify(input)).digest("hex");
}
