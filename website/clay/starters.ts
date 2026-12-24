// ABOUTME: What is on the table when it opens, so the first thing anyone sees is already alive.
// ABOUTME: Positions are worked out from the room there is.

import type { SavedTable } from "./table";
import { SCRAPS, makeThing, type Point, type Thing } from "./things";

export const scrapThing = (
  name: string,
  x: number,
  y: number,
  text: string,
  more: Partial<Thing> = {},
): Thing => {
  const s = SCRAPS.find((q) => q.name === name)!;
  return makeThing({ ...s, kind: "image", x, y, text, ...more });
};

/** A soft lump of clay, slightly uneven, for places that need one before anybody has drawn. */
export function lump(radius: number, seed = 1): Point[] {
  const n = 40;
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const r =
      radius *
      (1 + 0.1 * Math.sin(a * 3 + seed) + 0.06 * Math.sin(a * 5 + seed * 2));
    return [Math.cos(a) * r * 1.15, Math.sin(a) * r] as Point;
  });
}

export function firstTable(w: number, h: number): SavedTable {
  const at = (x: number, y: number): [number, number] => [w * x, h * y];
  if (w < 640) {
    return {
      words: [],
      things: [
        scrapThing("lamp", ...at(0.27, 0.24), "when touched, lights up", {
          w: 104,
          h: 151,
        }),
        scrapThing(
          "cloud",
          ...at(0.7, 0.2),
          "drifts. when the lamp is touched, rains",
          { w: 140, h: 67 },
        ),
        scrapThing(
          "bench",
          ...at(0.5, 0.62),
          "when touched, hops then wobbles",
          { w: 170, h: 101 },
        ),
      ],
    };
  }
  return {
    words: [],
    things: [
      scrapThing("lamp", ...at(0.18, 0.34), "when touched, lights up"),
      scrapThing(
        "cloud",
        ...at(0.45, 0.2),
        "drifts. when the lamp is touched, rains",
      ),
      scrapThing(
        "bench",
        ...at(0.72, 0.36),
        "when you come close, runs away a little",
      ),
      scrapThing(
        "cortado",
        ...at(0.4, 0.62),
        "when touched, jumps, then spins",
      ),
      makeThing({
        kind: "shape",
        name: "lump",
        color: "#c0373c",
        points: lump(48),
        w: 120,
        h: 106,
        x: w * 0.66,
        y: h * 0.74,
        text: "breathes slowly",
      }),
    ],
  };
}
