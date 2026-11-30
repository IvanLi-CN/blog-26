import { z } from "zod";
import { sha256 } from "./manifest";
import {
  commitSchema,
  digestSchema,
  githubSourceRevisionSchema,
  safePathSchema,
  slugSchema,
} from "./schema";
import {
  computePlaybookSourceContentHash,
  type PlaybookSourceArtifactKind,
  type PlaybookSourceFile,
  type PlaybookSourceGeneratedArtifact,
  type PlaybookSourcePolicy,
  type PlaybookSourceProject,
  type PlaybookSourceResource,
  type PlaybookSourceSnapshot,
  type PlaybookSourceTopic,
  type PlaybookSourceVisibility,
} from "./source-snapshot";

/** The immutable identity of one source snapshot, without file bodies. */
export interface PlaybookSourceFileIdentity {
  path: string;
  blobSha: string;
  sha256: string;
}

export interface PlaybookSourceSnapshotIdentity {
  sourceRevision: PlaybookSourceSnapshot["sourceRevision"];
  tree: string;
  contentHash: string;
  files: PlaybookSourceFileIdentity[];
}

const base64Schema = z.string().refine((value) => {
  const bytes = Buffer.from(value, "base64");
  return bytes.toString("base64") === value;
}, "Invalid base64 payload");

const encodedFileSchema = z.strictObject({
  path: safePathSchema,
  blobSha: commitSchema,
  sha256: digestSchema,
  bytes: base64Schema,
  text: z.string().nullable(),
});

const encodedResourceSchema = z.strictObject({
  path: safePathSchema,
  relativePath: safePathSchema,
  file: encodedFileSchema,
});

const encodedArtifactSchema = z.strictObject({
  kind: z.enum(["topic-report", "project-fingerprint"]),
  path: safePathSchema,
  file: encodedFileSchema,
  metadata: z.unknown(),
});

const encodedObjectBase = {
  slug: slugSchema,
  path: safePathSchema,
  frontmatter: z.record(z.string(), z.unknown()),
  body: z.string(),
  sourceHash: digestSchema,
  files: z.array(encodedFileSchema).min(1),
  resources: z.array(encodedResourceSchema),
  generatedArtifacts: z.array(encodedArtifactSchema),
  visibility: z.enum(["public", "private"]).nullable(),
};

const encodedTopicSchema = z.strictObject({ kind: z.literal("topic"), ...encodedObjectBase });
const encodedProjectSchema = z.strictObject({
  kind: z.literal("project"),
  ...encodedObjectBase,
  record: encodedFileSchema,
  recordMetadata: z.record(z.string(), z.unknown()),
  sourceVisibility: z.enum(["public", "private"]).nullable(),
});
const encodedPolicySchema = z.strictObject({ kind: z.literal("policy"), ...encodedObjectBase });

const encodedSnapshotSchema = z.strictObject({
  sourceRevision: githubSourceRevisionSchema,
  tree: commitSchema,
  contentHash: digestSchema,
  files: z.array(encodedFileSchema).min(1),
  artifacts: z.array(encodedFileSchema),
  topics: z.array(encodedTopicSchema),
  projects: z.array(encodedProjectSchema),
  policies: z.array(encodedPolicySchema),
});

const identitySchema = z.strictObject({
  sourceRevision: githubSourceRevisionSchema,
  tree: commitSchema,
  contentHash: digestSchema,
  files: z.array(
    z.strictObject({ path: safePathSchema, blobSha: commitSchema, sha256: digestSchema })
  ),
});

type EncodedFile = z.infer<typeof encodedFileSchema>;
type EncodedResource = z.infer<typeof encodedResourceSchema>;
type EncodedArtifact = z.infer<typeof encodedArtifactSchema>;
type EncodedTopic = z.infer<typeof encodedTopicSchema>;
type EncodedProject = z.infer<typeof encodedProjectSchema>;
type EncodedPolicy = z.infer<typeof encodedPolicySchema>;

function encodeFile(file: PlaybookSourceFile): EncodedFile {
  return {
    path: file.path,
    blobSha: file.blobSha,
    sha256: file.sha256,
    bytes: Buffer.from(file.bytes).toString("base64"),
    text: file.text,
  };
}

