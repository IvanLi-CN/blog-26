import { useQuery, useQueryClient } from "@tanstack/react-query";

import {
  ArrowRightLeft,
  Code2,
  Columns2,
  Copy,
  Eye,
  History,
  ImagePlus,
  Info,
  PenLine,
  Plus,
  RefreshCcw,
  Send,
  Trash2,
} from "lucide-react";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AdminApiError,
  adminApi,
  type FileItem,
  type PlaybookCreateRequest,
  type PlaybookMergeChoice,
  type PlaybookMergeConflict,
  type PlaybookObjectDetail,
  type PlaybookObjectKind,
  type PlaybookObjectSummary,
  type PlaybookPreviewView,
  type PlaybookPublishResult,
  type PlaybookResourceView,
  type PlaybookSourceProgress,
  type PlaybookStatusResult,
} from "@/lib/admin-api-client";
import { parseFrontmatterDocument, updateDocumentBody } from "@/lib/frontmatter-document";
import { detectWysiwygSupport, spliceMarkdownBlocks } from "@/lib/playbook/wysiwyg";
import { showAdminToast } from "~/components/admin-toast";
import { useAppShellSidebar } from "~/components/app-shell";
import { ContentTextDiff } from "~/components/content-text-diff";
import { EditorFileBrowser, type TreeSelection } from "~/components/editor-file-browser";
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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Disclosure,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  FieldLabel,
  Input,
  Select,
  Skeleton,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "~/components/ui";
import { UniversalEditor } from "~/editor/universal-editor";
import { formatDateTime, getErrorMessage } from "~/pages/helpers";
import { prepareDocumentWrite } from "~/workspace/document-save";
import type { WorkspaceTab } from "~/workspace/document-types";
import { DocumentWorkspace } from "~/workspace/document-workspace";
import { useDocumentSession } from "~/workspace/use-document-session";
import { useDocumentUrlSync } from "~/workspace/use-document-url";

import { PlaybookProjectRecordPanel } from "./playbook-record-panel";

const KIND_ORDER: PlaybookObjectKind[] = ["topic", "project", "policy"];

export const PLAYBOOK_KIND_LABELS: Record<PlaybookObjectKind, string> = {
  topic: "主题",
  project: "项目实践",
  policy: "规则",
};

const OPERATION_LABELS: Record<string, string> = {
  create: "新建",
  update: "修改",
  delete: "删除",
  move: "移动",
};

const DRAFT_STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  pushed: "已推送",
  adopted: "已采用",
  conflict: "冲突",
  "upstream-failed": "上游失败",
  superseded: "已失效",
  deleted: "已删除",
};

const BATCH_STATUS_LABELS: Record<string, string> = {
  publishing: "发布中",
  published: "已发布",
  invalid: "无效",
  conflict: "冲突",
  failed: "失败",
};

const ITEM_STATUS_LABELS: Record<string, string> = {
  pushed: "已推送",
  unchanged: "无变化",
  invalid: "无效",
  conflict: "冲突",
  failed: "失败",
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
  create: "新建",
  update: "修改",
  delete: "删除",
  move: "移动",
  publish: "发布",
  check: "检查",
};

const AUDIT_RESULT_LABELS: Record<string, string> = {
  success: "成功",
  failure: "失败",
  failed: "失败",
  conflict: "冲突",
};

const DRAFT_SOURCE_LABELS: Record<string, string> = {
  admin: "管理员",
  mcp: "Agent",
};

export type PlaybookPreviewMode = "public" | "full" | "draft";

export type PlaybookTab = WorkspaceTab & {
  key: string;
  kind: PlaybookObjectKind;
  slug: string;
  content: string;
  /** Source content of the last load/save, used for block-level splice. */
  baseContent: string;
  contentKind: "markdown";
  mode: "wysiwyg" | "source" | "compare";
};

export type PlaybookTabUpload = (
  tab: PlaybookTab,
  path: string,
  body: Blob,
  contentType: string
) => Promise<{ runtimeUrl?: string }>;

function kindLabel(kind: string) {
  return PLAYBOOK_KIND_LABELS[kind as PlaybookObjectKind] ?? kind;
}

function shortIdentity(value: string | null | undefined) {
  if (!value) return "—";
  return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
}

function visibilityTone(visibility: string) {
  if (visibility === "public") return "success" as const;
  if (visibility === "private") return "warning" as const;
  return "outline" as const;
}

function visibilityLabel(visibility: string) {
  if (visibility === "public") return "公开";
  if (visibility === "private") return "私有";
  return "未知";
}

function statusLabel(labels: Record<string, string>, value: string) {
  return labels[value] ?? value;
}

const PLAYBOOK_UNCONFIGURED_MESSAGE =
  "尚未配置 Style Playbook 源库凭据（STYLE_PLAYBOOK_GITHUB_TOKEN），访问上游源库的操作暂不可用。";

function getPlaybookErrorMessage(error: unknown) {
  if (error instanceof AdminApiError && error.code === "unconfigured") {
    return PLAYBOOK_UNCONFIGURED_MESSAGE;
  }
  return getErrorMessage(error);
}

function formatPlaybookSourceError(message: string) {
  return message.includes("STYLE_PLAYBOOK_GITHUB_TOKEN") ? PLAYBOOK_UNCONFIGURED_MESSAGE : message;
}

function splitList(value: string) {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function parseSelectedKey(key: string): { kind: PlaybookObjectKind; slug: string } | null {
  const index = key.indexOf(":");
  if (index <= 0) return null;
  const kind = key.slice(0, index);
  if (!KIND_ORDER.includes(kind as PlaybookObjectKind)) return null;
  return { kind: kind as PlaybookObjectKind, slug: key.slice(index + 1) };
}

type ResourceEditorTarget = {
  object: PlaybookObjectSummary;
  resource: PlaybookResourceView | null;
  isNew: boolean;
  prefix?: string;
};

type VirtualEntry = {
  object: PlaybookObjectSummary;
  resource: PlaybookResourceView | null;
  isMain: boolean;
};

function baseName(path: string) {
  return path.split("/").filter(Boolean).pop() ?? path;
}

function groupLabel(kind: PlaybookObjectKind) {
  return PLAYBOOK_KIND_LABELS[kind] ?? kind;
}

function objectBasePath(object: PlaybookObjectSummary) {
  return `${groupLabel(object.kind)}/${object.slug}`;
}

function _isTextResource(mime: string, path: string) {
  return (
    mime.startsWith("text/") ||
    /\.(md|markdown|txt|json|ya?ml|toml|css|js|ts|tsx|jsx|html?)$/i.test(path)
  );
}

type ResourceFolderNode = {
  name: string;
  path: string;
  folders: Map<string, ResourceFolderNode>;
  files: PlaybookResourceView[];
};

function buildResourceTree(resources: PlaybookResourceView[]): ResourceFolderNode {
  const root: ResourceFolderNode = { name: "", path: "", folders: new Map(), files: [] };
  for (const resource of resources) {
    const parts = resource.relativePath.split("/").filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) continue;
    let node = root;
    for (const part of parts) {
      let next = node.folders.get(part);
      if (!next) {
        next = { name: part, path: `${node.path}/${part}`, folders: new Map(), files: [] };
        node.folders.set(part, next);
      }
      node = next;
    }
    node.files.push(resource);
  }
  return root;
}

function buildObjectDirectory(
  object: PlaybookObjectSummary,
  resources: PlaybookResourceView[],
  entryMap: Map<string, VirtualEntry>
) {
  const base = objectBasePath(object);
  const mainPath = `${base}/${baseName(object.path)}`;
  const directories: Record<string, FileItem[]> = {
    [base]: [
      {
        name: baseName(object.path),
        path: mainPath,
        type: "file",
        contentKind: "markdown",
      },
    ],
  };
  entryMap.set(mainPath, { object, resource: null, isMain: true });
  const root = buildResourceTree(resources);

  const addFolder = (parentPath: string, folder: ResourceFolderNode) => {
    for (const child of [...folder.folders.values()].sort((left, right) =>
      left.name.localeCompare(right.name)
    )) {
      const childPath = `${parentPath}/${child.name}`;
      directories[childPath] = [];
      directories[parentPath].push({
        name: child.name,
        path: childPath,
        type: "directory",
        count: child.folders.size + child.files.length,
      });
      addFolder(childPath, child);
    }
    for (const file of [...folder.files].sort((left, right) =>
      left.relativePath.localeCompare(right.relativePath)
    )) {
      const path = `${base}/${file.relativePath}`;
      directories[parentPath].push({
        name: baseName(file.relativePath),
        path,
        type: "file",
        size: file.size,
        contentKind: file.text === null ? "unsupported" : "markdown",
      });
      entryMap.set(path, { object, resource: file, isMain: false });
    }
  };
  addFolder(base, root);
  return directories;
}

