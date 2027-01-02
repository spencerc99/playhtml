// ABOUTME: Describes what a picture looks like in a few kilobytes, and says when two descriptions show the same picture.
// ABOUTME: Pure pixel math with no storage or canvas, so a resized, re-encoded or cropped copy can be matched to its original.

/** Pictures are drawn at this square size, whatever their shape, before being described. */
export const LOOK_RASTER_EDGE = 192;

/** Side of the brightness map two pictures are compared on. */
const LUMA_EDGE = 48;
/** Side of the coarse map that carries color and rules most pairs out cheaply. */
const TILE_EDGE = 16;
/** Side of the blocks the coarse map is averaged into, to skip most pairs before comparing every tile. */
const BLOCK_EDGE = 4;
/** The brightness map is also compared in this many parts a side, so a changed caption counts. */
const PARTS = 4;

/** Below this spread a picture is close to one flat color, and nothing tells it apart. */
const MIN_CONTRAST = 6;
/** How far apart two shapes can be, as a ratio of aspect ratios, and still count as one shape. */
const SAME_SHAPE_RATIO = 1.03;
/** How much longer one picture may be than another it is a version of: a cropped edge or an added strip. */
const MAX_EXTENT_RATIO = 1.36;

/** Average color difference past which one is a recolored version, such as a colorized photo. */
const MAX_COLOR_DIFFERENCE = 4;

/**
 * How alike two pictures must be (1 is identical). Measured on Google Images
 * thumbnails and their originals, which score at least 0.993 in every part,
 * against pictures that share a template and differ in a few words, which
 * mostly fall under 0.95 in the part that changed. A cropped copy lines up less
 * exactly and can carry a watermark, so it is held to less: unrelated pictures
 * stayed under 0.55 in their worst part.
 */
const SAME_SHAPE_MATCH = {
  coarse: 0.96,
  whole: 0.985,
  part: 0.95,
  /** Below this spread a part has too little in it to compare. */
  minPartContrast: 5,
};
const CROPPED_MATCH = {
  coarse: 0.9,
  whole: 0.96,
  part: 0.75,
  minPartContrast: 8,
};

export interface PictureLook {
  /** Width over height of the picture itself. */
  aspect: number;
  /** Average color of each coarse tile: all the reds, then the greens, then the blues. */
  tiles: Uint8Array;
  /** Brightness map, row by row. */
  luma: Uint8Array;
}

/** What is needed to rule a pair out without reading its brightness maps. */
export interface CoarseLook {
  aspect: number;
  /** Brightness of each coarse tile, scaled so two of them multiply to their likeness. */
  tone: Float32Array;
  /** The tone averaged into a few blocks, scaled the same way. */
  blocks: Float32Array;
  /** How much of the tone the blocks leave out. */
  rest: number;
}

type Plane = ArrayLike<number>;

function average(plane: Plane): number {
  let sum = 0;
  for (let index = 0; index < plane.length; index++) sum += plane[index];
  return sum / plane.length;
}

function contrast(plane: Plane): number {
  const mean = average(plane);
  let sum = 0;
  for (let index = 0; index < plane.length; index++)
    sum += (plane[index] - mean) ** 2;
  return Math.sqrt(sum / plane.length);
}

function brightness(red: number, green: number, blue: number): number {
  return 0.299 * red + 0.587 * green + 0.114 * blue;
}

/** Averages a square of RGBA pixels down to `edge` by `edge` values per channel. */
function shrink(
  pixels: Plane,
  edge: number,
  channel: (offset: number) => number,
): Float32Array {
  const step = LOOK_RASTER_EDGE / edge;
  const out = new Float32Array(edge * edge);
  for (let y = 0; y < LOOK_RASTER_EDGE; y++) {
    const row = Math.floor(y / step) * edge;
    for (let x = 0; x < LOOK_RASTER_EDGE; x++) {
      out[row + Math.floor(x / step)] += channel(
        (y * LOOK_RASTER_EDGE + x) * 4,
      );
    }
  }
  for (let index = 0; index < out.length; index++) out[index] /= step * step;
  return out;
}

