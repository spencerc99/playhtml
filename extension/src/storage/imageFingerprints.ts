// ABOUTME: Computes exact image fingerprints with bounded downloads and concurrency.
// ABOUTME: Adds local metadata to accepted scraps and hands the downloaded bytes to whoever copies the image.

import type { CollectionEvent, ImageScrapData } from "../collectors/types";
import { isImageContentHash } from "@movement/utils/scrapIdentity";
import type { LocalEventStore } from "./LocalEventStore";
import { contentHash, type DownloadedBytes } from "./imageCopyMaking";

export const MAX_FINGERPRINT_BYTES = 5 * 1024 * 1024;
const MAX_PENDING_IMAGES = 32;
const DOWNLOAD_TIMEOUT_MS = 10_000;

interface FingerprintedImage extends DownloadedBytes {
  hash: string;
}

async function downloadImageFingerprint(
  src: string,
  signal: AbortSignal,
): Promise<FingerprintedImage | undefined> {
  const url = new URL(src);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    return;
  const response = await fetch(url, {
    // As the copier downloads it, which may take these bytes for its copy.
    credentials: "include",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    redirect: "error",
    signal,
  });
  // Parsed the way the image copier reads it, so its copy from these bytes
  // matches one it would make from its own download.
  const mimeType = response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (!response.ok || !mimeType?.startsWith("image/") || !response.body) return;
  const declaredSize = Number(response.headers.get("content-length"));
  if (declaredSize > MAX_FINGERPRINT_BYTES) return;
  const reader = response.body.getReader();
  let bodyFinished = false;
  let cancelBody: Promise<void> | undefined;
  const cancelReader = () => {
    cancelBody ??= reader.cancel().catch(() => undefined);
    return cancelBody;
  };
  signal.addEventListener("abort", cancelReader, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        bodyFinished = true;
        break;
      }
      size += value.byteLength;
      if (size > MAX_FINGERPRINT_BYTES) return;
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", cancelReader);
    if (!bodyFinished) await cancelReader();
    else if (cancelBody) await cancelBody;
    reader.releaseLock();
  }
  if (size === 0) return;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { hash: await contentHash(bytes), bytes, mimeType };
}

export async function fetchImageFingerprint(
  src: string,
): Promise<string | undefined> {
  return (await fetchFingerprintedImage(src))?.hash;
}

async function fetchFingerprintedImage(
  src: string,
): Promise<FingerprintedImage | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    return await downloadImageFingerprint(src, controller.signal);
  } catch {
    // Unavailable, redirected, or oversized images keep their URL-based identity.
    return undefined;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export class ImageFingerprints {
  private active = 0;
  private waiting: Array<() => void> = [];
  private pending = new Map<string, Promise<string | undefined>>();

  /**
   * `onDownloaded` receives each image's bytes once they are hashed, so the
   * local copy can be made without downloading the image again. `readLoaded`
   * gives the file its page already loaded, when the browser allows it, which
   * saves this download too.
   */
  constructor(
    private store: LocalEventStore,
    private onDownloaded?: (src: string, image: DownloadedBytes) => void,
    private readLoaded?: (src: string) => Promise<DownloadedBytes | undefined>,
  ) {}

  private async read(src: string): Promise<FingerprintedImage | undefined> {
    const loaded = await this.readLoaded?.(src).catch(() => undefined);
    if (loaded) return { ...loaded, hash: await contentHash(loaded.bytes) };
    return fetchFingerprintedImage(src);
  }

  private fingerprint(src: string): Promise<string | undefined> {
    const pending = this.pending.get(src);
    if (pending) return pending;
    if (this.pending.size >= MAX_PENDING_IMAGES)
      return Promise.resolve(undefined);
    const result = new Promise<string | undefined>((resolve) => {
      const run = () => {
        this.active++;
        void this.read(src).then((image) => {
          this.pending.delete(src);
          this.active--;
          this.waiting.shift()?.();
          if (image) this.onDownloaded?.(src, image);
          resolve(image?.hash);
        });
      };
      if (this.active < 2) run();
      else this.waiting.push(run);
    });
    this.pending.set(src, result);
    return result;
  }

  async process(
    events: CollectionEvent[],
  ): Promise<{ checked: number; skipped: number }> {
    let checked = 0;
    let skipped = 0;
    await Promise.all(
      events.map(async (event) => {
        const data = event.data as Partial<ImageScrapData> | null;
        if (
          event.type !== "element" ||
          data?.kind !== "image" ||
          typeof data.src !== "string" ||
          isImageContentHash(data.contentHash)
        )
          return;
        const hash = await this.fingerprint(data.src);
        if (
          hash &&
          (await this.store.setImageContentHash(event.id, data.src, hash))
        )
          checked++;
        else skipped++;
      }),
    );
    return { checked, skipped };
  }
}
