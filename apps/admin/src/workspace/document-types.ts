import type { FrontmatterDiagnostic } from "@/lib/frontmatter-document";

/** Minimal shape shared by every document tab in the admin workspace. */
export type WorkspaceTab = {
  id: string;
  label: string;
  dirty: boolean;
  temporary?: boolean;
};

export type DocumentSession<T extends WorkspaceTab> = {
  documents: T[];
  active: T | null;
  activate: (id: string | null) => void;
  remove: (id: string) => void;
  requestClose: (id: string) => void;
  confirmClose: () => void;
  cancelClose: () => void;
  closeTarget: T | null;
};

export type PreparedDocument = {
  content: string;
  frontmatter: Record<string, unknown>;
  frontmatterText: string;
  body: string;
  fixedFields: string[];
  diagnostics: FrontmatterDiagnostic[];
};

/**
 * The only data boundary between the shared workspace and a content domain.
 * The workspace calls `save` and `documentSearch`; the page owns `load` and
 * optional domain actions so no query or API type crosses the boundary.
 */
export type WorkspaceAdapter<T extends WorkspaceTab> = {
  load: (id: string) => Promise<void> | void;
  save: (document: T) => Promise<void> | void;
  documentSearch: (document: T | null) => string | null;
  remove?: (document: T) => Promise<void> | void;
  uploadAsset?: (
    document: T,
    path: string,
    body: Blob,
    contentType: string
  ) => Promise<{ runtimeUrl?: string }>;
};

export type PrepareDocumentResult =
  | { ok: true; document: PreparedDocument }
  | { ok: false; diagnostics: FrontmatterDiagnostic[] };
