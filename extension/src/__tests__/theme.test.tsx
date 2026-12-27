// ABOUTME: Covers the light or dark choice for extension pages.
// ABOUTME: Checks that a choice is applied, remembered, followed by open pages, and read before first paint.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import browser from "webextension-polyfill";
import {
  THEME_KEY,
  applyTheme,
  followTheme,
  parseTheme,
  saveTheme,
} from "../utils/theme";
import { useDarkMode } from "../utils/useDarkMode";

const root = document.documentElement;
const meta = () =>
  document.querySelector('meta[name="color-scheme"]')?.getAttribute("content");

describe("theme", () => {
  beforeEach(() => {
    document.head.innerHTML =
      '<meta name="color-scheme" content="light dark" />';
  });

  afterEach(() => {
    applyTheme("system");
    vi.restoreAllMocks();
  });

  it("treats a missing or unknown value as the system setting", () => {
    expect(parseTheme(undefined)).toBe("system");
    expect(parseTheme("sepia")).toBe("system");
    expect(parseTheme("dark")).toBe("dark");
  });

  it("applies and stores a choice, and clears it for the system setting", async () => {
    const set = vi.spyOn(browser.storage.local, "set").mockResolvedValue();

    await saveTheme("dark");
    expect(root.dataset.theme).toBe("dark");
    expect(meta()).toBe("dark");
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
    expect(set).toHaveBeenCalledWith({ [THEME_KEY]: "dark" });

    await saveTheme("system");
    expect(root.dataset.theme).toBeUndefined();
    expect(meta()).toBe("light dark");
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
  });

  it("applies the saved theme on load and follows changes from other pages", async () => {
    vi.spyOn(browser.storage.local, "get").mockResolvedValue({
      [THEME_KEY]: "light",
    });
    const add = vi.spyOn(browser.storage.onChanged, "addListener");

    followTheme();
    await vi.waitFor(() => expect(root.dataset.theme).toBe("light"));

    const listener = add.mock.calls.at(-1)![0];
    listener({ [THEME_KEY]: { newValue: "dark" } }, "local");
    expect(root.dataset.theme).toBe("dark");
    listener({ [THEME_KEY]: { newValue: "light" } }, "sync");
    expect(root.dataset.theme).toBe("dark");
  });

  it("applies the remembered choice from the script that runs before first paint", () => {
    const script = readFileSync(
      resolve(__dirname, "../../public/theme.js"),
      "utf8",
    );
    localStorage.setItem(THEME_KEY, "dark");
    new Function(script)();
    expect(root.dataset.theme).toBe("dark");
    expect(meta()).toBe("dark");
  });

  it("updates drawing code when the choice changes", async () => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    function Probe() {
      return <>{String(useDarkMode())}</>;
    }
    const container = document.createElement("div");
    const app = createRoot(container);
    act(() => app.render(<Probe />));
    expect(container.textContent).toBe("false");
    await act(async () => applyTheme("dark"));
    expect(container.textContent).toBe("true");
    act(() => app.unmount());
  });
});
