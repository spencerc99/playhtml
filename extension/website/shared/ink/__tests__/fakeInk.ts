// ABOUTME: Stands in for InkCanvas in tests: records what playback puts on the page.
// ABOUTME: Tests can ask which strokes are ink, at what opacity, and what this frame drew.

import type { InkCanvas, InkRipple, StrokeState } from "../InkCanvas";
import type { Point } from "../inkGeometry";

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
  strokeArea = (slot: number) => (this.strokes.get(slot)?.length ?? 0) * 100;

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

  asCanvas(): InkCanvas {
    return this as unknown as InkCanvas;
  }
}
