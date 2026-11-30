import { z } from "zod";

export const PLAYBOOK_REPOSITORY = "IvanLi-CN/style-playbook-skills";
export const PLAYBOOK_PUBLIC_POINTER_URL = "https://ivanli.cc/_content/playbook/manifest.json";
export const PLAYBOOK_PUBLIC_BUNDLE_NAME = "playbook-public.tar.gz";
export const PLAYBOOK_PUBLIC_MANIFEST_NAME = "playbook-public-manifest.json";
export const PLAYBOOK_SUPPLEMENT_BUNDLE_NAME = "playbook-private-supplement.tar.gz";
export const PLAYBOOK_SUPPLEMENT_MANIFEST_NAME = "playbook-private-supplement-manifest.json";
export const PLAYBOOK_MAX_MANIFEST_BYTES = 64 * 1024;
export const PLAYBOOK_MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
export const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const commitSchema = z.string().regex(/^[a-f0-9]{40}$/);
export const stableTagSchema = z.string().regex(/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
export const githubRepositorySchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u, "Invalid GitHub repository");
export const githubRefSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => ![...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127),
    "Invalid GitHub ref"
  );
export const slugSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/);
export const safePathSchema = z
  .string()
  .min(1)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\\") &&
      path.split("/").every((part) => part !== "" && part !== "." && part !== "..") &&
      ![...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127),
    "Unsafe path"
  );

