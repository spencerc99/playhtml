// ABOUTME: Runs the real event store on synthetic history in an isolated Chromium origin.
// ABOUTME: Measures repeated batches, aggregation, history and bounded upload queue reads.
import { LocalEventStore } from "../src/storage/LocalEventStore";
import type { CollectionEvent } from "../src/collectors/types";

const start = Date.UTC(2026, 1, 1);
const interval = 60_000;
function batch(offset: number, size: number): CollectionEvent[] {
  return Array.from({ length: size }, (_, index) => {
    const i = offset + index;
    const phase = i % 25;
    const navigation = phase === 0 || phase === 24;
    return {
      id: "bench-" + String(i).padStart(6, "0"),
      ts: start + i * interval,
      type: navigation ? "navigation" : "cursor",
      data: navigation
        ? { event: phase === 0 ? "focus" : "blur" }
        : { event: "move", x: phase / 25, y: 0.4 },
      meta: {
        pid: "bench",
        sid: "session",
        tz: "America/Los_Angeles",
        url: "https://example.com/page/" + Math.floor(i / 25),
        vw: 1280,
        vh: 900,
      },
    };
  });
}

async function median(run: () => Promise<void>) {
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const before = performance.now();
    await run();
    times.push(performance.now() - before);
  }
  return times.sort((a, b) => a - b)[2];
}

// Queue and history reads only use the events store. For the large backlogs,
// skip live ingestion's per-row duplicate checks and secondary lookup store.
// All timed writes above and below still go through LocalEventStore.addEvents.
async function seedBacklog(
  store: LocalEventStore,
  offset: number,
  count: number,
) {
  const db = (store as unknown as { db: IDBDatabase }).db;
  const rows = batch(offset, count);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("events", "readwrite", { durability: "relaxed" });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    const events = tx.objectStore("events");
    for (const row of rows) {
      events.add({
        ...row,
        domain: "example.com",
        normalizedUrl: row.meta.url,
        uploaded: false,
        uploadState: "pending",
      });
    }
  });
}

async function benchmark(sizes = [1000, 10000, 100000]) {
  const results: Record<string, number> = {};
  const store = new LocalEventStore();
  if ((await store.getPendingEvents(1)).length)
    throw new Error("Expected an empty database");

  let offset = 0;
  async function ingest(count: number) {
    const inserted = await store.addEvents(batch(offset, count));
    if (inserted.length !== count)
      throw new Error("Lost events during ingestion");
    offset += count;
  }
  // Keep instrumentation outside timed samples. These patches live only in
  // the synthetic benchmark page, never in the extension or a user's tab.
  const stringify = JSON.stringify;
  let serializations = 0;
  JSON.stringify = function (value: any, ...args: any[]) {
    if (value?.meta?.pid === "bench") serializations++;
    return stringify(value, ...args);
  } as typeof JSON.stringify;
  try {
    await ingest(25);
  } finally {
    JSON.stringify = stringify;
  }
  results.serializations = serializations;

  for (const count of [5, 25]) {
    results["batch_" + count] = await median(async () => {
      for (let i = 0; i < 5; i++) await ingest(count);
    });
  }

  // Count the initial index request and cursor continuations, including the
  // final advance. Counting only openCursor hides row-at-a-time reads.
  for (const size of sizes) {
    console.debug("Preparing queue of", size);
    while (offset < size) {
      const count = Math.min(1000, size - offset);
      if (size === 1000) await store.addEvents(batch(offset, count));
      else await seedBacklog(store, offset, count);
      offset += count;
    }
    console.debug("Reading queue of", size);
    const read = async () => {
      const pending = await store.getPendingEvents(500);
      if (pending.length !== 500 || pending[499].id !== "bench-000499") {
        throw new Error("Unexpected upload queue result");
      }
    };
    results["pending_" + size] = await median(read);
    if (size === 1000) {
      let requests = 0;
      const restore: (() => void)[] = [];
      try {
        for (const [proto, method] of [
          [IDBIndex.prototype, "openCursor"],
          [IDBIndex.prototype, "getAll"],
          [IDBCursor.prototype, "continue"],
          [IDBObjectStore.prototype, "get"],
        ] as const) {
          const target = proto as any;
          const original = target[method];
          restore.push(() => {
            target[method] = original;
          });
          target[method] = function (...args: unknown[]) {
            requests++;
            return original.apply(this, args);
          };
        }
        await read();
      } finally {
        for (const reset of restore) reset();
      }
      results.pending_requests = requests;
      // Measure early and late batches on the same live store. The browser
      // runner samples retained heap between phases, outside the timers.
      console.debug("Sampling sustained ingestion");
      const sample = (globalThis as any).sampleStorageHeap;
      if (sample) results.heap_start = await sample();
      for (const phase of ["first", "last"]) {
        results["sustained_" + phase] = await median(async () => {
          for (let i = 0; i < 20; i++) await ingest(5);
        });
      }
      if (sample) results.heap_end = await sample();
    }
  }
  if (offset >= 1440) {
    console.debug("Reading one day of history");
    results.history = await median(async () => {
      const events = await store.getAllEvents({
        startTs: start + (offset - 1440) * interval,
        endTs: start + (offset - 1) * interval,
      });
      if (events.length !== 1440) throw new Error("Incomplete history");
    });
  }

  // Isolate daily aggregation from IndexedDB latency.
  const events = batch(0, 2000);
  results.aggregate = await median(async () => {
    const stats: any = {};
    (LocalEventStore as any).applyEventsToMilestoneActivity(stats, events);
    if (!stats.milestoneActivity?.cursorDistancePx)
      throw new Error("Missing activity");
  });
  return results;
}

Object.assign(globalThis, { benchmarkStorage: benchmark });
