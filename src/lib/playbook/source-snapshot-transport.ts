import { decodeUtf8, parseJson } from "./manifest";

const DEFAULT_API_BASE = "https://api.github.com";
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const DEFAULT_RETRY_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 8_000;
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
  /** Bounded retry for transient GitHub read failures (network, 429, 5xx, rate limits). */
  retry?: { attempts?: number; baseDelayMs?: number };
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
  const retryAttempts = Math.max(1, options.retry?.attempts ?? DEFAULT_RETRY_ATTEMPTS);
  const retryBaseDelayMs = Math.max(0, options.retry?.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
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

  function backoffDelay(attempt: number): number {
    return Math.min(retryBaseDelayMs * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
  }

  function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return signal?.aborted ? Promise.reject(abortReason(signal)) : Promise.resolve();
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(abortReason(signal));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Server-provided wait for a rate-limited response, or null when it is not rate limited. */
  function rateLimitDelay(response: Response): number | null {
    const retryAfter = response.headers.get("retry-after");
    if (retryAfter && /^\d+$/u.test(retryAfter)) {
      const delay = Number(retryAfter) * 1000;
      return delay <= MAX_RETRY_DELAY_MS ? delay : null;
    }
    if (response.headers.get("x-ratelimit-remaining") !== "0") return null;
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    if (!Number.isFinite(reset) || reset <= 0) return null;
    const delay = reset * 1000 - Date.now();
    return delay > 0 && delay <= MAX_RETRY_DELAY_MS ? delay : null;
  }

  function httpFailureMessage(response: Response): string {
    const status = response.status;
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    if (
      (status === 403 || status === 429) &&
      (response.headers.get("retry-after") !== null ||
        response.headers.get("x-ratelimit-remaining") === "0")
    ) {
      const suffix =
        Number.isFinite(reset) && reset > 0
          ? `; resets at ${new Date(reset * 1000).toISOString()}`
          : "";
      return `GitHub Playbook source request failed: ${status} (rate limited${suffix})`;
    }
    return `GitHub Playbook source request failed: ${status}`;
  }

  async function request(path: string, accept: string, signal?: AbortSignal): Promise<Response> {
    for (let attempt = 1; ; attempt += 1) {
      let response: Response;
      try {
        response = await fetchImpl(`${apiBase}${path}`, {
          headers: { ...headers, Accept: accept },
          redirect: "error",
          signal: requestSignal(signal),
        });
      } catch (error) {
        if (signal?.aborted) throw abortReason(signal);
        const failure = new PlaybookSourceSnapshotReadError(
          "GitHub Playbook source request failed",
          { cause: error }
        );
        if (attempt >= retryAttempts) throw failure;
        await sleep(backoffDelay(attempt), signal);
        continue;
      }
      if (response.ok) return response;
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 404 || response.status === 422)
        throw new PlaybookSourceSnapshotInvalidError(
          `GitHub Playbook source is unavailable: ${response.status}`
        );
      const failure = new PlaybookSourceSnapshotReadError(httpFailureMessage(response));
      const rateDelay = rateLimitDelay(response);
      const retryable = response.status === 429 || response.status >= 500 || rateDelay !== null;
      if (!retryable || attempt >= retryAttempts) throw failure;
      await sleep(rateDelay ?? backoffDelay(attempt), signal);
    }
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
