// ABOUTME: Verifies launched Wikipedia collaboration survives unavailable experiment access.
// ABOUTME: Exercises the content-script gate through PlayHTML and Wikipedia initialization.
// @vitest-environment-options {"url":"https://en.wikipedia.org/wiki/Main_Page"}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storageGet = vi.hoisted(() => vi.fn());
const runtimeSendMessage = vi.hoisted(() => vi.fn());
const onStorageChanged = vi.hoisted(() => vi.fn());
const playhtml = vi.hoisted(() => ({
  createPageData: vi.fn(),
  createPresenceRoom: vi.fn(),
  cursorClient: { configure: vi.fn() },
  init: vi.fn().mockResolvedValue(undefined),
  presence: {},
}));
const initWikipedia = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const maybeInjectAnnouncementToast = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);

vi.mock("webextension-polyfill", () => ({
  default: {
    storage: {
      local: {
        get: storageGet,
        set: vi.fn().mockResolvedValue(undefined),
      },
      onChanged: { addListener: onStorageChanged },
    },
    runtime: {
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
      sendMessage: runtimeSendMessage,
      onMessage: { addListener: vi.fn() },
    },
  },
}));

vi.mock("playhtml", () => ({ playhtml }));

vi.mock("../custom-sites/wikipedia", () => ({ initWikipedia }));

vi.mock("../announcements/inject-toast", () => ({
  maybeInjectAnnouncementToast,
}));

vi.mock("../features/global", () => ({
  anyGlobalFeatureActive: vi.fn().mockResolvedValue(false),
  initGlobalFeatures: vi.fn(),
}));

vi.mock("../collectors/CollectorManager", () => ({
  CollectorManager: class {
    registerCollector = vi.fn();
    setSiteLevel = vi.fn().mockResolvedValue(undefined);
    init = vi.fn().mockResolvedValue(undefined);
    stopAll = vi.fn(() => Promise.resolve());
    flushAll = vi.fn(() => Promise.resolve());
    resume = vi.fn(() => Promise.resolve());
    pauseAll = vi.fn();
    resumeAll = vi.fn();
    getCollectorStatuses = vi.fn(() => []);
  },
}));

vi.mock("../collectors/CursorCollector", () => ({ CursorCollector: class {} }));
vi.mock("../collectors/NavigationCollector", () => ({
  NavigationCollector: class {},
}));
vi.mock("../collectors/ViewportCollector", () => ({
  ViewportCollector: class {},
}));
vi.mock("../collectors/KeyboardCollector", () => ({
  KeyboardCollector: class {},
}));

const { anyGlobalFeatureActive, initGlobalFeatures } = await import("../features/global");

