import { describe, expect, test } from "bun:test";
import { INDEX_VERSION, searchIndexVersion } from "./content-search-index";

describe("search index version", () => {
  test("is bound to the hashed row shape", () => {
    expect(INDEX_VERSION).toMatch(/:shape-[0-9a-f]{8}$/u);
    expect(searchIndexVersion(["id", "title"])).not.toBe(
      searchIndexVersion(["id", "title", "archivedAt"])
    );
  });
});
