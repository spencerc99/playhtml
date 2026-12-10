// ABOUTME: Tests the scrap packer and the packed view's scrolling field.
// ABOUTME: Guards that packed scraps stay in the field, never overlap, fill its gaps, and only grow downward as more are packed.

import { describe, expect, it } from "vitest";
import type { ScrapItem } from "../../components/ScrapCollage";
import {
  DEFAULT_PACK_OPTIONS,
  groupVisits,
  packField,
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

describe("packField", () => {
  const field = { width: 1424, seed: 7 };

  it("keeps every scrap inside the field's width, with none overlapping", () => {
    const { scraps } = packField(mixed(160), field);
    expect(scraps).toHaveLength(160);
    for (const scrap of scraps) {
      expect(scrap.x).toBeGreaterThanOrEqual(-0.01);
      expect(scrap.y).toBeGreaterThanOrEqual(-0.01);
      expect(scrap.x + scrap.width).toBeLessThanOrEqual(field.width + 0.01);
    }
    for (let i = 0; i < scraps.length; i += 1) {
      for (let j = i + 1; j < scraps.length; j += 1) {
        expect(overlaps(scraps[i], scraps[j])).toBe(false);
      }
    }
  });

  it("fills the field densely above its last row", () => {
    const { scraps, height } = packField(mixed(300), field);
    const lastRow = 260;
    const filled = scraps
      .filter((scrap) => scrap.y + scrap.height <= height - lastRow)
      .reduce((sum, scrap) => sum + scrap.width * scrap.height, 0);
    expect(filled / (field.width * (height - lastRow))).toBeGreaterThan(0.6);
  });

  it("only adds to the bottom when more of the same list is packed", () => {
    const items = mixed(240);
    const first = packField(items.slice(0, 120), field);
    const more = packField(items, field);
    expect(more.scraps.slice(0, 120)).toEqual(first.scraps);
    expect(more.height).toBeGreaterThan(first.height);
  });

  it("keeps words at the size the page gives them", () => {
    const items = [heading(0, 1), ...mixed(30).slice(1)];
    const { scraps } = packField(items, {
      ...field,
      wordSize: () => ({ width: 260, height: 44 }),
    });
    const words = scraps.find((scrap) => scrap.item.kind === "heading");
    expect(words).toMatchObject({ width: 260, height: 44 });
  });

  it("lays out the same scraps the same way every time", () => {
    expect(packField(mixed(80), field)).toEqual(packField(mixed(80), field));
  });

  it("packs a long history quickly enough to extend while scrolling", () => {
    const items = mixed(1200);
    const started = performance.now();
    packField(items, field);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
