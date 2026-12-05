import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, initializeDB } from "@/lib/db";
import { adminOidcIdentities, adminOidcSettings, users } from "@/lib/schema";
import {
  getAdminOidcSettingsPayload,
  resetAdminOidcSettings,
  resolveAdminAuthPublicConfig,
  resolveAdminEmailOtpEnabled,
  resolveAdminOidcConfigState,
  updateAdminOidcSettings,
} from "@/server/services/admin-oidc-settings";

const TEST_DB_PATH = path.join(process.cwd(), "tmp/admin-oidc-settings-test.sqlite");
const MIGRATIONS_PATH = path.join(process.cwd(), "drizzle");
const ADMIN_EMAIL = "admin@example.com";
const CALLBACK_URL = "https://console.example/api/admin-auth/oidc/callback";
const originalEnv = {
  adminEmail: process.env.ADMIN_EMAIL,
  issuer: process.env.OIDC_ISSUER_URL,
  clientId: process.env.OIDC_CLIENT_ID,
  clientSecret: process.env.OIDC_CLIENT_SECRET,
  redirectUri: process.env.OIDC_REDIRECT_URI,
  adminEmailOidc: process.env.OIDC_ADMIN_EMAIL,
  portalUrl: process.env.OIDC_PORTAL_URL,
  masterKey: process.env.ADMIN_OIDC_SETTINGS_MASTER_KEY,
  fallbackMasterKey: process.env.LLM_SETTINGS_MASTER_KEY,
};

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

