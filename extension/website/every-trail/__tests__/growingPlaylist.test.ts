// ABOUTME: Checks that trails loaded later join the loop without moving the ones in it.
// ABOUTME: Covers timing, loop length and visits split between two loads.

import { describe, expect, it } from "vitest";
import type { TrailState } from "@movement/types";
import { EMPTY_PLAYLIST, appendTrails } from "../growingPlaylist";

const trail = (id: string, startOffsetMs: number): TrailState => ({
  trail: {
    id,
    pid: id,
    color: "#000",
    opacity: 1,
    points: [],
    startTime: 0,
    endTime: 0,
    clicks: [],
  },
  startOffsetMs,
  durationMs: 5000,
  variedPoints: [],
  clicksWithProgress: [],
});

describe("appendTrails", () => {
  const first = appendTrails(EMPTY_PLAYLIST, [trail("a", 0), trail("b", 1000)]);
  const both = appendTrails(first, [trail("b", 0), trail("c", 1000)]);

  it("leaves the trails already playing exactly as they were", () => {
    expect(first.loopMs).toBe(6000);
    expect(both.trails.slice(0, 2)).toEqual(first.trails);
  });

  it("starts the new ones after the last, at the same pace", () => {
    expect(both.trails.map((state) => state.startOffsetMs)).toEqual([
      0, 1000, 2000, 3000,
    ]);
    expect(both.loopMs).toBe(8000);
  });

  it("keeps both halves of a visit split between two loads", () => {
    const ids = both.trails.map((state) => state.trail.id);
    expect(new Set(ids).size).toBe(4);
  });
});
