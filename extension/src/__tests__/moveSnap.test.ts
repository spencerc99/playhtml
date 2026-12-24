import { describe, expect, it } from "vitest";
import { snapMove } from "../entrypoints/scraps/moveSnap";

const frame = { width: 1000, height: 800 };
const moving = { x: 100, y: 100, width: 100, height: 100 };

describe("snapMove", () => {
  it("leaves the travel alone when nothing is within reach", () => {
    const snap = snapMove({
      moving,
      travel: { x: 37, y: 41 },
      others: [],
      frame,
      reach: 6,
    });
    expect(snap.delta).toEqual({ x: 37, y: 41 });
    expect(snap.guides).toEqual([]);
    expect(snap.caught).toEqual({ x: null, y: null });
  });

  it("butts an edge against another piece's edge", () => {
    // Carried right so its right edge (200 + 296) nears the other's left at 500.
    const snap = snapMove({
      moving,
      travel: { x: 296, y: 33 },
      others: [{ x: 500, y: 300, width: 80, height: 80 }],
      frame: { width: 1200, height: 800 },
      reach: 6,
    });
    expect(snap.delta.x).toBe(300);
    expect(snap.delta.y).toBe(33);
    expect(snap.guides).toEqual([{ axis: "x", at: 500, from: 133, to: 380 }]);
    expect(snap.caught.x).not.toBeNull();
  });

  it("centers on the frame's middle", () => {
    const snap = snapMove({
      moving,
      travel: { x: 352, y: 0 },
      others: [],
      frame,
      reach: 6,
    });
    // Middle of the piece (150 + 352 = 502) catches the frame's middle at 500.
    expect(snap.delta.x).toBe(350);
  });

  it("snaps only along the locked axis on a shift-drag", () => {
    const snap = snapMove({
      moving,
      travel: { x: 0, y: 302 },
      others: [{ x: 203, y: 500, width: 80, height: 80 }],
      frame,
      reach: 6,
      lock: "y",
    });
    expect(snap.delta).toEqual({ x: 0, y: 300 });
  });

  it("prefers a nearby piece over a far one that lines up more closely", () => {
    // A neighbor just right of the carried piece sits 4 off its top edge; a
    // piece across the collage sits only 1 off. The neighbor wins.
    const snap = snapMove({
      moving,
      travel: { x: 0, y: 0 },
      others: [
        { x: 220, y: 104, width: 60, height: 60 },
        { x: 900, y: 101, width: 60, height: 60 },
      ],
      frame: { width: 1200, height: 800 },
      reach: 6,
      near: 200,
    });
    expect(snap.delta.y).toBe(4);
    expect(snap.caught.y).toContain("piece0");
  });

  it("ignores pieces beyond near", () => {
    const snap = snapMove({
      moving,
      travel: { x: 0, y: 0 },
      others: [{ x: 900, y: 102, width: 60, height: 60 }],
      frame: { width: 1200, height: 800 },
      reach: 6,
      near: 200,
    });
    expect(snap.delta).toEqual({ x: 0, y: 0 });
    expect(snap.caught).toEqual({ x: null, y: null });
  });

  it("snaps only the middle of a piece turned off the square", () => {
    // Its top edge is 3 off, but it is turned, so only its middle (at 190)
    // can catch, and that is out of reach.
    const snap = snapMove({
      moving,
      travel: { x: 0, y: 0 },
      others: [{ x: 220, y: 103, width: 60, height: 174, middleOnly: true }],
      frame: { width: 1200, height: 800 },
      reach: 6,
      near: 200,
    });
    expect(snap.caught.y).toBeNull();
  });

  it("keeps holding a catch while it stays in reach", () => {
    const others = [
      { x: 220, y: 104, width: 60, height: 60 },
      { x: 220, y: 300, width: 60, height: 60 },
    ];
    const first = snapMove({
      moving,
      travel: { x: 0, y: 0 },
      others,
      frame: { width: 1200, height: 800 },
      reach: 6,
      near: 200,
    });
    expect(first.delta.y).toBe(4);
    // A step down brings another line closer, but the first catch holds.
    const second = snapMove({
      moving: { ...moving, height: 98 },
      travel: { x: 0, y: 2 },
      others: [...others, { x: 220, y: 200, width: 60, height: 60 }],
      frame: { width: 1200, height: 800 },
      reach: 6,
      near: 200,
      holding: first.caught,
    });
    expect(second.caught.y).toBe(first.caught.y);
    expect(second.delta.y).toBe(4);
  });
});
