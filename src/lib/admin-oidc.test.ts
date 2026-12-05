import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import {
  completeAdminOidcCallbackResponse,
  createAdminOidcStartResponse,
  recordAdminBreakGlassEvent,
  resetAdminOidcBinding,
} from "@/lib/admin-oidc";
import {
  getAdminAuthPublicConfig,
  getAdminOidcConfig,
  isAdminEmailOtpEnabled,
} from "@/lib/admin-oidc-config";
import { extractAuthFromRequest } from "@/lib/auth-utils";
import { db, initializeDB } from "@/lib/db";
import {
  adminOidcAttempts,
  adminOidcEvents,
  adminOidcIdentities,
  emailVerificationCodes,
  sessions,
  users,
} from "@/lib/schema";
import { createSession } from "@/lib/session";
import { handleAdminOidcRequest } from "@/server/admin-oidc-api";
import { appRouter } from "@/server/router";

const TEST_DB_PATH = path.join(process.cwd(), "tmp/admin-oidc-test.sqlite");
const MIGRATIONS_PATH = path.join(process.cwd(), "drizzle");
const ISSUER = "https://idp.example";
const CALLBACK_URL = "https://console.example/api/admin-auth/oidc/callback";
const ADMIN_EMAIL = "admin@example.com";

const originalFetch = globalThis.fetch;
const originalEnv = {
  issuer: process.env.OIDC_ISSUER_URL,
  clientId: process.env.OIDC_CLIENT_ID,
  clientSecret: process.env.OIDC_CLIENT_SECRET,
  redirectUri: process.env.OIDC_REDIRECT_URI,
  adminEmail: process.env.OIDC_ADMIN_EMAIL,
  portalUrl: process.env.OIDC_PORTAL_URL,
  providerName: process.env.OIDC_PROVIDER_NAME,
  otpEnabled: process.env.ADMIN_EMAIL_OTP_ENABLED,
  adminEmailEnv: process.env.ADMIN_EMAIL,
};

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = publicKey.export({ format: "jwk" });
let lastTokenRequest: {
  method: string;
  authorization: string | null;
  body: string;
} | null = null;

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function signIdToken(
  claims: Record<string, unknown>,
  signingKey: KeyObject = privateKey,
  kid = "test-key"
) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString(
    "base64url"
  );
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), signingKey);
  return `${header}.${payload}.${signature.toString("base64url")}`;
}

function installOidcFetch(getIdToken: () => string) {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${ISSUER}/.well-known/openid-configuration`) {
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
        });
      }
      if (url === `${ISSUER}/jwks`) {
        return Response.json({
          keys: [{ ...publicJwk, kid: "test-key", alg: "RS256", use: "sig" }],
        });
      }
      if (url === `${ISSUER}/token`) {
        const headers = new Headers(init?.headers);
        lastTokenRequest = {
          method: init?.method ?? "GET",
          authorization: headers.get("authorization"),
          body: String(init?.body ?? ""),
        };
        return Response.json({ id_token: getIdToken() });
      }
      throw new Error(`unexpected OIDC request: ${url}`);
    },
    { preconnect: originalFetch.preconnect }
  ) as typeof fetch;
}

async function startLogin(returnTo = "/admin/posts") {
  const response = await createAdminOidcStartResponse(
    new Request(`https://console.example/api/admin-auth/oidc/start?returnTo=${returnTo}`, {
      headers: {
        origin: "https://console.example",
        "sec-fetch-site": "same-origin",
      },
    })
  );
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location") ?? "");
  const state = location.searchParams.get("state");
  const nonce = location.searchParams.get("nonce");
  expect(state).toBeTruthy();
  expect(nonce).toBeTruthy();
  expect(location.searchParams.get("code_challenge_method")).toBe("S256");
  return {
    state: state as string,
    nonce: nonce as string,
    cookie: (response.headers.getSetCookie()[0] ?? "").split(";")[0],
    codeChallenge: location.searchParams.get("code_challenge") ?? "",
  };
}

