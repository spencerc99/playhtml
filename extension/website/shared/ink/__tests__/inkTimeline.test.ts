// ABOUTME: Checks that ink stacks in the order it was drawn and never changes in one step.
// ABOUTME: Follows pieces from moving tip to ink, across crossings, second passes and older ink.

import { beforeEach, describe, expect, it } from "vitest";
import { buildInkGeometry } from "../inkGeometry";
import { InkTimeline, TAPER_MS, type InkList } from "../inkTimeline";

const LENGTH_MS = 4000;

const line = Array.from({ length: 81 }, (_, i) => ({ x: i * 10, y: 0 }));
const { pieces } = buildInkGeometry(line, { msPerPoint: LENGTH_MS / 80 });

let timeline: InkTimeline;

/** Every piece on the page, lowest first. */
function stack(): { slot: number; piece: number }[] {
  const { ink, under, wet } = timeline;
  const pieceAt =
    ({ slots, pieces }: InkList) =>
    (_: unknown, i: number) => ({
      slot: slots[i],
      piece: pieces[i],
    });
  return [
    ...Array.from({ length: under.count }, pieceAt(under)).reverse(),
    ...Array.from({ length: ink.count }, pieceAt(ink)),
    ...wet.map(({ slot, piece }) => ({ slot, piece })),
  ].filter(({ slot }) => slot >= 0);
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
  timeline = new InkTimeline();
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
    expect(timeline.ink.count).toBe(pieces.count * 3);
  });

  it("turns everything but the tip to ink at once, as old as it is", () => {
    draw([0], 3000);
    const { ink, wet } = timeline;
    expect(wet.length).toBeLessThan(5);
    expect(ink.count).toBeGreaterThan(8);
    for (let i = 0; i < ink.count; i++) {
      const drawnAt = (pieces.starts[ink.pieces[i]] * LENGTH_MS) / 1000;
      expect(ink.times[i * 2]).toBeCloseTo(drawnAt, 3);
      expect(ink.times[i * 2 + 1]).toBeGreaterThan(ink.times[i * 2]);
    }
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
  });

  it("puts older ink under everything, newest first", () => {
    draw([0], 8000);
    timeline.layUnder(1, 1, -200, -100);
    timeline.layUnder(1, 0, -300, -200);
    const order = stack();
    expect(order.slice(0, 2)).toEqual([
      { slot: 1, piece: 0 },
      { slot: 1, piece: 1 },
    ]);
    expect(order[2]).toEqual({ slot: 0, piece: 0 });
  });

  it("doesn't put an old copy under a piece already on the page", () => {
    draw([0], 8000);
    timeline.layUnder(0, 0, -300, -200);
    expect(timeline.under.count).toBe(0);
  });

  it("doesn't let someone holding still hold up everyone's ink", () => {
    for (let now = 0; now < 12_000 + LENGTH_MS; now += 50) {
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
    timeline.advance(2000 + TAPER_MS + 200);
    expect(timeline.wet).toHaveLength(0);
    expect(timeline.tipOf(0).progress).toBeCloseTo(0.5);
    expect(timeline.ink.count).toBeLessThan(pieces.count);
  });

  it("closes the gaps old ink leaves, keeping the order", () => {
    timeline.layUnder(1, 0, -300, -200);
    for (let pass = 0; pass < 300; pass++) {
      const start = pass * 10_000;
      timeline.begin(0);
      timeline.trace(0, 1, start + LENGTH_MS, LENGTH_MS);
      timeline.finish(0, start + LENGTH_MS);
      timeline.advance(start + LENGTH_MS + TAPER_MS);
    }
    const before = stack();
    const left = timeline.compact()!;
    expect(stack()).toEqual(before);
    expect(timeline.ink.count).toBe(pieces.count);
    expect(timeline.under.count).toBe(1);
    expect(left.ink(pieces.count * 299)).toBe(0);
    expect(left.ink(pieces.count * 300)).toBe(pieces.count);
    // Drawn again, a piece still finds its old place.
    timeline.begin(0);
    timeline.trace(0, 1, 4_000_000, LENGTH_MS);
    timeline.finish(0, 4_000_000);
    timeline.advance(4_000_000 + TAPER_MS);
    expect(stack()).toEqual(before);
  });
});
