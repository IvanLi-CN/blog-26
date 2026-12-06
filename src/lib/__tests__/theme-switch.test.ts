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
afterEach(() => {
  // A failed test must not leave the rest of the file on fake timers.
  jest.useRealTimers();
  Object.assign(globals, original);
});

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
  });

  it("keeps the class for the window the stylesheet declares", () => {
    jest.useFakeTimers();
    document.documentElement.setAttribute("data-ui-theme", "light");

    const themeColor = document.createElement("meta");
    themeColor.setAttribute("name", "theme-color");
    document.head.append(themeColor);

    // happy-dom reports no transition, which makes the CSS-derived window and
    // the fallback numerically identical. Hand the switch the multi-value
    // durations a real stylesheet reports so the read itself is pinned. The stub
    // also answers `--nature-bg`, because the settle callback republishes the
    // chrome colour through it and a partial object would throw there instead.
    const computed = browser.getComputedStyle.bind(browser);
    browser.getComputedStyle = ((element: Element) =>
      element === document.documentElement
        ? {
            transitionDuration: "0.2s, 0.8s",
            transitionDelay: "0s, 0.1s",
            getPropertyValue: (property: string) =>
              property === "--nature-bg" ? "rgb(15, 22, 19)" : "",
          }
        : computed(element)) as typeof browser.getComputedStyle;

    setThemePreference("dark");
    expect(document.documentElement.classList.contains("theme-switching")).toBe(true);

    // The longest pair is 0.8s + 0.1s, so the window is 900ms plus the 60ms
    // margin. Checking past 860ms is what pins the delay term: an
    // implementation that ignored `transitionDelay` would have cleared at 860.
    jest.advanceTimersByTime(900);
    expect(document.documentElement.classList.contains("theme-switching")).toBe(true);

    jest.advanceTimersByTime(200);
    expect(document.documentElement.classList.contains("theme-switching")).toBe(false);
    // The settle republishes the chrome colour once the palette has landed.
    expect(themeColor.getAttribute("content")).toBe("rgb(15, 22, 19)");

    browser.getComputedStyle = computed;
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

  it("does not cut a running switch when the selection resolves to the same theme", () => {
    jest.useFakeTimers();
    document.documentElement.setAttribute("data-ui-theme", "light");

    setThemePreference("dark");
    expect(document.documentElement.classList.contains("theme-switching")).toBe(true);

    // `data-ui-theme` is already "dark", so this call resolves to a theme change
    // of nothing. Ending the switch here would snap the palette and the soften
    // blur to their end values in one frame.
    setThemePreference("dark");
    expect(document.documentElement.classList.contains("theme-switching")).toBe(true);

    jest.advanceTimersByTime(500);
    expect(document.documentElement.classList.contains("theme-switching")).toBe(false);
  });

  it("keeps both switch classes on while a switch is in flight", () => {
    jest.useFakeTimers();
    document.documentElement.setAttribute("data-ui-theme", "light");

    setThemePreference("dark");
    expect(document.documentElement.classList.contains("theme-switching")).toBe(true);
    expect(document.documentElement.classList.contains("theme-softening")).toBe(true);

    jest.advanceTimersByTime(500);
    expect(document.documentElement.classList.contains("theme-switching")).toBe(false);
    expect(document.documentElement.classList.contains("theme-softening")).toBe(false);
  });
});

describe("reduced motion", () => {
  it("switches instantly and never adds the switch class", () => {
    installBrowser({ reducedMotion: true });
    document.documentElement.setAttribute("data-ui-theme", "light");

    setThemePreference("dark");

    expect(document.documentElement.getAttribute("data-ui-theme")).toBe("dark");
    expect(document.documentElement.classList.contains("theme-switching")).toBe(false);
    expect(document.documentElement.classList.contains("theme-softening")).toBe(false);
  });

  it("honours the Web Demo motion override on the document", () => {
    document.documentElement.setAttribute("data-ui-theme", "light");
    document.documentElement.dataset.webDemoMotion = "reduce";

    setThemePreference("dark");

    expect(document.documentElement.classList.contains("theme-switching")).toBe(false);
    expect(document.documentElement.classList.contains("theme-softening")).toBe(false);
  });
});
