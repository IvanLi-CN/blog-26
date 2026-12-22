import { matchesTag } from "@/lib/tag-directory";
import { buildTagHref, readTagRoutePath } from "@/lib/tag-href";
import { getProjectBySlug } from "../projects";
import { getSnapshot, pickTagIconSvg } from "../public-site";
import type { PageContext } from "../route-data-utils";
import { PublicRouteNotFound, timelinePreviews } from "../route-data-utils";
import { toPublicSitePath } from "../runtime-urls";

export function selectTagPlaybookSections(
  snapshot: Awaited<ReturnType<typeof getSnapshot>>,
  tagPath: string
) {
  const playbook = snapshot.tags.playbook ?? { topics: [], projects: [] };
  return {
    playbookTopics: playbook.topics
      .filter((topic) => matchesTag(tagPath, topic.categories))
      .map((topic) => ({ slug: topic.slug, token: topic.title ?? topic.slug })),
    playbookProjects: playbook.projects
      .filter((project) => matchesTag(tagPath, project.tags))
      .map((project) => ({ slug: project.slug, name: project.name ?? project.slug })),
  };
}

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
  const { playbookTopics, playbookProjects } = selectTagPlaybookSections(snapshot, summary.name);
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
