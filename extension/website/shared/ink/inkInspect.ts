// ABOUTME: Answers what ink is on the page and when it was drawn, for tools that show how it fades.
// ABOUTME: Works from the same lists the page is painted from, so it agrees with what is on screen.

import { WORDS_PER_POINT, type InkPieces, type Point } from "./inkGeometry";
import type { InkList, InkTimeline } from "./inkTimeline";

/** Where a stroke's points are, and how far its ink reaches from them. */
export interface StrokeLine {
  floats: Float32Array;
  words: Uint32Array;
  /** Its first point. */
  first: number;
  pieces: InkPieces;
  reach: number;
}

export type LineOf = (slot: number) => StrokeLine | null;

/** One trail on the page. Times are in milliseconds on the clock ink ages by. */
export interface TrailAge {
  slot: number;
  /** The newest and oldest ink it has on the page. */
  newest: number;
  oldest: number;
  /** Its tip is still moving. */
  drawing: boolean;
  /** Where the newest ink ends. */
  x: number;
  y: number;
}

export interface InkSpot {
  slot: number;
  /** When the ink at this spot was drawn. */
  drawnAt: number;
}

const progressAt = ({ words }: StrokeLine, point: number) =>
  (words[point * WORDS_PER_POINT + 2] & 0xffff) / 0xffff;

/** Width at a point against the stroke's full width: both ends narrow. */
const taperAt = ({ words }: StrokeLine, point: number) => {
  const packed = words[point * WORDS_PER_POINT + 2];
  return (((packed >>> 16) & 0xff) * (packed >>> 24)) / 0xff ** 2;
};

function pointAt({ floats }: StrokeLine, point: number): Point {
  const at = point * WORDS_PER_POINT;
  return { x: floats[at], y: floats[at + 1] };
}

/** Where along its line a stroke is at `progress`, within one of its pieces. */
function placeAt(line: StrokeLine, piece: number, progress: number): Point {
  const last = line.first + line.pieces.firsts[piece + 1];
  let point = line.first + line.pieces.firsts[piece];
  while (point < last - 1 && progressAt(line, point + 1) < progress) point++;
  const from = progressAt(line, point);
  const to = progressAt(line, point + 1);
  const share =
    to > from ? Math.min(1, Math.max(0, (progress - from) / (to - from))) : 1;
  const a = pointAt(line, point);
  const b = pointAt(line, point + 1);
  return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
}

interface Found extends Pick<TrailAge, "slot" | "newest" | "oldest"> {
  /** Where the newest ink is. */
  piece: number;
}

/** Every trail with ink on the page. */
export function surveyTrails(
  timeline: InkTimeline,
  lineOf: LineOf,
): TrailAge[] {
  const trails = new Map<number, Found>();
  const note = (slot: number, piece: number, from: number, to: number) => {
    const trail = trails.get(slot);
    if (!trail) {
      trails.set(slot, { slot, piece, newest: to, oldest: from });
      return;
    }
    trail.oldest = Math.min(trail.oldest, from);
    if (to < trail.newest) return;
    trail.newest = to;
    trail.piece = piece;
  };
  for (const { slots, pieces, times, count } of [
    timeline.under,
    timeline.ink,
  ]) {
    for (let i = 0; i < count; i++) {
      if (slots[i] < 0) continue;
      note(slots[i], pieces[i], times[i * 2] * 1000, times[i * 2 + 1] * 1000);
    }
  }
  for (const { slot, piece, from, to } of timeline.wet) {
    note(slot, piece, from, to);
  }
  return [...trails.values()].flatMap(({ piece, ...trail }) => {
    const line = lineOf(trail.slot);
    if (!line) return [];
    const drawing = timeline.isDrawing(trail.slot);
    const end = drawing
      ? timeline.tipOf(trail.slot).progress
      : line.pieces.starts[piece + 1];
    return [{ ...trail, drawing, ...placeAt(line, piece, end) }];
  });
}

/** How far along a piece (0 to 1) its line is nearest to a point; null if its
 * ink doesn't come within `slack` of it. */
function shareNear(
  line: StrokeLine,
  piece: number,
  { x, y }: Point,
  slack: number,
  tip: number,
): number | null {
  const { firsts, starts } = line.pieces;
  let nearest = Infinity;
  let share: number | null = null;
  const last = line.first + firsts[piece + 1];
  for (let point = line.first + firsts[piece]; point < last; point++) {
    const from = progressAt(line, point);
    if (from > tip) break;
    const a = pointAt(line, point);
    const b = pointAt(line, point + 1);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const along =
      length > 0
        ? Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / length))
        : 0;
    const distance = (a.x + dx * along - x) ** 2 + (a.y + dy * along - y) ** 2;
    if (distance >= nearest) continue;
    const taper = taperAt(line, point);
    const width = taper + (taperAt(line, point + 1) - taper) * along;
    if (distance > (line.reach * width + slack) ** 2) continue;
    nearest = distance;
    const progress = from + (progressAt(line, point + 1) - from) * along;
    const span = starts[piece + 1] - starts[piece];
    share = span > 0 ? (progress - starts[piece]) / span : 0;
  }
  return share === null ? null : Math.min(1, Math.max(0, share));
}

/** The topmost ink within `slack` of a point. */
export function inkAt(
  timeline: InkTimeline,
  lineOf: LineOf,
  at: Point,
  slack: number,
  /** The farthest any stroke's ink reaches from its line. */
  widest: number,
): InkSpot | null {
  const { wet, ink, under } = timeline;
  for (let i = wet.length - 1; i >= 0; i--) {
    const { slot, piece, from, to } = wet[i];
    const line = lineOf(slot);
    if (!line) continue;
    const tip = timeline.isLatestPass(wet[i])
      ? timeline.tipOf(slot).progress
      : 1;
    const share = shareNear(line, piece, at, slack, tip);
    if (share !== null) return { slot, drawnAt: from + (to - from) * share };
  }
  const look = (list: InkList, i: number): InkSpot | null => {
    const { slots, pieces, bounds, times } = list;
    if (slots[i] < 0) return null;
    const box = i * 4;
    const outside = Math.max(
      bounds[box] - at.x,
      bounds[box + 1] - at.y,
      at.x - bounds[box + 2],
      at.y - bounds[box + 3],
    );
    if (outside > widest + slack) return null;
    const line = lineOf(slots[i]);
    if (!line || outside > line.reach + slack) return null;
    const share = shareNear(line, pieces[i], at, slack, 1);
    if (share === null) return null;
    const from = times[i * 2] * 1000;
    const to = times[i * 2 + 1] * 1000;
    return { slot: slots[i], drawnAt: from + (to - from) * share };
  };
  for (let i = ink.count - 1; i >= 0; i--) {
    const spot = look(ink, i);
    if (spot) return spot;
  }
  for (let i = 0; i < under.count; i++) {
    const spot = look(under, i);
    if (spot) return spot;
  }
  return null;
}
