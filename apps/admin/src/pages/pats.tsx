import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { PersonalAccessTokenListRow, PersonalAccessTokenScope } from "@/lib/admin-api-client";
import { adminApi } from "@/lib/admin-api-client";
import {
  isPatScopeRequiredBy,
  missingPatScopePrerequisites,
  patScopePrerequisiteClosure,
} from "@/lib/pat-scope-rules";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldLabel,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui";
import { formatDateTime, getErrorMessage, PageHeader } from "~/pages/helpers";

const SCOPE_OPTIONS: Array<{
  value: PersonalAccessTokenScope;
  label: string;
  description: string;
}> = [
  {
    value: "content.read_public",
    label: "读取公开内容",
    description: "公开内容、标签、媒体与 Playbook 公开投影",
  },
  {
    value: "content.read_private",
    label: "读取非公开内容",
    description: "草稿、未发布与已归档内容，含 Playbook 非公开投影；需要读取公开内容作为前置",
  },
  {
    value: "content.write",
    label: "创建与修改草稿",
    description: "文章、项目、Memo 与 Playbook 草稿；需要读取非公开内容作为前置",
  },
  {
    value: "content.publish",
    label: "发布与归档",
    description: "发布、取消发布、归档与恢复内容；需要读取非公开内容作为前置",
  },
  {
    value: "content.history",
    label: "读取修订历史",
    description: "读取修订历史正文，含草稿、已归档内容与 Playbook 对象；需要读取非公开内容作为前置",
  },
  { value: "comment.create", label: "创建评论", description: "创建调用者本人的评论" },
  { value: "comment.moderate", label: "审核评论", description: "编辑、审核与归档评论" },
  {
    value: "config.read",
    label: "读取配置",
    description: "站点功能、搜索、配额与 LLM 配置（密钥脱敏）",
  },
  {
    value: "config.write",
    label: "修改配置",
    description: "更新站点功能、搜索、配额、LLM 与标签分组",
  },
  { value: "media.upload", label: "上传媒体", description: "上传新的图片资源" },
  { value: "ai.invoke", label: "调用 AI", description: "问答、摘要、翻译、改写与标签建议" },
];

const DEFAULT_SCOPES: PersonalAccessTokenScope[] = ["content.read_public"];

function scopeLabel(scope: string): string {
  return SCOPE_OPTIONS.find((option) => option.value === scope)?.label ?? scope;
}

