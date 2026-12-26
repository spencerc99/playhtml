// ABOUTME: Checks that looping trails never leave the page: across restarts, refreshes and chapters.
// ABOUTME: Runs playback against a fake canvas that records strokes and ink.

import { beforeEach, describe, expect, it } from "vitest";
import type { TrailState } from "../../types";
import { DEFAULT_SETTINGS } from "../../components/settingsDefaults";
import { RESTING_OPACITY } from "../../components/trailPrimitives";
import { getTrailRenderer } from "../../styles/trailRenderers";
import { InkPlayback } from "../inkPlayback";
import { FakeInk, biggestJump } from "./fakeInk";

const LOOP_MS = 60_000;
const SETTINGS = { ...DEFAULT_SETTINGS, trailOpacity: 0.8 };
const RESTING = RESTING_OPACITY * SETTINGS.trailOpacity;
/** The latest few stay half visible, then ease down. */
const FAINT = {
  loopMs: LOOP_MS,
  finishedOpacity: RESTING_OPACITY,
  windowSize: 3,
};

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

  it("turns finished trails into ink, oldest first, and removes none", () => {
    playback.setTrails(trails, FAINT);
    play(0, 13_000);
    expect(ink.rested.size).toBeGreaterThan(3);
    expect(ink.rested.size).toBeLessThan(12);
    expect(ink.rested.get(0)).toBeCloseTo(RESTING);
    play(13_100, LOOP_MS - 100);
    play(0, 40_000, true);
    expect(ink.strokes.size).toBe(12);
    expect(ink.rested.size).toBe(12);
    for (const slot of ink.strokes.keys()) {
      expect(ink.opacityOf(slot)).toBeGreaterThanOrEqual(RESTING - 1e-6);
    }
  });

  it("draws a replayed trail at full strength over its own ink", () => {
    playback.setTrails(trails, FAINT);
    play(0, LOOP_MS - 100);
    play(0, 500, true);
    expect(ink.rested.has(0)).toBe(true);
    const [head] = ink.drawn;
    expect(head).toMatchObject({ slot: 0, active: true });
    expect(head.state.opacity).toBeCloseTo(SETTINGS.trailOpacity);
  });

  it("keeps ink in place when the data is refreshed with more trails", () => {
    playback.setTrails(trails, FAINT);
    play(0, 40_000);
    const before = new Map(ink.rested);
    playback.setTrails([...trails, makeTrail(12), makeTrail(13)], FAINT);
    play(0, 0);
    expect(ink.cleared).toBe(1);
    for (const slot of before.keys()) expect(ink.rested.has(slot)).toBe(true);
  });

  it("keeps the ink of trails that leave when the loop moves on", () => {
    playback.setTrails(trails, FAINT);
    play(0, 40_000);
    const carriedOver = trails.slice(-2);
    playback.setTrails(
      [...carriedOver, ...Array.from({ length: 10 }, (_, i) => makeTrail(i, "b"))],
      FAINT,
    );
    play(0, 0);
    expect(ink.rested.size + ink.drawn.length).toBeGreaterThanOrEqual(12);
    expect(ink.strokes.size).toBeGreaterThanOrEqual(12);
  });

  it("starts the page over for a different set of trails", () => {
    playback.setTrails(trails, FAINT);
    play(0, 40_000);
    playback.setTrails([makeTrail(0, "other")], FAINT);
    expect(ink.strokes.size).toBe(0);
  });

  it("brings trails back where they belong after a resize", () => {
    playback.setTrails(trails, FAINT);
    play(0, 40_000);
    const moved = trails.map((state) => ({
      ...state,
      variedPoints: state.variedPoints.map(({ x, y }) => ({ x: x / 2, y })),
    }));
    playback.setTrails(moved, FAINT);
    play(0, 0);
    expect(ink.rested.size).toBe(12);
    expect([...ink.strokes.values()]).toContainEqual(moved[0].variedPoints);
  });

  it("puts every trail on the page at once when asked", () => {
    playback.setTrails(trails, FAINT);
    playback.showAll();
    play(0, 0);
    expect(ink.rested.size).toBe(12);
  });

  it("opens a click's rings once, then replays over them", () => {
    playback.setTrails([makeTrail(0, "a", 0.5)], FAINT);
    play(0, 2000);
    expect(ink.ripples.map(({ replay }) => replay)).toEqual([false]);
    play(0, 2000, true);
    expect(ink.ripples.map(({ replay }) => replay)).toEqual([false, true]);
  });

  it("plays on when more trails are added further along", () => {
    playback.setTrails(trails, FAINT);
    play(0, 5500);
    const more = [...trails, makeTrail(12), makeTrail(13)];
    expect(playback.setTrails(more, { ...FAINT, loopMs: 90_000 })).toBe(true);
    expect(playback.position).toBe(5500);
    play(5500, 5500);
    expect(playback.heads.map(({ index }) => index)).toEqual([5]);
  });

  it("starts from the top when a trail moves in time", () => {
    playback.setTrails(trails, FAINT);
    play(0, 5500);
    const later = trails.map((trail) => ({
      ...trail,
      startOffsetMs: trail.startOffsetMs + 1,
    }));
    expect(playback.setTrails(later, FAINT)).toBe(false);
    expect(playback.position).toBe(0);
  });
});

