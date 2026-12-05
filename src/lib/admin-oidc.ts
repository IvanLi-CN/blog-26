import {
  createHash,
  createPublicKey,
  type KeyObject,
  randomBytes,
  timingSafeEqual,
  verify as verifySignature,
} from "node:crypto";
import { and, count, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";
import {
  resolveAdminAuthPublicConfig,
  resolveAdminOidcConfigState,
} from "@/server/services/admin-oidc-settings";
import { getAdminEmail } from "./admin-config";
import type { AdminOidcConfig } from "./admin-oidc-config";
import { db, initializeDB } from "./db";
import { hasTrustedSameOriginNavigation } from "./public-cors";
import { adminOidcAttempts, adminOidcEvents, adminOidcIdentities, users } from "./schema";
import {
  createSession,
  deleteSession,
  extractDeviceInfo,
  extractIpAddress,
  SESSION_COOKIE_NAME,
} from "./session";
import { createSessionCookieHeader } from "./session-cookie";

export const ADMIN_OIDC_STATE_COOKIE_NAME = "admin_oidc_state";

const ADMIN_OIDC_ATTEMPT_TTL_MS = 10 * 60 * 1000;
const ADMIN_SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const CLOCK_SKEW_SECONDS = 60;
const DISCOVERY_CACHE_TTL_MS = 5 * 60 * 1000;

const discoverySchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  jwks_uri: z.string(),
});

const jwkSchema = z
  .object({
    kty: z.string(),
    kid: z.string().optional(),
    alg: z.string().optional(),
    use: z.string().optional(),
    n: z.string().optional(),
    e: z.string().optional(),
  })
  .passthrough();

const jwksSchema = z.object({
  keys: z.array(jwkSchema),
});

const jwtHeaderSchema = z
  .object({
    alg: z.string().optional(),
    kid: z.string().optional(),
  })
  .passthrough();

const idTokenClaimsSchema = z
  .object({
    iss: z.string().optional(),
    sub: z.string().optional(),
    aud: z.union([z.string(), z.array(z.string())]).optional(),
    azp: z.string().optional(),
    exp: z.number().optional(),
    iat: z.number().optional(),
    nbf: z.number().optional(),
    nonce: z.string().optional(),
    email: z.string().optional(),
    email_verified: z.union([z.boolean(), z.string()]).optional(),
    name: z.string().optional(),
    preferred_username: z.string().optional(),
  })
  .passthrough();

const tokenResponseSchema = z
  .object({
    id_token: z.string().optional(),
    error: z.string().optional(),
  })
  .passthrough();

type DiscoveryDocument = z.infer<typeof discoverySchema>;
type Jwk = z.infer<typeof jwkSchema>;
type RsaJwk = Jwk & { n: string; e: string };
type IdTokenClaims = z.infer<typeof idTokenClaimsSchema>;

type AdminOidcErrorCode =
  | "not_configured"
  | "invalid_return_to"
  | "untrusted_origin"
  | "upstream_unavailable"
  | "invalid_state"
  | "oidc_denied"
  | "invalid_id_token"
  | "email_missing"
  | "email_unverified"
  | "not_admin"
  | "binding_conflict"
  | "binding_stale"
  | "session_failed"
  | "rate_limited";

class AdminOidcError extends Error {
  readonly code: AdminOidcErrorCode;

  constructor(code: AdminOidcErrorCode, message: string) {
    super(message);
    this.name = "AdminOidcError";
    this.code = code;
  }
}

const discoveryCache = new Map<string, { expiresAt: number; document: DiscoveryDocument }>();
const jwksCache = new Map<string, { expiresAt: number; keys: RsaJwk[] }>();

function base64Url(value: Uint8Array) {
  return Buffer.from(value).toString("base64url");
}

