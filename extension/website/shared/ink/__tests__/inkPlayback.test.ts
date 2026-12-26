// ABOUTME: Checks that looping trails never leave the page: across restarts, refreshes and chapters.
// ABOUTME: Runs playback against a fake canvas that keeps the order of the ink without drawing it.

import { beforeEach, describe, expect, it } from "vitest";
import type { TrailState } from "../../types";
import { DEFAULT_SETTINGS } from "../../components/settingsDefaults";
import { RESTING_OPACITY } from "../../components/trailPrimitives";
import { getTrailRenderer } from "../../styles/trailRenderers";
import { InkPlayback } from "../inkPlayback";
import { DRY_MS } from "../inkTimeline";
import { FakeInk, suddenChanges, type PageInk } from "./fakeInk";

const LOOP_MS = 60_000;
const SETTINGS = { ...DEFAULT_SETTINGS, trailOpacity: 0.8 };
const RESTING = RESTING_OPACITY * SETTINGS.trailOpacity;
const FAINT = { loopMs: LOOP_MS, finishedOpacity: RESTING_OPACITY };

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
    playback.frame({
      loopedMs: ms,
      wrapped: wrapped && ms === from,
      now: ms,
      showClicks: true,
    });
  }
}

/** Old ink goes down over a few frames when there is a lot. */
function fillPage() {
  for (let i = 0; i < 50; i++) play(playback.position, playback.position);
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
  const firstPoints = () => ink.page().map(({ points }) => points);

  it("dries finished trails into ink and removes none", () => {
    playback.setTrails(trails, FAINT);
    play(0, 13_000);
    expect(ink.drySlots().length).toBeGreaterThan(3);
    expect(ink.drySlots().length).toBeLessThan(12);
    expect(ink.page()[0].opacity).toBeCloseTo(RESTING);
    play(13_100, LOOP_MS - 100);
    play(0, 40_000, true);
    expect(ink.strokes.size).toBe(12);
    expect(ink.drySlots()).toHaveLength(12);
  });

  it("draws a trail again at full strength on top of the page", () => {
    playback.setTrails(trails, FAINT);
    play(0, LOOP_MS - 100);
    play(0, 500, true);
    const top = ink.page().at(-1)!;
    expect(top.points).toBe(trails[0].variedPoints);
    expect(top.opacity).toBeCloseTo(SETTINGS.trailOpacity, 1);
  });

  it("lets the part drawn last cover the rest, whichever trail began first", () => {
    const long = { ...makeTrail(0), durationMs: 5000 };
    playback.setTrails([long, trails[1]], { loopMs: 60_000 });
    play(0, 30_000);
    const order = firstPoints();
    expect(order[0]).toBe(long.variedPoints);
    expect(order.at(-1)).toBe(long.variedPoints);
    const under = order.indexOf(trails[1].variedPoints);
    expect(under).toBeGreaterThan(0);
  });

  it("keeps ink in place when the data is refreshed with more trails", () => {
    playback.setTrails(trails, FAINT);
    play(0, 40_000);
    const before = firstPoints();
    playback.setTrails([...trails, makeTrail(12), makeTrail(13)], FAINT);
    play(0, 0);
    expect(ink.cleared).toBe(1);
    expect(firstPoints().slice(0, before.length)).toEqual(before);
  });

  it("keeps the ink of trails that leave when the loop moves on", () => {
    playback.setTrails(trails, FAINT);
    play(0, 40_000);
    const before = firstPoints();
    playback.setTrails(
      [
        ...trails.slice(-2),
        ...Array.from({ length: 10 }, (_, i) => makeTrail(i, "b")),
      ],
      FAINT,
    );
    play(0, 0);
    expect(firstPoints().slice(0, before.length)).toEqual(before);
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
    const order = [...new Set(firstPoints())].map((points) => points[0].y);
    const moved = trails.map((state) => ({
      ...state,
      variedPoints: state.variedPoints.map(({ x, y }) => ({ x: x / 2, y })),
    }));
    playback.setTrails(moved, FAINT);
    play(0, 0);
    fillPage();
    expect(ink.drySlots()).toHaveLength(12);
    expect(firstPoints()[0]).toBe(moved[0].variedPoints);
    expect([...new Set(firstPoints())].map((points) => points[0].y)).toEqual(
      order,
    );
  });

  it("puts every trail on the page at once when asked, stacked by time", () => {
    const long = { ...makeTrail(0), durationMs: 8000 };
    playback.setTrails([long, ...trails.slice(1)], FAINT);
    playback.showAll();
    play(0, 0);
    fillPage();
    expect(ink.drySlots()).toHaveLength(12);
    // The long trail was still drawing after the ones that began later.
    expect(firstPoints().lastIndexOf(long.variedPoints)).toBeGreaterThan(
      firstPoints().lastIndexOf(trails[5].variedPoints),
    );
  });

  it("goes straight to ink for what was drawn before joining the loop", () => {
    playback.setTrails(trails, FAINT);
    play(11_500, 11_500);
    fillPage();
    expect(ink.drySlots()).toEqual(
      [0, 1, 2, 3, 4].map(() => expect.any(Number)),
    );
    expect(playback.heads.map(({ index }) => index)).toEqual([11]);
    expect(new Set(firstPoints()).size).toBe(12);
  });

  it("records how a trail swells as it is drawn", () => {
    playback.setTrails([makeTrail(0)], FAINT);
    playback.frame({
      loopedMs: 500,
      wrapped: false,
      now: 500,
      showClicks: true,
      breathOf: () => ({ opacityScale: 0.5, widthScale: 1.5 }),
    });
    expect(ink.touches).toContainEqual({ strength: 0.5, width: 1.5 });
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

describe("ink on the page", () => {
  // Overlapping, and of uneven lengths, so trails finish out of order.
  const overlapping = Array.from({ length: 12 }, (_, i) => ({
    ...makeTrail(i),
    durationMs: 1550 + ((i * 7) % 5) * 1500,
  }));
  let before: PageInk[];

  /** Plays on, checking that nothing already drawn changes in one step. */
  function playSmoothly(from: number, to: number, wrapped = false) {
    for (let ms = from; ms <= to; ms += 100) {
      play(ms, ms, wrapped && ms === from);
      const after = ink.page();
      expect(suddenChanges(before, after), `at ${ms}ms`).toEqual([]);
      before = after;
    }
  }

  describe.each([RESTING_OPACITY, 0.5, 1])("(dry at %s)", (finishedOpacity) => {
    // Ends right after the last trail, while a lot of ink is still wet.
    const playlist = { loopMs: 19_000, finishedOpacity };

    beforeEach(() => {
      before = [];
      playback.setTrails(overlapping, playlist);
    });

    it("never jumps as trails finish or the loop restarts", () => {
      playSmoothly(0, 18_900);
      playSmoothly(0, 18_900, true);
      playSmoothly(0, 18_900, true);
      expect(new Set(ink.page().map(({ points }) => points)).size).toBe(12);
    });

    it("never jumps when more trails load", () => {
      playSmoothly(0, 9000);
      const more = [
        ...overlapping,
        ...Array.from({ length: 5 }, (_, i) => makeTrail(i + 30, "b")),
      ];
      playback.setTrails(more, { ...playlist, loopMs: 40_000 });
      playSmoothly(9100, 25_000);
    });

    it("never jumps when more trails load onto a full page", () => {
      playback.showAll();
      play(0, 0);
      fillPage();
      before = ink.page();
      playSmoothly(100, 9000);
      const more = [
        ...overlapping,
        ...Array.from({ length: 20 }, (_, i) => makeTrail(i + 30, "b")),
      ];
      playback.setTrails(more, { ...playlist, loopMs: 60_000 });
      playback.showAll(true);
      playSmoothly(9100, 25_000);
      expect(ink.drySlots()).toHaveLength(32);
    });

    it("never jumps when a finished batch hands over to one with the same trails", () => {
      playSmoothly(0, 18_900);
      const { loopMs } = playlist;
      const finished = overlapping.map((state) => ({
        ...state,
        startOffsetMs: state.startOffsetMs - loopMs,
      }));
      const strokes = ink.strokes.size;
      playback.setTrails([...finished, ...overlapping], playlist);
      play(0, 18_900);
      play(0, 5000, true);
      expect(ink.strokes.size).toBe(strokes * 2);
    });

    it("never jumps when the loop moves on to other trails", () => {
      playSmoothly(0, 9000);
      const next = [
        ...overlapping.slice(4),
        ...Array.from({ length: 5 }, (_, i) => makeTrail(i + 30, "b")),
      ];
      expect(playback.setTrails(next, playlist)).toBe(false);
      playSmoothly(100, 18_900);
    });
  });

  it("keeps what a trail had drawn when the loop ends partway through it", () => {
    before = [];
    const playlist = { loopMs: 12_500, finishedOpacity: 0.5 };
    playback.setTrails(overlapping, playlist);
    playSmoothly(0, 12_400);
    playSmoothly(0, DRY_MS, true);
  });
});
