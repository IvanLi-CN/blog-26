import { toPublicApiUrl } from "@/lib/public-runtime-url";
import { webDemoFetch } from "@/lib/web-demo-fetch";
import {
  CommandClientError,
  type CommandToolDescriptor,
  type ExecuteToolOptions,
  type ToolError,
  type ToolResult,
} from "./contracts";

/**
 * Small typed fetch wrapper for the `tools` tRPC router. It goes through
 * `webDemoFetch` so the static Demo intercepts the same requests as live.
 */

type BatchEnvelope = {
  result?: { data?: unknown };
  error?: {
    message?: string;
    code?: string;
    data?: { code?: string; httpStatus?: number };
  };
};

function trpcUrl(path: string, query?: string) {
  const base = toPublicApiUrl(`/api/trpc/${path}`);
  return query ? `${base}?${query}` : base;
}

function readBatchEnvelope(payload: unknown): BatchEnvelope {
  if (Array.isArray(payload)) return (payload[0] as BatchEnvelope | undefined) ?? {};
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, BatchEnvelope>;
    return record["0"] ?? (payload as BatchEnvelope);
  }
  return {};
}

async function readResponse(response: Response): Promise<unknown> {
  const payload: unknown = await response.json().catch(() => null);
  const envelope = readBatchEnvelope(payload);
  if (envelope.error) {
    throw new CommandClientError(envelope.error.message || "工具请求失败", {
      code: envelope.error.data?.code ?? envelope.error.code,
      status: envelope.error.data?.httpStatus ?? response.status,
    });
  }
  if (!response.ok) {
    throw new CommandClientError(`工具请求失败（${response.status}）`, {
      status: response.status,
    });
  }
  if (!("result" in envelope)) {
    throw new CommandClientError("工具响应格式无法识别", { status: response.status });
  }
  return envelope.result?.data;
}

function toToolError(error: unknown): ToolError {
  if (error instanceof CommandClientError) {
    return {
      code: error.code ?? "CLIENT_ERROR",
      message: error.message,
    };
  }
  return {
    code: "CLIENT_ERROR",
    message: error instanceof Error ? error.message : "工具请求失败",
  };
}

export async function executeTool<T = unknown>(
  name: string,
  input: unknown,
  options: ExecuteToolOptions = {}
): Promise<ToolResult<T>> {
  const body = {
    "0": {
      name,
      input,
      ...(options.approvalId ? { approvalId: options.approvalId } : {}),
      ...(options.clientRequestId ? { clientRequestId: options.clientRequestId } : {}),
    },
  };
  try {
    const response = await webDemoFetch(trpcUrl("tools.execute", "batch=1"), {
      method: "POST",
      credentials: "include",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: options.signal,
    });
    return (await readResponse(response)) as ToolResult<T>;
  } catch (error) {
    return { status: "error", error: toToolError(error) };
  }
}

export async function listTools(
  options: { signal?: AbortSignal } = {}
): Promise<CommandToolDescriptor[]> {
  const input = encodeURIComponent(JSON.stringify({ "0": {} }));
  const response = await webDemoFetch(trpcUrl("tools.list", `batch=1&input=${input}`), {
    method: "GET",
    credentials: "include",
    headers: { accept: "application/json" },
    signal: options.signal,
  });
  const data = (await readResponse(response)) as CommandToolDescriptor[] | null;
  return Array.isArray(data) ? data : [];
}

export function createClientRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
