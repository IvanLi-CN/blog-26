import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, RotateCcw, Save, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AdminApiError, adminApi } from "@/lib/admin-api-client";
import type {
  AdminOidcSettingsPayload,
  AdminOidcSettingsUpdateInput,
} from "@/lib/admin-oidc-settings";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Disclosure,
  FieldLabel,
  Input,
  Spinner,
} from "~/components/ui";
import { formatDateTime, getErrorMessage, PageHeader } from "~/pages/helpers";

type Editor = {
  providerName: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  clearClientSecret: boolean;
  redirectUri: string;
  scopes: string;
  portalUrl: string;
};

const FIELD_LABELS: Record<string, string> = {
  OIDC_ISSUER_URL: "Issuer URL",
  OIDC_CLIENT_ID: "Client ID",
  OIDC_CLIENT_SECRET: "Client Secret",
  OIDC_REDIRECT_URI: "Redirect URI",
  OIDC_SCOPES: "Scopes",
  OIDC_ADMIN_EMAIL: "管理员邮箱",
  ADMIN_OIDC_SETTINGS: "数据库配置记录",
};

function defaultRedirectUri() {
  return typeof window === "undefined"
    ? ""
    : `${window.location.origin}/api/admin-auth/oidc/callback`;
}

function toEditor(payload: AdminOidcSettingsPayload): Editor {
  return {
    providerName: payload.settings.providerName,
    issuer: payload.settings.issuer,
    clientId: payload.settings.clientId,
    clientSecret: "",
    clearClientSecret: false,
    redirectUri: payload.settings.redirectUri || defaultRedirectUri(),
    scopes: payload.settings.scopes,
    portalUrl: payload.settings.portalUrl,
  };
}

function labelList(values: string[]) {
  return values.map((value) => FIELD_LABELS[value] ?? value).join("、");
}

function describeError(error: unknown) {
  if (error instanceof AdminApiError) {
    if (error.code === "OIDC_SETTINGS_CONFLICT") {
      return "OIDC 配置已被其他窗口更新，请刷新后重试。";
    }
    if (error.code === "OIDC_SETTINGS_MASTER_KEY_MISSING") {
      return `${error.message} 也可以清除 Client Secret，继续使用环境变量 OIDC_CLIENT_SECRET。`;
    }
    return error.message;
  }
  return getErrorMessage(error);
}

