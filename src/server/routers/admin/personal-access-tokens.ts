import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  createPersonalAccessToken,
  listPersonalAccessTokens,
  type PersonalAccessTokenWithUser,
  revokePersonalAccessTokenById,
  updatePersonalAccessToken,
} from "@/server/services/personal-access-tokens";
import { ALL_TOOL_CAPABILITIES, parseStoredPatScopes } from "@/server/tools/capabilities";
import { adminProcedure, createTRPCRouter } from "../../trpc";

const listTokensInput = z
  .object({
    includeRevoked: z.boolean().optional(),
  })
  .optional();

const createTokenInput = z.object({
  label: z.string().trim().min(1).max(120).optional(),
  // Omitted scopes keep the read-only default; an explicit empty list grants nothing.
  scopes: z.array(z.enum(ALL_TOOL_CAPABILITIES)).max(ALL_TOOL_CAPABILITIES.length).optional(),
});

const tokenIdInput = z.string().trim().min(1).max(256);

const revokeTokenInput = z.object({
  tokenId: tokenIdInput,
});

const updateTokenInput = z.object({
  tokenId: tokenIdInput,
  label: z.string().trim().max(120).optional(),
  scopes: z.array(z.enum(ALL_TOOL_CAPABILITIES)).max(ALL_TOOL_CAPABILITIES.length),
});

function sanitizeTokenPayload(tokenWithUser: PersonalAccessTokenWithUser) {
  const { token, user } = tokenWithUser;
  const { tokenHash: _tokenHash, scopes, ...tokenSafe } = token;
  return {
    token: { ...tokenSafe, scopes: parseStoredPatScopes(scopes) },
    user,
  };
}

export const adminPersonalAccessTokensRouter = createTRPCRouter({
  list: adminProcedure.input(listTokensInput).query(async ({ ctx, input }) => {
    const tokens = await listPersonalAccessTokens({
      userId: ctx.user.id,
      includeRevoked: input?.includeRevoked,
    });

    return tokens.map(sanitizeTokenPayload);
  }),

  create: adminProcedure.input(createTokenInput).mutation(async ({ input, ctx }) => {
    try {
      const result = await createPersonalAccessToken({
        userId: ctx.user.id,
        label: input.label,
        ...(input.scopes ? { scopes: input.scopes } : {}),
      });

      const { tokenHash: _tokenHash, scopes, ...safeRecord } = result.record;

      return {
        token: result.token,
        record: { ...safeRecord, scopes: parseStoredPatScopes(scopes) },
      };
    } catch (error) {
      if (error instanceof Error && error.message.includes("Target user")) {
        throw new TRPCError({ code: "NOT_FOUND", message: "管理员账号不存在" });
      }

      console.error("Failed to create PAT", error);
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "创建访问令牌失败",
      });
    }
  }),

  revoke: adminProcedure.input(revokeTokenInput).mutation(async ({ input }) => {
    const success = await revokePersonalAccessTokenById(input.tokenId);
    if (!success) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "令牌不存在",
      });
    }

    return { success: true };
  }),

  update: adminProcedure.input(updateTokenInput).mutation(async ({ input }) => {
    const record = await updatePersonalAccessToken({
      tokenId: input.tokenId,
      ...(input.label !== undefined ? { label: input.label } : {}),
      scopes: input.scopes,
    });

    if (!record) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "令牌不存在或已被撤销",
      });
    }

    const { tokenHash: _tokenHash, scopes, ...safeRecord } = record;
    return { record: { ...safeRecord, scopes: parseStoredPatScopes(scopes) } };
  }),
});
