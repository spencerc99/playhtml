// ABOUTME: Stands in for InkCanvas in tests: keeps the real order of ink, without drawing it.
// ABOUTME: Tests can ask what lies on the page, in what order, and how visible it is.

import type { InkCanvas, InkRipple } from "../InkCanvas";
import { INK_FADE, fadeAt } from "../inkFade";
import {
  buildInkGeometry,
  type InkGeometryOptions,
  type Point,
} from "../inkGeometry";
import {
  InkTimeline,
  type InkList,
  type Touch,
  type WetPiece,
} from "../inkTimeline";

export interface PageInk {
  /** Stays the same from when a piece is drawn until it is gone. */
  id: number;
  points: readonly Point[];
  piece: number;
  /** When it was drawn. */
  at: number;
  opacity: number;
  /** It lies in the ink, and won't be drawn again. */
  settled: boolean;
}

export class FakeInk {
  strokes = new Map<number, readonly Point[]>();
  timeline = new InkTimeline();
  ripples: { key: string; madeAt: number }[] = [];
  /** When each click's rings on the page were made. */
  restedRipples = new Map<string, number>();
  touches: (Touch | undefined)[] = [];
  cleared = 0;
  opacity = 1;
  private now = 0;
  private next = 0;
  private nextId = 0;
  private wetIds = new Map<WetPiece, number>();
  /** By slot and piece. */
  private inkIds = new Map<string, number>();

  setStyle() {}
  setRippleStyle() {}
  reserve() {}

  setOpacity(opacity: number) {
    this.opacity = opacity;
  }
  addStroke(points: Point[], _tone: unknown, options: InkGeometryOptions) {
    const slot = this.next++;
    this.growStroke(slot, points, options);
    return slot;
  }
  growStroke(slot: number, points: Point[], options: InkGeometryOptions) {
    this.strokes.set(slot, points);
    this.timeline.setStroke(
      slot,
      buildInkGeometry(points, { ...options, nearPx: 10 }).pieces,
    );
  }
  hasStroke(slot: number) {
    return this.strokes.has(slot);
  }
  removeStroke(slot: number) {
    this.strokes.delete(slot);
    this.timeline.removeStroke(slot);
  }
  stretch(scaleX: number, scaleY: number) {
    for (const [slot, points] of this.strokes) {
      this.strokes.set(
        slot,
        points.map(({ x, y }) => ({ x: x * scaleX, y: y * scaleY })),
      );
    }
  }
  removeAllStrokes() {
    this.strokes.clear();
    this.timeline.clear();
    this.cleared++;
  }
  beginStroke(slot: number) {
    this.timeline.begin(slot);
  }
  traceStroke(
    slot: number,
    progress: number,
    now: number,
    durationMs: number,
    touch?: Touch,
  ) {
    this.touches.push(touch);
    this.timeline.trace(slot, progress, now, durationMs, touch);
  }
  finishStroke(slot: number, now: number) {
    this.timeline.finish(slot, now);
  }
  piecesOf(slot: number) {
    return this.timeline.piecesOf(slot);
  }
  layUnder(slot: number, piece: number, from: number, to: number) {
    const before = this.timeline.under.count;
    this.timeline.layUnder(slot, piece, from, to);
    if (this.timeline.under.count > before) {
      this.inkIds.set(`${slot}|${piece}`, this.nextId++);
    }
  }
  advanceInk(now: number) {
    this.now = now;
    this.timeline.advance(now);
    const wet = new Set(this.timeline.wet);
    for (const [piece, id] of this.wetIds) {
      if (wet.has(piece)) continue;
      this.inkIds.set(`${piece.slot}|${piece.piece}`, id);
      this.wetIds.delete(piece);
    }
    for (const piece of wet) {
      if (!this.wetIds.has(piece)) this.wetIds.set(piece, this.nextId++);
    }
  }
  addRipple({ key }: InkRipple, _now: number, madeAt: number) {
    this.ripples.push({ key, madeAt });
  }
  addRestedRipple({ key }: InkRipple, madeAt: number) {
    this.restedRipples.set(key, madeAt);
  }
  clearRipples() {
    this.ripples = [];
    this.restedRipples.clear();
  }

  /** Every piece on the page, lowest first. */
  page(): PageInk[] {
    const { ink, under, wet } = this.timeline;
    const page: PageInk[] = [];
    const add = (
      id: number,
      slot: number,
      piece: number,
      at: number,
      settled: boolean,
    ) => {
      const points = this.strokes.get(slot)!;
      const opacity = this.opacity * fadeAt(this.now - at, INK_FADE);
      page.push({ id, points, piece, at, opacity, settled });
    };
    const addInk = ({ slots, pieces, times }: InkList, i: number) => {
      if (slots[i] < 0) return;
      const id = this.inkIds.get(`${slots[i]}|${pieces[i]}`)!;
      add(id, slots[i], pieces[i], times[i * 2] * 1000, true);
    };
    for (let i = under.count - 1; i >= 0; i--) addInk(under, i);
    for (let i = 0; i < ink.count; i++) addInk(ink, i);
    for (const piece of wet) {
      add(this.wetIds.get(piece)!, piece.slot, piece.piece, piece.from, false);
    }
    return page;
  }

  /** Strokes that are ink from end to end. */
  settledSlots(): number[] {
    const { ink, under } = this.timeline;
    const settled = new Map<number, number>();
    for (const list of [ink, under]) {
      for (const slot of list.slots.subarray(0, list.count)) {
        settled.set(slot, (settled.get(slot) ?? 0) + 1);
      }
    }
    return [...this.strokes.keys()].filter(
      (slot) => settled.get(slot) === this.timeline.piecesOf(slot)!.count,
    );
  }

  /** How far along its stroke the latest pass has come. */
  tipOf(slot: number): number {
    return this.timeline.tipOf(slot).progress;
  }

  asCanvas(): InkCanvas {
    return this as unknown as InkCanvas;
  }
}

/** New ink this faint may come in under the rest. */
const FAINT = 0.08;

/**
 * What changed on the page in one step that shouldn't have: ink that moved,
 * went, or became much more or less visible, or new ink that isn't on top
 * without being too faint to notice. Ink may go once the same line is drawn
 * again above it.
 */
export function suddenChanges(
  before: readonly PageInk[],
  after: readonly PageInk[],
): string[] {
  const problems: string[] = [];
  const known = new Set(before.map(({ id }) => id));
  const now = new Map(after.map((ink, at) => [ink.id, { ...ink, at }]));
  let lowest = -1;
  for (const was of before) {
    const name = `${was.points[0].x}|${was.piece}`;
    const is = now.get(was.id);
    if (!is) {
      const redrawn = after.some(
        ({ points, piece, at }) =>
          points === was.points && piece === was.piece && at > was.at,
      );
      if (!redrawn) problems.push(`${name} went`);
      continue;
    }
    if (is.at < lowest) problems.push(`${name} moved`);
    lowest = Math.max(lowest, is.at);
    if (is.opacity > was.opacity || was.opacity - is.opacity > 0.02) {
      problems.push(`${name} from ${was.opacity} to ${is.opacity}`);
    }
  }
  after.forEach(({ id, points, piece, opacity }, at) => {
    if (!known.has(id) && at < lowest && opacity > FAINT) {
      problems.push(`${points[0].x}|${piece} appeared underneath`);
    }
  });
  return problems;
}
