// ABOUTME: Checks that trail labels stay readable: none overlap, and the newest trails get theirs.
// ABOUTME: Labels are for the fade inspector on the every trail page.

import { describe, expect, it } from "vitest";
import { spreadOut } from "../labelSpots";

describe("spreadOut", () => {
  it("keeps the newest of trails that end in the same place", () => {
    const spots = [
      { x: 100, y: 100, newest: 1 },
      { x: 110, y: 105, newest: 3 },
      { x: 90, y: 95, newest: 2 },
    ];
    expect(spreadOut(spots, 50, 20)).toEqual([spots[1]]);
  });

  it("never leaves two closer than the gap, or drops one with room", () => {
    const spots = Array.from({ length: 2000 }, (_, i) => ({
      x: (i * 137.5) % 1000,
      y: (i * 71.3) % 600,
      newest: i,
    }));
    const kept = spreadOut(spots, 50, 20);
    const clash = (a: (typeof spots)[0], b: (typeof spots)[0]) =>
      Math.abs(a.x - b.x) < 50 && Math.abs(a.y - b.y) < 20;
    for (const spot of spots) {
      const near = kept.filter((other) => clash(spot, other));
      if (kept.includes(spot)) expect(near).toEqual([spot]);
      else expect(near.length).toBeGreaterThan(0);
    }
  });
});
