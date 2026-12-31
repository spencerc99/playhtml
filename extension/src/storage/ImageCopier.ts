// ABOUTME: Background queue that keeps a local copy of each collected scrap image, one at a time, reusing handed-over downloads.
// ABOUTME: Runs off the collection path, logs failures, and walks older scraps once in a throttled backfill.

import type { CollectionEvent, ImageScrapData } from "../collectors/types";
import type { LocalEventStore } from "./LocalEventStore";
import {
  ImageCopyError,
  makeImageCopy,
  type DownloadedBytes,
} from "./imageCopyMaking";
import { forgetMeaningVectors } from "../entrypoints/scraps/meaning/meaningIndex";
import { listCollages, loadCollage } from "../entrypoints/scraps/collageStore";
import {
  dropImageSources,
  forgetRetries,
  hasImageCopy,
  listCollagePins,
  listDeletedSources,
  listImageSources,
  listImageSourcesStoredBefore,
  listWaitingSources,
  noteDeletedSources,
  noteFailedSource,
  noteWaitingSources,
  pinCollageSources,
  readImageCopyMeta,
  settleDeletedSources,
  settleWaitingSources,
  storeImageCopy,
  takeDueRetries,
  trimImageCopies,
  writeImageCopyMeta,
  type NewImageCopy,
} from "./ScrapImageCopies";

/** Collected images waiting beyond this are left for a later `resumeWaiting`. */
const MAX_QUEUED = 500;
/** Pause between backfill copies, so the pass never competes with browsing. */
const BACKFILL_PAUSE_MS = 1_500;
/** Copies stored between budget checks while a long run is going. */
const TRIM_EVERY = 25;
/**
 * Bytes held from downloads made elsewhere (the fingerprint pass) until their
 * copy is made. Past this the oldest are let go and those images are
 * downloaded again when their turn comes.
 */
const MAX_HANDED_BYTES = 32 * 1024 * 1024;

/**
 * Named for downloads that carry the person's sign-in. Passes before that kept
 * their place under other names, so pictures they were refused are tried again.
 */
const BACKFILL_DONE_KEY = "backfill-signed-in-done";
/** Timestamp of the oldest scrap the backfill has reached, so a restart resumes. */
const BACKFILL_REACHED_KEY = "backfill-signed-in-reached-ts";
/** Set once copies left behind by deletions made before copies were dropped are gone. */
const LEFTOVERS_DROPPED_KEY = "leftovers-dropped";
/**
 * A copy newer than this is not judged a leftover: an import stores pictures
 * before the collages that hold them.
 */
const LEFTOVER_MIN_AGE_MS = 24 * 60 * 60 * 1000;

function imageSrcOf(event: CollectionEvent): string | undefined {
  const data = event.data as Partial<ImageScrapData> | null;
  if (event.type !== "element" || data?.kind !== "image") return undefined;
  return typeof data.src === "string" && /^https?:/i.test(data.src)
    ? data.src
    : undefined;
}

export class ImageCopier {
  private queue: string[] = [];
  private queued = new Set<string>();
  private running = false;
  private storedSinceTrim = 0;
  private backfilling = false;
  private dropWanted = false;
  private handed = new Map<string, DownloadedBytes>();
  private handedBytes = 0;
  /** Images this run of the background has taken on, so they are not resumed too. */
  private expected = new Set<string>();

  /**
   * `readDrawn` gives a picture as its page shows it, for when the download
   * fails.
   */
  constructor(
    private store: LocalEventStore,
    private readDrawn?: (src: string) => Promise<DownloadedBytes | undefined>,
  ) {}

  /**
   * Keeps an image's already-downloaded bytes for its copy, so collecting a
   * scrap downloads its image once. Call before `noteCollected`.
   */
  handDownload(src: string, image: DownloadedBytes): void {
    this.dropHanded(src);
    this.handed.set(src, image);
    this.handedBytes += image.bytes.byteLength;
    for (const oldest of this.handed.keys()) {
      if (this.handedBytes <= MAX_HANDED_BYTES) break;
      this.dropHanded(oldest);
    }
  }

  private takeHanded(src: string): DownloadedBytes | undefined {
    const image = this.handed.get(src);
    this.dropHanded(src);
    return image;
  }

  private dropHanded(src: string): void {
    const image = this.handed.get(src);
    if (!image) return;
    this.handed.delete(src);
    this.handedBytes -= image.bytes.byteLength;
  }

