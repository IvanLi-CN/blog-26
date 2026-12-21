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
    .from(tagsTable);
  const out: Record<string, string> = {};
  for (const row of rows) if (row.description.trim()) out[row.id] = row.description;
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
  await db
    .insert(tagsTable)
    .values({
      id,
      description: value,
      postCount: 0,
      memoCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({ target: tagsTable.id, set: { description: value, updatedAt: now } });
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

/**
 * Enhancement rows whose tag identity no content references: kept so a
 * temporary content removal does not lose configured icons, groups or text.
 * They never appear on public surfaces or in recommendations.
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
  const rows = await db.select().from(tagsTable).orderBy(asc(tagsTable.id));
  return rows
    .filter((row) => {
      const normalized = normalizeTagPath(row.id);
      return !normalized || !known.has(normalized);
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
  const id = normalizeTagPath(tagId);
  if (!id) throw new Error("Tag id must not be empty");
  const known = new Set<string>();
  for (const tag of knownTags) {
    const normalized = normalizeTagPath(tag);
    if (normalized) known.add(normalized);
  }
  if (known.has(id)) {
    throw new TagEnhancementConflictError(
      `Tag ${id} is still referenced by content; remove the content reference first.`
    );
  }
  const rows = db.select({ id: tagsTable.id }).from(tagsTable).all();
  const matches = rows.filter((row) => normalizeTagPath(row.id) === id).map((row) => row.id);
  if (matches.length === 0) return false;
  await db.delete(tagsTable).where(inArray(tagsTable.id, matches));
  return true;
}
