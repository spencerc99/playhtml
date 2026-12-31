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

/** The box a scrap fills once drawn at its tilt, turned about its center. */
function drawnBounds(scrap: PackedScrap) {
  const turn = (Math.abs(scrap.rotation) * Math.PI) / 180;
  const width = scrap.width * Math.cos(turn) + scrap.height * Math.sin(turn);
  const height = scrap.width * Math.sin(turn) + scrap.height * Math.cos(turn);
  const centerX = scrap.x + scrap.width / 2;
  const centerY = scrap.y + scrap.height / 2;
  return {
    left: centerX - width / 2,
    top: centerY - height / 2,
    right: centerX + width / 2,
    bottom: centerY + height / 2,
  };
}

function overlaps(a: PackedScrap, b: PackedScrap): boolean {
  const one = drawnBounds(a);
  const two = drawnBounds(b);
  return (
    one.left < two.right - 0.5 &&
    two.left < one.right - 0.5 &&
    one.top < two.bottom - 0.5 &&
    two.top < one.bottom - 0.5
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

  it("gathers by whatever visitOf answers, such as a group number", () => {
    const visits = groupVisits(
      [image(0, 1), image(1, 2), image(2, 3), image(3, 1)],
      (item) => (item.id === "scrap_3" ? 1 : 0),
    );
    expect(visits.map((visit) => visit.map((item) => item.id))).toEqual([
      ["scrap_0", "scrap_1", "scrap_2"],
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
    expect(scraps.some((scrap) => Math.abs(scrap.rotation) > 2)).toBe(true);
    for (const scrap of scraps) {
      const drawn = drawnBounds(scrap);
      expect(drawn.left).toBeGreaterThanOrEqual(-0.01);
      expect(drawn.top).toBeGreaterThanOrEqual(-0.01);
      expect(drawn.right).toBeLessThanOrEqual(field.width + 0.01);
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

  it("keeps a group's placed scraps still when more of it is packed", () => {
    // One group that runs across the join between two blocks.
    const grouped = { ...field, visitOf: () => 0, sizeBlock: 120 };
    const items = mixed(240);
    const first = packField(items.slice(0, 120), grouped);
    const more = packField(items, grouped);
    const placed = (scraps: PackedScrap[]) =>
      new Map(scraps.map((scrap) => [scrap.item.key, scrap]));
    const before = placed(first.scraps);
    const after = placed(more.scraps);
    for (const [key, scrap] of before) expect(after.get(key)).toEqual(scrap);
  });

  it("keeps blocks lined up with the caller's chunks when a scrap has no size", () => {
    const grouped = { ...field, visitOf: () => 0, sizeBlock: 120 };
    const items = mixed(240);
    items[5] = image(5, 1, [0, 0]);
    const first = packField(items.slice(0, 120), grouped);
    const more = packField(items, grouped);
    expect(first.scraps).toHaveLength(119);
    const after = new Map(more.scraps.map((scrap) => [scrap.item.key, scrap]));
    for (const scrap of first.scraps) {
      expect(after.get(scrap.item.key)).toEqual(scrap);
    }
  });

  it("closes up the space of scraps left out, moving nothing ahead of them", () => {
    const items = mixed(200);
    // A whole stretch of pages whose pictures are gone.
    const gone = new Set(items.slice(60, 120).map((item) => item.key));
    const full = packField(items, field);
    const closed = packField(items, { ...field, leaveOut: gone });
    expect(closed.scraps).toHaveLength(140);
    expect(closed.scraps.slice(0, 60)).toEqual(full.scraps.slice(0, 60));
    expect(closed).toEqual(
      packField(
        items.filter((item) => !gone.has(item.key)),
        field,
      ),
    );
    expect(closed.height).toBeLessThan(full.height * 0.8);
  });

  it("packs the same field when it carries on from an earlier one", () => {
    const items = mixed(400);
    const gone = new Set([items[37].key, items[38].key, items[210].key]);
    const grouped = {
      visitOf: (item: ScrapItem) => Math.floor(-item.ts / 90_000),
      sizeBlock: 160,
    };
    for (const options of [field, { ...field, ...grouped }]) {
      const previous = packField(items.slice(0, 160), options);
      expect(packField(items, { ...options, previous })).toEqual(
        packField(items, options),
      );
      expect(
        packField(items, { ...options, previous, leaveOut: gone }),
      ).toEqual(packField(items, { ...options, leaveOut: gone }));
    }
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

  it("leaves out scraps saved without a size instead of failing", () => {
    const items = [image(999, 0, [0, 0]), ...mixed(20)];
    const { scraps } = packField(items, field);
    expect(scraps).toHaveLength(20);
    expect(scraps.map((scrap) => scrap.item.id)).not.toContain("scrap_999");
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
