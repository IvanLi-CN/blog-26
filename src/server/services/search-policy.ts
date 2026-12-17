import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, initializeDB } from "@/lib/db";
import { llmSettings, searchSettings } from "@/lib/schema";
import { NAME_POLICY_VERSION } from "@/lib/search/native-query";
import {
  type AdminSearchSettings,
  type AiSearchMode,
  DEFAULT_SEARCH_POLICY,
  type SearchPolicy,
  type SearchQuality,
  type SearchQualityStatus,
  type SearchReason,
  type SearchSettings,
  searchPolicySchema,
} from "@/lib/search/settings";
import { getResolvedLlmConfig, type ResolvedTierConfig } from "./llm-settings";
import { SEARCH_MODEL_PROMPTS } from "./search-model";
import { SEARCH_RETRIEVAL_VERSION } from "./search-ranking";

export const SEARCH_PROMPT_VERSION = "search-list-v1";
export const SEARCH_QUALITY_VERSION = {
  rag: "synthetic-search-v2",
};
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** Stored rows may still carry modes the current schema no longer declares; drop them before use. */
function withoutRemovedModes(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "rewrite"));
}

function getQualityStatus(
  quality: SearchQuality | undefined,
  fingerprint?: string
): SearchQualityStatus {
  if (!quality) return "not-run";
  if (!fingerprint || quality.fingerprint !== fingerprint) return "stale";
  return quality.passed ? "passed" : "failed";
}
export async function readSearchSettings(): Promise<SearchSettings> {
  await initializeDB();
  const row = await db.select().from(searchSettings).where(eq(searchSettings.id, "default")).get();
  if (!row) return { policy: structuredClone(DEFAULT_SEARCH_POLICY), quality: {} };
  const parsed = JSON.parse(row.config) as {
    policy?: unknown;
    quality?: unknown;
  };
  const policy = searchPolicySchema.parse(withoutRemovedModes(parsed.policy));
  const qualityValue = withoutRemovedModes(parsed.quality);
  const quality =
    qualityValue && typeof qualityValue === "object" && !Array.isArray(qualityValue)
      ? qualityValue
      : {};
  return { policy, quality } as SearchSettings;
}
export type ResolvedSearchPolicy = {
  policy: SearchPolicy[AiSearchMode];
  reason?: SearchReason;
  qualityStatus: SearchQualityStatus;
  chat?: ResolvedTierConfig;
  resolved?: Awaited<ReturnType<typeof getResolvedLlmConfig>>;
  fingerprint?: string;
};
export async function resolveSearchPolicy(
  mode: AiSearchMode,
  settings?: SearchSettings
): Promise<ResolvedSearchPolicy> {
  const stored = settings ?? (await readSearchSettings());
  const policy = stored.policy[mode];
  const quality = stored.quality[mode];
  if (!policy.enabled)
    return { policy, reason: "disabled" as const, qualityStatus: getQualityStatus(quality) };
  let resolved: Awaited<ReturnType<typeof getResolvedLlmConfig>>;
  try {
    resolved = await getResolvedLlmConfig();
  } catch {
    return { policy, reason: "unconfigured" as const, qualityStatus: getQualityStatus(quality) };
  }
  const chat = { ...resolved.chat, model: policy.model ?? resolved.chat.model };
  if (!chat.apiKey || !chat.baseUrl || !chat.model)
    return { policy, reason: "unconfigured" as const, qualityStatus: getQualityStatus(quality) };
  if (!resolved.embedding.apiKey || !resolved.embedding.baseUrl || !resolved.embedding.model)
    return { policy, reason: "unconfigured" as const, qualityStatus: getQualityStatus(quality) };
  const fingerprint = hash(
    JSON.stringify({
      mode,
      policy,
      chat: { model: chat.model, baseUrl: chat.baseUrl, key: hash(chat.apiKey) },
      embedding: {
        model: resolved.embedding.model,
        baseUrl: resolved.embedding.baseUrl,
        key: hash(resolved.embedding.apiKey ?? ""),
      },
      prompt: { version: SEARCH_PROMPT_VERSION, content: SEARCH_MODEL_PROMPTS.rag },
      quality: SEARCH_QUALITY_VERSION[mode],
      names: NAME_POLICY_VERSION,
      retrieval: SEARCH_RETRIEVAL_VERSION,
    })
  );
  return {
    policy,
    chat,
    resolved,
    fingerprint,
    qualityStatus: getQualityStatus(quality, fingerprint),
  };
}
export async function getAdminSearchSettings(): Promise<AdminSearchSettings> {
  const settings = await readSearchSettings();
  const rag = await resolveSearchPolicy("rag", settings);
  return {
    ...settings,
    status: {
      rag: {
        available: !rag.reason,
        reason: rag.reason,
        qualityStatus: rag.qualityStatus,
      },
    },
  };
}
export async function saveSearchPolicy(input: unknown) {
  const policy = searchPolicySchema.parse(input);
  const previous = await readSearchSettings();
  const quality = { ...previous.quality };
  if (JSON.stringify(policy.rag) !== JSON.stringify(previous.policy.rag)) delete quality.rag;
  await db
    .insert(searchSettings)
    .values({ id: "default", config: JSON.stringify({ policy, quality }), updatedAt: Date.now() })
    .onConflictDoUpdate({
      target: searchSettings.id,
      set: { config: JSON.stringify({ policy, quality }), updatedAt: Date.now() },
    });
  return getAdminSearchSettings();
}
/** Compare and save synchronously in SQLite, so a stale run cannot bless new policy or provider settings. */
export async function recordSearchQuality(
  mode: AiSearchMode,
  fingerprint: string,
  passed: boolean
) {
  const settings = await readSearchSettings();
  const providerRevision = await db
    .select({ config: llmSettings.config, updatedAt: llmSettings.updatedAt })
    .from(llmSettings)
    .where(eq(llmSettings.id, "default"))
    .get();
  const expectedProviderRevision = {
    configHash: hash(providerRevision?.config ?? ""),
    updatedAt: providerRevision?.updatedAt ?? null,
  };
  const expectedPolicy = JSON.stringify(settings.policy);
  const current = await resolveSearchPolicy(mode, settings);
  if (current.fingerprint !== fingerprint) return false;
  const saved = db.transaction((tx) => {
    const latestProvider = tx
      .select({ config: llmSettings.config, updatedAt: llmSettings.updatedAt })
      .from(llmSettings)
      .where(eq(llmSettings.id, "default"))
      .get();
    if (
      hash(latestProvider?.config ?? "") !== expectedProviderRevision.configHash ||
      (latestProvider?.updatedAt ?? null) !== expectedProviderRevision.updatedAt
    )
      return false;
    const row = tx.select().from(searchSettings).where(eq(searchSettings.id, "default")).get();
    const stored = row
      ? (JSON.parse(row.config) as { policy?: unknown; quality?: unknown })
      : undefined;
    const latest: SearchSettings = {
      policy: stored
        ? searchPolicySchema.parse(withoutRemovedModes(stored.policy))
        : structuredClone(DEFAULT_SEARCH_POLICY),
      quality: (stored ? withoutRemovedModes(stored.quality) : {}) as SearchSettings["quality"],
    };
    if (JSON.stringify(latest.policy) !== expectedPolicy) return false;
    latest.quality[mode] = { fingerprint, passed, validatedAt: Date.now() };
    tx.insert(searchSettings)
      .values({ id: "default", config: JSON.stringify(latest), updatedAt: Date.now() })
      .onConflictDoUpdate({
        target: searchSettings.id,
        set: { config: JSON.stringify(latest), updatedAt: Date.now() },
      })
      .run();
    return true;
  });
  return saved;
}
