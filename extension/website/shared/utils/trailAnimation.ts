// ABOUTME: Pure helpers for planning and drawing animated cursor trail frames.
// ABOUTME: Keeps hot animation-loop calculations testable and allocation-light.

import { getStroke } from "perfect-freehand";
import { pathLength } from "./trailSequence";

// A trail draws over its real duration, clamped so a flick still reads and a
// long idle span doesn't take minutes. Sparse samples (250ms, 15px apart) can
// sit hundreds of pixels apart, so the draw also never outruns a readable
// speed or spends less than a frame or two on one rendered segment: without
// these floors a fast trail lands in one step, all at once.
export const MIN_DRAW_MS = 600;
export const MAX_DRAW_MS = 30000;
export const MAX_DRAW_SPEED_PX_PER_SECOND = 600;
export const MIN_DRAW_MS_PER_SEGMENT = 32;

/**
 * How long a trail takes to draw, from its rendered points (already split into
 * short segments) and its real duration.
 */
export function getPacedDrawDuration(
  points: Array<{ x: number; y: number }>,
  realDurationMs: number,
): number {
  const spatialDuration =
    (pathLength(points) / MAX_DRAW_SPEED_PX_PER_SECOND) * 1000;
  const segmentDuration =
    Math.max(0, points.length - 1) * MIN_DRAW_MS_PER_SEGMENT;
  return Math.max(
    MIN_DRAW_MS,
    Math.min(MAX_DRAW_MS, realDurationMs),
    spatialDuration,
    segmentDuration,
  );
}

export interface FinishedTrailOrderEntry {
  originalIndex: number;
  finishedAtMs: number;
}

export interface FinishedTrailRenderRange {
  start: number;
  end: number;
  finishedCount: number;
}

export function didPlaybackCycleWrap(
  previousElapsedMs: number,
  currentElapsedMs: number,
): boolean {
  return currentElapsedMs < previousElapsedMs;
}

export function buildStraightPathSegment(
  points: Array<{ x: number; y: number }>,
  startIndex: number,
  endIndex: number,
  interpolatedHead?: { x: number; y: number },
): string {
  if (points.length === 0 || startIndex > endIndex) return "";

  // Clamp to valid bounds — callers occasionally pass indices derived from a
  // separate progress basis that can run past the array (e.g. a snapshotted
  // trail whose point count differs from the progress assumption).
  const lo = Math.max(0, startIndex);
  const hi = Math.min(endIndex, points.length - 1);
  if (lo > hi) return "";

  let path = `M ${points[lo].x} ${points[lo].y}`;
  for (let i = lo + 1; i <= hi; i++) {
    path += ` L ${points[i].x} ${points[i].y}`;
  }

  if (interpolatedHead) {
    path += ` L ${interpolatedHead.x} ${interpolatedHead.y}`;
  }

  return path;
}

// Tuned for replayed cursor movement: the body stays a uniform width
// (velocity-based thinning swings too wildly on real cursor data), with
// explicit tapers at the ends for the hand-drawn feel. Near-zero streamline
// keeps the live head glued to the cursor icon instead of lagging behind it.
const FREEHAND_OPTIONS = {
  thinning: 0,
  smoothing: 0.5,
  streamline: 0.05,
  simulatePressure: false,
};

// How many px of stroke length each end tapers over
const END_TAPER = 20;

export interface FreehandStrokeStyle {
  thinning?: number;
  simulatePressure?: boolean;
  taper?: number;
}

interface StrokePath {
  outline: number[][];
  curves: string[];
}

const strokePaths = new WeakMap<Array<{ x: number; y: number }>, StrokePath>();