const text = z.string().max(16 * 1024 * 1024);
const nullableText = text.nullish();
const normalizedKey = (key: string) => key.replace(/[^a-z0-9]/giu, "").toLowerCase();
const credentialTerms = new Set([
  "auth",
  "authorization",
  "credential",
  "credentials",
  "password",
  "passwd",
  "secret",
  "token",
  "pat",
]);
function isCredentialKey(key: string) {
  const terms = key
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u);
  return (
    terms.some((term) => credentialTerms.has(term)) ||
    /(?:token|secret|password|passwd|credentials?|apikey|privatekey|authorization)$/u.test(
      normalizedKey(key)
    )
  );
}
const sectionSchema = z.strictObject({
  id: z
    .string()
    .min(1)
    .regex(/^[^/#\s]+$/u)
    .refine(
      (value) => ![...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    ),
  title: text,
  markdown: text,
});
// Mirrors the upstream public metadata boundary; prose remains exporter-owned.
const privateMetadataKeys = new Set([
  "catalogcategories",
  "sourceurl",
  "sourcerepo",
  "repositoryurl",
  "repourl",
  "repopath",
  "checkoutpath",
  "managedcheckoutpath",
  "projectsmanifestdir",
  "manifestdir",
  "rawoutput",
  "rawexcerpt",
  "excerpt",
  "line",
  "sessionlog",
  "sessionlogpath",
  "stacktrace",
  "prompt",
  "finalmessage",
  "finalmessageexcerpt",
  "event",
  "events",
  "eventtype",
  "payloadjson",
  "threadid",
  "selectedproject",
  "selectedprojectslugs",
  "selectedreference",
  "selectedreferences",
  "messages",
  "errormessage",
  "metadata",
  "stdout",
  "stderr",
  "log",
  "logs",
  "code",
  "snippet",
  "rawcode",
  "sourcecode",
  "fingerprintdoc",
  "apikey",
  "accesstoken",
  "privatekey",
  "password",
  "secret",
]);
const metadataSchema = z.strictObject({
  key: text.refine(
    (key) => !privateMetadataKeys.has(normalizedKey(key)) && !isCredentialKey(key),
    "Internal metadata field"
  ),
  value: text,
});
const projectRefSchema = z.strictObject({ slug: slugSchema, name: text });
const projectSchema = z.strictObject({
  slug: slugSchema,
  name: text,
  description: nullableText,
  source: text,
  tags: z.array(text),
  snapshot_exists: z.boolean(),
  catalog_visibility: z.literal("public"),
  source_visibility: z.enum(["public", "private"]),
  created_at: nullableText,
  updated_at: nullableText,
});
const topicSchema = z.strictObject({
  slug: slugSchema,
  token: text,
  description: nullableText,
  categories: z.array(text),
  project_count: z.number().int().nonnegative(),
  related_projects: z.array(projectRefSchema),
  catalog_visibility: z.literal("public"),
});
const resourceSchema = z.strictObject({ path: safePathSchema, kind: text, content: text });
const policySchema = z.strictObject({
  summary: z.strictObject({
    slug: slugSchema,
    name: text,
    description: text,
    primary_topic: slugSchema,
    policy_dependencies: z.array(slugSchema),
  }),
  frontmatter: z.record(z.string(), z.unknown()),
  instruction_markdown: text,
  resources: z.array(resourceSchema),
});
export const catalogSchema = z.strictObject({
  snapshot: z.strictObject({
    index: z.strictObject({
      generated_at: z.string().datetime({ offset: true }),
      project_count: z.number().int().nonnegative(),
      topic_count: z.number().int().nonnegative(),
    }),
    projects: z.array(projectSchema),
    topics: z.array(topicSchema),
  }),
  project_details: z.array(
    z.strictObject({
      item: projectSchema,
      title: text,
      doc_metadata: z.array(metadataSchema),
      stack: z.unknown(),
      preamble: text,
      sections: z.array(sectionSchema),
    })
  ),
  topic_details: z.array(
    z.strictObject({
      item: topicSchema,
      doc_metadata: z.array(metadataSchema),
      preamble: text,
      sections: z.array(sectionSchema),
      policy_skills: z.array(policySchema),
    })
  ),
});
const searchDocumentSchema = z.strictObject({
  id: text.min(1),
  kind: z.enum(["command", "page", "section"]),
  title: text,
  subtitle: nullableText,
  body: text,
  route: text,
  section_id: nullableText,
  keywords: z.array(text),
  command_id: nullableText,
});
export const searchSchema = z.strictObject({
  generated_at: z.string().datetime({ offset: true }),
  documents: z.array(searchDocumentSchema),
});
export const sourceSchema = z.strictObject({
  repository: z.literal(PLAYBOOK_REPOSITORY),
  releaseId: z.string().regex(/^[1-9]\d*$/),
  tag: stableTagSchema,
  commit: commitSchema,
  publishedAt: z.string().datetime({ offset: true }),
});
export const bundleSchema = z.strictObject({
  name: z.enum([PLAYBOOK_PUBLIC_BUNDLE_NAME, PLAYBOOK_SUPPLEMENT_BUNDLE_NAME]),
  sha256: digestSchema,
  size: z.number().int().positive().max(PLAYBOOK_MAX_BUNDLE_BYTES),
});
export const fileSchema = z.strictObject({
  path: safePathSchema,
  sha256: digestSchema,
  size: z
    .number()
    .int()
    .nonnegative()
    .max(32 * 1024 * 1024),
});
export const manifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  source: sourceSchema,
  bundle: bundleSchema,
  files: z.array(fileSchema).length(2),
});
export const editionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  editionDigest: digestSchema,
  rendererCommit: commitSchema,
  contentSnapshotIdentity: digestSchema,
  sourceTimestamp: z.number().int().nonnegative().safe().optional(),
  source: sourceSchema,
  bundle: bundleSchema.extend({ name: z.literal(PLAYBOOK_PUBLIC_BUNDLE_NAME) }),
  files: z.array(fileSchema).length(3),
  generatedAt: z.string().datetime({ offset: true }),
  previous: z.strictObject({ tag: stableTagSchema, editionDigest: digestSchema }).optional(),
});

const publicExportFileSchema = z.strictObject({
  path: z.enum(["catalog.json", "search-documents.json"]),
  sha256: digestSchema,
  size: z
    .number()
    .int()
    .nonnegative()
    .max(32 * 1024 * 1024),
});