describe("admin OIDC settings", () => {
  beforeAll(async () => {
    process.env.DB_PATH = TEST_DB_PATH;
    fs.mkdirSync(path.dirname(TEST_DB_PATH), { recursive: true });
    if (fs.existsSync(TEST_DB_PATH)) fs.rmSync(TEST_DB_PATH);
    const sqlite = new Database(TEST_DB_PATH);
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS_PATH });
    sqlite.close();
    await initializeDB(true);

    process.env.ADMIN_EMAIL = ADMIN_EMAIL;
    process.env.OIDC_ISSUER_URL = "https://idp.example";
    process.env.OIDC_CLIENT_ID = "blog";
    process.env.OIDC_CLIENT_SECRET = "env-secret";
    process.env.OIDC_REDIRECT_URI = CALLBACK_URL;
    process.env.OIDC_ADMIN_EMAIL = ADMIN_EMAIL;
    process.env.OIDC_PORTAL_URL = "https://idp.example";
    process.env.ADMIN_OIDC_SETTINGS_MASTER_KEY = "test-master-key";
    delete process.env.LLM_SETTINGS_MASTER_KEY;
  });

  beforeEach(async () => {
    if (!db) throw new Error("Database has not been initialised");
    await db.delete(adminOidcIdentities);
    await db.delete(users);
    await db.delete(adminOidcSettings);
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      const envKey =
        key === "adminEmail"
          ? "ADMIN_EMAIL"
          : key === "issuer"
            ? "OIDC_ISSUER_URL"
            : key === "clientId"
              ? "OIDC_CLIENT_ID"
              : key === "clientSecret"
                ? "OIDC_CLIENT_SECRET"
                : key === "redirectUri"
                  ? "OIDC_REDIRECT_URI"
                  : key === "adminEmailOidc"
                    ? "OIDC_ADMIN_EMAIL"
                    : key === "portalUrl"
                      ? "OIDC_PORTAL_URL"
                      : key === "masterKey"
                        ? "ADMIN_OIDC_SETTINGS_MASTER_KEY"
                        : "LLM_SETTINGS_MASTER_KEY";
      restoreEnv(envKey, value);
    }
    if (fs.existsSync(TEST_DB_PATH)) fs.rmSync(TEST_DB_PATH);
  });

  it("falls back to environment variables until a database record exists", async () => {
    const payload = await getAdminOidcSettingsPayload();
    expect(payload.source).toBe("environment");
    expect(payload.status.configured).toBe(true);
    expect(payload.settings.clientSecretSource).toBe("environment");
    expect((await resolveAdminOidcConfigState()).config?.clientId).toBe("blog");
    expect((await resolveAdminAuthPublicConfig()).oidc.providerName).toBe("SSO");
    expect(await resolveAdminEmailOtpEnabled()).toBe(false);
  });

  it("stores provider fields and encrypts the client secret", async () => {
    const payload = await updateAdminOidcSettings({
      expectedRevision: 0,
      providerName: "Authelia",
      issuer: "https://auth.example.com",
      clientId: "admin-console",
      clientSecret: "new-secret",
      redirectUri: CALLBACK_URL,
      scopes: "openid email",
      portalUrl: "https://auth.example.com",
    });

    expect(payload).toMatchObject({
      revision: 1,
      source: "database",
      status: { configured: true },
      settings: {
        providerName: "Authelia",
        issuer: "https://auth.example.com",
        clientId: "admin-console",
        clientSecretSource: "database",
        scopes: "openid email",
      },
    });

    const row = await db?.select().from(adminOidcSettings).get();
    expect(row?.config).not.toContain("new-secret");
    expect(row?.config).toContain("ciphertext");
    const firstSecret = JSON.parse(row?.config ?? "{}").clientSecret;

    const second = await updateAdminOidcSettings({
      expectedRevision: 1,
      providerName: "Authelia",
      issuer: "https://auth.example.com",
      clientId: "admin-console",
      clientSecret: "new-secret",
      redirectUri: CALLBACK_URL,
      scopes: "openid email",
      portalUrl: "https://auth.example.com",
    });
    expect(second.revision).toBe(2);
    const secondRow = await db?.select().from(adminOidcSettings).get();
    const secondSecret = JSON.parse(secondRow?.config ?? "{}").clientSecret;
    expect(secondSecret.iv).not.toBe(firstSecret.iv);
    expect(secondSecret.ciphertext).not.toBe(firstSecret.ciphertext);

    expect((await resolveAdminAuthPublicConfig()).oidc.providerName).toBe("Authelia");
    expect(await resolveAdminEmailOtpEnabled()).toBe(true);

    const resolved = await resolveAdminOidcConfigState();
    expect(resolved.config).toMatchObject({
      issuer: "https://auth.example.com",
      clientId: "admin-console",
      clientSecret: "new-secret",
      scopes: ["openid", "email"],
    });
  });

  it("keeps OTP available until the first OIDC binding, then disables it", async () => {
    await updateAdminOidcSettings({
      expectedRevision: 0,
      providerName: "Authelia",
      issuer: "https://auth.example.com",
      clientId: "admin-console",
      clientSecret: "new-secret",
      redirectUri: CALLBACK_URL,
      scopes: "openid email",
    });
    expect(await resolveAdminEmailOtpEnabled()).toBe(true);

    if (!db) throw new Error("Database has not been initialised");
    const now = Date.now();
    const userId = "admin-user";
    await db.insert(users).values({
      id: userId,
      email: ADMIN_EMAIL,
      name: "Admin",
      createdAt: now,
    });
    await db.insert(adminOidcIdentities).values({
      id: "admin-binding",
      adminUserId: userId,
      issuer: "https://auth.example.com",
      subject: "admin-subject",
      createdAt: now,
      updatedAt: now,
    });

    expect(await resolveAdminEmailOtpEnabled()).toBe(false);
    expect((await resolveAdminAuthPublicConfig()).emailOtpEnabled).toBe(false);
  });

  it("keeps the saved secret when only provider fields change, and clears it explicitly", async () => {
    await updateAdminOidcSettings({
      expectedRevision: 0,
      providerName: "Authelia",
      issuer: "https://auth.example.com",
      clientId: "admin-console",
      clientSecret: "new-secret",
      redirectUri: CALLBACK_URL,
      scopes: "openid email",
    });

    const kept = await updateAdminOidcSettings({
      expectedRevision: 1,
      providerName: "Authelia",
      issuer: "https://auth.example.com",
      clientId: "admin-console-2",
      redirectUri: CALLBACK_URL,
      scopes: "openid email",
    });
    expect(kept.settings.clientSecretSource).toBe("database");
    expect((await resolveAdminOidcConfigState()).config?.clientSecret).toBe("new-secret");

    const cleared = await updateAdminOidcSettings({
      expectedRevision: 2,
      providerName: "Authelia",
      issuer: "https://auth.example.com",
      clientId: "admin-console-2",
      redirectUri: CALLBACK_URL,
      scopes: "openid email",
      clearClientSecret: true,
    });
    expect(cleared.settings.clientSecretSource).toBe("environment");
    expect((await resolveAdminOidcConfigState()).config?.clientSecret).toBe("env-secret");
  });

  it("rejects invalid provider URLs before writing a row", async () => {
    await expect(
      updateAdminOidcSettings({
        expectedRevision: 0,
        providerName: "Authelia",
        issuer: "http://auth.example.com",
        clientId: "admin-console",
        redirectUri: CALLBACK_URL,
        scopes: "openid email",
      })
    ).rejects.toMatchObject({ code: "OIDC_SETTINGS_INVALID" });
    expect(await db?.select().from(adminOidcSettings).get()).toBeUndefined();

    const savedSiteUrl = process.env.SITE_URL;
    process.env.SITE_URL = "https://console.example";
    try {
      await expect(
        updateAdminOidcSettings({
          expectedRevision: 0,
          providerName: "Authelia",
          issuer: "https://auth.example.com",
          clientId: "admin-console",
          redirectUri: "https://attacker.example/api/admin-auth/oidc/callback",
          scopes: "openid email",
        })
      ).rejects.toMatchObject({ code: "OIDC_SETTINGS_INVALID" });
    } finally {
      restoreEnv("SITE_URL", savedSiteUrl);
    }
  });

  it("rejects stale revisions and restores environment configuration", async () => {
    await updateAdminOidcSettings({
      expectedRevision: 0,
      providerName: "Authelia",
      issuer: "https://auth.example.com",
      clientId: "admin-console",
      clientSecret: "new-secret",
      redirectUri: CALLBACK_URL,
      scopes: "openid email",
    });

    await expect(
      updateAdminOidcSettings({
        expectedRevision: 0,
        providerName: "Authelia",
        issuer: "https://auth.example.com",
        clientId: "admin-console",
        redirectUri: CALLBACK_URL,
        scopes: "openid email",
      })
    ).rejects.toMatchObject({ code: "OIDC_SETTINGS_CONFLICT" });

    await expect(resetAdminOidcSettings(0)).rejects.toMatchObject({
      code: "OIDC_SETTINGS_CONFLICT",
    });
    const reset = await resetAdminOidcSettings(1);
    expect(reset.source).toBe("environment");
    expect(reset.settings.clientId).toBe("blog");
    expect((await resolveAdminOidcConfigState()).config?.clientId).toBe("blog");
    expect((await resolveAdminAuthPublicConfig()).oidc.providerName).toBe("SSO");
    expect(await resolveAdminEmailOtpEnabled()).toBe(false);
  });
});
