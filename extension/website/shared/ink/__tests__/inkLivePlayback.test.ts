// ABOUTME: Checks how live trails grow, finish and stay on the page as ink.
// ABOUTME: Runs live playback against a fake canvas that records strokes and ink.

import { beforeEach, describe, expect, it } from "vitest";
import type { TrailState } from "../../types";
import { DEFAULT_SETTINGS } from "../../components/settingsDefaults";
import { RESTING_OPACITY } from "../../components/trailPrimitives";
import { getTrailRenderer } from "../../styles/trailRenderers";
import { InkLivePlayback, SETTLE_MS } from "../inkLivePlayback";
import { FakeInk, biggestJump } from "./fakeInk";

const SETTINGS = { ...DEFAULT_SETTINGS, trailOpacity: 0.8 };
const RESTING = RESTING_OPACITY * SETTINGS.trailOpacity;
/** Past settling, a minute of being recent, and sinking. */
const LONG_AFTER = SETTLE_MS + 100_000;

function makeTrail(id: string, count: number): TrailState {
  const points = Array.from({ length: count }, (_, i) => ({ x: i * 10, y: 5 }));
  return {
    trail: {
      id,
      pid: id,
      color: "#ff6b6b",
      opacity: 1,
      points: points.map((point, i) => ({ ...point, ts: i })),
      startTime: 0,
      endTime: 1000,
      clicks: [],
    },
    startOffsetMs: 0,
    durationMs: 1000,
    variedPoints: points,
    clicksWithProgress: [],
  };
}

let ink: FakeInk;
let playback: InkLivePlayback;
let removed: string[];

function play(from: number, to: number) {
  for (let clockMs = from; clockMs <= to; clockMs += 100) {
    ink.drawn = [];
    removed.push(...playback.frame({ clockMs, showClicks: true }));
  }
}

beforeEach(() => {
  ink = new FakeInk();
  removed = [];
  playback = new InkLivePlayback(
    ink.asCanvas(),
    getTrailRenderer("color"),
    SETTINGS,
    RESTING_OPACITY,
  );
});

describe("InkLivePlayback", () => {
  it("draws a trail toward its tip, then leaves it on the page as ink", () => {
    playback.setTrails([makeTrail("a", 20)], 0);
    play(0, 200);
    expect(playback.heads).toHaveLength(1);
    expect(ink.drawn[0].state.to).toBeGreaterThan(0);
    expect(ink.drawn[0].state.to).toBeLessThan(1);

    play(300, LONG_AFTER);
    expect(playback.heads).toHaveLength(0);
    expect(removed).toEqual(["a"]);
    expect(ink.rested.get(0)).toBeCloseTo(RESTING);
  });

  it("picks up from the same place when more points arrive", () => {
    playback.setTrails([makeTrail("a", 20)], 0);
    play(0, 500);
    const drawnTo = ink.drawn[0].state.to * 19;
    playback.setTrails([makeTrail("a", 40)], 500);
    play(500, 500);
    expect(ink.drawn).toHaveLength(1);
    expect(ink.drawn[0].state.to * 39).toBeCloseTo(drawnTo, 1);
    expect(ink.strokes.get(0)).toHaveLength(40);
  });

  it("starts a new stretch where the last ended when someone comes back", () => {
    playback.setTrails([makeTrail("a", 20)], 0);
    const back = SETTLE_MS + 20_000;
    play(0, back);
    playback.setTrails([makeTrail("a", 30)], back);
    play(back, back + 100);
    expect(ink.strokes.size).toBe(2);
    expect(ink.strokes.get(1)![0]).toEqual(ink.strokes.get(0)!.at(-1));
    // Still recent, so the first stretch is drawn too, fainter.
    expect(ink.opacityOf(0)).toBeCloseTo(0.4);
    expect(ink.opacityOf(1)).toBeCloseTo(0.8);

    play(back + 200, back + LONG_AFTER);
    expect(ink.rested.size).toBe(2);
    expect(removed).toEqual(["a"]);
  });

  it("does not redraw a trail that is ink while its data lingers", () => {
    playback.setTrails([makeTrail("a", 20)], 0);
    play(0, LONG_AFTER);
    playback.setTrails([makeTrail("a", 20)], LONG_AFTER);
    play(LONG_AFTER, LONG_AFTER + 1000);
    expect(ink.strokes.size).toBe(1);

    // It carries on from its end if the lingering data grows.
    playback.setTrails([makeTrail("a", 25)], LONG_AFTER + 1000);
    expect(ink.strokes.get(1)).toHaveLength(6);
  });

  it("finishes drawing a trail that is dropped from the data, and keeps it", () => {
    playback.setTrails([makeTrail("a", 20)], 0);
    play(0, 200);
    playback.setTrails([], 200);
    play(300, 400);
    expect(ink.drawn[0].state.to).toBeLessThan(1);
    play(500, LONG_AFTER);
    expect(ink.rested.size).toBe(1);
  });

  it("moves a trail's strokes when the page changes size", () => {
    playback.setTrails([makeTrail("a", 20)], 0);
    play(0, 200);
    const wider = makeTrail("a", 20);
    wider.variedPoints = wider.variedPoints.map(({ x, y }) => ({ x: x * 2, y: y * 2 }));
    playback.setTrails([wider], 200);
    expect(ink.strokes.get(0)).toEqual(wider.variedPoints);
  });

  it("sinks older trails early when many finish at once", () => {
    const crowd = Array.from({ length: 80 }, (_, i) => makeTrail(`p${i}`, 20));
    playback.setTrails(crowd, 0);
    play(0, SETTLE_MS + 30_000);
    expect(ink.rested.size).toBe(20);
    play(SETTLE_MS + 30_100, LONG_AFTER);
    expect(ink.rested.size).toBe(80);
  });

  it("sinks a crowd's trails faster, so few are left to redraw", () => {
    const crowd = Array.from({ length: 1000 }, (_, i) => makeTrail(`c${i}`, 5));
    playback.setTrails(crowd, 0);
    play(0, SETTLE_MS + 5000);
    // The newest stay half visible for their minute; the rest are ink by now.
    expect(ink.rested.size).toBeGreaterThan(900);
    expect(ink.drawn.length).toBeLessThan(100);
  });

  it.each([RESTING_OPACITY, 0.5, 1])(
    "never changes a stroke in one step once it is drawn (finished at %s)",
    (finishedOpacity) => {
      playback.setFinishedOpacity(finishedOpacity);
      const people = Array.from({ length: 6 }, (_, i) =>
        makeTrail(`p${i}`, 20 + i * 30),
      );
      playback.setTrails(people, 0);
      play(0, 100);
      let before = ink.weightsWhereAllCross();
      for (let clockMs = 200; clockMs < LONG_AFTER; clockMs += 100) {
        play(clockMs, clockMs);
        const after = ink.weightsWhereAllCross();
        expect(biggestJump(before, after)).toBeLessThan(0.1);
        before = after;
      }
      expect(ink.rested.size).toBe(6);
      expect(ink.rested.get(0)).toBeCloseTo(
        finishedOpacity * SETTINGS.trailOpacity,
      );
    },
  );
});
