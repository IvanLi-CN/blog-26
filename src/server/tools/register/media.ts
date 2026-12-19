import { z } from "zod";
import {
  listMedia,
  MEDIA_ALLOWED_TYPES,
  type MediaListItem,
  MediaToolError,
  type MediaUploadResult,
  uploadMedia,
} from "@/server/services/media-tool-service";
import { defineTool } from "../registry";
import { ok, toolError } from "../result";
import type { AnyToolDescriptor, ToolResult } from "../types";

function failure<T>(error: unknown): ToolResult<T> {
  if (error instanceof MediaToolError) return toolError(error.code, error.message);
  return toolError("INTERNAL", "Media operation failed");
}

const uploadInput = z.object({
  filename: z.string().min(1).max(255),
  content: z
    .string()
    .min(1)
    .max(8 * 1024 * 1024),
  // Bounded at the tool boundary; the service still re-validates direct callers.
  contentType: z.enum(MEDIA_ALLOWED_TYPES).optional(),
});

const listInput = z.object({
  page: z.number().int().min(1).default(1),
  limit: z.number().int().min(1).max(100).default(20),
});

export const mediaTools: AnyToolDescriptor[] = [
  defineTool<z.infer<typeof uploadInput>, MediaUploadResult>({
    name: "media.upload",
    title: "Upload media",
    description:
      "Upload one image as base64. Reuses the administrator type and 5MB limits and returns a stable public media reference. No delete.",
    input: uploadInput,
    capabilities: ["media.upload"],
    approval: "none",
    readOnly: false,
    surfaces: ["mcp", "assistant", "command"],
    async execute(_ctx, input) {
      try {
        return ok(await uploadMedia(input));
      } catch (error) {
        return failure(error);
      }
    },
  }),

  defineTool<
    z.infer<typeof listInput>,
    { items: MediaListItem[]; page: number; limit: number; hasMore: boolean }
  >({
    name: "media.list",
    title: "List media",
    description: "List uploaded public media references with stable pagination. No delete.",
    input: listInput,
    capabilities: ["content.read_public"],
    approval: "none",
    readOnly: true,
    surfaces: ["mcp", "assistant", "command"],
    async execute(_ctx, input) {
      try {
        return ok(await listMedia(input));
      } catch (error) {
        return failure(error);
      }
    },
  }),
];