function encodeResource(resource: PlaybookSourceResource): EncodedResource {
  return {
    path: resource.path,
    relativePath: resource.relativePath,
    file: encodeFile(resource.file),
  };
}

function encodeArtifact(artifact: PlaybookSourceGeneratedArtifact): EncodedArtifact {
  return {
    kind: artifact.kind,
    path: artifact.path,
    file: encodeFile(artifact.file),
    metadata: artifact.metadata,
  };
}

function encodeObjectBase(
  object: PlaybookSourceTopic | PlaybookSourceProject | PlaybookSourcePolicy
) {
  return {
    slug: object.slug,
    path: object.path,
    frontmatter: object.frontmatter,
    body: object.body,
    sourceHash: object.sourceHash,
    files: object.files.map(encodeFile),
    resources: object.resources.map(encodeResource),
    generatedArtifacts: object.generatedArtifacts.map(encodeArtifact),
    visibility: object.visibility,
  };
}

/** Serializes the complete source snapshot, including file bytes, for durable storage. */
export function encodePlaybookSourceSnapshot(snapshot: PlaybookSourceSnapshot) {
  return JSON.stringify({
    sourceRevision: snapshot.sourceRevision,
    tree: snapshot.tree,
    contentHash: snapshot.contentHash,
    files: snapshot.files.map(encodeFile),
    artifacts: snapshot.artifacts.map(encodeFile),
    topics: snapshot.topics.map((topic) => ({
      kind: "topic" as const,
      ...encodeObjectBase(topic),
    })),
    projects: snapshot.projects.map((project) => ({
      kind: "project" as const,
      ...encodeObjectBase(project),
      record: encodeFile(project.record),
      recordMetadata: project.recordMetadata,
      sourceVisibility: project.sourceVisibility,
    })),
    policies: snapshot.policies.map((policy) => ({
      kind: "policy" as const,
      ...encodeObjectBase(policy),
    })),
  });
}