export const githubPublicExportManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  contentHash: digestSchema,
  files: z.tuple([publicExportFileSchema, publicExportFileSchema]),
});

export const githubSourceRevisionSchema = z.strictObject({
  provider: z.literal("github"),
  repository: githubRepositorySchema,
  ref: githubRefSchema,
  commit: commitSchema,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isLegacyPublicCatalog(value: unknown) {
  if (!isRecord(value) || !isRecord(value.snapshot)) return false;
  const snapshot = value.snapshot;
  const snapshotProjects = Array.isArray(snapshot.projects) ? snapshot.projects : [];
  const projectDetails = Array.isArray(value.project_details) ? value.project_details : [];
  const snapshotTopics = Array.isArray(snapshot.topics) ? snapshot.topics : [];
  const topicDetails = Array.isArray(value.topic_details) ? value.topic_details : [];
  const hasLegacyVisibility = [...snapshotProjects, ...projectDetails].some((item) => {
    const project = isRecord(item) && isRecord(item.item) ? item.item : item;
    return isRecord(project) && Object.hasOwn(project, "visibility");
  });
  const hasLegacyTopics = [...snapshotTopics, ...topicDetails].some((item) => {
    const topic = isRecord(item) && isRecord(item.item) ? item.item : item;
    return isRecord(topic) && !Object.hasOwn(topic, "catalog_visibility");
  });
  return hasLegacyVisibility || (snapshotProjects.length === 0 && hasLegacyTopics);
}

function normalizeLegacyPublicCatalog(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.snapshot)) return value;
  if (!isLegacyPublicCatalog(value)) return value;

  const normalized = structuredClone(value) as Record<string, unknown>;
  const normalizedSnapshot = normalized.snapshot as Record<string, unknown>;
  const normalizeProject = (value: unknown) => {
    if (!isRecord(value)) return;
    const hasLegacyVisibility = Object.hasOwn(value, "visibility");
    if (hasLegacyVisibility) {
      if (value.visibility !== null && value.visibility !== "public")
        throw new Error("Legacy public catalog contains non-public project visibility");
      delete value.visibility;
    }
    if (!Object.hasOwn(value, "catalog_visibility")) {
      if (!hasLegacyVisibility)
        throw new Error("Legacy public catalog project visibility is missing");
      value.catalog_visibility = "public";
    }
    if (!Object.hasOwn(value, "source_visibility"))
      value.source_visibility = value.source === "private" ? "private" : "public";
  };
  const normalizeTopic = (value: unknown) => {
    if (isRecord(value) && !Object.hasOwn(value, "catalog_visibility"))
      value.catalog_visibility = "public";
  };
  const normalizeDetailPreamble = (value: unknown) => {
    if (isRecord(value) && !Object.hasOwn(value, "preamble")) value.preamble = "";
  };

  for (const project of Array.isArray(normalizedSnapshot.projects)
    ? normalizedSnapshot.projects
    : [])
    normalizeProject(project);
  for (const detail of Array.isArray(normalized.project_details)
    ? normalized.project_details
    : []) {
    if (isRecord(detail)) normalizeProject(detail.item);
    normalizeDetailPreamble(detail);
  }
  for (const topic of Array.isArray(normalizedSnapshot.topics) ? normalizedSnapshot.topics : [])
    normalizeTopic(topic);
  for (const detail of Array.isArray(normalized.topic_details) ? normalized.topic_details : []) {
    if (isRecord(detail)) normalizeTopic(detail.item);
    normalizeDetailPreamble(detail);
  }
  return normalized;
}

function stripInternalDocMetadata(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const normalized = structuredClone(value) as Record<string, unknown>;
  for (const key of ["project_details", "topic_details"]) {
    const details = normalized[key];
    if (!Array.isArray(details)) continue;
    for (const detail of details) {
      if (!isRecord(detail) || !Array.isArray(detail.doc_metadata)) continue;
      detail.doc_metadata = detail.doc_metadata.filter((entry) => {
        if (!isRecord(entry) || typeof entry.key !== "string") return true;
        return !privateMetadataKeys.has(normalizedKey(entry.key)) && !isCredentialKey(entry.key);
      });
    }
  }
  return normalized;
}

