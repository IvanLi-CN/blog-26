import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { Window } from "happy-dom";
import { setThemePreference } from "../theme";

type BrowserGlobals = {
  window?: unknown;
  document?: unknown;
  CustomEvent: unknown;
  localStorage?: unknown;
};

const globals = globalThis as BrowserGlobals;
const original = {
  window: globals.window,
  document: globals.document,
  CustomEvent: globals.CustomEvent,
  localStorage: globals.localStorage,
};

let browser: Window;

function installBrowser({ reducedMotion = false } = {}) {
  browser = new Window({ url: "http://localhost/" });
  const reduced = reducedMotion;
  Object.assign(globals, {
    window: Object.assign(browser, {
      matchMedia: (query: string) => ({
        matches: query.includes("prefers-reduced-motion") ? reduced : false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    }),
    document: browser.document,
    CustomEvent: browser.CustomEvent,
    localStorage: browser.localStorage,
  });
  browser.localStorage.clear();
  document.documentElement.className = "";
  delete document.documentElement.dataset.webDemoMotion;
}

beforeEach(() => installBrowser());
afterEach(() => Object.assign(globals, original));

describe("theme switch", () => {
  it("marks the document while a switch is in flight and clears it afterwards", () => {
    jest.useFakeTimers();
    document.documentElement.setAttribute("data-ui-theme", "light");

    setThemePreference("dark");
    expect(document.documentElement.classList.contains("theme-switching")).toBe(true);
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe("dark");

    // happy-dom reports no transition, so the settle timer falls back to the
    // minimum window.
    jest.advanceTimersByTime(500);
    expect(document.documentElement.classList.contains("theme-switching")).toBe(false);
    jest.useRealTimers();
  });

  it("keeps the stored preference and the instant path in sync", () => {
    document.documentElement.setAttribute("data-ui-theme", "light");

    setThemePreference("dark", { animate: false });
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-ui-theme")).toBe("dark");
    expect(document.documentElement.classList.contains("theme-switching")).toBe(false);
  });

  it("does not animate when the resolved theme would not change", () => {
    document.documentElement.setAttribute("data-ui-theme", "dark");

    setThemePreference("dark");
    expect(document.documentElement.classList.contains("theme-switching")).toBe(false);
  });
});

describe("reduced motion", () => {
  it("switches instantly and never adds the switch class", () => {
    installBrowser({ reducedMotion: true });
    document.documentElement.setAttribute("data-ui-theme", "light");

    setThemePreference("dark");

    expect(document.documentElement.getAttribute("data-ui-theme")).toBe("dark");
    expect(document.documentElement.classList.contains("theme-switching")).toBe(false);
  });

  it("honours the Web Demo motion override on the document", () => {
    document.documentElement.setAttribute("data-ui-theme", "light");
    document.documentElement.dataset.webDemoMotion = "reduce";

    setThemePreference("dark");

    expect(document.documentElement.classList.contains("theme-switching")).toBe(false);
  });
});
