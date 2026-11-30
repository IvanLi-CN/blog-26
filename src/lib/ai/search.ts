import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { AiUsageContext } from "@/lib/ai-usage";
import { uniqueRankedContent } from "@/lib/search/content-identity";
import { isClippingRowPublic } from "@/server/clipping/projection";
import { executeContentModes } from "@/server/services/content-search";
import { getResolvedLlmConfig } from "@/server/services/llm-settings";
import { db } from "../db";
import { postEmbeddings, posts } from "../schema";
import { isClippingSearchMemo, searchContent } from "../search/content-search";
import { parseSearchQuery } from "../search/query";
import { cosineSimilarity, createEmbedding, hashEmbeddingInput } from "./embeddings";
import { rerank as rerankApi } from "./rerank";
import { getCachedSearchExecution } from "./search-cache";
import { buildSearchSnippet } from "./search-snippet";

export type SemanticSearchInput = {
  q: string;
  topK?: number;
  type?: "all" | "post" | "memo";
  publishedOnly?: boolean;
  model?: string;
  metering?: AiUsageContext;
};

export type SearchResult = {
  /** Internal row identity; defined as non-enumerable on FTS results. */
  id?: string;
  slug: string;
  title?: string | null;
  excerpt?: string | null;
  snippet?: string | null;
  type?: "post" | "memo"; // 用于前端路由跳转
  isClipping?: boolean;
  cosine?: number;
  rerank?: number;
  final?: number;
  searchOrigin?: "keyword" | "ai";
};

type KeywordSearchCandidate = {
  slug?: string | null;
  title?: string | null;
  excerpt?: string | null;
  body?: string | null;
  tags?: string | null;
};

function normalizeSearchText(value: string) {
  return value.normalize("NFKC").toLowerCase();
}

