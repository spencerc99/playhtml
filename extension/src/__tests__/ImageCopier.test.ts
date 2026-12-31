// ABOUTME: Tests the background picture copier: dropping deleted scraps' pictures and picking up after a stop.
// ABOUTME: Runs against a real IndexedDB implementation, with only the image download stood in for.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Blob as StructuredCloneableBlob } from "node:buffer";
import {
  IDBKeyRange as fakeIDBKeyRange,
  indexedDB as fakeIndexedDB,
} from "fake-indexeddb";
import type { CollectionEvent } from "../collectors/types";
import { saveCollage } from "../entrypoints/scraps/collageStore";
import type { LocalEventStore } from "../storage/LocalEventStore";
import { ImageCopier } from "../storage/ImageCopier";
import { ImageCopyError, makeImageCopy } from "../storage/imageCopyMaking";
import {
  closeImageCopies,
  listDeletedSources,
  listImageSources,
  listWaitingSources,
  pinCollageSources,
  readImageCopy,
  RETRY_DELAYS_MS,
  settleWaitingSources,
  storeImageCopy,
  takeDueRetries,
  unpinCollage,
} from "../storage/ScrapImageCopies";

vi.mock("../storage/imageCopyMaking", async (importActual) => ({
  ...(await importActual<typeof import("../storage/imageCopyMaking")>()),
  makeImageCopy: vi.fn(),
}));
vi.mock("../storage/ScrapImageCopies", async (importActual) => {
  const actual =
    await importActual<typeof import("../storage/ScrapImageCopies")>();
  return {
    ...actual,
    settleWaitingSources: vi.fn(actual.settleWaitingSources),
  };
});

const originalIndexedDB = globalThis.indexedDB;
const originalIDBKeyRange = globalThis.IDBKeyRange;

function copyOf(src: string, hash = src) {
  return {
    src,
    hash,
    blob: new StructuredCloneableBlob([new Uint8Array(10)], {
      type: "image/webp",
    }) as unknown as Blob,
    form: "reduced" as const,
    mimeType: "image/webp",
  };
}

function scrap(src: string): CollectionEvent {
  return {
    id: src,
    type: "element",
    ts: 1,
    data: { kind: "image", src },
  } as unknown as CollectionEvent;
}

/** The image URLs that stored scraps point at, standing in for the event store. */
const held = new Set<string>();
const store = {
  imageSrcsInUse: async (srcs: readonly string[]) =>
    new Set(srcs.filter((src) => held.has(src))),
  queryByType: async () => [],
} as unknown as LocalEventStore;

const copied = async () =>
  (await listImageSources()).map((row) => row.src).sort();

beforeEach(() => {
  globalThis.indexedDB = fakeIndexedDB;
  globalThis.IDBKeyRange = fakeIDBKeyRange;
  held.clear();
  vi.mocked(makeImageCopy).mockImplementation(async (src) => copyOf(src));
});

