// ABOUTME: Tests how the scraps page's drifting arrangement becomes collage pieces for export.
// ABOUTME: Guards placement, stacking order, and the mat caption.

import { describe, expect, it } from "vitest";
import type {
  DriftArrangement,
  ScrapItem,
} from "@movement/components/ScrapCollage";
import { driftCaption, driftPieces } from "../entrypoints/scraps/driftExport";

function image(made: number): ScrapItem {
  return {
    id: `scrap_${made}`,
    key: `image:${made}`,
    kind: "image",
    src: `https://example.com/${made}.png`,
    naturalWidth: 100,
    naturalHeight: 80,
    pageTitle: "A page",
    domain: "example.com",
    pageUrl: "https://example.com/page",
    ts: 1_700_000_000_000,
  } as ScrapItem;
}

describe("driftPieces", () => {
  it("keeps each scrap's place, size and turn, uncropped", () => {
    const arrangement: DriftArrangement = {
      width: 800,
      height: 600,
      scraps: [
        {
          item: image(1),
          x: 12,
          y: 40,
          width: 120,
          height: 96,
          rotation: -4,
          zIndex: 3,
        },
      ],
    };
    const [piece] = driftPieces(arrangement);
    expect(piece).toMatchObject({
      scrapId: "scrap_1",
      x: 12,
      y: 40,
      width: 120,
      height: 96,
      rotation: -4,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      flipX: false,
      flipY: false,
    });
    expect(piece.scrap).toBe(arrangement.scraps[0].item);
  });

  it("stacks by z-index, and by layout order where z-indexes tie", () => {
    const at = { x: 0, y: 0, width: 10, height: 10, rotation: 0 };
    const pieces = driftPieces({
      width: 100,
      height: 100,
      scraps: [
        { ...at, item: image(1), zIndex: 50 },
        { ...at, item: image(2), zIndex: 2 },
        { ...at, item: image(3), zIndex: 2 },
        { ...at, item: image(4), zIndex: 80 },
      ],
    });
    const stacked = [...pieces]
      .sort((a, b) => a.z - b.z)
      .map((piece) => piece.scrapId);
    expect(stacked).toEqual(["scrap_2", "scrap_3", "scrap_1", "scrap_4"]);
    expect(new Set(pieces.map((piece) => piece.id)).size).toBe(4);
  });
});

describe("driftCaption", () => {
  it("counts the scraps drawn", () => {
    const at = new Date(2026, 11, 9).getTime();
    expect(driftCaption(1, at).detail).toMatch(/^1 scrap · /);
    expect(driftCaption(24, at)).toMatchObject({
      title: "internet scraps",
      detail: expect.stringMatching(/^24 scraps · .*2026$/),
    });
  });
});
