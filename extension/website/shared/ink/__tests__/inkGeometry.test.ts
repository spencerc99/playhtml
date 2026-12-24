// ABOUTME: Checks the packed centerline a trail becomes before it reaches the GPU.
// ABOUTME: Covers smoothing, tapers, chunk bounds and the opacity used when redrawing over ink.

import { describe, expect, it } from "vitest";
import {
  CHUNK_SEGMENTS,
  WORDS_PER_POINT,
  buildInkGeometry,
  curvePointAt,
  opacityOver,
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
    expect(points[points.length - 1]).toMatchObject({ x: 1990, y: 40, progress: 1 });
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
    const carriedOn = unpack(buildInkGeometry(zigzag, true));
    expect(carriedOn.every(({ startTaper }) => startTaper === 1)).toBe(true);
    expect(carriedOn[carriedOn.length - 1].endTaper).toBe(0);
  });

  it("bounds every chunk's points, including the one it shares with the next", () => {
    const geometry = buildInkGeometry(zigzag);
    const points = unpack(geometry);
    points.slice(0, -1).forEach((_, segment) => {
      const at = Math.floor(segment / CHUNK_SEGMENTS) * 4;
      const [minX, minY, maxX, maxY] = geometry.chunkBounds.slice(at, at + 4);
      for (const { x, y } of [points[segment], points[segment + 1]]) {
        expect(x).toBeGreaterThanOrEqual(minX);
        expect(x).toBeLessThanOrEqual(maxX);
        expect(y).toBeGreaterThanOrEqual(minY);
        expect(y).toBeLessThanOrEqual(maxY);
      }
    });
  });

  it("makes nothing of a trail with fewer than two points", () => {
    expect(buildInkGeometry([]).count).toBe(0);
    expect(buildInkGeometry([{ x: 1, y: 1 }]).count).toBe(0);
  });
});

describe("opacityOver", () => {
  it("reads as the target once it is painted over what was there", () => {
    const under = 0.22;
    const painted = opacityOver(0.7, under);
    expect(painted + under * (1 - painted)).toBeCloseTo(0.7);
  });

  it("paints nothing over ink that is already darker", () => {
    expect(opacityOver(0.2, 0.5)).toBe(0);
    expect(opacityOver(0.5, 1)).toBe(0);
  });
});