export function PatsPage() {
  const queryClient = useQueryClient();
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTokenId, setEditingTokenId] = useState<string | null>(null);
  const [scopes, setScopes] = useState<PersonalAccessTokenScope[]>(DEFAULT_SCOPES);
  const [label, setLabel] = useState("");
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<string | null>(null);
  const missingScopes = missingPatScopePrerequisites(scopes);

  const patsQuery = useQuery({
    queryKey: ["admin-pats", includeRevoked],
    queryFn: () => adminApi.listPersonalAccessTokens(includeRevoked),
  });

  const createMutation = useMutation({
    mutationFn: () => adminApi.createPersonalAccessToken(label.trim() || undefined, scopes),
    onSuccess: (data) => {
      setIssuedToken(data.token);
      setDialogOpen(false);
      setEditingTokenId(null);
      setLabel("");
      setScopes(DEFAULT_SCOPES);
      setNotice("访问令牌已生成。\n请立刻复制并妥善保管。\n它不会再次完整显示。");
      queryClient.invalidateQueries({ queryKey: ["admin-pats"] });
    },
  });

  const updateMutation = useMutation({
    mutationFn: () => {
      if (!editingTokenId) throw new Error("缺少令牌 ID");
      return adminApi.updatePersonalAccessToken(editingTokenId, label.trim(), scopes);
    },
    onSuccess: () => {
      setDialogOpen(false);
      setEditingTokenId(null);
      setLabel("");
      setScopes(DEFAULT_SCOPES);
      setNotice("访问令牌权限已更新。");
      queryClient.invalidateQueries({ queryKey: ["admin-pats"] });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: adminApi.revokePersonalAccessToken,
    onSuccess: () => {
      setNotice("访问令牌已撤销。");
      queryClient.invalidateQueries({ queryKey: ["admin-pats"] });
    },
  });

  async function handleRevoke(tokenId: string) {
    await revokeMutation.mutateAsync(tokenId);
  }

  function openCreateDialog() {
    setEditingTokenId(null);
    setLabel("");
    setScopes(DEFAULT_SCOPES);
    setDialogOpen(true);
  }

  function openEditDialog(token: PersonalAccessTokenListRow["token"]) {
    setEditingTokenId(token.id);
    setLabel(token.label ?? "");
    setScopes(token.scopes);
    setDialogOpen(true);
  }

  function openRevokeDialog(tokenId: string) {
    revokeMutation.reset();
    setRevokeTarget(tokenId);
  }

  function handleSave() {
    if (editingTokenId) {
      updateMutation.mutate();
      return;
    }
    createMutation.mutate();
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="个人访问令牌"
        description="为当前管理员生成、编辑权限和撤销 PAT。"
        actions={
          <div className="grid w-full gap-2 sm:flex sm:w-auto">
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              onClick={() => setIncludeRevoked((current) => !current)}
            >
              {includeRevoked ? "隐藏已撤销" : "显示已撤销"}
            </Button>
            <Button className="w-full sm:w-auto" onClick={openCreateDialog}>
              新建访问令牌
            </Button>
          </div>
        }
      />

      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {patsQuery.error ? <Alert tone="danger">{getErrorMessage(patsQuery.error)}</Alert> : null}
      {createMutation.error ? (
        <Alert tone="danger">{getErrorMessage(createMutation.error)}</Alert>
      ) : null}
      {updateMutation.error ? (
        <Alert tone="danger">{getErrorMessage(updateMutation.error)}</Alert>
      ) : null}

      {issuedToken ? (
        <Card>
          <CardHeader>
            <CardTitle>访问令牌已生成</CardTitle>
            <CardDescription>只展示这一次，复制后点下面按钮确认。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Input readOnly value={issuedToken} />
            <Button onClick={() => setIssuedToken(null)}>我已妥善保存</Button>
          </CardContent>
        </Card>
      ) : null}

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditingTokenId(null);
        }}
      >
        <DialogContent className="flex max-h-[min(88vh,760px)] min-h-0 flex-col md:w-[min(calc(100vw-3rem),48rem)] lg:w-[min(calc(100vw-4rem),52rem)]">
          <DialogHeader className="shrink-0">
            <DialogTitle className="pr-8 text-xl font-semibold">
              {editingTokenId ? "编辑访问令牌权限" : "创建新的访问令牌"}
            </DialogTitle>
            <CardDescription>
              {editingTokenId
                ? "修改标签或权限范围；令牌本身不变。"
                : "标签只是为了区分用途，不会影响权限。"}
            </CardDescription>
          </DialogHeader>
          <CardContent className="min-h-0 flex-1 space-y-4 overflow-y-auto admin-scrollbar">
            <div>
              <FieldLabel>标签（可选）</FieldLabel>
              <Input
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="例如：CI、脚本、调试"
              />
            </div>
            <div className="space-y-2">
              <FieldLabel>权限范围</FieldLabel>
              <p className="text-xs text-muted-foreground">
                默认只读；写、发布、配置与 AI 能力需要逐项勾选，编辑类能力会自动补齐前置权限。MCP
                工具列表会按这些范围过滤。
              </p>
              {missingScopes.length > 0 ? (
                <Alert tone="warning">
                  当前令牌缺少前置权限：{missingScopes.map(scopeLabel).join("、")}
                  。请补齐后再保存。
                </Alert>
              ) : null}
              <div className="grid gap-2 md:grid-cols-2">
                {SCOPE_OPTIONS.map((option) => {
                  const lockedByDependent =
                    scopes.includes(option.value) &&
                    scopes.some(
                      (selected) =>
                        selected !== option.value && isPatScopeRequiredBy(option.value, selected)
                    );
                  return (
                    <div
                      key={option.value}
                      className="flex items-start gap-3 rounded-md border border-border/64 px-3 py-2"
                    >
                      <div className="flex h-[38px] shrink-0 items-center">
                        <Checkbox
                          checked={scopes.includes(option.value)}
                          disabled={lockedByDependent}
                          onCheckedChange={(checked) =>
                            setScopes((current) => {
                              if (checked) {
                                const selected = new Set<string>([
                                  ...current,
                                  option.value,
                                  ...patScopePrerequisiteClosure(option.value),
                                ]);
                                return SCOPE_OPTIONS.map((entry) => entry.value).filter((value) =>
                                  selected.has(value)
                                );
                              }
                              const remaining = new Set<string>(current);
                              remaining.delete(option.value);
                              return SCOPE_OPTIONS.map((entry) => entry.value).filter((value) =>
                                remaining.has(value)
                              );
                            })
                          }
                          aria-label={option.label}
                        />
                      </div>
                      <span className="min-w-0 flex-1 space-y-0.5 text-sm">
                        <span className="block truncate font-medium">{option.label}</span>
                        <span className="block text-xs text-muted-foreground">
                          {option.description}
                          {lockedByDependent ? "（被其他已选权限依赖）" : ""}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </CardContent>
          <DialogFooter className="shrink-0 border-t border-border/60">
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              取消
            </Button>
            <Button
              onClick={handleSave}
              disabled={
                createMutation.isPending || updateMutation.isPending || missingScopes.length > 0
              }
            >
              {editingTokenId ? "保存权限" : "生成访问令牌"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Card>
        <CardHeader>
          <CardTitle>当前令牌</CardTitle>
          <CardDescription>默认只显示未撤销令牌。</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="hidden overflow-x-auto admin-scrollbar p-6 md:block lg:p-5">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>标签</TableHead>
                  <TableHead>用户</TableHead>
                  <TableHead>范围</TableHead>
                  <TableHead>创建时间</TableHead>
                  <TableHead>最近使用</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(patsQuery.data ?? []).map((row) => {
                  const missing = missingPatScopePrerequisites(row.token.scopes);
                  return (
                    <TableRow key={row.token.id}>
                      <TableCell>{row.token.label || "（未命名）"}</TableCell>
                      <TableCell>
                        <div className="font-medium">{row.user.name || row.user.email}</div>
                        <div className="text-xs text-muted-foreground">{row.user.email}</div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {row.token.scopes.length ? (
                            row.token.scopes.map((scope) => (
                              <Badge key={scope} tone="muted">
                                {SCOPE_OPTIONS.find((option) => option.value === scope)?.label ??
                                  scope}
                              </Badge>
                            ))
                          ) : (
                            <span className="text-xs text-muted-foreground">无</span>
                          )}
                        </div>
                        {missing.length > 0 ? (
                          <div className="mt-1 text-xs text-warning">
                            缺少前置：{missing.map(scopeLabel).join("、")}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDateTime(row.token.createdAt)}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDateTime(row.token.lastUsedAt)}
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-2">
                          {row.token.revokedAt ? (
                            <span className="text-xs text-muted-foreground">已撤销</span>
                          ) : (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openEditDialog(row.token)}
                              >
                                编辑权限
                              </Button>
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => openRevokeDialog(row.token.id)}
                              >
                                撤销
                              </Button>
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <div className="space-y-3 p-4 md:hidden">
            {(patsQuery.data ?? []).map((row) => {
              const missing = missingPatScopePrerequisites(row.token.scopes);
              return (
                <div
                  key={row.token.id}
                  className="rounded-2xl border border-border/58 bg-card/72 p-4"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">
                      {row.token.label || "（未命名）"}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-muted-foreground">
                      {row.user.name || row.user.email}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{row.user.email}</div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1">
                    {row.token.scopes.length ? (
                      row.token.scopes.map((scope) => (
                        <Badge key={scope} tone="muted">
                          {SCOPE_OPTIONS.find((option) => option.value === scope)?.label ?? scope}
                        </Badge>
                      ))
                    ) : (
                      <span className="text-xs text-muted-foreground">无</span>
                    )}
                  </div>
                  {missing.length > 0 ? (
                    <div className="mt-1 text-xs text-warning">
                      缺少前置：{missing.map(scopeLabel).join("、")}
                    </div>
                  ) : null}
                  <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                    <div>
                      <dt className="text-muted-foreground">创建时间</dt>
                      <dd className="mt-0.5">{formatDateTime(row.token.createdAt)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">最近使用</dt>
                      <dd className="mt-0.5">{formatDateTime(row.token.lastUsedAt)}</dd>
                    </div>
                  </dl>
                  <div className="mt-4 flex justify-end gap-2">
                    {row.token.revokedAt ? (
                      <span className="text-xs text-muted-foreground">已撤销</span>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openEditDialog(row.token)}
                        >
                          编辑权限
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => openRevokeDialog(row.token.id)}
                        >
                          撤销
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>
      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        destructive
        title="撤销访问令牌"
        description="此令牌会立即失效，依赖它的脚本或服务将无法继续访问。"
        error={revokeMutation.error ? getErrorMessage(revokeMutation.error) : undefined}
        confirmLabel="撤销令牌"
        confirmPending={revokeMutation.isPending}
        confirmPendingLabel="正在撤销"
        onConfirm={async () => {
          if (!revokeTarget) return;
          await handleRevoke(revokeTarget);
        }}
      />
    </div>
  );
}
