// ABOUTME: Tests saving, reading, listing, and deleting collages in local IndexedDB.
// ABOUTME: Runs against a real IndexedDB implementation, not a stubbed store.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Blob as StructuredCloneableBlob } from "node:buffer";
import {
  IDBKeyRange as fakeIDBKeyRange,
  IDBObjectStore as FakeIDBObjectStore,
  indexedDB as fakeIndexedDB,
} from "fake-indexeddb";
import type { ScrapItem } from "@movement/components/ScrapCollage";
import assert from "node:assert/strict";
import {
  changeCollageLink,
  deleteCollage,
  keepCollageLink,
  listCollages,
  loadCollage,
  onCollageLinkChanged,
  onCollageStoredElsewhere,
  saveCollage,
  saveStudioCollage,
} from "../entrypoints/scraps/collageStore";
import { isUnreadable } from "../entrypoints/scraps/collageRecord";
import type {
  CollagePiece,
  CollagePublication,
  CollageRecord,
} from "../entrypoints/scraps/collageRecord";

const DB_NAME = "scrap_collages_db";
const originalIndexedDB = globalThis.indexedDB;
const originalIDBKeyRange = globalThis.IDBKeyRange;
const originalBlob = globalThis.Blob;

function scrap(overrides: Partial<ScrapItem> = {}): ScrapItem {
  return {
    id: "scrap_1",
    key: "image:one",
    kind: "image",
    src: "https://example.test/one.png",
    naturalWidth: 100,
    naturalHeight: 80,
    pageTitle: "A page",
    domain: "example.test",
    pageUrl: "https://example.test/a",
    ts: 1_000,
    ...overrides,
  } as ScrapItem;
}

function piece(overrides: Partial<CollagePiece> = {}): CollagePiece {
  return {
    id: "piece_1",
    scrapId: "scrap_1",
    scrap: scrap(),
    x: 10,
    y: 20,
    width: 100,
    height: 80,
    rotation: 12,
    z: 0,
    crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    flipX: false,
    flipY: false,
    ...overrides,
  };
}

function record(overrides: Partial<CollageRecord> = {}): CollageRecord {
  return {
    id: "collage_1",
    title: "A collage",
    createdAt: 5_000,
    updatedAt: 6_000,
    frame: { width: 1500, height: 1000 },
    format: "postcard",
    paper: { color: "#fffdf9", grain: false },
    pieces: [piece()],
    // jsdom's Blob is invisible to Node's structuredClone, which is what
    // fake-indexeddb round-trips a stored record through.
    preview: {
      drawn: true as const,
      image: new StructuredCloneableBlob(["fake png bytes"], {
        type: "image/png",
      }) as unknown as Blob,
    },
    ...overrides,
  };
}

/** Writes a row straight to the store, bypassing the record's own shape. */
async function putRaw(row: Record<string, unknown>): Promise<void> {
  const db = await new Promise<IDBDatabase>((ok, bad) => {
    const request = fakeIndexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const opened = request.result;
      if (!opened.objectStoreNames.contains("collages")) {
        opened
          .createObjectStore("collages", { keyPath: "id" })
          .createIndex("updatedAt", "updatedAt");
      }
    };
    request.onsuccess = () => ok(request.result);
    request.onerror = () => bad(request.error);
  });
  try {
    await new Promise<void>((ok, bad) => {
      const transaction = db.transaction("collages", "readwrite");
      transaction.objectStore("collages").put(row);
      transaction.oncomplete = () => ok();
      transaction.onerror = () => bad(transaction.error);
    });
  } finally {
    db.close();
  }
}

async function deleteCollageDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = fakeIndexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("IndexedDB delete blocked"));
  });
}

beforeEach(async () => {
  (globalThis as typeof globalThis & { indexedDB: IDBFactory }).indexedDB =
    fakeIndexedDB;
  Object.defineProperty(globalThis, "IDBKeyRange", {
    value: fakeIDBKeyRange,
    configurable: true,
  });
  // A loaded preview is copied into a fresh Blob, which has to be one
  // fake-indexeddb can store again, as a browser's would be.
  globalThis.Blob = StructuredCloneableBlob as unknown as typeof Blob;
  await deleteCollageDatabase();
});

