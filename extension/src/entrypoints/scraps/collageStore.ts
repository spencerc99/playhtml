// ABOUTME: Local IndexedDB store for saved scrap collages, kept on the device.
// ABOUTME: Reads, writes, and deletes whole collage records including their baked preview.

import {
  detachPreview,
  parseCollageRecord,
  summarizeCollage,
  type CollageEntry,
  type CollagePublication,
  type CollageRecord,
  type UnreadableCollage,
} from "./collageRecord";
import { upgradeToCurrentShape } from "./upgradeCollageRecord";

const DB_NAME = "scrap_collages_db";
const DB_VERSION = 1;
const STORE_NAME = "collages";
const UPDATED_AT_INDEX = "updatedAt";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex(UPDATED_AT_INDEX, "updatedAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open the collage database"));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode);
      const request = run(transaction.objectStore(STORE_NAME));
      // Only a finished transaction is on disk: a full disk fails it after the
      // request itself succeeded.
      transaction.oncomplete = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Collage database request failed"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Collage transaction aborted"));
    });
  } finally {
    db.close();
  }
}

/** A stored row as it stands, before it is parsed. */
type StoredRow = Record<string, unknown>;

/**
 * Rewrites one stored collage from what the drawer holds right now, in a
 * single transaction, so nothing written to it in between is lost. `change`
 * gets the row, or undefined when there is none, and returns what to store in
 * its place, or null to leave it alone. Returns whether anything was written.
 */
async function rewriteCollage(
  id: string,
  change: (row: StoredRow | undefined) => object | null,
): Promise<boolean> {
  const db = await openDatabase();
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      let written = false;
      const read = store.get(id);
      read.onsuccess = () => {
        const next = change(read.result as StoredRow | undefined);
        if (!next) return;
        store.put(next);
        written = true;
      };
      transaction.oncomplete = () => resolve(written);
      transaction.onerror = () =>
        reject(
          transaction.error ?? new Error("Collage database request failed"),
        );
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Collage transaction aborted"));
    });
  } finally {
    db.close();
  }
}

export async function saveCollage(record: CollageRecord): Promise<void> {
  await withStore("readwrite", (store) => store.put(record));
  tellOtherPages(record.id);
}

const CHANGES_CHANNEL = "wwo-scrap-collages";
/** This page's end of the channel, open while something here listens to it. */
let changes: BroadcastChannel | null = null;
const elsewhereListeners = new Set<(id: string) => void>();

/** Lets a studio in another tab know the collage it holds was stored anew. */
function tellOtherPages(id: string): void {
  if (typeof BroadcastChannel === "undefined") return;
  if (changes) {
    changes.postMessage(id);
    return;
  }
  const channel = new BroadcastChannel(CHANGES_CHANNEL);
  channel.postMessage(id);
  channel.close();
}

/**
 * Calls back with a collage's id each time another tab, or the background,
 * stores it. What this page stores itself is not reported.
 */
export function onCollageStoredElsewhere(
  listener: (id: string) => void,
): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  elsewhereListeners.add(listener);
  if (!changes) {
    changes = new BroadcastChannel(CHANGES_CHANNEL);
    changes.onmessage = (event: MessageEvent<unknown>) => {
      if (typeof event.data !== "string") return;
      for (const each of elsewhereListeners) each(event.data);
    };
  }
  return () => {
    elsewhereListeners.delete(listener);
    if (elsewhereListeners.size > 0) return;
    changes?.close();
    changes = null;
  };
}

/**
 * Stores a collage as a studio has it, without losing a link the studio does
 * not know about. A share can finish uploading after its studio closed, and
 * is then put on the stored collage; the delete token in it is the only way
 * to take the link down, so a studio opened since keeps it, unless
 * `unsharedId` says it is the very link this studio took down. Returns the
 * link that was kept, for the studio to show.
 */
export async function saveStudioCollage(
  record: CollageRecord,
  unsharedId: string | null,
): Promise<CollagePublication | undefined> {
  let kept: CollagePublication | undefined;
  await rewriteCollage(record.id, (row) => {
    const stored = row?.publication as CollagePublication | undefined;
    kept =
      record.publication || !stored || stored.id === unsharedId
        ? undefined
        : stored;
    return kept ? { ...record, publication: kept } : record;
  });
  tellOtherPages(record.id);
  return kept;
}

