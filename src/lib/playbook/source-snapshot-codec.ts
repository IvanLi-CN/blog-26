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

/** One file body per path: text only when it reproduces the exact bytes, else base64. */
const encodedFileBodySchema = z.union([
  z.strictObject({
    path: safePathSchema,
    blobSha: commitSchema,
    sha256: digestSchema,
    text: z.string(),
  }),
  z.strictObject({
    path: safePathSchema,
    blobSha: commitSchema,
    sha256: digestSchema,
    bytes: base64Schema,
  }),
]);

const encodedObjectReferenceBase = {
  slug: slugSchema,
  path: safePathSchema,
  frontmatter: z.record(z.string(), z.unknown()),
  body: z.string(),
  sourceHash: digestSchema,
  files: z.array(safePathSchema).min(1),
  resources: z.array(z.strictObject({ path: safePathSchema, relativePath: safePathSchema })),
  generatedArtifacts: z.array(
    z.strictObject({
      kind: z.enum(["topic-report", "project-fingerprint"]),
      path: safePathSchema,
      metadata: z.unknown(),
    })
  ),
  visibility: z.enum(["public", "private"]).nullable(),
};

const encodedTopicReferenceSchema = z.strictObject({
  kind: z.literal("topic"),
  ...encodedObjectReferenceBase,
});
const encodedProjectReferenceSchema = z.strictObject({
  kind: z.literal("project"),
  ...encodedObjectReferenceBase,
  record: safePathSchema,
  recordMetadata: z.record(z.string(), z.unknown()),
  sourceVisibility: z.enum(["public", "private"]).nullable(),
});
const encodedPolicyReferenceSchema = z.strictObject({
  kind: z.literal("policy"),
  ...encodedObjectReferenceBase,
});

