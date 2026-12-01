import { encodeJson } from "@/lib/playbook/manifest";
import { getPlaybookPolicies } from "@/lib/playbook/navigation";
import { buildPublicErrorBody } from "@/lib/public-error-presets";
import type { PlaybookStoredSnapshot } from "../services/playbook-snapshot-store";

function publicSearch(current: PlaybookStoredSnapshot) {
  const { generated_at: _generatedAt, ...search } = current.search;
  return search;
}

/**
 * Serve the adopted public projection.
 *
 * Legacy `edition` / `sourceReleaseId` / `sourceTag` selectors stay accepted and
 * ignored: a public read always observes the currently adopted version, so an
 * unknown selector can never resolve to an older one.
 */
export function handlePlaybookRequest(
  request: Request,
  path: string,
  current: PlaybookStoredSnapshot | null
) {
  if (request.method !== "GET")
    return Response.json(buildPublicErrorBody({ status: 405 }), {
      status: 405,
      headers: { allow: "GET" },
    });
  const url = new URL(request.url);
  if (!current)
    return Response.json(buildPublicErrorBody({ code: "SERVICE_UNAVAILABLE", status: 503 }), {
      status: 503,
    });

  if (path === "/playbook/search-index")
    return new Response(encodeJson(publicSearch(current)), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  const policy = getPlaybookPolicies(current.catalog).find(
    (item) => item.summary.slug === url.searchParams.get("policy")
  );
  const resourcePath = url.searchParams.get("path");
  const content =
    policy &&
    (resourcePath === "SKILL.md"
      ? `---\n${JSON.stringify(policy.frontmatter, null, 2)}\n---\n\n${policy.instruction_markdown}\n`
      : policy.resources.find((item) => item.path === resourcePath)?.content);
  if (content === undefined || !policy) return new Response("Resource not found", { status: 404 });
  return new Response(content, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
