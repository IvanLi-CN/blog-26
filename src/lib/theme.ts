import { UI, type UiResolvedTheme, type UiThemeSelection } from "@/config/site";

export const UI_THEME_PREFERENCE_EVENT = "ui:theme-preference-change";

export type ThemeSwitchOptions = {
  /** Set false for initial paints and stored-preference re-applies. */
  animate?: boolean;
};

const THEME_SWITCH_CLASS = "theme-switching";
const THEME_SOFTEN_CLASS = "theme-softening";
const THEME_SWITCH_FALLBACK_MS = 360;
const THEME_SWITCH_SETTLE_MS = 60;

export function normalizeThemeSelection(
  selectedTheme: UiThemeSelection | string
): UiThemeSelection {
  if (selectedTheme === "light" || selectedTheme === "dark" || selectedTheme === "system") {
    return selectedTheme;
  }

  if (UI.theme.legacyDark.includes(selectedTheme as (typeof UI.theme.legacyDark)[number])) {
    return "dark";
  }

  if (UI.theme.legacyLight.includes(selectedTheme as (typeof UI.theme.legacyLight)[number])) {
    return "light";
  }

  return "system";
}

export function resolveThemeName(
  selectedTheme: UiThemeSelection | string,
  prefersDark: boolean
): UiResolvedTheme {
  const normalizedTheme = normalizeThemeSelection(selectedTheme);

  if (normalizedTheme === "system") {
    return prefersDark ? "dark" : "light";
  }

  return normalizedTheme === "dark" ? "dark" : "light";
}

export function isDarkTheme(theme: UiThemeSelection | UiResolvedTheme | string): boolean {
  return normalizeThemeSelection(theme) === "dark";
}

export function resolveSelectedTheme(selectedTheme: UiThemeSelection | string): UiResolvedTheme {
  return resolveThemeName(selectedTheme, window.matchMedia("(prefers-color-scheme: dark)").matches);
}

/**
 * Publishes the resolved page background to the browser chrome. During a
 * transition the token carries an intermediate colour, so callers defer this
 * until the switch settles.
 */
export function syncThemeColor() {
  // Mid-switch the token holds an intermediate colour; the settle timer
  // republishes once the palette has landed.
  if (document.documentElement.classList.contains(THEME_SWITCH_CLASS)) return;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const backgroundColor = window
    .getComputedStyle(document.documentElement)
    .getPropertyValue("--nature-bg")
    .trim();
  if (themeColor && backgroundColor) themeColor.setAttribute("content", backgroundColor);
}

export function applyThemeToDocument(
  selectedTheme: UiThemeSelection | string,
  options: { syncColor?: boolean } = {}
): UiResolvedTheme {
  const normalizedTheme = normalizeThemeSelection(selectedTheme);
  const resolvedTheme = resolveSelectedTheme(normalizedTheme);

  const root = document.documentElement;
  root.setAttribute("data-ui-theme", resolvedTheme);
  root.setAttribute("data-ui-preference", normalizedTheme);
  root.setAttribute("data-theme", resolvedTheme);
  root.classList.toggle("dark", isDarkTheme(resolvedTheme));
  root.style.colorScheme = resolvedTheme;
  if (options.syncColor !== false) syncThemeColor();

  return resolvedTheme;
}

/** Timer handle, or null when no switch is in flight. */
let switchSettleTimer: number | null = null;

function prefersReducedMotion(): boolean {
  if (document.documentElement.dataset.webDemoMotion === "reduce") return true;
  if (typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * A switch animates only when it changes the resolved theme. First paint, a
 * stored-preference re-apply, and a reduced-motion request stay instant.
 */
export function shouldAnimateThemeSwitch(nextResolvedTheme: UiResolvedTheme): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.getAttribute("data-ui-theme") === nextResolvedTheme) return false;
  return !prefersReducedMotion();
}

function parseCssTime(value: string): number {
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return 0;
  return value.trim().endsWith("ms") ? amount : amount * 1000;
}