export function OidcSettingsPage() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({
    queryKey: ["admin-oidc-settings"],
    queryFn: adminApi.getAdminOidcSettings,
  });
  const [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [redirectCopied, setRedirectCopied] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const resetButtonRef = useRef<HTMLButtonElement | null>(null);
  const payload = settingsQuery.data;
  const savedEditor = useMemo(() => (payload ? toEditor(payload) : null), [payload]);

  const editorDirty =
    editor !== null &&
    savedEditor !== null &&
    JSON.stringify(editor) !== JSON.stringify(savedEditor);

  useEffect(() => {
    if (savedEditor && (!editor || !editorDirty)) setEditor(savedEditor);
  }, [editor, editorDirty, savedEditor]);

  async function copyRedirectUri() {
    if (!editor?.redirectUri) return;
    await navigator.clipboard.writeText(editor.redirectUri);
    setRedirectCopied(true);
    window.setTimeout(() => setRedirectCopied(false), 1500);
  }

  const saveMutation = useMutation({
    mutationFn: (next: Editor) => {
      const input: AdminOidcSettingsUpdateInput = {
        expectedRevision: payload?.revision ?? 0,
        providerName: next.providerName,
        issuer: next.issuer,
        clientId: next.clientId,
        redirectUri: next.redirectUri,
        scopes: next.scopes,
        portalUrl: next.portalUrl,
        ...(next.clientSecret.trim() ? { clientSecret: next.clientSecret.trim() } : {}),
        ...(next.clearClientSecret ? { clearClientSecret: true } : {}),
      };
      return adminApi.updateAdminOidcSettings(input);
    },
    onSuccess: (nextPayload) => {
      queryClient.setQueryData(["admin-oidc-settings"], nextPayload);
      setEditor(toEditor(nextPayload));
      setNotice("OIDC 提供方配置已保存。");
    },
  });

  const resetMutation = useMutation({
    mutationFn: () => adminApi.resetAdminOidcSettings(payload?.revision ?? 0),
    onSuccess: (nextPayload) => {
      queryClient.setQueryData(["admin-oidc-settings"], nextPayload);
      setEditor(toEditor(nextPayload));
      setNotice("已恢复为环境变量配置。");
    },
  });

  if (settingsQuery.error)
    return <Alert tone="danger">{getErrorMessage(settingsQuery.error)}</Alert>;
  if (settingsQuery.isLoading || !payload || !editor) {
    return (
      <div className="flex min-h-[320px] items-center justify-center gap-3 text-sm text-muted-foreground">
        <Spinner />
        正在加载 OIDC 配置…
      </div>
    );
  }

  const status = payload.status;
  const secretPlaceholder = editor.clearClientSecret
    ? "保存后将清除数据库密钥，并回退到环境变量 OIDC_CLIENT_SECRET"
    : payload.settings.clientSecretConfigured
      ? "已配置，留空保持不变"
      : "尚未配置，请输入 Client Secret";

  return (
    <div className="space-y-6">
      <PageHeader
        title="OIDC 登录"
        description="配置管理员登录使用的 OIDC 提供方。保存后立即生效，无需重启服务。"
        actions={
          <>
            <Button
              ref={resetButtonRef}
              variant="outline"
              onClick={() => {
                resetMutation.reset();
                setShowResetConfirm(true);
              }}
              disabled={
                resetMutation.isPending || saveMutation.isPending || payload.source !== "database"
              }
            >
              {resetMutation.isPending ? <Spinner /> : <RotateCcw className="size-4" />}
              恢复环境变量配置
            </Button>
            <Button
              onClick={() => saveMutation.mutate(editor)}
              disabled={saveMutation.isPending || resetMutation.isPending}
            >
              {saveMutation.isPending ? <Spinner /> : <Save className="size-4" />}
              {saveMutation.isPending ? "保存中…" : "保存设置"}
            </Button>
          </>
        }
      />

      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {saveMutation.error ? <Alert tone="danger">{describeError(saveMutation.error)}</Alert> : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4" />
            当前状态
          </CardTitle>
          <CardDescription>
            只有必需项全部有效时 OIDC 才会启用；否则登录页保留邮箱验证码回退。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={status.configured ? "success" : "warning"}>
              {status.configured ? "OIDC 已启用" : "OIDC 未配置完整"}
            </Badge>
            <Badge tone="outline">
              {payload.source === "database" ? "数据库配置" : "环境变量"}
            </Badge>
            <Badge tone="muted">修订号 {payload.revision}</Badge>
            <span className="text-xs text-muted-foreground">
              更新于 {formatDateTime(payload.updatedAt)}
            </span>
          </div>
          {status.missing.length > 0 ? (
            <Alert tone="warning">缺少：{labelList(status.missing)}</Alert>
          ) : null}
          {status.invalid.length > 0 ? (
            <Alert tone="danger">无效：{labelList(status.invalid)}</Alert>
          ) : null}
          <Alert tone="warning">
            首次 OIDC 登录创建绑定后，未绑定 OIDC 的旧邮箱验证码会话会失去管理员权限；请先完成一次
            OIDC 登录，再清理旧会话。
          </Alert>
          <p className="text-sm leading-6 text-muted-foreground">
            管理员邮箱固定为{" "}
            <code className="rounded bg-muted px-1.5 py-0.5">{payload.settings.adminEmail}</code>
            ，由服务端 <code className="rounded bg-muted px-1.5 py-0.5">ADMIN_EMAIL</code>{" "}
            决定。首次 OIDC 登录必须使用该邮箱。
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>身份提供方</CardTitle>
          <CardDescription>
            填写 Issuer、Client ID 和 Client Secret；回调地址用于在提供方注册。授权、Token 与 JWKS
            端点通过{" "}
            <code className="rounded bg-muted px-1 py-0.5">/.well-known/openid-configuration</code>{" "}
            自动发现。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5 lg:grid-cols-2">
          <div>
            <FieldLabel>显示名称</FieldLabel>
            <Input
              value={editor.providerName}
              onChange={(event) =>
                setEditor((current) =>
                  current ? { ...current, providerName: event.target.value } : current
                )
              }
              placeholder="Authelia"
            />
          </div>
          <div>
            <FieldLabel>Issuer URL</FieldLabel>
            <Input
              value={editor.issuer}
              onChange={(event) =>
                setEditor((current) =>
                  current ? { ...current, issuer: event.target.value } : current
                )
              }
              placeholder="https://auth.example.com"
            />
            <p className="mt-2 text-xs leading-5 text-muted-foreground">
              标准 OIDC 提供方（Authelia、Keycloak、Authentik 等）只需填写 issuer。
            </p>
          </div>
          <div>
            <FieldLabel>Client ID</FieldLabel>
            <Input
              value={editor.clientId}
              onChange={(event) =>
                setEditor((current) =>
                  current ? { ...current, clientId: event.target.value } : current
                )
              }
              placeholder="blog"
            />
          </div>
          <div>
            <FieldLabel>回调地址（Redirect URI）</FieldLabel>
            <div className="flex gap-2">
              <Input
                value={editor.redirectUri}
                onChange={(event) => {
                  setRedirectCopied(false);
                  setEditor((current) =>
                    current ? { ...current, redirectUri: event.target.value } : current
                  );
                }}
                placeholder={defaultRedirectUri()}
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="复制回调地址"
                onClick={() => void copyRedirectUri()}
              >
                <Copy className="size-4" />
              </Button>
            </div>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">
              {redirectCopied
                ? "已复制。"
                : "需与提供方注册值逐字一致；默认按当前 Console origin 生成。"}
            </p>
          </div>
          <div>
            <FieldLabel>Client Secret</FieldLabel>
            <Input
              type="password"
              value={editor.clientSecret}
              onChange={(event) =>
                setEditor((current) =>
                  current ? { ...current, clientSecret: event.target.value } : current
                )
              }
              disabled={editor.clearClientSecret}
              placeholder={secretPlaceholder}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 lg:col-span-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge tone={payload.settings.clientSecretConfigured ? "outline" : "warning"}>
                {payload.settings.clientSecretSource === "database"
                  ? "数据库密钥"
                  : payload.settings.clientSecretSource === "environment"
                    ? "环境变量密钥"
                    : "未配置"}
              </Badge>
              <span>
                留空保持不变；清除后回退到环境变量 OIDC_CLIENT_SECRET，未配置时 OIDC 将关闭。
              </span>
            </div>
            {payload.settings.clientSecretStored ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  setEditor((current) =>
                    current
                      ? { ...current, clearClientSecret: !current.clearClientSecret }
                      : current
                  )
                }
                className="h-auto px-0 text-xs"
              >
                {editor.clearClientSecret ? "取消清除" : "清除数据库密钥"}
              </Button>
            ) : null}
          </div>
          <Disclosure
            className="rounded-2xl border border-border/54 bg-muted/16 p-4 lg:col-span-2"
            summary={<span className="font-medium">高级：Scopes、门户 URL</span>}
          >
            <div className="grid gap-5 lg:grid-cols-2">
              <div>
                <FieldLabel>Scopes</FieldLabel>
                <Input
                  value={editor.scopes}
                  onChange={(event) =>
                    setEditor((current) =>
                      current ? { ...current, scopes: event.target.value } : current
                    )
                  }
                  placeholder="openid profile email"
                />
              </div>
              <div>
                <FieldLabel>门户 URL（可选）</FieldLabel>
                <Input
                  value={editor.portalUrl}
                  onChange={(event) =>
                    setEditor((current) =>
                      current ? { ...current, portalUrl: event.target.value } : current
                    )
                  }
                  placeholder="https://auth.example.com"
                />
                <p className="mt-2 text-xs leading-5 text-muted-foreground">
                  留空时使用 Issuer URL；仅影响登出提示中的门户链接。
                </p>
              </div>
            </div>
          </Disclosure>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={showResetConfirm}
        onOpenChange={setShowResetConfirm}
        destructive
        title="恢复环境变量配置"
        description="这会删除数据库中的 OIDC 配置。若环境变量不完整，OIDC 将关闭，邮箱验证码回退可用。"
        error={resetMutation.error ? describeError(resetMutation.error) : undefined}
        confirmLabel="确认恢复"
        confirmPending={resetMutation.isPending}
        confirmPendingLabel="正在恢复"
        returnFocusRef={resetButtonRef}
        onConfirm={async () => {
          await resetMutation.mutateAsync();
        }}
      />
    </div>
  );
}
