// ABOUTME: Covers background upload flushing through the extension message handler.
// ABOUTME: Verifies pending event drain size, upload marking, and single-flight draining.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionEvent } from "@playhtml/extension-types";

const originalDefineBackground = (globalThis as any).defineBackground;

function makeEvent(
  id: string,
  type: CollectionEvent["type"] = "navigation",
  url = "https://example.com/",
): CollectionEvent {
  return {
    id,
    type,
    ts: 1,
    data: { event: "focus" },
    meta: {
      pid: "pid",
      sid: "sid",
      url,
      vw: 1024,
      vh: 768,
      tz: "America/New_York",
    },
  };
}

describe("background upload flushing", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.doUnmock("../storage/playerIdentity");
    vi.doUnmock("../storage/siteDelete");
    if (originalDefineBackground === undefined) {
      delete (globalThis as any).defineBackground;
    } else {
      (globalThis as any).defineBackground = originalDefineBackground;
    }
  });

  it("drains up to the worker request limit per flush, keeping just-me and off sites local", async () => {
    const navigationEvent = makeEvent("event-1");
    const scrapEvent = makeEvent("scrap-1", "element");
    const justMeEvent = makeEvent("me-1", "navigation", "https://news.chase.com/a");
    const offEvent = makeEvent("off-1", "navigation", "https://bank.com/");
    const pendingEvents = [navigationEvent, scrapEvent, justMeEvent, offEvent];
    const store = {
      getPendingEvents: vi.fn().mockResolvedValue(pendingEvents),
      markEventsAsUploaded: vi.fn().mockResolvedValue(undefined),
      addEvents: vi.fn(),
      getGlobalStats: vi.fn(),
      getAllDomains: vi.fn(),
      getAllEvents: vi.fn(),
    };
    const uploadEvents = vi.fn().mockResolvedValue(undefined);
    const onMessageAddListener = vi.fn();

    vi.doMock("../storage/LocalEventStore", () => ({
      LocalEventStore: vi.fn(() => store),
    }));
    vi.doMock("../storage/sync", () => ({
      uploadEvents,
    }));
    vi.doMock("../storage/restore", () => ({
      restoreEventsFromServer: vi.fn(),
    }));
    vi.doMock("webextension-polyfill", () => ({
      default: {
        storage: {
          local: {
            get: vi.fn().mockResolvedValue({
              collection_mode_navigation: "shared",
              collection_mode_element: "shared",
              site_settings: {
                "chase.com": { level: "just-me", since: 1 },
                "bank.com": { level: "off", since: 1 },
              },
            }),
            set: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
          },
        },
        runtime: {
          onInstalled: { addListener: vi.fn() },
          onMessage: { addListener: onMessageAddListener },
          getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
        },
        tabs: {
          create: vi.fn().mockResolvedValue(undefined),
          captureVisibleTab: vi.fn().mockResolvedValue("data:image/png;base64,test"),
        },
        alarms: {
          get: vi.fn().mockResolvedValue(undefined),
          create: vi.fn(),
          onAlarm: { addListener: vi.fn() },
        },
      },
    }));

    (globalThis as any).defineBackground = (setup: () => void) => {
      setup();
      return setup;
    };

    await import("../entrypoints/background");

    const listener = onMessageAddListener.mock.calls[0][0];
    const response = await new Promise((resolve) => {
      const handled = listener({ type: "FLUSH_PENDING_UPLOADS" }, {}, resolve);
      expect(handled).toBe(true);
    });

    expect(response).toEqual({ success: true });
    expect(store.getPendingEvents).toHaveBeenCalledWith(500);
    expect(uploadEvents).toHaveBeenCalledWith([navigationEvent]);
    // Kept-local events are settled first, so a failing upload never leaves
    // them waiting to be sent under a later setting.
    expect(store.markEventsAsUploaded.mock.calls).toEqual([
      [["scrap-1", "me-1", "off-1"]],
      [["event-1"]],
    ]);
    expect(store.markEventsAsUploaded.mock.invocationCallOrder[0]).toBeLessThan(
      uploadEvents.mock.invocationCallOrder[0],
    );
  });

  it("runs one drain at a time and one follow-up drain for requests during a drain", async () => {
    const first = makeEvent("event-1");
    const second = makeEvent("event-2");
    let releaseFirstUpload: () => void = () => {};
    const uploadEvents = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            releaseFirstUpload = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const store = {
      getPendingEvents: vi
        .fn()
        .mockResolvedValueOnce([first])
        .mockResolvedValueOnce([second])
        .mockResolvedValue([]),
      markEventsAsUploaded: vi.fn().mockResolvedValue(undefined),
    };
    const onMessageAddListener = vi.fn();

    vi.doMock("../storage/LocalEventStore", () => ({
      LocalEventStore: vi.fn(() => store),
    }));
    vi.doMock("../storage/sync", () => ({ uploadEvents }));
    vi.doMock("../storage/restore", () => ({
      restoreEventsFromServer: vi.fn(),
    }));
    vi.doMock("webextension-polyfill", () => ({
      default: {
        storage: {
          local: {
            get: vi.fn().mockResolvedValue({
              collection_mode_navigation: "shared",
            }),
            set: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
          },
        },
        runtime: {
          onInstalled: { addListener: vi.fn() },
          onMessage: { addListener: onMessageAddListener },
          getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
        },
        tabs: { create: vi.fn().mockResolvedValue(undefined) },
        alarms: {
          get: vi.fn().mockResolvedValue(undefined),
          create: vi.fn(),
          onAlarm: { addListener: vi.fn() },
        },
      },
    }));

    (globalThis as any).defineBackground = (setup: () => void) => {
      setup();
      return setup;
    };

    await import("../entrypoints/background");

    const listener = onMessageAddListener.mock.calls[0][0];
    const flush = () =>
      new Promise((resolve) => {
        listener({ type: "FLUSH_PENDING_UPLOADS" }, {}, resolve);
      });

    const firstFlush = flush();
    await vi.waitFor(() => expect(uploadEvents).toHaveBeenCalledTimes(1));
    const duringA = flush();
    const duringB = flush();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(store.getPendingEvents).toHaveBeenCalledTimes(1);

    releaseFirstUpload();
    await Promise.all([firstFlush, duringA, duringB]);

    expect(store.getPendingEvents).toHaveBeenCalledTimes(2);
    expect(uploadEvents).toHaveBeenNthCalledWith(1, [first]);
    expect(uploadEvents).toHaveBeenNthCalledWith(2, [second]);
    expect(store.markEventsAsUploaded).toHaveBeenNthCalledWith(1, ["event-1"]);
    expect(store.markEventsAsUploaded).toHaveBeenNthCalledWith(2, ["event-2"]);
  });

  it("sends nothing while a site is being deleted from the server", async () => {
    const pending = [makeEvent("event-1")];
    const steps: string[] = [];
    let finishServerDelete: () => void = () => {};
    const store = {
      getPendingEvents: vi.fn(async () => [...pending]),
      markEventsAsUploaded: vi.fn().mockResolvedValue(undefined),
      deleteEventsForSite: vi.fn(async () => {
        steps.push("deleted here");
        pending.length = 0;
        return { deleted: 1, scrapIds: [], imageSrcs: [] };
      }),
    };
    const uploadEvents = vi.fn(async () => {
      steps.push("uploaded");
    });
    const onMessageAddListener = vi.fn();

    vi.doMock("../storage/LocalEventStore", () => ({
      LocalEventStore: vi.fn(() => store),
    }));
    vi.doMock("../storage/sync", () => ({ uploadEvents }));
    vi.doMock("../storage/restore", () => ({
      restoreEventsFromServer: vi.fn(),
    }));
    vi.doMock("../storage/playerIdentity", async (importOriginal) => ({
      ...(await importOriginal<typeof import("../storage/playerIdentity")>()),
      forgetDiscoveredSites: vi.fn().mockResolvedValue(undefined),
      getStoredPlayerIdentity: vi
        .fn()
        .mockResolvedValue({ public: { publicKey: "pk" }, privateKey: {} }),
    }));
    vi.doMock("../storage/siteDelete", () => ({
      deleteSiteEventsFromServer: vi.fn(
        () =>
          new Promise<number>((resolve) => {
            finishServerDelete = () => {
              steps.push("deleted on the server");
              resolve(1);
            };
          }),
      ),
    }));
    vi.doMock("webextension-polyfill", () => ({
      default: {
        storage: {
          local: {
            get: vi.fn().mockResolvedValue({
              collection_mode_navigation: "shared",
            }),
            set: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
          },
        },
        runtime: {
          onInstalled: { addListener: vi.fn() },
          onMessage: { addListener: onMessageAddListener },
          getURL: vi.fn((path: string) => `chrome-extension://test${path}`),
        },
        tabs: { create: vi.fn().mockResolvedValue(undefined) },
        alarms: {
          get: vi.fn().mockResolvedValue(undefined),
          create: vi.fn(),
          onAlarm: { addListener: vi.fn() },
        },
      },
    }));

    (globalThis as any).defineBackground = (setup: () => void) => {
      setup();
      return setup;
    };

    await import("../entrypoints/background");

    const listener = onMessageAddListener.mock.calls[0][0];
    const send = (message: unknown) =>
      new Promise((resolve) => {
        listener(
          message,
          { url: "chrome-extension://test/options.html" },
          resolve,
        );
      });

    const deletion = send({ type: "DELETE_SITE_DATA", host: "example.com" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await send({ type: "FLUSH_PENDING_UPLOADS" });
    finishServerDelete();

    expect(await deletion).toEqual({
      success: true,
      localDeleted: 1,
      serverDeleted: 1,
    });
    expect(steps).toEqual(["deleted on the server", "deleted here"]);
  });

  it("settles events kept on this device as they are stored, so turning sharing on later never sends them", async () => {
    const store = { addEvents: vi.fn().mockResolvedValue([]) };
    const onMessageAddListener = vi.fn();
    vi.doMock("../storage/LocalEventStore", () => ({
      LocalEventStore: vi.fn(() => store),
    }));
    vi.doMock("../storage/restore", () => ({
      restoreEventsFromServer: vi.fn(),
    }));
    vi.doMock("webextension-polyfill", () => ({
      default: {
        storage: {
          local: {
            get: vi.fn().mockResolvedValue({
              collection_mode_navigation: "shared",
              collection_mode_keyboard: "local",
              site_settings: { "chase.com": { level: "just-me", since: 1 } },
            }),
            set: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
          },
        },
        runtime: {
          onInstalled: { addListener: vi.fn() },
          onMessage: { addListener: onMessageAddListener },
          getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
          sendMessage: vi.fn().mockResolvedValue(undefined),
        },
        tabs: { create: vi.fn().mockResolvedValue(undefined) },
        alarms: {
          get: vi.fn().mockResolvedValue(undefined),
          create: vi.fn(),
          onAlarm: { addListener: vi.fn() },
        },
      },
    }));
    (globalThis as any).defineBackground = (setup: () => void) => {
      setup();
      return setup;
    };
    await import("../entrypoints/background");

    const events = [
      makeEvent("shared-1"),
      makeEvent("typed-1", "keyboard"),
      makeEvent("just-me-1", "navigation", "https://chase.com/a"),
    ].map((event) => ({ ...event, uploaded: false }));
    const response = await new Promise((resolve) => {
      onMessageAddListener.mock.calls[0][0](
        { type: "STORE_EVENTS", events },
        {},
        resolve,
      );
    });

    expect(response).toEqual({ success: true });
    expect(
      store.addEvents.mock.calls[0][0].map(
        (event: { id: string; uploaded: boolean }) => [event.id, event.uploaded],
      ),
    ).toEqual([
      ["shared-1", false],
      ["typed-1", true],
      ["just-me-1", true],
    ]);
  });
});
