// ABOUTME: Checks that ink stacks in the order it was drawn and never changes in one step.
// ABOUTME: Follows pieces from wet to dry, across crossings, second passes and trails that arrive late.

import { beforeEach, describe, expect, it } from "vitest";
import { buildInkGeometry } from "../inkGeometry";
import { ARRIVE_MS, DRY_MS, InkTimeline, TAPER_MS } from "../inkTimeline";

const LENGTH_MS = 4000;
const LASTING = 0.5;

const line = Array.from({ length: 81 }, (_, i) => ({ x: i * 10, y: 0 }));
const { pieces } = buildInkGeometry(line, { msPerPoint: LENGTH_MS / 80 });

let timeline: InkTimeline;
let replaced: number[];

/** Every piece on the page, lowest first. */
function stack(): { slot: number; piece: number }[] {
  const ink = Array.from({ length: timeline.inkCount }, (_, i) => ({
    slot: timeline.slots[i],
    piece: timeline.pieces[i],
  })).filter(({ slot }) => slot >= 0);
  return [...ink, ...timeline.wet.map(({ slot, piece }) => ({ slot, piece }))];
}

/** Draws strokes that start at these times, up to `until`. */
function draw(starts: number[], until: number, from = 0) {
  for (let now = from; now <= until; now += 50) {
    starts.forEach((start, slot) => {
      if (now < start) return;
      if (now >= start + LENGTH_MS) {
        timeline.trace(slot, 1, start + LENGTH_MS, LENGTH_MS);
        timeline.finish(slot, start + LENGTH_MS);
      } else {
        timeline.trace(slot, (now - start) / LENGTH_MS, now, LENGTH_MS);
      }
    });
    timeline.advance(now);
  }
}

beforeEach(() => {
  replaced = [];
  timeline = new InkTimeline((index) => replaced.push(index));
  timeline.setLasting(LASTING);
  for (const slot of [0, 1, 2]) timeline.setStroke(slot, pieces);
});

describe("InkTimeline", () => {
  it("stacks each part of a line by when it was drawn, not when the line began", () => {
    draw([0, 1000], 6000);
    const order = stack();
    const place = (slot: number, piece: number) =>
      order.findIndex((other) => other.slot === slot && other.piece === piece);
    const last = pieces.count - 1;
    // The second line covers the start of the first...
    expect(place(1, 0)).toBeGreaterThan(place(0, 0));
    // ...and the end of the first, drawn later still, covers its start.
    expect(place(0, last)).toBeGreaterThan(place(1, 0));
    const drawnAt = order.map(
      ({ slot, piece }) => slot * 1000 + pieces.starts[piece] * LENGTH_MS,
    );
    expect(drawnAt).toEqual([...drawnAt].sort((a, b) => a - b));
  });

  it("never moves a piece once it is down", () => {
    let before = stack();
    for (let now = 0; now < 16_000; now += 50) {
      draw([0, 700, 1900], now, now);
      const after = stack();
      expect(after.slice(0, before.length)).toEqual(before);
      before = after;
    }
    expect(timeline.wet).toHaveLength(0);
    expect(timeline.inkCount).toBe(pieces.count * 3);
  });

  it("dries every piece smoothly to its lasting opacity before it turns to ink", () => {
    const seen = new Map<number, number>();
    for (let now = 0; now < 14_000; now += 50) {
      draw([0], now, now);
      const wet = new Set<number>();
      for (const piece of timeline.wet) {
        const [opacity] = timeline.opacityOf(piece);
        const before = seen.get(piece.piece) ?? 1;
        expect(Math.abs(opacity - before)).toBeLessThan(0.05);
        seen.set(piece.piece, opacity);
        wet.add(piece.piece);
      }
      for (const [piece, opacity] of seen) {
        if (!wet.has(piece)) expect(opacity).toBeLessThan(LASTING + 0.05);
      }
    }
  });

  it("turns ink that doesn't fade to tiles at once, all but the tip", () => {
    timeline.setLasting(1);
    draw([0], 3000);
    expect(timeline.wet.length).toBeLessThan(5);
    expect(timeline.inkCount).toBeGreaterThan(8);
  });

  it("puts a line drawn again on top, and lets go of its old ink", () => {
    draw([0, 1000], 14_000);
    timeline.begin(0);
    draw([20_000], 34_000, 20_000);
    const order = stack();
    expect(order).toHaveLength(pieces.count * 2);
    expect(order.slice(-pieces.count).every(({ slot }) => slot === 0)).toBe(
      true,
    );
    expect(replaced).toHaveLength(pieces.count);
  });

  it("keeps newer ink waiting on top while older ink is laid", () => {
    timeline.setLasting(1);
    timeline.holding = true;
    draw([0], 8000);
    expect(timeline.inkCount).toBe(0);
    timeline.lay(1, 0);
    timeline.holding = false;
    timeline.advance(8100);
    expect(stack()[0]).toEqual({ slot: 1, piece: 0 });
    expect(timeline.inkCount).toBe(pieces.count + 1);
  });

  it("fades a line that arrives late in, rather than down", () => {
    timeline.trace(0, 1, 0, 1, undefined, true);
    timeline.finish(0, 0);
    timeline.advance(0);
    expect(timeline.opacityOf(timeline.wet[0])[0]).toBeCloseTo(0, 2);
    timeline.advance(ARRIVE_MS / 2);
    expect(timeline.opacityOf(timeline.wet[0])[0]).toBeCloseTo(LASTING / 2, 2);
    timeline.advance(ARRIVE_MS + 50);
    expect(timeline.inkCount).toBe(pieces.count);
  });

  it("doesn't let someone holding still keep everyone's ink wet", () => {
    for (let now = 0; now < DRY_MS * 2 + LENGTH_MS; now += 50) {
      timeline.trace(0, 0.1, now, LENGTH_MS);
      timeline.trace(1, Math.min(1, now / LENGTH_MS), now, LENGTH_MS);
      if (now >= LENGTH_MS) timeline.finish(1, LENGTH_MS);
      timeline.advance(now);
    }
    expect(timeline.wet.length).toBeGreaterThan(0);
    expect(timeline.wet.every(({ slot }) => slot === 0)).toBe(true);
  });

  it("leaves a line that was cut short where it stopped", () => {
    draw([0], 2000);
    timeline.finish(0, 2000);
    timeline.advance(2000 + DRY_MS + TAPER_MS + 200);
    expect(timeline.wet).toHaveLength(0);
    expect(timeline.tipOf(0).progress).toBeCloseTo(0.5);
    expect(timeline.inkCount).toBeLessThan(pieces.count);
  });

  it("closes the gaps old ink leaves, keeping the order", () => {
    timeline.setLasting(1);
    for (let pass = 0; pass < 300; pass++) {
      for (let piece = 0; piece < pieces.count; piece++) timeline.lay(0, piece);
    }
    timeline.lay(1, 0);
    const before = stack();
    const left = timeline.compact()!;
    expect(stack()).toEqual(before);
    expect(timeline.inkCount).toBe(pieces.count + 1);
    expect(left(pieces.count * 299)).toBe(0);
    expect(left(pieces.count * 300 + 1)).toBe(pieces.count + 1);
  });
});
