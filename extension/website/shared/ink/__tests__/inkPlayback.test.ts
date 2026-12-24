// ABOUTME: Checks that looping trails never leave the page: across restarts, refreshes and chapters.
// ABOUTME: Runs playback against a fake canvas that records strokes and ink.

import { beforeEach, describe, expect, it } from "vitest";
import type { TrailState } from "../../types";
import { DEFAULT_SETTINGS } from "../../components/settingsDefaults";
import { RESTING_OPACITY } from "../../components/trailPrimitives";
import { getTrailRenderer } from "../../styles/trailRenderers";
import { InkPlayback, restingOpacityFor } from "../inkPlayback";
import { FakeInk } from "./fakeInk";

const LOOP_MS = 60_000;
const SETTINGS = { ...DEFAULT_SETTINGS, trailOpacity: 0.8 };
const RESTING = RESTING_OPACITY * SETTINGS.trailOpacity;

function makeTrail(index: number, prefix = "a", clickAt?: number): TrailState {
  const points = Array.from({ length: 10 }, (_, i) => ({
    x: index * 100 + i * 10,
    y: 500 + index * 7 + i,
  }));
  const id = `${prefix}${index}`;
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
    startOffsetMs: index * 1000,
    durationMs: 1000,
    variedPoints: points,
    clicksWithProgress:
      clickAt === undefined ? [] : [{ x: 0, y: 0, ts: 1, progress: clickAt }],
  };
}

let ink: FakeInk;
let playback: InkPlayback;

function play(from: number, to: number, wrapped = false) {
  for (let ms = from; ms <= to; ms += 100) {
    ink.drawn = [];
    playback.frame({
      loopedMs: ms,
      wrapped: wrapped && ms === from,
      now: ms,
      showClicks: true,
    });
  }
}

beforeEach(() => {
  ink = new FakeInk();
  playback = new InkPlayback(
    ink.asCanvas(),
    getTrailRenderer("color"),
    SETTINGS,
  );
});

describe("InkPlayback", () => {
  const trails = Array.from({ length: 12 }, (_, i) => makeTrail(i));

  it("turns trails into ink once newer ones push them out, and removes none", () => {
    playback.setTrails(trails, 3, LOOP_MS);
    play(0, 40_000);
    expect(ink.rested.size).toBe(9);
    play(40_100, LOOP_MS - 100);
    play(0, 40_000, true);
    // The last three never got pushed out: they hold until they are redrawn.
    expect(ink.strokes.size).toBe(12);
    expect(ink.rested.size).toBeGreaterThanOrEqual(9);
    for (const slot of ink.strokes.keys()) {
      expect(ink.opacityOf(slot)).toBeGreaterThanOrEqual(RESTING - 1e-6);
    }
  });

  it("draws a replayed trail at full strength over its own ink, not darker", () => {
    playback.setTrails(trails, 3, LOOP_MS);
    play(0, LOOP_MS - 100);
    play(0, 500, true);
    expect(ink.rested.has(0)).toBe(true);
    expect(ink.opacityOf(0)).toBeCloseTo(SETTINGS.trailOpacity);
  });

  it("keeps ink in place when the data is refreshed with more trails", () => {
    playback.setTrails(trails, 3, LOOP_MS);
    play(0, 40_000);
    const before = new Map(ink.rested);
    playback.setTrails([...trails, makeTrail(12), makeTrail(13)], 3, LOOP_MS);
    play(0, 0);
    expect(ink.cleared).toBe(1);
    for (const slot of before.keys()) expect(ink.rested.has(slot)).toBe(true);
  });

  it("keeps the ink of trails that leave when the loop moves on", () => {
    playback.setTrails(trails, 3, LOOP_MS);
    play(0, 40_000);
    const carriedOver = trails.slice(-2);
    playback.setTrails(
      [...carriedOver, ...Array.from({ length: 10 }, (_, i) => makeTrail(i, "b"))],
      3,
      LOOP_MS,
    );
    play(0, 0);
    expect(ink.rested.size + ink.drawn.length).toBeGreaterThanOrEqual(12);
    expect(ink.strokes.size).toBeGreaterThanOrEqual(12);
  });

  it("starts the page over for a different set of trails", () => {
    playback.setTrails(trails, 3, LOOP_MS);
    play(0, 40_000);
    playback.setTrails([makeTrail(0, "other")], 3, LOOP_MS);
    expect(ink.strokes.size).toBe(0);
  });

  it("brings trails back where they belong after a resize", () => {
    playback.setTrails(trails, 3, LOOP_MS);
    play(0, 40_000);
    const moved = trails.map((state) => ({
      ...state,
      variedPoints: state.variedPoints.map(({ x, y }) => ({ x: x / 2, y })),
    }));
    playback.setTrails(moved, 3, LOOP_MS);
    play(0, 0);
    expect(ink.rested.size).toBe(9);
    expect([...ink.strokes.values()]).toContainEqual(moved[0].variedPoints);
  });

  it("puts every trail on the page at once when asked", () => {
    playback.setTrails(trails, 3, LOOP_MS);
    playback.showAll();
    play(0, 0);
    expect(ink.rested.size).toBe(12);
  });

  it("opens a click's rings once, then replays over them", () => {
    playback.setTrails([makeTrail(0, "a", 0.5)], 3, LOOP_MS);
    play(0, 2000);
    expect(ink.ripples.map(({ replay }) => replay)).toEqual([false]);
    play(0, 2000, true);
    expect(ink.ripples.map(({ replay }) => replay)).toEqual([false, true]);
  });
});

describe("restingOpacityFor", () => {
  it("is the usual resting opacity until the page gets crowded", () => {
    expect(restingOpacityFor(0, 0.8)).toBe(RESTING_OPACITY);
    expect(restingOpacityFor(1, 0.8)).toBe(RESTING_OPACITY);
  });

  it("never lets the resting ink cover the page", () => {
    for (const layers of [10, 50, 300]) {
      const opacity = restingOpacityFor(layers, 0.8) * 0.8;
      expect(1 - (1 - opacity) ** layers).toBeLessThan(0.75);
    }
  });
});