async function completeLogin(input: {
  state: string;
  nonce: string;
  cookie: string;
  code?: string;
  claims?: Record<string, unknown>;
  signingKey?: KeyObject;
}) {
  const claims = input.claims ?? {
    iss: ISSUER,
    sub: "admin-subject",
    aud: "blog",
    exp: Math.floor(Date.now() / 1000) + 300,
    iat: Math.floor(Date.now() / 1000),
    nonce: input.nonce,
    email: ADMIN_EMAIL,
    email_verified: true,
  };
  installOidcFetch(() => signIdToken(claims, input.signingKey));
  const response = await completeAdminOidcCallbackResponse(
    new Request(
      `${CALLBACK_URL}?state=${encodeURIComponent(input.state)}&code=${input.code ?? "code"}`,
      { headers: { cookie: input.cookie } }
    )
  );
  return response;
}

describe("admin OIDC login", () => {
  beforeAll(async () => {
    process.env.DB_PATH = TEST_DB_PATH;
    fs.mkdirSync(path.dirname(TEST_DB_PATH), { recursive: true });
    if (fs.existsSync(TEST_DB_PATH)) fs.rmSync(TEST_DB_PATH);
    const sqlite = new Database(TEST_DB_PATH);
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS_PATH });
    sqlite.close();
    await initializeDB(true);

    process.env.OIDC_ISSUER_URL = ISSUER;
    process.env.OIDC_CLIENT_ID = "blog";
    process.env.OIDC_CLIENT_SECRET = "client-secret";
    process.env.OIDC_REDIRECT_URI = CALLBACK_URL;
    process.env.OIDC_ADMIN_EMAIL = ADMIN_EMAIL;
    process.env.OIDC_PORTAL_URL = ISSUER;
    process.env.ADMIN_EMAIL = ADMIN_EMAIL;
    delete process.env.OIDC_PROVIDER_NAME;
    delete process.env.ADMIN_EMAIL_OTP_ENABLED;
  });

  beforeEach(async () => {
    if (!db) throw new Error("Database has not been initialised");
    lastTokenRequest = null;
    installOidcFetch(() => "");
    await db.delete(adminOidcAttempts);
    await db.delete(adminOidcEvents);
    await db.delete(adminOidcIdentities);
    await db.delete(sessions);
    await db.delete(users);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      const envKey =
        key === "adminEmailEnv"
          ? "ADMIN_EMAIL"
          : key === "otpEnabled"
            ? "ADMIN_EMAIL_OTP_ENABLED"
            : key === "adminEmail"
              ? "OIDC_ADMIN_EMAIL"
              : key === "portalUrl"
                ? "OIDC_PORTAL_URL"
                : key === "redirectUri"
                  ? "OIDC_REDIRECT_URI"
                  : key === "clientId"
                    ? "OIDC_CLIENT_ID"
                    : key === "clientSecret"
                      ? "OIDC_CLIENT_SECRET"
                      : "OIDC_ISSUER_URL";
      if (value === undefined) delete process.env[envKey];
      else process.env[envKey] = value;
    }
    if (fs.existsSync(TEST_DB_PATH)) fs.rmSync(TEST_DB_PATH);
  });

  it("binds the first administrator identity and reuses the binding", async () => {
    const first = await startLogin();
    const firstResponse = await completeLogin(first);
    expect(firstResponse.headers.get("location")).toBe("/admin/posts");
    const sessionCookie = firstResponse.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("session_id="));
    expect(sessionCookie).toContain("Max-Age=604800");

    const bindings = await db?.select().from(adminOidcIdentities).all();
    expect(bindings).toHaveLength(1);
    expect(bindings?.[0]).toMatchObject({ issuer: ISSUER, subject: "admin-subject" });
    const adminUser = await db?.select().from(users).all();
    expect(adminUser).toHaveLength(1);
    expect(adminUser?.[0]?.email).toBe(ADMIN_EMAIL);
    const bindEvents = await db?.select().from(adminOidcEvents).all();
    expect(bindEvents?.some((event) => event.action === "bind" && event.result === "success")).toBe(
      true
    );

    const second = await startLogin("/admin/comments");
    const secondResponse = await completeLogin({
      ...second,
      claims: {
        iss: ISSUER,
        sub: "admin-subject",
        aud: "blog",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: second.nonce,
        email: "changed@example.com",
        email_verified: true,
      },
    });
    expect(secondResponse.headers.get("location")).toBe("/admin/comments");
    expect(await db?.select().from(adminOidcIdentities).all()).toHaveLength(1);
  });

  it("does not share one global start bucket without trusted proxy headers", async () => {
    const savedTrust = process.env.TRUST_PROXY_FORWARD_HEADERS;
    delete process.env.TRUST_PROXY_FORWARD_HEADERS;
    try {
      for (let index = 0; index < 31; index += 1) {
        const login = await startLogin();
        expect(login.state).toBeTruthy();
      }
    } finally {
      restoreEnv("TRUST_PROXY_FORWARD_HEADERS", savedTrust);
    }
  });

  it("rejects a different subject using the administrator email", async () => {
    const firstLogin = await startLogin();
    const firstResponse = await completeLogin(firstLogin);
    expect(firstResponse.headers.get("location")).toBe("/admin/posts");

    const login = await startLogin();
    const response = await completeLogin({
      ...login,
      claims: {
        iss: ISSUER,
        sub: "other-subject",
        aud: "blog",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: login.nonce,
        email: ADMIN_EMAIL,
        email_verified: true,
      },
    });
    expect(response.headers.get("location")).toBe("/admin/login?error=binding_conflict");
    expect(await db?.select().from(users).all()).toHaveLength(1);
  });

  it("rejects a subject bound under a different issuer", async () => {
    const firstLogin = await startLogin();
    await completeLogin(firstLogin);
    if (!db) throw new Error("Database has not been initialised");
    await db.update(adminOidcIdentities).set({ issuer: "https://other-idp.example" });

    const login = await startLogin();
    const response = await completeLogin({
      ...login,
      claims: {
        iss: ISSUER,
        sub: "admin-subject",
        aud: "blog",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: login.nonce,
        email: ADMIN_EMAIL,
        email_verified: true,
      },
    });
    expect(response.headers.get("location")).toBe("/admin/login?error=binding_conflict");
  });

  it("rejects a stale binding when the administrator email changes", async () => {
    const firstLogin = await startLogin();
    await completeLogin(firstLogin);
    if (!db) throw new Error("Database has not been initialised");
    await db.update(users).set({ email: "stale@example.com" });

    const login = await startLogin();
    const response = await completeLogin({
      ...login,
      claims: {
        iss: ISSUER,
        sub: "admin-subject",
        aud: "blog",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: login.nonce,
        email: ADMIN_EMAIL,
        email_verified: true,
      },
    });
    expect(response.headers.get("location")).toBe("/admin/login?error=binding_stale");
  });

  it("rejects missing email and invalid signatures", async () => {
    const missingEmail = await startLogin();
    const missingResponse = await completeLogin({
      ...missingEmail,
      claims: {
        iss: ISSUER,
        sub: "admin-subject",
        aud: "blog",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: missingEmail.nonce,
      },
    });
    expect(missingResponse.headers.get("location")).toBe("/admin/login?error=email_missing");

    const unverified = await startLogin();
    const unverifiedResponse = await completeLogin({
      ...unverified,
      claims: {
        iss: ISSUER,
        sub: "admin-subject",
        aud: "blog",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: unverified.nonce,
        email: ADMIN_EMAIL,
        email_verified: false,
      },
    });
    expect(unverifiedResponse.headers.get("location")).toBe("/admin/login?error=email_unverified");

    const wrongKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const invalidSignature = await startLogin();
    const invalidResponse = await completeLogin({
      ...invalidSignature,
      signingKey: wrongKey,
    });
    expect(invalidResponse.headers.get("location")).toBe("/admin/login?error=invalid_id_token");
  });

  it("consumes state once and rejects replay", async () => {
    const login = await startLogin();
    const first = await completeLogin(login);
    expect(first.headers.get("location")).toBe("/admin/posts");
    const replay = await completeAdminOidcCallbackResponse(
      new Request(`${CALLBACK_URL}?state=${encodeURIComponent(login.state)}&code=code`, {
        headers: { cookie: login.cookie },
      })
    );
    expect(replay.headers.get("location")).toBe("/admin/login?error=invalid_state");
  });

  it("disables email OTP by default and exposes the public login config", () => {
    expect(isAdminEmailOtpEnabled()).toBe(false);
    const config = getAdminAuthPublicConfig();
    expect(config.oidc.enabled).toBe(true);
    expect(config.emailOtpEnabled).toBe(false);
    expect(config.oidc.providerName).toBe("SSO");
  });

  it("serves the public login config without secrets", async () => {
    const response = await handleAdminOidcRequest(
      new Request("https://console.example/api/admin-auth/config"),
      "/oidc/config"
    );
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('"enabled":true');
    expect(body).toContain('"emailOtpEnabled":false');
    expect(body).not.toContain("client-secret");
  });

  it("supports an explicit email OTP break-glass switch", () => {
    process.env.ADMIN_EMAIL_OTP_ENABLED = "true";
    expect(isAdminEmailOtpEnabled()).toBe(true);
    delete process.env.ADMIN_EMAIL_OTP_ENABLED;
    expect(isAdminEmailOtpEnabled()).toBe(false);
  });

  it("rejects wrong audience and nonce", async () => {
    const wrongAudience = await startLogin();
    const audienceResponse = await completeLogin({
      ...wrongAudience,
      claims: {
        iss: ISSUER,
        sub: "admin-subject",
        aud: "other-client",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: wrongAudience.nonce,
        email: ADMIN_EMAIL,
      },
    });
    expect(audienceResponse.headers.get("location")).toBe("/admin/login?error=invalid_id_token");

    const wrongNonce = await startLogin();
    const nonceResponse = await completeLogin({
      ...wrongNonce,
      claims: {
        iss: ISSUER,
        sub: "admin-subject",
        aud: "blog",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: "wrong-nonce",
        email: ADMIN_EMAIL,
      },
    });
    expect(nonceResponse.headers.get("location")).toBe("/admin/login?error=invalid_id_token");
  });

  it("resets the binding explicitly and records an audit event", async () => {
    const login = await startLogin();
    await completeLogin(login);
    expect(await db?.select().from(adminOidcIdentities).all()).toHaveLength(1);

    const result = await resetAdminOidcBinding();
    expect(result.removed).toBe(1);
    expect(await db?.select().from(adminOidcIdentities).all()).toHaveLength(0);
    const events = await db?.select().from(adminOidcEvents).all();
    expect(events?.some((event) => event.action === "reset" && event.result === "success")).toBe(
      true
    );
  });

  it("keeps email OTP available when OIDC configuration is incomplete", () => {
    const saved = {
      issuer: process.env.OIDC_ISSUER_URL,
      clientId: process.env.OIDC_CLIENT_ID,
      clientSecret: process.env.OIDC_CLIENT_SECRET,
      redirectUri: process.env.OIDC_REDIRECT_URI,
    };
    delete process.env.OIDC_ISSUER_URL;
    delete process.env.OIDC_CLIENT_ID;
    delete process.env.OIDC_CLIENT_SECRET;
    delete process.env.OIDC_REDIRECT_URI;

    expect(isAdminEmailOtpEnabled()).toBe(true);
    expect(getAdminAuthPublicConfig().oidc.enabled).toBe(false);

    restoreEnv("OIDC_ISSUER_URL", saved.issuer);
    restoreEnv("OIDC_CLIENT_ID", saved.clientId);
    restoreEnv("OIDC_CLIENT_SECRET", saved.clientSecret);
    restoreEnv("OIDC_REDIRECT_URI", saved.redirectUri);
  });

  it("requires OIDC_ADMIN_EMAIL to match ADMIN_EMAIL", () => {
    const saved = process.env.OIDC_ADMIN_EMAIL;
    const savedOtp = process.env.ADMIN_EMAIL_OTP_ENABLED;
    delete process.env.ADMIN_EMAIL_OTP_ENABLED;
    process.env.OIDC_ADMIN_EMAIL = "other-admin@example.com";
    expect(getAdminAuthPublicConfig().oidc.enabled).toBe(false);
    expect(isAdminEmailOtpEnabled()).toBe(true);
    restoreEnv("OIDC_ADMIN_EMAIL", saved);
    restoreEnv("ADMIN_EMAIL_OTP_ENABLED", savedOtp);
  });

  it("rejects email OTP endpoints when OIDC is configured", async () => {
    const caller = appRouter.createCaller({
      req: new Request("https://console.example/api/trpc"),
      resHeaders: new Headers(),
      isAdmin: false,
    });
    await expect(
      caller.auth.sendAdminCode({ email: ADMIN_EMAIL, captchaResponse: "test" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.auth.verifyCode({ email: ADMIN_EMAIL, code: "123456" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("logs out and invalidates the server session", async () => {
    if (!db) throw new Error("Database has not been initialised");
    const user = {
      id: "admin-user",
      email: ADMIN_EMAIL,
      name: "Admin",
      createdAt: Date.now(),
    };
    await db.insert(users).values(user);
    const session = await createSession({ userId: user.id });
    const resHeaders = new Headers();
    const caller = appRouter.createCaller({
      req: new Request("https://console.example/api/trpc", {
        headers: { cookie: `session_id=${session.id}` },
      }),
      resHeaders,
      user: { id: user.id, nickname: "Admin", email: user.email },
      isAdmin: true,
    });

    const result = await caller.auth.logout();
    expect(result.success).toBe(true);
    expect(resHeaders.get("set-cookie")).toContain("Max-Age=0");
    const stored = await db.select().from(sessions).where(eq(sessions.id, session.id)).get();
    expect(stored?.isActive).toBe(false);
  });

  it("routes /oidc/start through the HTTP handler", async () => {
    const response = await handleAdminOidcRequest(
      new Request("https://console.example/api/admin-auth/oidc/start?returnTo=/admin/posts", {
        headers: {
          origin: "https://console.example",
          "sec-fetch-site": "same-origin",
        },
      }),
      "/oidc/start"
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain(`${ISSUER}/authorize`);
  });

  it("rejects a first binding for a non-admin email", async () => {
    const login = await startLogin();
    const response = await completeLogin({
      ...login,
      claims: {
        iss: ISSUER,
        sub: "attacker",
        aud: "blog",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: login.nonce,
        email: "attacker@example.com",
        email_verified: true,
      },
    });
    expect(response.headers.get("location")).toBe("/admin/login?error=not_admin");
    expect(await db?.select().from(users).all()).toHaveLength(0);
    expect(await db?.select().from(adminOidcIdentities).all()).toHaveLength(0);
    expect(await db?.select().from(sessions).all()).toHaveLength(0);
    const failureEvents = await db?.select().from(adminOidcEvents).all();
    expect(
      failureEvents?.some(
        (event) => event.action === "login_failure" && event.errorCode === "not_admin"
      )
    ).toBe(true);
  });

  it("uses PKCE and client_secret_basic at the token endpoint", async () => {
    const login = await startLogin();
    await completeLogin(login);
    expect(lastTokenRequest?.method).toBe("POST");
    expect(lastTokenRequest?.authorization).toBe(
      `Basic ${Buffer.from("blog:client-secret").toString("base64")}`
    );
    const body = new URLSearchParams(lastTokenRequest?.body ?? "");
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("redirect_uri")).toBe(CALLBACK_URL);
    const verifier = body.get("code_verifier") ?? "";
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(login.codeChallenge);
  });

  it("rejects missing state cookies and expired attempts", async () => {
    const login = await startLogin();
    const noCookie = await completeAdminOidcCallbackResponse(
      new Request(`${CALLBACK_URL}?state=${encodeURIComponent(login.state)}&code=code`)
    );
    expect(noCookie.headers.get("location")).toBe("/admin/login?error=invalid_state");

    const mismatched = await startLogin();
    const mismatch = await completeAdminOidcCallbackResponse(
      new Request(`${CALLBACK_URL}?state=${encodeURIComponent(mismatched.state)}&code=code`, {
        headers: { cookie: "admin_oidc_state=different-value" },
      })
    );
    expect(mismatch.headers.get("location")).toBe("/admin/login?error=invalid_state");

    const expired = await startLogin();
    if (!db) throw new Error("Database has not been initialised");
    await db
      .update(adminOidcAttempts)
      .set({ expiresAt: Date.now() - 1 })
      .where(
        eq(adminOidcAttempts.stateHash, createHash("sha256").update(expired.state).digest("hex"))
      );
    const expiredResponse = await completeAdminOidcCallbackResponse(
      new Request(`${CALLBACK_URL}?state=${encodeURIComponent(expired.state)}&code=code`, {
        headers: { cookie: expired.cookie },
      })
    );
    expect(expiredResponse.headers.get("location")).toBe("/admin/login?error=invalid_state");
  });

  it("rejects wrong issuer, expired tokens, and mismatched azp", async () => {
    const wrongIssuer = await startLogin();
    const issuerResponse = await completeLogin({
      ...wrongIssuer,
      claims: {
        iss: "https://other-idp.example",
        sub: "admin-subject",
        aud: "blog",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: wrongIssuer.nonce,
        email: ADMIN_EMAIL,
      },
    });
    expect(issuerResponse.headers.get("location")).toBe("/admin/login?error=invalid_id_token");

    const expired = await startLogin();
    const expiredResponse = await completeLogin({
      ...expired,
      claims: {
        iss: ISSUER,
        sub: "admin-subject",
        aud: "blog",
        exp: Math.floor(Date.now() / 1000) - 3600,
        iat: Math.floor(Date.now() / 1000) - 7200,
        nonce: expired.nonce,
        email: ADMIN_EMAIL,
      },
    });
    expect(expiredResponse.headers.get("location")).toBe("/admin/login?error=invalid_id_token");

    const wrongAzp = await startLogin();
    const azpResponse = await completeLogin({
      ...wrongAzp,
      claims: {
        iss: ISSUER,
        sub: "admin-subject",
        aud: "blog",
        azp: "other-client",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: wrongAzp.nonce,
        email: ADMIN_EMAIL,
      },
    });
    expect(azpResponse.headers.get("location")).toBe("/admin/login?error=invalid_id_token");
  });

  it("rejects unsafe returnTo values and preserves a valid query", async () => {
    for (const bad of ["https://evil.example", "//evil.example", "/admin/login", "/posts"]) {
      const response = await createAdminOidcStartResponse(
        new Request(
          `https://console.example/api/admin-auth/oidc/start?returnTo=${encodeURIComponent(bad)}`,
          {
            headers: {
              origin: "https://console.example",
              "sec-fetch-site": "same-origin",
            },
          }
        )
      );
      expect(response.headers.get("location")).toBe("/admin/login?error=invalid_return_to");
    }

    const valid = await startLogin("/admin/posts?x=1");
    const response = await completeLogin(valid);
    expect(response.headers.get("location")).toBe("/admin/posts?x=1");
  });

  it("recognizes a bound OIDC session as admin in production", async () => {
    const login = await startLogin();
    const response = await completeLogin(login);
    const sessionCookie = response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("session_id="))
      ?.split(";")[0];
    expect(sessionCookie).toBeTruthy();

    const savedNodeEnv = process.env.NODE_ENV;
    const savedAllow = process.env.ALLOW_ADMIN_SESSION_IN_PRODUCTION;
    const savedOtp = process.env.ADMIN_EMAIL_OTP_ENABLED;
    process.env.NODE_ENV = "production";
    delete process.env.ALLOW_ADMIN_SESSION_IN_PRODUCTION;
    delete process.env.ADMIN_EMAIL_OTP_ENABLED;
    try {
      const auth = await extractAuthFromRequest(
        new Request("https://console.example/admin/dashboard", {
          headers: { cookie: sessionCookie ?? "" },
        })
      );
      expect(auth.isAdmin).toBe(true);

      const adminUser = await db?.select().from(users).where(eq(users.email, ADMIN_EMAIL)).get();
      expect(adminUser).toBeTruthy();
      await db?.delete(adminOidcIdentities);
      const unboundSession = await createSession({ userId: adminUser?.id ?? "" });
      const unboundAuth = await extractAuthFromRequest(
        new Request("https://console.example/admin/dashboard", {
          headers: { cookie: `session_id=${unboundSession.id}` },
        })
      );
      expect(unboundAuth.isAdmin).toBe(false);
    } finally {
      restoreEnv("NODE_ENV", savedNodeEnv);
      restoreEnv("ALLOW_ADMIN_SESSION_IN_PRODUCTION", savedAllow);
      restoreEnv("ADMIN_EMAIL_OTP_ENABLED", savedOtp);
    }
  });

  it("uses default scopes when OIDC_SCOPES is blank", () => {
    const saved = process.env.OIDC_SCOPES;
    process.env.OIDC_SCOPES = "";
    expect(getAdminAuthPublicConfig().oidc.enabled).toBe(true);
    expect(getAdminOidcConfig()?.scopes).toEqual(["openid", "profile", "email"]);
    restoreEnv("OIDC_SCOPES", saved);
  });

  it("records a break-glass audit event", async () => {
    await recordAdminBreakGlassEvent(null);
    const events = await db?.select().from(adminOidcEvents).all();
    expect(events?.some((event) => event.action === "break_glass")).toBe(true);
  });

  it("preserves the registered redirect URI and falls back from an invalid portal URL", () => {
    const savedRedirect = process.env.OIDC_REDIRECT_URI;
    const savedPortal = process.env.OIDC_PORTAL_URL;
    process.env.OIDC_REDIRECT_URI = `${CALLBACK_URL}/`;
    process.env.OIDC_PORTAL_URL = "not-a-url";
    const config = getAdminOidcConfig();
    expect(config?.redirectUri).toBe(`${CALLBACK_URL}/`);
    expect(config?.portalUrl).toBe(ISSUER);
    restoreEnv("OIDC_REDIRECT_URI", savedRedirect);
    restoreEnv("OIDC_PORTAL_URL", savedPortal);
  });

  it("accepts a trailing slash in the configured issuer", async () => {
    const saved = process.env.OIDC_ISSUER_URL;
    process.env.OIDC_ISSUER_URL = `${ISSUER}/`;
    const login = await startLogin();
    expect(login.state).toBeTruthy();
    restoreEnv("OIDC_ISSUER_URL", saved);
  });

  it("records break-glass audit through verifyCode", async () => {
    const savedOtp = process.env.ADMIN_EMAIL_OTP_ENABLED;
    process.env.ADMIN_EMAIL_OTP_ENABLED = "true";
    try {
      const user = {
        id: "otp-admin",
        email: ADMIN_EMAIL,
        name: "Admin",
        createdAt: Date.now(),
      };
      await db?.insert(users).values(user);
      await db?.insert(emailVerificationCodes).values({
        id: "otp-code",
        email: ADMIN_EMAIL,
        code: "123456",
        expiresAt: Math.floor(Date.now() / 1000) + 600,
      });
      const resHeaders = new Headers();
      const caller = appRouter.createCaller({
        req: new Request("https://console.example/api/trpc"),
        resHeaders,
        isAdmin: false,
      });
      const result = await caller.auth.verifyCode({ email: ADMIN_EMAIL, code: "123456" });
      expect(result.success).toBe(true);
      const events = await db?.select().from(adminOidcEvents).all();
      expect(events?.find((event) => event.action === "break_glass")).toMatchObject({
        adminUserId: user.id,
        result: "success",
      });

      const sessionId = resHeaders.get("set-cookie")?.match(/session_id=([^;]+)/)?.[1];
      expect(sessionId).toBeTruthy();
      const savedNodeEnv = process.env.NODE_ENV;
      const savedAllow = process.env.ALLOW_ADMIN_SESSION_IN_PRODUCTION;
      process.env.NODE_ENV = "production";
      delete process.env.ALLOW_ADMIN_SESSION_IN_PRODUCTION;
      try {
        const auth = await extractAuthFromRequest(
          new Request("https://console.example/admin/dashboard", {
            headers: { cookie: `session_id=${sessionId}` },
          })
        );
        expect(auth.isAdmin).toBe(true);
      } finally {
        restoreEnv("NODE_ENV", savedNodeEnv);
        restoreEnv("ALLOW_ADMIN_SESSION_IN_PRODUCTION", savedAllow);
      }
    } finally {
      restoreEnv("ADMIN_EMAIL_OTP_ENABLED", savedOtp);
    }
  });
});
