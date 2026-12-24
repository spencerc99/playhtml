// ABOUTME: Verifies how the background serves browsing history to the history and portrait pages.
// ABOUTME: Covers all-time screen time, and dropping saved snapshots when stored history is rewritten.

import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalIndexedDB = window.indexedDB;
const originalDefineBackground = (globalThis as any).defineBackground;

async function loadBackground() {
  const onMessage = vi.fn();
  const remove = vi.fn().mockResolvedValue(undefined);
  vi.doMock("../storage/LocalEventStore", () => ({
    LocalEventStore: vi.fn(() => ({
      clearAll: vi.fn().mockResolvedValue(undefined),
      getPendingEvents: vi.fn().mockResolvedValue([]),
      finishImport: vi.fn().mockResolvedValue(true),
      getGlobalStats: vi.fn().mockResolvedValue({
        totalTimeMs: 1_000,
        hourBuckets: new Array(24).fill(0),
        sessionCount: 1,
        eventsByType: {},
        firstVisit: 1,
        lastVisit: 2,
        uniqueUrlCount: 4,
      }),
      getScreenTime: vi.fn().mockResolvedValue({
        totalMs: 9_000,
        sessions: [
          {
            url: "https://example.com/",
            focusTs: new Date(2026, 6, 30, 14).getTime(),
            blurTs: new Date(2026, 6, 30, 14, 0, 9).getTime(),
            durationMs: 9_000,
          },
        ],
      }),
      deleteEventsForSite: vi
        .fn()
        .mockResolvedValue({ deleted: 3, scrapIds: [], imageSrcs: [] }),
    })),
  }));
  vi.doMock("webextension-polyfill", () => ({
    default: {
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({}),
          set: vi.fn().mockResolvedValue(undefined),
          remove,
        },
      },
      runtime: {
        onInstalled: { addListener: vi.fn() },
        onMessage: { addListener: onMessage },
        getURL: (path: string) =>
          `chrome-extension://test/${path.replace(/^\//, "")}`,
        sendMessage: vi.fn().mockResolvedValue(undefined),
      },
      tabs: {
        create: vi.fn().mockResolvedValue(undefined),
        query: vi.fn().mockResolvedValue([]),
        sendMessage: vi.fn().mockResolvedValue(undefined),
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
  const listener = onMessage.mock.calls[0][0];
  const send = (message: unknown) =>
    new Promise<any>((resolve) => {
      listener(
        message,
        { url: "chrome-extension://test/options.html" },
        resolve,
      );
    });
  return { send, remove };
}

describe("history in the background", () => {
  beforeEach(() => {
    vi.resetModules();
    // The saved pictures of deleted scraps are looked up in here.
    window.indexedDB = new IDBFactory();
  });
  afterEach(() => {
    window.indexedDB = originalIndexedDB;
    if (originalDefineBackground === undefined) {
      delete (globalThis as any).defineBackground;
    } else {
      (globalThis as any).defineBackground = originalDefineBackground;
    }
  });

  it("reports all-time screen time from the events, not the running total", async () => {
    const { send } = await loadBackground();
    const { stats } = await send({ type: "GET_GLOBAL_STATS" });
    expect(stats).toMatchObject({
      totalTimeMs: 9_000,
      sessionCount: 1,
      uniqueUrlCount: 4,
    });
    expect(stats.hourBuckets[14]).toBe(9_000);
  });

  it.each([
    { type: "DELETE_SITE_DATA", host: "secret.example" },
    { type: "CLEAR_ALL_EVENTS" },
    { type: "FINISH_IMPORT" },
  ])("drops saved snapshots on $type", async (message) => {
    const { send, remove } = await loadBackground();
    await expect(send(message)).resolves.toMatchObject({ success: true });
    expect(remove).toHaveBeenLastCalledWith("walking_record_cache");
  });
});
