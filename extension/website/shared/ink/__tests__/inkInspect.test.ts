// ABOUTME: Checks what the fade inspector reads off the page: which trail is where, and how old it is.
// ABOUTME: Follows a trail while it is drawn, at rest, drawn again, and under another.

import { beforeEach, describe, expect, it } from "vitest";
import { buildInkGeometry } from "../inkGeometry";
import { inkAt, surveyTrails, type LineOf } from "../inkInspect";
import { InkTimeline, TAPER_MS } from "../inkTimeline";

const LENGTH_MS = 4000;
const REACH = 3;

const options = { msPerPoint: LENGTH_MS / 80 };
/** 800 px from left to right, and the same from top to bottom through its middle. */
const lines = [
  buildInkGeometry(
    Array.from({ length: 81 }, (_, i) => ({ x: i * 10, y: 0 })),
    options,
  ),
  buildInkGeometry(
    Array.from({ length: 81 }, (_, i) => ({ x: 405, y: i * 10 - 400 })),
    options,
  ),
];
const lineOf: LineOf = (slot) => {
  const { words, pieces } = lines[slot];
  const floats = new Float32Array(words.buffer);
  return { floats, words, first: 0, pieces, reach: REACH };
};

let timeline: InkTimeline;

/** Draws a line that starts at `start`, up to `until`. */
function draw(slot: number, start: number, until: number) {
  timeline.begin(slot);
  for (let now = start; now <= until; now += 50) {
    const progress = Math.min(1, (now - start) / LENGTH_MS);
    timeline.trace(slot, progress, Math.min(now, start + LENGTH_MS), LENGTH_MS);
    if (progress === 1) timeline.finish(slot, start + LENGTH_MS);
    timeline.advance(now);
  }
}

const spotAt = (x: number, y: number, slack = 0) =>
  inkAt(timeline, lineOf, { x, y }, slack, REACH);

beforeEach(() => {
  timeline = new InkTimeline();
  lines.forEach(({ pieces }, slot) => timeline.setStroke(slot, pieces));
});

describe("surveyTrails", () => {
  it("follows the tip of a trail being drawn", () => {
    draw(0, 0, 2000);
    const [trail] = surveyTrails(timeline, lineOf);
    expect(trail.drawing).toBe(true);
    expect(trail.x).toBeCloseTo(400, -1);
    expect(trail.oldest).toBeCloseTo(0, -1);
  });

  it("gives a finished trail the times of both its ends", () => {
    draw(0, 1000, 1000 + LENGTH_MS + TAPER_MS + 200);
    const [trail, ...others] = surveyTrails(timeline, lineOf);
    expect(others).toEqual([]);
    expect(trail).toMatchObject({ slot: 0, drawing: false, x: 800, y: 0 });
    expect(trail.oldest).toBeCloseTo(1000, -1);
    expect(trail.newest).toBeCloseTo(1000 + LENGTH_MS, -1);
  });

  it("puts a trail drawn again back at its new tip", () => {
    draw(0, 0, LENGTH_MS + TAPER_MS + 200);
    draw(0, 20_000, 21_000);
    const [trail] = surveyTrails(timeline, lineOf);
    expect(trail.drawing).toBe(true);
    expect(trail.x).toBeCloseTo(200, -1);
  });
});

describe("inkAt", () => {
  it("knows when each spot along a trail was drawn", () => {
    draw(0, 0, LENGTH_MS + TAPER_MS + 200);
    for (const x of [100, 400, 700]) {
      const spot = spotAt(x, 0)!;
      expect(spot.slot).toBe(0);
      expect(Math.abs(spot.drawnAt - (x / 800) * LENGTH_MS)).toBeLessThan(60);
    }
  });

  it("finds the trail on top where two cross", () => {
    draw(0, 0, LENGTH_MS + TAPER_MS + 200);
    draw(1, 10_000, 10_000 + LENGTH_MS + TAPER_MS + 200);
    expect(spotAt(405, 0)?.slot).toBe(1);
    expect(spotAt(300, 0)?.slot).toBe(0);
    draw(0, 20_000, 20_000 + LENGTH_MS + TAPER_MS + 200);
    expect(spotAt(405, 0)?.slot).toBe(0);
  });

  it("finds older ink only where nothing lies over it", () => {
    draw(0, 0, LENGTH_MS + TAPER_MS + 200);
    const { pieces } = lines[1];
    for (let piece = pieces.count - 1; piece >= 0; piece--) {
      timeline.layUnder(1, piece, -5000, -4900);
    }
    expect(spotAt(405, 0)?.slot).toBe(0);
    expect(spotAt(405, 200)?.slot).toBe(1);
    expect(spotAt(405, 200)!.drawnAt).toBeLessThan(-4800);
  });

  it("narrows with the ends of a trail", () => {
    draw(0, 0, LENGTH_MS + TAPER_MS + 200);
    expect(spotAt(1, REACH - 1)).toBeNull();
    expect(spotAt(400, REACH - 1)).not.toBeNull();
    expect(spotAt(799, REACH - 1)).toBeNull();
  });

  it("finds nothing past the edge of the ink, or where a trail has yet to go", () => {
    draw(0, 0, 2000);
    expect(spotAt(200, REACH - 1)).not.toBeNull();
    expect(spotAt(200, REACH + 2)).toBeNull();
    expect(spotAt(200, REACH + 2, 4)).not.toBeNull();
    expect(spotAt(600, 0)).toBeNull();
  });
});
