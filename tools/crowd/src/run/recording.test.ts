// ABOUTME: Tests that a played-back crowd is where the original was, whenever you look.
// ABOUTME: Uses a small made-up town so nothing has to be surveyed first.

import { expect, test } from "bun:test";
import { Crowd } from "../people/crowd.ts";
import { castOf } from "../people/personas.ts";
import { createRandom } from "../people/random.ts";
import { ScriptedMind } from "../people/script.ts";
import type { Town, TownPage } from "../town/town.ts";
import { Journal } from "./journal.ts";
import { Recording } from "./recording.ts";

function page(slug: string, to: string): TownPage {
  const blocks = Array.from({ length: 12 }, (_, index) => ({
    kind: "text" as const,
    text: "Many kinds of octopus change color when they are resting between the rocks at the bottom of the sea.",
    x: 260,
    y: 200 + index * 160,
    w: 460,
    h: 130,
  }));
  return {
    slug,
    title: slug,
    height: 2400,
    blocks,
    links: [{ to, text: to, x: 300, y: 260, w: 60, h: 18 }],
  };
}

const town: Town = {
  origin: "https://en.wikipedia.org",
  width: 1280,
  viewportHeight: 800,
  pages: { Octopus: page("Octopus", "Squid"), Squid: page("Squid", "Octopus") },
};

test("playback puts people where they were", () => {
  const random = createRandom("playback");
  const journal = new Journal("playback", "script");
  const crowd = new Crowd({
    town,
    random,
    personas: castOf(5),
    mindFor: (persona) => new ScriptedMind(random.fork(persona.name)),
    onEvent: (event) => journal.note(event),
  });
  const seen: Array<{
    t: number;
    name: string;
    page: string | null;
    x: number;
    y: number;
  }> = [];
  for (let now = 0; now <= 60_000; now += 50) {
    crowd.tick(now);
    journal.sample(crowd);
    if (now % 1_000 !== 0) continue;
    for (const person of crowd.people) {
      seen.push({
        t: now,
        name: person.persona.name,
        page: person.page,
        x: person.body.x,
        y: person.body.pageY,
      });
    }
  }
  const recording = new Recording(
    JSON.parse(JSON.stringify(journal.data(crowd))),
  );
  let compared = 0;
  // Backwards, so seeking is tested as well as playing.
  for (const moment of seen.reverse()) {
    if (moment.t !== recording.now) recording.seek(moment.t);
    const spot = recording.spot(moment.name);
    if (moment.page === null) continue;
    expect(spot?.page).toBe(moment.page);
    expect(Math.abs(spot!.x - moment.x)).toBeLessThan(2);
    expect(Math.abs(spot!.y - moment.y)).toBeLessThan(2);
    compared += 1;
  }
  expect(compared).toBeGreaterThan(150);
});
