// ABOUTME: Checks the packed centerline a trail becomes before it reaches the GPU.
// ABOUTME: Covers smoothing, tapers, and the pieces a stroke is painted in.

import { describe, expect, it } from "vitest";
import {
  PIECE_MS,
  WORDS_PER_POINT,
  buildInkGeometry,
  curvePointAt,
} from "../inkGeometry";

const zigzag = Array.from({ length: 200 }, (_, i) => ({
  x: i * 10,
  y: i % 2 === 0 ? 0 : 40,
}));

function unpack({ words, count }: ReturnType<typeof buildInkGeometry>) {
  const floats = new Float32Array(words.buffer);
  return Array.from({ length: count }, (_, i) => {
    const at = i * WORDS_PER_POINT;
    return {
      x: floats[at],
      y: floats[at + 1],
      progress: (words[at + 2] & 0xffff) / 0xffff,
      startTaper: ((words[at + 2] >>> 16) & 0xff) / 0xff,
      endTaper: (words[at + 2] >>> 24) / 0xff,
    };
  });
}

describe("buildInkGeometry", () => {
  it("runs from the first point to the last with progress never going back", () => {
    const points = unpack(buildInkGeometry(zigzag));
    expect(points[0]).toMatchObject({ x: 0, y: 0, progress: 0 });
    expect(points[points.length - 1]).toMatchObject({
      x: 1990,
      y: 40,
      progress: 1,
    });
    for (let i = 1; i < points.length; i++) {
      expect(points[i].progress).toBeGreaterThanOrEqual(points[i - 1].progress);
    }
  });

  it("puts each progress where curvePointAt says the head is", () => {
    for (const { x, y, progress } of unpack(buildInkGeometry(zigzag))) {
      const head = curvePointAt(zigzag, progress);
      // Progress is stored in 16 bits, a fraction of a pixel on this trail.
      expect(Math.hypot(head.x - x, head.y - y)).toBeLessThan(0.2);
    }
  });

  it("narrows both ends, or only the far one when it carries on a stroke", () => {
    const tapered = unpack(buildInkGeometry(zigzag));
    expect(tapered[0].startTaper).toBe(0);
    expect(tapered[tapered.length - 1].endTaper).toBe(0);
    const carriedOn = unpack(buildInkGeometry(zigzag, { bluntStart: true }));
    expect(carriedOn.every(({ startTaper }) => startTaper === 1)).toBe(true);
    expect(carriedOn[carriedOn.length - 1].endTaper).toBe(0);
  });

  it("cuts the line into pieces of a fraction of a second, and bounds each", () => {
    const msPerPoint = 50;
    const geometry = buildInkGeometry(zigzag, { msPerPoint });
    const points = unpack(geometry);
    const { count, firsts, starts, bounds } = geometry.pieces;
    const lengthMs = msPerPoint * (zigzag.length - 1);
    expect(firsts[0]).toBe(0);
    expect(firsts[count]).toBe(geometry.count - 1);
    for (let piece = 0; piece < count; piece++) {
      const took = (starts[piece + 1] - starts[piece]) * lengthMs;
      expect(took).toBeLessThan(PIECE_MS * 1.5);
      expect(points[firsts[piece]].progress).toBeCloseTo(starts[piece], 3);
      const [minX, minY, maxX, maxY] = bounds.slice(piece * 4, piece * 4 + 4);
      for (let i = firsts[piece]; i <= firsts[piece + 1]; i++) {
        expect(points[i].x).toBeGreaterThanOrEqual(minX);
        expect(points[i].x).toBeLessThanOrEqual(maxX);
        expect(points[i].y).toBeGreaterThanOrEqual(minY);
        expect(points[i].y).toBeLessThanOrEqual(maxY);
      }
    }
  });

  it("keeps the pieces it had when a line grows after a rest", () => {
    const options = { msPerPoint: 50, bluntEnd: true };
    const before = buildInkGeometry(zigzag.slice(0, 100), options);
    const after = buildInkGeometry(zigzag, { ...options, rests: [99] });
    const { count, firsts } = before.pieces;
    expect(after.pieces.firsts.slice(0, count + 1)).toEqual(firsts);
    const place = ({ x, y }: { x: number; y: number }) => [x, y];
    expect(unpack(after).slice(0, before.count).map(place)).toEqual(
      unpack(before).map(place),
    );
  });

  it("leaves out points a straight line doesn't need, keeping the tapers", () => {
    const straight = Array.from({ length: 500 }, (_, i) => ({
      x: i * 2,
      y: 0,
    }));
    const geometry = buildInkGeometry(straight);
    expect(geometry.count).toBeLessThan(80);
    const points = unpack(geometry);
    expect(points[points.length - 1].x).toBeCloseTo(998);
    expect(points.filter(({ x }) => x < 20).length).toBeGreaterThan(8);
  });

  it("keeps enough points that the tip stays where the cursor is", () => {
    // Someone who stops partway: the path is straight but the pace isn't.
    const xs = Array.from({ length: 200 }, (_, i) =>
      i < 100 ? i * 4 : 400 + i / 10,
    );
    const path = xs.map((x) => ({ x, y: 0 }));
    const points = unpack(buildInkGeometry(path));
    for (let progress = 0; progress < 1; progress += 0.01) {
      const next = points.findIndex((point) => point.progress > progress);
      const a = points[next - 1];
      const b = points[next];
      const along = (progress - a.progress) / (b.progress - a.progress);
      const tip = a.x + (b.x - a.x) * along;
      expect(Math.abs(tip - curvePointAt(path, progress).x)).toBeLessThan(1);
    }
  });

  it("makes nothing of a trail with fewer than two points", () => {
    expect(buildInkGeometry([]).count).toBe(0);
    expect(buildInkGeometry([{ x: 1, y: 1 }]).count).toBe(0);
  });
});
