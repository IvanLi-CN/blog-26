import { asc, inArray } from "drizzle-orm";
import { db, initializeDB } from "@/lib/db";
import { tags as tagsTable } from "@/lib/schema";
import { normalizeTagPath } from "@/lib/tag-directory";

/**
 * Tag descriptions are enhancement information: they attach to a shared tag
 * identity for reading but never create the identity, membership, or counts.
 */
export async function getAllTagDescriptions(): Promise<Record<string, string>> {
  if (!db) await initializeDB();
  if (!db) throw new Error("DB not initialized");
  const rows = await db
    .select({ id: tagsTable.id, description: tagsTable.description })
    .from(tagsTable)
    .orderBy(asc(tagsTable.id));
  const out: Record<string, string> = {};
  const canonical = new Set<string>();
  for (const row of rows) {
    if (!row.description.trim()) continue;
    const normalized = normalizeTagPath(row.id);
    if (!normalized) continue;
    if (row.id === normalized) {
      out[normalized] = row.description;
      canonical.add(normalized);
    } else if (!canonical.has(normalized)) {
      out[normalized] = row.description;
    }
  }
  return out;
}

export async function assignTagDescription(
  tagId: string,
  description: string | null | undefined
): Promise<string> {
  if (!db) await initializeDB();
  if (!db) throw new Error("DB not initialized");
  const id = normalizeTagPath(tagId);
  if (!id) throw new Error("Tag id must not be empty");
  const value = (description ?? "").trim();
  const now = Math.floor(Date.now() / 1000);
  const rows = await db.select().from(tagsTable).orderBy(asc(tagsTable.id));
  const matching = rows.filter((row) => normalizeTagPath(row.id) === id);
  const existing = matching.find((row) => row.id === id);
  const aliases = matching.filter((row) => row.id !== id);
  const pick = <K extends "icon" | "categoryKey" | "categoryTitle">(key: K) =>
    existing?.[key] ?? aliases.find((row) => row[key] != null)?.[key] ?? null;
  const icon = pick("icon");
  const categoryKey = pick("categoryKey");
  const categoryTitle = pick("categoryTitle");
  const createdAt = existing?.createdAt ?? aliases[0]?.createdAt ?? now;
  const postCount = existing?.postCount ?? aliases[0]?.postCount ?? 0;
  const memoCount = existing?.memoCount ?? aliases[0]?.memoCount ?? 0;
  await db.transaction(async (tx) => {
    if (aliases.length > 0) {
      await tx.delete(tagsTable).where(
        inArray(
          tagsTable.id,
          aliases.map((row) => row.id)
        )
      );
    }
    await tx
      .insert(tagsTable)
      .values({
        id,
        categoryKey,
        categoryTitle,
        icon,
        description: value,
        postCount,
        memoCount,
        createdAt,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: tagsTable.id,
        set: { categoryKey, categoryTitle, icon, description: value, updatedAt: now },
      });
  });
  return value;
}

export interface DormantTagEnhancement {
  id: string;
  icon: string | null;
  description: string;
  categoryKey: string | null;
  categoryTitle: string | null;
}

export class TagEnhancementConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TagEnhancementConflictError";
  }
}

function collectProtectedIconFallbackIds(known: Set<string>): Set<string> {
  const protectedIds = new Set<string>();
  for (const tag of known) {
    protectedIds.add(tag.toLowerCase());
    const segments = tag.split("/");
    protectedIds.add(segments[segments.length - 1].toLowerCase());
  }
  return protectedIds;
}

/**
 * Enhancement rows whose tag identity no content references: kept so a
 * temporary content removal does not lose configured icons, groups or text.
 * Rows that still act as a case-insensitive full-path or leaf icon fallback
 * stay protected. They never appear on public surfaces or in recommendations.
 */
export async function listDormantTagEnhancements(
  knownTags: Iterable<string>
): Promise<DormantTagEnhancement[]> {
  if (!db) await initializeDB();
  if (!db) throw new Error("DB not initialized");
  const known = new Set<string>();
  for (const tag of knownTags) {
    const normalized = normalizeTagPath(tag);
    if (normalized) known.add(normalized);
  }
  const protectedIconFallbackIds = collectProtectedIconFallbackIds(known);
  const rows = await db.select().from(tagsTable).orderBy(asc(tagsTable.id));
  return rows
    .filter((row) => {
      const normalized = normalizeTagPath(row.id);
      if (!normalized) return true;
      if (known.has(normalized)) return false;
      return !(row.icon?.trim() && protectedIconFallbackIds.has(normalized.toLowerCase()));
    })
    .map((row) => ({
      id: row.id,
      icon: row.icon,
      description: row.description,
      categoryKey: row.categoryKey,
      categoryTitle: row.categoryTitle,
    }));
}

/** Remove one dormant enhancement row; active tag identities are rejected. */
export async function removeDormantTagEnhancement(
  tagId: string,
  knownTags: Iterable<string>
): Promise<boolean> {
  if (!db) await initializeDB();
  if (!db) throw new Error("DB not initialized");
  const rawId = tagId.trim();
  if (!rawId) throw new Error("Tag id must not be empty");
  const id = normalizeTagPath(rawId);
  const known = new Set<string>();
  for (const tag of knownTags) {
    const normalized = normalizeTagPath(tag);
    if (normalized) known.add(normalized);
  }
  const protectedIconFallbackIds = collectProtectedIconFallbackIds(known);
  if (id && known.has(id)) {
    throw new TagEnhancementConflictError(
      `Tag ${id} is still referenced by content; remove the content reference first.`
    );
  }
  const rows = db.select({ id: tagsTable.id, icon: tagsTable.icon }).from(tagsTable).all();
  if (
    id &&
    protectedIconFallbackIds.has(id.toLowerCase()) &&
    rows.some((row) => normalizeTagPath(row.id) === id && row.icon?.trim())
  ) {
    throw new TagEnhancementConflictError(
      `Tag ${id} is still used as an icon fallback; update or clear the matching tag icon first.`
    );
  }
  const matches = rows
    .filter((row) =>
      id ? normalizeTagPath(row.id) === id : normalizeTagPath(row.id) === "" && row.id === rawId
    )
    .map((row) => row.id);
  if (matches.length === 0) return false;
  await db.delete(tagsTable).where(inArray(tagsTable.id, matches));
  return true;
}