function PlaybookResourceDialog({
  target,
  onClose,
  onChanged,
}: {
  target: ResourceEditorTarget | null;
  onClose: () => void;
  onChanged?: (object: PlaybookObjectSummary) => void;
}) {
  const queryClient = useQueryClient();
  const [path, setPath] = useState("");
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setPath(target.resource?.relativePath ?? (target.prefix ? `${target.prefix}/` : ""));
    setText(target.resource?.text ?? "");
    setDeleteOpen(false);
    setDeleteError(null);
  }, [target]);

  if (!target) return null;
  const binary = target.resource !== null && target.resource.text === null;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["playbook-authoring"] });
    onChanged?.(target.object);
  };

  const save = async () => {
    if (!path.trim()) {
      showAdminToast("danger", "请填写文件路径");
      return;
    }
    setPending(true);
    try {
      await adminApi.writePlaybookResource(target.object.kind, target.object.slug, {
        path: path.trim(),
        ...(binary ? {} : { text }),
        baseHash: target.object.baseHash,
        baseCommit: target.object.baseCommit,
      });
      refresh();
      showAdminToast("success", "文件已写入草稿");
      onClose();
    } catch (error) {
      showAdminToast("danger", getErrorMessage(error));
    } finally {
      setPending(false);
    }
  };

  const remove = async () => {
    if (!target.resource) return;
    setDeleteError(null);
    setPending(true);
    try {
      await adminApi.deletePlaybookResource(target.object.kind, target.object.slug, {
        path: target.resource.relativePath,
        baseHash: target.object.baseHash,
        baseCommit: target.object.baseCommit,
      });
      refresh();
      showAdminToast("success", "文件已从草稿移除");
      setDeleteOpen(false);
      onClose();
    } catch (error) {
      setDeleteError(getErrorMessage(error));
      throw error;
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{target.isNew ? "新建文件" : "资源文件"}</DialogTitle>
            <DialogDescription>
              {target.object.key} · 文件会写入该对象的目录，随草稿一起发布。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 px-6 pb-6">
            <div className="space-y-1">
              <FieldLabel>相对路径</FieldLabel>
              <Input
                value={path}
                readOnly={!target.isNew}
                placeholder="assets/example.md"
                aria-label="资源文件相对路径"
                onChange={(event) => setPath(event.target.value)}
              />
            </div>
            {binary ? (
              <Alert>
                二进制文件，暂不支持在浏览器内编辑。
                {target.resource?.base64 ? (
                  <a
                    className="ml-2 underline"
                    href={`data:${target.resource.mime};base64,${target.resource.base64}`}
                    download={baseName(target.resource.relativePath)}
                  >
                    下载
                  </a>
                ) : null}
              </Alert>
            ) : (
              <div className="space-y-1">
                <FieldLabel>内容</FieldLabel>
                <Textarea
                  value={text}
                  rows={12}
                  aria-label="资源文件内容"
                  onChange={(event) => setText(event.target.value)}
                />
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              {!target.isNew ? (
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteOpen(true);
                  }}
                >
                  <Trash2 className="size-4" />
                  删除
                </Button>
              ) : null}
              <Button variant="outline" size="sm" onClick={onClose} disabled={pending}>
                取消
              </Button>
              <Button size="sm" onClick={() => void save()} disabled={pending || binary}>
                {pending ? <Spinner /> : null}
                保存
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="删除文件"
        description={`将从草稿中移除 ${target.resource?.relativePath ?? ""}。`}
        error={deleteError ?? undefined}
        destructive
        confirmLabel="删除"
        confirmPending={pending}
        confirmPendingLabel="删除中..."
        onConfirm={remove}
      />
    </>
  );
}

