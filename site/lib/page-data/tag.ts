import { matchesTag } from "@/lib/tag-directory";
import { buildTagHref, readTagRoutePath } from "@/lib/tag-href";
import { getPlaybookEdition } from "../playbook";
import { getProjectBySlug } from "../projects";
import { getSnapshot, pickTagIconSvg } from "../public-site";
import type { PageContext } from "../route-data-utils";
import { PublicRouteNotFound, timelinePreviews } from "../route-data-utils";
import { toPublicSitePath } from "../runtime-urls";
export async function loadtag(Astro: PageContext) {
  const snapshot = await getSnapshot();
  const summaryFromProps = (Astro.props as { summary?: (typeof snapshot.tags.summaries)[number] })
    .summary;
  const tagPath = readTagRoutePath(Astro.url.pathname, toPublicSitePath("/tags") ?? "/tags");
  const summary =
    summaryFromProps ??
    snapshot.tags.summaries.find(
      (candidate) => candidate.segments.join("/") === tagPath || candidate.name === tagPath
    );
  if (!summary) throw new PublicRouteNotFound();
  const items = timelinePreviews(snapshot.tags.timelines[summary.name] ?? []);
  const projects = (snapshot.tags.projectsByTag?.[summary.name] ?? []).flatMap((slug) => {
    const project = getProjectBySlug(slug);
    return project ? [project] : [];
  });
  const breadcrumbs = summary.segments.map((segment, index) => ({
    label: segment,
    href: toPublicSitePath(buildTagHref(summary.segments.slice(0, index + 1).join("/"))),
  }));
  const { iconId, iconSvg } = pickTagIconSvg(
    summary.name,
    snapshot.tags.tagIconMap,
    snapshot.tags.tagIconSvgMap
  );
  const description = snapshot.tags.tagDescriptionMap?.[summary.name] ?? null;
  let playbookTopics: Array<{ slug: string; token: string }> = [];
  let playbookProjects: Array<{ slug: string; name: string }> = [];
  try {
    const edition = await getPlaybookEdition();
    playbookTopics = (edition?.catalog.snapshot.topics ?? []).filter((topic) =>
      matchesTag(summary.name, topic.categories)
    );
    playbookProjects = (edition?.catalog.snapshot.projects ?? []).filter((project) =>
      matchesTag(summary.name, project.tags)
    );
  } catch (error) {
    console.warn("[tags] Playbook sections unavailable", {
      tag: summary.name,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return {
    summaryFromProps,
    tagPath,
    summary,
    description,
    items,
    projects,
    playbookTopics,
    playbookProjects,
    breadcrumbs,
    iconId,
    iconSvg,
  };
}