function splitSearchTerms(query: string) {
  const terms = normalizeSearchText(query)
    .split(/[\s/._:;,"'()[\]{}<>|-]+/)
    .map((term) => term.trim())
    .filter((term) => term.length >= 2);
  return Array.from(new Set(terms));
}

function wordsForSearch(value: string) {
  return Array.from(value.normalize("NFKC").matchAll(/[A-Za-z0-9+#.]+|[\p{Script=Han}]+/gu)).map(
    (match) => match[0]
  );
}

function isFalsePositivePrefix(term: string, word: string) {
  if (term !== "arch") return false;
  return /^(aarch64|archive|archives|archived|search|searched|searching)$/i.test(word);
}

function countTermMatches(value: string, term: string) {
  if (!value || !term) return 0;
  let count = 0;
  for (const word of wordsForSearch(value)) {
    const normalizedWord = normalizeSearchText(word);
    if (normalizedWord === term) {
      count += 1;
      continue;
    }
    if (
      /^[a-z0-9+#.]+$/i.test(term) &&
      normalizedWord.startsWith(term) &&
      normalizedWord.length <= term.length + 16 &&
      !isFalsePositivePrefix(term, normalizedWord)
    ) {
      count += 0.72;
    }
  }
  return count;
}

function countPhraseMatches(value: string, query: string) {
  const normalizedValue = normalizeSearchText(value);
  const normalizedQuery = normalizeSearchText(query.trim());
  if (!normalizedValue || normalizedQuery.length < 2) return 0;
  let count = 0;
  let cursor = 0;
  while (true) {
    const index = normalizedValue.indexOf(normalizedQuery, cursor);
    if (index === -1) return count;
    count += 1;
    cursor = index + normalizedQuery.length;
  }
}

function scoreTextField(value: string, query: string, terms: string[], phraseWeight: number) {
  const isSingleAsciiTerm = terms.length === 1 && /^[a-z0-9+#.]+$/i.test(terms[0] ?? "");
  const phraseScore = isSingleAsciiTerm
    ? 0
    : Math.min(4, countPhraseMatches(value, query)) * phraseWeight;
  const termScore = terms.reduce(
    (score, term) => score + Math.min(8, countTermMatches(value, term)),
    0
  );
  return { phraseScore, termScore };
}

export function scoreKeywordSearchCandidate(query: string, candidate: KeywordSearchCandidate) {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return 0;
  const terms = splitSearchTerms(trimmedQuery);
  if (terms.length === 0) return 0;

  const title = candidate.title ?? "";
  const slug = candidate.slug ?? "";
  const excerpt = candidate.excerpt ?? "";
  const body = candidate.body ?? "";
  const tags = candidate.tags ?? "";

  const titleScore = scoreTextField(title, trimmedQuery, terms, 120);
  const excerptScore = scoreTextField(excerpt, trimmedQuery, terms, 42);
  const bodyScore = scoreTextField(body, trimmedQuery, terms, 14);
  const tagScore = scoreTextField(tags, trimmedQuery, terms, 36);
  const slugScore = scoreTextField(slug.replace(/-/g, " "), trimmedQuery, terms, 24);

  const normalizedTitle = normalizeSearchText(title.trim());
  const normalizedQuery = normalizeSearchText(trimmedQuery);
  const titleBonus =
    normalizedTitle === normalizedQuery
      ? 160
      : normalizedTitle.startsWith(normalizedQuery)
        ? 48
        : 0;

  return (
    titleBonus +
    titleScore.phraseScore +
    titleScore.termScore * 34 +
    excerptScore.phraseScore +
    excerptScore.termScore * 14 +
    bodyScore.phraseScore +
    bodyScore.termScore * 3 +
    tagScore.phraseScore +
    tagScore.termScore * 18 +
    slugScore.phraseScore +
    slugScore.termScore * 8
  );
}

async function keywordFallback(input: SemanticSearchInput): Promise<SearchResult[]> {
  return searchContent(input);
}

type SemanticExecution = {
  results: SearchResult[];
  source: "semantic" | "fts";
};

const MAX_SEMANTIC_VECTOR_ROWS = 10_000;
type ResolvedSearchConfig = Awaited<ReturnType<typeof getResolvedLlmConfig>>;

export function meteringForStage(metering: AiUsageContext | undefined, stage: string) {
  if (!metering) return undefined;
  const root =
    metering.idempotencyKey ?? metering.logicalRequestId ?? `${metering.feature}:${randomUUID()}`;
  return { ...metering, idempotencyKey: `${root}:${stage}` };
}

function buildProviderFingerprint(
  mode: "semantic" | "enhanced",
  input: SemanticSearchInput & { rerankerModel?: string },
  resolved: ResolvedSearchConfig
) {
  return hashEmbeddingInput(
    JSON.stringify({
      embedding: {
        model: input.model || resolved.embedding.model || "BAAI/bge-m3",
        baseUrl: resolved.embedding.baseUrl,
        apiKey: resolved.embedding.apiKey,
      },
      ...(mode === "enhanced"
        ? {
            rerank: {
              model: input.rerankerModel || resolved.rerank.model,
              baseUrl: resolved.rerank.baseUrl,
              apiKey: resolved.rerank.apiKey,
            },
          }
        : {}),
    })
  );
}

async function buildSearchCacheInput<T extends SemanticSearchInput & { rerankerModel?: string }>(
  mode: "semantic" | "enhanced",
  input: T
) {
  try {
    const resolved = await getResolvedLlmConfig();
    return {
      ...input,
      providerFingerprint: buildProviderFingerprint(mode, input, resolved),
    };
  } catch {
    return { ...input, providerFingerprint: "config-unavailable" };
  }
}

function decodeStoredVector(buffer: Buffer, expectedDimension: number): number[] | null {
  if (buffer.byteLength === 0 || buffer.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
    return null;
  }

  const dimension = buffer.byteLength / Float32Array.BYTES_PER_ELEMENT;
  if (dimension !== expectedDimension) return null;

  const vector = Array.from({ length: dimension }, (_, index) =>
    buffer.readFloatLE(index * Float32Array.BYTES_PER_ELEMENT)
  );
  return vector.every(Number.isFinite) ? vector : null;
}

async function computeSemantic(input: SemanticSearchInput): Promise<SemanticExecution> {
  const fallback = async (): Promise<SemanticExecution> => ({
    results: await keywordFallback(input),
    source: "fts",
  });

  // Advanced syntax must be enforced by the controlled FTS compiler. Semantic
  // embeddings cannot preserve field, boolean, phrase, prefix, or literal-retry semantics.
  if (parseSearchQuery(input.q).mode !== "simple") return fallback();

  let resolved: Awaited<ReturnType<typeof getResolvedLlmConfig>>;
  try {
    resolved = await getResolvedLlmConfig();
  } catch {
    return fallback();
  }
  const model = input.model || resolved.embedding.model || "BAAI/bge-m3";
  const targetTypes =
    input.type && input.type !== "all" ? [input.type] : (["post", "memo"] as const);
  const vectorConditions = [
    eq(postEmbeddings.modelName, model),
    inArray(postEmbeddings.type, targetTypes),
    eq(posts.type, postEmbeddings.type),
    isNotNull(postEmbeddings.vector),
    isNull(posts.archivedAt),
  ];
  if (input.publishedOnly !== false) {
    vectorConditions.push(eq(posts.draft, false), eq(posts.public, true));
  }

  try {
    const countRows = await db
      .select({ count: sql<number>`count(*)` })
      .from(postEmbeddings)
      .innerJoin(posts, eq(postEmbeddings.slug, posts.slug))
      .where(and(...vectorConditions));
    const vectorRowCount = countRows[0]?.count ?? 0;
    if (vectorRowCount === 0 || vectorRowCount > MAX_SEMANTIC_VECTOR_ROWS) {
      return fallback();
    }
  } catch {
    return fallback();
  }

  let qv: number[];
  try {
    const { vector } = await createEmbedding(input.q, model, {
      metering: meteringForStage(
        { ...input.metering, feature: input.metering?.feature ?? "search-embedding" },
        "semantic-embedding"
      ),
    });
    qv = vector;
  } catch {
    return fallback();
  }

  let eb: Array<{ slug: string; vector: Buffer | null }>;
  try {
    eb = (await db
      .select({ slug: postEmbeddings.slug, vector: postEmbeddings.vector })
      .from(postEmbeddings)
      .innerJoin(posts, eq(postEmbeddings.slug, posts.slug))
      .where(and(...vectorConditions))
      .limit(MAX_SEMANTIC_VECTOR_ROWS + 1)) as Array<{
      slug: string;
      vector: Buffer | null;
    }>;
    if (eb.length > MAX_SEMANTIC_VECTOR_ROWS) return fallback();
  } catch {
    return fallback();
  }

  // 计算每个 slug 的最大 cosine
  const scoreBySlug = new Map<string, number>();
  try {
    for (const row of eb) {
      if (!row.vector) continue;
      const vec = decodeStoredVector(row.vector as unknown as Buffer, qv.length);
      if (!vec) return fallback();
      const s = cosineSimilarity(qv, vec);
      if (!Number.isFinite(s)) return fallback();
      const prev = scoreBySlug.get(row.slug) ?? -Infinity;
      if (s > prev) scoreBySlug.set(row.slug, s);
    }
  } catch {
    return fallback();
  }

  // 过滤文章状态
  const slugs = Array.from(scoreBySlug.keys());
  if (slugs.length === 0) return fallback();
  const postConditions = [inArray(posts.slug, slugs), inArray(posts.type, targetTypes)];
  postConditions.push(isNull(posts.archivedAt));
  if (input.publishedOnly !== false) {
    postConditions.push(eq(posts.draft, false), eq(posts.public, true));
  }
  const postsRows = await db
    .select({
      id: posts.id,
      slug: posts.slug,
      title: posts.title,
      excerpt: posts.excerpt,
      body: posts.body,
      draft: posts.draft,
      public: posts.public,
      type: posts.type,
      tags: posts.tags,
      publishDate: posts.publishDate,
    })
    .from(posts)
    .where(and(...postConditions));
  if (postsRows.length === 0) return fallback();

  const rankedResults = postsRows.map((p) => ({
    id: p.id,
    slug: p.slug,
    title: p.title,
    excerpt: p.excerpt,
    snippet: buildSearchSnippet(input.q, p),
    type: p.type === "post" || p.type === "memo" ? p.type : undefined,
    ...(isClippingSearchMemo(p.type, p.tags) ? { isClipping: true } : {}),
    cosine: scoreBySlug.get(p.slug) ?? 0,
    publishDate: p.publishDate,
  }));

  rankedResults.sort((a, b) => {
    const cosineDiff = (b.cosine ?? 0) - (a.cosine ?? 0);
    if (cosineDiff !== 0) return cosineDiff;
    const publishDateDiff = b.publishDate - a.publishDate;
    if (publishDateDiff !== 0) return publishDateDiff;
    return b.id.localeCompare(a.id);
  });

  const results: SearchResult[] = uniqueRankedContent(rankedResults)
    .slice(0, input.topK ?? 50)
    .map(({ id, publishDate: _publishDate, ...result }) => {
      Object.defineProperty(result, "id", { value: id });
      return result;
    }) as SearchResult[];
  return { results, source: "semantic" };
}

async function getSemanticExecution(input: SemanticSearchInput): Promise<SemanticExecution> {
  if (!input.q.trim()) return { results: [], source: "fts" };
  const cacheInput = await buildSearchCacheInput("semantic", input);
  const execution = await getCachedSearchExecution("semantic", cacheInput, async () => {
    const execution = await computeSemantic(input);
    return {
      results: execution.results,
      source: execution.source,
      cacheable: execution.source === "semantic",
    };
  });
  const results =
    input.publishedOnly !== false
      ? await filterPublishedClippingResults(execution.results)
      : execution.results;
  return {
    results,
    source: execution.source === "fts" ? "fts" : "semantic",
  };
}

export async function filterPublishedClippingResults(results: SearchResult[]) {
  const memoIds = Array.from(
    new Set(
      results
        .filter((result) => result.type === "memo")
        .flatMap((result) => (result.id ? [result.id] : []))
    )
  );
  if (!results.some((result) => result.type === "memo")) return results;
  const rows = memoIds.length
    ? await db
        .select()
        .from(posts)
        .where(
          and(
            eq(posts.type, "memo"),
            inArray(posts.id, memoIds),
            eq(posts.draft, false),
            eq(posts.public, true),
            isNull(posts.archivedAt)
          )
        )
    : [];
  const publicById = new Map(
    await Promise.all(rows.map(async (row) => [row.id, await isClippingRowPublic(row)] as const))
  );
  return results.filter(
    (result) => result.type !== "memo" || publicById.get(result.id ?? "") === true
  );
}

export async function semantic(input: SemanticSearchInput): Promise<SearchResult[]> {
  return (await getSemanticExecution(input)).results;
}

/** Legacy array contract; model retains its embedding meaning. */
export async function enhanced(
  input: SemanticSearchInput & { rerankTopK?: number; rerank?: boolean; rerankerModel?: string }
): Promise<SearchResult[]> {
  // Keep the historical override accepted. The new RAG path owns its model
  // policy, while legacy callers may still supply a reranker model directly.
  if (input.rerank !== false && input.rerankerModel !== undefined)
    return legacyEnhancedWithReranker(input);
  if (input.rerank === false) return (await getSemanticExecution(input)).results;
  return (
    await executeContentModes(
      {
        q: input.q,
        mode: "rag",
        topK: input.topK ?? 50,
        type: input.type ?? "all",
      },
      {
        publishedOnly: input.publishedOnly,
        embeddingModel: input.model,
        candidateLimit: input.rerankTopK,
        metering: input.metering,
      }
    )
  ).results as SearchResult[];
}

async function legacyEnhancedWithReranker(
  input: SemanticSearchInput & { rerankTopK?: number; rerank?: boolean; rerankerModel?: string }
): Promise<SearchResult[]> {
  const base = await getSemanticExecution(input);
  if (base.source === "fts" || !base.results.length) return base.results;
  const docs = base.results
    .slice(0, input.rerankTopK ?? 20)
    .map((result) => `${result.title || result.slug}\n\n${result.excerpt || ""}`);
  try {
    const items = await rerankApi(input.q, docs, {
      model: input.rerankerModel,
      topN: docs.length,
      metering: meteringForStage(input.metering, "legacy-rerank"),
    });
    const max = Math.max(...items.map((item) => item.score));
    const min = Math.min(...items.map((item) => item.score));
    const normalize = (score: number) => (max === min ? 0 : (score - min) / (max - min));
    const beta = Number(process.env.RERANKER_WEIGHT || 0.7);
    const ranked = base.results
      .map((result, index) => {
        const score = items.find((item) => item.index === index)?.score ?? 0;
        const final = (0.3 * ((result.cosine ?? 0) + 1)) / 2 + beta * normalize(score);
        const rankedResult = { ...result, rerank: score, final };
        if (result.id) Object.defineProperty(rankedResult, "id", { value: result.id });
        return rankedResult;
      })
      .sort((a, b) => (b.final ?? 0) - (a.final ?? 0));
    return input.publishedOnly !== false ? filterPublishedClippingResults(ranked) : ranked;
  } catch {
    return input.publishedOnly !== false
      ? filterPublishedClippingResults(base.results)
      : base.results;
  }
}