function longestTransitionMs(element: Element): number {
  const style = window.getComputedStyle(element);
  const durations = style.transitionDuration.split(",");
  const delays = style.transitionDelay.split(",");
  if (durations[0] === "") return 0;
  let longest = 0;
  for (const [index, duration] of durations.entries()) {
    const delay = delays[index % delays.length] ?? "0s";
    longest = Math.max(longest, parseCssTime(duration) + parseCssTime(delay));
  }
  return longest;
}

/**
 * When the switch is over. Every switch token is declared on `html` and carries
 * the same duration, so `html` alone decides when the class can go. Read from
 * CSS rather than duplicated here, so retuning the duration needs no JS change.
 */
function themeSwitchDurationMs(): number {
  return longestTransitionMs(document.documentElement) || THEME_SWITCH_FALLBACK_MS;
}

function clearSwitchTimer() {
  if (switchSettleTimer !== null) {
    window.clearTimeout(switchSettleTimer);
    switchSettleTimer = null;
  }
}

function endThemeSwitch() {
  clearSwitchTimer();
  document.documentElement.classList.remove(THEME_SWITCH_CLASS, THEME_SOFTEN_CLASS);
}

function beginThemeSwitch() {
  const root = document.documentElement;
  clearSwitchTimer();
  // The class must be in effect before the theme attributes change; otherwise
  // the new token values commit on the same frame as the transition declaration
  // and there is nothing to interpolate from.
  root.classList.add(THEME_SWITCH_CLASS);
  // The soften animation restarts once per switch. A class that is already
  // present cannot restart its animation, so a second switch inside the window
  // would keep the first timeline and end the blur before the second crossing.
  // Toggling this class alone leaves `theme-switching` in place, so the token
  // transition retargets from its current values instead of snapping to the
  // previous target and back.
  root.classList.remove(THEME_SOFTEN_CLASS);
  void root.offsetWidth;
  root.classList.add(THEME_SOFTEN_CLASS);
  void root.offsetWidth;
}

function scheduleSwitchSettle() {
  const durationMs = themeSwitchDurationMs();
  switchSettleTimer = window.setTimeout(() => {
    switchSettleTimer = null;
    document.documentElement.classList.remove(THEME_SWITCH_CLASS, THEME_SOFTEN_CLASS);
    // Colours have settled, so the browser chrome colour can be read.
    syncThemeColor();
  }, durationMs + THEME_SWITCH_SETTLE_MS);
}

export function setThemePreference(
  selectedTheme: UiThemeSelection | string,
  options: ThemeSwitchOptions = {}
) {
  const normalizedTheme = normalizeThemeSelection(selectedTheme);
  localStorage.setItem("theme", normalizedTheme);

  const nextResolvedTheme = resolveSelectedTheme(normalizedTheme);
  const animate = options.animate !== false && shouldAnimateThemeSwitch(nextResolvedTheme);

  let resolvedTheme = nextResolvedTheme;
  if (animate) {
    beginThemeSwitch();
    // The chrome colour waits for the settled background.
    resolvedTheme = applyThemeToDocument(normalizedTheme, { syncColor: false });
    scheduleSwitchSettle();
  } else {
    // Only tear the class down when no switch is running. A re-selection that
    // resolves to the theme already applied has nothing to change, and ending
    // the switch there cuts the running transition and its soften animation
    // mid-window — the pop this mechanism exists to remove. The settle timer
    // doubles as the in-flight flag; with none pending this still clears a
    // class left behind by an interrupted switch.
    if (switchSettleTimer === null) endThemeSwitch();
    resolvedTheme = applyThemeToDocument(normalizedTheme);
  }

  window.dispatchEvent(
    new CustomEvent<{ theme: UiThemeSelection; resolvedTheme: UiResolvedTheme }>(
      UI_THEME_PREFERENCE_EVENT,
      { detail: { theme: normalizedTheme, resolvedTheme } }
    )
  );
  return resolvedTheme;
}