function hashValue(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function randomToken(bytes = 32) {
  return base64Url(randomBytes(bytes));
}

function parseCookies(request: Request) {
  const raw = request.headers.get("cookie") ?? "";
  return Object.fromEntries(
    raw
      .split(";")
      .map((part) => part.trim().split("="))
      .filter(([key, value]) => key && value)
      .map(([key, ...value]) => [key, value.join("=")])
  );
}

const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

function enforceRateLimit(request: Request, scope: string, limit: number, windowMs: number) {
  const trustForwarded = (process.env.TRUST_PROXY_FORWARD_HEADERS || "").trim() === "true";
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (!trustForwarded || !forwardedFor) return;
  const address = forwardedFor.split(",").at(-1)?.trim();
  if (!address) return;
  const key = `${scope}:${address}`;
  const now = Date.now();
  if (rateLimitBuckets.size > 2048) {
    for (const [bucketKey, bucket] of rateLimitBuckets) {
      if (bucket.resetAt <= now) rateLimitBuckets.delete(bucketKey);
    }
    while (rateLimitBuckets.size > 2048) {
      const oldest = rateLimitBuckets.keys().next().value;
      if (!oldest) break;
      rateLimitBuckets.delete(oldest);
    }
  }
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  if (bucket.count >= limit) {
    throw new AdminOidcError("rate_limited", "Too many OIDC login requests");
  }
  bucket.count += 1;
}

function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function normalizeIssuer(value: string) {
  return value.replace(/\/$/, "");
}

function isSecureEndpoint(raw: string) {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    return (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

function normalizeAdminReturnTo(raw: string | null) {
  const fallback = "/admin/dashboard";
  if (!raw) return fallback;
  try {
    const candidate = new URL(raw, "https://admin.invalid");
    if (candidate.origin !== "https://admin.invalid") return null;
    if (!candidate.pathname.startsWith("/admin/")) return null;
    if (candidate.pathname === "/admin/login" || candidate.pathname.startsWith("/admin/login/")) {
      return null;
    }
    return `${candidate.pathname}${candidate.search}`;
  } catch {
    return null;
  }
}

function redirectResponse(location: string, cookies: string[] = []) {
  const headers = new Headers({
    location,
    "cache-control": "no-store",
  });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

function loginErrorRedirect(code: string, cookies: string[] = []) {
  return redirectResponse(`/admin/login?error=${encodeURIComponent(code)}`, cookies);
}

function stateCookie(request: Request, value: string) {
  return createSessionCookieHeader(request, ADMIN_OIDC_STATE_COOKIE_NAME, {
    value,
    maxAge: ADMIN_OIDC_ATTEMPT_TTL_MS / 1000,
    sameSite: "Lax",
  });
}

function clearStateCookie(request: Request) {
  return createSessionCookieHeader(request, ADMIN_OIDC_STATE_COOKIE_NAME, { maxAge: 0 });
}

async function fetchJson(url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new AdminOidcError("upstream_unavailable", "OIDC provider is unavailable");
  }
  if (!response.ok) {
    throw new AdminOidcError("upstream_unavailable", "OIDC provider rejected the request");
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new AdminOidcError("upstream_unavailable", "OIDC provider returned invalid JSON");
  }
}

async function loadDiscovery(config: AdminOidcConfig) {
  const cached = discoveryCache.get(config.issuer);
  if (cached && cached.expiresAt > Date.now()) return cached.document;

  const payload = await fetchJson(`${config.issuer}/.well-known/openid-configuration`);
  const parsed = discoverySchema.safeParse(payload);
  if (
    !parsed.success ||
    normalizeIssuer(parsed.data.issuer) !== config.issuer ||
    !isSecureEndpoint(parsed.data.authorization_endpoint) ||
    !isSecureEndpoint(parsed.data.token_endpoint) ||
    !isSecureEndpoint(parsed.data.jwks_uri)
  ) {
    throw new AdminOidcError("upstream_unavailable", "OIDC discovery document is invalid");
  }

  discoveryCache.set(config.issuer, {
    expiresAt: Date.now() + DISCOVERY_CACHE_TTL_MS,
    document: parsed.data,
  });
  return parsed.data;
}

async function loadJwks(jwksUri: string, forceRefresh = false) {
  const cached = jwksCache.get(jwksUri);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.keys;

  const payload = await fetchJson(jwksUri);
  const parsed = jwksSchema.safeParse(payload);
  const keys = parsed.success
    ? parsed.data.keys.filter(
        (key): key is RsaJwk =>
          key.kty === "RSA" &&
          (!key.use || key.use === "sig") &&
          typeof key.n === "string" &&
          typeof key.e === "string"
      )
    : [];
  if (keys.length === 0) {
    throw new AdminOidcError("invalid_id_token", "OIDC provider returned no signing keys");
  }

  jwksCache.set(jwksUri, {
    expiresAt: Date.now() + DISCOVERY_CACHE_TTL_MS,
    keys,
  });
  return keys;
}

function decodeJwtPart(part: string) {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new AdminOidcError("invalid_id_token", "ID token is not a valid JWT");
  }
}

function selectSigningKey(keys: RsaJwk[], kid: string | undefined) {
  if (kid) {
    return keys.find((key) => key.kid === kid) ?? null;
  }
  return keys.length === 1 ? keys[0] : null;
}

function audienceMatches(aud: unknown, clientId: string) {
  if (typeof aud === "string") return aud === clientId;
  return Array.isArray(aud) && aud.includes(clientId);
}

function validateIdTokenClaims(
  claims: IdTokenClaims,
  config: AdminOidcConfig,
  expectedNonce: string
) {
  const now = Math.floor(Date.now() / 1000);
  const exp = typeof claims.exp === "number" ? claims.exp : null;
  const iat = typeof claims.iat === "number" ? claims.iat : null;
  const nbf = typeof claims.nbf === "number" ? claims.nbf : null;

  if (!claims.iss || normalizeIssuer(claims.iss) !== config.issuer) {
    throw new AdminOidcError("invalid_id_token", "ID token issuer does not match");
  }
  if (!audienceMatches(claims.aud, config.clientId)) {
    throw new AdminOidcError("invalid_id_token", "ID token audience does not match");
  }
  if (claims.azp !== undefined && claims.azp !== config.clientId) {
    throw new AdminOidcError("invalid_id_token", "ID token authorized party does not match");
  }
  if (typeof claims.sub !== "string" || claims.sub.length === 0) {
    throw new AdminOidcError("invalid_id_token", "ID token subject is missing");
  }
  if (exp === null || exp <= now - CLOCK_SKEW_SECONDS) {
    throw new AdminOidcError("invalid_id_token", "ID token has expired");
  }
  if (iat === null || iat > now + CLOCK_SKEW_SECONDS) {
    throw new AdminOidcError("invalid_id_token", "ID token issued-at is invalid");
  }
  if (nbf !== null && nbf > now + CLOCK_SKEW_SECONDS) {
    throw new AdminOidcError("invalid_id_token", "ID token is not valid yet");
  }
  if (claims.nonce !== expectedNonce) {
    throw new AdminOidcError("invalid_id_token", "ID token nonce does not match");
  }
}

async function verifyIdToken(
  idToken: string,
  config: AdminOidcConfig,
  discovery: DiscoveryDocument,
  expectedNonce: string
) {
  const parts = idToken.split(".");
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
    throw new AdminOidcError("invalid_id_token", "ID token is malformed");
  }

  const parsedHeader = jwtHeaderSchema.safeParse(decodeJwtPart(parts[0]));
  const parsedClaims = idTokenClaimsSchema.safeParse(decodeJwtPart(parts[1]));
  if (!parsedHeader.success) {
    throw new AdminOidcError("invalid_id_token", "ID token header is invalid");
  }
  if (!parsedClaims.success) {
    throw new AdminOidcError("invalid_id_token", "ID token claims are invalid");
  }
  const header = parsedHeader.data;
  const claims = parsedClaims.data;
  if (header.alg !== "RS256") {
    throw new AdminOidcError("invalid_id_token", "ID token algorithm is not supported");
  }

  let keys = await loadJwks(discovery.jwks_uri);
  let signingKey = selectSigningKey(keys, header.kid);
  if (!signingKey) {
    keys = await loadJwks(discovery.jwks_uri, true);
    signingKey = selectSigningKey(keys, header.kid);
  }
  if (!signingKey) {
    throw new AdminOidcError("invalid_id_token", "ID token signing key is unknown");
  }

  let publicKey: KeyObject;
  try {
    const jwk: JsonWebKey = { kty: "RSA", n: signingKey.n, e: signingKey.e };
    publicKey = createPublicKey({ key: jwk, format: "jwk" });
  } catch {
    throw new AdminOidcError("invalid_id_token", "ID token signing key is invalid");
  }

  const signatureValid = verifySignature(
    "RSA-SHA256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    publicKey,
    Buffer.from(parts[2], "base64url")
  );
  if (!signatureValid) {
    throw new AdminOidcError("invalid_id_token", "ID token signature is invalid");
  }

  validateIdTokenClaims(claims, config, expectedNonce);
  return claims;
}

async function exchangeAuthorizationCode(
  config: AdminOidcConfig,
  discovery: DiscoveryDocument,
  code: string,
  codeVerifier: string
) {
  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64");
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
    code_verifier: codeVerifier,
  });

  let response: Response;
  try {
    response = await fetch(discovery.token_endpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Basic ${basic}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new AdminOidcError("upstream_unavailable", "OIDC token endpoint is unavailable");
  }
  if (!response.ok) {
    throw new AdminOidcError("upstream_unavailable", "OIDC token exchange failed");
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new AdminOidcError("upstream_unavailable", "OIDC token response is invalid");
  }
  const parsed = tokenResponseSchema.safeParse(payload);
  if (!parsed.success || !parsed.data.id_token) {
    throw new AdminOidcError("invalid_id_token", "OIDC token response has no ID token");
  }
  return parsed.data.id_token;
}

