import { and, desc, eq, isNull, lte, or, type SQL } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";
import { db, initializeDB } from "@/lib/db";
import {
  generatePersonalAccessTokenValue,
  getPersonalAccessTokenPrefix,
  hashPersonalAccessToken,
} from "@/lib/personal-access-token";
import { type PersonalAccessToken, personalAccessTokens, users } from "@/lib/schema";
import { parsePatScopes } from "@/server/tools/capabilities";
import type { ToolCapability } from "@/server/tools/types";

type UserRow = typeof users.$inferSelect;

type PersonalAccessTokenRow = PersonalAccessToken;

/** Reused PATs update lastUsedAt at most once per minute to avoid a write per request. */
export const PAT_LAST_USED_AT_WRITE_INTERVAL_MS = 60 * 1000;

async function ensureDBReady(): Promise<void> {
  if (!db) {
    await initializeDB();
  }
}

export interface CreatePersonalAccessTokenParams {
  userId: string;
  label?: string | null;
  /** Explicit capabilities; omitted means the read-only default (ADR 0049). */
  scopes?: ToolCapability[] | null;
}

export interface CreatePersonalAccessTokenResult {
  token: string;
  record: PersonalAccessTokenRow;
}

export interface UpdatePersonalAccessTokenParams {
  tokenId: string;
  /** Omit to keep the existing label; an empty string clears it. */
  label?: string | null;
  scopes: ToolCapability[];
}

export interface PersonalAccessTokenWithUser {
  token: PersonalAccessTokenRow;
  user: Pick<UserRow, "id" | "email" | "name" | "createdAt">;
}

export interface ListPersonalAccessTokensParams {
  userId?: string;
  includeRevoked?: boolean;
}

function ensureLabel(label?: string | null): string | null {
  if (!label) {
    return null;
  }
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function createPersonalAccessToken(
  params: CreatePersonalAccessTokenParams
): Promise<CreatePersonalAccessTokenResult> {
  await ensureDBReady();

  const targetUser = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, params.userId))
    .get();

  if (!targetUser) {
    throw new Error("Target user does not exist");
  }

  const now = Date.now();

  for (let attempt = 0; attempt < 5; attempt++) {
    const prefix = getPersonalAccessTokenPrefix();
    const rawToken = generatePersonalAccessTokenValue(prefix);
    const tokenHash = hashPersonalAccessToken(rawToken);

    const record: PersonalAccessTokenRow = {
      id: uuidv4(),
      userId: params.userId,
      label: ensureLabel(params.label),
      tokenHash,
      scopes: JSON.stringify(parsePatScopes(params.scopes)),
      createdAt: now,
      updatedAt: now,
      revokedAt: null,
      lastUsedAt: null,
    };

    try {
      await db.insert(personalAccessTokens).values(record);
      return { token: rawToken, record };
    } catch (error) {
      if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
        continue;
      }
      throw error;
    }
  }

  throw new Error("Failed to generate a unique personal access token");
}

export async function updatePersonalAccessToken(
  params: UpdatePersonalAccessTokenParams
): Promise<PersonalAccessTokenRow | null> {
  await ensureDBReady();

  const updates: { scopes: string; updatedAt: number; label?: string | null } = {
    scopes: JSON.stringify(parsePatScopes(params.scopes)),
    updatedAt: Date.now(),
  };

  if (params.label !== undefined) {
    updates.label = ensureLabel(params.label);
  }

  const [record] = await db
    .update(personalAccessTokens)
    .set(updates)
    .where(and(eq(personalAccessTokens.id, params.tokenId), isNull(personalAccessTokens.revokedAt)))
    .returning();

  return record ?? null;
}

export async function listPersonalAccessTokens(
  params: ListPersonalAccessTokensParams = {}
): Promise<PersonalAccessTokenWithUser[]> {
  await ensureDBReady();

  const filters: SQL[] = [];

  if (params.userId) {
    filters.push(eq(personalAccessTokens.userId, params.userId));
  }

  if (!params.includeRevoked) {
    filters.push(isNull(personalAccessTokens.revokedAt));
  }

  const whereClause = filters.length > 0 ? and(...filters) : undefined;

  const rows = await db
    .select({
      token: personalAccessTokens,
      user: {
        id: users.id,
        email: users.email,
        name: users.name,
        createdAt: users.createdAt,
      },
    })
    .from(personalAccessTokens)
    .innerJoin(users, eq(personalAccessTokens.userId, users.id))
    .where(whereClause)
    .orderBy(desc(personalAccessTokens.createdAt));

  return rows.map((row) => ({
    token: row.token,
    user: row.user,
  }));
}

export async function revokePersonalAccessTokenById(tokenId: string): Promise<boolean> {
  await ensureDBReady();
  const now = Date.now();

  const result = await db
    .update(personalAccessTokens)
    .set({ revokedAt: now, updatedAt: now })
    .where(and(eq(personalAccessTokens.id, tokenId), isNull(personalAccessTokens.revokedAt)));

  if (result.changes > 0) {
    return true;
  }

  const existing = await db
    .select({ id: personalAccessTokens.id })
    .from(personalAccessTokens)
    .where(eq(personalAccessTokens.id, tokenId))
    .get();

  return Boolean(existing);
}

export interface ResolvedPersonalAccessToken {
  token: PersonalAccessTokenRow;
  user: UserRow;
}

export async function resolveUserByPersonalAccessToken(
  rawToken: string
): Promise<ResolvedPersonalAccessToken | null> {
  if (!rawToken) {
    return null;
  }

  await ensureDBReady();

  const prefix = getPersonalAccessTokenPrefix();
  if (!rawToken.startsWith(prefix)) {
    return null;
  }
  const tokenHash = hashPersonalAccessToken(rawToken);

  const result = await db
    .select({ token: personalAccessTokens, user: users })
    .from(personalAccessTokens)
    .innerJoin(users, eq(personalAccessTokens.userId, users.id))
    .where(
      and(eq(personalAccessTokens.tokenHash, tokenHash), isNull(personalAccessTokens.revokedAt))
    )
    .get();

  if (!result) {
    return null;
  }

  const now = Date.now();
  await db
    .update(personalAccessTokens)
    .set({ lastUsedAt: now, updatedAt: now })
    .where(
      and(
        eq(personalAccessTokens.id, result.token.id),
        or(
          isNull(personalAccessTokens.lastUsedAt),
          lte(personalAccessTokens.lastUsedAt, now - PAT_LAST_USED_AT_WRITE_INTERVAL_MS)
        )
      )
    );

  return {
    token: result.token,
    user: result.user,
  };
}
