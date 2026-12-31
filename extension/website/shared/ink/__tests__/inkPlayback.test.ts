// ABOUTME: Checks that looping trails never leave the page: across restarts, refreshes and chapters.
// ABOUTME: Runs playback against a fake canvas that keeps the order of the ink without drawing it.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrailState } from "../../types";
import { DEFAULT_SETTINGS } from "../../components/settingsDefaults";
import { getTrailRenderer } from "../../styles/trailRenderers";
import { InkPlayback } from "../inkPlayback";
import { INK_FADE } from "../inkFade";
import { FakeInk, suddenChanges, type PageInk } from "./fakeInk";

const LOOP_MS = 60_000;
const SETTINGS = { ...DEFAULT_SETTINGS, trailOpacity: 0.8 };
const FAINTEST = INK_FADE.minimum * SETTINGS.trailOpacity;
const PLAYLIST = { loopMs: LOOP_MS };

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

  it("turns finished trails into ink and removes none", () => {
    playback.setTrails(trails, PLAYLIST);
    play(0, 13_000);
    expect(ink.settledSlots()).toHaveLength(12);
    play(13_100, LOOP_MS - 100);
    play(0, 40_000, true);
    expect(ink.strokes.size).toBe(12);
    expect(ink.settledSlots()).toHaveLength(12);
  });

  it("fades every part of a trail by its own age, never to nothing", () => {
    playback.setTrails(trails, PLAYLIST);
    play(0, LOOP_MS - 100);
    const page = ink.page();
    for (let i = 1; i < page.length; i++) {
      expect(page[i].opacity).toBeGreaterThan(page[i - 1].opacity);
    }
    expect(page[0].opacity).toBeGreaterThan(FAINTEST);
    expect(page.at(-1)!.opacity).toBeLessThan(SETTINGS.trailOpacity / 2);
  });

  it("draws a trail again at full strength on top of the page", () => {
    playback.setTrails(trails, PLAYLIST);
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
    playback.setTrails(trails, PLAYLIST);
    play(0, 40_000);
    const before = firstPoints();
    playback.setTrails([...trails, makeTrail(12), makeTrail(13)], PLAYLIST);
    play(0, 0);
    expect(ink.cleared).toBe(1);
    expect(firstPoints().slice(0, before.length)).toEqual(before);
  });

  it("keeps the ink of trails that leave when the loop moves on", () => {
    playback.setTrails(trails, PLAYLIST);
    play(0, 40_000);
    const before = firstPoints();
    playback.setTrails(
      [
        ...trails.slice(-2),
        ...Array.from({ length: 10 }, (_, i) => makeTrail(i, "b")),
      ],
      PLAYLIST,
    );
    play(0, 0);
    expect(firstPoints().slice(0, before.length)).toEqual(before);
  });

  it("starts the page over for a different set of trails", () => {
    playback.setTrails(trails, PLAYLIST);
    play(0, 40_000);
    playback.setTrails([makeTrail(0, "other")], PLAYLIST);
    expect(ink.strokes.size).toBe(0);
  });

  it("brings trails back where they belong when all of them move", () => {
    playback.setTrails(trails, PLAYLIST);
    play(0, 40_000);
    const order = [...new Set(firstPoints())].map((points) => points[0].y);
    const moved = trails.map((state) => ({
      ...state,
      variedPoints: state.variedPoints.map(({ x, y }) => ({ x: x / 2, y })),
    }));
    playback.setTrails(moved, PLAYLIST);
    play(0, 0);
    fillPage();
    expect(ink.settledSlots()).toHaveLength(12);
    expect(firstPoints()[0]).toBe(moved[0].variedPoints);
    expect([...new Set(firstPoints())].map((points) => points[0].y)).toEqual(
      order,
    );
  });

  describe("when the page changes size", () => {
    const wide = { ...PLAYLIST, page: { width: 1000, height: 800 } };
    const narrow = { ...PLAYLIST, page: { width: 500, height: 800 } };
    const halved = (states: TrailState[]) =>
      states.map((state) => ({
        ...state,
        variedPoints: state.variedPoints.map(({ x, y }) => ({ x: x / 2, y })),
      }));
    const lefts = () => ink.page().map(({ points }) => points[0].x);

    it("stretches what is there, with the ink of trails long gone", () => {
      playback.setTrails(trails, wide);
      play(0, 40_000);
      const next = [makeTrail(20, "b", 0.5), makeTrail(21, "b")].map(
        (state, i) => ({ ...state, startOffsetMs: i * 1000 }),
      );
      // One batch hands over to the next by way of its last few trails.
      playback.setTrails([...trails.slice(8), ...next], wide);
      play(0, 1500);
      playback.setTrails([...trails.slice(11), ...next], wide);
      play(0, 15_000);
      const before = ink.page();
      const rings = new Map(ink.restedRipples);

      playback.setTrails(halved([...trails.slice(11), ...next]), narrow);
      play(0, 0);
      expect(ink.cleared).toBe(1);
      const after = ink.page().slice(0, before.length);
      expect(after.map(({ points, at }) => [points[0].x, at])).toEqual(
        before.map(({ points, at }) => [points[0].x / 2, at]),
      );
      expect(ink.restedRipples).toEqual(rings);
    });

    it("draws trails along their new points from then on", () => {
      playback.setTrails(trails, wide);
      play(0, 40_000);
      const moved = halved(trails);
      expect(playback.setTrails(moved, narrow)).toBe(false);
      play(0, 40_000);
      expect(firstPoints().at(-1)).toBe(moved[11].variedPoints);
      const strokes = ink.strokes.size;
      play(0, 40_000, true);
      expect(ink.strokes.size).toBe(strokes);
    });

    it("ignores the page having no size while it is hidden", () => {
      playback.setTrails(trails, wide);
      play(0, 40_000);
      const before = lefts();
      playback.setTrails(trails, { ...wide, page: { width: 0, height: 0 } });
      playback.setTrails(halved(trails), narrow);
      play(0, 0);
      expect(lefts().slice(0, before.length)).toEqual(before.map((x) => x / 2));
    });
  });

  it("puts every trail on the page at once when asked, stacked by time", () => {
    const long = { ...makeTrail(0), durationMs: 8000 };
    playback.setTrails([long, ...trails.slice(1)], PLAYLIST);
    playback.showAll();
    play(0, 0);
    fillPage();
    expect(ink.settledSlots()).toHaveLength(12);
    // The long trail was still drawing after the ones that began later.
    expect(firstPoints().lastIndexOf(long.variedPoints)).toBeGreaterThan(
      firstPoints().lastIndexOf(trails[5].variedPoints),
    );
  });

  it("puts only the last trails on the page when asked for a share", () => {
    // The loop goes on long after the last of them starts.
    playback.setTrails(trails, { ...PLAYLIST, loopMs: LOOP_MS * 4 });
    playback.showAll(false, 0.5);
    play(0, 0);
    fillPage();
    expect(ink.settledSlots()).toHaveLength(6);
    const shown = new Set(firstPoints());
    for (const { variedPoints } of trails.slice(6)) {
      expect(shown).toContain(variedPoints);
    }
    // The rest come in when the loop draws them.
    play(0, LOOP_MS - 100);
    expect(ink.settledSlots()).toHaveLength(trails.length);
  });

  it("puts trails that load late under a page still filling up", () => {
    // Each look at the clock takes long enough to end a frame's share of work.
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => {
      now += 4;
      return now;
    });
    playback.setTrails(trails, PLAYLIST);
    playback.showAll();
    play(0, 0);
    const more = [
      ...trails,
      ...Array.from({ length: 12 }, (_, i) => makeTrail(i + 12, "b")),
    ];
    playback.setTrails(more, PLAYLIST);
    playback.showAll(true);
    for (let i = 0; i < 40; i++) fillPage();
    play(0, 8000);
    clock.mockRestore();
    const times = ink.page().map(({ at }) => at);
    expect(ink.settledSlots().length).toBeGreaterThan(20);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it("goes straight to ink for what was drawn before joining the loop", () => {
    playback.setTrails(trails, PLAYLIST);
    play(11_500, 11_500);
    fillPage();
    expect(ink.settledSlots()).toHaveLength(11);
    expect(playback.heads.map(({ index }) => index)).toEqual([11]);
    expect(new Set(firstPoints()).size).toBe(12);
    const times = ink.page().map(({ at }) => at);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it("records how a trail swells as it is drawn", () => {
    playback.setTrails([makeTrail(0)], PLAYLIST);
    playback.frame({
      loopedMs: 500,
      wrapped: false,
      now: 500,
      showClicks: true,
      breathOf: () => ({ opacityScale: 0.5, widthScale: 1.5 }),
    });
    expect(ink.touches).toContainEqual({ strength: 0.5, width: 1.5 });
  });

  it("opens a click's rings afresh each time it plays", () => {
    playback.setTrails([makeTrail(0, "a", 0.5)], PLAYLIST);
    play(0, LOOP_MS - 100);
    play(0, 2000, true);
    expect(ink.ripples.map(({ madeAt }) => madeAt)).toEqual([
      500,
      LOOP_MS + 500,
    ]);
    expect(ink.ripples[0].key).toBe(ink.ripples[1].key);
  });

  it("leaves the rings of trails drawn before the page opened, as old as they are", () => {
    playback.setTrails([makeTrail(0, "a", 0.5)], PLAYLIST);
    playback.showAll();
    fillPage();
    expect([...ink.restedRipples.values()]).toEqual([500 - LOOP_MS]);
  });

  it("plays on when more trails are added further along", () => {
    playback.setTrails(trails, PLAYLIST);
    play(0, 5500);
    const more = [...trails, makeTrail(12), makeTrail(13)];
    expect(playback.setTrails(more, { ...PLAYLIST, loopMs: 90_000 })).toBe(
      true,
    );
    expect(playback.position).toBe(5500);
    play(5500, 5500);
    expect(playback.heads.map(({ index }) => index)).toEqual([5]);
  });

  it("starts from the top when a trail moves in time", () => {
    playback.setTrails(trails, PLAYLIST);
    play(0, 5500);
    const later = trails.map((trail) => ({
      ...trail,
      startOffsetMs: trail.startOffsetMs + 1,
    }));
    expect(playback.setTrails(later, PLAYLIST)).toBe(false);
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

  describe("on a short loop", () => {
    // Ends right after the last trail, while its ink is still fresh.
    const playlist = { loopMs: 19_000 };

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
      expect(ink.settledSlots()).toHaveLength(32);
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
    const playlist = { loopMs: 12_500 };
    playback.setTrails(overlapping, playlist);
    playSmoothly(0, 12_400);
    playSmoothly(0, 6000, true);
  });
});