async function consumeAttempt(request: Request, state: string) {
  const cookies = parseCookies(request);
  const cookieState = cookies[ADMIN_OIDC_STATE_COOKIE_NAME];
  if (!cookieState || !safeEqual(cookieState, state)) return null;

  const now = Date.now();
  const consumed = await db
    .update(adminOidcAttempts)
    .set({ consumedAt: now })
    .where(
      and(
        eq(adminOidcAttempts.stateHash, hashValue(state)),
        isNull(adminOidcAttempts.consumedAt),
        gt(adminOidcAttempts.expiresAt, now)
      )
    )
    .returning()
    .get();
  return consumed ?? null;
}

async function recordAdminOidcEvent(input: {
  adminUserId?: string | null;
  issuer?: string | null;
  subject?: string | null;
  action: "bind" | "reset" | "login_success" | "login_failure" | "break_glass";
  result: "success" | "failure" | "rejected";
  errorCode?: string | null;
}) {
  try {
    await db.insert(adminOidcEvents).values({
      id: uuidv4(),
      adminUserId: input.adminUserId ?? null,
      issuer: input.issuer ?? null,
      subject: input.subject ?? null,
      action: input.action,
      result: input.result,
      errorCode: input.errorCode ?? null,
      createdAt: Date.now(),
    });
  } catch (error) {
    console.warn("[admin-oidc] failed to record audit event", error);
  }
}

