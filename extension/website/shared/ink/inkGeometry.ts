// ABOUTME: Turns a trail's points into the packed centerline the GPU ink renderer draws.
// ABOUTME: Pure math: smoothing, adaptive subdivision, end tapers, and per-chunk bounds for culling.

export interface Point {
  x: number;
  y: number;
}

/** Points per chunk. Each chunk has its own bounds, so a zoomed-in tile draws
 * only the stretch of a long trail that crosses it. */
export const CHUNK_SEGMENTS = 64;

/** 32-bit words per packed point: x, y, (progress, tapers), owning slot. */
export const WORDS_PER_POINT = 4;

/** How many px of stroke length each end tapers over (END_TAPER in trailAnimation). */
const TAPER_PX = 20;

/** Largest gap in px between the drawn chords and the true curve. Small enough
 * to stay smooth at the camera's 4x zoom on a 2x display. */
const FLATNESS_PX = 0.04;
const MAX_CURVE_STEPS = 12;

/** Points this close to a straight chord between their neighbors are left out,
 * as long as the tip would still pass within half a pixel of where it was. */
const STRAIGHT_PX = 0.05;
const TIP_DRIFT_PX = 0.5;
const MAX_MERGED = 24;

export interface InkGeometry {
  /** WORDS_PER_POINT words per point; the slot word is left at 0. */
  words: Uint32Array;
  count: number;
  /** minX, minY, maxX, maxY per chunk of CHUNK_SEGMENTS segments. */
  chunkBounds: Float32Array;
  /** Stroke length in px. */
  length: number;
}

const easeTaperStart = (t: number) => t * (2 - t);
const easeTaperEnd = (t: number) => (t - 1) ** 3 + 1;

/**
 * The curve a trail is drawn along: a quadratic B-spline through the midpoints
 * of its points, which is how the SVG renderer rounds its outline. Progress is
 * by point index, as everywhere else in trail playback.
 */
export function curvePointAt(points: readonly Point[], progress: number): Point {
  const last = points.length - 1;
  if (last <= 0) return { x: points[0]?.x ?? 0, y: points[0]?.y ?? 0 };
  const position = Math.min(last, Math.max(0, progress * last));
  // Control point whose span [i - 0.5, i + 0.5] holds this position.
  const control = Math.round(position);
  if (control <= 0 || control >= last || last === 1) {
    const index = Math.min(last - 1, Math.floor(position));
    const fraction = position - index;
    const a = points[index];
    const b = points[index + 1];
    return {
      x: a.x + (b.x - a.x) * fraction,
      y: a.y + (b.y - a.y) * fraction,
    };
  }
  const u = position - (control - 0.5);
  const before = points[control - 1];
  const at = points[control];
  const after = points[control + 1];
  const startWeight = (1 - u) * (1 - u) * 0.5;
  const endWeight = u * u * 0.5;
  const middleWeight = 1 - startWeight - endWeight;
  return {
    x: before.x * startWeight + at.x * middleWeight + after.x * endWeight,
    y: before.y * startWeight + at.y * middleWeight + after.y * endWeight,
  };
}

/** `bluntStart` leaves the start at full width, for a stroke that carries on
 * from the end of another. */
