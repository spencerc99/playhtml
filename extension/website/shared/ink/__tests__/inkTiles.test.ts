// ABOUTME: Checks which tiles a view needs and how tiles at different zooms line up.
// ABOUTME: Also covers the allocator that places trails in one GPU texture.

import { describe, expect, it } from "vitest";
import {
  childTiles,
  levelForScale,
  overviewLevel,
  parentTile,
  tileRect,
  tilesCovering,
} from "../inkTiles";
import { RangeAllocator } from "../rangeAllocator";

describe("tiles", () => {
  it("cover the whole view, nearest its center first", () => {
    const view = { x: -300, y: 100, w: 1700, h: 900 };
    const rects = tilesCovering(view, 0, 2).map((id) => tileRect(id, 2));
    expect(Math.min(...rects.map((r) => r.x))).toBeLessThanOrEqual(view.x);
    expect(Math.min(...rects.map((r) => r.y))).toBeLessThanOrEqual(view.y);
    expect(Math.max(...rects.map((r) => r.x + r.w))).toBeGreaterThanOrEqual(
      1400,
    );
    expect(Math.max(...rects.map((r) => r.y + r.h))).toBeGreaterThanOrEqual(
      1000,
    );
    const [first] = rects;
    expect(550).toBeGreaterThanOrEqual(first.x);
    expect(550).toBeLessThanOrEqual(first.x + first.w);
  });

  it("are never blurrier than the screen", () => {
    for (const zoom of [0.3, 0.5, 1, 1.4, 2, 7]) {
      const level = levelForScale(2 * zoom, 2);
      expect(2 ** level).toBeGreaterThanOrEqual(zoom * 0.98);
      expect(2 ** level).toBeLessThan(zoom * 2.03);
    }
  });

  it("split into four that cover the same square", () => {
    const id = { level: 1, col: -3, row: 2 };
    const square = tileRect(id, 1);
    const children = childTiles(id);
    expect(children.map(parentTile)).toEqual([id, id, id, id]);
    const rects = children.map((child) => tileRect(child, 1));
    expect(rects[0]).toMatchObject({ x: square.x, y: square.y });
    expect(rects[3].x + rects[3].w).toBeCloseTo(square.x + square.w);
    expect(rects[3].y + rects[3].h).toBeCloseTo(square.y + square.h);
  });

  it("keep a low-detail copy of any canvas within the tile limit", () => {
    const area = { x: -40, y: 0, w: 90_000, h: 2000 };
    const level = overviewLevel(area, 2, 12, -1);
    expect(tilesCovering(area, level, 2).length).toBeLessThanOrEqual(12);
  });
});

describe("RangeAllocator", () => {
  it("reuses freed space and never overlaps", () => {
    const allocator = new RangeAllocator();
    const a = allocator.allocate(10);
    const b = allocator.allocate(20);
    const c = allocator.allocate(30);
    expect([a, b, c]).toEqual([0, 10, 30]);
    allocator.release(a, 10);
    allocator.release(b, 20);
    // The two freed neighbors merged into one gap.
    expect(allocator.allocate(30)).toBe(0);
    expect(allocator.extent).toBe(60);
  });

  it("gives back the end when the last range is freed", () => {
    const allocator = new RangeAllocator();
    allocator.allocate(10);
    const last = allocator.allocate(5);
    allocator.release(last, 5);
    expect(allocator.extent).toBe(10);
  });
});