export function PlaybookTree({
  objects,
  selectedKey,
  onSelect,
  onRefresh,
  resourceRevision,
}: {
  objects: PlaybookObjectSummary[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onRefresh: () => void;
  resourceRevision?: number;
}) {
  const [expandedPaths, setExpandedPaths] = useState<string[]>([]);
  const [loadingPaths, setLoadingPaths] = useState<string[]>([]);
  const [browserPath, setBrowserPath] = useState("");
  const [editor, setEditor] = useState<ResourceEditorTarget | null>(null);
  const [directoryItems, setDirectoryItems] = useState<Record<string, FileItem[]>>({});
  const entryMapRef = useRef<Map<string, VirtualEntry>>(new Map());
  const loadedObjectsRef = useRef<Set<string>>(new Set());

  const rootItems = useMemo<FileItem[]>(
    () =>
      KIND_ORDER.map((kind) => {
        const label = groupLabel(kind);
        const count = objects.filter((object) => object.kind === kind).length;
        return { name: label, path: label, type: "directory", count };
      }),
    [objects]
  );

  const objectByBasePath = useMemo(() => {
    const map = new Map<string, PlaybookObjectSummary>();
    for (const object of objects) map.set(objectBasePath(object), object);
    return map;
  }, [objects]);

  useEffect(() => {
    setDirectoryItems((current) => {
      const next = { ...current };
      for (const kind of KIND_ORDER) {
        const label = groupLabel(kind);
        next[label] = objects
          .filter((object) => object.kind === kind)
          .sort((left, right) => left.slug.localeCompare(right.slug))
          .map((object) => ({
            name: object.slug,
            path: objectBasePath(object),
            type: "directory" as const,
            count: 1,
          }));
      }
      return next;
    });
  }, [objects]);

  const loadObject = useCallback(async (object: PlaybookObjectSummary) => {
    if (loadedObjectsRef.current.has(object.key)) return;
    setLoadingPaths((current) =>
      current.includes(objectBasePath(object)) ? current : [...current, objectBasePath(object)]
    );
    try {
      const data = await adminApi.listPlaybookResources(object.kind, object.slug);
      const built = buildObjectDirectory(object, data.resources, entryMapRef.current);
      setDirectoryItems((current) => {
        const next = { ...current, ...built };
        const base = objectBasePath(object);
        for (const kind of KIND_ORDER) {
          const label = groupLabel(kind);
          next[label] = (next[label] ?? []).map((item) =>
            item.path === base ? { ...item, count: built[base]?.length ?? item.count } : item
          );
        }
        return next;
      });
      loadedObjectsRef.current.add(object.key);
    } catch (error) {
      showAdminToast("danger", getErrorMessage(error));
    } finally {
      setLoadingPaths((current) => current.filter((path) => path !== objectBasePath(object)));
    }
  }, []);

  const reloadObjectResources = useCallback(
    async (object: PlaybookObjectSummary) => {
      loadedObjectsRef.current.delete(object.key);
      await loadObject(object);
    },
    [loadObject]
  );

  const lastResourceRevisionRef = useRef(0);
  useEffect(() => {
    if (resourceRevision === lastResourceRevisionRef.current) return;
    lastResourceRevisionRef.current = resourceRevision ?? 0;
    if (!resourceRevision) return;
    for (const path of expandedPaths) {
      const object = objectByBasePath.get(path);
      if (object) void reloadObjectResources(object);
    }
  }, [expandedPaths, objectByBasePath, reloadObjectResources, resourceRevision]);

  const expandDirectory = (item: FileItem) => {
    const expanded = expandedPaths.includes(item.path);
    setExpandedPaths((current) =>
      current.includes(item.path)
        ? current.filter((path) => path !== item.path)
        : [...current, item.path]
    );
    setBrowserPath(item.path);
    const object = objectByBasePath.get(item.path);
    if (object && !expanded) void loadObject(object);
  };

  const activeObject = objects.find((object) => object.key === selectedKey) ?? null;
  const activeItemPath = activeObject
    ? `${objectBasePath(activeObject)}/${baseName(activeObject.path)}`
    : null;

  const objectForPath = (path: string) => {
    for (const object of objects) {
      const base = objectBasePath(object);
      if (path === base || path.startsWith(`${base}/`)) return object;
    }
    return null;
  };

  const openFile = (item: FileItem) => {
    const entry = entryMapRef.current.get(item.path);
    if (!entry) return;
    setBrowserPath(item.path);
    if (entry.isMain) {
      onSelect(entry.object.key);
      return;
    }
    if (entry.resource) setEditor({ object: entry.object, resource: entry.resource, isNew: false });
  };

  const createFile = (parentPath?: string) => {
    const targetPath = parentPath ?? browserPath;
    const selectedEntry = entryMapRef.current.get(targetPath);
    const directoryPath = selectedEntry ? targetPath.split("/").slice(0, -1).join("/") : targetPath;
    const object = objectForPath(directoryPath) ?? activeObject;
    if (!object) {
      showAdminToast("warning", "请先进入一个对象目录");
      return;
    }
    const base = objectBasePath(object);
    const prefix = directoryPath.startsWith(`${base}/`) ? directoryPath.slice(base.length + 1) : "";
    setEditor({ object, resource: null, isNew: true, prefix });
  };

  const deleteEntries = async (entries: TreeSelection[]) => {
    const targets = entries.map((entry) => entryMapRef.current.get(entry.path));
    if (entries.length === 0) return;
    if (targets.some((entry) => !entry || entry.isMain || !entry.resource)) {
      showAdminToast("warning", "仅支持删除资源文件，对象主文件与目录请在对象信息中处理");
      throw new Error("Unsupported playbook delete target");
    }
    const touched = new Map<string, PlaybookObjectSummary>();
    try {
      for (const entry of targets) {
        if (!entry?.resource) continue;
        await adminApi.deletePlaybookResource(entry.object.kind, entry.object.slug, {
          path: entry.resource.relativePath,
          baseHash: entry.object.baseHash,
          baseCommit: entry.object.baseCommit,
        });
        touched.set(entry.object.key, entry.object);
      }
    } catch (error) {
      showAdminToast("danger", getErrorMessage(error));
      throw error;
    } finally {
      for (const object of touched.values()) {
        await reloadObjectResources(object);
      }
      onRefresh();
    }
  };

  return (
    <>
      <EditorFileBrowser
        title="文件浏览器"
        description="浏览 Playbook 源库，打开对象文件。"
        selectedSource="local"
        browserPath={browserPath}
        onNavigateUp={() => {
          const parent = browserPath.split("/").slice(0, -1).join("/");
          setBrowserPath(parent);
        }}
        onRefresh={() => {
          loadedObjectsRef.current.clear();
          onRefresh();
          for (const path of expandedPaths) {
            const object = objectByBasePath.get(path);
            if (object) void loadObject(object);
          }
        }}
        sourcesLoading={false}
        treeLoading={false}
        rootItems={rootItems}
        directoryItemsByPath={directoryItems}
        loadingPaths={loadingPaths}
        expandedPaths={expandedPaths}
        selectionOverride={null}
        onSelectionOverrideApplied={() => undefined}
        activeItemPath={activeItemPath}
        activeItemType={activeItemPath ? "file" : null}
        activeItemSource="local"
        editingItem={null}
        onEditingValueChange={() => undefined}
        onEditingCommit={() => undefined}
        onEditingCancel={() => undefined}
        onDirectoryExpand={expandDirectory}
        onFileOpen={openFile}
        onFilePermanentOpen={openFile}
        onCreateFile={createFile}
        onCreateDirectory={() =>
          showAdminToast("warning", "Playbook 目录由文件路径决定，请新建文件")
        }
        onStartRename={() => showAdminToast("warning", "Playbook 对象重命名请在对象信息中移动")}
        onMoveEntries={async () => {
          showAdminToast("warning", "暂不支持在文件浏览器内移动文件");
          return undefined;
        }}
        onCopyEntries={async () => {
          showAdminToast("warning", "暂不支持在文件浏览器内复制文件");
          return undefined;
        }}
        onDeleteEntries={deleteEntries}
        renderItemBadge={(item) => {
          const object = objectByBasePath.get(item.path);
          if (!object) return null;
          return (
            <Badge tone={visibilityTone(object.visibility)}>
              {visibilityLabel(object.visibility)}
            </Badge>
          );
        }}
      />
      <PlaybookResourceDialog
        target={editor}
        onClose={() => setEditor(null)}
        onChanged={(object) => {
          void reloadObjectResources(object);
        }}
      />
    </>
  );
}

export function PlaybookCreateDialog({
  open,
  pending,
  initialKind = "topic",
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  pending: boolean;
  initialKind?: PlaybookObjectKind;
  onOpenChange: (open: boolean) => void;
  onCreate: (input: PlaybookCreateRequest) => void;
}) {
  const categoriesQuery = useQuery({
    queryKey: ["admin-tags-overview"],
    queryFn: adminApi.getTagsOverview,
    staleTime: 60_000,
  });
  const categorySuggestions = (categoriesQuery.data?.tagSummaries ?? []).map((tag) => tag.name);
  const [kind, setKind] = useState<PlaybookObjectKind>(initialKind);
  useEffect(() => {
    if (open) setKind(initialKind);
  }, [initialKind, open]);
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [categories, setCategories] = useState("");
  const [relatedProjects, setRelatedProjects] = useState("");
  const [primaryTopic, setPrimaryTopic] = useState("");
  const [description, setDescription] = useState("");
  const [source, setSource] = useState("");
  const [body, setBody] = useState("");

  const submit = () => {
    const initialBody = body.trim() || `# ${title || slug}\n\n`;
    onOpenChange(false);
    if (kind === "project") {
      onCreate({
        kind,
        slug,
        body: initialBody,
        record: {
          project: title,
          source,
          catalog_visibility: visibility,
          source_visibility: visibility,
        },
      });
      return;
    }
    if (kind === "topic") {
      onCreate({
        kind,
        slug,
        body: initialBody,
        frontmatter: {
          catalog_visibility: visibility,
          catalog_categories: splitList(categories),
          related_projects: splitList(relatedProjects),
          routing: [{ group: "general", match: [slug] }],
        },
      });
      return;
    }
    onCreate({
      kind,
      slug,
      body: initialBody,
      frontmatter: {
        name: title,
        description,
        visibility,
        primary_topic: primaryTopic,
        policy_dependencies: [],
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>新建 Playbook 草稿</DialogTitle>
          <DialogDescription>草稿只对管理员可见，发布后才会写入源库。</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <FieldLabel>类型</FieldLabel>
            <Select value={kind} onValueChange={(value) => setKind(value as PlaybookObjectKind)}>
              <option value="topic">主题</option>
              <option value="project">项目实践</option>
              <option value="policy">规则</option>
            </Select>
          </div>
          <div>
            <FieldLabel>Slug</FieldLabel>
            <Input value={slug} onChange={(event) => setSlug(event.target.value)} />
          </div>
          <div>
            <FieldLabel>
              {kind === "policy" ? "名称" : kind === "project" ? "项目名" : "主题词"}
            </FieldLabel>
            <Input value={title} onChange={(event) => setTitle(event.target.value)} />
          </div>
          <div>
            <FieldLabel>可见性</FieldLabel>
            <Select
              value={visibility}
              onValueChange={(value) => setVisibility(value as "public" | "private")}
            >
              <option value="public">公开</option>
              <option value="private">私有</option>
            </Select>
          </div>
          {kind === "topic" ? (
            <>
              <div>
                <FieldLabel>分类（逗号分隔，来自共享标签集合）</FieldLabel>
                <Input
                  value={categories}
                  list="playbook-topic-category-options"
                  onChange={(event) => setCategories(event.target.value)}
                />
                <datalist id="playbook-topic-category-options">
                  {categorySuggestions.map((tag) => (
                    <option key={tag} value={tag} />
                  ))}
                </datalist>
              </div>
              <div>
                <FieldLabel>关联项目（逗号分隔）</FieldLabel>
                <Input
                  value={relatedProjects}
                  onChange={(event) => setRelatedProjects(event.target.value)}
                />
              </div>
            </>
          ) : null}
          {kind === "policy" ? (
            <>
              <div>
                <FieldLabel>主主题</FieldLabel>
                <Input
                  value={primaryTopic}
                  onChange={(event) => setPrimaryTopic(event.target.value)}
                />
              </div>
              <div>
                <FieldLabel>简介</FieldLabel>
                <Input
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>
            </>
          ) : null}
          {kind === "project" ? (
            <div className="sm:col-span-2">
              <FieldLabel>来源 URL</FieldLabel>
              <Input value={source} onChange={(event) => setSource(event.target.value)} />
            </div>
          ) : null}
        </div>
        <div>
          <FieldLabel>正文</FieldLabel>
          <Textarea
            value={body}
            rows={5}
            placeholder={`# ${title || slug || "标题"}`}
            onChange={(event) => setBody(event.target.value)}
          />
        </div>
        <DialogFooter>
          <Button size="sm" disabled={pending || !slug.trim() || !title.trim()} onClick={submit}>
            <Plus className="size-4" />
            创建草稿
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PlaybookResourcesPanel({
  resources,
  pending,
  onWrite,
  onDelete,
}: {
  resources: PlaybookResourceView[];
  pending: boolean;
  onWrite: (input: { path: string; text: string }) => void;
  onDelete: (path: string) => void;
}) {
  const [selectedPath, setSelectedPath] = useState("");
  const [value, setValue] = useState("");
  const [newPath, setNewPath] = useState("");
  const selected = resources.find((resource) => resource.relativePath === selectedPath) ?? null;

  useEffect(() => {
    if (selected) setValue(selected.text ?? "");
  }, [selected]);

  return (
    <div className="space-y-3" data-testid="playbook-resources">
      <FieldLabel>资源文件</FieldLabel>
      <div className="space-y-1.5">
        {resources.length === 0 ? (
          <p className="text-sm text-muted-foreground">这个对象还没有资源文件。</p>
        ) : null}
        {resources.map((resource) => (
          <div key={resource.path} className="flex items-center gap-2">
            <Button
              variant={selectedPath === resource.relativePath ? "selected" : "quiet"}
              size="content"
              className="min-w-0 flex-1 justify-start"
              onClick={() => setSelectedPath(resource.relativePath)}
            >
              <span className="truncate">{resource.relativePath}</span>
              <Badge tone="outline">{resource.kind}</Badge>
            </Button>
            <Button
              variant="bare"
              size="icon"
              aria-label={`删除资源 ${resource.relativePath}`}
              disabled={pending}
              onClick={() => onDelete(resource.relativePath)}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ))}
      </div>
      {selected ? (
        <div className="space-y-2">
          <FieldLabel>{selected.relativePath}</FieldLabel>
          {selected.text === null ? (
            <Alert tone="warning">二进制资源只显示摘要，修改请重新上传文本。</Alert>
          ) : (
            <Textarea
              value={value}
              rows={6}
              onChange={(event) => setValue(event.target.value)}
              aria-label={`资源内容 ${selected.relativePath}`}
            />
          )}
          <Button
            size="sm"
            disabled={pending || selected.text === null}
            onClick={() => onWrite({ path: selected.relativePath, text: value })}
          >
            保存资源
          </Button>
        </div>
      ) : null}
      <div className="flex gap-2">
        <Input
          value={newPath}
          placeholder="assets/notes.md"
          aria-label="新资源路径"
          onChange={(event) => setNewPath(event.target.value)}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={pending || !newPath.trim()}
          onClick={() => {
            onWrite({ path: newPath.trim(), text: "" });
            setNewPath("");
          }}
        >
          新增
        </Button>
      </div>
    </div>
  );
}

export function PlaybookObjectMetaPanel({
  detail,
  pending,
  onSaveRecord,
  onWriteResource,
  onDeleteResource,
}: {
  detail: PlaybookObjectDetail | null;
  pending: boolean;
  onSaveRecord: (record: Record<string, unknown>) => void;
  onWriteResource: (input: { path: string; text: string }) => void;
  onDeleteResource: (path: string) => void;
}) {
  if (!detail) {
    return (
      <Card data-testid="playbook-object">
        <CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">选择一个对象查看元数据与资源。</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card data-testid="playbook-object">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <span className="truncate">{detail.key}</span>
          <Badge tone="outline">{kindLabel(detail.kind)}</Badge>
          <Badge tone={visibilityTone(detail.visibility)}>
            {visibilityLabel(detail.visibility)}
          </Badge>
        </CardTitle>
        <CardDescription className="font-mono text-xs">
          {detail.path} · base {shortIdentity(detail.baseCommit)} · hash{" "}
          {shortIdentity(detail.baseHash)}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 pt-4">
        {detail.draft?.error ? <Alert tone="danger">{detail.draft.error}</Alert> : null}
        {detail.sourceDocumentText && detail.draftDocumentText ? (
          <Disclosure summary="待发布变更（上游 ↔ 草稿）">
            <ContentTextDiff
              left={detail.sourceDocumentText}
              right={detail.draftDocumentText}
              leftLabel="上游源文件"
              rightLabel="当前草稿"
            />
          </Disclosure>
        ) : null}
        <PlaybookProjectRecordPanel detail={detail} pending={pending} onSave={onSaveRecord} />
        {detail.kind !== "project" ? (
          <PlaybookResourcesPanel
            resources={detail.source?.resources ?? []}
            pending={pending}
            onWrite={onWriteResource}
            onDelete={onDeleteResource}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

export function PlaybookPreviewPanel({
  preview,
  mode,
  loading,
  onModeChange,
  hasDocument = true,
}: {
  preview: PlaybookPreviewView | null;
  mode: PlaybookPreviewMode;
  loading: boolean;
  onModeChange: (mode: PlaybookPreviewMode) => void;
  hasDocument?: boolean;
}) {
  const document = mode === "public" ? preview?.public : mode === "full" ? preview?.full : null;
  const draft = mode === "draft" ? (preview?.draft ?? null) : null;

  if (!hasDocument) {
    return (
      <Card data-testid="playbook-preview">
        <CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">选择一个对象查看预览边界。</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card data-testid="playbook-preview">
      <CardHeader>
        <CardTitle className="text-base">预览边界</CardTitle>
        <CardDescription>公共投影面向访客；完整快照与草稿仅管理员可见。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        <Tabs value={mode} onValueChange={(value) => onModeChange(value as PlaybookPreviewMode)}>
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="public">公共投影</TabsTrigger>
            <TabsTrigger value="full">完整快照</TabsTrigger>
            <TabsTrigger value="draft">草稿</TabsTrigger>
          </TabsList>
          <TabsContent value="public" className="mt-3 space-y-2">
            <Badge tone={preview?.public ? "success" : "outline"}>
              {preview?.public ? "访客可见" : "公共投影不可见"}
            </Badge>
            {preview?.publicError ? <Alert tone="danger">{preview.publicError}</Alert> : null}
            {!loading && !preview?.public && !preview?.publicError ? (
              <Alert tone="warning">该对象不在当前公共投影中（私有或尚未发布）。</Alert>
            ) : null}
          </TabsContent>
          <TabsContent value="full" className="mt-3 space-y-2">
            <Badge tone="default">仅管理员</Badge>
          </TabsContent>
          <TabsContent value="draft" className="mt-3 space-y-2">
            <Badge tone="warning">草稿仅管理员可见</Badge>
          </TabsContent>
        </Tabs>
        {loading ? <Skeleton className="h-40" /> : null}
        {document ? (
          <div className="space-y-2">
            <h3 className="text-lg font-semibold">{document.title}</h3>
            {document.description ? (
              <p className="text-sm text-muted-foreground">{document.description}</p>
            ) : null}
            {document.preamble ? (
              <pre className="whitespace-pre-wrap rounded-2xl bg-muted/36 p-3 text-sm leading-6">
                {document.preamble}
              </pre>
            ) : null}
            {document.sections.map((section) => (
              <Disclosure
                key={section.id}
                className="rounded-2xl border border-border/50 px-3 py-2"
                summary={section.title}
                defaultOpen
              >
                <pre className="whitespace-pre-wrap text-sm leading-6">{section.markdown}</pre>
              </Disclosure>
            ))}
            {document.resources.map((resource) => (
              <Disclosure
                key={resource.path}
                className="rounded-2xl border border-border/50 px-3 py-2"
                summary={resource.path}
              >
                <pre className="whitespace-pre-wrap text-sm leading-6">
                  {resource.text ?? "二进制资源"}
                </pre>
              </Disclosure>
            ))}
          </div>
        ) : null}
        {draft ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <h3 className="text-lg font-semibold">{draft.title}</h3>
              <Badge tone={visibilityTone(draft.visibility)}>
                {visibilityLabel(draft.visibility)}
              </Badge>
            </div>
            <pre className="whitespace-pre-wrap rounded-2xl bg-muted/36 p-3 text-sm leading-6">
              {draft.markdown}
            </pre>
          </div>
        ) : null}
        {!loading && mode === "draft" && !draft ? (
          <p className="text-sm text-muted-foreground">当前对象没有草稿。</p>
        ) : null}
        {!loading && mode === "full" && !document ? (
          <p className="text-sm text-muted-foreground">完整快照中还没有可预览的内容。</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

const CONFLICT_TARGET_LABELS: Record<PlaybookMergeConflict["target"], string> = {
  frontmatter: "前置字段",
  body: "正文章节",
  file: "文件",
};

function conflictLabel(conflict: PlaybookMergeConflict): string {
  if (conflict.target === "frontmatter") return `${conflict.field ?? "frontmatter"}（前置字段）`;
  if (conflict.target === "body") return conflict.section ?? "正文";
  return conflict.path;
}

function conflictPosition(conflict: PlaybookMergeConflict): string {
  const parts = [
    conflict.baseLine === null ? null : `基准 L${conflict.baseLine}`,
    conflict.remoteLine === null ? null : `远端 L${conflict.remoteLine}`,
    conflict.localLine === null ? null : `本地 L${conflict.localLine}`,
  ].filter((part): part is string => part !== null);
  const location = parts.length > 0 ? parts.join(" · ") : conflict.path;
  return `${CONFLICT_TARGET_LABELS[conflict.target]} · ${location}`;
}

function ConflictValue({ value }: { value: string | null }) {
  return (
    <pre className="max-h-28 max-w-72 overflow-auto whitespace-pre-wrap break-words text-xs">
      {value ?? "—"}
    </pre>
  );
}

export function PlaybookBatchPanel({
  checkedKeys,
  publishing,
  result,
  resolutions,
  onPublish,
  onResolve,
}: {
  checkedKeys: string[];
  publishing: boolean;
  result: PlaybookPublishResult | null;
  resolutions: Record<string, PlaybookMergeChoice>;
  onPublish: () => void;
  onResolve: (conflictId: string, choice: PlaybookMergeChoice) => void;
}) {
  const conflictGroups = (result?.objects ?? [])
    .map((item) => ({ item, conflicts: item.error?.conflicts ?? [] }))
    .filter((entry) => entry.conflicts.length > 0);
  const conflictCount = conflictGroups.reduce((total, entry) => total + entry.conflicts.length, 0);
  return (
    <Card data-testid="playbook-batch">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Send className="size-4 text-primary" />
          发布批次
        </CardTitle>
        <CardDescription>同一批草稿通过一个提交发布，保留批次、提交与对象身份。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="outline">{checkedKeys.length} 个对象</Badge>
          <Button size="sm" disabled={publishing || checkedKeys.length === 0} onClick={onPublish}>
            <Send className="size-4" />
            发布选中对象
          </Button>
        </div>
        {result ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge
                tone={
                  result.status === "published"
                    ? "success"
                    : result.status === "conflict"
                      ? "warning"
                      : "danger"
                }
              >
                {statusLabel(BATCH_STATUS_LABELS, result.status)}
              </Badge>
              <span className="text-muted-foreground">批次</span>
              <code className="font-mono text-xs">{result.batchId}</code>
              <span className="text-muted-foreground">提交</span>
              <code className="font-mono text-xs">{shortIdentity(result.commit)}</code>
            </div>
            {result.error ? <Alert tone="danger">{result.error.message}</Alert> : null}
            {conflictGroups.length > 0 ? (
              <div className="space-y-3" data-testid="playbook-conflicts">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="warning">{conflictCount} 个冲突</Badge>
                  <span className="text-xs text-muted-foreground">
                    选择采用本地草稿或远端内容后重新发布；整批对象仍一次提交。
                  </span>
                  <Button size="sm" disabled={publishing} onClick={onPublish}>
                    按选择重新发布
                  </Button>
                </div>
                {conflictGroups.map((group) => (
                  <div key={group.item.key} className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-mono text-xs">{group.item.key}</span>
                      <Badge tone="outline">{group.item.operation}</Badge>
                    </div>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>字段 / 章节</TableHead>
                          <TableHead>基准</TableHead>
                          <TableHead>远端</TableHead>
                          <TableHead>本地草稿</TableHead>
                          <TableHead>采用</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {group.conflicts.map((conflict) => (
                          <TableRow key={conflict.id}>
                            <TableCell className="align-top">
                              <div className="font-medium">{conflictLabel(conflict)}</div>
                              <div className="text-xs text-muted-foreground">
                                {conflictPosition(conflict)}
                              </div>
                            </TableCell>
                            <TableCell className="align-top">
                              <ConflictValue value={conflict.base} />
                            </TableCell>
                            <TableCell className="align-top">
                              <ConflictValue value={conflict.remote} />
                            </TableCell>
                            <TableCell className="align-top">
                              <ConflictValue value={conflict.local} />
                            </TableCell>
                            <TableCell className="align-top">
                              <div className="flex gap-1">
                                <Button
                                  size="sm"
                                  variant={
                                    (resolutions[conflict.id] ?? "local") === "local"
                                      ? "selected"
                                      : "outline"
                                  }
                                  aria-pressed={(resolutions[conflict.id] ?? "local") === "local"}
                                  onClick={() => onResolve(conflict.id, "local")}
                                >
                                  本地
                                </Button>
                                <Button
                                  size="sm"
                                  variant={
                                    resolutions[conflict.id] === "remote" ? "selected" : "outline"
                                  }
                                  aria-pressed={resolutions[conflict.id] === "remote"}
                                  onClick={() => onResolve(conflict.id, "remote")}
                                >
                                  远端
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ))}
              </div>
            ) : null}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>对象</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>基准</TableHead>
                  <TableHead>提交</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.objects.map((item) => (
                  <TableRow key={item.key}>
                    <TableCell className="font-mono text-xs">{item.key}</TableCell>
                    <TableCell>
                      <Badge tone={item.status === "pushed" ? "success" : "warning"}>
                        {statusLabel(ITEM_STATUS_LABELS, item.status)}
                      </Badge>
                      {item.error ? (
                        <p className="mt-1 text-xs text-destructive">{item.error.message}</p>
                      ) : null}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {shortIdentity(item.baseHash)} / {shortIdentity(item.baseCommit)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {shortIdentity(item.commit)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function PlaybookStatusPanel({ status }: { status: PlaybookStatusResult | null }) {
  return (
    <Card data-testid="playbook-status">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <History className="size-4 text-primary" />
          草稿与历史
        </CardTitle>
        <CardDescription>草稿状态、批次与审计记录均来自服务端持久状态。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        {status === null ? null : status.adopted ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone="outline">已采用版本</Badge>
            <span className="font-mono text-xs">
              {status.adopted.repository}@{shortIdentity(status.adopted.commit)}
            </span>
            <span className="text-xs text-muted-foreground">
              {status.adopted.ref} · {formatDateTime(status.adopted.adoptedAt)}
            </span>
          </div>
        ) : (
          <Alert tone="warning">
            尚未采用任何 Playbook 版本，对象树不可用。请在内容同步页执行一次 Playbook 同步。
          </Alert>
        )}
        {status?.drift.state === "stale" ? (
          <Alert tone="warning">
            上游候选 {shortIdentity(status.drift.candidateCommit)} 尚未采用
            {status.drift.checkedAt ? `（最近检查 ${formatDateTime(status.drift.checkedAt)}）` : ""}
            ；已采用内容未改变。
          </Alert>
        ) : null}
        {status?.adopted && status.drift.state === "unknown" ? (
          <Alert>
            最近一次同步检查未能确定上游版本
            {status.drift.checkedAt ? `（最近检查 ${formatDateTime(status.drift.checkedAt)}）` : ""}
            ；已采用内容不受影响。
          </Alert>
        ) : null}
        {status?.sourceError ? (
          <Alert tone="warning">{formatPlaybookSourceError(status.sourceError)}</Alert>
        ) : null}
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            草稿
          </h3>
          {status && status.drafts.length > 0 ? (
            status.drafts.map((draft) => (
              <div key={draft.key} className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone="outline">{statusLabel(OPERATION_LABELS, draft.operation)}</Badge>
                <span className="font-mono text-xs">{draft.key}</span>
                <span className="text-xs text-muted-foreground">
                  {statusLabel(DRAFT_STATUS_LABELS, draft.status)} ·{" "}
                  {statusLabel(DRAFT_SOURCE_LABELS, draft.source)} ·{" "}
                  {formatDateTime(draft.updatedAt)}
                </span>
              </div>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">暂无草稿。</p>
          )}
        </div>
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            最近批次
          </h3>
          {status && status.batches.length > 0 ? (
            status.batches.map((batch) => (
              <div key={batch.batch.id} className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone={batch.batch.status === "published" ? "success" : "warning"}>
                  {statusLabel(BATCH_STATUS_LABELS, batch.batch.status)}
                </Badge>
                {batch.batch.mirrorStatus ? (
                  <Badge
                    tone={
                      batch.batch.mirrorStatus === "mirrored"
                        ? "success"
                        : batch.batch.mirrorStatus === "failed"
                          ? "danger"
                          : "warning"
                    }
                    title={batch.batch.mirrorError ?? undefined}
                  >
                    镜像{batch.batch.mirrorStatus}
                  </Badge>
                ) : null}
                <code className="font-mono text-xs">{batch.batch.id}</code>
                <span className="text-xs text-muted-foreground">
                  {batch.items.length} 项 ·{" "}
                  {shortIdentity(batch.batch.mirrorCommit ?? batch.batch.commit)} ·{" "}
                  {formatDateTime(batch.batch.createdAt)}
                </span>
              </div>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">还没有发布批次。</p>
          )}
        </div>
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            审计
          </h3>
          {status && status.audits.length > 0 ? (
            status.audits.slice(0, 8).map((audit) => (
              <div key={audit.id} className="flex flex-wrap items-center gap-2 text-xs">
                <Badge tone="outline">{statusLabel(AUDIT_ACTION_LABELS, audit.action)}</Badge>
                <span className="font-mono">
                  {audit.kind ? `${audit.kind}:${audit.slug}` : "批次"}
                </span>
                <span className="text-muted-foreground">
                  {statusLabel(AUDIT_RESULT_LABELS, audit.result)} ·{" "}
                  {statusLabel(DRAFT_SOURCE_LABELS, audit.source)} ·{" "}
                  {formatDateTime(audit.finishedAt)}
                </span>
                {audit.error ? <span className="text-destructive">{audit.error}</span> : null}
              </div>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">暂无审计记录。</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export interface PlaybookWorkspaceProps {
  objects: PlaybookObjectSummary[];
  status: PlaybookStatusResult | null;
  detail: PlaybookObjectDetail | null;
  preview: PlaybookPreviewView | null;
  tabs: PlaybookTab[];
  activeTabId: string | null;
  setTabs: Dispatch<SetStateAction<PlaybookTab[]>>;
  setActiveTabId: Dispatch<SetStateAction<string | null>>;
  checkedKeys: string[];
  previewMode: PlaybookPreviewMode;
  loading: boolean;
  detailLoading: boolean;
  previewLoading: boolean;
  pending: boolean;
  savePending?: boolean;
  resourceRevision?: number;
  error: string | null;
  publishResult: PlaybookPublishResult | null;
  sourceProgress?: PlaybookSourceProgress | null;
  resolutions: Record<string, PlaybookMergeChoice>;
  onOpen: (key: string) => void;
  onToggleCheck: (key: string) => void;
  onContentChange: (text: string) => void;
  onModeChange: (mode: PlaybookTab["mode"]) => void;
  onPreviewModeChange: (mode: PlaybookPreviewMode) => void;
  onSave: () => void;
  onMove: (toSlug: string) => void;
  onDelete: () => void;
  onSaveRecord: (record: Record<string, unknown>) => void;
  onPublish: () => void;
  onResolve: (conflictId: string, choice: PlaybookMergeChoice) => void;
  onCreate: (input: PlaybookCreateRequest) => void;
  onWriteResource: (input: { path: string; text: string }) => void;
  onDeleteResource: (path: string) => void;
  onUploadAsset: PlaybookTabUpload;
  onRefresh: () => void;
  documentSearch: (tab: PlaybookTab | null) => string | null;
}

export function PlaybookWorkspace(props: PlaybookWorkspaceProps) {
  const session = useDocumentSession({
    documents: props.tabs,
    setDocuments: props.setTabs,
    activeId: props.activeTabId,
    setActiveId: props.setActiveTabId,
  });
  const active = session.active;
  const adapter = {
    load: (id: string) => props.onOpen(id),
    save: () => props.onSave(),
    documentSearch: props.documentSearch,
  };
  const [createOpen, setCreateOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [objectInfoOpen, setObjectInfoOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [publishPanelOpen, setPublishPanelOpen] = useState(false);
  const [createKind, setCreateKind] = useState<PlaybookObjectKind>("topic");
  const [attachmentPending, setAttachmentPending] = useState(false);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const tagsOverviewQuery = useQuery({
    queryKey: ["admin-tags-overview", "playbook-frontmatter"],
    queryFn: adminApi.getTagsOverview,
    staleTime: 60_000,
  });
  const playbookFrontmatterSuggestions = useMemo(
    () => ({ tags: (tagsOverviewQuery.data?.tagSummaries ?? []).map((tag) => tag.name) }),
    [tagsOverviewQuery.data?.tagSummaries]
  );

  const openCreate = useCallback((kind: PlaybookObjectKind) => {
    setCreateKind(kind);
    setCreateOpen(true);
  }, []);

  const sidebarPanel = useMemo(
    () => ({
      label: "Style Playbook",
      description: "对象树",
      preferredMode: "route" as const,
      content: (
        <PlaybookTree
          objects={props.objects}
          selectedKey={active?.key ?? null}
          onSelect={props.onOpen}
          onRefresh={props.onRefresh}
          resourceRevision={props.resourceRevision}
        />
      ),
    }),
    [active?.key, props.objects, props.onOpen, props.onRefresh, props.resourceRevision]
  );
  useAppShellSidebar(sidebarPanel);

  const uploadAttachment = async (file: File) => {
    if (!active) return;
    const extension = file.name.split(".").pop() || "bin";
    const stem = (file.name.replace(/\.[^.]+$/, "") || "attachment")
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
    const filename = `${stem || "attachment"}-${Date.now().toString(36)}.${extension}`;
    const path = `assets/${filename}`;
    setAttachmentPending(true);
    try {
      const tabId = active.id;
      await props.onUploadAsset(active, path, file, file.type);
      const label = file.name.replace(/\.[^.]+$/, "") || "attachment";
      const markdown = file.type.startsWith("image/")
        ? `![${label}](./${path})`
        : `[${label}](./${path})`;
      props.setTabs((current) =>
        current.map((tab) => {
          if (tab.id !== tabId) return tab;
          const prefix = tab.content && !tab.content.endsWith("\n") ? "\n\n" : "";
          return { ...tab, content: `${tab.content}${prefix}${markdown}`, dirty: true };
        })
      );
      showAdminToast("success", `已插入附件：${file.name}`);
    } catch (error) {
      showAdminToast("danger", getErrorMessage(error));
    } finally {
      setAttachmentPending(false);
      if (attachmentInputRef.current) attachmentInputRef.current.value = "";
    }
  };

  const emptyState =
    props.objects.length === 0 ? (
      <EmptyState
        title="还没有可用的 Playbook 对象"
        description="对象树只读取已采用的 Playbook 版本；具体原因与同步状态见「历史」。"
        action={
          <Button onClick={() => openCreate("topic")}>
            <Plus className="size-4" />
            新建对象
          </Button>
        }
      />
    ) : (
      <EmptyState
        title="选择一个 Playbook 对象"
        description="从左侧对象树打开主题、项目实践或规则，在标签中编辑源文件。"
      />
    );

  return (
    <>
      <DocumentWorkspace
        title="Style Playbook"
        description="对象树、源文件草稿、公共/私有预览边界，以及批次发布身份。跨来源同步仍由内容同步页负责。"
        actions={
          <>
            <Button variant="outline" onClick={() => openCreate("topic")}>
              <Plus className="size-4" />
              新建对象
            </Button>
            <Button
              variant="outline"
              disabled={!active || props.pending}
              onClick={() => {
                setMoveTarget(active?.slug ?? "");
                setMoveOpen(true);
              }}
            >
              <ArrowRightLeft className="size-4" />
              移动
            </Button>
            <Button
              variant="outline"
              disabled={!active || props.pending}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="size-4" />
              标记删除
            </Button>
            <Button variant="outline" onClick={props.onRefresh} disabled={props.loading}>
              {props.loading ? <Spinner /> : <RefreshCcw className="size-4" />}
              刷新
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  <Info className="size-4" />
                  面板
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={!active} onSelect={() => setObjectInfoOpen(true)}>
                  <Info className="size-4" />
                  对象信息
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!active} onSelect={() => setPreviewOpen(true)}>
                  <Eye className="size-4" />
                  预览
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setPublishPanelOpen(true)}>
                  <Send className="size-4" />
                  发布
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setHistoryOpen(true)}>
                  <History className="size-4" />
                  历史
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
        banner={props.error ? <Alert tone="danger">{props.error}</Alert> : null}
        session={session}
        adapter={adapter}
        savePending={props.savePending ?? props.pending}
        saveTestId="playbook-save"
        renderHeader={(tab) => {
          const detail = props.detail;
          const wysiwyg = detectWysiwygSupport(parseFrontmatterDocument(tab.content).body);
          return {
            title: tab.key,
            subtitle: detail ? (
              <span className="flex min-w-0 items-center gap-1">
                <span className="truncate font-mono">{detail.path}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 [&_svg]:size-3.5"
                  aria-label="复制路径"
                  title="复制路径"
                  onClick={() => {
                    void navigator.clipboard.writeText(detail.path).then(
                      () => showAdminToast("default", "已复制路径"),
                      () => showAdminToast("warning", "复制路径失败")
                    );
                  }}
                >
                  <Copy />
                </Button>
              </span>
            ) : (
              <span className="font-mono">{tab.key}</span>
            ),
            modeBar: (
              <>
                <fieldset
                  aria-label="编辑器模式"
                  className="m-0 inline-flex overflow-hidden rounded-xl border border-border/60 bg-card/40 p-0 shadow-sm shadow-shadow-soft"
                >
                  <Button
                    size="sm"
                    variant={tab.mode === "wysiwyg" ? "default" : "ghost"}
                    aria-pressed={tab.mode === "wysiwyg"}
                    className="rounded-none! px-3 shadow-none hover:translate-y-0"
                    disabled={!wysiwyg.supported}
                    title={wysiwyg.supported ? undefined : wysiwyg.reason}
                    onClick={() => props.onModeChange("wysiwyg")}
                  >
                    <PenLine className="size-4" />
                    WYSIWYG
                  </Button>
                  <Button
                    size="sm"
                    variant={tab.mode === "source" ? "default" : "ghost"}
                    aria-pressed={tab.mode === "source"}
                    className="rounded-none! border-x border-border/50 px-3 shadow-none hover:translate-y-0"
                    onClick={() => props.onModeChange("source")}
                  >
                    <Code2 className="size-4" />
                    Source
                  </Button>
                  <Button
                    size="sm"
                    variant={tab.mode === "compare" ? "default" : "ghost"}
                    aria-pressed={tab.mode === "compare"}
                    className="rounded-none! px-3 shadow-none hover:translate-y-0"
                    onClick={() => props.onModeChange("compare")}
                  >
                    <Columns2 className="size-4" />
                    对照
                  </Button>
                </fieldset>
                {!wysiwyg.supported ? (
                  <span className="text-xs text-muted-foreground">{wysiwyg.reason}</span>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={attachmentPending}
                  onClick={() => attachmentInputRef.current?.click()}
                >
                  {attachmentPending ? <Spinner /> : <ImagePlus className="size-4" />}
                  插入附件
                </Button>
                <Badge tone="outline">{kindLabel(tab.kind)}</Badge>
                <Badge tone={visibilityTone(detail?.visibility ?? "unknown")}>
                  {visibilityLabel(detail?.visibility ?? "unknown")}
                </Badge>
                {detail?.draft ? (
                  <Badge tone={detail.draft.status === "conflict" ? "danger" : "default"}>
                    {statusLabel(DRAFT_STATUS_LABELS, detail.draft.status)}
                  </Badge>
                ) : null}
              </>
            ),
          };
        }}
        renderEditor={(tab) => (
          <UniversalEditor
            key={tab.id}
            editorId={tab.id}
            initialContent={tab.content}
            onContentChange={(nextContent) => props.onContentChange(nextContent)}
            placeholder="编辑 Playbook 源文件..."
            articlePath={`/${tab.slug}.md`}
            contentKind="markdown"
            mode={tab.mode}
            frontmatterSuggestions={playbookFrontmatterSuggestions}
            className="min-h-0 flex-1"
            uploadAsset={(path, body, contentType) =>
              props.onUploadAsset(tab, path, body, contentType)
            }
          />
        )}
        renderEmpty={() => emptyState}
      />
      <p
        className={props.sourceProgress ? "text-xs text-muted-foreground" : "sr-only"}
        aria-live="polite"
      >
        {props.sourceProgress ? describeSourceProgress(props.sourceProgress) : ""}
      </p>
      <Input
        ref={attachmentInputRef}
        type="file"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void uploadAttachment(file);
        }}
      />
      <PlaybookCreateDialog
        open={createOpen}
        pending={props.pending}
        initialKind={createKind}
        onOpenChange={setCreateOpen}
        onCreate={props.onCreate}
      />
      <Dialog open={moveOpen} onOpenChange={setMoveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>移动对象</DialogTitle>
            <DialogDescription>
              移动会在下一次发布时作为该对象的原子多文件提交写入源库。
            </DialogDescription>
          </DialogHeader>
          <div>
            <FieldLabel>新 slug</FieldLabel>
            <Input
              value={moveTarget}
              aria-label="移动目标 slug"
              onChange={(event) => setMoveTarget(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              size="sm"
              disabled={props.pending || !moveTarget.trim()}
              onClick={() => {
                const target = moveTarget.trim();
                setMoveOpen(false);
                props.onMove(target);
              }}
            >
              移动
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="标记删除对象"
        description={`删除草稿将移除 ${active?.key ?? "该对象"}；发布后才会写入上游。`}
        destructive
        confirmLabel="标记删除"
        onConfirm={() => {
          setDeleteOpen(false);
          props.onDelete();
        }}
      />
      <ConfirmDialog
        open={publishOpen}
        onOpenChange={setPublishOpen}
        title="发布选中的对象"
        description={`将 ${props.checkedKeys.length} 个对象组成一个批次并直接提交到源库；任一对象失败则整批不提交。`}
        confirmLabel="发布"
        onConfirm={() => {
          setPublishOpen(false);
          props.onPublish();
        }}
      />
      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>草稿与历史</DialogTitle>
            <DialogDescription>草稿状态、发布批次与审计记录。</DialogDescription>
          </DialogHeader>
          <div className="admin-scrollbar max-h-[65vh] overflow-y-auto pr-1">
            <PlaybookStatusPanel status={props.status} />
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={objectInfoOpen} onOpenChange={setObjectInfoOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>对象信息</DialogTitle>
            <DialogDescription>对象身份、资源与待发布变更。</DialogDescription>
          </DialogHeader>
          <div className="admin-scrollbar max-h-[65vh] overflow-y-auto pr-1">
            {props.detailLoading ? (
              <Skeleton className="h-40" />
            ) : (
              <PlaybookObjectMetaPanel
                detail={props.detail}
                pending={props.pending}
                onSaveRecord={props.onSaveRecord}
                onWriteResource={props.onWriteResource}
                onDeleteResource={props.onDeleteResource}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>预览边界</DialogTitle>
            <DialogDescription>公共投影面向访客；完整快照与草稿仅管理员可见。</DialogDescription>
          </DialogHeader>
          <div className="admin-scrollbar max-h-[65vh] overflow-y-auto pr-1">
            <PlaybookPreviewPanel
              preview={props.preview}
              mode={props.previewMode}
              loading={props.previewLoading}
              onModeChange={props.onPreviewModeChange}
              hasDocument={Boolean(active)}
            />
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={publishPanelOpen} onOpenChange={setPublishPanelOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>发布批次</DialogTitle>
            <DialogDescription>
              同一批草稿通过一个提交发布，保留批次、提交与对象身份。
            </DialogDescription>
          </DialogHeader>
          <div className="admin-scrollbar max-h-[65vh] overflow-y-auto pr-1">
            <div className="mb-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">待发布草稿</span>
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={!props.objects.some((object) => object.draft)}
                  onClick={() =>
                    props.objects
                      .filter((object) => object.draft && !props.checkedKeys.includes(object.key))
                      .forEach((object) => {
                        props.onToggleCheck(object.key);
                      })
                  }
                >
                  全选有草稿对象
                </Button>
              </div>
              {props.objects.filter((object) => object.draft).length === 0 ? (
                <p className="text-xs text-muted-foreground">当前没有可发布的草稿。</p>
              ) : (
                props.objects
                  .filter((object) => object.draft)
                  .map((object) => (
                    <div key={object.key} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={props.checkedKeys.includes(object.key)}
                        aria-label={`选择 ${object.key}`}
                        onCheckedChange={() => props.onToggleCheck(object.key)}
                      />
                      <span className="min-w-0 flex-1 truncate">{object.key}</span>
                    </div>
                  ))
              )}
            </div>
            <PlaybookBatchPanel
              checkedKeys={props.checkedKeys}
              publishing={props.pending}
              result={props.publishResult}
              resolutions={props.resolutions}
              onPublish={() => {
                setPublishPanelOpen(false);
                setPublishOpen(true);
              }}
              onResolve={props.onResolve}
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function describeSourceProgress(progress: PlaybookSourceProgress): string {
  switch (progress.phase) {
    case "revision":
      return "正在解析源库修订…";
    case "tree":
      return "正在读取源库目录…";
    case "files":
      return `正在读取源库文件 ${progress.done}/${progress.total}…`;
    case "parse":
      return `正在解析对象 ${progress.done}/${progress.total}…`;
    case "validate":
      return "正在校验 Playbook 对象…";
    case "project":
      return "正在生成投影代…";
    case "switch":
      return "正在切换投影代…";
  }
}

const SOURCE_PHASE_ORDER = [
  "revision",
  "tree",
  "files",
  "parse",
  "validate",
  "project",
  "switch",
] as const;

/** Keep the visible stage monotonic and avoid per-file announcement churn. */
function isNoteworthyProgress(
  previous: PlaybookSourceProgress,
  next: PlaybookSourceProgress
): boolean {
  if (previous.phase !== next.phase) return true;
  if (!("done" in previous) || !("done" in next)) return false;
  return next.done === next.total || next.done <= 1 || next.done - previous.done >= 5;
}

function mergeSourceProgress(entries: PlaybookSourceProgress[]): PlaybookSourceProgress | null {
  let best: PlaybookSourceProgress | null = null;
  for (const entry of entries) {
    if (!best) {
      best = entry;
      continue;
    }
    const rank = SOURCE_PHASE_ORDER.indexOf(entry.phase);
    const bestRank = SOURCE_PHASE_ORDER.indexOf(best.phase);
    if (rank > bestRank) best = entry;
    else if (rank === bestRank && "done" in entry && "done" in best && entry.done > best.done)
      best = entry;
  }
  return best;
}

export function PlaybookPage() {
  const queryClient = useQueryClient();
  const [tabs, setTabs] = useState<PlaybookTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [checkedKeys, setCheckedKeys] = useState<string[]>([]);
  const [previewMode, setPreviewMode] = useState<PlaybookPreviewMode>("public");
  const [publishResult, setPublishResult] = useState<PlaybookPublishResult | null>(null);
  const [resolutions, setResolutions] = useState<Record<string, PlaybookMergeChoice>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const savedContentRef = useRef<Map<string, string>>(new Map());
  const [resourceRevision, setResourceRevision] = useState(0);
  const [progressByQuery, setProgressByQuery] = useState<Record<string, PlaybookSourceProgress>>(
    {}
  );
  const trackProgress = (query: string) => (progress: PlaybookSourceProgress) =>
    setProgressByQuery((current) => {
      const previous = current[query];
      if (previous && !isNoteworthyProgress(previous, progress)) return current;
      return { ...current, [query]: progress };
    });
  const [didHandleInitialUrl, setDidHandleInitialUrl] = useState(false);
  const [openingKey, setOpeningKey] = useState<string | null>(null);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  const objectsQuery = useQuery({
    queryKey: ["playbook-authoring", "objects"],
    queryFn: () => adminApi.listPlaybookObjects({}, trackProgress("objects")),
  });
  const objects = objectsQuery.data?.objects ?? [];

  const statusQuery = useQuery({
    queryKey: ["playbook-authoring", "status"],
    queryFn: () => adminApi.getPlaybookAuthoringStatus({ limit: 20 }, trackProgress("status")),
  });
  const detailQuery = useQuery({
    queryKey: ["playbook-authoring", "object", activeTab?.kind, activeTab?.slug],
    queryFn: () =>
      adminApi.getPlaybookObject(
        activeTab?.kind ?? "topic",
        activeTab?.slug ?? "",
        trackProgress("detail")
      ),
    enabled: Boolean(activeTab),
  });
  const detail = activeTab ? (detailQuery.data ?? null) : null;

  const previewQuery = useQuery({
    queryKey: ["playbook-authoring", "preview", activeTab?.kind, activeTab?.slug],
    queryFn: () =>
      adminApi.previewPlaybookObject(
        activeTab?.kind ?? "topic",
        activeTab?.slug ?? "",
        trackProgress("preview")
      ),
    enabled: Boolean(activeTab),
  });

  useEffect(() => {
    setProgressByQuery((current) => {
      const fetching = {
        objects: objectsQuery.isFetching,
        detail: detailQuery.isFetching,
        preview: previewQuery.isFetching,
        status: statusQuery.isFetching,
        publish: actionPending,
      };
      const next = { ...current };
      let changed = false;
      for (const [query, active] of Object.entries(fetching))
        if (!active && next[query]) {
          delete next[query];
          changed = true;
        }
      return changed ? next : current;
    });
  }, [
    objectsQuery.isFetching,
    detailQuery.isFetching,
    previewQuery.isFetching,
    statusQuery.isFetching,
    actionPending,
  ]);

  const sourceProgress = mergeSourceProgress(Object.values(progressByQuery));

  const refresh = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["playbook-authoring"] });
  }, [queryClient]);

  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setActionError(null);
      setActionPending(true);
      try {
        await fn();
        await refresh();
      } catch (error) {
        setActionError(getPlaybookErrorMessage(error));
      } finally {
        setActionPending(false);
      }
    },
    [refresh]
  );

  const openObject = useCallback(async (key: string) => {
    const parsed = parseSelectedKey(key);
    if (!parsed) {
      setActionError(`无法识别对象：${key}`);
      return;
    }
    const existing = tabsRef.current.find((tab) => tab.key === key);
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    setOpeningKey(key);
    setActionError(null);
    try {
      const loaded = await adminApi.getPlaybookObject(parsed.kind, parsed.slug);
      const downloaded = loaded.documentText ?? "";
      const tab: PlaybookTab = {
        id: key,
        key,
        kind: parsed.kind,
        slug: parsed.slug,
        label: key,
        content: downloaded,
        baseContent: downloaded,
        contentKind: "markdown",
        mode: detectWysiwygSupport(parseFrontmatterDocument(downloaded).body).supported
          ? "wysiwyg"
          : "source",
        dirty: false,
      };
      setTabs((current) =>
        current.some((item) => item.key === key) ? current : [tab, ...current]
      );
      setActiveTabId(key);
    } catch (error) {
      setActionError(getPlaybookErrorMessage(error));
    } finally {
      setOpeningKey(null);
    }
  }, []);

  useEffect(() => {
    if (!objectsQuery.isSuccess) return;
    setCheckedKeys((current) => {
      const available = new Set(
        objects.filter((object) => object.draft).map((object) => object.key)
      );
      const next = current.filter((key) => available.has(key));
      return next.length === current.length ? current : next;
    });
  }, [objects, objectsQuery.isSuccess]);

  useEffect(() => {
    if (didHandleInitialUrl || typeof window === "undefined") return;
    setDidHandleInitialUrl(true);
    const key = new URLSearchParams(window.location.search).get("key");
    if (key) {
      void openObject(key);
    }
  }, [didHandleInitialUrl, openObject]);

  useEffect(() => {
    const data = detailQuery.data;
    if (!data || !activeTab || activeTab.dirty || detailQuery.isFetching) return;
    const savedContent = savedContentRef.current.get(activeTab.id);
    if (savedContent !== undefined) {
      if (data.documentText !== savedContent) return;
      savedContentRef.current.delete(activeTab.id);
    }
    const nextContent = data.documentText ?? "";
    setTabs((current) =>
      current.map((tab) =>
        tab.id === activeTab.id && !tab.dirty && tab.content !== nextContent
          ? { ...tab, content: nextContent }
          : tab
      )
    );
  }, [detailQuery.data, detailQuery.isFetching, activeTab]);

  useEffect(() => {
    if (detail?.visibility === "private") setPreviewMode("full");
  }, [detail?.visibility]);

  const documentSearch = useCallback(
    (tab: PlaybookTab | null) =>
      tab ? `/admin/playbook?key=${encodeURIComponent(tab.key)}` : "/admin/playbook",
    []
  );
  useDocumentUrlSync({ active: activeTab, buildUrl: documentSearch });

  const handleOpenKey = useCallback(
    (key: string) => {
      void openObject(key);
    },
    [openObject]
  );

  const toggleCheck = useCallback((key: string) => {
    setCheckedKeys((current) =>
      current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]
    );
  }, []);

  const updateActiveContent = (text: string) => {
    if (!activeTabId) return;
    setTabs((current) =>
      current.map((tab) => (tab.id === activeTabId ? { ...tab, content: text, dirty: true } : tab))
    );
  };

  const updateActiveMode = (mode: PlaybookTab["mode"]) => {
    if (!activeTabId) return;
    setTabs((current) => current.map((tab) => (tab.id === activeTabId ? { ...tab, mode } : tab)));
  };

  const create = (input: PlaybookCreateRequest) =>
    void run(async () => {
      const created = await adminApi.createPlaybookObject(input);
      await refresh();
      await openObject(created.key);
    });

  const save = () =>
    void run(async () => {
      if (!activeTab) return;
      const prepared = prepareDocumentWrite(activeTab.content, { fixFrontmatterStyle: false });
      if (!prepared.ok) {
        throw new Error(
          prepared.diagnostics
            .filter((diagnostic) => diagnostic.severity === "error")
            .map((diagnostic) => diagnostic.message)
            .join("；") || "Frontmatter 里有错误，修复后才能保存。"
        );
      }
      const frontmatter = { ...prepared.document.frontmatter };
      if (activeTab.kind === "project") {
        delete frontmatter.catalog_visibility;
        delete frontmatter.source_visibility;
      }
      let body = prepared.document.body;
      let savedContent = prepared.document.content;
      if (activeTab.mode === "wysiwyg") {
        const baseBody = parseFrontmatterDocument(activeTab.baseContent).body;
        const spliced = spliceMarkdownBlocks(baseBody, prepared.document.body);
        if (!spliced.ok) throw new Error(`${spliced.reason}。请切换到 Source 模式保存。`);
        if (spliced.body !== prepared.document.body) {
          body = spliced.body;
          savedContent = updateDocumentBody(prepared.document.content, body);
        }
      }
      await adminApi.updatePlaybookObject(activeTab.kind, activeTab.slug, {
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
        frontmatter,
        body,
      });
      savedContentRef.current.set(activeTab.id, savedContent);
      setTabs((current) =>
        current.map((tab) => {
          if (tab.id !== activeTab.id) return tab;
          return tab.content === prepared.document.content
            ? { ...tab, content: savedContent, baseContent: savedContent, dirty: false }
            : tab;
        })
      );
      showAdminToast("success", "Playbook 草稿已保存。");
    });

  const move = (toSlug: string) =>
    void run(async () => {
      if (!activeTab) return;
      const moved = await adminApi.movePlaybookObject(activeTab.kind, activeTab.slug, {
        toSlug,
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
      });
      const previousId = activeTab.id;
      setTabs((current) =>
        current.map((tab) =>
          tab.id === previousId
            ? { ...tab, id: moved.key, key: moved.key, slug: moved.slug, label: moved.key }
            : tab
        )
      );
      setActiveTabId(moved.key);
    });

  const remove = () =>
    void run(async () => {
      if (!activeTab) return;
      await adminApi.deletePlaybookObject(activeTab.kind, activeTab.slug, {
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
      });
      const removedId = activeTab.id;
      const remaining = tabs.filter((tab) => tab.id !== removedId);
      setTabs(remaining);
      setActiveTabId(remaining[remaining.length - 1]?.id ?? null);
    });

  const saveRecord = (record: Record<string, unknown>) =>
    void run(async () => {
      if (!activeTab) return;
      await adminApi.updatePlaybookObject(activeTab.kind, activeTab.slug, {
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
        record,
      });
    });

  const publish = () =>
    void run(async () => {
      const entries = checkedKeys
        .map((key) => {
          const parsed = parseSelectedKey(key);
          return parsed ? { key, ...parsed } : null;
        })
        .filter(
          (entry): entry is { key: string; kind: PlaybookObjectKind; slug: string } =>
            entry !== null
        );
      if (entries.length === 0) return;
      const result = await adminApi.publishPlaybook(
        {
          objects: entries.map((entry) => ({
            ...entry,
            resolutions: (
              publishResult?.objects.find((item) => item.key === entry.key)?.error?.conflicts ?? []
            ).map((conflict) => ({
              conflictId: conflict.id,
              choice: resolutions[conflict.id] ?? "local",
            })),
          })),
        },
        trackProgress("publish")
      );
      setPublishResult(result);
      if (result.status === "published") {
        setCheckedKeys([]);
        setResolutions({});
      }
    });

  const resolve = (conflictId: string, choice: PlaybookMergeChoice) =>
    setResolutions((current) => ({ ...current, [conflictId]: choice }));

  const writeResource = (input: { path: string; text: string }) =>
    void run(async () => {
      if (!activeTab) return;
      await adminApi.writePlaybookResource(activeTab.kind, activeTab.slug, {
        path: input.path,
        text: input.text,
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
      });
      setResourceRevision((current) => current + 1);
    });

  const deleteResource = (path: string) =>
    void run(async () => {
      if (!activeTab) return;
      await adminApi.deletePlaybookResource(activeTab.kind, activeTab.slug, {
        path,
        baseHash: detail?.baseHash ?? undefined,
        baseCommit: detail?.baseCommit ?? undefined,
      });
      setResourceRevision((current) => current + 1);
    });

  const uploadAsset: PlaybookTabUpload = async (tab, path, body, contentType) => {
    const bytes = new Uint8Array(await body.arrayBuffer());
    const base64 = bytesToBase64(bytes);
    await adminApi.writePlaybookResource(tab.kind, tab.slug, {
      path,
      base64,
      baseHash: detail?.baseHash ?? undefined,
      baseCommit: detail?.baseCommit ?? undefined,
    });
    await refresh();
    return { runtimeUrl: `data:${contentType};base64,${base64}` };
  };

  const pending =
    actionPending ||
    objectsQuery.isFetching ||
    previewQuery.isFetching ||
    statusQuery.isFetching ||
    Boolean(openingKey);

  return (
    <PlaybookWorkspace
      objects={objects}
      status={statusQuery.data ?? null}
      detail={detail}
      preview={previewQuery.data ?? null}
      tabs={tabs}
      activeTabId={activeTabId}
      setTabs={setTabs}
      setActiveTabId={setActiveTabId}
      checkedKeys={checkedKeys}
      previewMode={previewMode}
      loading={objectsQuery.isLoading}
      detailLoading={detailQuery.isLoading}
      previewLoading={previewQuery.isLoading}
      pending={pending}
      savePending={actionPending}
      resourceRevision={resourceRevision}
      error={
        actionError ??
        (objectsQuery.isError ? getPlaybookErrorMessage(objectsQuery.error) : null) ??
        (detailQuery.isError ? getPlaybookErrorMessage(detailQuery.error) : null)
      }
      publishResult={publishResult}
      sourceProgress={sourceProgress}
      resolutions={resolutions}
      onOpen={handleOpenKey}
      onToggleCheck={toggleCheck}
      onContentChange={updateActiveContent}
      onModeChange={updateActiveMode}
      onPreviewModeChange={setPreviewMode}
      onSave={save}
      onMove={move}
      onDelete={remove}
      onSaveRecord={saveRecord}
      onPublish={publish}
      onResolve={resolve}
      onCreate={create}
      onWriteResource={writeResource}
      onDeleteResource={deleteResource}
      onUploadAsset={uploadAsset}
      onRefresh={() => void refresh()}
      documentSearch={documentSearch}
    />
  );
}
