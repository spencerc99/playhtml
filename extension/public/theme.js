// ABOUTME: Applies the saved light or dark choice before an extension page first paints.
// ABOUTME: Runs as a blocking script; src/utils/theme.ts keeps the localStorage copy up to date.
try {
  const theme = localStorage.getItem("wwo_theme");
  if (theme === "light" || theme === "dark") {
    document.documentElement.dataset.theme = theme;
    document
      .querySelector('meta[name="color-scheme"]')
      ?.setAttribute("content", theme);
  }
} catch {
  // The page applies the saved theme once it loads.
}
