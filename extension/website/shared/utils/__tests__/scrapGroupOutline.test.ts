import { describe, expect, it } from "vitest";
import { traceGroupOutline } from "../scrapGroupOutline";

const loops = (path: string) => path.split("M").filter(Boolean).length;

describe("traceGroupOutline", () => {
  it("returns nothing for no boxes", () => {
    expect(traceGroupOutline([], 4)).toBeNull();
  });

  it("outlines one box as a rectangle grown by the pad", () => {
    const outline = traceGroupOutline(
      [{ x: 8, y: 8, width: 16, height: 8 }],
      4,
    );
    expect(outline).not.toBeNull();
    expect(loops(outline!.path)).toBe(1);
    // Four corners only: straight runs collapse to their turns.
    expect(outline!.path.split("L")).toHaveLength(4);
    expect(outline!.labelX).toBe(4);
    expect(outline!.labelY).toBe(4);
  });

  it("joins boxes that touch once grown into one loop", () => {
    const outline = traceGroupOutline(
      [
        { x: 0, y: 0, width: 20, height: 20 },
        { x: 24, y: 8, width: 20, height: 20 },
      ],
      4,
    );
    expect(loops(outline!.path)).toBe(1);
    expect(outline!.labelY).toBe(-4);
  });

  it("gives a box far from the rest a loop of its own", () => {
    const outline = traceGroupOutline(
      [
        { x: 0, y: 40, width: 20, height: 20 },
        { x: 200, y: 0, width: 20, height: 20 },
      ],
      4,
    );
    expect(loops(outline!.path)).toBe(2);
    // The label goes on the topmost stretch.
    expect(outline!.labelX).toBe(196);
    expect(outline!.labelY).toBe(-4);
  });

  it("leaves out a gap the group closes around", () => {
    // A ring of four boxes around an empty middle.
    const outline = traceGroupOutline(
      [
        { x: 0, y: 0, width: 100, height: 10 },
        { x: 0, y: 90, width: 100, height: 10 },
        { x: 0, y: 0, width: 10, height: 100 },
        { x: 90, y: 0, width: 10, height: 100 },
      ],
      2,
    );
    expect(loops(outline!.path)).toBe(1);
  });
});
