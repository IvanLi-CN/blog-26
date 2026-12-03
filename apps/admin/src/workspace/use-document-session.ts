import { type Dispatch, type SetStateAction, useCallback, useMemo, useState } from "react";
import type { DocumentSession, WorkspaceTab } from "./document-types";

/**
 * Shared tab state machine: activation, in-place updates, and the
 * close-guard flow that all document workspaces use.
 */
export function useDocumentSession<T extends WorkspaceTab>({
  documents,
  setDocuments,
  activeId,
  setActiveId,
}: {
  documents: T[];
  setDocuments: Dispatch<SetStateAction<T[]>>;
  activeId: string | null;
  setActiveId: Dispatch<SetStateAction<string | null>>;
}): DocumentSession<T> {
  const [closeTargetId, setCloseTargetId] = useState<string | null>(null);

  const active = useMemo(
    () => documents.find((document) => document.id === activeId) ?? null,
    [documents, activeId]
  );
  const closeTarget = useMemo(
    () => documents.find((document) => document.id === closeTargetId) ?? null,
    [documents, closeTargetId]
  );

  const activate = useCallback(
    (id: string | null) => {
      setActiveId(id);
    },
    [setActiveId]
  );

  const remove = useCallback(
    (id: string) => {
      const remaining = documents.filter((document) => document.id !== id);
      setDocuments(remaining);
      if (activeId === id) {
        setActiveId(remaining[remaining.length - 1]?.id ?? null);
      }
    },
    [activeId, documents, setActiveId, setDocuments]
  );

  const requestClose = useCallback(
    (id: string) => {
      const target = documents.find((document) => document.id === id);
      if (!target) return;
      if (target.dirty) {
        setCloseTargetId(id);
        return;
      }
      remove(id);
    },
    [documents, remove]
  );

  const confirmClose = useCallback(() => {
    if (closeTargetId) {
      remove(closeTargetId);
    }
    setCloseTargetId(null);
  }, [closeTargetId, remove]);

  const cancelClose = useCallback(() => {
    setCloseTargetId(null);
  }, []);

  return {
    documents,
    active,
    activate,
    remove,
    requestClose,
    confirmClose,
    cancelClose,
    closeTarget,
  };
}
