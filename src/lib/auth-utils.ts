import { eq } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";
import { resolveAdminEmailOtpEnabled } from "@/server/services/admin-oidc-settings";
import { resolveUserByPersonalAccessToken } from "@/server/services/personal-access-tokens";
import {
  allowAdminSessionInProduction,
  getAdminEmail,
  getSsoEmailHeaderName,
} from "./admin-config";
import { db, initializeDB } from "./db";
import { adminOidcIdentities, users } from "./schema";
import { SESSION_COOKIE_NAME, updateSessionActivity, validateSession } from "./session";

export interface AuthResult {
  user?: {
    id: string;
    nickname: string;
    email: string;
    avatarUrl?: string;
  };
  isAdmin: boolean;
}

/**
 * 从请求中提取认证信息
 * 用于非 tRPC 接口的权限验证
 */
export async function extractAuthFromRequest(request: Request): Promise<AuthResult> {
  let user: AuthResult["user"] | undefined;
  let isAdmin = false; // 默认不是管理员
  let userSource: "pat" | "cookie" | "header" | null = null;

  console.log("🔍 [AUTH-UTILS] 开始权限检查, 默认 isAdmin=false");

  // 0. 尝试使用 Bearer Token (Personal Access Token) 进行认证
  const authorizationHeader = request.headers.get("authorization");
  if (authorizationHeader) {
    const bearerMatch = authorizationHeader.match(/^Bearer\s+(.+)$/i);
    const rawToken = bearerMatch?.[1]?.trim();

    if (rawToken) {
      try {
        const resolved = await resolveUserByPersonalAccessToken(rawToken);
        if (resolved) {
          user = {
            id: resolved.user.id,
            nickname: resolved.user.name || resolved.user.email.split("@")[0],
            email: resolved.user.email,
            avatarUrl: undefined,
          };
          userSource = "pat";
        }
      } catch (error) {
        console.warn("PAT authentication failed:", error);
      }
    }
  }

  // 1. 尝试从 Cookie 中获取 session ID（若尚未识别用户）
  if (!user) {
    const cookieHeader = request.headers.get("cookie");
    if (cookieHeader) {
      const cookies = parseCookies(cookieHeader);
      const sessionId = cookies[SESSION_COOKIE_NAME];

      if (sessionId) {
        try {
          const sessionInfo = await validateSession(sessionId);
          if (sessionInfo) {
            user = {
              id: sessionInfo.user.id,
              nickname: sessionInfo.user.name || sessionInfo.user.email.split("@")[0],
              email: sessionInfo.user.email,
              avatarUrl: undefined, // 可以后续添加头像URL逻辑
            };
            userSource = "cookie";

            // 更新session活跃时间
            await updateSessionActivity(sessionId);
          }
        } catch (error) {
          // Invalid or expired session, user remains undefined
          console.warn("Invalid session in auth utils:", error);
        }
      }
    }
  }

  // 2. 检查是否为管理员/用户（从 Traefik/SSO headers 或配置）
  const emailHeaderName = getSsoEmailHeaderName();
  const remoteEmail = request.headers.get(emailHeaderName);

  // 如果有 Traefik/SSO 传递的邮箱信息，优先基于邮箱识别用户，并判断管理员
  if (remoteEmail) {
    const adminEmail = getAdminEmail();
    console.log("🔍 [AUTH-UTILS] Traefik/SSO 权限检查:", {
      remoteEmail,
      adminEmail,
      adminEmailSet: !!adminEmail,
      isMatch: adminEmail ? remoteEmail === adminEmail : false,
    });
    // 只有当 ADMIN_EMAIL 明确设置且匹配时才认为是管理员
    isAdmin = adminEmail ? remoteEmail === adminEmail : false;

    // 如果还没有从 Cookie 中识别出用户，则尝试从数据库查找或创建
    if (!user) {
      try {
        if (!db) {
          await initializeDB();
        }

        let dbUser = await db.select().from(users).where(eq(users.email, remoteEmail)).get();

        if (!dbUser) {
          const userId = uuidv4();
          await db.insert(users).values({
            id: userId,
            email: remoteEmail,
            name: remoteEmail.split("@")[0],
            createdAt: Date.now(),
          });

          dbUser = await db.select().from(users).where(eq(users.email, remoteEmail)).get();
        }

        if (dbUser) {
          user = {
            id: dbUser.id,
            nickname: dbUser.name || dbUser.email.split("@")[0],
            email: dbUser.email,
            avatarUrl: undefined,
          };
          userSource = "header";
        }
      } catch (err) {
        console.warn("Header-based user lookup/creation failed:", err);
        // 回退到最小可用信息（无 DB 的情况下仍允许识别请求态用户）
        user = {
          id: "header-user",
          nickname: remoteEmail.split("@")[0],
          email: remoteEmail,
        };
        userSource = "header";
      }
    }
  }

  // 注意：管理员身份在生产环境中优先由 SSO/反向代理注入的邮箱请求头判定；
  // 对于使用 PAT 的脚本调用，则允许在邮箱命中 ADMIN_EMAIL 时提升为管理员。
  if (!isAdmin && user && userSource === "pat") {
    const adminEmail = getAdminEmail();
    if (adminEmail && user.email === adminEmail) {
      isAdmin = true;
      console.log("✅ [AUTH-UTILS] PAT 用户被识别为管理员");
    }
  }

  // 在开发/测试环境中，为了方便本地验证（包括使用 /api/dev/login 和 UI 表单登录），
  // 只要当前识别出的用户邮箱命中 ADMIN_EMAIL，就将其视为管理员。
  // 对本地 production preview，可通过显式环境变量允许 session admin 继续生效；
  // 默认生产环境仍然只依赖 SSO/反向代理或 PAT 提升权限。
  const allowSessionAdmin =
    process.env.NODE_ENV !== "production" || allowAdminSessionInProduction();
  if (!isAdmin && user && allowSessionAdmin) {
    const adminEmail = getAdminEmail();
    if (adminEmail && user.email === adminEmail) {
      isAdmin = true;
      console.log(
        `✅ [AUTH-UTILS] ${
          process.env.NODE_ENV === "production" ? "显式允许的 production preview" : "开发/测试环境"
        }中根据邮箱识别管理员用户`
      );
    }
  }

  // OIDC login also creates a normal session in production; bound sessions or an explicit break-glass OTP may elevate it.
  if (!isAdmin && user && userSource === "cookie" && db) {
    const adminEmail = getAdminEmail();
    if (adminEmail && user.email.toLowerCase() === adminEmail.toLowerCase()) {
      const binding = await db
        .select({ id: adminOidcIdentities.id })
        .from(adminOidcIdentities)
        .where(eq(adminOidcIdentities.adminUserId, user.id))
        .get();
      if (binding || (await resolveAdminEmailOtpEnabled())) {
        isAdmin = true;
        console.log("✅ [AUTH-UTILS] bound or break-glass session recognized as administrator");
      }
    }
  }

  console.log("🔍 [AUTH-UTILS] 最终权限结果:", {
    hasUser: !!user,
    userEmail: user?.email,
    isAdmin,
  });

  return {
    user,
    isAdmin,
  };
}

/**
 * 检查是否为管理员
 */
export async function isAdminRequest(request: Request): Promise<boolean> {
  const auth = await extractAuthFromRequest(request);
  return auth.isAdmin;
}

/**
 * 检查是否已认证
 */
export async function isAuthenticatedRequest(request: Request): Promise<boolean> {
  const auth = await extractAuthFromRequest(request);
  return !!auth.user;
}

/**
 * 简单的 Cookie 解析函数
 */
function parseCookies(cookieHeader: string): Record<string, string> {
  const cookies: Record<string, string> = {};

  cookieHeader.split(";").forEach((cookie) => {
    const [name, ...rest] = cookie.trim().split("=");
    if (name && rest.length > 0) {
      cookies[name] = rest.join("=");
    }
  });

  return cookies;
}

/**
 * 创建未授权响应
 */
export function createUnauthorizedResponse(message: string = "Unauthorized"): Response {
  return new Response(JSON.stringify({ error: message }), {
    status: 401,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

/**
 * 创建禁止访问响应
 */
export function createForbiddenResponse(message: string = "Forbidden"): Response {
  return new Response(JSON.stringify({ error: message }), {
    status: 403,
    headers: {
      "Content-Type": "application/json",
    },
  });
}
