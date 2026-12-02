/**
 * Tiered command matching for the public command box. The contract lives in
 * docs/specs/internal-tool-layer/SPEC.md ("命令检索规则"): key beats Chinese,
 * Chinese beats English; within a tier stronger match levels beat weaker ones.
 */

export type CommandMatchTier = "key" | "zh" | "en";

export type CommandMatchLevel =
  | "exact"
  | "prefix"
  | "tokenExact"
  | "tokenPrefix"
  | "substring"
  | "bigram"
  | "subsequence";

export type CommandMatchLocale = {
  primary: readonly string[];
  secondary?: readonly string[];
};

export type CommandMatchFields = {
  key?: readonly string[];
  zh?: CommandMatchLocale;
  en?: CommandMatchLocale;
};

export type CommandMatch = {
  score: number;
  strong: boolean;
  tier: CommandMatchTier;
  level: CommandMatchLevel;
};

const TIER_WEIGHT: Record<CommandMatchTier, number> = {
  key: 3,
  zh: 2,
  en: 1,
};

const LEVEL_WEIGHT: Record<CommandMatchLevel, number> = {
  exact: 7,
  prefix: 6,
  tokenExact: 5,
  tokenPrefix: 4,
  substring: 3,
  bigram: 2,
  subsequence: 1,
};

const ROLE_WEIGHT = { primary: 2, secondary: 1 } as const;

type LevelMatch = { level: CommandMatchLevel; quality: number };

type LevelOptions = {
  allowBigram: boolean;
  allowSubsequence: boolean;
};

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\-_.:/]+/g, " ")
    .trim();
}

function compact(value: string): string {
  return normalize(value).replace(/\s+/g, "");
}

function hasCjk(value: string): boolean {
  return /[\u3400-\u9fff\uf900-\ufaff]/u.test(value);
}

function bigrams(value: string): string[] {
  const characters = compact(value);
  const pairs: string[] = [];
  for (let index = 0; index < characters.length - 1; index += 1) {
    pairs.push(characters.slice(index, index + 2));
  }
  return pairs;
}

function matchSubsequence(query: string, field: string) {
  if (query.length < 4) return null;
  let cursor = -1;
  let gaps = 0;
  for (const character of query) {
    const next = field.indexOf(character, cursor + 1);
    if (next === -1) return null;
    gaps += next - cursor - 1;
    cursor = next;
  }
  const coverage = query.length / field.length;
  if (coverage < 0.8 || gaps > 2) return null;
  return { coverage, gaps };
}

function levelFor(field: string, query: string, options: LevelOptions): LevelMatch | null {
  const normalizedField = normalize(field);
  const normalizedQuery = normalize(query);
  if (!normalizedField || !normalizedQuery) return null;

  const compactField = compact(field);
  const compactQuery = compact(query);

  if (normalizedField === normalizedQuery || compactField === compactQuery) {
    return { level: "exact", quality: 1000 };
  }

  if (
    normalizedField.startsWith(normalizedQuery) ||
    (hasCjk(normalizedQuery) && compactField.startsWith(compactQuery))
  ) {
    return { level: "prefix", quality: 950 };
  }

  const fieldTokens = normalizedField.split(" ");
  const queryTokens = normalizedQuery.split(" ");
  if (queryTokens.length === 1 && fieldTokens.includes(normalizedQuery)) {
    return { level: "tokenExact", quality: 900 };
  }
  if (queryTokens.length === 1 && fieldTokens.some((token) => token.startsWith(normalizedQuery))) {
    return { level: "tokenPrefix", quality: 850 };
  }

  const substringIndex = normalizedField.indexOf(normalizedQuery);
  if (substringIndex >= 0) {
    return { level: "substring", quality: 800 - Math.min(substringIndex, 50) };
  }

  if (options.allowBigram && hasCjk(normalizedQuery) && compactQuery.length >= 2) {
    const queryPairs = bigrams(compactQuery);
    const fieldPairs = new Set(bigrams(compactField));
    const covered = queryPairs.filter((pair) => fieldPairs.has(pair)).length;
    const coverage = covered / queryPairs.length;
    if (coverage >= 0.6) {
      return { level: "bigram", quality: 700 + Math.round(coverage * 100) };
    }
  }

  if (options.allowSubsequence && !hasCjk(normalizedQuery)) {
    const subsequence = matchSubsequence(compactQuery, compactField);
    if (subsequence) {
      return {
        level: "subsequence",
        quality: 600 + Math.round(subsequence.coverage * 100) - Math.min(subsequence.gaps, 50),
      };
    }
  }

  return null;
}

function localeFor(
  tier: CommandMatchTier,
  fields: CommandMatchFields
): CommandMatchLocale | undefined {
  if (tier === "key") {
    return fields.key ? { primary: fields.key } : undefined;
  }
  return tier === "zh" ? fields.zh : fields.en;
}

export function matchCommand(
  fields: CommandMatchFields | undefined,
  query: string
): CommandMatch | null {
  if (!fields || !normalize(query)) return null;

  let best: CommandMatch | null = null;
  const tiers: CommandMatchTier[] = ["key", "zh", "en"];

  for (const tier of tiers) {
    const locale = localeFor(tier, fields);
    if (!locale) continue;
    for (const role of ["primary", "secondary"] as const) {
      for (const field of locale[role] ?? []) {
        const match = levelFor(field, query, {
          allowBigram: tier === "zh",
          allowSubsequence: tier === "en",
        });
        if (!match) continue;
        const score =
          TIER_WEIGHT[tier] * 1_000_000 +
          LEVEL_WEIGHT[match.level] * 100_000 +
          ROLE_WEIGHT[role] * 10_000 +
          match.quality;
        if (!best || score > best.score) {
          best = {
            score,
            strong: match.level !== "subsequence",
            tier,
            level: match.level,
          };
        }
      }
    }
  }

  return best;
}