export async function recordAdminBreakGlassEvent(adminUserId: string | null) {
  await initializeDB();
  await recordAdminOidcEvent({
    adminUserId,
    action: "break_glass",
    result: "success",
  });
}

async function resolveAdminUserId(config: AdminOidcConfig, claims: IdTokenClaims) {
  const subject = claims.sub;
  if (!subject) {
    throw new AdminOidcError("invalid_id_token", "ID token subject is missing");
  }
  const adminEmail = getAdminEmail();
  const existing = await db
    .select()
    .from(adminOidcIdentities)
    .where(
      and(eq(adminOidcIdentities.issuer, config.issuer), eq(adminOidcIdentities.subject, subject))
    )
    .get();

  if (existing) {
    let user = await db.select().from(users).where(eq(users.id, existing.adminUserId)).get();
    if (!user || user.email.toLowerCase() !== adminEmail.toLowerCase()) {
      throw new AdminOidcError(
        "binding_stale",
        "Admin OIDC binding no longer matches the configured administrator"
      );
    }
    if (user.email !== adminEmail) {
      try {
        await db.update(users).set({ email: adminEmail }).where(eq(users.id, user.id));
        user = { ...user, email: adminEmail };
      } catch {
        throw new AdminOidcError(
          "binding_stale",
          "Administrator email differs from the configured address"
        );
      }
    }
    await db
      .update(adminOidcIdentities)
      .set({ updatedAt: Date.now() })
      .where(eq(adminOidcIdentities.id, existing.id));
    return user.id;
  }

  const email = typeof claims.email === "string" ? claims.email.trim() : "";
  if (!email || email.toLowerCase() !== adminEmail.toLowerCase()) {
    throw new AdminOidcError("not_admin", "OIDC identity is not the configured administrator");
  }
  if (claims.email_verified === false || claims.email_verified === "false") {
    throw new AdminOidcError("email_unverified", "OIDC email is not verified");
  }

  let user = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${adminEmail.toLowerCase()}`)
    .get();
  if (!user) {
    const userId = uuidv4();
    const displayName =
      (typeof claims.name === "string" && claims.name.trim()) ||
      (typeof claims.preferred_username === "string" && claims.preferred_username.trim()) ||
      "Admin";
    try {
      await db.insert(users).values({
        id: userId,
        email: adminEmail,
        name: displayName,
        createdAt: Date.now(),
      });
    } catch (error) {
      console.warn("[admin-oidc] administrator user creation failed", error);
    }
    user = await db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${adminEmail.toLowerCase()}`)
      .get();
  }
  if (!user) {
    throw new AdminOidcError("session_failed", "Administrator account could not be resolved");
  }

  if (user.email !== adminEmail) {
    try {
      await db.update(users).set({ email: adminEmail }).where(eq(users.id, user.id));
      user = { ...user, email: adminEmail };
    } catch {
      throw new AdminOidcError(
        "binding_stale",
        "Administrator email differs from the configured address"
      );
    }
  }

  const adminBinding = await db
    .select()
    .from(adminOidcIdentities)
    .where(eq(adminOidcIdentities.adminUserId, user.id))
    .get();
  if (adminBinding) {
    throw new AdminOidcError(
      "binding_conflict",
      "Administrator already has a different OIDC binding"
    );
  }

  const now = Date.now();
  try {
    await db.insert(adminOidcIdentities).values({
      id: uuidv4(),
      adminUserId: user.id,
      issuer: config.issuer,
      subject,
      createdAt: now,
      updatedAt: now,
    });
  } catch {
    const raced = await db
      .select()
      .from(adminOidcIdentities)
      .where(
        and(eq(adminOidcIdentities.issuer, config.issuer), eq(adminOidcIdentities.subject, subject))
      )
      .get();
    if (!raced || raced.adminUserId !== user.id) {
      throw new AdminOidcError("binding_conflict", "OIDC binding conflicted with another account");
    }
  }

  await recordAdminOidcEvent({
    adminUserId: user.id,
    issuer: config.issuer,
    subject,
    action: "bind",
    result: "success",
  });
  return user.id;
}

