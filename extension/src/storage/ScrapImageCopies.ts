// ABOUTME: Local IndexedDB copies of scrap images, so scraps and collages outlive their source URLs.
// ABOUTME: Holds copies by content hash, maps sources to them, records collage pins, and trims to a budget.

import {
  IMAGE_COPY_BUDGET_BYTES,
  copiesToEvict,
  pinnedSources,
  type CollagePin,
  type CopyForm,
  type StoredCopySummary,
} from "./imageCopyPolicy";
import type { PictureLook } from "./pictureLook";
import type { CopyLook, CopyLookup } from "./samePictures";

const DB_NAME = "scrap_image_copies_db";
const DB_VERSION = 3;

/** Copy metadata by content hash; small, so budget checks never touch image bytes. */
const COPIES = "copies";
/** Image bytes by content hash. */
const BLOBS = "blobs";
/** Disposable gallery previews, kept separately from full-quality image bytes. */
const PREVIEWS = "previews";
/** Which copy each image URL resolves to. */
const SOURCES = "sources";
/** The image URLs each saved collage holds pieces of. */
const PINS = "pins";
/** Small bookkeeping values, such as whether the backfill has finished. */
const META = "meta";

/** Which picture each copy shows, by content hash; copies that look the same share one. */
const LOOKS = "looks";
const LOOKS_BY_EVICTED_SRC = "evictedSrcs";
/** The larger half of each description, read only for pairs that might match. */
const LOOK_DETAILS = "look_details";

const SOURCES_BY_HASH = "hash";

export interface ImageCopy extends StoredCopySummary {
  form: CopyForm;
  mimeType: string;
  width?: number;
  height?: number;
  previewByteLength?: number;
}

export interface SourceRow {
  src: string;
  hash: string;
}

interface BlobRow {
  hash: string;
  blob: Blob;
}

interface MetaRow {
  key: string;
  value: unknown;
}

let opening: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(COPIES)) {
        db.createObjectStore(COPIES, { keyPath: "hash" });
      }
      if (!db.objectStoreNames.contains(BLOBS)) {
        db.createObjectStore(BLOBS, { keyPath: "hash" });
      }
      if (!db.objectStoreNames.contains(PREVIEWS)) {
        db.createObjectStore(PREVIEWS, { keyPath: "hash" });
      }
      if (!db.objectStoreNames.contains(SOURCES)) {
        const sources = db.createObjectStore(SOURCES, { keyPath: "src" });
        sources.createIndex(SOURCES_BY_HASH, "hash");
      }
      if (!db.objectStoreNames.contains(PINS)) {
        db.createObjectStore(PINS, { keyPath: "collageId" });
      }
      if (!db.objectStoreNames.contains(LOOKS)) {
        const looks = db.createObjectStore(LOOKS, { keyPath: "hash" });
        looks.createIndex(LOOKS_BY_EVICTED_SRC, "evictedSrcs", {
          multiEntry: true,
        });
      }
      if (!db.objectStoreNames.contains(LOOK_DETAILS)) {
        db.createObjectStore(LOOK_DETAILS, { keyPath: "hash" });
      }
      if (!db.objectStoreNames.contains(META)) {
        db.createObjectStore(META, { keyPath: "key" });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another context upgrading the schema needs this connection out of the way.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      // The browser closes the database itself after a storage failure such as a
      // full disk; the next use opens it again.
      db.onclose = () => {
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      opening = null;
      reject(
        request.error ?? new Error("Could not open the image copy database"),
      );
    };
  });
  return opening;
}

/** Forgets the open connection, so a test can delete the database between cases. */
export async function closeImageCopies(): Promise<void> {
  const pending = opening;
  opening = null;
  if (pending) (await pending.catch(() => null))?.close();
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Image copy request failed"));
  });
}

