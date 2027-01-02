// ABOUTME: Background pass that looks at each stored picture and names the ones that show the same thing.
// ABOUTME: Lets a thumbnail, its preview and its original count as one scrap; works only from the local copies.

import { keepAwake } from "./keepAwake";
import {
  LOOK_RASTER_EDGE,
  coarseLook,
  couldBeSamePicture,
  lookFromPixels,
  samePictureScore,
  type CoarseLook,
  type PictureLook,
} from "./pictureLook";
import {
  listCopiesToLookAt,
  listLooks,
  readLook,
  readSmallestImage,
  storeLook,
} from "./ScrapImageCopies";

/**
 * A cropped or bordered copy is only looked for among this many copies stored
 * just before it. That check is slower, and such copies turn up in the same
 * search results.
 */
const CROP_NEIGHBORS = 1_000;
/** Pause between pictures, so a first pass over a large archive leaves room for browsing. */
const PAUSE_MS = 10;

interface KnownLook {
  hash: string;
  picture: string;
  coarse: CoarseLook;
}

/**
 * Draws a picture as a small square on white. It shrinks by at most half at a
 * time: Firefox skips pixels in a bigger jump, so a large original would come
 * out rougher than its own thumbnail and not match it.
 */
function drawSmall(bitmap: ImageBitmap): ImageData {
  let source: ImageBitmap | OffscreenCanvas = bitmap;
  for (;;) {
    const width = Math.max(LOOK_RASTER_EDGE, Math.ceil(source.width / 2));
    const height = Math.max(LOOK_RASTER_EDGE, Math.ceil(source.height / 2));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("No 2d context to look at a picture");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, width, height);
    if (width === LOOK_RASTER_EDGE && height === LOOK_RASTER_EDGE)
      return context.getImageData(0, 0, width, height);
    source = canvas;
  }
}

/** Describes what an image looks like, or nothing when it can't be told apart. */
export async function lookAtImage(
  image: Blob,
): Promise<PictureLook | undefined> {
  // SVGs cannot be decoded in a service worker.
  if (image.type === "image/svg+xml") return undefined;
  const bitmap = await createImageBitmap(image);
  try {
    return lookFromPixels(drawSmall(bitmap).data, bitmap.width / bitmap.height);
  } finally {
    bitmap.close();
  }
}

export class PictureMatcher {
  private running: Promise<boolean> | null = null;
  private again = false;
  /** Every described copy in the order stored, read once per run of the background. */
  private known: Map<string, KnownLook> | null = null;

  constructor(private look: typeof lookAtImage = lookAtImage) {}

  /**
   * Looks at every copy not looked at yet. Returns whether any turned out to
   * show a picture already saved. A call during a pass extends that pass.
   */
  run(): Promise<boolean> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = keepAwake(this.pass())
      .catch((error: unknown) => {
        console.warn("[PictureMatcher] stopped:", error);
        return false;
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async pass(): Promise<boolean> {
    let found = false;
    do {
      this.again = false;
      for (const copy of await listCopiesToLookAt()) {
        if (await this.match(copy)) found = true;
        await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      }
    } while (this.again);
    return found;
  }

  private async readKnown(): Promise<Map<string, KnownLook>> {
    const rows = await listLooks();
    rows.sort((first, second) => first.storedAt - second.storedAt);
    const known = new Map<string, KnownLook>();
    for (const { hash, picture, aspect, tiles } of rows) {
      if (picture === undefined || aspect === undefined || !tiles) continue;
      known.set(hash, { hash, picture, coarse: coarseLook({ aspect, tiles }) });
    }
    return known;
  }

  /** Describes one copy and names its picture. Returns whether that picture was already saved. */
  private async match(copy: {
    hash: string;
    storedAt: number;
    picture?: string;
  }): Promise<boolean> {
    const known = (this.known ??= await this.readKnown());
    const image = await readSmallestImage(copy.hash);
    if (!image) return false;
    let look: PictureLook | undefined;
    try {
      look = await this.look(image);
    } catch (error) {
      console.warn("[PictureMatcher] picture not looked at:", error);
    }
    // One that cannot be described is still recorded, so it is not tried again.
    if (!look) {
      await storeLook({ hash: copy.hash, storedAt: copy.storedAt });
      return false;
    }
    const coarse = coarseLook(look);
    const twin = await this.findTwin(look, coarse, known);
    const picture = copy.picture ?? twin ?? copy.hash;
    const stored = await storeLook(
      { ...copy, picture, aspect: look.aspect, tiles: look.tiles },
      look.luma,
    );
    if (!stored) return false;
    known.set(copy.hash, { hash: copy.hash, picture, coarse });
    return twin !== undefined;
  }

  /** The picture of the closest match among the copies already described. */
  private async findTwin(
    look: PictureLook,
    coarse: CoarseLook,
    known: Map<string, KnownLook>,
  ): Promise<string | undefined> {
    let best: { picture: string; score: number } | undefined;
    let position = known.size;
    for (const other of [...known.values()]) {
      const allowCrop = position-- <= CROP_NEIGHBORS;
      if (!couldBeSamePicture(coarse, other.coarse, allowCrop)) continue;
      const otherLook = await readLook(other.hash);
      if (!otherLook) {
        // Its scrap was deleted since.
        known.delete(other.hash);
        continue;
      }
      const score = samePictureScore(look, otherLook, allowCrop);
      if (score > (best?.score ?? 0)) best = { picture: other.picture, score };
    }
    return best?.picture;
  }
}
