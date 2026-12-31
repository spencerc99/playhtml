// ABOUTME: Tests the pass that names which stored copies show the same picture, and what deleting one leaves behind.
// ABOUTME: Runs against a real IndexedDB implementation, with only the drawing of images stood in for.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Blob as StructuredCloneableBlob } from "node:buffer";
import {
  IDBKeyRange as fakeIDBKeyRange,
  indexedDB as fakeIndexedDB,
} from "fake-indexeddb";
import { PictureMatcher } from "../storage/PictureMatcher";
import { lookFromPixels, LOOK_RASTER_EDGE } from "../storage/pictureLook";
import {
  closeImageCopies,
  dropImageSources,
  listCopiesToLookAt,
  listEvictedSources,
  listLooks,
  readPictures,
  storeImageCopy,
  trimImageCopies,
} from "../storage/ScrapImageCopies";

const originalIndexedDB = globalThis.indexedDB;
const originalIDBKeyRange = globalThis.IDBKeyRange;

/** Stands in for decoding: a blob's size names the picture it shows. */
const lookAt = vi.fn(async (image: Blob) => {
  if (image.size === 1) throw new Error("not an image");
  const pixels = new Uint8ClampedArray(LOOK_RASTER_EDGE ** 2 * 4);
  for (let index = 0; index < LOOK_RASTER_EDGE ** 2; index++) {
    const x = index % LOOK_RASTER_EDGE;
    const y = Math.floor(index / LOOK_RASTER_EDGE);
    const tone =
      127 + 120 * Math.sin((x * image.size) / 60) * Math.cos(y / image.size);
    pixels.set([tone, tone, tone, 255], index * 4);
  }
  return lookFromPixels(pixels, 1.5);
});

const src = (name: string) => `https://images.test/${name}`;

async function store(name: string, shows: number): Promise<void> {
  await storeImageCopy({
    src: src(name),
    hash: name,
    blob: new StructuredCloneableBlob([new Uint8Array(shows)], {
      type: "image/webp",
    }) as unknown as Blob,
    form: "reduced",
    mimeType: "image/webp",
  });
}

beforeEach(() => {
  globalThis.indexedDB = fakeIndexedDB;
  globalThis.IDBKeyRange = fakeIDBKeyRange;
  lookAt.mockClear();
  let now = 1_000;
  vi.spyOn(Date, "now").mockImplementation(() => (now += 1_000));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await closeImageCopies();
  await new Promise<void>((resolve, reject) => {
    const request = fakeIndexedDB.deleteDatabase("scrap_image_copies_db");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  globalThis.indexedDB = originalIndexedDB;
  globalThis.IDBKeyRange = originalIDBKeyRange;
});

describe("PictureMatcher", () => {
  it("names copies of one picture after the first, and leaves others alone", async () => {
    await store("thumbnail", 10);
    await store("other", 17);
    await store("original", 10);
    const matcher = new PictureMatcher(lookAt);
    expect(await matcher.run()).toBe(true);

    const lookup = await readPictures();
    expect(lookup({ src: src("thumbnail") })?.picture).toBe("thumbnail");
    expect(lookup({ src: src("original") })?.picture).toBe("thumbnail");
    expect(lookup({ src: src("other") })?.picture).toBe("other");
  });

  it("matches a picture collected after the background restarted", async () => {
    await store("thumbnail", 10);
    expect(await new PictureMatcher(lookAt).run()).toBe(false);
    await store("original", 10);
    expect(await new PictureMatcher(lookAt).run()).toBe(true);
    expect(lookAt).toHaveBeenCalledTimes(2);
  });

  it("looks at pictures stored while a pass is running", async () => {
    await store("thumbnail", 10);
    const matcher = new PictureMatcher(lookAt);
    const pass = matcher.run();
    await store("original", 10);
    void matcher.run();
    expect(await pass).toBe(true);
    expect(await listCopiesToLookAt()).toEqual([]);
  });

  it("tries a picture it cannot read once, and still handles the rest", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await store("broken", 1);
    await store("fine", 10);
    const matcher = new PictureMatcher(lookAt);
    await matcher.run();
    await matcher.run();
    expect(lookAt).toHaveBeenCalledTimes(2);
    const lookup = await readPictures();
    expect(lookup({ src: src("broken") })).toBeUndefined();
    expect(lookup({ src: src("fine") })?.picture).toBe("fine");
  });

  it("forgets the look of a deleted picture and stops matching against it", async () => {
    await store("deleted", 10);
    const matcher = new PictureMatcher(lookAt);
    await matcher.run();
    await dropImageSources([src("deleted")]);
    expect(await listLooks()).toEqual([]);

    await store("later", 10);
    expect(await matcher.run()).toBe(false);
    expect((await readPictures())({ src: src("later") })?.picture).toBe(
      "later",
    );
  });

  it("still knows the picture of copies let go to save space", async () => {
    await store("thumbnail", 10);
    await store("original", 10);
    await new PictureMatcher(lookAt).run();
    await trimImageCopies(1);
    expect((await listLooks()).every((row) => !row.tiles)).toBe(true);

    const lookup = await readPictures();
    expect(lookup({ src: src("thumbnail") })?.picture).toBe("thumbnail");
    expect(lookup({ src: "gone", contentHash: "original" })?.picture).toBe(
      "thumbnail",
    );

    // Met again, it rejoins its picture though nothing is left to match it to.
    await store("original", 10);
    await new PictureMatcher(lookAt).run();
    expect((await readPictures())({ src: src("original") })?.picture).toBe(
      "thumbnail",
    );

    await dropImageSources([src("thumbnail"), src("original")]);
    expect(await listLooks()).toEqual([]);
    expect(await listEvictedSources()).toEqual([]);
  });

  it("goes by the fingerprint when an address has served two pictures", async () => {
    await store("first", 10);
    await new PictureMatcher(lookAt).run();
    const lookup = await readPictures();
    expect(lookup({ src: src("first"), contentHash: "first" })?.picture).toBe(
      "first",
    );
    expect(
      lookup({ src: src("first"), contentHash: "replaced" }),
    ).toBeUndefined();
  });
});