async function transact<T>(
  stores: string[],
  mode: IDBTransactionMode,
  run: (transaction: IDBTransaction) => Promise<T>,
): Promise<T> {
  const db = await openDatabase();
  const transaction = db.transaction(stores, mode);
  const done = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("Image copy transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Image copy transaction aborted"));
  });
  let result: T;
  try {
    result = await run(transaction);
  } catch (error) {
    done.catch(() => {});
    try {
      transaction.abort();
    } catch {
      // The transaction already finished on its own.
    }
    throw error;
  }
  await done;
  return result;
}

/** Whether a copy is already held for this URL. */
export async function hasImageCopy(src: string): Promise<boolean> {
  return transact([SOURCES], "readonly", async (transaction) => {
    const key = await requestResult(
      transaction.objectStore(SOURCES).getKey(src),
    );
    return key !== undefined;
  });
}

/** The stored image bytes for each URL that has a copy. */
export async function readImageCopies(
  srcs: readonly string[],
): Promise<Map<string, Blob>> {
  const unique = [...new Set(srcs)];
  return transact([SOURCES, BLOBS], "readonly", async (transaction) => {
    const sources = transaction.objectStore(SOURCES);
    const blobs = transaction.objectStore(BLOBS);
    const found = new Map<string, Blob>();
    await Promise.all(
      unique.map(async (src) => {
        const source = (await requestResult(sources.get(src))) as
          | SourceRow
          | undefined;
        if (!source) return;
        const row = (await requestResult(blobs.get(source.hash))) as
          | BlobRow
          | undefined;
        if (row) found.set(src, row.blob);
      }),
    );
    return found;
  });
}

export interface NewImageCopy {
  src: string;
  hash: string;
  blob: Blob;
  form: CopyForm;
  mimeType: string;
  width?: number;
  height?: number;
  preview?: Blob;
}

function newCopyRecord(copy: Omit<NewImageCopy, "src">): ImageCopy {
  return {
    hash: copy.hash,
    byteLength: copy.blob.size,
    storedAt: Date.now(),
    form: copy.form,
    mimeType: copy.mimeType,
    ...(copy.width !== undefined ? { width: copy.width } : {}),
    ...(copy.height !== undefined ? { height: copy.height } : {}),
  };
}

/**
 * Stores a copy and points its URL at it. When the same image is already held,
 * only the URL is recorded, so identical images from different URLs share one
 * copy. Returns whether new bytes were written.
 */
export async function storeImageCopy(copy: NewImageCopy): Promise<boolean> {
  return transact(
    [COPIES, BLOBS, SOURCES, PREVIEWS],
    "readwrite",
    async (transaction) => {
      const copies = transaction.objectStore(COPIES);
      const held = await requestResult(copies.getKey(copy.hash));
      if (held === undefined) {
        copies.put(newCopyRecord(copy));
        transaction
          .objectStore(BLOBS)
          .put({ hash: copy.hash, blob: copy.blob } satisfies BlobRow);
      }
      transaction
        .objectStore(SOURCES)
        .put({ src: copy.src, hash: copy.hash } satisfies SourceRow);
      if (copy.preview) {
        transaction
          .objectStore(PREVIEWS)
          .put({ hash: copy.hash, blob: copy.preview } satisfies BlobRow);
        const metadata = (await requestResult(
          copies.get(copy.hash),
        )) as ImageCopy;
        copies.put({ ...metadata, previewByteLength: copy.preview.size });
      }
      return held === undefined;
    },
  );
}

/** One image under every URL it was saved from. */
export type ImageCopyWithSources = Omit<NewImageCopy, "src" | "preview"> & {
  srcs: readonly string[];
};

/**
 * Stores many copies in one transaction, for an import, by the same rules as
 * `storeImageCopy`. Returns how many wrote new bytes.
 */
