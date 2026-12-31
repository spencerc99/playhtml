// ABOUTME: Tests local event database storage, query, and aggregate behavior.
// ABOUTME: Guards hot paths, storage stats, and upload metadata handling in IndexedDB.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IDBIndex as FakeIDBIndex,
  IDBObjectStore as FakeIDBObjectStore,
  IDBKeyRange as fakeIDBKeyRange,
  forceCloseDatabase,
  indexedDB as fakeIndexedDB,
} from "fake-indexeddb";
import {
  LocalEventStore,
  IMPORT_SILENCE_MS,
  type DomainStatsAggregate,
} from "../storage/LocalEventStore";
import type { CollectionEvent } from "../collectors/types";
import { queryCursorEventsForPortrait } from "../utils/cursorDistance";

const DB_NAME = "collection_events_db";
const STORE_NAME = "events";
const STATS_STORE_NAME = "domain_stats";
const AGGREGATE_URLS_STORE_NAME = "aggregate_urls";
const AGGREGATE_DAYS_STORE_NAME = "aggregate_days";
const STATS_BACKFILL_STATE_KEY = "__stats_backfill_state__";

const originalIndexedDB = globalThis.indexedDB;
const originalIDBKeyRange = globalThis.IDBKeyRange;
let stores: LocalEventStore[] = [];

type StoredTestEvent = CollectionEvent & {
  uploaded?: boolean;
  uploadState?: string;
};

function setIndexedDBGlobals(): void {
  (globalThis as typeof globalThis & { indexedDB: IDBFactory }).indexedDB =
    fakeIndexedDB;
  Object.defineProperty(globalThis, "IDBKeyRange", {
    value: fakeIDBKeyRange,
    configurable: true,
  });
  window.indexedDB = fakeIndexedDB;
  Object.defineProperty(window, "IDBKeyRange", {
    value: fakeIDBKeyRange,
    configurable: true,
  });
}

function restoreIndexedDBGlobals(): void {
  (globalThis as typeof globalThis & { indexedDB: IDBFactory }).indexedDB =
    originalIndexedDB;
  Object.defineProperty(globalThis, "IDBKeyRange", {
    value: originalIDBKeyRange,
    configurable: true,
  });
  window.indexedDB = originalIndexedDB;
  Object.defineProperty(window, "IDBKeyRange", {
    value: originalIDBKeyRange,
    configurable: true,
  });
}

async function deleteEventDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = fakeIndexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("IndexedDB delete blocked"));
  });
}

