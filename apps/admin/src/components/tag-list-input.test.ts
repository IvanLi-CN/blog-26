import { describe, expect, test } from "bun:test";
import { appendTagSuggestion } from "./tag-list-input";

describe("appendTagSuggestion", () => {
  test("starts an empty value with the chosen tag", () => {
    expect(appendTagSuggestion("", "Develop/Rust")).toBe("Develop/Rust, ");
  });

  test("appends after existing comma-separated tags", () => {
    expect(appendTagSuggestion("Develop/Rust, ", "Develop/React")).toBe(
      "Develop/Rust, Develop/React, "
    );
  });

  test("completes the current partial token without replacing earlier tags", () => {
    expect(appendTagSuggestion("Develop/Rust, Develop/Re", "Develop/React")).toBe(
      "Develop/Rust, Develop/React, "
    );
  });
});