export async function storeImageCopies(
  images: readonly ImageCopyWithSources[],
): Promise<number> {
  return transact(
    [COPIES, BLOBS, SOURCES],
    "readwrite",
    async (transaction) => {
      const copies = transaction.objectStore(COPIES);
      const blobs = transaction.objectStore(BLOBS);
      const sources = transaction.objectStore(SOURCES);
      const written = new Set<string>();
      await Promise.all(
        images.map(async (image) => {
          if (image.srcs.length === 0) return;
          const held = await requestResult(copies.getKey(image.hash));
          if (held === undefined && !written.has(image.hash)) {
            written.add(image.hash);
            copies.put(newCopyRecord(image));
            blobs.put({
              hash: image.hash,
              blob: image.blob,
            } satisfies BlobRow);
          }
          for (const src of image.srcs)
            sources.put({ src, hash: image.hash } satisfies SourceRow);
        }),
      );
      return written.size;
    },
  );
}

/** Reads gallery previews and the originals needed to derive any missing ones. */
export async function readImagePreviewInputs(srcs: readonly string[]): Promise<
  Map<
    string,
    {
      hash: string;
      blob: Blob;
      preview?: Blob;
      width?: number;
      height?: number;
    }
  >
> {
  return transact(
    [SOURCES, COPIES, BLOBS, PREVIEWS],
    "readonly",
    async (transaction) => {
      const found = new Map<
        string,
        {
          hash: string;
          blob: Blob;
          preview?: Blob;
          width?: number;
          height?: number;
        }
      >();
      await Promise.all(
        [...new Set(srcs)].map(async (src) => {
          const source = (await requestResult(
            transaction.objectStore(SOURCES).get(src),
          )) as SourceRow | undefined;
          if (!source) return;
          const [copy, preview] = await Promise.all([
            requestResult(
              transaction.objectStore(COPIES).get(source.hash),
            ) as Promise<ImageCopy | undefined>,
            requestResult(
              transaction.objectStore(PREVIEWS).get(source.hash),
            ) as Promise<BlobRow | undefined>,
          ]);
          const original =
            preview ??
            ((await requestResult(
              transaction.objectStore(BLOBS).get(source.hash),
            )) as BlobRow | undefined);
          if (original)
            found.set(src, {
              hash: source.hash,
              blob: original.blob,
              preview: preview?.blob,
              width: copy?.width,
              height: copy?.height,
            });
        }),
      );
      return found;
    },
  );
}

/** Stores a derived preview only while its original is still held. */
export async function storeImagePreview(
  hash: string,
  blob: Blob,
): Promise<boolean> {
  return transact([COPIES, PREVIEWS], "readwrite", async (transaction) => {
    const copy = (await requestResult(
      transaction.objectStore(COPIES).get(hash),
    )) as ImageCopy | undefined;
    if (!copy) return false;
    transaction.objectStore(PREVIEWS).put({ hash, blob } satisfies BlobRow);
    transaction
      .objectStore(COPIES)
      .put({ ...copy, previewByteLength: blob.size });
    return true;
  });
}

/** Records the image URLs a collage holds, replacing what it held before. */
export async function pinCollageSources(
  collageId: string,
  srcs: readonly string[],
): Promise<void> {
  await transact([PINS], "readwrite", async (transaction) => {
    transaction
      .objectStore(PINS)
      .put({ collageId, srcs: [...new Set(srcs)] } satisfies CollagePin);
  });
}

/** Drops a deleted collage's pins, so images no other collage holds can be let go. */
export async function unpinCollage(collageId: string): Promise<void> {
  await transact([PINS], "readwrite", async (transaction) => {
    transaction.objectStore(PINS).delete(collageId);
  });
}

export async function listCollagePins(): Promise<CollagePin[]> {
  return transact(
    [PINS],
    "readonly",
    async (transaction) =>
      (await requestResult(
        transaction.objectStore(PINS).getAll(),
      )) as CollagePin[],
  );
}

/**
 * Drops disposable previews first, then the oldest copies no collage holds
 * until the total fits the budget. A pin written alongside is either seen
 * in full or not at all.
 */