async function waitForBackgroundDatabaseWork(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function openVersion8Database(
  seedAggregate: Record<string, unknown> = { ...aggregate() },
  seedEvents: CollectionEvent[] = [],
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = fakeIndexedDB.open(DB_NAME, 8);
    request.onupgradeneeded = () => {
      const db = request.result;
      const eventStore = db.createObjectStore(STORE_NAME, { keyPath: "id" });
      eventStore.createIndex("ts", "ts", { unique: false });
      eventStore.createIndex("type", "type", { unique: false });
      eventStore.createIndex("uploaded", "uploaded", { unique: false });
      eventStore.createIndex("domain", "domain", { unique: false });
      eventStore.createIndex("normalizedUrl", "normalizedUrl", {
        unique: false,
      });
      const statsStore = db.createObjectStore(STATS_STORE_NAME, {
        keyPath: "key",
      });
      statsStore.put(seedAggregate);
      for (const seedEvent of seedEvents) {
        eventStore.put(seedEvent);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function openVersion7Database(
  seedEvents: CollectionEvent[],
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = fakeIndexedDB.open(DB_NAME, 7);
    request.onupgradeneeded = () => {
      const db = request.result;
      const eventStore = db.createObjectStore(STORE_NAME, { keyPath: "id" });
      eventStore.createIndex("ts", "ts", { unique: false });
      eventStore.createIndex("type", "type", { unique: false });
      eventStore.createIndex("uploaded", "uploaded", { unique: false });
      eventStore.createIndex("domain", "domain", { unique: false });
      eventStore.createIndex("normalizedUrl", "normalizedUrl", {
        unique: false,
      });
      db.createObjectStore(STATS_STORE_NAME, { keyPath: "key" });

      for (const seedEvent of seedEvents) {
        eventStore.put(seedEvent);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function openScrapDatabase(
  seedEvents: CollectionEvent[],
  version = 11,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = fakeIndexedDB.open(DB_NAME, version);
    request.onupgradeneeded = () => {
      const db = request.result;
      const eventStore = db.createObjectStore(STORE_NAME, { keyPath: "id" });
      eventStore.createIndex("ts", "ts", { unique: false });
      eventStore.createIndex("type", "type", { unique: false });
      eventStore.createIndex("uploadState", "uploadState", { unique: false });
      if (version >= 12)
        eventStore.createIndex("canonicalScrapKey", "canonicalScrapKey", {
          unique: false,
        });
      eventStore.createIndex("domain", "domain", { unique: false });
      eventStore.createIndex("normalizedUrl", "normalizedUrl", {
        unique: false,
      });
      db.createObjectStore(STATS_STORE_NAME, { keyPath: "key" });
      db.createObjectStore(AGGREGATE_URLS_STORE_NAME, {
        keyPath: ["aggregateKey", "url"],
      });
      db.createObjectStore(AGGREGATE_DAYS_STORE_NAME, {
        keyPath: ["domain", "localDayKey"],
      });

      for (const seedEvent of seedEvents) {
        eventStore.put(seedEvent);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function putSeedEvent(
  db: IDBDatabase,
  seedEvent: CollectionEvent,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], "readwrite");
    transaction.objectStore(STORE_NAME).put(seedEvent);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

async function putStatsRows(db: IDBDatabase, rows: unknown[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction([STATS_STORE_NAME], "readwrite");
    const statsStore = transaction.objectStore(STATS_STORE_NAME);
    for (const row of rows) {
      statsStore.put(row);
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

function createStore(): LocalEventStore {
  const store = new LocalEventStore();
  stores.push(store);
  return store;
}

function closeStores(): void {
  for (const store of stores) {
    (store as unknown as { db: IDBDatabase | null }).db?.close();
  }
  stores = [];
}

function aggregate(): DomainStatsAggregate {
  return {
    key: "example.com",
    domain: "example.com",
    totalTimeMs: 0,
    hourBuckets: new Array(24).fill(0),
    sessionCount: 0,
    pendingFocusTs: null,
    pendingFocusUrl: "",
    eventsByType: {},
    storageSizeBytes: 0,
    firstVisit: 0,
    lastVisit: 0,
    uniqueUrlCount: 1,
    activeDayCount: 0,
  };
}

function event(id: string, type: CollectionEvent["type"]): CollectionEvent {
  return {
    id,
    type,
    ts: 1_000,
    data: type === "navigation" ? { event: "focus" } : { event: "move" },
    meta: {
      pid: "pid",
      sid: "sid",
      url: "https://example.com/page",
      vw: 1024,
      vh: 768,
      tz: "America/New_York",
    },
    domain: "example.com",
    normalizedUrl: "https://example.com/page",
  };
}

function contentScriptEvent(
  id: string,
  type: CollectionEvent["type"],
): CollectionEvent {
  const { domain, normalizedUrl, ...sourceEvent } = event(id, type);
  return sourceEvent;
}

function scrapEvent(
  id: string,
  src = "https://assets.example/image.png",
): CollectionEvent {
  return {
    ...event(id, "element"),
    data: {
      kind: "image",
      src,
      naturalWidth: 100,
      naturalHeight: 100,
      pageTitle: "Example",
    },
  };
}

function buttonScrapEvent(
  id: string,
  url = "https://example.com/page",
): CollectionEvent {
  const domain = new URL(url).hostname;
  return {
    ...event(id, "element"),
    data: {
      kind: "button",
      text: "Subscribe",
      styles: { backgroundColor: "rgb(1, 2, 3)" },
      pageTitle: "Example",
    },
    meta: { ...event(id, "element").meta, url },
    domain,
    normalizedUrl: url,
  };
}

beforeEach(async () => {
  setIndexedDBGlobals();
  await deleteEventDatabase();
});

afterEach(async () => {
  await waitForBackgroundDatabaseWork();
  closeStores();
  await deleteEventDatabase();
  restoreIndexedDBGlobals();
});

describe("LocalEventStore storage failures", () => {
  it("opens the database again after the browser closes it", async () => {
    const store = createStore();
    await store.addEvents([event("before", "cursor")]);

    // What a full disk does to an open database.
    const { db } = store as unknown as { db: never };
    forceCloseDatabase(db);
    await waitForBackgroundDatabaseWork();

    await store.addEvents([event("after", "cursor")]);
    expect((await store.getAllEvents()).map(({ id }) => id).sort()).toEqual([
      "after",
      "before",
    ]);
  });

  it("fails instead of waiting forever when a write is aborted", async () => {
    const store = createStore();
    await store.addEvents([event("held", "cursor")]);
    const put = vi
      .spyOn(FakeIDBObjectStore.prototype, "put")
      .mockImplementationOnce(function (this: IDBObjectStore) {
        this.transaction.abort();
        return undefined as never;
      });
    await expect(
      store.addEvents([event("lost", "cursor")]),
    ).rejects.not.toBeUndefined();
    put.mockRestore();
    expect(await store.getAllEvents()).toHaveLength(1);
  });
});

describe("LocalEventStore aggregates", () => {
  it("uses each event's timezone when a batch crosses local midnight", async () => {
    const store = createStore();
    const start = Date.UTC(2026, 7, 10, 16);
    const zones = ["America/Los_Angeles", "Asia/Tokyo", "Asia/Tokyo"];
    await store.addEvents(
      zones.map((tz, index) => {
        const move = event(`move-${index}`, "cursor");
        return {
          ...move,
          ts: start + index * 1000,
          data: { event: "move" as const, x: index / 4, y: 0 },
          meta: { ...move.meta, tz },
        };
      }),
    );

    const stats = await store.getGlobalStats();
    expect(stats?.milestoneActivity).toMatchObject({
      localDayKey: "2026-08-11",
      cursorDistancePx: 480,
    });
  });

  it("maintains compact milestone activity and recent domain metadata", async () => {
    const store = createStore();
    const focusTs = Date.UTC(2026, 7, 10, 10);
    const blurTs = focusTs + 5_000;

    await store.addEvents([
      {
        ...event("focus", "navigation"),
        ts: focusTs,
        data: {
          event: "focus",
          favicon_url: "https://example.com/favicon.png",
        },
        meta: { ...event("focus", "navigation").meta, tz: "UTC" },
      },
      {
        ...event("cursor-first", "cursor"),
        ts: focusTs + 1_000,
        data: { event: "move", x: 0.1, y: 0.2 },
        meta: { ...event("cursor-first", "cursor").meta, tz: "UTC" },
      },
      {
        ...event("cursor-second", "cursor"),
        ts: focusTs + 2_000,
        data: { event: "move", x: 0.2, y: 0.2 },
        meta: { ...event("cursor-second", "cursor").meta, tz: "UTC" },
      },
      {
        ...event("blur", "navigation"),
        ts: blurTs,
        data: { event: "blur" },
        meta: { ...event("blur", "navigation").meta, tz: "UTC" },
      },
    ]);

    const globalStats = await store.getGlobalStats();
    const domains = await store.getAllDomains();

    expect(globalStats?.milestoneActivity).toEqual({
      localDayKey: "2026-08-10",
      cursorDistancePx: 192,
      lastCursorPosition: { x: 0.2, y: 0.2 },
      screenTimeMs: 5_000,
      pendingFocusTs: null,
    });
    expect(domains[0]).toEqual(
      expect.objectContaining({
        latestFaviconUrl: "https://example.com/favicon.png",
        recentFocusVisits: [focusTs],
      }),
    );
  });

  it("counts milestone and site time when a tab's blur follows the next tab's focus", async () => {
    const store = createStore();
    const start = Date.UTC(2026, 7, 10, 12);
    const nav = (kind: "focus" | "blur", tab: string, ts: number) => ({
      ...event(`${kind}-${tab}-${ts}`, "navigation"),
      ts: start + ts,
      data: { event: kind },
      meta: {
        ...event("meta", "navigation").meta,
        url: `https://example.com/${tab}`,
        tz: "UTC",
      },
    });
    // Two batches, as when the tabs upload their own events.
    await store.addEvents([
      nav("focus", "a", 0),
      nav("focus", "b", 10_000),
      nav("blur", "a", 10_030),
      nav("focus", "a", 20_000),
    ]);
    await store.addEvents([nav("blur", "b", 20_030), nav("blur", "a", 30_000)]);

    const globalStats = await store.getGlobalStats();
    const [site] = await store.getAllDomains();
    expect(globalStats?.milestoneActivity?.screenTimeMs).toBe(30_000);
    expect(site).toMatchObject({ totalTimeMs: 30_000, sessionCount: 3 });
  });

  it("closes compact milestone screen time on beforeunload", async () => {
    const store = createStore();
    const firstFocusTs = Date.UTC(2026, 7, 10, 10);

    await store.addEvents([
      {
        ...event("first-focus", "navigation"),
        ts: firstFocusTs,
        data: { event: "focus" },
        meta: { ...event("first-focus", "navigation").meta, tz: "UTC" },
      },
      {
        ...event("beforeunload", "navigation"),
        ts: firstFocusTs + 5_000,
        data: { event: "beforeunload" },
        meta: { ...event("beforeunload", "navigation").meta, tz: "UTC" },
      },
      {
        ...event("second-focus", "navigation"),
        ts: firstFocusTs + 10_000,
        data: { event: "focus" },
        meta: { ...event("second-focus", "navigation").meta, tz: "UTC" },
      },
      {
        ...event("blur", "navigation"),
        ts: firstFocusTs + 13_000,
        data: { event: "blur" },
        meta: { ...event("blur", "navigation").meta, tz: "UTC" },
      },
    ]);

    const globalStats = await store.getGlobalStats();

    expect(globalStats?.milestoneActivity).toEqual({
      localDayKey: "2026-08-10",
      cursorDistancePx: 0,
      lastCursorPosition: null,
      screenTimeMs: 8_000,
      pendingFocusTs: null,
    });
  });

  it("seeds recent visits from retained aggregate history", async () => {
    const store = createStore();
    const previousVisitTs = Date.UTC(2026, 0, 1, 10);
    const returnTs = Date.UTC(2026, 7, 10, 10);

    await store.addEvents([
      {
        ...event("previous-event", "cursor"),
        ts: previousVisitTs,
        data: { event: "move", x: 0.1, y: 0.1 },
        meta: { ...event("previous-event", "cursor").meta, tz: "UTC" },
      },
    ]);
    await store.addEvents([
      {
        ...event("return-focus", "navigation"),
        ts: returnTs,
        data: { event: "focus" },
        meta: { ...event("return-focus", "navigation").meta, tz: "UTC" },
      },
    ]);

    const domains = await store.getAllDomains();

    expect(domains[0].recentFocusVisits).toEqual([returnTs, previousVisitTs]);
  });

  it("resets compact daily activity when the local day changes", async () => {
    const store = createStore();

    await store.addEvents([
      {
        ...event("day-one-first", "cursor"),
        ts: Date.UTC(2026, 7, 10, 10),
        data: { event: "move", x: 0.1, y: 0.1 },
        meta: { ...event("day-one-first", "cursor").meta, tz: "UTC" },
      },
      {
        ...event("day-one-second", "cursor"),
        ts: Date.UTC(2026, 7, 10, 10, 1),
        data: { event: "move", x: 0.2, y: 0.1 },
        meta: { ...event("day-one-second", "cursor").meta, tz: "UTC" },
      },
      {
        ...event("day-two-first", "cursor"),
        ts: Date.UTC(2026, 7, 11, 10),
        data: { event: "move", x: 0.3, y: 0.1 },
        meta: { ...event("day-two-first", "cursor").meta, tz: "UTC" },
      },
    ]);

    const globalStats = await store.getGlobalStats();

    expect(globalStats?.milestoneActivity).toEqual({
      localDayKey: "2026-08-11",
      cursorDistancePx: 0,
      lastCursorPosition: { x: 0.3, y: 0.1 },
      screenTimeMs: 0,
      pendingFocusTs: null,
    });
  });

  it("keeps compact daily activity when an older day arrives later", async () => {
    const store = createStore();

    await store.addEvents([
      {
        ...event("current-day-first", "cursor"),
        ts: Date.UTC(2026, 7, 11, 10),
        data: { event: "move", x: 0.1, y: 0.1 },
        meta: { ...event("current-day-first", "cursor").meta, tz: "UTC" },
      },
      {
        ...event("current-day-second", "cursor"),
        ts: Date.UTC(2026, 7, 11, 10, 1),
        data: { event: "move", x: 0.2, y: 0.1 },
        meta: { ...event("current-day-second", "cursor").meta, tz: "UTC" },
      },
    ]);
    await store.addEvents([
      {
        ...event("older-day", "cursor"),
        ts: Date.UTC(2026, 7, 10, 10),
        data: { event: "move", x: 0.9, y: 0.9 },
        meta: { ...event("older-day", "cursor").meta, tz: "UTC" },
      },
    ]);

    const globalStats = await store.getGlobalStats();

    expect(globalStats?.milestoneActivity).toEqual({
      localDayKey: "2026-08-11",
      cursorDistancePx: 192,
      lastCursorPosition: { x: 0.2, y: 0.1 },
      screenTimeMs: 0,
      pendingFocusTs: null,
    });
  });

  it("fails with reload guidance instead of hanging when an upgrade is blocked", async () => {
    const existingConnection = await openVersion8Database();
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const store = createStore();

    await expect(store.getAllDomains()).rejects.toThrow(
      "Reload the extension and open a new tab.",
    );

    existingConnection.close();
    consoleError.mockRestore();
  });

  it("closes its connection when a newer database version is requested", async () => {
    const store = createStore();
    await store.getAllDomains();

    const upgradedDatabase = await new Promise<IDBDatabase>(
      (resolve, reject) => {
        const request = fakeIndexedDB.open(DB_NAME, 17);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      },
    );

    expect((store as unknown as { db: IDBDatabase | null }).db).toBeNull();
    upgradedDatabase.close();
  });

  it("updates bounded aggregate fields for non-navigation events", () => {
    const agg = aggregate();

    (LocalEventStore as any).applyEventsToAggregate(agg, [
      event("cursor-1", "cursor"),
    ]);

    expect(agg.uniqueUrlCount).toBe(1);
    expect(agg).not.toHaveProperty("uniqueUrls");
    expect(agg).not.toHaveProperty("processedNavIds");
    expect(agg.eventsByType.cursor).toBe(1);
    expect(agg.storageSizeBytes).toBeGreaterThan(0);
    expect(agg.firstVisit).toBe(1_000);
    expect(agg.lastVisit).toBe(1_000);
  });

  it("tracks exact URL counts without growing aggregate records", async () => {
    const store = createStore();
    const secondUrlEvent = {
      ...event("nav-2", "navigation"),
      meta: {
        ...event("nav-2", "navigation").meta,
        url: "https://example.com/other",
      },
      normalizedUrl: "https://example.com/other",
    };

    await store.addEvents([
      event("nav-1", "navigation"),
      secondUrlEvent,
      event("nav-3", "navigation"),
    ]);

    const [domainStats, globalStats] = await Promise.all([
      store.getSessionStats("example.com"),
      store.getGlobalStats(),
    ]);

    for (const stats of [domainStats, globalStats]) {
      expect(stats?.uniqueUrlCount).toBe(2);
      expect(stats).not.toHaveProperty("uniqueUrls");
      expect(stats).not.toHaveProperty("processedNavIds");
    }
  });

  it("does not count an upserted event twice in aggregates", async () => {
    const store = createStore();
    const focus = {
      ...event("focus-event", "navigation"),
      ts: 1_000,
      data: { event: "focus" },
    };
    const blur = {
      ...event("blur-event", "navigation"),
      ts: 7_000,
      data: { event: "blur" },
    };

    await store.addEvents([focus, blur]);
    await store.addEvents([focus, blur]);

    const stats = await store.getSessionStats("example.com");

    expect(stats).toMatchObject({
      totalTimeMs: 6_000,
      sessionCount: 1,
      eventsByType: { navigation: 2 },
      uniqueUrlCount: 1,
    });
  });

  it("rebuilds aggregates from unique events in chronological order after a bulk import", async () => {
    const store = createStore();
    const focus = {
      ...event("focus-event", "navigation"),
      ts: 1_000,
      data: { event: "focus" },
    };
    const blur = {
      ...event("blur-event", "navigation"),
      ts: 7_000,
      data: { event: "blur" },
    };

    await store.addRestoredEvents([blur, focus]);
    await store.addRestoredEvents([blur, focus]);

    const [domainStats, pageStats, globalStats] = await Promise.all([
      store.getSessionStats("example.com"),
      store.getSessionStats("example.com", "https://example.com/page"),
      store.getGlobalStats(),
    ]);

    for (const stats of [domainStats, pageStats, globalStats]) {
      expect(stats).toMatchObject({
        totalTimeMs: 6_000,
        sessionCount: 1,
        eventsByType: { navigation: 2 },
        firstVisit: 1_000,
        lastVisit: 7_000,
      });
    }
  });

  it("stores batches of an import without counting them until the import finishes", async () => {
    const store = createStore();
    const focus = {
      ...event("batch-focus", "navigation"),
      ts: 1_000,
      data: { event: "focus" },
    };
    const blur = {
      ...event("batch-blur", "navigation"),
      ts: 7_000,
      data: { event: "blur" },
    };

    expect(await store.addImportedEventBatch([blur])).toHaveLength(1);
    expect(await store.addImportedEventBatch([focus, blur])).toEqual([
      expect.objectContaining({ id: "batch-focus" }),
    ]);
    expect(await store.getSessionStats("example.com")).toBeNull();

    await store.rebuildStatsAfterImport();

    expect(await store.getSessionStats("example.com")).toMatchObject({
      totalTimeMs: 6_000,
      sessionCount: 1,
      eventsByType: { navigation: 2 },
    });
  });

  it("counts every event once when more than a page share a timestamp", async () => {
    const store = createStore();
    const many = (prefix: string, count: number, ts: number) =>
      Array.from({ length: count }, (_, i) => ({
        ...event(`${prefix}-${String(i).padStart(4, "0")}`, "cursor"),
        ts,
      }));
    await store.addImportedEventBatch([
      ...many("early", 100, 1_000),
      ...many("same", 1_100, 2_000),
      ...many("late", 50, 3_000),
    ]);
    const steps: string[] = [];
    await store.finishImport(({ step }) => steps.push(step));

    expect(await store.getSessionStats("example.com")).toMatchObject({
      eventsByType: { cursor: 1_250 },
      firstVisit: 1_000,
      lastVisit: 3_000,
    });
    expect(steps[0]).toBe("adding");
    expect(steps.at(-1)).toBe("saving");
  });

  it("recognizes held events in an import that is not in id order", async () => {
    const store = createStore();
    await store.addEvents(
      Array.from({ length: 30 }, (_, i) =>
        event(`held-${String(i).padStart(2, "0")}`, "cursor"),
      ),
    );

    const stored = await store.addImportedEventBatch([
      event("held-29", "cursor"),
      event("new", "cursor"),
      event("held-00", "cursor"),
    ]);

    expect(stored.map(({ id }) => id)).toEqual(["new"]);
  });

  it("counts a failed import's saved batches on the next start", async () => {
    const firstDay = Date.parse("2026-07-20T12:00:00-04:00");
    const secondDay = Date.parse("2026-07-21T12:00:00-04:00");
    const store = createStore();
    await store.getAllDomains();
    await store.addImportedEventBatch([
      {
        ...event("partial-focus", "navigation"),
        ts: firstDay,
        data: { event: "focus" },
      },
      {
        ...event("partial-blur", "navigation"),
        ts: firstDay + 6_000,
        data: { event: "blur" },
      },
    ]);
    expect(await store.getSessionStats("example.com")).toBeNull();
    (store as unknown as { db: IDBDatabase | null }).db?.close();

    const restarted = createStore();
    await restarted.addEvents([
      {
        ...event("live-event", "navigation"),
        ts: secondDay,
        data: { event: "focus" },
      },
    ]);
    await waitForBackgroundDatabaseWork();

    expect(await restarted.getSessionStats("example.com")).toMatchObject({
      totalTimeMs: 6_000,
      eventsByType: { navigation: 3 },
      activeDayCount: 2,
    });
  });

  it("counts live events recorded while the restart rebuild runs", async () => {
    const firstDay = Date.parse("2026-07-20T12:00:00-04:00");
    const secondDay = Date.parse("2026-07-21T12:00:00-04:00");
    const thirdDay = Date.parse("2026-07-22T12:00:00-04:00");
    const store = createStore();
    await store.getAllDomains();
    await store.addImportedEventBatch([
      {
        ...event("partial-focus", "navigation"),
        ts: firstDay,
        data: { event: "focus" },
      },
    ]);
    (store as unknown as { db: IDBDatabase | null }).db?.close();

    const restarted = createStore();
    type Walk = (visit: (event: CollectionEvent) => void) => Promise<void>;
    const internals = restarted as unknown as { walkEventsInTimeOrder: Walk };
    const walk = internals.walkEventsInTimeOrder.bind(restarted);
    let browsedDuringRebuild = false;
    // Browsing lands after the events are read and before the totals are saved.
    internals.walkEventsInTimeOrder = async (visit) => {
      await walk(visit);
      if (!browsedDuringRebuild) {
        browsedDuringRebuild = true;
        await restarted.addEvents([
          {
            ...event("during-rebuild", "navigation"),
            ts: thirdDay,
            data: { event: "focus" },
          },
          {
            ...event("first-visit-during-rebuild", "navigation"),
            ts: thirdDay,
            data: { event: "focus" },
            domain: "new.example",
            meta: {
              ...event("first-visit-during-rebuild", "navigation").meta,
              url: "https://new.example/page",
            },
          },
        ]);
      }
    };
    await restarted.addEvents([
      {
        ...event("live-event", "navigation"),
        ts: secondDay,
        data: { event: "focus" },
      },
    ]);
    await waitForBackgroundDatabaseWork();

    expect(await restarted.getSessionStats("example.com")).toMatchObject({
      eventsByType: { navigation: 3 },
      activeDayCount: 3,
    });
    expect(await restarted.getSessionStats("new.example")).toMatchObject({
      eventsByType: { navigation: 1 },
      activeDayCount: 1,
    });
    expect(browsedDuringRebuild).toBe(true);
  });

  it("rebuilds on a retry that adds nothing when an earlier import stopped partway", async () => {
    const store = createStore();
    const focus = {
      ...event("retry-focus", "navigation"),
      ts: 1_000,
      data: { event: "focus" },
    };
    const blur = {
      ...event("retry-blur", "navigation"),
      ts: 7_000,
      data: { event: "blur" },
    };

    await store.addImportedEventBatch([focus, blur]);
    expect(await store.addImportedEventBatch([focus, blur])).toEqual([]);

    expect(await store.finishImport()).toBe(true);
    expect(await store.getSessionStats("example.com")).toMatchObject({
      totalTimeMs: 6_000,
      eventsByType: { navigation: 2 },
    });
    expect(await store.finishImport()).toBe(false);
  });

  it("keeps an unsent event pending when the other copy on this device hands it back", async () => {
    const store = createStore();
    await store.addEvents([event("mine", "cursor")]);

    expect(
      await store.addSyncedEvents([
        event("mine", "cursor"),
        event("theirs", "cursor"),
      ]),
    ).toEqual([expect.objectContaining({ id: "theirs" })]);
    expect((await store.getPendingEvents(10)).map(({ id }) => id)).toEqual([
      "mine",
    ]);
  });

  it("restores active-day counts after a bulk import rebuilds domain stats", async () => {
    const store = createStore();
    const firstDay = Date.parse("2026-07-20T12:00:00-04:00");
    const secondDay = Date.parse("2026-07-21T12:00:00-04:00");

    await store.getAllDomains();
    await store.addRestoredEvents([
      {
        ...event("focus-first", "navigation"),
        ts: firstDay,
        data: { event: "focus" },
      },
      {
        ...event("focus-second", "navigation"),
        ts: secondDay,
        data: { event: "focus" },
      },
    ]);

    const stats = await store.getSessionStats("example.com");

    expect(stats?.activeDayCount).toBe(2);
  });

  it("tracks one active day per domain regardless of focus churn", async () => {
    const store = createStore();
    const firstDay = Date.parse("2026-07-20T12:00:00-04:00");
    const secondDay = Date.parse("2026-07-21T12:00:00-04:00");

    await store.addEvents([
      {
        ...event("focus-first", "navigation"),
        ts: firstDay,
        data: { event: "focus" },
      },
      {
        ...event("focus-again", "navigation"),
        ts: firstDay + 60_000,
        data: { event: "focus" },
      },
      {
        ...event("focus-next-day", "navigation"),
        ts: secondDay,
        data: { event: "focus" },
      },
    ]);

    const stats = await store.getSessionStats("example.com");

    expect(stats?.activeDayCount).toBe(2);
  });
});

describe("LocalEventStore site deletion", () => {
  function on(id: string, type: CollectionEvent["type"], url: string) {
    const base = contentScriptEvent(id, type);
    return { ...base, meta: { ...base.meta, url } };
  }

  it("deletes a site's events and its subdomains, keeps others, and recounts stats", async () => {
    const store = createStore();
    await store.addEvents([
      on("a", "navigation", "https://www.chase.com/home"),
      on("b", "cursor", "https://secure.chase.com/login"),
      on("c", "element", "https://chase.com/offers"),
      on("d", "cursor", "https://notchase.com/"),
      on("e", "navigation", "https://example.com/page"),
    ]);
    expect((await store.getAllDomains()).map((d) => d.domain).sort()).toEqual(
      ["chase.com", "example.com", "notchase.com", "secure.chase.com"],
    );

    const { siteCovers } = await import("../storage/siteSettings");
    const result = await store.deleteEventsForSite((domain) =>
      siteCovers("chase.com", domain),
    );

    expect(result).toEqual({ deleted: 3, scrapIds: ["c"], imageSrcs: [] });
    expect((await store.getAllEvents()).map((e) => e.id).sort()).toEqual([
      "d",
      "e",
    ]);
    expect((await store.getAllDomains()).map((d) => d.domain).sort()).toEqual(
      ["example.com", "notchase.com"],
    );
    expect((await store.getGlobalStats())?.eventsByType).toEqual(
      expect.objectContaining({ cursor: 1, navigation: 1 }),
    );
    expect((await store.getGlobalStats())?.eventsByType.element ?? 0).toBe(0);
  });
});

describe("LocalEventStore walking record events", () => {
  it("derives screen time while reading walking-record events", async () => {
    const store = createStore();
    await store.addEvents([
      {
        ...event("focus", "navigation"),
        ts: 1_000,
        data: { event: "focus" },
      },
      {
        ...event("cursor", "cursor"),
        ts: 2_000,
      },
      {
        ...event("viewport", "viewport"),
        ts: 3_000,
        data: { event: "scroll", scrollDistancePx: 500 },
      },
      {
        ...event("blur", "navigation"),
        ts: 6_000,
        data: { event: "blur" },
      },
    ]);

    const result = await store.getWalkingRecordEvents({
      startTs: 0,
      endTs: 10_000,
    });

    expect(result.sessions).toEqual([
      {
        url: "https://example.com/page",
        focusTs: 1_000,
        blurTs: 6_000,
        durationMs: 5_000,
      },
    ]);
  });

  it("still supports standalone screen-time queries", async () => {
    const store = createStore();
    await store.addEvents([
      {
        ...event("focus", "navigation"),
        ts: 1_000,
        data: { event: "focus" },
      },
      {
        ...event("blur", "navigation"),
        ts: 6_000,
        data: { event: "blur" },
      },
    ]);

    await expect(
      store.getScreenTime({ startTs: 0, endTs: 10_000 }),
    ).resolves.toEqual({
      totalMs: 5_000,
      sessions: [
        {
          url: "https://example.com/page",
          focusTs: 1_000,
          blurTs: 6_000,
          durationMs: 5_000,
        },
      ],
    });
  });

  it("counts every visit once when a period spans several pages of reads", async () => {
    const store = createStore();
    // Three events share each timestamp. The two events before them make the
    // page of 1,000 end between two that share one.
    const visits = 300;
    await store.addEvents([
      ...["first", "second"].map((id, index) => ({
        ...event(id, "navigation"),
        ts: index + 1,
        data: { event: "popstate" as const },
      })),
      ...Array.from({ length: visits }, (_, index) => [
        {
          ...event(`focus-${index}`, "navigation"),
          ts: 10_000 * (index + 1),
          data: { event: "focus" as const },
        },
        ...["a", "b"].map((name) => ({
          ...event(`popstate-${name}-${index}`, "navigation"),
          ts: 10_000 * (index + 1),
          data: { event: "popstate" as const },
        })),
        {
          ...event(`blur-${index}`, "navigation"),
          ts: 10_000 * (index + 1) + 5_000,
          data: { event: "blur" as const },
        },
      ]).flat(),
    ]);

    const all = await store.getScreenTime();
    expect(all.sessions).toHaveLength(visits);
    expect(all.totalMs).toBe(visits * 5_000);
    const bounds = { startTs: 10_000, endTs: 10_000 * 200 };
    const { sessions } = await store.getScreenTime(bounds);
    expect(sessions).toHaveLength(200);
    const record = await store.getWalkingRecordEvents(bounds);
    expect(record.sessions).toEqual(sessions);
    expect(record.events).toHaveLength(200);
  });

  it("counts a page open across the end of the period once, where it began", async () => {
    const store = createStore();
    const minute = 60_000;
    const midnight = 24 * 60 * minute;
    await store.addEvents([
      {
        ...event("late-focus", "navigation"),
        ts: midnight - 30 * minute,
        data: { event: "focus" },
      },
      {
        ...event("late-blur", "navigation"),
        ts: midnight + 30 * minute,
        data: { event: "blur" },
      },
    ]);
    const before = { startTs: 0, endTs: midnight - 1 };
    const after = { startTs: midnight, endTs: 2 * midnight - 1 };
    const session = {
      url: "https://example.com/page",
      focusTs: midnight - 30 * minute,
      blurTs: midnight + 30 * minute,
      durationMs: 60 * minute,
    };

    const first = await store.getWalkingRecordEvents(before);
    expect(first.sessions).toEqual([session]);
    expect(first.events.map(({ id }) => id)).toEqual(["late-focus"]);
    expect((await store.getWalkingRecordEvents(after)).sessions).toEqual([]);
    expect((await store.getScreenTime(before)).sessions).toEqual([session]);
    expect((await store.getScreenTime(after)).sessions).toEqual([]);
  });

  it("restores trails from the other pages when one was a local file", async () => {
    const store = createStore();
    const move = (id: string, ts: number, url: string, x: number) => ({
      ...event(id, "cursor"),
      ts,
      data: { event: "move", x, y: 0.5 },
      meta: { ...event(id, "cursor").meta, url },
      normalizedUrl: undefined,
    });
    const file = "file:///home/me/Book.html";
    const page = "https://example.com/page";
    await store.addEvents([
      move("file-a", 1_000, file, 0.1),
      move("file-b", 1_500, file, 0.6),
      move("page-a", 5_000, page, 0.2),
      move("page-b", 5_500, page, 0.8),
    ]);

    const movement = await store.getWalkingRecordMovement([
      { id: "file", url: file, startTs: 1_000, endTs: 2_000 },
      { id: "page", url: page, startTs: 5_000, endTs: 6_000 },
    ]);
    expect(movement.traces.map(({ paths }) => paths.length)).toEqual([1, 1]);
  });

  it("compresses interaction events into active browsing windows", async () => {
    const store = createStore();
    await store.addEvents([
      {
        ...event("cursor-first", "cursor"),
        ts: 1_000,
        data: { event: "move", x: 0.1, y: 0.1 },
      },
      {
        ...event("scroll-same-window", "viewport"),
        ts: 20_000,
        data: { event: "scroll", scrollDistancePx: 300 },
      },
      {
        ...event("keyboard-next-window", "keyboard"),
        ts: 35_000,
        data: { event: "typing", x: 0.5, y: 0.5 },
      },
      {
        ...event("resize-ignored", "viewport"),
        ts: 65_000,
        data: { event: "resize", width: 1_000, height: 800 },
      },
    ]);

    const result = await store.getWalkingRecordEvents({
      startTs: 0,
      endTs: 90_000,
    });

    expect(result.activity).toEqual([
      {
        url: "https://example.com/page",
        windowStarts: [0, 30_000],
      },
    ]);
  });

  it("keeps navigation events and samples cursors without losing measured distance", async () => {
    const store = createStore();
    const otherPage = {
      meta: {
        ...event("other-page", "cursor").meta,
        url: "https://example.com/other",
      },
      normalizedUrl: "https://example.com/other",
    };

    await store.addEvents([
      {
        ...event("navigation-1", "navigation"),
        ts: 1_000,
      },
      {
        ...event("cursor-1", "cursor"),
        ts: 2_000,
        data: { event: "move", x: 0.1, y: 0.2 },
      },
      {
        ...event("cursor-2", "cursor"),
        ts: 3_000,
        data: { event: "move", x: 0.2, y: 0.2 },
      },
      {
        ...event("viewport-1", "viewport"),
        ts: 4_000,
        data: { event: "scroll", scrollDistancePx: 400 },
      },
      {
        ...event("viewport-2", "viewport"),
        ts: 5_000,
        data: { event: "scroll", scrollDistancePx: 600 },
      },
      {
        ...event("cursor-other-page", "cursor"),
        ...otherPage,
        ts: 6_000,
        data: { event: "move", x: 0.5, y: 0.5 },
      },
      {
        ...event("cursor-next-window", "cursor"),
        ts: 5 * 60_000 + 2_000,
        data: { event: "move", x: 0.3, y: 0.2 },
      },
      {
        ...event("navigation-2", "navigation"),
        ...otherPage,
        ts: 5 * 60_000 + 3_000,
        data: { event: "focus" },
      },
    ]);

    const result = await store.getWalkingRecordEvents({
      startTs: 0,
      endTs: 10 * 60_000,
    });

    expect(result.events.map((storedEvent) => storedEvent.id)).toEqual([
      "navigation-1",
      "cursor-1",
      "cursor-other-page",
      "cursor-next-window",
      "navigation-2",
    ]);
    expect(result.cursorDistancePx).toBeCloseTo(102.4);
    expect(result.activity).toEqual([
      {
        url: "https://example.com/page",
        windowStarts: [0, 300_000],
      },
      {
        url: "https://example.com/other",
        windowStarts: [0],
      },
    ]);
  });

  it("does not transfer repeated page metadata with walking record visits", async () => {
    const store = createStore();
    const repeatedMetadata = "a".repeat(100_000);
    await store.addEvents([
      {
        ...event("focus-1", "navigation"),
        ts: 1_000,
        data: {
          event: "focus",
          title: repeatedMetadata,
          favicon_url: `data:image/png;base64,${repeatedMetadata}`,
        },
      },
      {
        ...event("focus-2", "navigation"),
        ts: 181_000,
        data: {
          event: "focus",
          title: repeatedMetadata,
          favicon_url: `data:image/png;base64,${repeatedMetadata}`,
        },
      },
    ]);

    const result = await store.getWalkingRecordEvents({
      startTs: 0,
      endTs: 300_000,
    });

    expect(JSON.stringify(result).length).toBeLessThan(10_000);
  });

  it("returns one bounded favicon per visited walking-record domain", async () => {
    const store = createStore();
    await store.addEvents([
      {
        ...event("focus", "navigation"),
        ts: 1_000,
        data: {
          event: "focus",
          favicon_url: "https://example.com/favicon.png",
        },
      },
      {
        ...event("blur", "navigation"),
        ts: 6_000,
        data: { event: "blur" },
      },
    ]);

    const result = await store.getWalkingRecordEvents({
      startTs: 0,
      endTs: 10_000,
    });

    expect(result.favicons).toEqual({
      "example.com": "https://example.com/favicon.png",
    });
    expect(result.events[0].data).toEqual({ event: "focus" });
  });

  it("loads only the latest bounded favicon for requested walking record domains", async () => {
    const store = createStore();
    await store.addEvents([
      {
        ...event("focus-older", "navigation"),
        ts: 1_000,
        data: {
          event: "focus",
          favicon_url: "https://example.com/older.png",
        },
      },
      {
        ...event("focus-latest", "navigation"),
        ts: 2_000,
        data: {
          event: "focus",
          favicon_url: "https://example.com/latest.png",
        },
      },
      {
        ...event("focus-oversized", "navigation"),
        ts: 3_000,
        data: {
          event: "focus",
          favicon_url: `data:image/png;base64,${"a".repeat(129 * 1024)}`,
        },
      },
    ]);

    await expect(
      store.getWalkingRecordFavicons(["example.com"]),
    ).resolves.toEqual({
      "example.com": "https://example.com/latest.png",
    });
  });

  it("requires an explicit walking-record range", async () => {
    const store = createStore();

    await expect(store.getWalkingRecordEvents({})).rejects.toThrow(
      "Walking record event bounds are required",
    );
  });

  it("returns simplified cursor paths from the exact selected page and session", async () => {
    const store = createStore();
    const cursor = (
      id: string,
      ts: number,
      x: number,
      y: number,
      url = "https://example.com/page",
    ): CollectionEvent => ({
      ...event(id, "cursor"),
      ts,
      data: { event: "move", x, y },
      meta: { ...event(id, "cursor").meta, url },
      normalizedUrl: url,
    });

    await store.addEvents([
      cursor("before", 500, 0, 0),
      cursor("first", 2_000, 0.1, 0.2),
      cursor("middle", 3_000, 0.2, 0.3),
      cursor("other-page", 4_000, 0.9, 0.9, "https://example.com/other"),
      cursor("after-gap", 9_001, 0.6, 0.4),
      cursor("last", 9_500, 0.8, 0.7),
      cursor("after", 12_000, 1, 1),
    ]);

    const movement = await store.getWalkingRecordMovement([
      {
        id: "day:2026-07-20",
        url: "https://example.com/page",
        startTs: 1_000,
        endTs: 10_000,
      },
    ]);

    expect(movement.traces).toEqual([
      {
        targetId: "day:2026-07-20",
        paths: [
          [
            { x: 0.1, y: 0.2 },
            { x: 0.2, y: 0.3 },
          ],
          [
            { x: 0.6, y: 0.4 },
            { x: 0.8, y: 0.7 },
          ],
        ],
      },
    ]);
    expect(movement.landscapePaths).toHaveLength(2);
    expect(movement.landscapePaths[0].map((event) => event.id)).toEqual([
      "first",
      "middle",
    ]);
    expect(movement.landscapePaths[1].map((event) => event.id)).toEqual([
      "after-gap",
      "last",
    ]);
  });

  it("reads only cursor events of each selected movement session", async () => {
    const store = createStore();
    await store.addEvents([
      {
        ...event("first-window", "cursor"),
        ts: 2_000,
        data: { event: "move", x: 0.1, y: 0.2 },
      },
      {
        ...event("second-window", "cursor"),
        ts: 1_002_000,
        data: { event: "move", x: 0.3, y: 0.4 },
      },
    ]);
    const getAll = vi.spyOn(FakeIDBIndex.prototype, "getAll");

    try {
      await store.getWalkingRecordMovement([
        {
          id: "first",
          url: "https://example.com/page",
          startTs: 1_000,
          endTs: 3_000,
        },
        {
          id: "second",
          url: "https://example.com/page",
          startTs: 1_001_000,
          endTs: 1_003_000,
        },
      ]);

      expect(
        getAll.mock.calls.map(([range]) => {
          const keyRange = range as IDBKeyRange;
          return [keyRange.lower, keyRange.upper];
        }),
      ).toEqual([
        [
          ["cursor", 1_000],
          ["cursor", 3_000, []],
        ],
        [
          ["cursor", 1_001_000],
          ["cursor", 1_003_000, []],
        ],
      ]);
    } finally {
      getAll.mockRestore();
    }
  });

  it("turns long movement into a bounded queue of consecutive landscape trails", async () => {
    const store = createStore();
    const cursorEvents = Array.from({ length: 300 }, (_, index) => ({
      ...event(`cursor-${index}`, "cursor"),
      ts: 1_000 + index * 100,
      data: {
        event: "move" as const,
        x: index / 300,
        y: index % 2 === 0 ? 0.25 : 0.75,
      },
    }));
    await store.addEvents(cursorEvents);

    const movement = await store.getWalkingRecordMovement([
      {
        id: "day:2026-07-20",
        url: "https://example.com/page",
        startTs: 1_000,
        endTs: 31_000,
      },
    ]);

    expect(movement.landscapePaths).toHaveLength(4);
    expect(movement.landscapePaths.every((path) => path.length <= 96)).toBe(
      true,
    );
    expect(movement.landscapePaths[0][0].id).toBe("cursor-0");
    expect(movement.landscapePaths.at(-1)?.at(-1)?.id).toBe("cursor-299");
    expect(movement.landscapePaths.at(-1)?.at(-1)?.ts).toBe(30_900);
  });
});

describe("LocalEventStore aggregate migrations", () => {
  it("migrates version 8 aggregates without losing retained history", async () => {
    const db = await openVersion8Database({
      ...aggregate(),
      totalTimeMs: 12_345,
      sessionCount: 7,
      uniqueUrlCount: undefined,
      uniqueUrls: ["https://example.com/stale"],
      processedNavIds: ["nav-stale"],
    });
    db.close();

    const store = createStore();
    await store.getSessionStats("example.com");
    await store.addEvents([
      {
        ...event("nav-after-upgrade", "navigation"),
        meta: {
          ...event("nav-after-upgrade", "navigation").meta,
          url: "https://example.com/stale",
        },
        normalizedUrl: "https://example.com/stale",
      },
    ]);
    const stats = await store.getSessionStats("example.com");

    expect(stats).toMatchObject({
      totalTimeMs: 12_345,
      sessionCount: 7,
      uniqueUrlCount: 1,
    });
    expect(stats).not.toHaveProperty("uniqueUrls");
    expect(stats).not.toHaveProperty("processedNavIds");
  });

  it("reports local raw storage stats when preserved version 8 aggregates do not have size data", async () => {
    const db = await openVersion8Database({
      ...aggregate(),
      storageSizeBytes: undefined,
    });
    await putSeedEvent(db, { ...event("cursor-1", "cursor"), ts: 2_000 });
    db.close();

    const store = createStore();
    const stats = await store.getStorageStats();

    expect(stats.totalEvents).toBe(1);
    expect(stats.estimatedSizeBytes).toBeGreaterThan(0);
    expect(stats.oldestEvent).toBe(2_000);
    expect(stats.newestEvent).toBe(2_000);
    expect(stats.countsByType).toEqual({ cursor: 1 });
  });

  it("lists domains from stats aggregates", async () => {
    const store = createStore();
    await store.addEvents([
      event("navigation-1", "navigation"),
      event("cursor-1", "cursor"),
    ]);

    const domains = await store.getAllDomains();

    expect(domains).toEqual([
      expect.objectContaining({
        domain: "example.com",
        eventCount: 2,
        totalTimeMs: 0,
        uniquePageCount: 1,
        sessionCount: 0,
        eventCounts: { navigation: 1, cursor: 1 },
      }),
    ]);
  });

  it("waits for aggregate backfill before listing domains after older upgrades", async () => {
    const db = await openVersion7Database([
      event("navigation-1", "navigation"),
      event("cursor-1", "cursor"),
    ]);
    db.close();

    const store = createStore();
    const domains = await store.getAllDomains();

    expect(domains).toEqual([
      expect.objectContaining({
        domain: "example.com",
        eventCount: 2,
        uniquePageCount: 1,
        eventCounts: { navigation: 1, cursor: 1 },
      }),
    ]);
  });

  it("counts events queued during aggregate backfill exactly once", async () => {
    const queuedEvent = { ...event("queued-cursor", "cursor"), ts: 2_000 };
    const db = await openVersion7Database([
      { ...event("old-cursor", "cursor"), ts: 1_000 },
      queuedEvent,
    ]);
    db.close();

    const store = createStore();
    (store as any).queueEventsForStatsAfterBackfill([queuedEvent]);
    await store.ensureHistoricalStats();
    const stats = await store.getSessionStats("example.com");

    expect(stats?.eventsByType.cursor).toBe(2);
    expect(stats?.firstVisit).toBe(1_000);
    expect(stats?.lastVisit).toBe(2_000);
  });

  it("rebuilds aggregates when a previous backfill did not complete", async () => {
    const db = await openVersion7Database([
      { ...event("old-cursor", "cursor"), ts: 1_000 },
      { ...event("queued-cursor", "cursor"), ts: 2_000 },
    ]);
    db.close();

    const store = createStore();
    await store.ensureHistoricalStats();
    await putStatsRows((store as any).db, [
      {
        ...aggregate(),
        eventsByType: { cursor: 1 },
        firstVisit: 1_000,
        lastVisit: 1_000,
      },
      {
        key: STATS_BACKFILL_STATE_KEY,
        state: "running",
      },
    ]);
    (store as any).statsBackfillComplete = false;

    const domains = await store.getAllDomains();

    expect(domains).toEqual([
      expect.objectContaining({
        domain: "example.com",
        eventCount: 2,
        eventCounts: { cursor: 2 },
        firstVisit: 1_000,
        lastVisit: 2_000,
      }),
    ]);
  });
});

describe("LocalEventStore storage stats", () => {
  it("reads storage stats from retained local event rows", async () => {
    const store = createStore();
    await store.addEvents([
      { ...event("cursor-1", "cursor"), ts: 100 },
      { ...event("cursor-2", "cursor"), ts: 200 },
      { ...event("keyboard-1", "keyboard"), ts: 300 },
      { ...scrapEvent("scrap-1"), ts: 400 },
    ]);

    const stats = await store.getStorageStats();

    expect(stats).toMatchObject({
      totalEvents: 4,
      oldestEvent: 100,
      newestEvent: 400,
      countsByType: { cursor: 2, keyboard: 1, element: 1 },
    });
    expect(stats.estimatedSizeBytes).toBeGreaterThan(0);
    expect(stats.estimatedSizeBytesByType.element).toBeGreaterThan(0);
  });
});

describe("LocalEventStore pending uploads", () => {
  it("prunes old uploaded events while retaining old pending and recent events", async () => {
    const store = createStore();
    await store.addEvents([
      { ...event("old-uploaded", "cursor"), ts: 1_000 },
      { ...event("old-pending", "cursor"), ts: 2_000 },
      { ...event("recent-uploaded", "cursor"), ts: 5_000 },
    ]);
    await store.markEventsAsUploaded(["old-uploaded", "recent-uploaded"]);

    const deleted = await store.pruneUploadedEventsOlderThan(3_000);
    const remainingEvents = await store.getAllEvents();
    const pendingEvents = await store.getPendingEvents(10);

    expect(deleted).toBe(1);
    expect(remainingEvents.map((storedEvent) => storedEvent.id)).toEqual([
      "old-pending",
      "recent-uploaded",
    ]);
    expect(pendingEvents.map((storedEvent) => storedEvent.id)).toEqual([
      "old-pending",
    ]);
  });

  it("keeps aggregate session stats when old uploaded raw events are pruned", async () => {
    const store = createStore();
    await store.addEvents([
      {
        ...event("focus-event", "navigation"),
        ts: 1_000,
        data: { event: "focus" },
      },
      {
        ...event("blur-event", "navigation"),
        ts: 7_000,
        data: { event: "blur" },
      },
    ]);
    await store.markEventsAsUploaded(["focus-event", "blur-event"]);

    const before = await store.getSessionStats("example.com");
    const deleted = await store.pruneUploadedEventsOlderThan(10_000);
    const after = await store.getSessionStats("example.com");
    const remainingEvents = await store.getAllEvents();

    expect(before?.totalTimeMs).toBe(6_000);
    expect(deleted).toBe(2);
    expect(remainingEvents).toEqual([]);
    expect(after?.totalTimeMs).toBe(6_000);
    expect(after?.sessionCount).toBe(1);
  });

  it("reports storage bounds from retained raw events after pruning", async () => {
    const store = createStore();
    await store.addEvents([
      { ...event("old-uploaded", "cursor"), ts: 1_000 },
      { ...event("old-pending", "cursor"), ts: 2_000 },
      { ...event("recent-uploaded", "keyboard"), ts: 5_000 },
    ]);
    await store.markEventsAsUploaded(["old-uploaded", "recent-uploaded"]);

    await store.pruneUploadedEventsOlderThan(3_000);

    await expect(store.getStorageStats()).resolves.toMatchObject({
      totalEvents: 2,
      oldestEvent: 2_000,
      newestEvent: 5_000,
      countsByType: { cursor: 1, keyboard: 1 },
    });
  });

  it("filters all-event reads by multiple event types", async () => {
    const store = createStore();
    await store.addEvents([
      { ...event("cursor-event", "cursor"), ts: 1_000 },
      { ...event("keyboard-event", "keyboard"), ts: 2_000 },
      { ...event("navigation-event", "navigation"), ts: 3_000 },
    ]);

    const events = await store.getAllEvents({
      types: ["cursor", "navigation"],
      limit: 10,
    });

    expect(events.map((storedEvent) => storedEvent.id)).toEqual([
      "cursor-event",
      "navigation-event",
    ]);
  });

  it("queries one event type newest-first with a limit", async () => {
    const store = createStore();
    await store.addEvents([
      { ...event("scrap-first", "element"), ts: 1_000 },
      { ...event("scrap-last", "element"), ts: 3_000 },
      { ...event("scrap-middle", "element"), ts: 2_000 },
      { ...event("cursor-later", "cursor"), ts: 4_000 },
    ]);

    const events = await store.queryByType("element", { limit: 2 });

    expect(events.map((storedEvent) => storedEvent.id)).toEqual([
      "scrap-last",
      "scrap-middle",
    ]);
  });

  it("pages one event type by timestamp and id without skipping equal timestamps", async () => {
    const store = createStore();
    await store.addEvents([
      { ...scrapEvent("a", "https://assets.example/a.png"), ts: 3_000 },
      { ...scrapEvent("b", "https://assets.example/b.png"), ts: 3_000 },
      { ...scrapEvent("c", "https://assets.example/c.png"), ts: 3_000 },
      { ...buttonScrapEvent("d"), ts: 2_000 },
      { ...scrapEvent("e", "https://assets.example/e.png"), ts: 1_000 },
      { ...event("cursor", "cursor"), ts: 4_000 },
    ]);

    const first = await store.queryEventPage("element", 2);
    const second = await store.queryEventPage("element", 2, first.nextCursor!);
    const third = await store.queryEventPage("element", 2, second.nextCursor!);

    expect(first.events.map(({ id }) => id)).toEqual(["c", "b"]);
    expect(second.events.map(({ id }) => id)).toEqual(["a", "d"]);
    expect(third.events.map(({ id }) => id)).toEqual(["e"]);
    expect(third.nextCursor).toBeNull();
    expect(
      new Set(
        [...first.events, ...second.events, ...third.events].map(
          ({ id }) => id,
        ),
      ).size,
    ).toBe(5);
  });

  it.each([1, 2, 3, 4])(
    "finishes bounded pages of size %i without a spurious cursor",
    async (limit) => {
      const store = createStore();
      await store.addEvents([
        { ...scrapEvent("a", "https://assets.example/a.png"), ts: 3_000 },
        { ...scrapEvent("b", "https://assets.example/b.png"), ts: 3_000 },
        { ...scrapEvent("c", "https://assets.example/c.png"), ts: 3_000 },
        { ...event("cursor", "cursor"), ts: 4_000 },
      ]);
      const ids: string[] = [];
      let cursor: { ts: number; id: string } | undefined;
      do {
        const page = await store.queryEventPage("element", limit, cursor);
        expect(page.events.length).toBeLessThanOrEqual(limit);
        ids.push(...page.events.map(({ id }) => id));
        cursor = page.nextCursor ?? undefined;
        if (ids.length === 3) expect(page.nextCursor).toBeNull();
      } while (cursor);
      expect(ids).toEqual(["c", "b", "a"]);
      expect(
        await store.queryEventPage("element", limit, { ts: 3_000, id: "a" }),
      ).toEqual({ events: [], nextCursor: null });
    },
  );

  it("ends a page early when its events are too heavy for one message", async () => {
    const store = createStore();
    const icon = `data:image/png;base64,${"A".repeat(3 * 1024 * 1024)}`;
    await store.addEvents(
      Array.from({ length: 5 }, (_, i) => ({
        ...event(`heavy-${i}`, "navigation"),
        ts: 1_000 + i,
        data: { event: "focus", favicon_url: icon },
      })) as CollectionEvent[],
    );

    const pages: string[][] = [];
    let cursor: { ts: number; id: string } | undefined;
    do {
      const page = await store.queryEventPage("navigation", 1_000, cursor);
      pages.push(page.events.map(({ id }) => id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    expect(pages).toEqual([
      ["heavy-4", "heavy-3"],
      ["heavy-2", "heavy-1"],
      ["heavy-0"],
    ]);
  });

  it("pages only the events inside a time range", async () => {
    const store = createStore();
    await store.addEvents([
      { ...scrapEvent("after", "https://assets.example/after.png"), ts: 5_000 },
      { ...scrapEvent("end-a", "https://assets.example/end-a.png"), ts: 4_000 },
      { ...scrapEvent("end-b", "https://assets.example/end-b.png"), ts: 4_000 },
      { ...buttonScrapEvent("middle"), ts: 3_000 },
      { ...scrapEvent("start", "https://assets.example/start.png"), ts: 2_000 },
      {
        ...scrapEvent("before", "https://assets.example/before.png"),
        ts: 1_000,
      },
      { ...event("cursor", "cursor"), ts: 3_000 },
    ]);
    const range = { startTs: 2_000, endTs: 4_000 };

    const first = await store.queryEventPage("element", 3, undefined, range);
    const second = await store.queryEventPage(
      "element",
      3,
      first.nextCursor!,
      range,
    );

    expect(first.events.map(({ id }) => id)).toEqual([
      "end-b",
      "end-a",
      "middle",
    ]);
    expect(second.events.map(({ id }) => id)).toEqual(["start"]);
    expect(second.nextCursor).toBeNull();
    await expect(
      store.queryEventPage("element", 3, undefined, {
        startTs: 4_000,
        endTs: 2_000,
      }),
    ).rejects.toThrow("Invalid event page time range");
  });

  it("deletes scrap events by id and leaves other events alone", async () => {
    const store = createStore();
    await store.addEvents([
      scrapEvent("keep", "https://assets.example/keep.png"),
      scrapEvent("drop", "https://assets.example/drop.png"),
      buttonScrapEvent("drop-button"),
      event("cursor", "cursor"),
    ]);

    const deleted = await store.deleteScrapEvents([
      "drop",
      "drop-button",
      "cursor",
      "missing",
    ]);

    expect(deleted.ids.sort()).toEqual(["drop", "drop-button"]);
    const remaining = await store.queryEventPage("element", 10);
    expect(remaining.events.map(({ id }) => id)).toEqual(["keep"]);
    expect(await store.countEventsOfType("cursor")).toBe(1);
  });

  it("names the pictures a deletion let go of, and which are still in use", async () => {
    const store = createStore();
    const small = "https://assets.example/a.png?w=100";
    const large = "https://assets.example/a.png?w=900";
    await store.addEvents([
      { ...scrapEvent("small", small), ts: Date.UTC(2026, 0, 1) },
      { ...scrapEvent("large", large), ts: Date.UTC(2026, 0, 2) },
      buttonScrapEvent("button"),
    ]);
    expect(await store.imageSrcsInUse([small, large, "https://x.test/"])).toEqual(
      new Set([small, large]),
    );

    const removed = await store.deleteScrapEvents(["small", "button"]);

    expect(removed.imageSrcs).toEqual([small]);
    expect(await store.imageSrcsInUse([small, large])).toEqual(
      new Set([large]),
    );
  });

  /** Indexes a stored image as versions before October 2026 did, without its query. */
  async function storeUnderOldIdentity(id: string, identity: string) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("collection_events_db");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("events", "readwrite");
      const events = transaction.objectStore("events");
      const request = events.get(id);
      request.onsuccess = () => {
        const [, page, day] = JSON.parse(request.result.canonicalScrapKey);
        events.put({
          ...request.result,
          canonicalScrapKey: JSON.stringify([identity, page, day]),
        });
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  }

  it("still finds pictures stored under the identity older versions gave them", async () => {
    const store = createStore();
    const src = "https://assets.example/photo?id=42";
    await store.addEvents([scrapEvent("old", src)]);
    await storeUnderOldIdentity("old", "https://assets.example/photo");

    expect(
      await store.imageSrcsInUse([src, "https://assets.example/photo?id=43"]),
    ).toEqual(new Set([src]));
  });

  it("deletes every encounter of a scrap, even ones the caller did not name", async () => {
    const store = createStore();
    const photo = "https://assets.example/photo.png";
    const day = (n: number) => Date.UTC(2026, 0, n, 12);
    const seen = (scrap: CollectionEvent, n: number, hash?: string) => ({
      ...scrap,
      ts: day(n),
      data: {
        ...(scrap.data as object),
        ...(hash ? { contentHash: hash.repeat(64) } : {}),
      },
    });
    await store.addEvents([
      seen(buttonScrapEvent("button-named"), 1),
      seen(buttonScrapEvent("button-later"), 2),
      seen(scrapEvent("photo-named", photo), 1, "a"),
      seen(scrapEvent("photo-later", photo), 2, "a"),
      seen(scrapEvent("photo-unread", photo), 3),
      seen(scrapEvent("photo-replaced", photo), 4, "b"),
      seen(scrapEvent("other", "https://assets.example/photo.png/2"), 1),
    ]);

    const removed = await store.deleteScrapEvents(
      ["button-named", "photo-named"],
      { everyEncounter: true },
    );

    expect(removed.ids.sort()).toEqual([
      "button-later",
      "button-named",
      "photo-later",
      "photo-named",
      "photo-unread",
    ]);
    const left = await store.queryEventPage("element", 10);
    expect(left.events.map(({ id }) => id).sort()).toEqual([
      "other",
      "photo-replaced",
    ]);
  });

  it("leaves other pictures alone that an older version stored under the same identity", async () => {
    const store = createStore();
    const photo = (id: string, src: string, day: number) => ({
      ...scrapEvent(id, src),
      ts: Date.UTC(2026, 0, day, 12),
    });
    await store.addEvents([
      photo("old-42", "https://assets.example/photo?id=42", 1),
      photo("old-43", "https://assets.example/photo?id=43", 2),
      photo("new-42", "https://assets.example/photo?id=42", 3),
    ]);
    await storeUnderOldIdentity("old-42", "https://assets.example/photo");
    await storeUnderOldIdentity("old-43", "https://assets.example/photo");

    const removed = await store.deleteScrapEvents(["old-42"], {
      everyEncounter: true,
    });

    expect(removed.ids.sort()).toEqual(["new-42", "old-42"]);
  });

  it("counts one event type without reading the others", async () => {
    const store = createStore();
    await store.addEvents([
      scrapEvent("a", "https://assets.example/a.png"),
      scrapEvent("b", "https://assets.example/b.png"),
      buttonScrapEvent("c"),
      event("cursor", "cursor"),
    ]);

    expect(await store.countEventsOfType("element")).toBe(3);
    expect(await store.countEventsOfType("cursor")).toBe(1);
    expect(await store.countEventsOfType("keyboard")).toBe(0);
  });

  it("upgrades version 14 history in place for indexed pages", async () => {
    const database = await openScrapDatabase(
      [
        {
          ...scrapEvent("earlier", "https://assets.example/earlier.png"),
          ts: 1_000,
        },
        {
          ...scrapEvent("later", "https://assets.example/later.png"),
          ts: 2_000,
        },
      ],
      14,
    );
    database.close();

    const store = createStore();
    const first = await store.queryEventPage("element", 1);
    const second = await store.queryEventPage("element", 1, first.nextCursor!);

    expect(first.events.map(({ id }) => id)).toEqual(["later"]);
    expect(second.events.map(({ id }) => id)).toEqual(["earlier"]);
    expect(second.nextCursor).toBeNull();
    expect((await store.getAllEvents()).map(({ id }) => id).sort()).toEqual([
      "earlier",
      "later",
    ]);
  });

  it("derives query indexes when storing content script events", async () => {
    const store = createStore();
    await store.addEvents([contentScriptEvent("cursor-indexed", "cursor")]);

    const domainEvents = await store.queryByDomain("example.com");
    const urlEvents = await store.queryByUrl(
      "https://example.com/page?ignored=true#hash",
    );

    expect(domainEvents.map((storedEvent) => storedEvent.id)).toEqual([
      "cursor-indexed",
    ]);
    expect(urlEvents.map((storedEvent) => storedEvent.id)).toEqual([
      "cursor-indexed",
    ]);
  });

  it("reads a page's newest events of one type without counting other types", async () => {
    const store = createStore();
    const at = (id: string, type: CollectionEvent["type"], ts: number, url = "https://example.com/page") => ({
      ...contentScriptEvent(id, type),
      ts,
      meta: { ...contentScriptEvent(id, type).meta, url },
    });
    await store.addEvents([
      ...Array.from({ length: 50 }, (_, i) => at(`scroll-${i}`, "viewport", 100 + i)),
      at("cursor-1", "cursor", 10),
      at("cursor-2", "cursor", 20),
      at("cursor-3", "cursor", 30),
      at("cursor-4", "cursor", 40),
      at("other-page", "cursor", 50, "https://example.com/other"),
      at("other-site", "cursor", 60, "https://elsewhere.example/page"),
    ]);

    const page = await store.queryByUrl("https://example.com/page#section", {
      type: "cursor",
      limit: 3,
    });
    const site = await store.queryByDomain("example.com", {
      type: "cursor",
      limit: 3,
    });
    const everyOnPage = await store.queryByUrl("https://example.com/page", {
      type: "cursor",
    });
    const window = await store.queryByUrl("https://example.com/page", {
      type: "cursor",
      startTs: 20,
      endTs: 30,
    });

    expect(page.map(({ id }) => id)).toEqual(["cursor-2", "cursor-3", "cursor-4"]);
    expect(site.map(({ id }) => id)).toEqual(["cursor-3", "cursor-4", "other-page"]);
    expect(everyOnPage.map(({ id }) => id)).toEqual([
      "cursor-1",
      "cursor-2",
      "cursor-3",
      "cursor-4",
    ]);
    expect(window.map(({ id }) => id)).toEqual(["cursor-2", "cursor-3"]);
  });

  it("fills the newest-of-type lookup from version 15 history after upgrading", async () => {
    const database = await openScrapDatabase(
      [
        { ...event("older", "cursor"), ts: 1_000 },
        { ...event("newer", "cursor"), ts: 2_000 },
        { ...event("scroll", "viewport"), ts: 3_000 },
      ],
      15,
    );
    database.close();

    const store = createStore();
    // Before the background fill reaches the end, reads walk the page.
    const beforeFill = await store.queryByUrl("https://example.com/page", {
      type: "cursor",
    });
    expect(beforeFill.map(({ id }) => id).sort()).toEqual(["newer", "older"]);

    await store.ensureEventKeysBackfilled();
    const page = await store.queryByUrl("https://example.com/page", {
      type: "cursor",
      limit: 1,
    });
    const site = await store.queryByDomain("example.com", {
      type: "cursor",
      limit: 5,
    });

    expect(page.map(({ id }) => id)).toEqual(["newer"]);
    expect(site.map(({ id }) => id)).toEqual(["older", "newer"]);
  });

  const pageCursors = async (store: LocalEventStore, limit = 10) =>
    (
      await store.queryByUrl("https://example.com/page", {
        type: "cursor",
        limit,
      })
    ).map(({ id }) => id);
  const fillState = (store: LocalEventStore) =>
    (
      store as unknown as {
        readEventKeysBackfillState: () => Promise<{ state: string } | null>;
      }
    )
      .readEventKeysBackfillState()
      .then((row) => row?.state);

  it("leaves the newest-of-type lookup of a large import to the background fill", async () => {
    const store = createStore();
    await store.addEvents([{ ...event("here-already", "cursor"), ts: 5_000 }]);
    await store.addImportedEventBatch(
      [
        { ...event("imported-1", "cursor"), ts: 1_000 },
        { ...event("imported-2", "cursor"), ts: 2_000 },
      ],
      3,
    );
    // Browsing goes on while the import runs.
    await store.addEvents([{ ...event("live", "cursor"), ts: 6_000 }]);
    await store.addImportedEventBatch(
      [{ ...event("imported-3", "cursor"), ts: 3_000 }],
      3,
    );
    expect(await fillState(store)).toBe("running");
    const all = ["imported-1", "imported-2", "imported-3", "here-already", "live"];
    expect((await pageCursors(store)).sort()).toEqual([...all].sort());

    await store.finishImport();
    await store.ensureEventKeysBackfilled();

    expect(await fillState(store)).toBe("complete");
    expect(await pageCursors(store)).toEqual(all);
    expect(await pageCursors(store, 2)).toEqual(["here-already", "live"]);
  });

  it("keeps the newest-of-type lookup complete through a small import", async () => {
    const store = createStore();
    await store.addEvents([
      { ...event("here-1", "cursor"), ts: 5_000 },
      { ...event("here-2", "cursor"), ts: 6_000 },
    ]);
    await store.addImportedEventBatch(
      [{ ...event("imported", "cursor"), ts: 1_000 }],
      1,
    );

    expect(await fillState(store)).toBe("complete");
    expect(await pageCursors(store)).toEqual(["imported", "here-1", "here-2"]);
  });

  it("fills the newest-of-type lookup on the next start when an import never finished", async () => {
    const store = createStore();
    await store.addImportedEventBatch(
      [{ ...event("imported", "cursor"), ts: 1_000 }],
      50,
    );
    (store as unknown as { db: IDBDatabase | null }).db?.close();

    const restarted = createStore();
    await restarted.ensureEventKeysBackfilled();

    expect(await fillState(restarted)).toBe("complete");
    expect(await pageCursors(restarted)).toEqual(["imported"]);
  });

  describe("when the page running a large import goes quiet", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const startImport = async (store: LocalEventStore) =>
      store.addImportedEventBatch(
        [{ ...event("b-imported", "cursor"), ts: 2_000 }],
        50,
      );

    // The fill rests between batches, on the faked clock.
    const fillEnded = async (store: LocalEventStore) => {
      let ended = false;
      const fill = store.ensureEventKeysBackfilled().then(() => {
        ended = true;
      });
      while (!ended) await vi.advanceTimersByTimeAsync(10);
      await fill;
    };

    it("fills the newest-of-type lookup without a restart", async () => {
      const store = createStore();
      await startImport(store);
      await fillEnded(store);
      expect(await fillState(store)).toBe("running");

      await vi.advanceTimersByTimeAsync(IMPORT_SILENCE_MS);
      await fillEnded(store);

      expect(await fillState(store)).toBe("complete");
      expect(await pageCursors(store)).toEqual(["b-imported"]);
    });

    it("keeps waiting while the page says the import is running", async () => {
      const store = createStore();
      await startImport(store);
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(IMPORT_SILENCE_MS - 1);
        store.importStillRunning();
      }
      await fillEnded(store);
      expect(await fillState(store)).toBe("running");
    });

    it("covers events that a slow import stores after the fill resumed", async () => {
      const store = createStore();
      await startImport(store);
      await vi.advanceTimersByTimeAsync(IMPORT_SILENCE_MS);
      await fillEnded(store);
      expect(await fillState(store)).toBe("complete");

      // Its id sorts before everything the fill already went past.
      await store.addImportedEventBatch(
        [{ ...event("a-late", "cursor"), ts: 1_000 }],
        50,
      );
      expect(await fillState(store)).toBe("running");
      await store.finishImport();
      await fillEnded(store);

      expect(await fillState(store)).toBe("complete");
      expect(await pageCursors(store)).toEqual(["a-late", "b-imported"]);
    });
  });

  it("leaves deleted events out of newest-of-type reads", async () => {
    const store = createStore();
    await store.addEvents([
      { ...contentScriptEvent("kept", "element"), ts: 1, data: { kind: "image", src: "https://a.example/1.png", naturalWidth: 100, naturalHeight: 100, pageTitle: "A" } },
      { ...contentScriptEvent("removed", "element"), ts: 2, data: { kind: "image", src: "https://a.example/2.png", naturalWidth: 100, naturalHeight: 100, pageTitle: "A" } },
    ]);
    await store.deleteScrapEvents(["removed"]);

    const page = await store.queryByUrl("https://example.com/page", {
      type: "element",
      limit: 5,
    });
    expect(page.map(({ id }) => id)).toEqual(["kept"]);

    await store.clearAll();
    expect(
      await store.queryByDomain("example.com", { type: "element", limit: 5 }),
    ).toEqual([]);
  });

  it("scopes page portrait cursor events by URL while domain portraits keep the domain", async () => {
    const store = createStore();
    const siblingPage = {
      ...contentScriptEvent("sibling-cursor", "cursor"),
      meta: {
        ...contentScriptEvent("sibling-cursor", "cursor").meta,
        url: "https://example.com/sibling",
      },
    };
    await store.addEvents([
      contentScriptEvent("page-cursor", "cursor"),
      contentScriptEvent("page-navigation", "navigation"),
      siblingPage,
    ]);

    const pageEvents = await queryCursorEventsForPortrait(
      store,
      "example.com",
      "https://example.com/page?ignored=true#section",
    );
    const domainEvents = await queryCursorEventsForPortrait(
      store,
      "example.com",
    );

    expect(pageEvents.map((storedEvent) => storedEvent.id)).toEqual([
      "page-cursor",
    ]);
    expect(domainEvents.map((storedEvent) => storedEvent.id)).toEqual([
      "page-cursor",
      "sibling-cursor",
    ]);
  });

  it("reads a bounded pending batch in key order, skipping uploaded rows", async () => {
    const store = createStore();
    await store.addEvents(["d", "b", "a", "c"].map((id) => event(id, "cursor")));
    await store.markEventsAsUploaded(["b"]);
    expect(await store.getPendingEvents(0)).toEqual([]);
    const pending = await store.getPendingEvents(2);
    expect(pending.map(({ id }) => id)).toEqual(["a", "c"]);
    await store.markEventsAsUploaded(pending.map(({ id }) => id));
    expect((await store.getPendingEvents(2)).map(({ id }) => id)).toEqual(["d"]);
  });

  it("counts each event once per aggregate across page changes", async () => {
    const store = createStore();
    const batch = ["Page", "Page", "Next", "Page"].map((path, i) => {
      const move = contentScriptEvent(String(i), "cursor");
      return {
        ...move,
        meta: { ...move.meta, url: `https://www.example.com/${path}?q=1` },
      };
    });
    const stringify = vi.spyOn(JSON, "stringify");
    let inserted: CollectionEvent[];
    try {
      inserted = await store.addEvents(batch);
      const serialized = stringify.mock.calls.filter(
        ([value]) => value?.type === "cursor" && value.meta?.pid === "pid",
      );
      expect(serialized).toHaveLength(batch.length);
    } finally {
      stringify.mockRestore();
    }
    const size = (events: CollectionEvent[]) =>
      events.reduce((sum, item) => sum + JSON.stringify(item).length, 0);
    expect((await store.getGlobalStats())?.storageSizeBytes).toBe(size(inserted));
    expect((await store.getSessionStats("example.com"))?.storageSizeBytes).toBe(
      size(inserted),
    );
    const page = await store.getSessionStats("example.com", "https://www.example.com/page");
    expect(page?.storageSizeBytes).toBe(size([inserted[0], inserted[1], inserted[3]]));
  });

  it("stores new events as pending when uploaded is missing", async () => {
    const store = createStore();
    const sourceEvent = event("cursor-pending", "cursor");
    await store.addEvents([sourceEvent]);

    const events = await store.getPendingEvents(100);

    expect(events.map((pendingEvent) => pendingEvent.id)).toEqual([
      "cursor-pending",
    ]);
    expect((sourceEvent as StoredTestEvent).uploaded).toBeUndefined();
    expect((sourceEvent as StoredTestEvent).uploadState).toBeUndefined();
    expect((events[0] as StoredTestEvent).uploaded).toBeUndefined();
    expect((events[0] as StoredTestEvent).uploadState).toBeUndefined();
  });

  it("keeps a pending event pending when it is exported and imported", async () => {
    const store = createStore();

    await store.addEvents([event("offline-cursor", "cursor")]);
    const [exportedEvent] = await store.getAllEvents();
    await store.addImportedEvents([exportedEvent]);

    await expect(store.getPendingEvents(100)).resolves.toEqual([
      expect.objectContaining({ id: "offline-cursor" }),
    ]);
  });

  it("never queues another browser's history for upload when importing it", async () => {
    const store = createStore();

    await store.addImportedEventBatch([event("kept-private-there", "cursor")]);

    await expect(store.getPendingEvents(100)).resolves.toEqual([]);
  });

  it("does not queue sent events again when their own export is imported", async () => {
    const store = createStore();
    await store.addEvents([event("already-sent", "cursor")]);
    await store.markEventsAsUploaded(["already-sent"]);

    await store.addImportedEventBatch(await store.getAllEvents());

    await expect(store.getPendingEvents(100)).resolves.toEqual([]);
  });

  it("reads every event exactly once across export pages", async () => {
    const store = createStore();
    const ids = Array.from({ length: 7 }, (_, i) => `page-event-${i}`);
    await store.addEvents(ids.map((id) => event(id, "cursor")));

    const seen: string[] = [];
    let afterId: string | null = null;
    let pages = 0;
    do {
      const page = await store.getEventPage(afterId, 3);
      expect(page.events.length).toBeLessThanOrEqual(3);
      seen.push(...page.events.map(({ id }) => id));
      afterId = page.nextAfterId;
      pages++;
    } while (afterId !== null);

    expect(seen.sort()).toEqual([...ids].sort());
    expect(pages).toBe(3);
    const [firstPage] = (await store.getEventPage(null, 1)).events;
    expect((firstPage as StoredTestEvent).uploadState).toBeUndefined();
  });

  it("ends an export page early when its events are too heavy for one message", async () => {
    const store = createStore();
    const icon = `data:image/png;base64,${"A".repeat(3 * 1024 * 1024)}`;
    const ids = Array.from({ length: 5 }, (_, i) => `heavy-event-${i}`);
    await store.addEvents(
      ids.map((id) => ({
        ...event(id, "navigation"),
        data: { event: "focus", favicon_url: icon },
      })) as CollectionEvent[],
    );

    const sizes: number[] = [];
    const seen: string[] = [];
    let afterId: string | null = null;
    do {
      const page = await store.getEventPage(afterId, 1000);
      sizes.push(page.events.length);
      seen.push(...page.events.map(({ id }) => id));
      afterId = page.nextAfterId;
    } while (afterId !== null);

    expect(sizes).toEqual([2, 2, 1]);
    expect(seen).toEqual(ids);
  });

  it("does not return trusted restored history as pending", async () => {
    const store = createStore();

    await store.addRestoredEvents([event("restored-cursor", "cursor")]);

    await expect(store.getPendingEvents(100)).resolves.toEqual([]);
    await expect(store.getAllEvents()).resolves.toEqual([
      expect.objectContaining({ id: "restored-cursor" }),
    ]);
  });

  it("backfills existing events with missing uploaded flags as pending", async () => {
    const db = await openVersion8Database();
    const pendingEvent = event("migrated-pending", "cursor");
    const uploadedEvent = {
      ...event("already-uploaded", "cursor"),
      uploaded: true,
    } as CollectionEvent & { uploaded: boolean };

    await putSeedEvent(db, pendingEvent);
    await putSeedEvent(db, uploadedEvent);
    db.close();

    const store = createStore();
    const events = await store.getPendingEvents(100);

    expect(events.map((storedEvent) => storedEvent.id)).toEqual([
      "migrated-pending",
    ]);
    expect((events[0] as StoredTestEvent).uploaded).toBeUndefined();
    expect((events[0] as StoredTestEvent).uploadState).toBeUndefined();
  });

  it("removes uploaded events from pending reads", async () => {
    const store = createStore();
    await store.addEvents([event("cursor-pending", "cursor")]);

    await store.markEventsAsUploaded(["cursor-pending"]);

    const pendingEvents = await store.getPendingEvents(100);
    const storedEvents = await store.getAllEvents();
    expect(pendingEvents).toEqual([]);
    expect((storedEvents[0] as StoredTestEvent).uploaded).toBeUndefined();
    expect((storedEvents[0] as StoredTestEvent).uploadState).toBeUndefined();
  });
});

describe("LocalEventStore scrap deduplication", () => {
  it("retains the same photo on distinct source pages but suppresses repeat visits", async () => {
    const store = createStore();
    const first = scrapEvent("first-place");
    const second = {
      ...scrapEvent("second-place"),
      meta: { ...first.meta, url: "https://example.com/another?q=1" },
    };
    const third = {
      ...scrapEvent("third-place"),
      meta: { ...first.meta, url: "https://example.com/another?q=2" },
    };
    await store.addEvents([first, second, third]);
    await store.addEvents([
      {
        ...second,
        id: "repeat",
        meta: { ...second.meta, url: `${second.meta.url}#section` },
      },
    ]);
    expect(
      (await store.queryByType("element")).map(({ id }) => id).sort(),
    ).toEqual(["first-place", "second-place", "third-place"]);
  });

  it("keeps one encounter per source page and local calendar day", async () => {
    const store = createStore();
    const first = {
      ...scrapEvent("day-one"),
      ts: Date.parse("2026-09-16T23:30:00-07:00"),
    };
    first.meta = { ...first.meta, tz: "America/Los_Angeles" };
    const repeat = {
      ...first,
      id: "same-day",
      ts: Date.parse("2026-09-16T23:59:00-07:00"),
    };
    const nextDay = {
      ...first,
      id: "day-two",
      ts: Date.parse("2026-09-17T00:01:00-07:00"),
    };
    await store.addEvents([first, repeat, nextDay]);
    await store.addEvents([first, nextDay]);
    expect(
      (await store.queryByType("element")).map(({ id }) => id).sort(),
    ).toEqual(["day-one", "day-two"]);
    expect((await store.getGlobalStats())?.eventsByType.element).toBe(2);
  });

  it.each([12, 13])(
    "migrates persisted image identities from version %i without fetching or removing encounters",
    async (version) => {
      const archived = {
        ...scrapEvent("archived"),
        canonicalScrapKey:
          version === 12
            ? "https://assets.example/image.png"
            : JSON.stringify([
                "https://assets.example/image.png",
                "https://example.com/page",
              ]),
      };
      const database = await openScrapDatabase([archived], version);
      database.close();
      const store = createStore();
      await store.addEvents([
        scrapEvent("repeat"),
        {
          ...scrapEvent("elsewhere"),
          meta: { ...archived.meta, url: "https://other.example/photo" },
        },
      ]);
      expect(
        (await store.queryByType("element")).map(({ id }) => id).sort(),
      ).toEqual(["archived", "elsewhere"]);
      await store.ensureHistoricalStats();
    },
  );

  it("updates fingerprints without dropping source records or changing counts", async () => {
    const store = createStore();
    await store.addEvents([
      scrapEvent("a"),
      scrapEvent("b", "https://assets.example/copy.png"),
    ]);
    expect(
      await store.setImageContentHash(
        "a",
        "https://assets.example/image.png",
        "a".repeat(64),
      ),
    ).toBe(true);
    expect(
      await store.setImageContentHash(
        "missing",
        "https://assets.example/image.png",
        "a".repeat(64),
      ),
    ).toBe(false);
    expect(
      await store.setImageContentHash(
        "b",
        "https://wrong.example/image",
        "a".repeat(64),
      ),
    ).toBe(false);
    expect(await store.queryByType("element")).toHaveLength(2);
    expect((await store.getGlobalStats())?.eventsByType.element).toBe(2);
    const records = await store.queryByType("element");
    expect(
      (records.find(({ id }) => id === "a")?.data as { contentHash: string })
        .contentHash,
    ).toBe("a".repeat(64));
    expect(records.find(({ id }) => id === "b")?.data).not.toHaveProperty(
      "contentHash",
    );
  });

  it("stores one canonical scrap and counts only the accepted event", async () => {
    const store = createStore();

    await store.addEvents([scrapEvent("first")]);
    await store.addEvents([
      scrapEvent("duplicate", "https://assets.example/image.png?cache=2"),
    ]);

    const scraps = await store.queryByType("element");
    const globalStats = await store.getGlobalStats();
    const domainStats = await store.getSessionStats("example.com");

    expect(scraps.map((storedEvent) => storedEvent.id)).toEqual(["first"]);
    expect(scraps[0]).not.toHaveProperty("canonicalScrapKey");
    expect(globalStats?.eventsByType.element).toBe(1);
    expect(domainStats?.eventsByType.element).toBe(1);
  });

  it("pre-deduplicates canonical scraps within one batch", async () => {
    const store = createStore();

    await store.addEvents([
      scrapEvent("first"),
      scrapEvent("duplicate", "https://assets.example/image.png?cache=2"),
      scrapEvent("different", "https://assets.example/different.png"),
    ]);

    const scraps = await store.queryByType("element");
    expect(scraps.map((storedEvent) => storedEvent.id)).toEqual([
      "different",
      "first",
    ]);
  });

  it("keeps domain-sensitive button identities distinct", async () => {
    const store = createStore();

    await store.addEvents([
      buttonScrapEvent("example-first"),
      buttonScrapEvent("example-duplicate"),
      buttonScrapEvent("other-domain", "https://other.example/page"),
    ]);

    const scraps = await store.queryByType("element");
    expect(scraps.map((storedEvent) => storedEvent.id).sort()).toEqual([
      "example-first",
      "other-domain",
    ]);
  });

  it("keeps a button once per day, on any page, so repeat days count", async () => {
    const store = createStore();
    const day = Date.UTC(2026, 10, 19, 20);

    await store.addEvents([
      { ...buttonScrapEvent("monday"), ts: day },
      {
        ...buttonScrapEvent("monday-other-page", "https://example.com/other"),
        ts: day + 60_000,
      },
      { ...buttonScrapEvent("tuesday"), ts: day + 86_400_000 },
    ]);

    const scraps = await store.queryByType("element");
    expect(scraps.map((storedEvent) => storedEvent.id).sort()).toEqual([
      "monday",
      "tuesday",
    ]);
    expect(await store.countEventsOfType("element")).toBe(2);
    expect(await store.countDistinctScraps()).toBe(1);
  });

  it("serializes concurrent canonical checks and writes", async () => {
    const store = createStore();

    await Promise.all([
      store.addEvents([scrapEvent("first")]),
      store.addEvents([
        scrapEvent("duplicate", "https://assets.example/image.png?cache=2"),
      ]),
    ]);

    const scraps = await store.queryByType("element");
    expect(scraps).toHaveLength(1);
  });

  it("backfills canonical keys without removing archived duplicates", async () => {
    const archivedFirst = scrapEvent("archived-first");
    const archivedDuplicate = scrapEvent(
      "archived-duplicate",
      "https://assets.example/image.png?cache=2",
    );
    const version11Database = await openScrapDatabase([
      archivedFirst,
      archivedDuplicate,
    ]);
    version11Database.close();

    const store = createStore();
    await store.addEvents([
      scrapEvent("incoming-duplicate", "https://assets.example/image.png#copy"),
    ]);
    await store.ensureHistoricalStats();

    const scraps = await store.queryByType("element");
    const globalStats = await store.getGlobalStats();
    expect(scraps.map((storedEvent) => storedEvent.id).sort()).toEqual([
      "archived-duplicate",
      "archived-first",
    ]);
    expect(globalStats?.eventsByType.element).toBe(2);

    const database = (store as unknown as { db: IDBDatabase }).db;
    const transaction = database.transaction(STORE_NAME, "readonly");
    const eventStore = transaction.objectStore(STORE_NAME);
    expect(eventStore.indexNames.contains("canonicalScrapKey")).toBe(true);
    await expect(
      new Promise<number>((resolve, reject) => {
        const request = eventStore
          .index("canonicalScrapKey")
          .count(
            JSON.stringify([
              "https://assets.example/image.png",
              "https://example.com/page",
              "1969-12-31",
            ]),
          );
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }),
    ).resolves.toBe(2);
  });

  it("preserves upload state and canonical keys in a skipped version 8 upgrade", async () => {
    const archivedScrap = scrapEvent("archived");
    const version8Database = await openVersion8Database({ ...aggregate() }, [
      archivedScrap,
    ]);
    version8Database.close();

    const store = createStore();
    await store.queryByType("element");

    const database = (store as unknown as { db: IDBDatabase }).db;
    const transaction = database.transaction(STORE_NAME, "readonly");
    const eventStore = transaction.objectStore(STORE_NAME);
    await expect(
      new Promise<StoredTestEvent & { canonicalScrapKey?: string }>(
        (resolve, reject) => {
          const request = eventStore.get("archived");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        },
      ),
    ).resolves.toMatchObject({
      uploadState: "pending",
      canonicalScrapKey: JSON.stringify([
        "https://assets.example/image.png",
        "https://example.com/page",
        "1969-12-31",
      ]),
    });

    await store.addEvents([
      scrapEvent("incoming-duplicate", "https://assets.example/image.png#copy"),
    ]);
    expect(
      (await store.queryByType("element")).map((storedEvent) => storedEvent.id),
    ).toEqual(["archived"]);
  });

  it("releases canonical keys when their events are pruned or cleared", async () => {
    const store = createStore();
    await store.addEvents([{ ...scrapEvent("pruned"), ts: 1_000 }]);
    await store.markEventsAsUploaded(["pruned"]);
    await store.pruneUploadedEventsOlderThan(2_000);

    await store.addEvents([scrapEvent("after-prune")]);
    expect(
      (await store.queryByType("element")).map((storedEvent) => storedEvent.id),
    ).toEqual(["after-prune"]);

    await store.clearAll();
    await store.addEvents([scrapEvent("after-clear")]);
    expect(
      (await store.queryByType("element")).map((storedEvent) => storedEvent.id),
    ).toEqual(["after-clear"]);
  });
});