afterEach(async () => {
  await deleteCollageDatabase();
  (globalThis as typeof globalThis & { indexedDB: IDBFactory }).indexedDB =
    originalIndexedDB;
  Object.defineProperty(globalThis, "IDBKeyRange", {
    value: originalIDBKeyRange,
    configurable: true,
  });
  globalThis.Blob = originalBlob;
});

describe("collageStore", () => {
  it("reads back everything a saved collage held", async () => {
    await saveCollage(record());
    const loaded = await loadCollage("collage_1");
    expect(loaded).not.toBeNull();
    expect(loaded?.title).toBe("A collage");
    expect(loaded?.frame).toEqual({ width: 1500, height: 1000 });
    expect(loaded?.format).toBe("postcard");
    expect(loaded?.paper).toEqual({ color: "#fffdf9", grain: false });
    expect(loaded?.pieces).toHaveLength(1);
    expect(loaded?.pieces[0].rotation).toBe(12);
    expect(loaded?.pieces[0].crop).toEqual({
      x: 0.1,
      y: 0.1,
      width: 0.8,
      height: 0.8,
    });
    expect(loaded?.pieces[0].scrap.pageUrl).toBe("https://example.test/a");
    expect(
      await (loaded?.preview.drawn ? loaded.preview.image.text() : undefined),
    ).toBe("fake png bytes");
  });

  it("saves a reopened collage again, picture and all, after its row is replaced", async () => {
    await saveCollage(record());
    const reopened = await loadCollage("collage_1");
    assert(reopened);
    await saveCollage({ ...reopened, title: "First edit", updatedAt: 7_000 });
    await saveCollage({ ...reopened, title: "Second edit", updatedAt: 8_000 });
    const loaded = await loadCollage("collage_1");
    expect(loaded?.title).toBe("Second edit");
    expect(
      await (loaded?.preview.drawn ? loaded.preview.image.text() : undefined),
    ).toBe("fake png bytes");
  });

  it("reports a collage that was never saved as absent", async () => {
    expect(await loadCollage("collage_missing")).toBeNull();
  });

  it("replaces a collage saved again under the same id", async () => {
    await saveCollage(record());
    await saveCollage(
      record({ title: "Second pass", updatedAt: 9_000, pieces: [] }),
    );
    const loaded = await loadCollage("collage_1");
    expect(loaded?.title).toBe("Second pass");
    expect(loaded?.pieces).toEqual([]);
    expect(await listCollages()).toHaveLength(1);
  });

  it("lists collages most recently edited first", async () => {
    await saveCollage(record({ id: "older", updatedAt: 1_000 }));
    await saveCollage(record({ id: "newest", updatedAt: 9_000 }));
    await saveCollage(record({ id: "middle", updatedAt: 5_000 }));
    expect((await listCollages()).map((item) => item.id)).toEqual([
      "newest",
      "middle",
      "older",
    ]);
  });

  it("summarizes listed collages without their pieces", async () => {
    await saveCollage(
      record({ pieces: [piece(), piece({ id: "piece_2", z: 1 })] }),
    );
    const [entry] = await listCollages();
    assert(!isUnreadable(entry));
    expect(entry.pieceCount).toBe(2);
    expect(entry).not.toHaveProperty("pieces");
  });

  it("lists a damaged record instead of failing the whole listing", async () => {
    // One bad row must never hide the good ones or leave itself undeletable.
    await saveCollage(record({ id: "good", title: "a good one" }));
    await putRaw({
      id: "broken",
      title: "a broken one",
      updatedAt: 42,
      pieces: "not an array",
    });

    const listed = await listCollages();
    expect(listed).toHaveLength(2);
    const broken = listed.find((entry) => entry.id === "broken");
    assert(broken && isUnreadable(broken));
    expect(broken.title).toBe("a broken one");
    expect(broken.reason).toMatch(/pieces/);
    const good = listed.find((entry) => entry.id === "good");
    assert(good && !isUnreadable(good));
    expect(good.title).toBe("a good one");
  });

  it("recovers a collage saved before formats, and stores the upgrade once", async () => {
    await putRaw({
      id: "earlier",
      title: "the one he cares about",
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_900_000,
      frame: { width: 1200, height: 800 },
      pieces: [
        {
          id: "piece_1",
          scrapId: "scrap_1",
          scrap: scrap(),
          x: 100,
          y: 80,
          width: 240,
          height: 160,
          rotation: 37,
          z: 0,
          crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.4 },
        },
      ],
      preview: new StructuredCloneableBlob(["the original thumbnail"], {
        type: "image/png",
      }) as unknown as Blob,
    });

    const loaded = await loadCollage("earlier");
    expect(loaded?.format).toBe("postcard");
    expect(loaded?.frame).toEqual({ width: 1500, height: 1000 });
    expect(loaded?.paper).toEqual({ color: "#faf9f6", grain: false });
    expect(loaded?.title).toBe("the one he cares about");
    expect(loaded?.createdAt).toBe(1_700_000_000_000);
    expect(
      await (loaded?.preview.drawn ? loaded.preview.image.text() : undefined),
    ).toBe("the original thumbnail");
    expect(loaded?.pieces[0]).toMatchObject({
      x: 125,
      y: 100,
      width: 300,
      height: 200,
      rotation: 37,
      flipX: false,
      flipY: false,
      crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.4 },
    });

    // The upgrade was written back, so a later read needs no upgrading.
    const [listed] = await listCollages();
    assert(!isUnreadable(listed));
    expect(listed.paper).toEqual({ color: "#faf9f6", grain: false });

    const again = await loadCollage("earlier");
    expect(again?.updatedAt).toBe(1_700_000_900_000);
    expect(again?.pieces[0].x).toBe(125);
  });

  it("leaves a record it cannot confidently upgrade stored and reported", async () => {
    await putRaw({
      id: "odd-frame",
      title: "not a shape we know",
      updatedAt: 7,
      frame: { width: 999, height: 111 },
      pieces: [],
    });
    const [entry] = await listCollages();
    assert(isUnreadable(entry));
    expect(entry.title).toBe("not a shape we know");
    // Still there to be deleted rather than quietly rewritten.
    expect(await listCollages()).toHaveLength(1);
  });

  it("deletes a damaged record like any other", async () => {
    await putRaw({ id: "broken", title: "gone soon", updatedAt: 1 });
    await deleteCollage("broken");
    expect(await listCollages()).toEqual([]);
  });

  it("deletes one collage and leaves the rest", async () => {
    await saveCollage(record({ id: "keep" }));
    await saveCollage(record({ id: "drop" }));
    await deleteCollage("drop");
    expect((await listCollages()).map((item) => item.id)).toEqual(["keep"]);
    expect(await loadCollage("drop")).toBeNull();
  });

  it("fails a save the browser could not write to disk", async () => {
    const put = FakeIDBObjectStore.prototype.put;
    // A full disk fails the transaction after the request itself succeeded.
    const spy = vi
      .spyOn(FakeIDBObjectStore.prototype, "put")
      .mockImplementationOnce(function (this: IDBObjectStore, value: unknown) {
        const request = put.call(this as never, value as never) as IDBRequest;
        request.addEventListener("success", () => this.transaction.abort());
        return request as never;
      } as never);
    await expect(saveCollage(record({ id: "unsaved" }))).rejects.toThrow();
    spy.mockRestore();
    expect(await loadCollage("unsaved")).toBeNull();
  });

  it("returns an empty list when nothing has been saved", async () => {
    expect(await listCollages()).toEqual([]);
  });
});