export async function trimImageCopies(
  budgetBytes: number = IMAGE_COPY_BUDGET_BYTES,
): Promise<{ evicted: number; totalBytes: number }> {
  return transact(
    [COPIES, BLOBS, SOURCES, PINS, PREVIEWS, LOOKS, LOOK_DETAILS],
    "readwrite",
    async (transaction) => {
      const copies = (await requestResult(
        transaction.objectStore(COPIES).getAll(),
      )) as ImageCopy[];
      const pins = (await requestResult(
        transaction.objectStore(PINS).getAll(),
      )) as CollagePin[];
      let totalHeldBytes = copies.reduce(
        (sum, copy) => sum + copy.byteLength + (copy.previewByteLength ?? 0),
        0,
      );
      for (const copy of [...copies].sort(
        (first, second) => first.storedAt - second.storedAt,
      )) {
        if (totalHeldBytes <= budgetBytes) break;
        if (!copy.previewByteLength) continue;
        totalHeldBytes -= copy.previewByteLength;
        transaction.objectStore(PREVIEWS).delete(copy.hash);
        delete copy.previewByteLength;
        transaction.objectStore(COPIES).put(copy);
      }
      const budgetCopies = copies.map((copy) => ({
        ...copy,
        byteLength: copy.byteLength + (copy.previewByteLength ?? 0),
      }));
      const sources = transaction.objectStore(SOURCES);
      const pinnedHashes = new Set<string>();
      await Promise.all(
        [...pinnedSources(pins)].map(async (src) => {
          const row = (await requestResult(sources.get(src))) as
            | SourceRow
            | undefined;
          if (row) pinnedHashes.add(row.hash);
        }),
      );
      const evicted = copiesToEvict(budgetCopies, pinnedHashes, budgetBytes);
      const byHash = sources.index(SOURCES_BY_HASH);
      for (const hash of evicted) {
        transaction.objectStore(COPIES).delete(hash);
        transaction.objectStore(BLOBS).delete(hash);
        transaction.objectStore(PREVIEWS).delete(hash);
        transaction.objectStore(LOOK_DETAILS).delete(hash);
        const keys = await requestResult(byHash.getAllKeys(hash));
        for (const key of keys) sources.delete(key);
        // Its scraps are still listed, so they stay with their picture.
        const looks = transaction.objectStore(LOOKS);
        const look = (await requestResult(looks.get(hash))) as
          | LookRow
          | undefined;
        if (look?.picture === undefined) {
          looks.delete(hash);
        } else {
          looks.put({
            hash,
            storedAt: look.storedAt,
            picture: look.picture,
            evictedSrcs: keys as string[],
          } satisfies LookRow);
        }
      }
      const evictedSet = new Set(evicted);
      const totalBytes = budgetCopies
        .filter((copy) => !evictedSet.has(copy.hash))
        .reduce((sum, copy) => sum + copy.byteLength, 0);
      return { evicted: evicted.length, totalBytes };
    },
  );
}

export async function readImageCopyMeta(key: string): Promise<unknown> {
  return transact([META], "readonly", async (transaction) => {
    const row = (await requestResult(
      transaction.objectStore(META).get(key),
    )) as MetaRow | undefined;
    return row?.value;
  });
}

export async function writeImageCopyMeta(
  key: string,
  value: unknown,
): Promise<void> {
  await transact([META], "readwrite", async (transaction) => {
    transaction.objectStore(META).put({ key, value } satisfies MetaRow);
  });
}

/** A copy that has been looked at: the picture it shows, and enough to rule out most others. */
export interface LookRow {
  hash: string;
  storedAt: number;
  /**
   * The picture this copy shows, named after the first copy seen of it.
   * Absent for one that cannot be compared: an SVG, or nearly one flat color.
   */
  picture?: string;
  aspect?: number;
  tiles?: Uint8Array;
  /**
   * Set once the copy itself was let go to save space: the image URLs that
   * pointed at it. Only which picture it showed is still known then.
   */
  evictedSrcs?: string[];
}

