/**
 * Playbook edition validation and bounded downloading.
 *
 * The console follows the adopted database snapshot (`playbook-snapshot-store`);
 * the static site follows `site/generated/playbook-edition.json`. This module only
 * validates/derives those editions and provides the shared bounded fetcher.
 */

import {
  decodePlaybookRawFiles,
  decodeUtf8,
  encodeJson,
  encodePlaybookRawFiles,
  parseEditionIdentity,
  parseJson,
  verifyFile,
} from "./manifest";
import { normalizePlaybookSearch, validatePlaybookSearchRoute } from "./navigation";
import {
  assertPublicCatalog,
  isLegacyPublicCatalog,
  type PublicCatalogOptions,
  searchSchema,
} from "./schema";
import type { PlaybookEdition, PlaybookEditionIdentity } from "./types";

export type PlaybookFetcher = (url: string, init?: RequestInit) => Promise<Response>;

export function validatePlaybookEdition(
  value: unknown,
  rawFiles?: ReadonlyMap<string, Uint8Array>,
  catalogOptions: PublicCatalogOptions = {}
): PlaybookEdition {
  if (!value || typeof value !== "object") throw new Error("Invalid edition envelope");
  const input = value as Record<string, unknown>;
  const edition = parseEditionIdentity(input.edition);
  const legacyCatalog = input.legacyCatalog === true || isLegacyPublicCatalog(input.catalog);
  const embeddedRawFiles = legacyCatalog
    ? input.legacyRawFiles === undefined
      ? undefined
      : decodePlaybookRawFiles(input.legacyRawFiles)
    : input.rawFiles === undefined
      ? undefined
      : decodePlaybookRawFiles(input.rawFiles);
  const verifiedRawFiles = rawFiles ?? embeddedRawFiles;
  if (legacyCatalog && !verifiedRawFiles)
    throw new Error("Legacy public edition raw file bytes are required");
  const catalog = assertPublicCatalog(input.catalog, catalogOptions);
  const parsedSearch = searchSchema.parse(input.search);
  const search = legacyCatalog ? normalizePlaybookSearch(catalog, parsedSearch) : parsedSearch;
  const ids = new Set<string>();
  for (const document of search.documents) {
    if (ids.has(document.id)) throw new Error("Duplicate search id");
    ids.add(document.id);
    validatePlaybookSearchRoute(catalog, document);
  }
  if (legacyCatalog) {
    const rawCatalog = parseJson(
      decodeUtf8(verifiedRawFiles?.get("catalog.json") ?? [], "Public catalog")
    );
    const rawSearch = parseJson(
      decodeUtf8(verifiedRawFiles?.get("search-documents.json") ?? [], "Public search")
    );
    const normalizedCatalog = assertPublicCatalog(rawCatalog, catalogOptions);
    const normalizedSearch = normalizePlaybookSearch(
      normalizedCatalog,
      searchSchema.parse(rawSearch)
    );
    if (
      encodeJson(normalizedCatalog) !== encodeJson(catalog) ||
      encodeJson(normalizedSearch) !== encodeJson(search)
    )
      throw new Error("Legacy public file projection mismatch");
  }
  for (const file of edition.files.filter((entry) => entry.path !== "public-snapshot.json")) {
    const normalized = file.path === "catalog.json" ? catalog : search;
    const source = file.path === "catalog.json" ? input.catalog : input.search;
    const raw = verifiedRawFiles?.get(file.path);
    if (raw) {
      verifyFile(raw, file);
      if (legacyCatalog) continue;
      const rawValue = parseJson(decodeUtf8(raw, `Playbook ${file.path}`));
      if (
        file.path === "catalog.json" &&
        catalogOptions.stripInternalMetadata === true &&
        encodeJson(assertPublicCatalog(rawValue, catalogOptions)) === encodeJson(catalog)
      )
        continue;
      if (encodeJson(rawValue) !== encodeJson(source))
        if (
          file.path !== "search-documents.json" ||
          encodeJson(normalizePlaybookSearch(catalog, searchSchema.parse(rawValue))) !==
            encodeJson(search)
        )
          throw new Error(`Playbook file projection mismatch: ${file.path}`);
      continue;
    }
    if (legacyCatalog) continue;
    if (file.path === "catalog.json" && catalogOptions.stripInternalMetadata === true) {
      // The historical catalog hash was verified while downloading the raw
      // deployed file; the sanitized in-memory projection has different bytes.
      continue;
    }
    try {
      verifyFile(encodeJson(normalized), file);
    } catch {
      // Legacy public catalogs are normalized for reads but retain their original file identity.
      verifyFile(encodeJson(source), file);
    }
  }
  if (input.publicSnapshot !== undefined) {
    if (typeof input.publicSnapshot !== "string" && !(input.publicSnapshot instanceof Uint8Array))
      throw new Error("Invalid article/Memo snapshot");
    const snapshot = edition.files.find((file) => file.path === "public-snapshot.json");
    if (!snapshot) throw new Error("Article/Memo snapshot record is missing");
    verifyFile(input.publicSnapshot, snapshot);
  }
  return legacyCatalog
    ? {
        edition,
        catalog,
        search,
        legacyCatalog: true,
        legacyRawFiles: encodePlaybookRawFiles(verifiedRawFiles),
      }
    : {
        edition,
        catalog,
        search,
        ...(verifiedRawFiles ? { rawFiles: encodePlaybookRawFiles(verifiedRawFiles) } : {}),
      };
}

export async function fetchBounded(
  fetcher: PlaybookFetcher,
  url: string,
  maxBytes: number,
  signal?: AbortSignal
) {
  const response = await fetcher(url, {
    signal,
    redirect: "error",
    headers: { accept: "application/json" },
  });
  if (!response.ok || !response.body)
    throw new Error(`Playbook download failed: ${response.status}`);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("Playbook download exceeds declared size");
      parts.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(parts);
}

export function playbookVersionPath(edition: PlaybookEditionIdentity) {
  return `/_content/playbook/${encodeURIComponent(edition.source.tag)}/${edition.editionDigest}/`;
}