afterEach(async () => {
  await closeImageCopies();
  for (const name of ["scrap_image_copies_db", "scrap_collages_db"]) {
    await new Promise<void>((resolve, reject) => {
      const request = fakeIndexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }
  globalThis.indexedDB = originalIndexedDB;
  globalThis.IDBKeyRange = originalIDBKeyRange;
});

describe("ImageCopier deletions", () => {
  it("drops a deleted scrap's picture, keeping bytes another scrap shares", async () => {
    await storeImageCopy(copyOf("https://a.test/gone.png"));
    await storeImageCopy(copyOf("https://a.test/twin.png", "shared"));
    await storeImageCopy(copyOf("https://b.test/twin.png", "shared"));
    held.add("https://b.test/twin.png");

    await new ImageCopier(store).forgetDeleted([
      "https://a.test/gone.png",
      "https://a.test/twin.png",
    ]);

    await vi.waitFor(async () =>
      expect(await copied()).toEqual(["https://b.test/twin.png"]),
    );
    expect(await readImageCopy("https://a.test/gone.png")).toBeUndefined();
    expect(await readImageCopy("shared")).toBeDefined();
    await vi.waitFor(async () =>
      expect(await listDeletedSources()).toEqual([]),
    );
  });

  it("keeps a picture a collage holds until that collage is deleted", async () => {
    const src = "https://a.test/pinned.png";
    await storeImageCopy(copyOf(src));
    await pinCollageSources("collage", [src]);
    const copier = new ImageCopier(store);

    await copier.forgetDeleted([src]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await copied()).toEqual([src]);

    await unpinCollage("collage");
    copier.finishDeletions();
    await vi.waitFor(async () => expect(await copied()).toEqual([]));
  });

  it("drops nothing while a collage cannot say which pictures it holds", async () => {
    const src = "https://a.test/maybe-held.png";
    await storeImageCopy(copyOf(src));
    await saveCollage({ id: "damaged" } as never);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await new ImageCopier(store).forgetDeleted([src]);

    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(await copied()).toEqual([src]);
    expect(await listDeletedSources()).toEqual([src]);
    warn.mockRestore();
  });

  it("does not keep a picture whose scrap was deleted while it downloaded", async () => {
    const src = "https://a.test/slow.png";
    held.add(src);
    let finish!: () => void;
    vi.mocked(makeImageCopy).mockImplementation(
      (url) =>
        new Promise((resolve) => {
          finish = () => resolve(copyOf(url));
        }),
    );
    const copier = new ImageCopier(store);
    copier.noteCollected([scrap(src)]);
    await vi.waitFor(() => expect(finish).toBeDefined());

    held.delete(src);
    await copier.forgetDeleted([src]);
    finish();

    await vi.waitFor(async () =>
      expect(await listDeletedSources()).toEqual([]),
    );
    expect(await copied()).toEqual([]);
  });

  it("finishes a deletion the browser stopped partway through", async () => {
    const src = "https://a.test/left.png";
    await storeImageCopy(copyOf(src));
    const { noteDeletedSources } = await import("../storage/ScrapImageCopies");
    await noteDeletedSources([src]);

    await new ImageCopier(store).dropLeftovers();

    await vi.waitFor(async () => expect(await copied()).toEqual([]));
  });

  it("clears old copies no scrap uses once, sparing recent ones", async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now - 3 * 86_400_000);
    await storeImageCopy(copyOf("https://a.test/old-deleted.png"));
    await storeImageCopy(copyOf("https://a.test/old-kept.png"));
    clock.mockReturnValue(now);
    await storeImageCopy(copyOf("https://a.test/just-imported.png"));
    held.add("https://a.test/old-kept.png");

    await new ImageCopier(store).dropLeftovers();

    await vi.waitFor(async () =>
      expect(await copied()).toEqual([
        "https://a.test/just-imported.png",
        "https://a.test/old-kept.png",
      ]),
    );
    clock.mockRestore();
  });
});