interface LookDetailRow {
  hash: string;
  luma: Uint8Array;
}

/**
 * Copies nothing has looked at yet, oldest first. One let go earlier and
 * stored again comes with the picture it was known to show.
 */
export async function listCopiesToLookAt(): Promise<
  Pick<LookRow, "hash" | "storedAt" | "picture">[]
> {
  return transact([COPIES, LOOKS], "readonly", async (transaction) => {
    const looks = transaction.objectStore(LOOKS);
    const [held, looked, evicted] = await Promise.all([
      requestResult(transaction.objectStore(COPIES).getAllKeys()),
      requestResult(looks.getAllKeys()),
      requestResult(looks.index(LOOKS_BY_EVICTED_SRC).getAll()) as Promise<
        LookRow[]
      >,
    ]);
    const done = new Set(looked);
    const pictures = new Map<IDBValidKey, string | undefined>();
    for (const { hash, picture } of evicted) {
      done.delete(hash);
      pictures.set(hash, picture);
    }
    const waiting = await Promise.all(
      held
        .filter((hash) => !done.has(hash))
        .map(
          (hash) =>
            requestResult(
              transaction.objectStore(COPIES).get(hash),
            ) as Promise<ImageCopy>,
        ),
    );
    return waiting
      .map(({ hash, storedAt }) => {
        const picture = pictures.get(hash);
        return { hash, storedAt, ...(picture ? { picture } : {}) };
      })
      .sort((first, second) => first.storedAt - second.storedAt);
  });
}

export async function listLooks(): Promise<LookRow[]> {
  return transact(
    [LOOKS],
    "readonly",
    async (transaction) =>
      (await requestResult(
        transaction.objectStore(LOOKS).getAll(),
      )) as LookRow[],
  );
}

/** A copy's full description, unless it has since been deleted. */
export async function readLook(hash: string): Promise<PictureLook | undefined> {
  return transact([LOOKS, LOOK_DETAILS], "readonly", async (transaction) => {
    const [row, detail] = await Promise.all([
      requestResult(transaction.objectStore(LOOKS).get(hash)) as Promise<
        LookRow | undefined
      >,
      requestResult(transaction.objectStore(LOOK_DETAILS).get(hash)) as Promise<
        LookDetailRow | undefined
      >,
    ]);
    if (!detail || !row?.tiles || row.aspect === undefined) return undefined;
    return { aspect: row.aspect, tiles: row.tiles, luma: detail.luma };
  });
}

/** Records a look only while its copy is still held. Returns whether it was. */
export async function storeLook(
  row: LookRow,
  luma?: Uint8Array,
): Promise<boolean> {
  return transact(
    [COPIES, LOOKS, LOOK_DETAILS],
    "readwrite",
    async (transaction) => {
      const held = await requestResult(
        transaction.objectStore(COPIES).getKey(row.hash),
      );
      if (held === undefined) return false;
      transaction.objectStore(LOOKS).put(row);
      if (luma)
        transaction
          .objectStore(LOOK_DETAILS)
          .put({ hash: row.hash, luma } satisfies LookDetailRow);
      return true;
    },
  );
}

/** The smallest image held for a copy: its gallery preview, or the copy itself. */
export async function readSmallestImage(
  hash: string,
): Promise<Blob | undefined> {
  return transact([PREVIEWS, BLOBS], "readonly", async (transaction) => {
    for (const store of [PREVIEWS, BLOBS]) {
      const row = (await requestResult(
        transaction.objectStore(store).get(hash),
      )) as BlobRow | undefined;
      if (row) return row.blob;
    }
    return undefined;
  });
}

/**
 * Reads which picture every copy shows. A scrap is looked up by its
 * fingerprint, since one address can serve different pictures over time, and
 * by its address only when it has none.
 */
