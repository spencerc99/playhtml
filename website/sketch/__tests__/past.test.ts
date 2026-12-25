// ABOUTME: Checks the line of everything tried: nothing is lost when a change is made from an earlier moment.
// ABOUTME: Also checks that quick typing counts as one moment and that each moment has a readable label.

import { describe, expect, it } from "vitest";
import { Past } from "../past";
import { makeThing } from "../things";

const table = (text: string, more = {}) =>
  JSON.stringify({
    things: [
      {
        ...makeThing({ kind: "image", name: "bench", text }),
        id: "b",
        ...more,
      },
    ],
    words: [],
  });

describe("past", () => {
  it("keeps later tries when changing something from an earlier one", () => {
    const past = new Past();
    for (const t of ["", "jumps", "spins", "sways"]) past.add(table(t));
    expect(past.go(1)!.saved).toBe(table("jumps"));
    past.add(table("jumps slowly"));
    expect(past.moments.map((m) => JSON.parse(m.saved).things[0].text)).toEqual(
      ["", "jumps", "spins", "sways", "jumps", "jumps slowly"],
    );
    expect(past.go(past.at - 1)!.saved).toBe(table("jumps"));
  });

  it("counts quick typing as one moment, and a pause as the end of it", () => {
    const past = new Past();
    past.add(table(""), "", undefined, 0);
    past.add(table("j"), "", "typing", 100);
    past.add(table("ju"), "", "typing", 300);
    past.add(table("jumps"), "", "typing", 900);
    past.add(table("jumps up"), "", "typing", 9000);
    expect(past.moments.length).toBe(3);
  });

  it("ignores a change that changed nothing", () => {
    const past = new Past();
    past.add(table("jumps"));
    expect(past.add(table("jumps"))).toBe(false);
    expect(past.go(4)).toBe(null);
  });

  it("says what each change was", () => {
    const past = new Past();
    past.add(table("jumps"));
    past.add(table("spins"));
    past.add(table("spins", { x: 90 }));
    past.add(table("sways", { x: 90 }), "the bench: calmer");
    expect(past.moments.map((m) => m.label)).toEqual([
      "the start",
      "the bench: spins",
      "moved the bench",
      "the bench: calmer",
    ]);
  });
});
