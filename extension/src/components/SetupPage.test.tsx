// ABOUTME: Verifies first-time setup preserves its completion previews before completion.
// ABOUTME: Covers importing earlier data, History, Wikipedia, milestone, and dev-navigation content.

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import browser from "webextension-polyfill";
import SetupPage from "./SetupPage";
import { savePlayerColor } from "../storage/playerColor";
import {
  getPublicPlayerIdentity,
  saveStoredPlayerIdentity,
} from "../storage/playerIdentity";
import { gzipExport } from "../utils/dataTransfer";
import type { ExportedSetup } from "../utils/exportedSetup";
import type { FeatureOverrides } from "../flags";

vi.mock("./Collections.scss", () => ({}));
vi.mock("./TransferPanels.scss", () => ({}));
vi.mock("./SetupPage.scss", () => ({}));
vi.mock("./TrailsHero", () => ({
  TrailsHero: () => null,
}));
vi.mock("./Collections", () => ({
  CollectorList: ({
    modes,
    onModeChange,
  }: {
    modes: Record<string, string>;
    onModeChange: (type: string, mode: string) => void;
  }) => (
    <div>
      collector choices: cursor {modes.cursor}, keyboard {modes.keyboard}
      <button onClick={() => onModeChange("cursor", "local")}>
        Keep cursor local
      </button>
    </div>
  ),
}));
vi.mock("./MilestoneToastPreview", () => ({
  MilestoneToastPreview: () => <div>milestone preview</div>,
}));
vi.mock("@movement/config", () => ({
  WORKER_URL: "https://worker.example",
}));
vi.mock("../storage/playerColor", () => ({
  savePlayerColor: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../storage/playerIdentity", () => ({
  getPublicPlayerIdentity: vi.fn().mockResolvedValue({
    playerStyle: { colorPalette: ["#4a9a8a"] },
  }),
  saveStoredPlayerIdentity: vi.fn().mockResolvedValue(undefined),
}));

const importedPerson = {
  public: {
    publicKey: "pk_imported_person",
    createdAt: 1,
    playerStyle: { colorPalette: ["#aa3366"] },
  },
  privateKey: { kty: "EC" },
};

const carriedSetup: ExportedSetup = {
  modes: { cursor: "shared", navigation: "local", keyboard: "off" },
  legibility: 20,
  filteredWords: ["hush"],
  sites: { "bank.example": { level: "off", since: 5 } },
  newTab: true,
};

async function exportFile(
  setup?: ExportedSetup,
  experiments?: FeatureOverrides,
  person = importedPerson,
): Promise<File> {
  const pages = [
    [
      { id: "one", type: "cursor" },
      { id: "two", type: "cursor" },
    ],
  ] as any[];
  const blob = await gzipExport({
    exportedAt: Date.UTC(2026, 10, 8, 12),
    packedIn: "Chrome",
    contents: {
      history: 2,
      you: true,
      youColor: person.public.playerStyle.colorPalette[0],
      youId: person.public.publicKey,
      ...(setup ? { setup: true } : {}),
    },
    readEventPage: async () => pages.shift() ?? null,
    identity: person.public,
    you: person,
    setup,
    experiments,
  });
  return new File([await blob.arrayBuffer()], "we-were-online.json.gz");
}

async function pickFile(container: HTMLElement, ...files: File[]) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("Missing file input");
  Object.defineProperty(input, "files", { value: files, configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** Runs the check until it passes, letting React settle between tries. */
async function eventually(check: () => void) {
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    check();
  });
}

async function renderSetup() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(<SetupPage />);
    await Promise.resolve();
  });

  return { container, root };
}

