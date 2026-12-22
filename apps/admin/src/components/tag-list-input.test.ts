import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createElement } from "react";
import { appendTagSuggestion, TagListInput } from "./tag-list-input";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

afterEach(() => {
  cleanup();
});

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

describe("TagListInput", () => {
  test("filters suggestions and appends the clicked tag to the current value", () => {
    let value = "Develop/Rust, Develop/Re";
    const view = render(
      createElement(TagListInput, {
        value,
        onChange: (next: string) => {
          value = next;
        },
        suggestions: ["Develop/Rust", "Develop/React", "Tools"],
        ariaLabel: "标签",
      })
    );

    expect(view.queryByRole("button", { name: "Develop/Rust" })).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Develop/React" }));
    expect(value).toBe("Develop/Rust, Develop/React, ");
  });

  test("deduplicates case-insensitively and caps suggestions at eight", () => {
    const suggestions = ["Alpha", ...Array.from({ length: 10 }, (_, index) => `Tag${index}`)];
    const view = render(
      createElement(TagListInput, {
        value: "alpha, ",
        onChange: () => {
          // Controlled test double.
        },
        suggestions,
        ariaLabel: "标签",
      })
    );

    expect(view.queryByRole("button", { name: "Alpha" })).toBeNull();
    expect(view.getAllByRole("button")).toHaveLength(8);
  });

  test("keeps a prefilled complete trailing tag when appending a suggestion", () => {
    let value = "Develop/Rust, Tools";
    const view = render(
      createElement(TagListInput, {
        value,
        onChange: (next: string) => {
          value = next;
        },
        suggestions: ["Develop/Rust", "Tools", "Develop/React"],
        ariaLabel: "标签",
      })
    );

    expect(view.getByRole("button", { name: "Develop/React" })).not.toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Develop/React" }));
    expect(value).toBe("Develop/Rust, Tools, Develop/React, ");
  });
});