/**
 * Puts a newly made share on a stored collage, leaving everything else as it
 * stands. Returns false when the collage is no longer stored, or holds another
 * link by now, so the caller knows nothing keeps this one.
 */
export async function keepCollageLink(
  id: string,
  publication: CollagePublication,
): Promise<boolean> {
  const kept = await rewriteCollage(id, (row) =>
    row && !row.publication ? { ...row, publication } : null,
  );
  if (kept) tellLinkListeners(id, publication);
  return kept;
}

/**
 * Notes on a stored collage that the link it holds was brought up to date, or
 * taken down when `next` is undefined. A collage holding any other link, or
 * none, is left alone.
 */
export async function changeCollageLink(
  id: string,
  linkId: string,
  next: CollagePublication | undefined,
): Promise<void> {
  const changed = await rewriteCollage(id, (row) => {
    const stored = row?.publication as CollagePublication | undefined;
    if (!row || stored?.id !== linkId) return null;
    const { publication: _old, ...rest } = row;
    return next ? { ...rest, publication: next } : rest;
  });
  if (changed) tellLinkListeners(id, next);
}

type LinkListener = (
  id: string,
  publication: CollagePublication | undefined,
) => void;
const linkListeners = new Set<LinkListener>();

function tellLinkListeners(
  id: string,
  publication: CollagePublication | undefined,
): void {
  for (const listener of linkListeners) listener(id, publication);
  tellOtherPages(id);
}

/** Tells a studio when its stored collage's link changed without it. */
export function onCollageLinkChanged(listener: LinkListener): () => void {
  linkListeners.add(listener);
  return () => {
    linkListeners.delete(listener);
  };
}

/**
 * Puts a newly drawn picture on a stored collage, but only while the drawer
 * still holds the arrangement it was drawn from: the row must exist and carry
 * the `updatedAt` that arrangement was stored with. The rest of the row is
 * kept as it stands, so nothing written to it since is lost. Returns whether
 * the picture was written; a picture of an arrangement that has since been
 * replaced or deleted is dropped.
 */
export async function saveCollagePreview(
  id: string,
  arrangedAt: number,
  image: Blob,
): Promise<boolean> {
  return rewriteCollage(id, (row) =>
    row && row.updatedAt === arrangedAt
      ? { ...row, preview: { drawn: true, image } }
      : null,
  );
}

export async function loadCollage(id: string): Promise<CollageRecord | null> {
  const stored = await withStore<unknown>("readonly", (store) => store.get(id));
  if (stored === undefined) return null;
  const record = parseCollageRecord(await settleShape(stored));
  return { ...record, preview: await detachPreview(record.preview) };
}

/**
 * Brings a collage saved before a later pass into the current shape and stores
 * it back, so the rewrite happens once. A row already in the current shape is
 * handed back untouched, including one that cannot be read at all, which stays
 * stored so it can still be listed and deleted.
 */
async function settleShape(stored: unknown): Promise<unknown> {
  const upgraded = upgradeToCurrentShape(stored);
  if (upgraded === stored) return stored;
  try {
    await withStore("readwrite", (store) => store.put(upgraded as never));
  } catch {
    // The collage is usable this session even if the rewrite did not land.
  }
  return upgraded;
}

/**
 * Every saved collage, most recently edited first.
 *
 * A record that cannot be read comes back as an unreadable entry rather than
 * failing the listing, so one damaged collage never hides the rest or leaves
 * itself impossible to delete.
 */
export async function listCollages(): Promise<CollageEntry[]> {
  const stored = await withStore<unknown[]>("readonly", (store) =>
    store.getAll(),
  );
  return stored
    .map((value) => {
      try {
        return summarizeCollage(
          parseCollageRecord(upgradeToCurrentShape(value)),
        );
      } catch (error) {
        return unreadableEntry(value, error);
      }
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Salvages just enough of a broken row to list and delete it. */
function unreadableEntry(value: unknown, error: unknown): UnreadableCollage {
  const row = (value ?? {}) as Record<string, unknown>;
  return {
    unreadable: true,
    id: typeof row.id === "string" ? row.id : "",
    title: typeof row.title === "string" ? row.title : "",
    updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : 0,
    reason: error instanceof Error ? error.message : String(error),
  };
}

export async function deleteCollage(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id));
  tellOtherPages(id);
}
