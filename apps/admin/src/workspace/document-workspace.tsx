import { Save } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { AdminToastViewport } from "~/components/admin-toast";
import { useAppShellWorkspaceLayout } from "~/components/app-shell";
import { Badge, Button, ConfirmDialog, Spinner, Tabs, TabsContent } from "~/components/ui";
import { EditorTabStrip } from "~/editor/editor-tab-strip";
import { PageHeader } from "~/pages/helpers";
import type { DocumentSession, WorkspaceAdapter, WorkspaceTab } from "./document-types";

export type DocumentWorkspaceTabHeader = {
  title: string;
  subtitle?: ReactNode;
  modeBar?: ReactNode;
};

export type DocumentWorkspaceProps<T extends WorkspaceTab> = {
  title: string;
  description?: string;
  actions?: ReactNode;
  banner?: ReactNode;
  session: DocumentSession<T>;
  adapter: WorkspaceAdapter<T>;
  savePending?: boolean;
  saveLabel?: string;
  saveTestId?: string;
  renderHeader: (document: T) => DocumentWorkspaceTabHeader;
  renderEditor: (document: T) => ReactNode;
  renderEmpty: () => ReactNode;
  aside?: ReactNode;
  testIds?: {
    surface?: string;
    documentTitle?: string;
    documentSubtitle?: string;
    status?: string;
  };
};

export function DocumentWorkspace<T extends WorkspaceTab>({
  title,
  description,
  actions,
  banner,
  session,
  adapter,
  savePending,
  saveLabel,
  saveTestId,
  renderHeader,
  renderEditor,
  renderEmpty,
  aside,
  testIds,
}: DocumentWorkspaceProps<T>) {
  useAppShellWorkspaceLayout();
  const active = session.active;
  const header = active ? renderHeader(active) : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-6">
      <AdminToastViewport />
      <PageHeader
        title={title}
        description={description}
        actions={
          <>
            {actions}
            <Button
              onClick={() => {
                if (active) void adapter.save(active);
              }}
              disabled={!active || Boolean(savePending)}
              data-testid={saveTestId ?? "workspace-save"}
            >
              {savePending ? <Spinner /> : <Save className="size-4" />}
              {saveLabel ?? "保存"}
            </Button>
          </>
        }
      />
      {banner}
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-4",
          aside
            ? "overflow-y-auto xl:grid xl:grid-cols-[minmax(0,1fr)_22rem] xl:overflow-hidden"
            : undefined
        )}
      >
        <Tabs
          value={active?.id ?? "__empty__"}
          activationMode="manual"
          onValueChange={(value) => {
            if (value !== "__empty__") session.activate(value);
          }}
          className={cn(
            "flex min-w-0 flex-col overflow-hidden rounded-3xl border border-border/58 bg-card/80 shadow-xl shadow-shadow-soft",
            aside ? "min-h-[30rem] xl:min-h-0" : "min-h-0 flex-1"
          )}
        >
          {session.documents.length > 0 ? (
            <EditorTabStrip
              tabs={session.documents.map((document) => ({
                id: document.id,
                label: document.label,
                dirty: document.dirty,
                temporary: document.temporary,
              }))}
              activeTabId={active?.id ?? null}
              onActivate={session.activate}
              onClose={session.requestClose}
            />
          ) : null}
          <TabsContent value={active?.id ?? "__empty__"} forceMount asChild>
            <section
              className="min-h-0 flex-1 p-0"
              data-testid={testIds?.surface ?? "workspace-surface"}
            >
              {active && header ? (
                <div className="flex h-full min-h-0 flex-col">
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border/58 px-4 py-4">
                    <div className="min-w-0">
                      <div
                        className="truncate text-base font-semibold"
                        data-testid={testIds?.documentTitle ?? "workspace-document-title"}
                      >
                        {header.title}
                      </div>
                      {header.subtitle ? (
                        <div
                          className="mt-0.5 min-w-0 truncate text-sm text-muted-foreground"
                          data-testid={testIds?.documentSubtitle ?? "workspace-document-subtitle"}
                        >
                          {header.subtitle}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-muted/36 p-1 shadow-inner shadow-shadow-inset">
                      {header.modeBar}
                      <Badge
                        tone={active.dirty ? "warning" : "muted"}
                        data-testid={testIds?.status ?? "workspace-status-badge"}
                      >
                        {active.dirty ? "未保存" : "已保存"}
                      </Badge>
                    </div>
                  </div>
                  <div
                    className="min-h-0 flex-1"
                    inert={savePending ? true : undefined}
                    aria-busy={savePending || undefined}
                  >
                    {renderEditor(active)}
                  </div>
                </div>
              ) : (
                <div className="p-4 lg:p-6">{renderEmpty()}</div>
              )}
            </section>
          </TabsContent>
        </Tabs>
        {aside ? (
          <aside className="min-w-0 space-y-3 xl:min-h-0 xl:overflow-y-auto">{aside}</aside>
        ) : null}
      </div>
      <ConfirmDialog
        open={session.closeTarget !== null}
        onOpenChange={(open) => {
          if (!open) session.cancelClose();
        }}
        destructive
        title="关闭未保存标签"
        description="此标签包含未保存内容，关闭后这些更改会丢失。"
        confirmLabel="仍然关闭"
        onConfirm={session.confirmClose}
      />
    </div>
  );
}
