import { describe, expect, it } from "vitest";
import { renderPaperGrainPixels } from "../paperGrainTile";

describe("renderPaperGrainPixels", () => {
  it("draws a square tile at the requested device scale", () => {
    const tile = renderPaperGrainPixels(2, 16);
    expect(tile.width).toBe(32);
    expect(tile.height).toBe(32);
    expect(tile.data.length).toBe(32 * 32 * 4);
  });

  it("draws the same grain every time", () => {
    const a = renderPaperGrainPixels(1, 24);
    const b = renderPaperGrainPixels(1, 24);
    expect(Array.from(a.data)).toEqual(Array.from(b.data));
  });

  it("keeps the speckle sparse and pale, like the SVG filters it replaces", () => {
    const { data } = renderPaperGrainPixels(1, 64);
    let alphaSum = 0;
    let lightSum = 0;
    let covered = 0;
    for (let i = 0; i < data.length; i += 4) {
      alphaSum += data[i + 3];
      if (data[i + 3] > 0) {
        covered++;
        lightSum += (data[i] + data[i + 1] + data[i + 2]) / 3;
      }
    }
    const pixels = data.length / 4;
    // Measured against Chrome's own feTurbulence render of the same recipe:
    // most pixels carry a little ink, at low alpha, in mid-to-light tones.
    expect(alphaSum / pixels / 255).toBeGreaterThan(0.03);
    expect(alphaSum / pixels / 255).toBeLessThan(0.25);
    expect(covered / pixels).toBeGreaterThan(0.3);
    expect(lightSum / covered).toBeGreaterThan(100);
  });
});