export interface PublicCatalogOptions {
  stripInternalMetadata?: boolean;
}

export function assertPublicCatalog(value: unknown, options: PublicCatalogOptions = {}) {
  const catalogInput = options.stripInternalMetadata ? stripInternalDocMetadata(value) : value;
  const catalog = catalogSchema.parse(normalizeLegacyPublicCatalog(catalogInput));
  // Fixed objects are strict schemas; arbitrary public records share the metadata boundary.
  for (const project of catalog.project_details) rejectInternalFields(project.stack);
  for (const topic of catalog.topic_details)
    for (const policy of topic.policy_skills) rejectInternalFields(policy.frontmatter);
  unique(catalog.snapshot.projects.map((item) => item.slug));
  unique(catalog.snapshot.topics.map((item) => item.slug));
  unique(catalog.project_details.map((item) => item.item.slug));
  unique(catalog.topic_details.map((item) => item.item.slug));
  if (
    catalog.snapshot.index.project_count !== catalog.snapshot.projects.length ||
    catalog.snapshot.index.topic_count !== catalog.snapshot.topics.length
  )
    throw new Error("Catalog counts do not match");
  const projects = new Map(catalog.snapshot.projects.map((item) => [item.slug, item]));
  const topics = new Map(catalog.snapshot.topics.map((item) => [item.slug, item]));
  for (const project of catalog.snapshot.projects) {
    if (
      (project.source_visibility === "private" && project.source !== "private") ||
      (project.source_visibility === "public" && project.source === "private")
    )
      throw new Error("Public project source visibility mismatch");
  }
  if (
    catalog.project_details.length !== projects.size ||
    catalog.topic_details.length !== topics.size
  )
    throw new Error("Catalog details are incomplete");
  for (const detail of catalog.project_details) {
    if (JSON.stringify(projects.get(detail.item.slug)) !== JSON.stringify(detail.item))
      throw new Error("Project detail identity mismatch");
    unique(detail.sections.map((section) => section.id));
  }
  const policies = catalog.topic_details.flatMap((detail) => detail.policy_skills);
  unique(policies.map((policy) => policy.summary.slug));
  const policySlugs = new Set(policies.map((policy) => policy.summary.slug));
  for (const detail of catalog.topic_details) {
    if (JSON.stringify(topics.get(detail.item.slug)) !== JSON.stringify(detail.item))
      throw new Error("Topic detail identity mismatch");
    unique(detail.sections.map((section) => section.id));
    unique(detail.item.related_projects.map((project) => project.slug));
    if (
      detail.item.project_count !== detail.item.related_projects.length ||
      detail.item.related_projects.some(
        (project) => projects.get(project.slug)?.name !== project.name
      )
    )
      throw new Error("Topic has invalid project references");
    for (const policy of detail.policy_skills) {
      if (policy.frontmatter.visibility !== "public")
        throw new Error("Non-public policy in public catalog");
      if (
        policy.summary.primary_topic !== detail.item.slug ||
        policy.summary.policy_dependencies.some((slug) => !policySlugs.has(slug))
      )
        throw new Error("Policy has invalid public dependencies");
      unique(policy.resources.map((resource) => resource.path));
      if (
        policy.resources.some(
          (resource) =>
            resource.path === "SKILL.md" ||
            resource.path.startsWith("SKILL.md/") ||
            policy.resources.some((other) => other.path.startsWith(`${resource.path}/`))
        )
      )
        throw new Error("Policy resource path collision");
    }
  }
  return catalog;
}

export const supplementSourceMetadataSchema = z.strictObject({
  project_slug: slugSchema,
  source: text,
  source_visibility: z.literal("private"),
});

