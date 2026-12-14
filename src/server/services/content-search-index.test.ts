import { describe, expect, test } from "bun:test";
import { getTableColumns } from "drizzle-orm";
import { posts } from "@/lib/schema";
import { INDEX_VERSION, searchIndexVersion } from "./content-search-index";

describe("search index version", () => {
  test("is derived from the hashed row shape", () => {
    // Derived again from the schema on purpose: a selection the module forgets to hash fails here.
    const expected = searchIndexVersion([...Object.keys(getTableColumns(posts)), "searchRevision"]);
    expect(INDEX_VERSION).toBe(expected);
    expect(INDEX_VERSION).toMatch(/:shape-[0-9a-f]{8}$/u);
  });

  test("covers the row width and its order", () => {
    // JSON.stringify emits keys in row order, so the order is part of every contentVersion hash.
    expect(searchIndexVersion(["id", "title"])).not.toBe(searchIndexVersion(["title", "id"]));
    expect(searchIndexVersion(["id", "title"])).not.toBe(
      searchIndexVersion(["id", "title", "archivedAt"])
    );
  });
});