async function createAdminSession(request: Request, userId: string) {
  const cookies = parseCookies(request);
  const existingSessionId = cookies[SESSION_COOKIE_NAME];

  const session = await createSession({
    userId,
    deviceInfo: extractDeviceInfo(request),
    ipAddress: extractIpAddress(request),
  });
  if (existingSessionId) await deleteSession(existingSessionId);
  return createSessionCookieHeader(request, SESSION_COOKIE_NAME, {
    value: session.id,
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
  });
}

export async function createAdminOidcStartResponse(request: Request): Promise<Response> {
  const configState = await resolveAdminOidcConfigState();
  if (!configState.config) return loginErrorRedirect("oidc_not_configured");
  if (!hasTrustedSameOriginNavigation(request)) {
    return Response.json(
      { error: "Untrusted request origin" },
      { status: 403, headers: { "cache-control": "no-store" } }
    );
  }

  const url = new URL(request.url);
  const returnTo = normalizeAdminReturnTo(url.searchParams.get("returnTo"));
  if (!returnTo) return loginErrorRedirect("invalid_return_to");

  try {
    enforceRateLimit(request, "start", 30, 10 * 60 * 1000);
    const discovery = await loadDiscovery(configState.config);
    await initializeDB();
    const now = Date.now();
    await db.delete(adminOidcAttempts).where(lt(adminOidcAttempts.expiresAt, now));
    const pending = await db
      .select({ count: count() })
      .from(adminOidcAttempts)
      .where(gt(adminOidcAttempts.expiresAt, now))
      .get();
    if ((pending?.count ?? 0) >= 1000) {
      throw new AdminOidcError("rate_limited", "Too many pending OIDC login attempts");
    }

    const state = randomToken();
    const nonce = randomToken();
    const codeVerifier = randomToken(48);
    const codeChallenge = base64Url(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier)))
    );

    await db.insert(adminOidcAttempts).values({
      id: uuidv4(),
      stateHash: hashValue(state),
      nonce,
      codeVerifier,
      returnTo,
      expiresAt: now + ADMIN_OIDC_ATTEMPT_TTL_MS,
      createdAt: now,
    });

    const authorizeUrl = new URL(discovery.authorization_endpoint);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", configState.config.clientId);
    authorizeUrl.searchParams.set("redirect_uri", configState.config.redirectUri);
    authorizeUrl.searchParams.set("scope", configState.config.scopes.join(" "));
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("nonce", nonce);
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");

    return redirectResponse(authorizeUrl.toString(), [stateCookie(request, state)]);
  } catch (error) {
    const code = error instanceof AdminOidcError ? error.code : "oidc_failed";
    console.warn("[admin-oidc] login start failed", code);
    return loginErrorRedirect(code);
  }
}

