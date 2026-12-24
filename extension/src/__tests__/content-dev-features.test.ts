// ABOUTME: Regression tests for content-script internal development feature gates.
// ABOUTME: Verifies hidden inventory features do not run on every page and no per-site keys are written.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storageGet = vi.hoisted(() => vi.fn());
const storageSet = vi.hoisted(() => vi.fn());
const collectorInit = vi.hoisted(() => vi.fn());
const runtimeSendMessage = vi.hoisted(() => vi.fn());
const maybeInjectAnnouncementToast = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
const publicIdentityResponse = vi.hoisted(() => ({
  value: {
    publicKey: "pk_test",
    playerStyle: { colorPalette: ["#4a9a8a"] },
  } as Record<string, unknown>,
}));

vi.mock("webextension-polyfill", () => ({
  default: {
    storage: {
      local: {
        get: storageGet,
        set: storageSet,
      },
      onChanged: {
        addListener: vi.fn(),
      },
    },
    runtime: {
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
      sendMessage: runtimeSendMessage,
      onMessage: {
        addListener: vi.fn(),
      },
    },
  },
}));

vi.mock("../collectors/CollectorManager", () => ({
  CollectorManager: class {
    registerCollector = vi.fn();
    setSiteLevel = vi.fn().mockResolvedValue(undefined);
    init = collectorInit;
    stopAll = vi.fn().mockResolvedValue(undefined);
    flushAll = vi.fn().mockResolvedValue(undefined);
    resume = vi.fn().mockResolvedValue(undefined);
    pauseAll = vi.fn();
    resumeAll = vi.fn();
    getCollectorStatuses = vi.fn(() => []);
  },
}));

vi.mock("../collectors/CursorCollector", () => ({
  CursorCollector: class {},
}));

vi.mock("../collectors/NavigationCollector", () => ({
  NavigationCollector: class {},
}));

vi.mock("../collectors/ViewportCollector", () => ({
  ViewportCollector: class {},
}));

vi.mock("../collectors/KeyboardCollector", () => ({
  KeyboardCollector: class {},
}));

vi.mock("../announcements/inject-toast", () => ({
  maybeInjectAnnouncementToast,
}));

async function waitForContentInitialization(): Promise<void> {
  await vi.waitFor(() => {
    expect(maybeInjectAnnouncementToast).toHaveBeenCalledOnce();
    expect(collectorInit).toHaveBeenCalledOnce();
  }, { timeout: 5000 });
}

/** Content scripts must not keep per-site bookkeeping in extension storage. */
function expectNoPerSiteMigrationKeys(): void {
  const touched = [...storageGet.mock.calls, ...storageSet.mock.calls].flatMap(
    ([keys]) =>
      typeof keys === "string"
        ? [keys]
        : Array.isArray(keys)
          ? keys
          : Object.keys(keys ?? {}),
  );
  expect(touched.filter((key) => key.startsWith("migration_v1_done_"))).toEqual(
    [],
  );
}

describe("content internal development features", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("defineContentScript", (definition: unknown) => definition);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    document.body.innerHTML = '<div can-collect="true">collectable</div>';
    document.documentElement.dataset.playhtml = "true";

    storageGet.mockReset();
    storageGet.mockImplementation((keys: string | string[]) => {
      if (!Array.isArray(keys)) return Promise.resolve({});
      if (keys.includes("gameInventory")) {
        return Promise.resolve({
          gameInventory: { items: [], totalItems: 0, lastUpdated: 0 },
        });
      }

      return Promise.resolve({});
    });

    storageSet.mockReset();
    storageSet.mockResolvedValue(undefined);
    maybeInjectAnnouncementToast.mockClear();
    collectorInit.mockReset();
    collectorInit.mockResolvedValue(undefined);

    runtimeSendMessage.mockReset();
    runtimeSendMessage.mockImplementation((message: { type?: string }) => {
      if (message.type === "GET_PUBLIC_PLAYER_IDENTITY") {
        return Promise.resolve(publicIdentityResponse.value);
      }
      return Promise.resolve({});
    });
    publicIdentityResponse.value = {
      publicKey: "pk_test",
      playerStyle: { colorPalette: ["#4a9a8a"] },
    };
  });

  it("does not initialize inventory discovery or collection observers when internal dev features are off", async () => {
    const observe = vi.fn();
    const mutationObserver = vi.fn(function () {
      return { observe, disconnect: vi.fn(), takeRecords: vi.fn(() => []) };
    });
    vi.stubGlobal("MutationObserver", mutationObserver);

    const contentScript = (await import("../entrypoints/content")).default as {
      main: () => void;
    };

    contentScript.main();

    await vi.waitFor(() => {
      expect(runtimeSendMessage).toHaveBeenCalledWith({
        type: "UPDATE_SITE_DISCOVERY",
        domain: window.location.hostname,
      });
    });
    await waitForContentInitialization();

    expect(storageGet).toHaveBeenCalledWith("wwoFeatureAccess");
    expect(storageGet).not.toHaveBeenCalledWith(["gameInventory"]);
    expect(mutationObserver).not.toHaveBeenCalled();
    expectNoPerSiteMigrationKeys();
  });

  it("bounds public identity fields before injecting them", async () => {
    storageGet.mockImplementation((keys: string | string[]) => {
      if (keys === "wwoFeatureAccess") {
        return Promise.resolve({
          wwoFeatureAccess: {
            features: { COPRESENCE: { stage: "internal", available: true } },
            checkedAt: 1,
          },
        });
      }
      if (keys === "wwoFeatureOverrides") {
        return Promise.resolve({ wwoFeatureOverrides: { COPRESENCE: true } });
      }
      return Promise.resolve({});
    });
    publicIdentityResponse.value = {
      publicKey: "pk_test",
      name: "x".repeat(5000),
      playerStyle: { colorPalette: ["#4a9a8a"] },
    };
    const injected = vi.fn();
    document.addEventListener("playhtml:configure-identity", injected);

    try {
      const contentScript = (await import("../entrypoints/content")).default as {
        main: () => void;
      };

      contentScript.main();

      await vi.waitFor(() => expect(injected).toHaveBeenCalledOnce());
      await waitForContentInitialization();
      expect(injected).toHaveBeenCalledOnce();
      const event = injected.mock.calls[0][0] as CustomEvent;
      expect(event.detail).toEqual({
        playerIdentity: {
          publicKey: "pk_test",
          name: "x".repeat(512),
          playerStyle: { colorPalette: ["#4a9a8a"] },
        },
      });
    } finally {
      document.removeEventListener("playhtml:configure-identity", injected);
    }
  });
});
