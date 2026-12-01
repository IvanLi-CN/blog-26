import { useEffect } from "react";

/**
 * Keep the active document reflected in the owning route's search string.
 * `buildUrl` returns null when the current document must not rewrite the URL
 * (for example an unsaved article identity).
 */
export function useDocumentUrlSync<T>({
  active,
  buildUrl,
}: {
  active: T | null;
  buildUrl: (active: T | null) => string | null;
}) {
  useEffect(() => {
    const next = buildUrl(active);
    if (next === null) return;
    const current = `${window.location.pathname}${window.location.search}`;
    if (next !== current) {
      window.history.replaceState(null, "", next);
    }
  }, [active, buildUrl]);
}