describe("a link that changes while no studio holds it", () => {
  const link = (id: string): CollagePublication => ({
    id,
    deleteToken: `token-${id}`,
    sharedAt: 7_000,
    url: `https://viewer.test/${id}`,
  });

  it("keeps a late share through the next save of a studio that never heard of it", async () => {
    await saveCollage(record());
    expect(await keepCollageLink("collage_1", link("one"))).toBe(true);

    const kept = await saveStudioCollage(record({ title: "edited" }), null);

    expect(kept).toEqual(link("one"));
    const loaded = await loadCollage("collage_1");
    expect(loaded?.title).toBe("edited");
    expect(loaded?.publication).toEqual(link("one"));
  });

  it("does not bring back a link the studio took down", async () => {
    await saveCollage(record({ publication: link("one") }));
    const kept = await saveStudioCollage(record(), "one");
    expect(kept).toBeUndefined();
    expect((await loadCollage("collage_1"))?.publication).toBeUndefined();
  });

  it("says a late share was not kept when its collage is gone or has another link", async () => {
    expect(await keepCollageLink("collage_1", link("one"))).toBe(false);
    expect(await loadCollage("collage_1")).toBeNull();

    await saveCollage(record({ publication: link("one") }));
    expect(await keepCollageLink("collage_1", link("two"))).toBe(false);
    expect((await loadCollage("collage_1"))?.publication).toEqual(link("one"));
  });

  it("changes or drops only the link it was asked about, and says so", async () => {
    await saveCollage(record({ publication: link("one") }));
    const heard: unknown[] = [];
    const stop = onCollageLinkChanged((id, next) => heard.push([id, next]));

    await changeCollageLink("collage_1", "two", undefined);
    expect((await loadCollage("collage_1"))?.publication).toEqual(link("one"));

    const updated = { ...link("one"), contentKey: "new" };
    await changeCollageLink("collage_1", "one", updated);
    expect((await loadCollage("collage_1"))?.publication).toEqual(updated);

    await changeCollageLink("collage_1", "one", undefined);
    expect((await loadCollage("collage_1"))?.publication).toBeUndefined();

    stop();
    expect(heard).toEqual([
      ["collage_1", updated],
      ["collage_1", undefined],
    ]);
  });
});