  /**
   * Writes down which images are about to need a copy. The queue is only in
   * memory, and the browser may stop the background (or close) before it is
   * worked through. Call as soon as the scraps are stored, then
   * `noteCollected` once their downloads are handed over.
   */
  async expect(events: readonly CollectionEvent[]): Promise<void> {
    const srcs = events.flatMap((event) => imageSrcOf(event) ?? []);
    for (const src of srcs) this.expected.add(src);
    try {
      await noteWaitingSources(srcs);
    } catch (error) {
      console.warn("[ImageCopier] waiting pictures not noted:", error);
    }
  }

  /**
   * Queues images an earlier run of the background never got to, and those
   * whose download failed and are due another try. Each of the first is
   * taken off the list first, so one that stops the background is tried again
   * only once. Those there is no room for stay on it for a later call.
   */
  async resumeWaiting(): Promise<void> {
    try {
      const left = (await listWaitingSources())
        .filter((src) => !this.expected.has(src) && !this.queued.has(src))
        .slice(0, Math.max(0, MAX_QUEUED - this.queue.length));
      await settleWaitingSources(left);
      // New scraps may have filled the queue meanwhile.
      await noteWaitingSources(this.enqueue(left));
      const due = await takeDueRetries(
        Math.max(0, MAX_QUEUED - this.queue.length),
      );
      // A scrap deleted since its picture failed has nothing left to copy.
      const used = await this.store.imageSrcsInUse(due);
      await forgetRetries(due.filter((src) => !used.has(src)));
      await noteWaitingSources(this.enqueue([...used]));
    } catch (error) {
      console.warn("[ImageCopier] waiting pictures not resumed:", error);
    }
  }

  /** Queues copies for newly collected image scraps. Never waits on the network. */
  noteCollected(events: readonly CollectionEvent[]): void {
    this.enqueue(events.flatMap((event) => imageSrcOf(event) ?? []));
  }

  /** Returns the images the queue had no room for. */
  private enqueue(srcs: readonly string[]): string[] {
    const noRoom: string[] = [];
    for (const src of srcs) {
      if (this.queued.has(src)) continue;
      if (this.queue.length >= MAX_QUEUED) {
        this.dropHanded(src);
        this.expected.delete(src);
        noRoom.push(src);
        continue;
      }
      this.queue.push(src);
      this.queued.add(src);
    }
    this.drain();
    return noRoom;
  }

  /**
   * Drops the copies of pictures whose scraps were just deleted, so deleting a
   * scrap also removes its picture from this device. The URLs are written down
   * first, and a later pass finishes the job if the browser stops midway.
   */
  async forgetDeleted(srcs: readonly string[]): Promise<void> {
    await noteDeletedSources(srcs);
    this.finishDeletions();
  }

  /** The same for a cleared history: every copy no collage holds goes. */
  async forgetAll(): Promise<void> {
    await this.forgetDeleted((await listImageSources()).map((row) => row.src));
  }

  /** Drops copies noted as deleted, between downloads so the two never overlap. */
  finishDeletions(): void {
    this.dropWanted = true;
    this.drain();
  }

  private async dropDeleted(): Promise<void> {
    this.dropWanted = false;
    try {
      const noted = await listDeletedSources();
      if (noted.length === 0) return;
      await this.pinCollagesWithoutPins();
      const pinned = new Set(
        (await listCollagePins()).flatMap((pin) => pin.srcs),
      );
      const loose = noted.filter((src) => !pinned.has(src));
      const used = await this.store.imageSrcsInUse(loose);
      const unused = loose.filter((src) => !used.has(src));
      const dropped = await dropImageSources(unused);
      await forgetMeaningVectors(unused);
      // One a collage holds stays noted, and goes once the collage does.
      await settleDeletedSources([...used, ...dropped]);
    } catch (error) {
      console.warn("[ImageCopier] deleted pictures not dropped yet:", error);
    }
  }

  /** Collages last saved before pins existed hold pictures that no pin protects. */
  private async pinCollagesWithoutPins(): Promise<void> {
    const pinned = new Set(
      (await listCollagePins()).map((pin) => pin.collageId),
    );
    for (const entry of await listCollages()) {
      if (pinned.has(entry.id)) continue;
      if ("unreadable" in entry) {
        throw new Error(
          `collage ${entry.id} cannot say which pictures it holds`,
        );
      }
      const record = await loadCollage(entry.id);
      if (!record) continue;
      await pinCollageSources(
        record.id,
        record.pieces.flatMap((piece) =>
          piece.scrap.kind === "image" && piece.scrap.src
            ? [piece.scrap.src]
            : [],
        ),
      );
    }
  }

  /** Once: clears copies whose scraps were deleted before deleting dropped them. */
  async dropLeftovers(): Promise<void> {
    try {
      if ((await readImageCopyMeta(LEFTOVERS_DROPPED_KEY)) !== true) {
        await noteDeletedSources(
          await listImageSourcesStoredBefore(Date.now() - LEFTOVER_MIN_AGE_MS),
        );
        await writeImageCopyMeta(LEFTOVERS_DROPPED_KEY, true);
      }
      this.finishDeletions();
    } catch (error) {
      console.warn("[ImageCopier] leftover pictures not checked:", error);
    }
  }