export const relationEdgeSchema = z.strictObject({
  topic_slug: slugSchema,
  project_slug: slugSchema,
  project_name: text,
});

export const publicRelationIndexSchema = z.strictObject({
  projects: z.array(projectRefSchema),
  topics: z.array(
    z.strictObject({
      slug: slugSchema,
      related_projects: z.array(projectRefSchema),
    })
  ),
});
export type PlaybookPublicRelationIndex = z.infer<typeof publicRelationIndexSchema>;

export const supplementProjectSchema = z.strictObject({
  slug: slugSchema,
  name: text,
  description: nullableText,
  source: text,
  tags: z.array(text),
  snapshot_exists: z.boolean(),
  catalog_visibility: z.literal("private"),
  source_visibility: z.enum(["public", "private"]),
  created_at: nullableText,
  updated_at: nullableText,
});

export const supplementTopicSchema = z.strictObject({
  slug: slugSchema,
  token: text,
  description: nullableText,
  categories: z.array(text),
  project_count: z.number().int().nonnegative(),
  related_projects: z.array(projectRefSchema),
  catalog_visibility: z.literal("private"),
});

export const supplementCatalogSchema = z.strictObject({
  snapshot: z.strictObject({
    index: z.strictObject({
      generated_at: z.string().datetime({ offset: true }),
      project_count: z.number().int().nonnegative(),
      topic_count: z.number().int().nonnegative(),
    }),
    projects: z.array(supplementProjectSchema),
    topics: z.array(supplementTopicSchema),
  }),
  project_details: z.array(
    z.strictObject({
      item: supplementProjectSchema,
      title: text,
      doc_metadata: z.array(metadataSchema),
      stack: z.unknown(),
      preamble: text,
      sections: z.array(sectionSchema),
    })
  ),
  topic_details: z.array(
    z.strictObject({
      item: supplementTopicSchema,
      doc_metadata: z.array(metadataSchema),
      preamble: text,
      sections: z.array(sectionSchema),
    })
  ),
  private_source_metadata: z.array(supplementSourceMetadataSchema),
  relation_edges: z.array(relationEdgeSchema),
});

export function assertSupplementCatalog(value: unknown) {
  const catalog = supplementCatalogSchema.parse(value);
  unique(catalog.snapshot.projects.map((item) => item.slug));
  unique(catalog.snapshot.topics.map((item) => item.slug));
  unique(catalog.project_details.map((item) => item.item.slug));
  unique(catalog.topic_details.map((item) => item.item.slug));
  unique(catalog.private_source_metadata.map((item) => item.project_slug));
  const projects = new Map(catalog.snapshot.projects.map((item) => [item.slug, item]));
  const topics = new Map(catalog.snapshot.topics.map((item) => [item.slug, item]));
  for (const project of catalog.snapshot.projects) {
    if (
      (project.source_visibility === "private" && project.source !== "private") ||
      (project.source_visibility === "public" && project.source === "private")
    )
      throw new Error("Supplement project source visibility mismatch");
  }
  if (
    catalog.snapshot.index.project_count !== catalog.snapshot.projects.length ||
    catalog.snapshot.index.topic_count !== catalog.snapshot.topics.length ||
    catalog.project_details.length !== projects.size ||
    catalog.topic_details.length !== topics.size
  )
    throw new Error("Supplement catalog counts or details are incomplete");
  for (const detail of catalog.project_details) {
    if (JSON.stringify(projects.get(detail.item.slug)) !== JSON.stringify(detail.item))
      throw new Error("Supplement project detail identity mismatch");
    rejectInternalFields(detail.stack);
    unique(detail.sections.map((section) => section.id));
  }
  for (const detail of catalog.topic_details) {
    if (JSON.stringify(topics.get(detail.item.slug)) !== JSON.stringify(detail.item))
      throw new Error("Supplement topic detail identity mismatch");
    unique(detail.sections.map((section) => section.id));
    unique(detail.item.related_projects.map((project) => project.slug));
  }
  unique(catalog.relation_edges.map((edge) => `${edge.topic_slug}\0${edge.project_slug}`));
  const topicDetails = new Map(
    catalog.topic_details.map((detail) => [detail.item.slug, detail.item])
  );
  for (const edge of catalog.relation_edges) {
    const topic = topicDetails.get(edge.topic_slug);
    if (!topic) continue;
    const relatedProject = topic.related_projects.find(
      (project) => project.slug === edge.project_slug
    );
    if (!relatedProject || relatedProject.name !== edge.project_name)
      throw new Error("Supplement relation does not match Topic related_projects");
  }
  for (const metadata of catalog.private_source_metadata) {
    const project = projects.get(metadata.project_slug);
    if (project && project.source_visibility !== "private")
      throw new Error("Supplement source metadata is not private");
  }
  return catalog;
}

