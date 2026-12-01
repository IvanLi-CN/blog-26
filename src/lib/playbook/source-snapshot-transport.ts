import { decodeUtf8, parseJson } from "./manifest";

const DEFAULT_API_BASE = "https://api.github.com";
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const COMMIT_SHA_PATTERN = /^[a-f0-9]{40}$/u;

export class PlaybookSourceSnapshotInvalidError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PlaybookSourceSnapshotInvalidError";
  }
}

export class PlaybookSourceSnapshotReadError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PlaybookSourceSnapshotReadError";
  }
}

export interface PlaybookSourceTreeEntry {
  path: string;
  sha: string;
  type: "blob" | "tree" | "commit";
}

export interface PlaybookSourceSnapshotTransport {
  resolveRevision(input: { repository: string; ref: string; signal?: AbortSignal }): Promise<{
    commit: string;
    tree: string;
  }>;
  readTree(input: { repository: string; tree: string; signal?: AbortSignal }): Promise<{
    truncated: boolean;
    entries: PlaybookSourceTreeEntry[];
  }>;
  readBlob(input: {
    repository: string;
    blobSha: string;
    signal?: AbortSignal;
  }): Promise<Uint8Array>;
}

export interface PlaybookSourceSnapshotTransportOptions {
  apiBase?: string;
  requestTimeoutMs?: number;
  maxResponseBytes?: number;
}

function assertSha(value: unknown, label: string): string {
  if (typeof value !== "string" || !COMMIT_SHA_PATTERN.test(value))
    throw new PlaybookSourceSnapshotInvalidError(`GitHub ${label} is not a valid object SHA`);
  return value;
}

export function createPlaybookSourceSnapshotTransport(
  token: string,
  fetchImpl: typeof fetch = fetch,
  options: PlaybookSourceSnapshotTransportOptions = {}
): PlaybookSourceSnapshotTransport {
  if (!token.trim()) throw new PlaybookSourceSnapshotReadError("GitHub source token is missing");
  const apiBase = (options.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/u, "");
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };

  function requestSignal(signal: AbortSignal | undefined): AbortSignal {
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  function abortReason(signal: AbortSignal | undefined): Error {
    return signal?.reason instanceof Error
      ? signal.reason
      : new DOMException("Playbook source request aborted", "AbortError");
  }

  async function request(path: string, accept: string, signal?: AbortSignal): Promise<Response> {
    let response: Response;
    try {
      response = await fetchImpl(`${apiBase}${path}`, {
        headers: { ...headers, Accept: accept },
        redirect: "error",
        signal: requestSignal(signal),
      });
    } catch (error) {
      if (signal?.aborted) throw abortReason(signal);
      throw new PlaybookSourceSnapshotReadError("GitHub Playbook source request failed", {
        cause: error,
      });
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 404 || response.status === 422)
        throw new PlaybookSourceSnapshotInvalidError(
          `GitHub Playbook source is unavailable: ${response.status}`
        );
      throw new PlaybookSourceSnapshotReadError(
        `GitHub Playbook source request failed: ${response.status}`
      );
    }
    return response;
  }

  async function readBytes(response: Response, label: string): Promise<Uint8Array> {
    const contentLength = response.headers.get("content-length");
    if (contentLength && /^\d+$/u.test(contentLength) && Number(contentLength) > maxResponseBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new PlaybookSourceSnapshotInvalidError(`${label} exceeds the byte limit`);
    }
    if (!response.body) throw new PlaybookSourceSnapshotInvalidError(`${label} has no body`);
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxResponseBytes)
          throw new PlaybookSourceSnapshotInvalidError(`${label} exceeds the byte limit`);
        parts.push(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    return Buffer.concat(parts);
  }

  async function readJson(
    path: string,
    label: string,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    const response = await request(path, headers.Accept, signal);
    const bytes = await readBytes(response, label);
    let value: unknown;
    try {
      value = parseJson(decodeUtf8(bytes, label));
    } catch (error) {
      throw new PlaybookSourceSnapshotInvalidError(`${label} is malformed`, { cause: error });
    }
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new PlaybookSourceSnapshotInvalidError(`${label} root must be an object`);
    return value as Record<string, unknown>;
  }

  return {
    async resolveRevision({ repository, ref, signal }) {
      const payload = await readJson(
        `/repos/${repository}/commits/${encodeURIComponent(ref)}`,
        "GitHub commit response",
        signal
      );
      const commitTree = payload.commit;
      const tree =
        commitTree && typeof commitTree === "object" && !Array.isArray(commitTree)
          ? (commitTree as Record<string, unknown>).tree
          : undefined;
      const treeSha =
        tree && typeof tree === "object" && !Array.isArray(tree)
          ? (tree as Record<string, unknown>).sha
          : undefined;
      return {
        commit: assertSha(payload.sha, "commit"),
        tree: assertSha(treeSha, "tree"),
      };
    },

    async readTree({ repository, tree, signal }) {
      const payload = await readJson(
        `/repos/${repository}/git/trees/${assertSha(tree, "tree")}?recursive=1`,
        "GitHub tree response",
        signal
      );
      if (payload.truncated === true)
        throw new PlaybookSourceSnapshotInvalidError("GitHub Playbook source tree is truncated");
      if (!Array.isArray(payload.tree))
        throw new PlaybookSourceSnapshotInvalidError("GitHub tree response has no entries");
      const entries: PlaybookSourceTreeEntry[] = [];
      for (const entry of payload.tree) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
          throw new PlaybookSourceSnapshotInvalidError("GitHub tree entry is malformed");
        const record = entry as Record<string, unknown>;
        if (record.type !== "blob" && record.type !== "tree" && record.type !== "commit")
          throw new PlaybookSourceSnapshotInvalidError("GitHub tree entry type is unsupported");
        if (typeof record.path !== "string")
          throw new PlaybookSourceSnapshotInvalidError("GitHub tree entry path is malformed");
        entries.push({
          path: record.path,
          sha: assertSha(record.sha, `${record.type} entry`),
          type: record.type,
        });
      }
      return { truncated: false, entries };
    },

    async readBlob({ repository, blobSha, signal }) {
      const response = await request(
        `/repos/${repository}/git/blobs/${assertSha(blobSha, "blob")}`,
        "application/vnd.github.raw+json",
        signal
      );
      return readBytes(response, "GitHub blob response");
    },
  };
}
