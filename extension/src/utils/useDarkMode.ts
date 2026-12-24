// ABOUTME: Tracks the system's dark-mode setting for drawing code that CSS variables can't reach.
// ABOUTME: Reads false where matchMedia is unavailable (some test environments).
import { useEffect, useState } from "react";

const QUERY = "(prefers-color-scheme: dark)";

/** Only for pages that include `root-tokens`; other surfaces stay light. */
export function useDarkMode(): boolean {
  const [dark, setDark] = useState(
    () => window.matchMedia?.(QUERY)?.matches ?? false,
  );

  useEffect(() => {
    const media = window.matchMedia?.(QUERY);
    if (!media) return;
    const update = () => setDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return dark;
}
