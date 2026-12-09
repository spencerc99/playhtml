// ABOUTME: Tests the scrap packer and the fit that scales a packing to fill the drift's stage.
// ABOUTME: Guards that packed scraps stay on the stage, never overlap, keep their visits together, and fill it.

import { describe, expect, it } from "vitest";
import type { ScrapItem } from "../../components/ScrapCollage";
import {
  DEFAULT_PACK_OPTIONS,
  fitPacking,
  groupVisits,
  packScraps,
  type PackedScrap,
} from "../scrapPacking";

function image(
  index: number,
  page: number,
  size: [number, number] = [600, 400],
): ScrapItem {
  return {
    id: `scrap_${index}`,
    key: `image:${index}`,
    kind: "image",
    src: `https://example.com/${index}.png`,
    naturalWidth: size[0],
    naturalHeight: size[1],
    pageTitle: `Page ${page}`,
    domain: "example.com",
    pageUrl: `https://example.com/page/${page}`,
    ts: 1_700_000_000_000 - index * 1000,
  } as ScrapItem;
}

function heading(index: number, page: number): ScrapItem {
  return {
    id: `scrap_${index}`,
    key: `heading:${index}`,
    kind: "heading",
    text: "Field notes",
    styles: { fontSize: "32px" },
    pageTitle: `Page ${page}`,
    domain: "example.com",
    pageUrl: `https://example.com/page/${page}`,
    ts: 1_700_000_000_000 - index * 1000,
  } as ScrapItem;
}

const SIZES: [number, number][] = [
  [600, 400],
  [400, 600],
  [500, 500],
  [1200, 300],
  [120, 90],
  [2000, 1400],
];

function mixed(count: number): ScrapItem[] {
  return Array.from({ length: count }, (_, index) =>
    image(index, Math.floor(index / 4), SIZES[index % SIZES.length]),
  );
}

function overlaps(a: PackedScrap, b: PackedScrap): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    b.x < a.x + a.width - 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    b.y < a.y + a.height - 0.5
  );
}

describe("groupVisits", () => {
  it("starts a new visit whenever the page changes, even back to an earlier one", () => {
    const visits = groupVisits([
      image(0, 1),
      image(1, 1),
      image(2, 2),
      image(3, 1),
    ]);
    expect(visits.map((visit) => visit.map((item) => item.id))).toEqual([
      ["scrap_0", "scrap_1"],
      ["scrap_2"],
      ["scrap_3"],
    ]);
  });
});

describe("packScraps", () => {
  it("never overlaps two scraps", () => {
    const { scraps } = packScraps(mixed(60), {
      ...DEFAULT_PACK_OPTIONS,
      width: 900,
      seed: 3,
    });
    expect(scraps).toHaveLength(60);
    for (let i = 0; i < scraps.length; i += 1) {
      for (let j = i + 1; j < scraps.length; j += 1) {
        expect(overlaps(scraps[i], scraps[j])).toBe(false);
      }
    }
  });
});

describe("fitPacking", () => {
  const stage = { width: 1440, height: 836, seed: 7, inset: 8 };

  it("keeps every scrap on the stage", () => {
    const { scraps } = fitPacking(mixed(120), stage);
    expect(scraps.length).toBeGreaterThan(0);
    for (const scrap of scraps) {
      expect(scrap.x).toBeGreaterThanOrEqual(stage.inset - 0.01);
      expect(scrap.y).toBeGreaterThanOrEqual(stage.inset - 0.01);
      expect(scrap.x + scrap.width).toBeLessThanOrEqual(
        stage.width - stage.inset + 0.01,
      );
      expect(scrap.y + scrap.height).toBeLessThanOrEqual(
        stage.height - stage.inset + 0.01,
      );
    }
  });

  it("grows a few scraps to fill the stage and shrinks many to fit it", () => {
    const few = fitPacking(mixed(12), stage);
    const many = fitPacking(mixed(200), stage);
    expect(few.scraps).toHaveLength(12);
    expect(many.scraps).toHaveLength(200);
    expect(few.scale).toBeGreaterThan(many.scale);
    const covered = (scraps: PackedScrap[]) =>
      scraps.reduce((sum, scrap) => sum + scrap.width * scrap.height, 0) /
      (stage.width * stage.height);
    expect(covered(few.scraps)).toBeGreaterThan(0.35);
    expect(covered(many.scraps)).toBeGreaterThan(0.35);
  });

  it("keeps words at the size the page gives them", () => {
    const items = [heading(0, 1), ...mixed(30).slice(1)];
    const { scraps } = fitPacking(items, {
      ...stage,
      wordSize: () => ({ width: 260, height: 44 }),
    });
    const words = scraps.find((scrap) => scrap.item.kind === "heading");
    expect(words).toMatchObject({ width: 260, height: 44 });
  });

  it("lays out the same scraps the same way every time", () => {
    const first = fitPacking(mixed(80), stage);
    const second = fitPacking(mixed(80), stage);
    expect(second).toEqual(first);
  });

  it("packs a full drift quickly enough to run on every shuffle", () => {
    const items = mixed(300);
    const started = performance.now();
    fitPacking(items, stage);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
