// ABOUTME: Verifies history records are built, shared, and saved in the background.
// ABOUTME: Covers pages closing early, several pages at once, and history being rewritten mid-load.

import { beforeEach, describe, expect, it, vi } from "vitest";
import browser from "webextension-polyfill";
import type { CollectionEvent } from "../collectors/types";
import { WalkingRecordLoader } from "../history/WalkingRecordLoader";
import { getWalkingRecordPeriodRange } from "../history/walkingRecord";

const COLOR = "#4a9a8a";
const range = getWalkingRecordPeriodRange(
  "week",
  -1,
  new Date(2026, 6, 30, 14),
);
const focusTs = range.startTs + 60_000;

const focus = (id: string, url: string, ts: number): CollectionEvent => ({
  id,
  type: "navigation",
  ts,
  data: { event: "focus" },
  meta: { pid: "pk", sid: "sid", url, vw: 1_000, vh: 800, tz: "UTC" },
});

const site = (domain: string, latestFaviconUrl?: string) => ({
  domain,
  eventCount: 1,
  firstVisit: focusTs,
  lastVisit: focusTs,
  totalTimeMs: 60_000,
  uniquePageCount: 1,
  sessionCount: 1,
  activeDayCount: 1,
  eventCounts: { navigation: 1 },
  recentFocusVisits: [],
  ...(latestFaviconUrl ? { latestFaviconUrl } : {}),
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function createLoader() {
  const store = {
    getWalkingRecordEvents: vi.fn().mockResolvedValue({
      events: [
        focus("a", "https://example.com/page", focusTs),
        focus("b", "https://other.example/page", focusTs + 120_000),
      ],
      favicons: { "other.example": "https://other.example/favicon.png" },
      cursorDistancePx: 0,
      activity: [],
      sessions: [
        {
          url: "https://example.com/page",
          focusTs,
          blurTs: focusTs + 60_000,
          durationMs: 60_000,
        },
        {
          url: "https://other.example/page",
          focusTs: focusTs + 120_000,
          blurTs: focusTs + 150_000,
          durationMs: 30_000,
        },
      ],
    }),
    getAllDomains: vi
      .fn()
      .mockResolvedValue([
        site("example.com", "https://example.com/favicon.png"),
        site("other.example"),
      ]),
    getWalkingRecordMovement: vi
      .fn()
      .mockResolvedValue({ traces: [], landscapePaths: [] }),
    getScreenTime: vi.fn().mockResolvedValue({ totalMs: 0, sessions: [] }),
  };
  const progress = vi.fn();
  const loader = new WalkingRecordLoader(
    store,
    async (events) => events,
    progress,
  );
  return { loader, store, progress };
}

const saved = () =>
  vi
    .mocked(browser.storage.local.set)
    .mock.calls.filter(([items]) => "walking_record_cache" in items);

describe("WalkingRecordLoader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(browser.storage.local.get).mockResolvedValue({});
  });

  it("builds the record, reports each step, and saves it", async () => {
    const { loader, progress } = createLoader();
    const record = await loader.load("week", range, COLOR).full;

    const updates = progress.mock.calls.map(([, update]) => update);
    expect(updates.map((update) => update.completed)).toEqual([1, 2, 3, 3, 4]);
    expect(updates.map((update) => update.message)).toEqual([
      "gathering browsing activity…",
      "mapping familiar roads…",
      "arranging this week’s record…",
      "restoring cursor trails…",
      "finishing this week’s record…",
    ]);
    const favicon = (name: string) =>
      record.timeSpent.find((entry) => entry.site === name)?.faviconUrl;
    expect(favicon("example.com")).toBe("https://example.com/favicon.png");
    expect(favicon("other.example")).toBe("https://other.example/favicon.png");
    expect(saved()).toHaveLength(1);
  });

  it("saves the record even when nobody waits for it", async () => {
    const { loader } = createLoader();
    loader.load("week", range, COLOR);
    await vi.waitFor(() => expect(saved()).toHaveLength(1));
  });

  it("shares one load between pages, and starts another once it is done", async () => {
    const { loader, store } = createLoader();
    const first = loader.load("week", range, COLOR);
    expect(loader.load("week", range, COLOR)).toBe(first);
    await first.full;
    expect(store.getWalkingRecordEvents).toHaveBeenCalledTimes(1);

    await loader.load("week", range, COLOR).full;
    expect(store.getWalkingRecordEvents).toHaveBeenCalledTimes(2);
  });

  it("shares a screen time read that is under way", async () => {
    const { loader, store } = createLoader();
    await Promise.all([
      loader.getScreenTime({ startTs: 1, endTs: 9 }),
      loader.getScreenTime({ startTs: 1, endTs: 9 }),
      loader.getScreenTime({ startTs: 2, endTs: 9 }),
    ]);
    expect(store.getScreenTime).toHaveBeenCalledTimes(2);
  });

  it("delivers the base record before cursor movement is read", async () => {
    const { loader, store } = createLoader();
    const movement = deferred<{ traces: []; landscapePaths: [] }>();
    store.getWalkingRecordMovement.mockReturnValue(movement.promise);

    const load = loader.load("week", range, COLOR);
    expect((await load.base).landscapePaths).toEqual([]);
    expect(saved()).toHaveLength(0);
    movement.resolve({ traces: [], landscapePaths: [] });
    await load.full;
    expect(saved()).toHaveLength(1);
  });

  it("keeps the record when cursor movement can't be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { loader, store } = createLoader();
    store.getWalkingRecordMovement.mockRejectedValue(new Error("no movement"));
    const load = loader.load("week", range, COLOR);
    expect(await load.full).toEqual(await load.base);
    error.mockRestore();
  });

  it("never saves a load that read history before it was rewritten", async () => {
    const { loader, store } = createLoader();
    const events = await store.getWalkingRecordEvents();
    const reading = deferred<typeof events>();
    store.getWalkingRecordEvents.mockReturnValueOnce(reading.promise);

    const old = loader.load("week", range, COLOR);
    await loader.rewriteHistory(async () => {});
    expect(loader.load("week", range, COLOR)).not.toBe(old);
    await vi.waitFor(() => expect(saved()).toHaveLength(1));

    reading.resolve(events);
    await old.full;
    expect(saved()).toHaveLength(1);
  });

  it("never saves a load that starts during a rewrite, even one that fails", async () => {
    const { loader, store } = createLoader();
    const rewriting = loader.rewriteHistory(async () => {
      // This one finishes during the rewrite.
      await loader.load("week", range, COLOR).full;
      expect(saved()).toHaveLength(0);
      throw new Error("rebuild failed");
    });
    await expect(rewriting).rejects.toThrow("rebuild failed");
    expect(saved()).toHaveLength(0);
    expect(browser.storage.local.remove).toHaveBeenCalledTimes(2);

    // This one starts during a rewrite and finishes after it.
    const events = await store.getWalkingRecordEvents();
    const reading = deferred<typeof events>();
    store.getWalkingRecordEvents.mockReturnValueOnce(reading.promise);
    let during!: ReturnType<typeof loader.load>;
    await loader.rewriteHistory(async () => {
      during = loader.load("week", range, COLOR);
    });
    reading.resolve(events);
    await during.full;
    expect(saved()).toHaveLength(0);

    await loader.load("week", range, COLOR).full;
    expect(saved()).toHaveLength(1);
  });

  it("starts over after a failed load", async () => {
    const { loader, store } = createLoader();
    store.getWalkingRecordEvents.mockRejectedValueOnce(new Error("blocked"));
    await expect(loader.load("week", range, COLOR).full).rejects.toThrow(
      "blocked",
    );
    await expect(loader.load("week", range, COLOR).full).resolves.toBeTruthy();
  });
});
