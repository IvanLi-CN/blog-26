import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getAdminEmail } from "@/lib/admin-config";
import {
  type AdminOidcConfigState,
  evaluateAdminOidcConfig,
  getAdminOidcConfigState,
} from "@/lib/admin-oidc-config";
import {
  type AdminOidcSettingsPayload,
  adminOidcSettingsUpdateSchema,
} from "@/lib/admin-oidc-settings";
import { db, initializeDB } from "@/lib/db";
import { adminOidcIdentities, adminOidcSettings } from "@/lib/schema";

const SETTINGS_ROW_ID = "default";
const MASTER_KEY_ENV = "ADMIN_OIDC_SETTINGS_MASTER_KEY";
const FALLBACK_MASTER_KEY_ENV = "LLM_SETTINGS_MASTER_KEY";

const encryptedSecretSchema = z.object({
  version: z.literal(1),
  algorithm: z.literal("aes-256-gcm"),
  iv: z.string(),
  tag: z.string(),
  ciphertext: z.string(),
});

const storedRecordSchema = z.object({
  schemaVersion: z.literal(1),
  providerName: z.string(),
  issuer: z.string(),
  clientId: z.string(),
  redirectUri: z.string(),
  scopes: z.string(),
  portalUrl: z.string(),
  clientSecret: encryptedSecretSchema.nullable(),
});

type StoredRecord = z.infer<typeof storedRecordSchema>;
type StoredRow = {
  config: string;
  revision: number;
  updatedAt: number;
};

export class AdminOidcSettingsConflictError extends Error {
  readonly code = "OIDC_SETTINGS_CONFLICT";
  readonly status = 409;

  constructor() {
    super("OIDC 配置已被其他请求更新，请刷新后重试。");
    this.name = "AdminOidcSettingsConflictError";
  }
}

export class AdminOidcSettingsInputError extends Error {
  readonly code = "OIDC_SETTINGS_INVALID";
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "AdminOidcSettingsInputError";
  }
}

export class AdminOidcSettingsConfigError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code = "OIDC_SETTINGS_MASTER_KEY_MISSING", status = 503) {
    super(message);
    this.name = "AdminOidcSettingsConfigError";
    this.code = code;
    this.status = status;
  }
}

function getEnvSecret() {
  return process.env.OIDC_CLIENT_SECRET?.trim() || "";
}

function deriveMasterKey() {
  const raw =
    process.env[MASTER_KEY_ENV]?.trim() || process.env[FALLBACK_MASTER_KEY_ENV]?.trim() || "";
  if (!raw) return null;
  return createHash("sha256").update(raw, "utf8").digest();
}