describe("Wikipedia launch contract", () => {
  let listeners: AbortController;

  beforeEach(() => {
    // Take each page's window listeners off again, so scripts started by
    // earlier tests don't answer pageshow.
    listeners = new AbortController();
    const addListener = window.addEventListener.bind(window);
    vi.spyOn(window, "addEventListener").mockImplementation(
      (type: string, listener: any, options?: any) =>
        addListener(type, listener, {
          ...(typeof options === "object" ? options : { capture: options }),
          signal: listeners.signal,
        }),
    );
    vi.resetModules();
    vi.stubGlobal("defineContentScript", (definition: unknown) => definition);
    document.documentElement.removeAttribute("data-playhtml");
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    playhtml.init.mockReset().mockResolvedValue(undefined);
    initWikipedia.mockClear();
    maybeInjectAnnouncementToast.mockClear();

    storageGet.mockImplementation((keys: string | string[]) => {
      if (keys === "wwoFeatureAccess") {
        return Promise.resolve({
          wwoFeatureAccess: {
            features: {
              COPRESENCE: { stage: "internal", available: false },
            },
            checkedAt: 1,
          },
        });
      }
      if (keys === "wwoFeatureOverrides") {
        return Promise.resolve({ wwoFeatureOverrides: {} });
      }
      return Promise.resolve({});
    });

    runtimeSendMessage.mockImplementation((message: { type?: string }) => {
      if (message.type === "GET_PUBLIC_PLAYER_IDENTITY") {
        return Promise.resolve({
          publicKey: "pk_test",
          playerStyle: { colorPalette: ["#4a9a8a"] },
        });
      }
      return Promise.resolve({});
    });
  });

  afterEach(() => {
    listeners.abort();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function start(cleanup: () => void) {
    initWikipedia.mockImplementation(async () => cleanup);
    const contentScript = (await import("../entrypoints/content")).default as {
      main: () => void;
    };
    contentScript.main();
  }

  const pageTransition = (type: string) =>
    window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));

  it("runs once after leaving and returning during startup", async () => {
    let running = 0;
    initWikipedia.mockImplementation(async () => {
      running += 1;
      return () => {
        running -= 1;
      };
    });
    const contentScript = (await import("../entrypoints/content")).default as {
      main: () => void;
    };
    contentScript.main();
    // Still waiting for a possible native playhtml when the person leaves.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(initWikipedia).not.toHaveBeenCalled();
    pageTransition("pagehide");
    pageTransition("pageshow");

    await vi.waitFor(() => expect(initWikipedia).toHaveBeenCalledTimes(2), {
      timeout: 3_000,
    });
    expect(running).toBe(1);
  });

  it("initializes Wikipedia when COPRESENCE experiment access is unavailable", async () => {
    expect(window.location.hostname).toBe("en.wikipedia.org");

    const contentScript = (await import("../entrypoints/content")).default as {
      main: () => void;
    };

    contentScript.main();
    await vi.waitFor(() => {
      expect(storageGet).toHaveBeenCalledWith("wwoFeatureAccess");
    });

    await vi.waitFor(
      () => {
        expect(playhtml.init).toHaveBeenCalledWith(
          expect.objectContaining({
            cursors: expect.objectContaining({ enabled: true }),
          }),
        );
        expect(initWikipedia).toHaveBeenCalledOnce();
        expect(maybeInjectAnnouncementToast).toHaveBeenCalledOnce();
      },
      { timeout: 3_000 },
    );
  });

  it("shows who is here when the page's saved data does not load", async () => {
    let loadSavedData!: () => void;
    playhtml.init.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        loadSavedData = resolve;
      }),
    );
    vi.mocked(anyGlobalFeatureActive).mockClear();
    await start(vi.fn());
    await vi.waitFor(
      () => expect(maybeInjectAnnouncementToast).toHaveBeenCalled(),
      { timeout: 9_000 },
    );
    expect(initWikipedia).toHaveBeenCalledOnce();

    // Bottles live in the saved data, so they start only once it arrives.
    expect(anyGlobalFeatureActive).not.toHaveBeenCalled();
    loadSavedData();
    await vi.waitFor(() => expect(anyGlobalFeatureActive).toHaveBeenCalled());
    const { savedData } = initWikipedia.mock.calls[0][0];
    await expect(savedData).resolves.toBeUndefined();
  }, 12_000);

  it("starts bottles once when the page is left and restored while they start late", async () => {
    let loadSavedData!: () => void;
    playhtml.init.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        loadSavedData = resolve;
      }),
    );
    let running = 0;
    const starts: (() => void)[] = [];
    vi.mocked(anyGlobalFeatureActive).mockResolvedValue(true);
    vi.mocked(initGlobalFeatures).mockImplementation(async () => {
      await new Promise<void>((resolve) => starts.push(resolve));
      running += 1;
      return () => {
        running -= 1;
      };
    });
    await start(vi.fn());
    await vi.waitFor(
      () => expect(maybeInjectAnnouncementToast).toHaveBeenCalled(),
      { timeout: 9_000 },
    );
    loadSavedData();
    await vi.waitFor(() => expect(starts).toHaveLength(1));

    pageTransition("pagehide");
    pageTransition("pageshow");
    // Give a second start running alongside the first the chance to begin.
    await new Promise((resolve) => setTimeout(resolve, 300));
    starts[0]();
    await vi.waitFor(() => expect(starts).toHaveLength(2));
    starts[1]();
    await vi.waitFor(() =>
      expect(maybeInjectAnnouncementToast).toHaveBeenCalledTimes(2),
    );
    expect(running).toBe(1);
  }, 12_000);

  it("keeps running when a navigation is cancelled", async () => {
    const cleanup = vi.fn();
    await start(cleanup);
    await vi.waitFor(
      () => expect(maybeInjectAnnouncementToast).toHaveBeenCalled(),
      {
        timeout: 3_000,
      },
    );

    // Mail links, downloads, and "Stay on page" stop here: no pagehide follows.
    window.dispatchEvent(new Event("beforeunload"));
    expect(cleanup).not.toHaveBeenCalled();

    pageTransition("pagehide");
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("applies a color picked in Settings to the open page", async () => {
    await start(vi.fn());
    await vi.waitFor(
      () => expect(maybeInjectAnnouncementToast).toHaveBeenCalled(),
      {
        timeout: 3_000,
      },
    );
    const identity = {
      publicKey: "pk_test",
      playerStyle: { colorPalette: ["#1144ff"] },
    };
    runtimeSendMessage.mockResolvedValue(identity);

    for (const [listener] of onStorageChanged.mock.calls) {
      listener({ playerIdentity: { newValue: {} } }, "local");
    }

    await vi.waitFor(() =>
      expect(playhtml.cursorClient.configure).toHaveBeenCalledWith({
        playerIdentity: expect.objectContaining(identity),
      }),
    );
  });
});