describe("a collage open in two tabs", () => {
  const CHANNEL = "wwo-scrap-collages";
  const heardWithin = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("hears another tab store it, and not its own saves", async () => {
    const heard: string[] = [];
    const stop = onCollageStoredElsewhere((id) => heard.push(id));
    const otherTab = new BroadcastChannel(CHANNEL);

    await saveCollage(record());
    await heardWithin();
    expect(heard).toEqual([]);

    otherTab.postMessage("collage_1");
    await heardWithin();
    expect(heard).toEqual(["collage_1"]);

    stop();
    otherTab.postMessage("collage_1");
    await heardWithin();
    expect(heard).toEqual(["collage_1"]);
    otherTab.close();
  });

  it("tells other tabs when a collage is deleted", async () => {
    await saveCollage(record());
    const told: unknown[] = [];
    const otherTab = new BroadcastChannel(CHANNEL);
    otherTab.onmessage = (event: MessageEvent) => told.push(event.data);

    await deleteCollage("collage_1");
    await heardWithin();

    expect(told).toEqual(["collage_1"]);
    expect(await loadCollage("collage_1")).toBeNull();
    otherTab.close();
  });

  it("tells other tabs about every way a collage is stored", async () => {
    const told: unknown[] = [];
    const otherTab = new BroadcastChannel(CHANNEL);
    otherTab.onmessage = (event: MessageEvent) => told.push(event.data);

    await saveCollage(record());
    await saveStudioCollage(record({ title: "edited" }), null);
    await keepCollageLink("collage_1", {
      id: "one",
      deleteToken: "token",
      sharedAt: 7_000,
      url: "https://viewer.test/one",
    });
    await heardWithin();

    expect(told).toEqual(["collage_1", "collage_1", "collage_1"]);
    otherTab.close();
  });
});