export async function readPictures(): Promise<CopyLookup> {
  const [looks, sources] = await Promise.all([listLooks(), listImageSources()]);
  const byHash = new Map<string, CopyLook>();
  for (const { hash, storedAt, picture } of looks)
    if (picture !== undefined) byHash.set(hash, { hash, storedAt, picture });
  const bySrc = new Map<string, CopyLook | undefined>();
  for (const { hash, evictedSrcs = [] } of looks)
    for (const src of evictedSrcs) bySrc.set(src, byHash.get(hash));
  for (const { src, hash } of sources) bySrc.set(src, byHash.get(hash));
  return ({ src, contentHash }) =>
    contentHash ? byHash.get(contentHash) : bySrc.get(src);
}

/** Every image URL with a copy, and the content hash it points at. */
export async function listImageSources(): Promise<SourceRow[]> {
  return transact(
    [SOURCES],
    "readonly",
    async (transaction) =>
      (await requestResult(
        transaction.objectStore(SOURCES).getAll(),
      )) as SourceRow[],
  );
}

/** A held copy's metadata and full-quality bytes, by content hash. */
export async function readImageCopy(
  hash: string,
): Promise<{ copy: ImageCopy; blob: Blob } | undefined> {
  return transact([COPIES, BLOBS], "readonly", async (transaction) => {
    const copy = (await requestResult(
      transaction.objectStore(COPIES).get(hash),
    )) as ImageCopy | undefined;
    const row = (await requestResult(
      transaction.objectStore(BLOBS).get(hash),
    )) as BlobRow | undefined;
    if (!copy || !row) return undefined;
    return { copy, blob: row.blob };
  });
}

/** Image URLs whose scraps were deleted, waiting for their copies to be dropped. */
const DELETED_SOURCES_KEY = "deleted-sources";

async function updateSourceList(
  key: string,
  change: (srcs: Set<string>) => void,
): Promise<string[]> {
  return transact([META], "readwrite", async (transaction) => {
    const meta = transaction.objectStore(META);
    const row = (await requestResult(meta.get(key))) as MetaRow | undefined;
    const srcs = new Set(
      Array.isArray(row?.value) ? (row.value as string[]) : [],
    );
    change(srcs);
    const value = [...srcs];
    meta.put({ key, value } satisfies MetaRow);
    return value;
  });
}

/**
 * Remembers image URLs whose scraps were deleted, so their copies are dropped
 * even if the browser stops before the background gets to it.
 */
export async function noteDeletedSources(
  srcs: readonly string[],
): Promise<void> {
  if (srcs.length === 0) return;
  await updateSourceList(DELETED_SOURCES_KEY, (noted) => {
    for (const src of srcs) noted.add(src);
  });
}

export async function listDeletedSources(): Promise<string[]> {
  const noted = await readImageCopyMeta(DELETED_SOURCES_KEY);
  return Array.isArray(noted) ? (noted as string[]) : [];
}

/** Stops waiting on URLs that are settled: dropped, or in use by a scrap again. */
export async function settleDeletedSources(
  srcs: readonly string[],
): Promise<void> {
  if (srcs.length === 0) return;
  await updateSourceList(DELETED_SOURCES_KEY, (noted) => {
    for (const src of srcs) noted.delete(src);
  });
}

/** Image URLs of newly collected scraps whose copies have not been tried yet. */
const WAITING_SOURCES_KEY = "waiting-sources";
/** Past this many the oldest are let go, so a huge import cannot grow the list without end. */
const MAX_WAITING_SOURCES = 5_000;

/**
 * Remembers image URLs that still need a copy, so one the browser stopped
 * before copying is picked up again later.
 */
export async function noteWaitingSources(
  srcs: readonly string[],
): Promise<void> {
  if (srcs.length === 0) return;
  await updateSourceList(WAITING_SOURCES_KEY, (waiting) => {
    for (const src of srcs) waiting.add(src);
    for (const oldest of waiting) {
      if (waiting.size <= MAX_WAITING_SOURCES) break;
      waiting.delete(oldest);
    }
  });
}