function decodeText(bytes: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function decodeFile(file: EncodedFile): PlaybookSourceFile {
  const bytes = Uint8Array.from(Buffer.from(file.bytes, "base64"));
  if (sha256(bytes) !== file.sha256)
    throw new Error(`Playbook source file digest mismatch: ${file.path}`);
  const decodedText = decodeText(bytes);
  if (file.text !== decodedText)
    throw new Error(`Playbook source file text does not match its bytes: ${file.path}`);
  return { path: file.path, blobSha: file.blobSha, sha256: file.sha256, bytes, text: decodedText };
}

function decodeResource(resource: EncodedResource): PlaybookSourceResource {
  return {
    path: resource.path,
    relativePath: resource.relativePath,
    file: decodeFile(resource.file),
  };
}

function decodeArtifact(artifact: EncodedArtifact): PlaybookSourceGeneratedArtifact {
  return {
    kind: artifact.kind as PlaybookSourceArtifactKind,
    path: artifact.path,
    file: decodeFile(artifact.file),
    metadata: artifact.metadata,
  };
}

function decodeObjectBase(object: EncodedTopic | EncodedProject | EncodedPolicy) {
  return {
    slug: object.slug,
    path: object.path,
    frontmatter: object.frontmatter,
    body: object.body,
    sourceHash: object.sourceHash,
    files: object.files.map(decodeFile),
    resources: object.resources.map(decodeResource),
    generatedArtifacts: object.generatedArtifacts.map(decodeArtifact),
    visibility: object.visibility as PlaybookSourceVisibility,
  };
}

function assertConsistentFile(path: string, file: PlaybookSourceFile, seen: Map<string, string>) {
  if (file.path !== path)
    throw new Error(`Playbook source file path does not match its parent: ${path} vs ${file.path}`);
  const known = seen.get(path);
  if (known !== undefined && known !== file.sha256)
    throw new Error(`Playbook source file identity is inconsistent: ${path}`);
  seen.set(path, file.sha256);
}

function assertSortedUnique(paths: string[], label: string) {
  for (let index = 1; index < paths.length; index += 1) {
    const previous = paths[index - 1];
    const current = paths[index];
    if (previous !== undefined && current !== undefined && previous >= current)
      throw new Error(`Playbook source ${label} is not sorted`);
  }
  if (new Set(paths).size !== paths.length)
    throw new Error(`Playbook source ${label} has duplicate paths`);
}

/** Parses and validates a stored source snapshot, recomputing every content identity. */
export function decodePlaybookSourceSnapshot(text: string): PlaybookSourceSnapshot {
  const encoded = encodedSnapshotSchema.parse(JSON.parse(text));
  const files = encoded.files.map(decodeFile);
  const artifacts = encoded.artifacts.map(decodeFile);
  const topics: PlaybookSourceTopic[] = encoded.topics.map((topic) => ({
    kind: "topic",
    ...decodeObjectBase(topic),
  }));
  const projects: PlaybookSourceProject[] = encoded.projects.map((project) => ({
    kind: "project",
    ...decodeObjectBase(project),
    record: decodeFile(project.record),
    recordMetadata: project.recordMetadata,
    sourceVisibility: project.sourceVisibility as PlaybookSourceVisibility,
  }));
  const policies: PlaybookSourcePolicy[] = encoded.policies.map((policy) => ({
    kind: "policy",
    ...decodeObjectBase(policy),
  }));

  assertSortedUnique(
    files.map((file) => file.path),
    "files"
  );
  assertSortedUnique(
    artifacts.map((file) => file.path),
    "artifacts"
  );
  const seen = new Map<string, string>();
  for (const file of files) assertConsistentFile(file.path, file, seen);
  for (const file of artifacts) assertConsistentFile(file.path, file, seen);
  const objects = [...topics, ...projects, ...policies];
  for (const object of objects) {
    if (!files.some((file) => file.path === object.path))
      throw new Error(`Playbook source object document is missing: ${object.path}`);
    for (const file of object.files) assertConsistentFile(file.path, file, seen);
    for (const resource of object.resources)
      assertConsistentFile(resource.path, resource.file, seen);
    for (const artifact of object.generatedArtifacts)
      assertConsistentFile(artifact.path, artifact.file, seen);
  }
  for (const project of projects) assertConsistentFile(project.record.path, project.record, seen);

  const contentHash = computePlaybookSourceContentHash(files);
  if (contentHash !== encoded.contentHash)
    throw new Error("Playbook source snapshot content hash mismatch");
  return {
    sourceRevision: encoded.sourceRevision,
    tree: encoded.tree,
    contentHash,
    files,
    artifacts,
    topics,
    projects,
    policies,
  };
}

export function computePlaybookSourceSnapshotIdentity(
  snapshot: PlaybookSourceSnapshot
): PlaybookSourceSnapshotIdentity {
  return {
    sourceRevision: { ...snapshot.sourceRevision },
    tree: snapshot.tree,
    contentHash: snapshot.contentHash,
    files: snapshot.files.map((file) => ({
      path: file.path,
      blobSha: file.blobSha,
      sha256: file.sha256,
    })),
  };
}

export function samePlaybookSourceSnapshotIdentity(
  left: PlaybookSourceSnapshotIdentity | null | undefined,
  right: PlaybookSourceSnapshotIdentity | null | undefined
) {
  if (!left || !right) return left === right;
  return (
    left.contentHash === right.contentHash &&
    left.tree === right.tree &&
    left.sourceRevision.provider === right.sourceRevision.provider &&
    left.sourceRevision.repository === right.sourceRevision.repository &&
    left.sourceRevision.ref === right.sourceRevision.ref &&
    left.sourceRevision.commit === right.sourceRevision.commit
  );
}

/** Reads only the identity half of a persisted source snapshot. */
export function decodePlaybookSourceSnapshotIdentity(text: string): PlaybookSourceSnapshotIdentity {
  const identity = identitySchema.parse(JSON.parse(text));
  assertSortedUnique(
    identity.files.map((file) => file.path),
    "identity files"
  );
  if (
    computePlaybookSourceContentHash(identity.files as PlaybookSourceFile[]) !==
    identity.contentHash
  )
    throw new Error("Playbook source identity content hash mismatch");
  return identity;
}

export function encodePlaybookSourceSnapshotIdentity(identity: {
  sourceRevision: { provider: string; repository: string; ref: string; commit: string };
  tree: string | null;
  contentHash: string;
  files: PlaybookSourceFileIdentity[];
}) {
  return JSON.stringify(identity);
}
