// ABOUTME: Stands in for InkCanvas in tests: records what playback puts on the page.
// ABOUTME: Tests can ask which strokes are ink, at what opacity, and what this frame drew.

import type { InkCanvas, InkRipple, StrokeState } from "../InkCanvas";
import type { Point } from "../inkGeometry";

/** The biggest change in how much of any one stroke shows. */
export function biggestJump(
  before: Map<Point[], number>,
  after: Map<Point[], number>,
): number {
  let biggest = 0;
  for (const points of new Set([...before.keys(), ...after.keys()])) {
    const change = (after.get(points) ?? 0) - (before.get(points) ?? 0);
    biggest = Math.max(biggest, Math.abs(change));
  }
  return biggest;
}

export class FakeInk {
  strokes = new Map<number, Point[]>();
  rested = new Map<number, number>();
  drawn: { slot: number; active: boolean; state: StrokeState }[] = [];
  ripples: { ripple: InkRipple; replay: boolean }[] = [];
  restedRipples: InkRipple[] = [];
  cleared = 0;
  private next = 0;

  setStyle() {}
  setRippleStyle() {}
  reserve() {}

  addStroke(points: Point[]) {
    this.strokes.set(this.next, points);
    return this.next++;
  }
  updateStroke(slot: number, points: Point[]) {
    this.strokes.set(slot, points);
  }
  removeStroke(slot: number) {
    this.strokes.delete(slot);
    this.rested.delete(slot);
  }
  removeAllStrokes() {
    this.strokes.clear();
    this.rested.clear();
    this.cleared++;
  }
  rest(slot: number, opacity: number) {
    if (this.rested.has(slot)) throw new Error(`stroke ${slot} rested twice`);
    this.rested.set(slot, opacity);
  }
  scaleRested(factor: number) {
    for (const [slot, opacity] of this.rested) {
      this.rested.set(slot, opacity * factor);
    }
  }
  drawStroke(slot: number, state: StrokeState) {
    this.drawn.push({ slot, active: false, state });
  }
  drawActiveStroke(slot: number, state: StrokeState) {
    this.drawn.push({ slot, active: true, state });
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

  /** How dark a stroke reads: its ink with this frame's strokes painted over. */
  opacityOf(slot: number): number {
    return this.drawn
      .filter((stroke) => stroke.slot === slot)
      .reduce(
        (under, { state }) => under + state.opacity * (1 - under),
        this.rested.get(slot) ?? 0,
      );
  }

  /**
   * How much of each stroke shows where all of them cross, given what is
   * painted over it. A stroke that changes depth or opacity in one step shows
   * up here as a jump.
   */
  weightsWhereAllCross(): Map<Point[], number> {
    const under = this.drawn.filter(({ active }) => !active);
    const over = this.drawn.filter(({ active }) => active);
    const layers: [slot: number, opacity: number][] = [
      ...this.rested,
      ...[...under, ...over].map(
        ({ slot, state }): [number, number] => [slot, state.opacity],
      ),
    ];
    const weights = new Map<Point[], number>();
    let uncovered = 1;
    for (const [slot, opacity] of layers.reverse()) {
      const points = this.strokes.get(slot)!;
      weights.set(points, (weights.get(points) ?? 0) + opacity * uncovered);
      uncovered *= 1 - opacity;
    }
    return weights;
  }

  asCanvas(): InkCanvas {
    return this as unknown as InkCanvas;
  }
}
