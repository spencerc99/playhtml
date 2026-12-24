// ABOUTME: Stores whether extension pages use light, dark, or the system's setting, and applies it.
// ABOUTME: `public/theme.js` applies the saved choice before first paint from a localStorage copy.
import browser from "webextension-polyfill";

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/** Also the localStorage key that `public/theme.js` reads. */
export const THEME_KEY = "wwo_theme";

export function parseTheme(value: unknown): Theme {
  return THEMES.find((theme) => theme === value) ?? "system";
}

/** Themes this page, and leaves a copy the next page can read before it paints. */
export function applyTheme(theme: Theme): void {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  document
    .querySelector('meta[name="color-scheme"]')
    ?.setAttribute("content", theme === "system" ? "light dark" : theme);
  try {
    if (theme === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Without localStorage the page still gets its theme, just after first paint.
  }
}

export async function readTheme(): Promise<Theme> {
  const stored = await browser.storage.local.get(THEME_KEY);
  return parseTheme(stored[THEME_KEY]);
}

export async function saveTheme(theme: Theme): Promise<void> {
  applyTheme(theme);
  await browser.storage.local.set({ [THEME_KEY]: theme });
}

/** Call once per extension page: applies the saved theme and follows changes to it. */
export function followTheme(): void {
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[THEME_KEY])
      applyTheme(parseTheme(changes[THEME_KEY].newValue));
  });
  readTheme()
    .then(applyTheme)
    .catch(() => {});
}