const adminProjectSchema = projectSchema.extend({
  catalog_visibility: z.enum(["public", "private"]),
});
const adminTopicSchema = topicSchema.extend({
  catalog_visibility: z.enum(["public", "private"]),
});
const adminPolicySchema = policySchema.extend({
  visibility: z.enum(["public", "private"]),
});
const adminProjectDetailSchema = z.strictObject({
  item: adminProjectSchema,
  title: text,
  doc_metadata: z.array(metadataSchema),
  stack: z.unknown(),
  preamble: text,
  sections: z.array(sectionSchema),
});
const adminTopicDetailSchema = z.strictObject({
  item: adminTopicSchema,
  doc_metadata: z.array(metadataSchema),
  preamble: text,
  sections: z.array(sectionSchema),
  policy_skills: z.array(adminPolicySchema),
});

export const adminCatalogSchema = z.strictObject({
  snapshot: z.strictObject({
    index: z.strictObject({
      generated_at: z.string().datetime({ offset: true }),
      project_count: z.number().int().nonnegative(),
      topic_count: z.number().int().nonnegative(),
    }),
    projects: z.array(adminProjectSchema),
    topics: z.array(adminTopicSchema),
  }),
  project_details: z.array(adminProjectDetailSchema),
  topic_details: z.array(adminTopicDetailSchema),
  private_source_metadata: z.array(supplementSourceMetadataSchema),
  relation_edges: z.array(relationEdgeSchema),
});

export const adminSearchSchema = z.strictObject({
  generated_at: z.string().datetime({ offset: true }),
  documents: z.array(searchDocumentSchema.extend({ visibility: z.enum(["public", "private"]) })),
});

