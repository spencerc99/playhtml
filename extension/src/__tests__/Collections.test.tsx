// ABOUTME: Verifies the data collection settings screen surfaces local storage size.
// ABOUTME: Covers popup stats copy for local event data.

import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import browser from "webextension-polyfill";

vi.mock("../components/Collections.scss", () => ({}));
vi.mock("../components/TransferPanels.scss", () => ({}));
vi.mock("../utils/transferSections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/transferSections")>()),
  readableCollageIds: vi.fn(async () => ["collage-a", "collage-b"]),
}));

async function renderCollections() {
  const { Collections } = await import("../components/Collections");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(<Collections onBack={vi.fn()} />);
  });

  await act(async () => {
    await Promise.resolve();
  });

  return { container, root };
}

function cleanupRoot(root: Root, container: HTMLDivElement) {
  act(() => {
    root.unmount();
  });
  container.remove();
}

describe("Collections", () => {
  beforeEach(() => {
    vi.resetModules();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      onboarding_complete: "true",
    });
    vi.mocked(browser.storage.local.set).mockResolvedValue(undefined);
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 1, url: "https://example.com" } as any,
    ]);
    vi.mocked(browser.tabs.sendMessage).mockResolvedValue({ statuses: [] });
    vi.mocked(browser.runtime.sendMessage).mockImplementation(async (message) => {
      if (message?.type === "GET_STORAGE_STATS") {
        return {
          success: true,
          stats: {
            totalEvents: 128430,
            estimatedSizeBytes: 1536,
            estimatedSizeBytesByType: { element: 5242880 },
            localUsageBytes: 3145728,
            oldestEvent: Date.now(),
            countsByType: { cursor: 88210, keyboard: 8108, element: 2819 },
          },
        };
      }
      return { success: true };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("shows local storage size and stored event counts below collector choices", async () => {
    const { container, root } = await renderCollections();

    try {
      const text = container.textContent ?? "";
      const keyboardIndex = text.indexOf("Keyboard");
      const titleIndex = text.indexOf("Local database");
      const storageIndex = text.indexOf("3.0 MBlocal storage");
      const eventsIndex = text.indexOf("128Kevents");
      const sizeIndex = text.indexOf("1.5 KBevent data");
      const exportIndex = text.indexOf("Export data");

      expect(keyboardIndex).toBeGreaterThanOrEqual(0);
      expect(titleIndex).toBeGreaterThan(keyboardIndex);
      expect(storageIndex).toBeGreaterThanOrEqual(0);
      expect(eventsIndex).toBeGreaterThanOrEqual(0);
      expect(sizeIndex).toBeGreaterThanOrEqual(0);
      expect(text).toContain("5.0 MBinternet scraps");
      expect(storageIndex).toBeGreaterThan(titleIndex);
      expect(storageIndex).toBeGreaterThan(keyboardIndex);
      expect(exportIndex).toBeGreaterThan(sizeIndex);
      expect(
        container.querySelector('[aria-label="cursor events: 88K"]'),
      ).not.toBeNull();
      expect(
        container.querySelector('[aria-label="keyboard events: 8.1K"]'),
      ).not.toBeNull();
    } finally {
      cleanupRoot(root, container);
    }
  });

  it("shows local storage size even when no collection events are stored", async () => {
    vi.mocked(browser.runtime.sendMessage).mockImplementation(async (message) => {
      if (message?.type === "GET_STORAGE_STATS") {
        return {
          success: true,
          stats: {
            totalEvents: 0,
            estimatedSizeBytes: 0,
            estimatedSizeBytesByType: {},
            localUsageBytes: 2048,
            oldestEvent: 0,
            countsByType: {},
          },
        };
      }
      return { success: true };
    });

    const { container, root } = await renderCollections();

    try {
      const text = container.textContent ?? "";

      expect(text).toContain("Local database");
      expect(text).toContain("2.0 KBlocal storage");
      expect(text).toContain("0events");
      expect(text).toContain("0 Bevent data");
    } finally {
      cleanupRoot(root, container);
    }
  });

  it("renders storage stats from a background worker without per-type sizes", async () => {
    vi.mocked(browser.runtime.sendMessage).mockImplementation(async (message) => {
      if (message?.type === "GET_STORAGE_STATS") {
        return {
          success: true,
          stats: {
            totalEvents: 12,
            estimatedSizeBytes: 1536,
            localUsageBytes: 2048,
            oldestEvent: Date.now(),
            countsByType: { cursor: 12 },
          },
        };
      }
      return { success: true };
    });

    const { container, root } = await renderCollections();

    try {
      const text = container.textContent ?? "";

      expect(text).toContain("12events");
      expect(text).toContain("1.5 KBevent data");
      expect(text).not.toContain("internet scraps");
    } finally {
      cleanupRoot(root, container);
    }
  });

  it("hides local storage stats when all collectors are off", async () => {
    vi.mocked(browser.storage.local.get).mockImplementation(async (keys) => {
      if (
        Array.isArray(keys) &&
        keys.some((key) => key.startsWith("collection_mode_"))
      ) {
        return Object.fromEntries(keys.map((key) => [key, "off"]));
      }
      return {};
    });

    const { container, root } = await renderCollections();

    try {
      const text = container.textContent ?? "";

      expect(text).not.toContain("local storage");
      expect(text).not.toContain("event data");
      expect(text).not.toContain("Local database");
      expect(text).toContain("Export data");
    } finally {
      cleanupRoot(root, container);
    }
  });

  it("shows everything off and saves nothing before setup is done", async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({});

    const { container, root } = await renderCollections();

    try {
      expect(
        container.querySelector<HTMLInputElement>(
          'input[name="mode-cursor"]:checked',
        )?.value,
      ).toBe("off");
      expect(browser.storage.local.set).not.toHaveBeenCalledWith(
        expect.objectContaining({ collection_mode_cursor: expect.anything() }),
      );
    } finally {
      cleanupRoot(root, container);
    }
  });

  it("follows modes and filtered words changed in another tab", async () => {
    const { container, root } = await renderCollections();

    try {
      const stored = {
        onboarding_complete: "true",
        collection_mode_cursor: "off",
        collection_keyboard_privacy_level: 100,
        collection_keyboard_filter_substrings: ["hush"],
      };
      vi.mocked(browser.storage.local.get).mockResolvedValue(stored);
      await act(async () => {
        for (const [listener] of vi.mocked(browser.storage.onChanged.addListener)
          .mock.calls) {
          listener(
            {
              collection_mode_cursor: { newValue: "off" },
              collection_keyboard_privacy_level: { newValue: 100 },
              collection_keyboard_filter_substrings: { newValue: ["hush"] },
            },
            "local",
          );
        }
      });

      expect(
        container.querySelector<HTMLInputElement>(
          'input[name="mode-cursor"]:checked',
        )?.value,
      ).toBe("off");
      expect(container.textContent).toContain("hush");
    } finally {
      cleanupRoot(root, container);
    }
  });

  it("offers no shared mode for the scrap collector", async () => {
    vi.mocked(browser.storage.local.get).mockImplementation(async (keys) => {
      if (keys === "wwoFeatureAccess") {
        return { wwoFeatureAccess: { features: { SCRAPS: { stage: "beta", available: true } }, checkedAt: 1 } };
      }
      if (keys === "wwoFeatureOverrides") {
        return { wwoFeatureOverrides: { SCRAPS: true } };
      }
      return {};
    });

    const { container, root } = await renderCollections();

    try {
      const scrapModes = Array.from(
        container.querySelectorAll<HTMLInputElement>(
          'input[name="mode-element"]',
        ),
      ).map((input) => input.value);
      const cursorModes = Array.from(
        container.querySelectorAll<HTMLInputElement>(
          'input[name="mode-cursor"]',
        ),
      ).map((input) => input.value);

      expect(scrapModes).toEqual(["off", "local"]);
      expect(cursorModes).toEqual(["off", "local", "shared"]);
    } finally {
      cleanupRoot(root, container);
    }
  });

  it("shows a stored shared scrap mode as local and repairs storage", async () => {
    vi.mocked(browser.storage.local.get).mockImplementation(async (keys) => {
      if (keys === "wwoFeatureAccess") {
        return { wwoFeatureAccess: { features: { SCRAPS: { stage: "beta", available: true } }, checkedAt: 1 } };
      }
      if (keys === "wwoFeatureOverrides") {
        return { wwoFeatureOverrides: { SCRAPS: true } };
      }
      if (
        Array.isArray(keys) &&
        keys.some((key) => key.startsWith("collection_mode_"))
      ) {
        return { collection_mode_element: "shared" };
      }
      return {};
    });

    const { container, root } = await renderCollections();

    try {
      const checked = Array.from(
        container.querySelectorAll<HTMLInputElement>(
          'input[name="mode-element"]',
        ),
      ).filter((input) => input.checked);

      expect(checked.map((input) => input.value)).toEqual(["local"]);
      expect(browser.storage.local.set).toHaveBeenCalledWith(
        expect.objectContaining({ collection_mode_element: "local" }),
      );
    } finally {
      cleanupRoot(root, container);
    }
  });

  it("does not message content scripts on Safari extension pages", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(browser.tabs.query).mockResolvedValue([
      {
        id: 1,
        url: "safari-web-extension://test/walking-record.html",
      } as any,
    ]);

    const { container, root } = await renderCollections();

    try {
      expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        "Failed to load collectors:",
        expect.objectContaining({
          message: "Content script not available on this page",
        }),
      );
    } finally {
      cleanupRoot(root, container);
    }
  });

  it("saves a keyboard legibility change without asking the active tab for collectors", async () => {
    const { container, root } = await renderCollections();

    try {
      vi.mocked(browser.tabs.query).mockClear();
      vi.mocked(browser.tabs.sendMessage).mockClear();
      const partial = Array.from(
        container.querySelectorAll<HTMLButtonElement>(
          ".collector-card__legibility-stop",
        ),
      ).find((button) => button.textContent === "Partial");
      if (!partial) throw new Error("no Partial legibility stop");

      await act(async () => {
        partial.click();
      });

      expect(browser.storage.local.set).toHaveBeenCalledWith({
        collection_keyboard_privacy_level: 50,
      });
      expect(partial.className).toContain(
        "collector-card__legibility-stop--active",
      );
      expect(browser.tabs.query).not.toHaveBeenCalled();
      expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
    } finally {
      cleanupRoot(root, container);
    }
  });

  it("shows the export picker counting until stored counts arrive", async () => {
    let finishStats: (value: unknown) => void = () => {};
    vi.mocked(browser.runtime.sendMessage).mockImplementation(
      async (message) => {
        if (message?.type === "GET_STORAGE_STATS") {
          return new Promise((resolve) => {
            finishStats = resolve;
          });
        }
        return { success: true };
      },
    );
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      collection_mode_cursor: "local",
    });
    const { YourDataSection } = await import("../components/Collections");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<YourDataSection />);
    });

    try {
      const openPicker = Array.from(
        container.querySelectorAll<HTMLButtonElement>("button"),
      ).find((button) => button.textContent === "Export data");
      if (!openPicker) throw new Error("no Export data button");
      await act(async () => {
        openPicker.click();
      });

      const picker = () =>
        container.querySelector<HTMLElement>(".transfer-card__rows")
          ?.textContent ?? "";
      const exportButton = () =>
        container.querySelector<HTMLButtonElement>(".transfer-card__primary");
      expect(picker()).toContain("Browsing historyCounting…");
      expect(picker()).toContain("ScrapsCounting…");
      expect(picker()).not.toContain("0 events");
      expect(exportButton()?.disabled).toBe(true);
      expect(container.textContent).toContain("Local database");

      await act(async () => {
        finishStats({
          success: true,
          stats: {
            totalEvents: 1200,
            estimatedSizeBytes: 1536,
            estimatedSizeBytesByType: {},
            localUsageBytes: 3145728,
            oldestEvent: Date.now(),
            countsByType: { cursor: 1000, element: 200 },
          },
        });
      });

      expect(picker()).toContain("1,000 events");
      expect(picker()).toContain("200 scraps");
      expect(picker()).toContain("2 collages");
      expect(picker()).not.toContain("Counting…");
      expect(exportButton()?.disabled).toBe(false);
    } finally {
      cleanupRoot(root, container);
    }
  });
});
