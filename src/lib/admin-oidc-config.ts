import { getAdminEmail } from "./admin-config";

export type AdminOidcConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
  portalUrl: string;
  providerName: string;
};

export type AdminOidcConfigState = {
  configured: boolean;
  missing: string[];
  invalid: string[];
  config: AdminOidcConfig | null;
};

export type AdminOidcConfigInput = {
  issuer?: string;
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  scopes?: string;
  portalUrl?: string;
  providerName?: string;
  adminEmail?: string;
};

function parseBoolean(value: string | undefined): boolean | null {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return null;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return null;
}

function normalizeHttpUrl(raw: string | undefined, options: { loopbackHttp: boolean }) {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return null;
    const isHttps = url.protocol === "https:";
    const isLoopbackHttp =
      options.loopbackHttp &&
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!isHttps && !isLoopbackHttp) return null;
    return url.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function normalizeRedirectUri(raw: string | undefined) {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash) return null;
    const isHttps = url.protocol === "https:";
    const isLoopbackHttp =
      url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!isHttps && !isLoopbackHttp) return null;
    return value;
  } catch {
    return null;
  }
}

function normalizeScopes(raw: string | undefined) {
  const scopes = (raw?.trim() || "openid profile email")
    .split(/\s+/u)
    .map((scope) => scope.trim())
    .filter(Boolean);
  if (!scopes.includes("openid")) return null;
  return [...new Set(scopes)];
}

export function evaluateAdminOidcConfig(input: AdminOidcConfigInput): AdminOidcConfigState {
  const missing: string[] = [];
  const invalid: string[] = [];

  const issuer = normalizeHttpUrl(input.issuer, { loopbackHttp: true });
  if (!input.issuer?.trim()) missing.push("OIDC_ISSUER_URL");
  else if (!issuer) invalid.push("OIDC_ISSUER_URL");

  const clientId = input.clientId?.trim() || "";
  if (!clientId) missing.push("OIDC_CLIENT_ID");

  const clientSecret = input.clientSecret?.trim() || "";
  if (!clientSecret) missing.push("OIDC_CLIENT_SECRET");

  const redirectUri = normalizeRedirectUri(input.redirectUri);
  if (!input.redirectUri?.trim()) missing.push("OIDC_REDIRECT_URI");
  else if (!redirectUri) invalid.push("OIDC_REDIRECT_URI");

  const scopes = normalizeScopes(input.scopes);
  if (!scopes) invalid.push("OIDC_SCOPES");

  const configuredAdminEmail = getAdminEmail();
  const adminEmail = input.adminEmail?.trim() || configuredAdminEmail;
  if (
    !adminEmail.includes("@") ||
    adminEmail.toLowerCase() !== configuredAdminEmail.toLowerCase()
  ) {
    invalid.push("OIDC_ADMIN_EMAIL");
  }

  const portalUrl = normalizeHttpUrl(input.portalUrl, { loopbackHttp: true }) ?? issuer;

  const configured =
    missing.length === 0 && invalid.length === 0 && Boolean(issuer && redirectUri && scopes);

  return {
    configured,
    missing,
    invalid,
    config: configured
      ? {
          issuer: issuer as string,
          clientId,
          clientSecret,
          redirectUri: redirectUri as string,
          scopes: scopes as string[],
          portalUrl: portalUrl as string,
          providerName: input.providerName?.trim() || "SSO",
        }
      : null,
  };
}

let warnedConfigKey = "";

export function getAdminOidcConfigState(): AdminOidcConfigState {
  const state = evaluateAdminOidcConfig({
    issuer: process.env.OIDC_ISSUER_URL,
    clientId: process.env.OIDC_CLIENT_ID,
    clientSecret: process.env.OIDC_CLIENT_SECRET,
    redirectUri: process.env.OIDC_REDIRECT_URI,
    scopes: process.env.OIDC_SCOPES,
    portalUrl: process.env.OIDC_PORTAL_URL,
    providerName: process.env.OIDC_PROVIDER_NAME,
    adminEmail: process.env.OIDC_ADMIN_EMAIL,
  });

  const warningKey = [...state.missing, ...state.invalid].join(",");
  if (!state.configured && warningKey && warnedConfigKey !== warningKey) {
    warnedConfigKey = warningKey;
    console.warn("[admin-oidc] incomplete OIDC configuration", {
      missing: state.missing,
      invalid: state.invalid,
    });
  }
  if (state.configured) warnedConfigKey = "";

  return state;
}

export function getAdminOidcConfig(): AdminOidcConfig | null {
  return getAdminOidcConfigState().config;
}

export function isAdminOidcConfigured() {
  return getAdminOidcConfigState().configured;
}

export function isAdminEmailOtpEnabled() {
  const explicit = parseBoolean(process.env.ADMIN_EMAIL_OTP_ENABLED);
  if (explicit !== null) return explicit;
  return !isAdminOidcConfigured();
}

function readRuntimeEnv(name: string) {
  const value = process.env[name];
  return typeof value === "string" ? value : undefined;
}

export function getAdminAuthPublicConfig() {
  const state = getAdminOidcConfigState();
  return {
    oidc: {
      enabled: state.configured,
      providerName: state.config?.providerName ?? "SSO",
      loginUrl: "/api/admin-auth/oidc/start",
      portalUrl: state.config?.portalUrl ?? null,
    },
    emailOtpEnabled: isAdminEmailOtpEnabled(),
    captchaBypass: process.env.NODE_ENV === "development",
    luosimaoSiteKey: readRuntimeEnv("PUBLIC_LUOSIMAO_SITE_KEY")?.trim() || null,
  };
}