describe("a stroke once it is drawn", () => {
  // Overlapping, and of uneven lengths, so trails finish out of order.
  const overlapping = Array.from({ length: 12 }, (_, i) => ({
    ...makeTrail(i),
    durationMs: 1550 + ((i * 7) % 5) * 1500,
  }));
  let before: Map<unknown, number>;

  /** Plays on, checking every frame in which no new stroke begins. */
  function playSmoothly(from: number, to: number, wrapped = false) {
    for (let ms = from; ms <= to; ms += 100) {
      play(ms, ms, wrapped && ms === from);
      const after = ink.weightsWhereAllCross();
      const begins = overlapping.some(
        ({ startOffsetMs }) => ms - startOffsetMs >= 0 && ms - startOffsetMs < 100,
      );
      if (!begins) {
        expect(
          biggestJump(before as Map<never, number>, after),
          `at ${ms}ms`,
        ).toBeLessThan(0.12);
      }
      before = after;
    }
  }

  describe.each([RESTING_OPACITY, 0.5, 1])("(finished at %s)", (finishedOpacity) => {
    // Ends right after the last trail, while many are still settling.
    const playlist = { loopMs: 19_000, finishedOpacity, windowSize: 3 };

    beforeEach(() => {
      before = new Map();
      playback.setTrails(overlapping, playlist);
    });

    it("never changes in one step as others finish or the loop restarts", () => {
      playSmoothly(0, 18_900);
      playSmoothly(0, 18_900, true);
      playSmoothly(0, 18_900, true);
      expect(ink.rested.size).toBe(12);
    });

    it("never changes in one step when more trails load", () => {
      playSmoothly(0, 9000);
      const more = [
        ...overlapping,
        ...Array.from({ length: 5 }, (_, i) => makeTrail(i + 30, "b")),
      ];
      playback.setTrails(more, { ...playlist, loopMs: 40_000 });
      playSmoothly(9100, 25_000);
    });

    it("never changes in one step when more trails load onto a full page", () => {
      playback.showAll();
      playSmoothly(0, 9000);
      const more = [
        ...overlapping,
        ...Array.from({ length: 20 }, (_, i) => makeTrail(i + 30, "b")),
      ];
      playback.setTrails(more, { ...playlist, loopMs: 60_000 });
      playback.showAll(true);
      playSmoothly(9100, 25_000);
      expect(ink.rested.size).toBe(32);
    });

    it("never changes in one step when a finished batch hands over to one with the same trails", () => {
      playSmoothly(0, 18_900);
      const { loopMs } = playlist;
      const finished = overlapping.map((state) => ({
        ...state,
        startOffsetMs: state.startOffsetMs - loopMs,
      }));
      const strokes = ink.strokes.size;
      playback.setTrails([...finished, ...overlapping], playlist);
      playSmoothly(0, 18_900);
      playSmoothly(0, 5000, true);
      expect(ink.strokes.size).toBe(strokes * 2);
    });

    it("never changes in one step when the loop moves on to other trails", () => {
      playSmoothly(0, 9000);
      const next = [
        ...overlapping.slice(4),
        ...Array.from({ length: 5 }, (_, i) => makeTrail(i + 30, "b")),
      ];
      expect(playback.setTrails(next, playlist)).toBe(false);
      playSmoothly(100, 18_900);
    });
  });
});