/**
 * Describes a picture from its pixels, drawn to fill a `LOOK_RASTER_EDGE`
 * square on white. A picture that is nearly one flat color gets no
 * description, since unrelated ones would all match each other.
 */
export function lookFromPixels(
  pixels: Plane,
  aspect: number,
): PictureLook | undefined {
  if (pixels.length !== LOOK_RASTER_EDGE * LOOK_RASTER_EDGE * 4)
    throw new Error("Picture pixels are not the expected size");
  const luma = shrink(pixels, LUMA_EDGE, (offset) =>
    brightness(pixels[offset], pixels[offset + 1], pixels[offset + 2]),
  );
  if (contrast(luma) < MIN_CONTRAST) return undefined;
  const tiles = new Uint8Array(TILE_EDGE * TILE_EDGE * 3);
  for (let channel = 0; channel < 3; channel++) {
    tiles.set(
      shrink(pixels, TILE_EDGE, (offset) => pixels[offset + channel]).map(
        Math.round,
      ),
      channel * TILE_EDGE * TILE_EDGE,
    );
  }
  return { aspect, tiles, luma: Uint8Array.from(luma, Math.round) };
}

type Axis = "rows" | "columns";

/**
 * Which cells fill each place when `length` of a side, from `start`, is
 * stretched over all of it. The part is never longer than the side, so a place
 * takes from two cells at most: `share` of the near one, the rest of the far one.
 */
function stretchCells(
  edge: number,
  start: number,
  length: number,
): { near: Int32Array; far: Int32Array; share: Float64Array } {
  const near = new Int32Array(edge);
  const far = new Int32Array(edge);
  const share = new Float64Array(edge);
  const first = Math.ceil(start * edge - 1e-6);
  const last = Math.floor((start + length) * edge + 1e-6) - 1;
  for (let to = 0; to < edge; to++) {
    const from = (start + (to / edge) * length) * edge;
    const end = Math.min(edge, from + length);
    const cell = Math.floor(from);
    near[to] = Math.min(last, Math.max(first, cell));
    far[to] = Math.min(last, Math.max(first, cell + 1));
    share[to] = Math.min(1, (cell + 1 - from) / (end - from));
  }
  return { near, far, share };
}

/**
 * Stretches part of a square map back over the whole square: `length` of it,
 * from `start`, both as fractions of the side being cut. Cells the cut runs
 * through also hold some of what was cut off, so their neighbor stands in.
 */
function stretchPart(
  plane: Plane,
  edge: number,
  axis: Axis,
  start: number,
  length: number,
): Float32Array {
  const out = new Float32Array(edge * edge);
  const { near, far, share } = stretchCells(edge, start, length);
  for (let to = 0; to < edge; to++) {
    for (let across = 0; across < edge; across++) {
      if (axis === "rows")
        out[to * edge + across] =
          share[to] * plane[near[to] * edge + across] +
          (1 - share[to]) * plane[far[to] * edge + across];
      else
        out[across * edge + to] =
          share[to] * plane[across * edge + near[to]] +
          (1 - share[to]) * plane[across * edge + far[to]];
    }
  }
  return out;
}

/** Correlation of two maps over one rectangle: 1 when they differ only in brightness or contrast. */
function likeness(
  first: Plane,
  second: Plane,
  edge: number,
  left = 0,
  top = 0,
  side = edge,
): { likeness: number; contrast: number } {
  let sumA = 0;
  let sumB = 0;
  let sumAA = 0;
  let sumBB = 0;
  let sumAB = 0;
  for (let y = top; y < top + side; y++) {
    for (let x = left; x < left + side; x++) {
      const a = first[y * edge + x];
      const b = second[y * edge + x];
      sumA += a;
      sumB += b;
      sumAA += a * a;
      sumBB += b * b;
      sumAB += a * b;
    }
  }
  const count = side * side;
  const spreadA = Math.max(0, sumAA / count - (sumA / count) ** 2);
  const spreadB = Math.max(0, sumBB / count - (sumB / count) ** 2);
  const shared = sumAB / count - (sumA / count) * (sumB / count);
  return {
    likeness: shared / Math.sqrt(spreadA * spreadB + 1e-9),
    contrast: Math.sqrt(Math.max(spreadA, spreadB)),
  };
}

