import { useEffect, useId, useMemo, useState } from "react";
import { z } from "zod";
import { adminApi } from "@/lib/admin-api-client";
import { trpcVanilla } from "@/lib/trpc";
import {
  getWebDemoSceneState,
  WEB_DEMO_STATE_EVENT,
  type WebDemoScene,
  type WebDemoStateChangeDetail,
} from "@/lib/web-demo-runtime";
import { Alert, Button, Card, CardContent, Input, Label, Spinner } from "~/components/ui";

const adminAuthConfigSchema = z.object({
  oidc: z.object({
    enabled: z.boolean(),
    providerName: z.string(),
    loginUrl: z.string(),
    portalUrl: z.string().nullable(),
  }),
  emailOtpEnabled: z.boolean(),
  captchaBypass: z.boolean(),
  luosimaoSiteKey: z.string().nullable(),
});

type AdminAuthConfig = z.infer<typeof adminAuthConfigSchema>;

type WindowWithCaptcha = Window & {
  handleCaptchaSuccess?: (response: string) => void;
};

const loginErrorMessages = new Map<string, string>([
  ["oidc_not_configured", "OIDC 登录尚未配置，请检查服务端环境变量。"],
  ["invalid_return_to", "登录回跳地址无效，请从管理后台重新进入。"],
  ["invalid_state", "登录请求已过期或被重复使用，请重新登录。"],
  ["oidc_denied", "身份提供方取消了登录，请重试。"],
  ["upstream_unavailable", "身份提供方暂时不可用，请稍后重试。"],
  ["oidc_failed", "登录未完成，请重试。"],
  ["invalid_id_token", "身份提供方返回的凭据无效，请联系管理员检查配置。"],
  ["email_missing", "身份提供方没有返回邮箱，无法确认管理员身份。"],
  ["email_unverified", "身份提供方返回的邮箱未验证，无法登录。"],
  ["not_admin", "当前身份不是配置的管理员，无法进入后台。"],
  ["binding_conflict", "管理员已绑定其他 OIDC 身份，请先执行显式重置。"],
  ["binding_stale", "管理员 OIDC 绑定与当前配置不一致，请执行显式重置。"],
  ["session_failed", "后台会话创建失败，请重试。"],
  ["rate_limited", "登录请求过于频繁，请稍后再试。"],
]);

function readReturnTo() {
  const value = new URLSearchParams(window.location.search).get("returnTo");
  if (!value) return "/admin/dashboard";
  try {
    const candidate = new URL(value, window.location.origin);
    if (candidate.origin !== window.location.origin) return "/admin/dashboard";
    if (!candidate.pathname.startsWith("/admin/")) return "/admin/dashboard";
    if (candidate.pathname === "/admin/login" || candidate.pathname.startsWith("/admin/login/")) {
      return "/admin/dashboard";
    }
    return `${candidate.pathname}${candidate.search}${candidate.hash}`;
  } catch {
    return "/admin/dashboard";
  }
}

function readLoginError() {
  const code = new URLSearchParams(window.location.search).get("error");
  if (!code) return null;
  return loginErrorMessages.get(code) ?? "登录未完成，请重试。";
}

function errorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "请求失败，请稍后重试。";
}

function getDemoAuthConfig(scene: WebDemoScene): AdminAuthConfig {
  if (scene === "admin-login-otp") {
    return {
      oidc: {
        enabled: false,
        providerName: "Authelia",
        loginUrl: "/api/admin-auth/oidc/start",
        portalUrl: null,
      },
      emailOtpEnabled: true,
      captchaBypass: true,
      luosimaoSiteKey: null,
    };
  }
  return {
    oidc: {
      enabled: true,
      providerName: "Authelia",
      loginUrl: "/api/admin-auth/oidc/start",
      portalUrl: null,
    },
    emailOtpEnabled: false,
    captchaBypass: true,
    luosimaoSiteKey: null,
  };
}