  private drain(): void {
    if (this.running) return;
    this.running = true;
    void (async () => {
      try {
        // The trim yields, and an image collected meanwhile is queued while
        // this loop still counts as running, so the queue is checked again
        // after it rather than left for a later collection to restart.
        do {
          if (this.dropWanted) await this.dropDeleted();
          while (this.queue.length > 0) {
            const src = this.queue.shift()!;
            try {
              await this.copy(src);
              if (this.expected.has(src)) await settleWaitingSources([src]);
            } catch (error) {
              console.warn("[ImageCopier] waiting picture not settled:", error);
            } finally {
              this.queued.delete(src);
              this.expected.delete(src);
            }
            if (this.dropWanted) await this.dropDeleted();
          }
          await this.trim();
        } while (this.queue.length > 0 || this.dropWanted);
      } finally {
        this.running = false;
      }
    })();
  }

  /**
   * Copies one image unless it is already held, planning another try if its
   * download failed. Returns whether bytes were stored.
   */
  private async copy(src: string, retry = true): Promise<boolean> {
    const handed = this.takeHanded(src);
    try {
      if (await hasImageCopy(src)) return false;
      const copy = await this.make(src, handed);
      await forgetRetries([src]);
      // Deleted while its picture was downloading: nothing is kept of it.
      if (!(await this.store.imageSrcsInUse([src])).has(src)) return false;
      const stored = await storeImageCopy(copy);
      if (stored && ++this.storedSinceTrim >= TRIM_EVERY) await this.trim();
      return stored;
    } catch (error) {
      console.warn(
        "[ImageCopier]",
        error instanceof Error ? error.message : String(error),
      );
      if (retry) await this.planRetry(src, error);
      return false;
    }
  }

  private async make(
    src: string,
    handed: DownloadedBytes | undefined,
  ): Promise<NewImageCopy> {
    try {
      return await makeImageCopy(src, handed);
    } catch (error) {
      const drawn = await this.readDrawn?.(src).catch(() => undefined);
      if (!drawn) throw error;
      return makeImageCopy(src, drawn);
    }
  }

  private async planRetry(src: string, error: unknown): Promise<void> {
    if (!(error instanceof ImageCopyError)) return;
    try {
      if (error.lasting) await forgetRetries([src]);
      else await noteFailedSource(src);
    } catch (failure) {
      console.warn("[ImageCopier] another try not planned:", failure);
    }
  }

  private async trim(): Promise<void> {
    if (this.storedSinceTrim === 0) return;
    this.storedSinceTrim = 0;
    try {
      const { evicted } = await trimImageCopies();
      if (evicted > 0) {
        console.log(`[ImageCopier] let go of ${evicted} older image copies`);
      }
    } catch (error) {
      console.warn("[ImageCopier] budget check failed:", error);
    }
  }

  /**
   * Walks scraps collected before copies existed, newest first, copying the
   * ones whose images still load. Runs once; a restart resumes where it left
   * off. Waits whenever freshly collected images are queued.
   */
  async backfill(): Promise<void> {
    if (this.backfilling) return;
    this.backfilling = true;
    try {
      if ((await readImageCopyMeta(BACKFILL_DONE_KEY)) === true) return;
      const reached = await readImageCopyMeta(BACKFILL_REACHED_KEY);
      const endTs = typeof reached === "number" ? reached : undefined;
      const events = await this.store.queryByType("element", {
        ...(endTs !== undefined ? { endTs } : {}),
      });
      events.sort((a, b) => b.ts - a.ts);
      const seen = new Set<string>();
      for (const event of events) {
        const src = imageSrcOf(event);
        if (!src || seen.has(src)) continue;
        seen.add(src);
        while (this.running || this.queue.length > 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, BACKFILL_PAUSE_MS),
          );
        }
        // Old links that fail are mostly gone for good, so each gets one try.
        if (await this.copy(src, false)) {
          await new Promise((resolve) =>
            setTimeout(resolve, BACKFILL_PAUSE_MS),
          );
        }
        await writeImageCopyMeta(BACKFILL_REACHED_KEY, event.ts);
      }
      await this.trim();
      await writeImageCopyMeta(BACKFILL_DONE_KEY, true);
      console.log(`[ImageCopier] backfill finished over ${seen.size} images`);
    } catch (error) {
      console.warn("[ImageCopier] backfill stopped:", error);
    } finally {
      this.backfilling = false;
    }
  }
}
