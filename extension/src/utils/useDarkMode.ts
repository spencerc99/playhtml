// ABOUTME: Tracks whether the page is showing in dark mode, for drawing code that CSS variables can't reach.
// ABOUTME: Follows the choice in settings (data-theme on the root), then the system's setting.
import { useEffect, useState } from "react";

const QUERY = "(prefers-color-scheme: dark)";

function isDark(): boolean {
  const { theme } = document.documentElement.dataset;
  if (theme === "dark" || theme === "light") return theme === "dark";
  // matchMedia is missing in some test environments.
  return window.matchMedia?.(QUERY)?.matches ?? false;
}

/** Only for pages that include `root-tokens`; other surfaces stay light. */
export function useDarkMode(): boolean {
  const [dark, setDark] = useState(isDark);

  useEffect(() => {
    const update = () => setDark(isDark());
    update();
    const media = window.matchMedia?.(QUERY);
    media?.addEventListener("change", update);
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributeFilter: ["data-theme"],
    });
    return () => {
      media?.removeEventListener("change", update);
      observer.disconnect();
    };
  }, []);

  return dark;
}
