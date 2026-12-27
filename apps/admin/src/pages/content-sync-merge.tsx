import { Link, useParams } from "@tanstack/react-router";
import { Button } from "~/components/ui";
import { ContentMergePage } from "~/pages/content-merge";

export function ContentSyncMergePage() {
  const params: unknown = useParams({ strict: false });
  const source =
    typeof params === "object" &&
    params !== null &&
    "source" in params &&
    params.source === "playbook"
      ? "playbook"
      : "blog";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav
          aria-label="面包屑"
          className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        >
          <Link to="/content-sync" className="hover:text-foreground">
            内容同步
          </Link>
          <span aria-hidden="true">/</span>
          <span className="text-foreground">差异与合并</span>
        </nav>
        <Button asChild variant="outline" size="sm">
          <Link to="/content-sync">← 返回内容同步</Link>
        </Button>
      </div>
      <ContentMergePage key={source} embedded source={source} />
    </div>
  );
}