export function AdminLoginPage() {
  const emailId = useId();
  const codeId = useId();
  const returnTo = useMemo(readReturnTo, []);
  const [config, setConfig] = useState<AdminAuthConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [captchaResponse, setCaptchaResponse] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(readLoginError);
  const [demoNotice, setDemoNotice] = useState<string | null>(null);

  const isWebDemoBuild = import.meta.env.VITE_WEB_DEMO_BUILD === "true";
  const hasCaptcha = Boolean(config?.luosimaoSiteKey);
  const captchaBypassed = config?.captchaBypass ?? false;

  useEffect(() => {
    let cancelled = false;
    adminApi
      .session()
      .then((session) => {
        if (cancelled) return;
        if (session.isAdmin) {
          window.location.replace(returnTo);
          return;
        }
        setCheckingSession(false);
      })
      .catch(() => {
        if (!cancelled) setCheckingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [returnTo]);

  useEffect(() => {
    if (isWebDemoBuild) {
      const applyScene = (scene: WebDemoScene) => {
        setConfig(getDemoAuthConfig(scene));
        setDemoNotice(null);
      };
      applyScene(getWebDemoSceneState(window.location, "admin").scene);
      const handleState = (event: Event) => {
        const detail = (event as CustomEvent<WebDemoStateChangeDetail>).detail;
        if (detail?.sceneState) applyScene(detail.sceneState.scene);
      };
      window.addEventListener(WEB_DEMO_STATE_EVENT, handleState);
      return () => window.removeEventListener(WEB_DEMO_STATE_EVENT, handleState);
    }
    let cancelled = false;
    fetch("/api/admin-auth/oidc/config", { credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error("无法读取登录配置");
        return adminAuthConfigSchema.parse(await response.json());
      })
      .then((nextConfig) => {
        if (!cancelled) setConfig(nextConfig);
      })
      .catch((loadError) => {
        if (!cancelled) setConfigError(errorMessage(loadError));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!config?.emailOtpEnabled || !config.luosimaoSiteKey || captchaBypassed) return;
    const scriptId = `luosimao-captcha-script-${captchaResetKey}`;
    if (!document.getElementById(scriptId)) {
      const script = document.createElement("script");
      script.id = scriptId;
      script.src = "//captcha.luosimao.com/static/dist/api.js";
      script.async = true;
      script.defer = true;
      script.onerror = () => setError("人机验证加载失败，请刷新页面重试。");
      document.body.appendChild(script);
    }
    const windowWithCaptcha = window as WindowWithCaptcha;
    windowWithCaptcha.handleCaptchaSuccess = (response: string) => {
      setCaptchaResponse(response);
    };
    return () => {
      const script = document.getElementById(scriptId);
      if (script) {
        script.onerror = null;
        script.remove();
      }
      delete windowWithCaptcha.handleCaptchaSuccess;
    };
  }, [captchaBypassed, config?.emailOtpEnabled, config?.luosimaoSiteKey, captchaResetKey]);

  function startOidcLogin() {
    if (!config?.oidc.enabled) return;
    if (isWebDemoBuild) {
      setDemoNotice("Web Demo 只展示登录界面，不会跳转到真实身份提供方。");
      return;
    }
    const url = new URL(config.oidc.loginUrl, window.location.origin);
    url.searchParams.set("returnTo", returnTo);
    window.location.assign(url.toString());
  }

  async function sendCode(event: React.FormEvent) {
    event.preventDefault();
    if (isWebDemoBuild) {
      setDemoNotice("Web Demo 只展示登录界面，不会发送真实验证码。");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const captchaValue = captchaBypassed ? "development-bypass" : captchaResponse;
      if (!captchaValue) {
        setError("请先完成人机验证。");
        return;
      }
      await trpcVanilla.auth.sendAdminCode.mutate({
        email: email.trim(),
        captchaResponse: captchaValue,
      });
      setStep("code");
    } catch (sendError) {
      setCaptchaResponse("");
      setCaptchaResetKey((value) => value + 1);
      setError(errorMessage(sendError));
    } finally {
      setLoading(false);
    }
  }

  async function verifyCode(event: React.FormEvent) {
    event.preventDefault();
    if (isWebDemoBuild) {
      setDemoNotice("Web Demo 只展示登录界面，不会建立真实会话。");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await trpcVanilla.auth.verifyCode.mutate({ email: email.trim(), code: code.trim() });
      window.location.assign(returnTo);
    } catch (verifyError) {
      setError(errorMessage(verifyError));
    } finally {
      setLoading(false);
    }
  }

  if (checkingSession) {
    return (
      <div
        className="flex min-h-screen items-center justify-center bg-background text-foreground"
        role="status"
        aria-live="polite"
      >
        <Spinner />
        <span className="sr-only">正在检查登录状态</span>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4 py-10 text-foreground">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_20%_10%,color-mix(in_oklch,var(--primary)_16%,transparent),transparent_40%),radial-gradient(circle_at_80%_90%,color-mix(in_oklch,var(--secondary)_14%,transparent),transparent_42%)]" />
      <Card className="relative w-full max-w-md overflow-hidden border-border/60 bg-card/88 shadow-2xl shadow-shadow-soft backdrop-blur-md">
        <CardContent className="space-y-6 p-6 sm:p-8">
          <div className="space-y-2 text-center">
            <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-primary/12 text-lg font-semibold text-primary">
              A
            </div>
            <h1 className="text-2xl font-semibold tracking-tight">管理员登录</h1>
            <p className="text-sm leading-6 text-muted-foreground">
              使用身份提供方登录管理后台。读者身份与公开评论仍使用 GitHub 登录。
            </p>
          </div>

          {configError ? <Alert tone="danger">{configError}</Alert> : null}
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {demoNotice ? <Alert>{demoNotice}</Alert> : null}

          {config ? (
            <>
              {config.oidc.enabled ? (
                <div className="space-y-3">
                  <Button className="w-full" onClick={startOidcLogin}>
                    使用 {config.oidc.providerName} 登录
                  </Button>
                  {config.oidc.portalUrl ? (
                    <p className="text-center text-xs leading-5 text-muted-foreground">
                      应用登出不会结束身份提供方会话。
                      <a
                        className="ml-1 font-medium text-primary underline-offset-4 hover:underline"
                        href={config.oidc.portalUrl}
                        rel="noreferrer"
                      >
                        前往门户登出
                      </a>
                    </p>
                  ) : null}
                </div>
              ) : null}

              {!config.oidc.enabled && !config.emailOtpEnabled ? (
                <Alert tone="warning">
                  当前没有可用的管理员登录方式。请配置 OIDC，或显式启用邮箱验证码。
                </Alert>
              ) : null}

              {config.emailOtpEnabled ? (
                <div className="space-y-4 border-t border-border/54 pt-5">
                  {config.oidc.enabled ? (
                    <p className="text-center text-xs text-muted-foreground">
                      邮箱验证码为临时回退入口
                    </p>
                  ) : (
                    <p className="text-center text-xs text-muted-foreground">
                      OIDC 登录未配置，当前使用邮箱验证码。
                    </p>
                  )}
                  {step === "email" ? (
                    <form className="space-y-4" onSubmit={sendCode}>
                      <div className="space-y-2">
                        <Label htmlFor={emailId}>管理员邮箱</Label>
                        <Input
                          id={emailId}
                          type="email"
                          autoComplete="email"
                          required
                          value={email}
                          onChange={(event) => setEmail(event.target.value)}
                          placeholder="admin@example.com"
                        />
                      </div>

                      {captchaBypassed ? (
                        <Alert>
                          {isWebDemoBuild ? "Web Demo" : "开发环境"}：人机验证自动通过。
                        </Alert>
                      ) : hasCaptcha ? (
                        <div className="overflow-hidden rounded-2xl border border-border/54 bg-input-surface p-3">
                          <div
                            key={captchaResetKey}
                            className="l-captcha"
                            data-site-key={config.luosimaoSiteKey ?? undefined}
                            data-callback="handleCaptchaSuccess"
                          />
                        </div>
                      ) : (
                        <Alert tone="warning">未配置人机验证，无法发送邮箱验证码。</Alert>
                      )}

                      <Button
                        type="submit"
                        className="w-full"
                        disabled={loading || (!captchaBypassed && !hasCaptcha)}
                      >
                        {loading ? <Spinner className="size-4" /> : null}
                        发送验证码
                      </Button>
                    </form>
                  ) : (
                    <form className="space-y-4" onSubmit={verifyCode}>
                      <div className="space-y-2">
                        <Label htmlFor={codeId}>邮箱验证码</Label>
                        <Input
                          id={codeId}
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          required
                          minLength={6}
                          maxLength={6}
                          value={code}
                          onChange={(event) => setCode(event.target.value)}
                          placeholder="6 位验证码"
                        />
                      </div>
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          className="flex-1"
                          onClick={() => {
                            setStep("email");
                            setCode("");
                            setCaptchaResponse("");
                            setCaptchaResetKey((value) => value + 1);
                            setError(null);
                          }}
                        >
                          返回
                        </Button>
                        <Button type="submit" className="flex-1" disabled={loading}>
                          {loading ? <Spinner className="size-4" /> : null}
                          登录
                        </Button>
                      </div>
                    </form>
                  )}
                </div>
              ) : null}
            </>
          ) : configError ? null : (
            <div className="flex justify-center py-4">
              <Spinner />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
