// ABOUTME: Checks how live trails grow, finish and stay on the page as ink.
// ABOUTME: Runs live playback against a fake canvas that keeps the order of the ink without drawing it.

import { beforeEach, describe, expect, it } from "vitest";
import type { TrailState } from "../../types";
import { DEFAULT_SETTINGS } from "../../components/settingsDefaults";
import { RESTING_OPACITY } from "../../components/trailPrimitives";
import { getTrailRenderer } from "../../styles/trailRenderers";
import { InkLivePlayback, SETTLE_MS } from "../inkLivePlayback";
import { DRY_MS } from "../inkTimeline";
import { FakeInk, suddenChanges, type PageInk } from "./fakeInk";

const SETTINGS = { ...DEFAULT_SETTINGS, trailOpacity: 0.8 };
const RESTING = RESTING_OPACITY * SETTINGS.trailOpacity;
/** Past settling and drying. */
const LONG_AFTER = SETTLE_MS + 20_000;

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
    expect(ink.tipOf(0)).toBeGreaterThan(0);
    expect(ink.tipOf(0)).toBeLessThan(1);

    play(300, LONG_AFTER);
    expect(playback.heads).toHaveLength(0);
    expect(removed).toEqual(["a"]);
    expect(ink.drySlots()).toEqual([0]);
    expect(ink.page()[0].opacity).toBeCloseTo(RESTING);
  });

  it("picks up from the same place when more points arrive", () => {
    playback.setTrails([makeTrail("a", 20)], 0);
    play(0, 500);
    const drawnTo = ink.tipOf(0) * 19;
    playback.setTrails([makeTrail("a", 40)], 500);
    play(500, 500);
    expect(ink.strokes.size).toBe(1);
    expect(ink.tipOf(0) * 39).toBeCloseTo(drawnTo, 1);
    expect(ink.strokes.get(0)).toHaveLength(40);
  });

  it("carries the same line on after someone pauses", () => {
    playback.setTrails([makeTrail("a", 20)], 0);
    play(0, 5000);
    const before = ink.page().length;
    playback.setTrails([makeTrail("a", 40)], 5000);
    play(5000, 5100);
    expect(ink.strokes.size).toBe(1);
    expect(ink.page().length).toBeGreaterThanOrEqual(before);
    expect(ink.page().length).toBeLessThan(before + 3);
    play(5200, LONG_AFTER);
    expect(ink.drySlots()).toEqual([0]);
  });

  it("starts a new stretch where the last ended when someone comes back", () => {
    playback.setTrails([makeTrail("a", 20)], 0);
    const back = SETTLE_MS + 20_000;
    play(0, back);
    playback.setTrails([makeTrail("a", 30)], back);
    play(back, back + 100);
    expect(ink.strokes.size).toBe(2);
    expect(ink.strokes.get(1)![0]).toEqual(ink.strokes.get(0)!.at(-1));

    play(back + 200, back + LONG_AFTER);
    expect(ink.drySlots()).toEqual([0, 1]);
    expect(removed).toEqual(["a", "a"]);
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
    expect(ink.tipOf(0)).toBeLessThan(1);
    play(500, LONG_AFTER);
    expect(ink.drySlots()).toEqual([0]);
  });

  it("starts another stroke for points that come after the page changed size", () => {
    playback.setTrails([makeTrail("a", 20)], 0);
    play(0, 200);
    const wider = (count: number) => {
      const trail = makeTrail("a", count);
      const variedPoints = trail.variedPoints.map(({ x, y }) => ({
        x: x * 2,
        y: y * 2,
      }));
      return { ...trail, variedPoints };
    };
    playback.setTrails([wider(20)], 200);
    play(200, 300);
    expect(ink.strokes.size).toBe(1);
    playback.setTrails([wider(30)], 300);
    play(300, 400);
    expect(ink.strokes.size).toBe(2);
    expect(ink.strokes.get(1)![0]).toEqual({ x: 380, y: 10 });
  });

  it("dries a crowd's ink, so little is left to redraw", () => {
    const crowd = Array.from({ length: 1000 }, (_, i) => makeTrail(`c${i}`, 5));
    playback.setTrails(crowd, 0);
    play(0, DRY_MS + 3000);
    expect(ink.timeline.wet).toHaveLength(0);
    expect(ink.drySlots()).toHaveLength(1000);
  });

  it.each([RESTING_OPACITY, 0.5, 1])(
    "never changes ink in one step once it is drawn (dry at %s)",
    (finishedOpacity) => {
      playback.setFinishedOpacity(finishedOpacity);
      const people = Array.from({ length: 6 }, (_, i) =>
        makeTrail(`p${i}`, 20 + i * 30),
      );
      let before: PageInk[] = [];
      playback.setTrails(people, 0);
      for (let clockMs = 0; clockMs < LONG_AFTER; clockMs += 100) {
        play(clockMs, clockMs);
        const after = ink.page();
        expect(suddenChanges(before, after)).toEqual([]);
        before = after;
      }
      expect(ink.drySlots()).toHaveLength(6);
      expect(ink.page()[0].opacity).toBeCloseTo(
        finishedOpacity * SETTINGS.trailOpacity,
      );
    },
  );
});