describe("ImageCopier picking up after a stop", () => {
  it("copies pictures the browser stopped the background before copying", async () => {
    const src = "https://a.test/interrupted.png";
    held.add(src);
    vi.mocked(makeImageCopy).mockImplementation(() => new Promise(() => {}));
    const stopped = new ImageCopier(store);
    await stopped.expect([scrap(src)]);
    stopped.noteCollected([scrap(src)]);
    await vi.waitFor(() => expect(makeImageCopy).toHaveBeenCalled());

    vi.mocked(makeImageCopy).mockImplementation(async (url) => copyOf(url));
    await new ImageCopier(store).resumeWaiting();

    await vi.waitFor(async () => expect(await copied()).toEqual([src]));
    expect(await listWaitingSources()).toEqual([]);
  });

  it("stops waiting on a picture once it was tried, copied or not", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    const events = [
      scrap("https://a.test/fine.png"),
      scrap("https://a.test/refused.png"),
    ];
    for (const event of events) held.add(event.id);
    vi.mocked(makeImageCopy).mockImplementation(async (url) => {
      if (url.includes("refused")) throw new Error("403");
      return copyOf(url);
    });
    const copier = new ImageCopier(store);
    await copier.expect(events);
    expect(await listWaitingSources()).toHaveLength(2);
    copier.noteCollected(events);

    await vi.waitFor(async () =>
      expect(await listWaitingSources()).toEqual([]),
    );
    expect(await copied()).toEqual(["https://a.test/fine.png"]);
    quiet.mockRestore();
  });

  describe("when a download fails", () => {
    const src = "https://a.test/flaky.png";
    const start = Date.UTC(2026, 11, 31);
    /** Waiting moves the faked clock on a little, so due times are passed with room. */
    const SLACK_MS = 60_000;
    let quiet: { mockRestore: () => void };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: start });
      quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.mocked(makeImageCopy).mockReset();
      held.add(src);
    });
    afterEach(() => {
      quiet.mockRestore();
      vi.useRealTimers();
    });

    /** Waits until the copier has made this many tries and written down the last. */
    const tried = async (times: number) => {
      await vi.waitFor(() =>
        expect(makeImageCopy).toHaveBeenCalledTimes(times),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const refuse = () =>
      vi.mocked(makeImageCopy).mockImplementation(async (url) => {
        throw new ImageCopyError(url, "fetch returned 503");
      });

    it("tries again later and keeps the picture once it loads", async () => {
      refuse();
      new ImageCopier(store).noteCollected([scrap(src)]);
      await tried(1);

      // A fresh copier, as after the browser stopped the background.
      const later = new ImageCopier(store);
      await later.resumeWaiting();
      await tried(1);

      vi.setSystemTime(start + RETRY_DELAYS_MS[0] + SLACK_MS);
      vi.mocked(makeImageCopy).mockImplementation(async (url) => copyOf(url));
      await later.resumeWaiting();
      await vi.waitFor(async () => expect(await copied()).toEqual([src]));
      await vi.waitFor(async () =>
        expect(await takeDueRetries(10, Infinity)).toEqual([]),
      );
    });

    it("keeps the picture as its page shows it, when the page still can", async () => {
      const drawn = { bytes: new Uint8Array([1]), mimeType: "image/webp" };
      vi.mocked(makeImageCopy).mockImplementation(async (url, bytes) => {
        if (!bytes) throw new ImageCopyError(url, "fetch returned 403");
        return copyOf(url);
      });
      new ImageCopier(store, async () => drawn).noteCollected([scrap(src)]);
      await tried(2);
      expect(makeImageCopy).toHaveBeenLastCalledWith(src, drawn);
      expect(await copied()).toEqual([src]);
      expect(await takeDueRetries(10, Infinity)).toEqual([]);
    });

    it("gives up after its last try", async () => {
      refuse();
      const copier = new ImageCopier(store);
      copier.noteCollected([scrap(src)]);
      let now = start;
      for (let index = 0; index < RETRY_DELAYS_MS.length; index += 1) {
        await tried(index + 1);
        now += RETRY_DELAYS_MS[index] + SLACK_MS;
        vi.setSystemTime(now);
        await copier.resumeWaiting();
      }
      await tried(RETRY_DELAYS_MS.length + 1);
      expect(await takeDueRetries(10, Infinity)).toEqual([]);
    });

    it("does not try again for a deleted scrap or a picture that can never be kept", async () => {
      const huge = "https://a.test/huge.png";
      held.add(huge);
      vi.mocked(makeImageCopy).mockImplementation(async (url) => {
        throw new ImageCopyError(url, "no", url === huge);
      });
      const copier = new ImageCopier(store);
      copier.noteCollected([scrap(src), scrap(huge)]);
      await tried(2);
      held.delete(src);
      vi.setSystemTime(start + RETRY_DELAYS_MS[0] + SLACK_MS);
      await copier.resumeWaiting();
      await tried(2);
      expect(await takeDueRetries(10, Infinity)).toEqual([]);
    });
  });

  it("keeps waiting on pictures the queue has no room for", async () => {
    vi.mocked(makeImageCopy).mockImplementation(() => new Promise(() => {}));
    const left = ["https://a.test/left-1.png", "https://a.test/left-2.png"];
    await new ImageCopier(store).expect(left.map((src) => scrap(src)));

    // The first is being copied, so 499 of the 500 places are taken.
    const busy = new ImageCopier(store);
    busy.noteCollected(
      Array.from({ length: 500 }, (_, i) =>
        scrap(`https://a.test/new-${i}.png`),
      ),
    );
    await busy.resumeWaiting();
    expect(await listWaitingSources()).toEqual([left[1]]);

    await busy.resumeWaiting();
    expect(await listWaitingSources()).toEqual([left[1]]);
  });

  it("puts back pictures whose places new scraps took meanwhile", async () => {
    vi.mocked(makeImageCopy).mockImplementation(() => new Promise(() => {}));
    const src = "https://a.test/overtaken.png";
    await new ImageCopier(store).expect([scrap(src)]);

    // The new scraps arrive once the picture is chosen but not yet queued:
    // one is being copied and the rest take all 500 places.
    const busy = new ImageCopier(store);
    vi.mocked(settleWaitingSources).mockImplementationOnce(async (srcs) => {
      const { settleWaitingSources: settle } = await vi.importActual<
        typeof import("../storage/ScrapImageCopies")
      >("../storage/ScrapImageCopies");
      await settle(srcs);
      const arrive = (i: number) => scrap(`https://a.test/new-${i}.png`);
      busy.noteCollected([arrive(0)]);
      busy.noteCollected(Array.from({ length: 500 }, (_, i) => arrive(i + 1)));
      expect(await listWaitingSources()).toEqual([]);
    });
    await busy.resumeWaiting();

    expect(await listWaitingSources()).toEqual([src]);
  });

  it("leaves alone pictures this run is still getting to", async () => {
    const src = "https://a.test/being-fingerprinted.png";
    held.add(src);
    const copier = new ImageCopier(store);
    await copier.expect([scrap(src)]);
    vi.mocked(makeImageCopy).mockClear();

    await copier.resumeWaiting();

    expect(makeImageCopy).not.toHaveBeenCalled();
    expect(await listWaitingSources()).toEqual([src]);
  });
});
