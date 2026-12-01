export function PublicMemoComposerIsland() {
  return null;
}

export function PublicMemoDetailControlsIsland(_props?: {
  slug?: string;
  initialMemo?: unknown;
  initialIsAdmin?: boolean;
  initialClippingArticle?: unknown;
  hideChat?: boolean;
}) {
  return null;
}

export function usePublicMemoAuth(_initialIsAdmin = false) {
  return {
    user: null,
    isAdmin: false,
    isLoading: false,
    isResolved: true,
    isInitialAuthPending: false,
    refetch: () => undefined,
  };
}