function tilePlanes(tiles: Uint8Array): Uint8Array[] {
  const size = TILE_EDGE * TILE_EDGE;
  return [0, 1, 2].map((channel) =>
    tiles.subarray(channel * size, (channel + 1) * size),
  );
}

function tileBrightness(planes: Plane[]): Float32Array {
  const out = new Float32Array(TILE_EDGE * TILE_EDGE);
  for (let index = 0; index < out.length; index++)
    out[index] = brightness(
      planes[0][index],
      planes[1][index],
      planes[2][index],
    );
  return out;
}

/** Average difference in color between two sets of tiles, leaving brightness out. */
function colorDifference(first: Plane[], second: Plane[]): number {
  const toneA = tileBrightness(first);
  const toneB = tileBrightness(second);
  let sum = 0;
  for (let channel = 0; channel < 3; channel++) {
    for (let index = 0; index < toneA.length; index++) {
      sum += Math.abs(
        first[channel][index] -
          toneA[index] -
          (second[channel][index] - toneB[index]),
      );
    }
  }
  return sum / (toneA.length * 3);
}

function unitTone(tone: Float32Array): Float32Array {
  const mean = average(tone);
  let sum = 0;
  for (const value of tone) sum += (value - mean) ** 2;
  const scale = 1 / Math.sqrt(sum + 1e-9);
  return tone.map((value) => (value - mean) * scale);
}

export function coarseLook(look: {
  aspect: number;
  tiles: Uint8Array;
}): CoarseLook {
  const tone = unitTone(tileBrightness(tilePlanes(look.tiles)));
  const blocks = new Float32Array(BLOCK_EDGE * BLOCK_EDGE);
  const side = TILE_EDGE / BLOCK_EDGE;
  for (let index = 0; index < tone.length; index++) {
    const row = Math.floor(index / TILE_EDGE / side);
    const column = Math.floor((index % TILE_EDGE) / side);
    blocks[row * BLOCK_EDGE + column] += tone[index] / side;
  }
  return {
    aspect: look.aspect,
    tone,
    blocks,
    rest: Math.sqrt(Math.max(0, 1 - dot(blocks, blocks))),
  };
}

function dot(first: Float32Array, second: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < first.length; index++)
    sum += first[index] * second[index];
  return sum;
}

/**
 * Whether two tones are at least this alike. The blocks give the most alike
 * they could be, which settles nearly every pair without reading the tiles.
 */
function tonesReach(
  first: CoarseLook,
  second: CoarseLook,
  needed: number,
): boolean {
  const most = dot(first.blocks, second.blocks) + first.rest * second.rest;
  // The margin covers rounding, so this never rules out a pair the tiles would pass.
  if (most < needed - 1e-4) return false;
  return dot(first.tone, second.tone) >= needed;
}

/** How alike a stretched part of one tone is to another whole tone. */
function stretchedLikeness(
  cut: Float32Array,
  whole: Float32Array,
  axis: Axis,
  start: number,
  length: number,
): number {
  const { near, far, share } = stretchCells(TILE_EDGE, start, length);
  // Steps from one place to the next along the stretched side, and across it.
  const along = axis === "rows" ? TILE_EDGE : 1;
  const across = axis === "rows" ? 1 : TILE_EDGE;
  let sum = 0;
  let squares = 0;
  let shared = 0;
  for (let to = 0; to < TILE_EDGE; to++) {
    const nearShare = share[to];
    const farShare = 1 - nearShare;
    let nearAt = near[to] * along;
    let farAt = far[to] * along;
    let wholeAt = to * along;
    for (let step = 0; step < TILE_EDGE; step++) {
      const value = nearShare * cut[nearAt] + farShare * cut[farAt];
      sum += value;
      squares += value * value;
      shared += value * whole[wholeAt];
      nearAt += across;
      farAt += across;
      wholeAt += across;
    }
  }
  // The whole tone averages zero, so only the cut one's spread needs scaling out.
  const spread = squares - (sum * sum) / (TILE_EDGE * TILE_EDGE);
  return shared / Math.sqrt(Math.max(0, spread) + 1e-9);
}