export async function completeAdminOidcCallbackResponse(request: Request): Promise<Response> {
  const config = (await resolveAdminOidcConfigState()).config;
  if (!config) return loginErrorRedirect("oidc_not_configured");

  await initializeDB();
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const oauthError = url.searchParams.get("error");
  const clearCookie = clearStateCookie(request);

  try {
    enforceRateLimit(request, "callback", 60, 10 * 60 * 1000);
  } catch {
    return loginErrorRedirect("rate_limited");
  }

  if (!state) return loginErrorRedirect("invalid_state", [clearCookie]);
  const attempt = await consumeAttempt(request, state);
  if (!attempt) return loginErrorRedirect("invalid_state", [clearCookie]);

  if (oauthError) {
    await recordAdminOidcEvent({
      issuer: config.issuer,
      action: "login_failure",
      result: "rejected",
      errorCode: "oidc_denied",
    });
    return loginErrorRedirect("oidc_denied", [clearCookie]);
  }
  if (!code) {
    await recordAdminOidcEvent({
      issuer: config.issuer,
      action: "login_failure",
      result: "failure",
      errorCode: "invalid_id_token",
    });
    return loginErrorRedirect("invalid_id_token", [clearCookie]);
  }

  let claims: IdTokenClaims | null = null;
  try {
    const discovery = await loadDiscovery(config);
    const idToken = await exchangeAuthorizationCode(config, discovery, code, attempt.codeVerifier);
    claims = await verifyIdToken(idToken, config, discovery, attempt.nonce);

    const email = typeof claims.email === "string" ? claims.email.trim() : "";
    if (!email) throw new AdminOidcError("email_missing", "ID token has no email claim");
    if (claims.email_verified === false || claims.email_verified === "false") {
      throw new AdminOidcError("email_unverified", "ID token email is not verified");
    }

    const adminUserId = await resolveAdminUserId(config, claims);
    const sessionCookie = await createAdminSession(request, adminUserId);
    await recordAdminOidcEvent({
      adminUserId,
      issuer: config.issuer,
      subject: claims.sub ?? null,
      action: "login_success",
      result: "success",
    });
    return redirectResponse(attempt.returnTo, [clearCookie, sessionCookie]);
  } catch (error) {
    const code = error instanceof AdminOidcError ? error.code : "oidc_failed";
    await recordAdminOidcEvent({
      issuer: config.issuer,
      subject: typeof claims?.sub === "string" ? claims.sub : null,
      action: "login_failure",
      result: "failure",
      errorCode: code,
    });
    console.warn("[admin-oidc] login callback failed", code);
    return loginErrorRedirect(code, [clearCookie]);
  }
}

export async function getAdminOidcPublicConfigResponse() {
  return Response.json(await resolveAdminAuthPublicConfig(), {
    headers: { "cache-control": "no-store" },
  });
}

export async function resetAdminOidcBinding() {
  await initializeDB();
  const bindings = await db.select().from(adminOidcIdentities).all();
  if (bindings.length === 0) return { removed: 0 };
  await db.delete(adminOidcIdentities);
  for (const binding of bindings) {
    await recordAdminOidcEvent({
      adminUserId: binding.adminUserId,
      issuer: binding.issuer,
      subject: binding.subject,
      action: "reset",
      result: "success",
    });
  }
  return { removed: bindings.length };
}