// Converts a perfect-freehand outline polygon into a closed SVG path,
// smoothing between outline points with quadratic midpoint curves.
function getSvgPathFromStroke(
  outline: number[][],
  points: Array<{ x: number; y: number }>,
): string {
  if (outline.length < 3) return "";

  const previous = strokePaths.get(points);
  const curves = new Array<string>(outline.length);
  const matches = (
    index: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ) => {
    if (!previous || index < 0 || index >= previous.outline.length)
      return false;
    const a = previous.outline[index];
    const b = previous.outline[(index + 1) % previous.outline.length];
    return a[0] === x0 && a[1] === y0 && b[0] === x1 && b[1] === y1;
  };
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[(i + 1) % outline.length];
    // The outline runs forward along one side and backward along the other.
    // Growing heads leave both a stable prefix and a stable suffix.
    const suffixIndex = i + (previous?.outline.length ?? 0) - outline.length;
    if (previous && matches(i, x0, y0, x1, y1)) {
      curves[i] = previous.curves[i];
    } else if (previous && matches(suffixIndex, x0, y0, x1, y1)) {
      curves[i] = previous.curves[suffixIndex];
    } else {
      curves[i] =
        ` ${x0.toFixed(2)} ${y0.toFixed(2)} ${((x0 + x1) / 2).toFixed(2)} ${((y0 + y1) / 2).toFixed(2)}`;
    }
  }

  strokePaths.set(points, { outline, curves });
  return `M ${outline[0][0].toFixed(2)} ${outline[0][1].toFixed(2)} Q${curves.join("")} Z`;
}

// Builds a filled freehand-stroke outline for a window of trail points. The
// stroke width is baked into the geometry, so the result must be rendered
// with fill rather than stroke. While the trail is still drawing
// (isComplete: false) the head gets a blunt round cap instead of the end
// taper — a taper would slide forward with the head and keep re-shaping
// already-drawn ink every frame.
export function buildFreehandPathSegment(
  points: Array<{ x: number; y: number }>,
  startIndex: number,
  endIndex: number,
  size: number,
  isComplete: boolean,
  interpolatedHead?: { x: number; y: number },
  style?: FreehandStrokeStyle,
): string {
  if (points.length === 0 || startIndex > endIndex) return "";

  const inputPoints: Array<{ x: number; y: number }> = [];
  for (let i = startIndex; i <= endIndex; i++) {
    inputPoints.push(points[i]);
  }
  if (interpolatedHead) {
    inputPoints.push(interpolatedHead);
  }

  const outline = getStroke(inputPoints, {
    ...FREEHAND_OPTIONS,
    size,
    thinning: style?.thinning ?? FREEHAND_OPTIONS.thinning,
    simulatePressure:
      style?.simulatePressure ?? FREEHAND_OPTIONS.simulatePressure,
    last: isComplete,
    start: { taper: style?.taper ?? END_TAPER },
    end: isComplete
      ? { taper: style?.taper ?? END_TAPER }
      : { taper: 0, cap: true },
  });

  const path = getSvgPathFromStroke(outline, points);
  // Completed frames are retained by TrailPath; their curve cache can be freed.
  if (isComplete) strokePaths.delete(points);
  return path;
}

export function getFinishedTrailRenderRange(
  sortedFinishOrder: FinishedTrailOrderEntry[],
  elapsedTimeMs: number,
  windowSize: number,
  evictionFadeMs: number,
): FinishedTrailRenderRange {
  const finishedCount = getFinishedCount(sortedFinishOrder, elapsedTimeMs);
  if (finishedCount === 0) {
    return { start: 0, end: 0, finishedCount };
  }

  const excessCount = Math.max(0, finishedCount - windowSize);
  if (excessCount === 0) {
    return { start: 0, end: finishedCount, finishedCount };
  }

  const evictionCutoffMs = elapsedTimeMs - evictionFadeMs;
  const start = Math.min(
    excessCount,
    Math.max(
      0,
      getFinishedCount(sortedFinishOrder, evictionCutoffMs) - windowSize,
    ),
  );

  return { start, end: finishedCount, finishedCount };
}

function getFinishedCount(
  sortedFinishOrder: FinishedTrailOrderEntry[],
  elapsedTimeMs: number,
): number {
  let low = 0;
  let high = sortedFinishOrder.length;

  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (sortedFinishOrder[mid].finishedAtMs <= elapsedTimeMs) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return low;
}