/** Where a shorter picture could sit in a longer one: at its start, middle or end. */
function placements(length: number): number[] {
  return [0, (1 - length) / 2, 1 - length];
}

/**
 * How the first picture could be part of the second, or the second part of the
 * first: which one is cut, along which side, and how much of it is kept.
 */
function cuts(
  aspectA: number,
  aspectB: number,
): { cutFirst: boolean; axis: Axis; length: number }[] {
  const length = Math.min(aspectA, aspectB) / Math.max(aspectA, aspectB);
  if (length < 1 / MAX_EXTENT_RATIO) return [];
  const firstIsTaller = aspectA < aspectB;
  return [
    { cutFirst: firstIsTaller, axis: "rows", length },
    { cutFirst: !firstIsTaller, axis: "columns", length },
  ];
}

function sameShape(aspectA: number, aspectB: number): boolean {
  return (
    Math.max(aspectA, aspectB) / Math.min(aspectA, aspectB) <= SAME_SHAPE_RATIO
  );
}

/**
 * A fast first look: false means the two are not the same picture, true means
 * they are worth comparing in full. `allowCrop` also considers one being a
 * part of the other.
 */
export function couldBeSamePicture(
  first: CoarseLook,
  second: CoarseLook,
  allowCrop: boolean,
): boolean {
  if (sameShape(first.aspect, second.aspect))
    return tonesReach(first, second, SAME_SHAPE_MATCH.coarse);
  if (!allowCrop) return false;
  return cuts(first.aspect, second.aspect).some(
    ({ cutFirst, axis, length }) => {
      const [cut, whole] = cutFirst ? [first, second] : [second, first];
      return placements(length).some(
        (start) =>
          stretchedLikeness(cut.tone, whole.tone, axis, start, length) >=
          CROPPED_MATCH.coarse,
      );
    },
  );
}

function matches(
  lumaA: Plane,
  tilesA: Plane[],
  lumaB: Plane,
  tilesB: Plane[],
  needed: { whole: number; part: number; minPartContrast: number },
): number {
  const whole = likeness(lumaA, lumaB, LUMA_EDGE).likeness;
  if (whole < needed.whole) return 0;
  if (colorDifference(tilesA, tilesB) > MAX_COLOR_DIFFERENCE) return 0;
  const side = LUMA_EDGE / PARTS;
  for (let top = 0; top < LUMA_EDGE; top += side) {
    for (let left = 0; left < LUMA_EDGE; left += side) {
      const part = likeness(lumaA, lumaB, LUMA_EDGE, left, top, side);
      if (
        part.contrast >= needed.minPartContrast &&
        part.likeness < needed.part
      )
        return 0;
    }
  }
  return whole;
}

/**
 * How surely two pictures are the same one, from 0 (not the same) to 1. With
 * `allowCrop`, one may also be a cropped copy of the other, or the other with
 * a strip added to an edge.
 */
export function samePictureScore(
  first: PictureLook,
  second: PictureLook,
  allowCrop: boolean,
): number {
  const tilesA = tilePlanes(first.tiles);
  const tilesB = tilePlanes(second.tiles);
  if (sameShape(first.aspect, second.aspect))
    return matches(first.luma, tilesA, second.luma, tilesB, SAME_SHAPE_MATCH);
  if (!allowCrop) return 0;
  let best = 0;
  for (const { cutFirst, axis, length } of cuts(first.aspect, second.aspect)) {
    const [cut, cutTiles, whole, wholeTiles] = cutFirst
      ? [first, tilesA, second, tilesB]
      : [second, tilesB, first, tilesA];
    for (const start of placements(length)) {
      best = Math.max(
        best,
        matches(
          stretchPart(cut.luma, LUMA_EDGE, axis, start, length),
          cutTiles.map((plane) =>
            stretchPart(plane, TILE_EDGE, axis, start, length),
          ),
          whole.luma,
          wholeTiles,
          CROPPED_MATCH,
        ),
      );
    }
  }
  return best;
}