export function assertAdminCatalog(value: unknown) {
  const catalog = adminCatalogSchema.parse(value);
  unique(catalog.snapshot.projects.map((item) => item.slug));
  unique(catalog.snapshot.topics.map((item) => item.slug));
  unique(catalog.project_details.map((item) => item.item.slug));
  unique(catalog.topic_details.map((item) => item.item.slug));
  unique(catalog.private_source_metadata.map((item) => item.project_slug));
  unique(catalog.relation_edges.map((edge) => `${edge.topic_slug}\0${edge.project_slug}`));
  if (
    catalog.snapshot.index.project_count !== catalog.snapshot.projects.length ||
    catalog.snapshot.index.topic_count !== catalog.snapshot.topics.length ||
    catalog.project_details.length !== catalog.snapshot.projects.length ||
    catalog.topic_details.length !== catalog.snapshot.topics.length
  )
    throw new Error("Admin catalog counts or details are incomplete");
  const projects = new Map(catalog.snapshot.projects.map((item) => [item.slug, item]));
  const topics = new Map(catalog.snapshot.topics.map((item) => [item.slug, item]));
  for (const project of catalog.snapshot.projects) {
    if (
      (project.source_visibility === "private" && project.source !== "private") ||
      (project.source_visibility === "public" && project.source === "private")
    )
      throw new Error("Admin project source visibility mismatch");
  }
  for (const detail of catalog.project_details) {
    if (JSON.stringify(projects.get(detail.item.slug)) !== JSON.stringify(detail.item))
      throw new Error("Admin project detail identity mismatch");
    unique(detail.sections.map((section) => section.id));
  }
  const policySlugs = catalog.topic_details.flatMap((detail) =>
    detail.policy_skills.map((policy) => policy.summary.slug)
  );
  unique(policySlugs);
  const knownPolicies = new Set(policySlugs);
  for (const detail of catalog.topic_details) {
    if (JSON.stringify(topics.get(detail.item.slug)) !== JSON.stringify(detail.item))
      throw new Error("Admin topic detail identity mismatch");
    unique(detail.sections.map((section) => section.id));
    unique(detail.item.related_projects.map((project) => project.slug));
    if (
      detail.item.project_count !== detail.item.related_projects.length ||
      detail.item.related_projects.some(
        (project) => projects.get(project.slug)?.name !== project.name
      )
    )
      throw new Error("Admin topic has invalid project references");
    for (const policy of detail.policy_skills) {
      if (policy.summary.primary_topic !== detail.item.slug)
        throw new Error("Admin policy has an invalid primary topic");
      if (policy.summary.policy_dependencies.some((slug) => !knownPolicies.has(slug)))
        throw new Error("Admin policy has invalid dependencies");
      unique(policy.resources.map((resource) => resource.path));
    }
  }
  const topicDetails = new Map(
    catalog.topic_details.map((detail) => [detail.item.slug, detail.item])
  );
  for (const edge of catalog.relation_edges) {
    const topic = topicDetails.get(edge.topic_slug);
    const related = topic?.related_projects.find((project) => project.slug === edge.project_slug);
    if (!related || related.name !== edge.project_name)
      throw new Error("Admin relation does not match Topic related_projects");
  }
  for (const metadata of catalog.private_source_metadata) {
    const project = projects.get(metadata.project_slug);
    if (!project || project.source_visibility !== "private")
      throw new Error("Admin source metadata is not private");
  }
  return catalog;
}

export function assertAdminSearch(value: unknown) {
  const search = adminSearchSchema.parse(value);
  unique(search.documents.map((document) => document.id));
  return search;
}

export function assertPlaybookAdministratorProjection(value: unknown) {
  const projection = z
    .strictObject({ catalog: adminCatalogSchema, search: adminSearchSchema })
    .parse(value);
  assertAdminCatalog(projection.catalog);
  assertAdminSearch(projection.search);
  return projection;
}

function unique(values: string[]) {
  if (new Set(values).size !== values.length) throw new Error("Duplicate playbook identity");
}

export function assertPublicRelationIndex(value: unknown): PlaybookPublicRelationIndex {
  const index = publicRelationIndexSchema.parse(value);
  unique(index.projects.map((project) => project.slug));
  unique(index.topics.map((topic) => topic.slug));
  const projects = new Map(index.projects.map((project) => [project.slug, project]));
  for (const topic of index.topics) {
    unique(topic.related_projects.map((project) => project.slug));
    if (topic.related_projects.some((project) => projects.get(project.slug)?.name !== project.name))
      throw new Error("Public relation index has invalid project references");
  }
  return index;
}

const internalRecordKeys = new Set([
  "repopath",
  "snapshotdoc",
  "fingerprintdoc",
  "packagepath",
  "latestgeneration",
  "relatedgenerations",
  "generationruns",
  "threadid",
  "apikey",
  "accesstoken",
  "privatekey",
  "password",
  "secret",
]);

/** Shared public-boundary key test for field stripping and validation. */
export function isInternalPlaybookKey(key: string) {
  return (
    internalRecordKeys.has(normalizedKey(key)) ||
    privateMetadataKeys.has(normalizedKey(key)) ||
    isCredentialKey(key)
  );
}

function rejectInternalFields(value: unknown) {
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    if (isInternalPlaybookKey(key)) throw new Error(`Internal field in public playbook: ${key}`);
    rejectInternalFields(nested);
  }
}
