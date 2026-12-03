import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import type { DocumentSession, WorkspaceTab } from "./document-types";
import { useDocumentSession } from "./use-document-session";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

afterEach(() => {
  cleanup();
});

function Probe({
  initial,
  onSession,
}: {
  initial: WorkspaceTab[];
  onSession: (session: DocumentSession<WorkspaceTab>) => void;
}) {
  const [documents, setDocuments] = useState(initial);
  const [activeId, setActiveId] = useState(initial[0]?.id ?? null);
  const session = useDocumentSession({
    documents,
    setDocuments,
    activeId,
    setActiveId,
  });
  onSession(session);
  return (
    <div>
      <span data-testid="state">{`${documents.length}:${activeId ?? "none"}`}</span>
      <button type="button" data-testid="close-a" onClick={() => session.requestClose("a")}>
        close a
      </button>
      <button type="button" data-testid="close-b" onClick={() => session.requestClose("b")}>
        close b
      </button>
      <button type="button" data-testid="confirm" onClick={() => session.confirmClose()}>
        confirm
      </button>
      <button type="button" data-testid="cancel" onClick={() => session.cancelClose()}>
        cancel
      </button>
    </div>
  );
}

describe("useDocumentSession", () => {
  test("guards a dirty tab until the close is confirmed", () => {
    let session: DocumentSession<WorkspaceTab> | null = null;
    const view = render(
      <Probe
        initial={[{ id: "a", label: "A", dirty: true }]}
        onSession={(value) => {
          session = value;
        }}
      />
    );
    fireEvent.click(view.getByTestId("close-a"));
    expect(view.getByTestId("state").textContent).toBe("1:a");
    expect(session?.closeTarget?.id).toBe("a");

    fireEvent.click(view.getByTestId("cancel"));
    expect(session?.closeTarget).toBeNull();
    expect(view.getByTestId("state").textContent).toBe("1:a");

    fireEvent.click(view.getByTestId("close-a"));
    fireEvent.click(view.getByTestId("confirm"));
    expect(view.getByTestId("state").textContent).toBe("0:none");
  });

  test("closes a clean tab and activates the remaining document", () => {
    const view = render(
      <Probe
        initial={[
          { id: "a", label: "A", dirty: false },
          { id: "b", label: "B", dirty: false },
        ]}
        onSession={() => undefined}
      />
    );
    fireEvent.click(view.getByTestId("close-a"));
    expect(view.getByTestId("state").textContent).toBe("1:b");
  });
});
