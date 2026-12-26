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
    expect(store.markEventsAsUploaded).toHaveBeenCalledWith([
      "event-1",
      "scrap-1",
      "me-1",
      "off-1",
    ]);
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

  it("settles events that are not shared as they are stored", async () => {
    const sharedEvent = makeEvent("event-1");
    const localEvent = makeEvent("local-1", "cursor");
    const justMeEvent = makeEvent("me-1", "navigation", "https://news.chase.com/a");
    const store = { addEvents: vi.fn().mockResolvedValue([]) };
    const onMessageAddListener = vi.fn();

    vi.doMock("../storage/LocalEventStore", () => ({
      LocalEventStore: vi.fn(() => store),
    }));
    vi.doMock("../storage/sync", () => ({ uploadEvents: vi.fn() }));
    vi.doMock("../storage/restore", () => ({
      restoreEventsFromServer: vi.fn(),
    }));
    vi.doMock("webextension-polyfill", () => ({
      default: {
        storage: {
          local: {
            get: vi.fn().mockResolvedValue({
              collection_mode_navigation: "shared",
              collection_mode_cursor: "local",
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
    const events = [sharedEvent, localEvent, justMeEvent].map((event) => ({
      ...event,
      uploaded: false,
    }));
    const response = await new Promise((resolve) => {
      listener({ type: "STORE_EVENTS", events }, {}, resolve);
    });

    // Pending events are uploaded whenever sharing is on at the next upload,
    // so one recorded while it was off must never be stored as pending.
    expect(response).toEqual({ success: true });
    expect(store.addEvents).toHaveBeenCalledWith([
      expect.objectContaining({ id: "event-1", uploaded: false }),
      expect.objectContaining({ id: "local-1", uploaded: true }),
      expect.objectContaining({ id: "me-1", uploaded: true }),
    ]);
  });
});