const encodedSnapshotV2Schema = z.strictObject({
  version: z.literal(2),
  sourceRevision: githubSourceRevisionSchema,
  tree: commitSchema,
  contentHash: digestSchema,
  files: z.array(encodedFileBodySchema).min(1),
  artifacts: z.array(encodedFileBodySchema),
  topics: z.array(encodedTopicReferenceSchema),
  projects: z.array(encodedProjectReferenceSchema),
  policies: z.array(encodedPolicyReferenceSchema),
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

type EncodedFileBody = z.infer<typeof encodedFileBodySchema>;
type EncodedSnapshotV2 = z.infer<typeof encodedSnapshotV2Schema>;
type EncodedTopicReference = z.infer<typeof encodedTopicReferenceSchema>;
type EncodedProjectReference = z.infer<typeof encodedProjectReferenceSchema>;
type EncodedPolicyReference = z.infer<typeof encodedPolicyReferenceSchema>;

function encodeFileBody(file: PlaybookSourceFile): EncodedFileBody {
  const identity = {
    path: file.path,
    blobSha: file.blobSha,
    sha256: file.sha256,
  };
  const bytes = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
  // A decoded text (for example one whose leading BOM was stripped) may not
  // reproduce the original bytes; only then fall back to the byte payload.
  if (file.text !== null && Buffer.from(file.text, "utf8").equals(bytes))
    return { ...identity, text: file.text };
  return { ...identity, bytes: bytes.toString("base64") };
}

function encodeObjectReference(
  object: PlaybookSourceTopic | PlaybookSourceProject | PlaybookSourcePolicy
) {
  return {
    slug: object.slug,
    path: object.path,
    frontmatter: object.frontmatter,
    body: object.body,
    sourceHash: object.sourceHash,
    files: object.files.map((file) => file.path),
    resources: object.resources.map((resource) => ({
      path: resource.path,
      relativePath: resource.relativePath,
    })),
    generatedArtifacts: object.generatedArtifacts.map((artifact) => ({
      kind: artifact.kind,
      path: artifact.path,
      metadata: artifact.metadata,
    })),
    visibility: object.visibility,
  };
}

/**
 * Serializes the complete source snapshot for durable storage.
 *
 * Every distinct file body is stored once; objects reference files by path.
 * Text files store text, binary files store base64 bytes.
 */
export function encodePlaybookSourceSnapshot(snapshot: PlaybookSourceSnapshot) {
  return JSON.stringify({
    version: 2,
    sourceRevision: snapshot.sourceRevision,
    tree: snapshot.tree,
    contentHash: snapshot.contentHash,
    files: snapshot.files.map(encodeFileBody),
    artifacts: snapshot.artifacts.map(encodeFileBody),
    topics: snapshot.topics.map((topic) => ({
      kind: "topic" as const,
      ...encodeObjectReference(topic),
    })),
    projects: snapshot.projects.map((project) => ({
      kind: "project" as const,
      ...encodeObjectReference(project),
      record: project.record.path,
      recordMetadata: project.recordMetadata,
      sourceVisibility: project.sourceVisibility,
    })),
    policies: snapshot.policies.map((policy) => ({
      kind: "policy" as const,
      ...encodeObjectReference(policy),
    })),
  } satisfies EncodedSnapshotV2);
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
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed === "object" && parsed !== null && "version" in parsed)
    return decodeSnapshotV2(encodedSnapshotV2Schema.parse(parsed));
  return decodeSnapshotV1(encodedSnapshotSchema.parse(parsed));
}

function decodeSnapshotV1(encoded: z.infer<typeof encodedSnapshotSchema>): PlaybookSourceSnapshot {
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

function decodeFileBody(entry: EncodedFileBody): PlaybookSourceFile {
  const bytes =
    "text" in entry
      ? new TextEncoder().encode(entry.text)
      : Uint8Array.from(Buffer.from(entry.bytes, "base64"));
  if (sha256(bytes) !== entry.sha256)
    throw new Error(`Playbook source file digest mismatch: ${entry.path}`);
  const text = decodeText(bytes);
  if ("text" in entry && text !== entry.text)
    throw new Error(`Playbook source file text does not match its bytes: ${entry.path}`);
  return { path: entry.path, blobSha: entry.blobSha, sha256: entry.sha256, bytes, text };
}

type EncodedReference = EncodedTopicReference | EncodedProjectReference | EncodedPolicyReference;

function decodeObjectReference(
  reference: EncodedReference,
  resolve: (path: string) => PlaybookSourceFile
) {
  return {
    slug: reference.slug,
    path: reference.path,
    frontmatter: reference.frontmatter,
    body: reference.body,
    sourceHash: reference.sourceHash,
    files: reference.files.map(resolve),
    resources: reference.resources.map((resource) => ({
      path: resource.path,
      relativePath: resource.relativePath,
      file: resolve(resource.path),
    })),
    generatedArtifacts: reference.generatedArtifacts.map((artifact) => ({
      kind: artifact.kind as PlaybookSourceArtifactKind,
      path: artifact.path,
      file: resolve(artifact.path),
      metadata: artifact.metadata,
    })),
    visibility: reference.visibility as PlaybookSourceVisibility,
  };
}

function decodeSnapshotV2(encoded: EncodedSnapshotV2): PlaybookSourceSnapshot {
  const files = encoded.files.map(decodeFileBody);
  const artifacts = encoded.artifacts.map(decodeFileBody);
  assertSortedUnique(
    files.map((file) => file.path),
    "files"
  );
  assertSortedUnique(
    artifacts.map((file) => file.path),
    "artifacts"
  );
  const bodyByPath = new Map<string, PlaybookSourceFile>();
  for (const file of [...files, ...artifacts]) {
    if (bodyByPath.has(file.path))
      throw new Error(`Playbook source file is stored twice: ${file.path}`);
    bodyByPath.set(file.path, file);
  }
  const resolve = (path: string) => {
    const file = bodyByPath.get(path);
    if (!file) throw new Error(`Playbook source file is missing: ${path}`);
    return file;
  };

  const topics: PlaybookSourceTopic[] = encoded.topics.map((topic) => ({
    kind: "topic",
    ...decodeObjectReference(topic, resolve),
  }));
  const projects: PlaybookSourceProject[] = encoded.projects.map((project) => ({
    kind: "project",
    ...decodeObjectReference(project, resolve),
    record: resolve(project.record),
    recordMetadata: project.recordMetadata,
    sourceVisibility: project.sourceVisibility as PlaybookSourceVisibility,
  }));
  const policies: PlaybookSourcePolicy[] = encoded.policies.map((policy) => ({
    kind: "policy",
    ...decodeObjectReference(policy, resolve),
  }));
  for (const object of [...topics, ...projects, ...policies]) {
    if (!bodyByPath.has(object.path))
      throw new Error(`Playbook source object document is missing: ${object.path}`);
  }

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