export function buildInkGeometry(
  points: readonly Point[],
  bluntStart = false,
): InkGeometry {
  const last = points.length - 1;
  let xs: number[] = [];
  let ys: number[] = [];
  let ts: number[] = [];
  const push = (x: number, y: number, t: number) => {
    xs.push(x);
    ys.push(y);
    ts.push(t);
  };

  if (last >= 1) {
    push(points[0].x, points[0].y, 0);
    if (last > 1) {
      push(
        (points[0].x + points[1].x) / 2,
        (points[0].y + points[1].y) / 2,
        0.5 / last,
      );
    }
    for (let i = 1; i < last; i++) {
      const a = points[i - 1];
      const b = points[i];
      const c = points[i + 1];
      const startX = (a.x + b.x) / 2;
      const startY = (a.y + b.y) / 2;
      const endX = (b.x + c.x) / 2;
      const endY = (b.y + c.y) / 2;
      const bend = Math.hypot(startX - 2 * b.x + endX, startY - 2 * b.y + endY);
      const steps = Math.min(
        MAX_CURVE_STEPS,
        Math.max(1, Math.ceil(Math.sqrt(bend / (4 * FLATNESS_PX)))),
      );
      for (let step = 1; step <= steps; step++) {
        const u = step / steps;
        const v = 1 - u;
        push(
          v * v * startX + 2 * v * u * b.x + u * u * endX,
          v * v * startY + 2 * v * u * b.y + u * u * endY,
          (i - 0.5 + u) / last,
        );
      }
    }
    push(points[last].x, points[last].y, 1);
  }

  const sampled = xs.length;
  let lengths: number[] = sampled > 0 ? [0] : [];
  for (let i = 1; i < sampled; i++) {
    lengths.push(
      lengths[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]),
    );
  }
  const total = sampled > 0 ? lengths[sampled - 1] : 0;

  const kept = straighten(xs, ys, ts, lengths);
  xs = kept.map((i) => xs[i]);
  ys = kept.map((i) => ys[i]);
  ts = kept.map((i) => ts[i]);
  lengths = kept.map((i) => lengths[i]);
  const count = kept.length;

  const words = new Uint32Array(count * WORDS_PER_POINT);
  const floats = new Float32Array(words.buffer);
  for (let i = 0; i < count; i++) {
    const fromStart = bluntStart ? 1 : Math.min(1, lengths[i] / TAPER_PX);
    const toEnd = Math.min(1, (total - lengths[i]) / TAPER_PX);
    const progress = Math.round(Math.min(1, Math.max(0, ts[i])) * 0xffff);
    const startTaper = Math.round(easeTaperStart(fromStart) * 0xff);
    const endTaper = Math.round(easeTaperEnd(toEnd) * 0xff);
    const word = i * WORDS_PER_POINT;
    floats[word] = xs[i];
    floats[word + 1] = ys[i];
    words[word + 2] = (progress | (startTaper << 16) | (endTaper << 24)) >>> 0;
  }

  const segments = Math.max(0, count - 1);
  const chunks = Math.ceil(segments / CHUNK_SEGMENTS);
  const chunkBounds = new Float32Array(chunks * 4);
  for (let chunk = 0; chunk < chunks; chunk++) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const end = Math.min(count - 1, (chunk + 1) * CHUNK_SEGMENTS);
    for (let i = chunk * CHUNK_SEGMENTS; i <= end; i++) {
      minX = Math.min(minX, xs[i]);
      minY = Math.min(minY, ys[i]);
      maxX = Math.max(maxX, xs[i]);
      maxY = Math.max(maxY, ys[i]);
    }
    chunkBounds.set([minX, minY, maxX, maxY], chunk * 4);
  }

  return { words, count, chunkBounds, length: total };
}

/** The points a stroke can't do without: every quad saved is one the GPU
 * doesn't draw, every frame the stroke moves. The tapered ends keep all of
 * theirs, since width runs straight between points too. */
function straighten(
  xs: readonly number[],
  ys: readonly number[],
  ts: readonly number[],
  lengths: readonly number[],
): number[] {
  const last = xs.length - 1;
  if (last < 0) return [];
  const total = lengths[last];
  const isStraight = (from: number, to: number) => {
    const dx = xs[to] - xs[from];
    const dy = ys[to] - ys[from];
    const length = Math.hypot(dx, dy);
    if (length === 0) return false;
    for (let i = from + 1; i < to; i++) {
      const x = xs[i] - xs[from];
      const y = ys[i] - ys[from];
      const off = Math.abs(x * dy - y * dx) / length;
      const along = (x * dx + y * dy) / length;
      const expected = (length * (ts[i] - ts[from])) / (ts[to] - ts[from]);
      if (off > STRAIGHT_PX || Math.abs(along - expected) > TIP_DRIFT_PX) {
        return false;
      }
    }
    return true;
  };
  const kept = [0];
  let from = 0;
  while (from < last) {
    let to = from + 1;
    while (
      to < last &&
      to - from < MAX_MERGED &&
      lengths[from] >= TAPER_PX &&
      total - lengths[to + 1] >= TAPER_PX &&
      isStraight(from, to + 1)
    ) {
      to++;
    }
    kept.push(to);
    from = to;
  }
  return kept;
}

/**
 * Opacity for a stroke drawn over the same line already on the page at `under`,
 * so the two together read as `target` and not darker.
 */
export function opacityOver(target: number, under: number): number {
  if (under >= 1) return 0;
  return Math.max(0, 1 - (1 - target) / (1 - under));
}
