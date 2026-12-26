// ABOUTME: Stands in for InkCanvas in tests: keeps the real order of ink, without drawing it.
// ABOUTME: Tests can ask what lies on the page, in what order, and how visible it is.

import type { InkCanvas, InkRipple } from "../InkCanvas";
import {
  buildInkGeometry,
  type InkGeometryOptions,
  type Point,
} from "../inkGeometry";
import { InkTimeline, type Touch, type WetPiece } from "../inkTimeline";

export interface PageInk {
  /** Stays the same from when a piece is drawn until it is gone. */
  id: number;
  points: readonly Point[];
  piece: number;
  opacity: number;
  dry: boolean;
}

export class FakeInk {
  strokes = new Map<number, readonly Point[]>();
  timeline = new InkTimeline();
  ripples: { ripple: InkRipple; replay: boolean }[] = [];
  restedRipples: InkRipple[] = [];
  touches: (Touch | undefined)[] = [];
  cleared = 0;
  fresh = 1;
  lasting = 1;
  private next = 0;
  private nextId = 0;
  private wetIds = new Map<WetPiece, number>();
  /** By slot and piece. */
  private dryIds = new Map<string, number>();

  setStyle() {}
  setRippleStyle() {}
  reserve() {}

  setOpacity(fresh: number, lasting: number) {
    this.fresh = fresh;
    this.lasting = lasting;
    this.timeline.setLasting(lasting / fresh);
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
    arriving?: boolean,
  ) {
    this.touches.push(touch);
    this.timeline.trace(slot, progress, now, durationMs, touch, arriving);
  }
  finishStroke(slot: number, now: number) {
    this.timeline.finish(slot, now);
  }
  piecesOf(slot: number) {
    return this.timeline.piecesOf(slot);
  }
  layPiece(slot: number, piece: number) {
    this.timeline.lay(slot, piece);
    this.dryIds.set(`${slot}|${piece}`, this.nextId++);
  }
  holdInk(holding: boolean) {
    this.timeline.holding = holding;
  }
  advanceInk(now: number) {
    this.timeline.advance(now);
    const wet = new Set(this.timeline.wet);
    for (const [piece, id] of this.wetIds) {
      if (wet.has(piece)) continue;
      this.dryIds.set(`${piece.slot}|${piece.piece}`, id);
      this.wetIds.delete(piece);
    }
    for (const piece of wet) {
      if (!this.wetIds.has(piece)) this.wetIds.set(piece, this.nextId++);
    }
  }
  addRipple(ripple: InkRipple, _now: number, replay = false) {
    this.ripples.push({ ripple, replay });
  }
  addRestedRipple(ripple: InkRipple) {
    this.restedRipples.push(ripple);
  }
  clearRipples() {
    this.ripples = [];
    this.restedRipples = [];
  }

  /** Every piece on the page, lowest first. */
  page(): PageInk[] {
    const { timeline } = this;
    const page: PageInk[] = [];
    for (let i = 0; i < timeline.inkCount; i++) {
      const slot = timeline.slots[i];
      const points = this.strokes.get(slot);
      if (!points) continue;
      const piece = timeline.pieces[i];
      const id = this.dryIds.get(`${slot}|${piece}`)!;
      page.push({ id, points, piece, opacity: this.lasting, dry: true });
    }
    for (const wet of timeline.wet) {
      page.push({
        id: this.wetIds.get(wet)!,
        points: this.strokes.get(wet.slot)!,
        piece: wet.piece,
        opacity: timeline.opacityOf(wet)[0] * this.fresh,
        dry: false,
      });
    }
    return page;
  }

  /** Strokes whose every piece is dry. */
  drySlots(): number[] {
    const { timeline } = this;
    return [...this.strokes.keys()].filter((slot) => {
      const { count } = timeline.piecesOf(slot)!;
      let dry = 0;
      for (let i = 0; i < timeline.inkCount; i++) {
        if (timeline.slots[i] === slot) dry++;
      }
      return dry === count;
    });
  }

  /** How far along its stroke the latest pass has come. */
  tipOf(slot: number): number {
    return this.timeline.tipOf(slot).progress;
  }

  asCanvas(): InkCanvas {
    return this as unknown as InkCanvas;
  }
}

/**
 * What changed on the page in one step that shouldn't have: ink that moved,
 * went, or became much more or less visible, or new ink that isn't on top. Dry
 * ink may go once the same line is drawn again and dry above it.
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
        ({ points, piece, dry }) =>
          dry && points === was.points && piece === was.piece,
      );
      if (!redrawn) problems.push(`${name} went`);
      continue;
    }
    if (is.at < lowest) problems.push(`${name} moved`);
    lowest = Math.max(lowest, is.at);
    if (Math.abs(is.opacity - was.opacity) > 0.05) {
      problems.push(`${name} from ${was.opacity} to ${is.opacity}`);
    }
  }
  after.forEach(({ id, points, piece }, at) => {
    if (!known.has(id) && at < lowest) {
      problems.push(`${points[0].x}|${piece} appeared underneath`);
    }
  });
  return problems;
}