function encryptSecret(value: string) {
  const key = deriveMasterKey();
  if (!key) {
    throw new AdminOidcSettingsConfigError(
      "服务器缺少 ADMIN_OIDC_SETTINGS_MASTER_KEY，无法安全保存 Client Secret。请先配置该环境变量并重启服务。"
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return encryptedSecretSchema.parse({
    version: 1,
    algorithm: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  });
}

function decryptSecret(payload: StoredRecord["clientSecret"]): string | null {
  if (!payload) return null;
  const key = deriveMasterKey();
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(payload.iv, "base64"));
    decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(payload.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

function parseStoredRecord(config: string): StoredRecord | null {
  try {
    const parsed = storedRecordSchema.safeParse(JSON.parse(config));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function readRow(): Promise<StoredRow | null> {
  await initializeDB();
  return (
    (await db
      .select({
        config: adminOidcSettings.config,
        revision: adminOidcSettings.revision,
        updatedAt: adminOidcSettings.updatedAt,
      })
      .from(adminOidcSettings)
      .where(eq(adminOidcSettings.id, SETTINGS_ROW_ID))
      .get()) ?? null
  );
}

function stateFromRecord(record: StoredRecord): AdminOidcConfigState {
  const secret = record.clientSecret ? (decryptSecret(record.clientSecret) ?? "") : getEnvSecret();
  return evaluateAdminOidcConfig({
    issuer: record.issuer,
    clientId: record.clientId,
    clientSecret: secret,
    redirectUri: record.redirectUri,
    scopes: record.scopes,
    portalUrl: record.portalUrl,
    providerName: record.providerName,
    adminEmail: getAdminEmail(),
  });
}

function envSettings(): AdminOidcSettingsPayload["settings"] {
  const secret = getEnvSecret();
  const issuer = process.env.OIDC_ISSUER_URL?.trim() || "";
  return {
    providerName: process.env.OIDC_PROVIDER_NAME?.trim() || "SSO",
    issuer,
    clientId: process.env.OIDC_CLIENT_ID?.trim() || "",
    clientSecretConfigured: Boolean(secret),
    clientSecretStored: false,
    clientSecretSource: secret ? "environment" : "none",
    redirectUri: process.env.OIDC_REDIRECT_URI?.trim() || "",
    scopes: process.env.OIDC_SCOPES?.trim() || "openid profile email",
    portalUrl: process.env.OIDC_PORTAL_URL?.trim() || issuer,
    adminEmail: getAdminEmail(),
  };
}

function recordSettings(record: StoredRecord): AdminOidcSettingsPayload["settings"] {
  const envSecret = getEnvSecret();
  const storedSecret = record.clientSecret ? decryptSecret(record.clientSecret) : null;
  const clientSecretSource = record.clientSecret
    ? storedSecret
      ? "database"
      : "none"
    : envSecret
      ? "environment"
      : "none";
  return {
    providerName: record.providerName,
    issuer: record.issuer,
    clientId: record.clientId,
    clientSecretConfigured: Boolean(storedSecret) || (!record.clientSecret && Boolean(envSecret)),
    clientSecretStored: Boolean(record.clientSecret),
    clientSecretSource,
    redirectUri: record.redirectUri,
    scopes: record.scopes,
    portalUrl: record.portalUrl,
    adminEmail: getAdminEmail(),
  };
}

function trustedConsoleOrigins() {
  const origins = new Set<string>();
  for (const raw of [
    process.env.SITE_URL,
    process.env.PUBLIC_SITE_URL,
    process.env.PUBLIC_API_BASE_URL,
    process.env.CONSOLE_URL,
  ]) {
    try {
      if (raw?.trim()) origins.add(new URL(raw.trim()).origin);
    } catch {
      // Ignore malformed optional origin configuration.
    }
  }
  return origins;
}

function assertTrustedRedirectUri(redirectUri: string) {
  const origins = trustedConsoleOrigins();
  if (origins.size === 0) return;
  let origin: string;
  try {
    origin = new URL(redirectUri).origin;
  } catch {
    return;
  }
  if (!origins.has(origin)) {
    throw new AdminOidcSettingsInputError(
      "OIDC Redirect URI 必须位于当前 Console 的可信 origin 下。"
    );
  }
}

function payload(
  state: AdminOidcConfigState,
  source: "environment" | "database",
  revision: number,
  updatedAt: number | null,
  settings: AdminOidcSettingsPayload["settings"]
): AdminOidcSettingsPayload {
  return {
    revision,
    updatedAt,
    source,
    settings,
    status: {
      configured: state.configured,
      missing: state.missing,
      invalid: state.invalid,
    },
  };
}

export async function resolveAdminOidcConfigState(): Promise<AdminOidcConfigState> {
  const row = await readRow();
  if (!row) return getAdminOidcConfigState();
  const record = parseStoredRecord(row.config);
  if (!record) {
    return { configured: false, missing: [], invalid: ["ADMIN_OIDC_SETTINGS"], config: null };
  }
  return stateFromRecord(record);
}

export async function resolveAdminOidcConfigured() {
  return (await resolveAdminOidcConfigState()).configured;
}

export async function resolveAdminEmailOtpEnabled() {
  const explicit = process.env.ADMIN_EMAIL_OTP_ENABLED?.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(explicit ?? "")) return true;
  if (["0", "false", "no", "off"].includes(explicit ?? "")) return false;

  const row = await readRow();
  if (!row) return !getAdminOidcConfigState().configured;
  const state = await resolveAdminOidcConfigState();
  if (!state.configured) return false;

  await initializeDB();
  const binding = await db
    .select({ id: adminOidcIdentities.id })
    .from(adminOidcIdentities)
    .limit(1)
    .get();
  // Bootstrap: a freshly saved DB config must not lock out the OTP admin
  // before the first OIDC login creates the binding.
  return !binding;
}

export async function resolveAdminAuthPublicConfig() {
  const state = await resolveAdminOidcConfigState();
  return {
    oidc: {
      enabled: state.configured,
      providerName: state.config?.providerName ?? "SSO",
      loginUrl: "/api/admin-auth/oidc/start",
      portalUrl: state.config?.portalUrl ?? null,
    },
    emailOtpEnabled: await resolveAdminEmailOtpEnabled(),
    captchaBypass: process.env.NODE_ENV === "development",
    luosimaoSiteKey: process.env.PUBLIC_LUOSIMAO_SITE_KEY?.trim() || null,
  };
}

export async function getAdminOidcSettingsPayload(): Promise<AdminOidcSettingsPayload> {
  const row = await readRow();
  if (!row) {
    const state = getAdminOidcConfigState();
    return payload(state, "environment", 0, null, envSettings());
  }
  const record = parseStoredRecord(row.config);
  if (!record) {
    return payload(
      { configured: false, missing: [], invalid: ["ADMIN_OIDC_SETTINGS"], config: null },
      "database",
      row.revision,
      row.updatedAt,
      envSettings()
    );
  }
  const state = stateFromRecord(record);
  return payload(state, "database", row.revision, row.updatedAt, recordSettings(record));
}

export async function updateAdminOidcSettings(input: unknown) {
  const update = adminOidcSettingsUpdateSchema.parse(input);
  const current = await readRow();
  const currentRevision = current?.revision ?? 0;
  if (update.expectedRevision !== currentRevision) throw new AdminOidcSettingsConflictError();

  const currentRecord = current ? parseStoredRecord(current.config) : null;
  let clientSecret = currentRecord?.clientSecret ?? null;
  if (update.clearClientSecret) {
    clientSecret = null;
  } else if (update.clientSecret?.trim()) {
    clientSecret = encryptSecret(update.clientSecret.trim());
  }

  const nextRecord: StoredRecord = {
    schemaVersion: 1,
    providerName: update.providerName.trim(),
    issuer: update.issuer.trim(),
    clientId: update.clientId.trim(),
    redirectUri: update.redirectUri.trim(),
    scopes: update.scopes.trim(),
    portalUrl: update.portalUrl?.trim() || update.issuer.trim(),
    clientSecret,
  };
  const nextState = stateFromRecord(nextRecord);
  if (nextState.invalid.length > 0) {
    throw new AdminOidcSettingsInputError(
      `OIDC 配置无效：${nextState.invalid.join("、")}。请检查 URL、scopes 与管理员邮箱。`
    );
  }
  assertTrustedRedirectUri(nextRecord.redirectUri);

  const now = Date.now();
  const nextRevision = currentRevision + 1;
  const config = JSON.stringify(nextRecord);
  if (!current) {
    const inserted = await db
      .insert(adminOidcSettings)
      .values({
        id: SETTINGS_ROW_ID,
        config,
        revision: nextRevision,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run();
    if (inserted.changes !== 1) throw new AdminOidcSettingsConflictError();
  } else {
    const updated = await db
      .update(adminOidcSettings)
      .set({ config, revision: nextRevision, updatedAt: now })
      .where(
        and(
          eq(adminOidcSettings.id, SETTINGS_ROW_ID),
          eq(adminOidcSettings.revision, current.revision)
        )
      )
      .run();
    if (updated.changes !== 1) throw new AdminOidcSettingsConflictError();
  }

  return getAdminOidcSettingsPayload();
}

export async function resetAdminOidcSettings(expectedRevision: number) {
  const current = await readRow();
  if (current ? current.revision !== expectedRevision : expectedRevision !== 0) {
    throw new AdminOidcSettingsConflictError();
  }
  await initializeDB();
  await db.delete(adminOidcSettings).where(eq(adminOidcSettings.id, SETTINGS_ROW_ID));
  return getAdminOidcSettingsPayload();
}