function button(container: HTMLElement, label: string): HTMLButtonElement {
  const match = Array.from(
    container.querySelectorAll<HTMLButtonElement>("button"),
  ).find((candidate) => candidate.textContent?.trim() === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

async function click(container: HTMLElement, label: string) {
  await act(async () => {
    button(container, label).click();
    await Promise.resolve();
  });
}

async function fillEmail(container: HTMLElement, value: string) {
  const email = container.querySelector<HTMLInputElement>(
    'input[type="email"]',
  );
  if (!email) throw new Error("Missing email input");

  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setValue?.call(email, value);
    email.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function cleanup(root: Root, container: HTMLDivElement) {
  act(() => root.unmount());
  container.remove();
}

describe("SetupPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    Object.assign(browser.runtime, {
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
    });
    window.history.replaceState({}, "", "/");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null)));
    vi.mocked(browser.storage.local.get).mockResolvedValue({});
    vi.mocked(getPublicPlayerIdentity).mockResolvedValue({
      publicKey: "pk_new_here",
      createdAt: 1,
      playerStyle: { colorPalette: ["#4a9a8a"] },
    });
    vi.mocked(browser.tabs.getCurrent).mockResolvedValue({
      id: 1,
      index: 0,
      highlighted: true,
      active: true,
      pinned: false,
      incognito: false,
    });
    vi.mocked(browser.tabs.remove).mockResolvedValue(undefined);
    vi.spyOn(window, "close").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("keeps the original completion tips and adds History and Wikipedia", async () => {
    const { container, root } = await renderSetup();

    try {
      expect(container.textContent).toContain(
        "we were online turns the existing Internet into a living, shared world. Let's get you set up in a few steps so we can respect your preferences for privacy and share how the extension works.",
      );
      expect(container.textContent).toContain(
        "Email for project updates (optional)",
      );
      expect(container.textContent).toContain(
        "Get occasional updates about we were online and opportunities to help shape new features",
      );
      expect(container.textContent).toContain("Help shape WWO");
      expect(container.textContent).toContain("takes about a minute");
      expect(container.textContent).not.toContain("The Discord is always open");
      expect(
        container.querySelector(".setup-step__discord-card svg"),
      ).toBeNull();
      expect(container.querySelector('input[type="email"]')).not.toBeNull();

      await click(container, "Get started");
      await click(container, "Continue");

      expect(container.textContent).toContain("All set!");
      expect(
        container.querySelector(".setup-page__inner--complete"),
      ).not.toBeNull();
      expect(container.querySelector(".setup-step--complete")).not.toBeNull();
      expect(container.textContent).toContain("See your trail, anywhere");
      expect(
        container.querySelector(".setup-step__trail-preview"),
      ).not.toBeNull();
      expect(
        container
          .querySelector(".setup-step__trail-preview svg")
          ?.getAttribute("aria-hidden"),
      ).toBe("true");
      expect(container.textContent).toContain("See your progress");
      expect(container.textContent).toContain(
        "in your browser toolbar anytime to see your current portrait. Pin it to keep it one click away.",
      );
      const toolbarIcon = container.querySelector(
        ".setup-step__progress-note .setup-step__toolbar-icon img",
      );
      expect(toolbarIcon?.getAttribute("src")).toContain("icon/32.png");
      expect(toolbarIcon?.getAttribute("alt")).toBe(
        "we were online extension icon",
      );
      expect(container.textContent).not.toContain("See your current portrait");
      expect(
        container.querySelector(".setup-step__portrait-preview"),
      ).toBeNull();
      expect(container.textContent).toContain("Review your browsing");
      expect(container.textContent).toContain("milestone preview");
      expect(container.textContent).toContain(
        "We'll share some of your progress as you browse.",
      );
      expect(container.textContent).toContain("Wikipedia feels inhabited");
      expect(container.querySelector('input[type="email"]')).toBeNull();
      expect(browser.storage.local.set).toHaveBeenCalled();
      expect(browser.storage.local.set).not.toHaveBeenCalledWith(
        expect.objectContaining({ onboarding_complete: "true" }),
      );
      expect(savePlayerColor).toHaveBeenCalledWith("#4a9a8a");

      await click(container, "Finish setup");

      expect(browser.storage.local.set).toHaveBeenCalledWith(
        expect.objectContaining({ onboarding_complete: "true" }),
      );
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      cleanup(root, container);
    }
  });

  it("becomes the person the preview showed when two files hold different ones", async () => {
    vi.mocked(browser.runtime.sendMessage).mockResolvedValue({
      success: true,
      imported: 2,
      alreadyHeld: 0,
      scrapsAdded: false,
    });
    const { container, root } = await renderSetup();

    try {
      await click(container, "Import your data");
      await pickFile(
        container,
        await exportFile(),
        await exportFile(undefined, undefined, {
          ...importedPerson,
          public: { ...importedPerson.public, publicKey: "pk_someone_else" },
        }),
      );
      await eventually(() =>
        expect(container.textContent).toContain("pk_impo…person"),
      );
      await click(container, "Import");
      await eventually(() =>
        expect(container.textContent).toContain("Imported 4 events."),
      );
      expect(vi.mocked(saveStoredPlayerIdentity).mock.calls).toEqual([
        [importedPerson],
      ]);
    } finally {
      cleanup(root, container);
    }
  });

  it("imports a data file and carries that person's color into the next step", async () => {
    vi.mocked(browser.runtime.sendMessage).mockImplementation(
      async (message: any) =>
        message.type === "IMPORT_EVENT_BATCH"
          ? {
              success: true,
              imported: message.events.length,
              alreadyHeld: 0,
              scrapsAdded: false,
            }
          : { success: true },
    );
    vi.mocked(saveStoredPlayerIdentity).mockImplementationOnce(
      async (identity) => {
        vi.mocked(getPublicPlayerIdentity).mockResolvedValue(identity.public);
      },
    );
    const { container, root } = await renderSetup();

    try {
      await fillEmail(container, "person@example.com");
      await click(container, "Import your data");
      await pickFile(container, await exportFile());
      await eventually(() =>
        expect(container.textContent).toContain("Keep being you"),
      );
      expect(container.textContent).not.toContain("Get started");
      expect(container.textContent).not.toContain("nothing else to set up");

      await click(container, "Import");
      await eventually(() =>
        expect(container.textContent).toContain("Personalize your portrait"),
      );
      expect(container.textContent).toContain("Imported 2 events.");
      expect(saveStoredPlayerIdentity).toHaveBeenCalledWith(importedPerson);
      expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
        type: "FINISH_IMPORT",
        scrapsAdded: false,
        becameYou: true,
      });

      await click(container, "Continue");
      expect(savePlayerColor).toHaveBeenCalledWith("#aa3366");
      expect(container.textContent).toContain("All set!");
      expect(container.textContent).not.toContain("Wikipedia feels inhabited");
      expect(browser.storage.local.set).toHaveBeenCalledWith({
        onboarding_complete: "true",
      });
      await vi.waitFor(() =>
        expect(browser.storage.local.set).toHaveBeenCalledWith(
          expect.objectContaining({ setup_email: "person@example.com" }),
        ),
      );
    } finally {
      cleanup(root, container);
    }
  });

  it("lets the macOS file picker select an export", async () => {
    const { container, root } = await renderSetup();
    try {
      const accept = container
        .querySelector('input[type="file"]')
        ?.getAttribute("accept");
      const file = await exportFile();
      // macOS matches only what follows the last dot. With ".json.gz", Firefox grays out every export.
      const lastExtension = file.name.slice(file.name.lastIndexOf("."));
      expect(accept?.split(",")).toContain(lastExtension);
    } finally {
      cleanup(root, container);
    }
  });

  it("finishes setup from a file that carries sharing choices", async () => {
    vi.mocked(browser.runtime.sendMessage).mockResolvedValue({
      success: true,
      imported: 2,
      alreadyHeld: 0,
      scrapsAdded: false,
    });
    const { container, root } = await renderSetup();

    try {
      await pickFile(container, await exportFile(carriedSetup));
      await eventually(() =>
        expect(container.textContent).toContain("nothing else to set up"),
      );
      await click(container, "Import");
      await eventually(() => button(container, "Close setup"));

      expect(browser.storage.local.set).toHaveBeenCalledWith({
        collection_mode_cursor: "shared",
        collection_mode_navigation: "local",
        collection_mode_keyboard: "off",
        // Not in the file, so it stays on this device.
        collection_mode_viewport: "local",
        collection_mode_element: "local",
        collection_keyboard_privacy_level: 20,
        collection_keyboard_filter_substrings: ["hush"],
        site_settings: { "bank.example": { level: "off", since: 5 } },
        newtab_takeover_enabled: true,
        onboarding_complete: "true",
      });
      expect(container.textContent).toContain("cursor shared, keyboard off");
      await click(container, "Keep cursor local");
      expect(browser.storage.local.set).toHaveBeenLastCalledWith({
        collection_mode_cursor: "local",
      });
      await click(container, "Close setup");
      await vi.waitFor(() =>
        expect(browser.tabs.remove).toHaveBeenCalledWith(1),
      );
    } finally {
      cleanup(root, container);
    }
  });

  it.each([
    ["Keep being you", { wwoFeatureOverrides: { COMMUTE: false } }],
    ["Start fresh", undefined],
  ])("%s decides whether experiment choices come along", async (who, saved) => {
    vi.mocked(browser.runtime.sendMessage).mockResolvedValue({
      success: true,
      imported: 2,
      alreadyHeld: 0,
      scrapsAdded: false,
    });
    const { container, root } = await renderSetup();

    try {
      await pickFile(
        container,
        await exportFile(carriedSetup, { COMMUTE: false }),
      );
      await eventually(() => button(container, "Import"));
      const option = [
        ...container.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
      ].find((input) => input.closest("label")?.textContent?.includes(who));
      await act(async () => option!.click());
      await click(container, "Import");
      await eventually(() => button(container, "Close setup"));

      const written = vi
        .mocked(browser.storage.local.set)
        .mock.calls.map(([items]) => items)
        .find((items) => "wwoFeatureOverrides" in items);
      expect(written).toEqual(saved);
    } finally {
      cleanup(root, container);
    }
  });

  /** Experiment choices kept in storage, starting from the ones given. */
  function keepExperiments(initial?: FeatureOverrides) {
    const kept = { wwoFeatureOverrides: initial };
    vi.mocked(browser.storage.local.get).mockImplementation(async (keys) =>
      keys === "wwoFeatureOverrides" ? { ...kept } : {},
    );
    vi.mocked(browser.storage.local.set).mockImplementation(async (items) => {
      if ("wwoFeatureOverrides" in items) Object.assign(kept, items);
    });
    vi.mocked(browser.runtime.sendMessage).mockResolvedValue({
      success: true,
      imported: 2,
      alreadyHeld: 0,
      scrapsAdded: false,
    });
    return kept;
  }

  it("keeps newer experiment choices when the same person is imported again", async () => {
    const kept = keepExperiments({ COMMUTE: true });
    vi.mocked(getPublicPlayerIdentity).mockResolvedValue(
      importedPerson.public as never,
    );
    const { container, root } = await renderSetup();

    try {
      await pickFile(
        container,
        await exportFile(carriedSetup, { COMMUTE: false, EMOTES: false }),
      );
      await eventually(() => button(container, "Import"));
      await click(container, "Import");
      await eventually(() => button(container, "Close setup"));
      expect(kept.wwoFeatureOverrides).toEqual({
        COMMUTE: true,
        EMOTES: false,
      });
    } finally {
      cleanup(root, container);
    }
  });

  it("takes one person and only their experiment choices from several files", async () => {
    const kept = keepExperiments();
    const other = {
      ...importedPerson,
      public: { ...importedPerson.public, publicKey: "pk_someone_else" },
    };
    const { container, root } = await renderSetup();

    try {
      await pickFile(
        container,
        await exportFile(undefined, { COMMUTE: false }),
        await exportFile(undefined, { BOTTLES: false }, other),
      );
      await eventually(() => button(container, "Import"));
      await click(container, "Import");
      await eventually(() =>
        expect(container.textContent).toContain("Imported 4 events"),
      );
      expect(vi.mocked(saveStoredPlayerIdentity).mock.calls).toEqual([
        [importedPerson],
      ]);
      expect(kept.wwoFeatureOverrides).toEqual({ COMMUTE: false });
    } finally {
      cleanup(root, container);
    }
  });

  it("still carries private sites when saving the choices needs a second try", async () => {
    vi.mocked(browser.runtime.sendMessage).mockResolvedValue({
      success: true,
      imported: 2,
      alreadyHeld: 0,
      scrapsAdded: false,
    });
    vi.mocked(browser.storage.local.set).mockRejectedValueOnce(
      new Error("storage failed"),
    );
    const { container, root } = await renderSetup();

    try {
      await pickFile(container, await exportFile(carriedSetup));
      await eventually(() => button(container, "Import"));
      await click(container, "Import");
      await eventually(() => button(container, "Try again"));

      await click(container, "Try again");
      await eventually(() => button(container, "Close setup"));
      expect(browser.storage.local.set).toHaveBeenCalledWith(
        expect.objectContaining({
          collection_mode_cursor: "shared",
          site_settings: carriedSetup.sites,
          collection_keyboard_filter_substrings: ["hush"],
        }),
      );
    } finally {
      cleanup(root, container);
    }
  });

  it("keeps the imported person's color when the import fails after becoming them", async () => {
    vi.mocked(browser.runtime.sendMessage).mockImplementation(
      async (message: any) =>
        message.type === "IMPORT_EVENT_BATCH"
          ? { success: true, imported: 2, alreadyHeld: 0, scrapsAdded: false }
          : { success: false, error: "stats failed" },
    );
    vi.mocked(saveStoredPlayerIdentity).mockImplementationOnce(
      async (identity) => {
        vi.mocked(getPublicPlayerIdentity).mockResolvedValue(identity.public);
      },
    );
    const { container, root } = await renderSetup();

    try {
      await pickFile(container, await exportFile());
      await eventually(() => button(container, "Import"));
      await click(container, "Import");
      await eventually(() =>
        expect(
          container.querySelector('[role="alert"]')?.textContent,
        ).toContain("Import failed: stats failed"),
      );

      await click(container, "Get started");
      await click(container, "Continue");
      expect(savePlayerColor).toHaveBeenCalledWith("#aa3366");
    } finally {
      cleanup(root, container);
    }
  });

  it("stays on the first step when the file is not an export", async () => {
    const { container, root } = await renderSetup();

    try {
      await pickFile(container, new File(["not an export"], "x.json.gz"));
      await eventually(() =>
        expect(
          container.querySelector('[role="alert"]')?.textContent,
        ).toContain("This file is not a we were online export"),
      );
      expect(button(container, "Get started")).toBeDefined();
    } finally {
      cleanup(root, container);
    }
  });

  it("subscribes through the Worker before completing setup", async () => {
    const { container, root } = await renderSetup();

    try {
      await fillEmail(container, "person@example.com");
      await click(container, "Get started");
      await click(container, "Continue");
      await click(container, "Finish setup");

      await vi.waitFor(() => {
        expect(fetch).toHaveBeenCalledWith(
          "https://worker.example/subscribe",
          expect.objectContaining({
            method: "POST",
            body: JSON.stringify({
              email: "person@example.com",
              source: "extension-setup",
            }),
          }),
        );
      });
      expect(browser.storage.local.set).toHaveBeenCalledWith({
        onboarding_complete: "true",
        newtab_takeover_enabled: true,
        setup_email: "person@example.com",
      });
    } finally {
      cleanup(root, container);
    }
  });

  it("completes setup when the optional subscription request fails", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    const { container, root } = await renderSetup();

    try {
      await fillEmail(container, "person@example.com");
      await click(container, "Get started");
      await click(container, "Continue");
      await click(container, "Finish setup");

      await vi.waitFor(() => {
        expect(
          container.querySelector('[role="status"]')?.textContent,
        ).toContain(
          "Setup is complete, but we couldn’t sign you up for updates",
        );
      });
      expect(browser.storage.local.set).toHaveBeenCalledWith({
        onboarding_complete: "true",
        newtab_takeover_enabled: true,
      });
      expect(browser.storage.local.set).not.toHaveBeenCalledWith(
        expect.objectContaining({ setup_email: "person@example.com" }),
      );
      expect(browser.tabs.remove).not.toHaveBeenCalled();
      expect(button(container, "Close setup")).toBeDefined();

      await click(container, "Close setup");
      await vi.waitFor(() => {
        expect(browser.tabs.remove).toHaveBeenCalledWith(1);
      });
    } finally {
      cleanup(root, container);
    }
  });

  it("completes setup when the subscription request gets no answer", async () => {
    vi.mocked(fetch).mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );
    const abort = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(abort.signal);
    const { container, root } = await renderSetup();

    try {
      await fillEmail(container, "person@example.com");
      await click(container, "Get started");
      await click(container, "Continue");
      await click(container, "Finish setup");
      await act(async () => abort.abort());

      await vi.waitFor(() =>
        expect(browser.storage.local.set).toHaveBeenCalledWith({
          onboarding_complete: "true",
          newtab_takeover_enabled: true,
        }),
      );
    } finally {
      timeout.mockRestore();
      cleanup(root, container);
    }
  });

  it("starts from the choices saved before when it is opened again", async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      collection_mode_cursor: "local",
      collection_mode_navigation: "local",
      collection_mode_viewport: "local",
      collection_mode_keyboard: "off",
      collection_keyboard_privacy_level: 100,
      newtab_takeover_enabled: false,
    });
    const { container, root } = await renderSetup();

    try {
      await click(container, "Get started");
      expect(container.textContent).toContain(
        "collector choices: cursor local, keyboard off",
      );
      await click(container, "Continue");
      expect(browser.storage.local.set).toHaveBeenCalledWith(
        expect.objectContaining({
          collection_mode_cursor: "local",
          collection_mode_keyboard: "off",
          collection_keyboard_privacy_level: 100,
        }),
      );
      await click(container, "Finish setup");
      expect(browser.storage.local.set).toHaveBeenCalledWith({
        onboarding_complete: "true",
        newtab_takeover_enabled: false,
      });
    } finally {
      cleanup(root, container);
    }
  });

  it("shows direct step navigation only with the dev query parameter", async () => {
    const regular = await renderSetup();
    expect(
      regular.container.querySelector('[aria-label="Setup step preview"]'),
    ).toBeNull();
    cleanup(regular.root, regular.container);

    window.history.replaceState({}, "", "/?dev");
    const preview = await renderSetup();

    try {
      const devNav = preview.container.querySelector(
        '[aria-label="Setup step preview"]',
      );
      expect(devNav).not.toBeNull();

      await click(preview.container, "complete");
      expect(preview.container.textContent).toContain("All set!");
      expect(browser.storage.local.set).not.toHaveBeenCalled();
    } finally {
      cleanup(preview.root, preview.container);
    }
  });
});