export async function listWaitingSources(): Promise<string[]> {
  const waiting = await readImageCopyMeta(WAITING_SOURCES_KEY);
  return Array.isArray(waiting) ? (waiting as string[]) : [];
}

/** Stops waiting on URLs whose copy was made, or tried and failed. */
export async function settleWaitingSources(
  srcs: readonly string[],
): Promise<void> {
  if (srcs.length === 0) return;
  await updateSourceList(WAITING_SOURCES_KEY, (waiting) => {
    for (const src of srcs) waiting.delete(src);
  });
}

/** Forgets which picture an image URL showed, for a copy already let go. */
async function forgetEvicted(
  transaction: IDBTransaction,
  src: string,
): Promise<void> {
  const looks = transaction.objectStore(LOOKS);
  const rows = (await requestResult(
    looks.index(LOOKS_BY_EVICTED_SRC).getAll(src),
  )) as LookRow[];
  for (const row of rows) {
    const evictedSrcs = row.evictedSrcs?.filter((other) => other !== src);
    if (evictedSrcs?.length) looks.put({ ...row, evictedSrcs });
    else looks.delete(row.hash);
  }
}

/** Every image URL whose copy was let go while its picture is still known. */
export async function listEvictedSources(): Promise<string[]> {
  return transact([LOOKS], "readonly", async (transaction) => {
    const rows = (await requestResult(
      transaction.objectStore(LOOKS).index(LOOKS_BY_EVICTED_SRC).getAll(),
    )) as LookRow[];
    return [...new Set(rows.flatMap((row) => row.evictedSrcs ?? []))];
  });
}

/**
 * Drops the copies of these image URLs, bytes and preview included, and
 * returns the URLs dropped. One a saved collage still holds is left alone, and
 * bytes another URL shares stay for that one.
 */
export async function dropImageSources(
  srcs: readonly string[],
): Promise<string[]> {
  if (srcs.length === 0) return [];
  return transact(
    [COPIES, BLOBS, SOURCES, PINS, PREVIEWS, LOOKS, LOOK_DETAILS],
    "readwrite",
    async (transaction) => {
      const pinned = pinnedSources(
        (await requestResult(
          transaction.objectStore(PINS).getAll(),
        )) as CollagePin[],
      );
      const sources = transaction.objectStore(SOURCES);
      const byHash = sources.index(SOURCES_BY_HASH);
      const dropped: string[] = [];
      for (const src of new Set(srcs)) {
        if (pinned.has(src)) continue;
        dropped.push(src);
        await forgetEvicted(transaction, src);
        const row = (await requestResult(sources.get(src))) as
          | SourceRow
          | undefined;
        if (!row) continue;
        sources.delete(src);
        if ((await requestResult(byHash.count(row.hash))) > 0) continue;
        transaction.objectStore(COPIES).delete(row.hash);
        transaction.objectStore(BLOBS).delete(row.hash);
        transaction.objectStore(PREVIEWS).delete(row.hash);
        transaction.objectStore(LOOKS).delete(row.hash);
        transaction.objectStore(LOOK_DETAILS).delete(row.hash);
      }
      return dropped;
    },
  );
}

/** Every image URL whose copy was stored before the given time. */
export async function listImageSourcesStoredBefore(
  before: number,
): Promise<string[]> {
  return transact([COPIES, SOURCES], "readonly", async (transaction) => {
    const [copies, sources] = await Promise.all([
      requestResult(transaction.objectStore(COPIES).getAll()) as Promise<
        ImageCopy[]
      >,
      requestResult(transaction.objectStore(SOURCES).getAll()) as Promise<
        SourceRow[]
      >,
    ]);
    const old = new Set(
      copies.filter((copy) => copy.storedAt < before).map((copy) => copy.hash),
    );
    return sources.filter((row) => old.has(row.hash)).map((row) => row.src);
  });
}
