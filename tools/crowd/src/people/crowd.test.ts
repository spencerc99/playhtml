// ABOUTME: Checks that a crowd behaves like people sharing pages, and replays from its seed.
// ABOUTME: Uses a tiny made-up town so nothing here needs a network.

import { describe, expect, test } from "bun:test";
import type { Town, TownPage } from "../town/town.ts";
import { Crowd, type TimedEvent } from "./crowd.ts";
import { READ_ON, type Decision, type Mind, type Situation } from "./mind.ts";
import { castOf } from "./personas.ts";
import { createRandom } from "./random.ts";
import { ScriptedMind } from "./script.ts";

function page(slug: string, links: string[]): TownPage {
  const text = `${slug} is a remarkable thing with chromatophores and extraordinary qualities described at length here.`;
  return {
    slug,
    title: slug,
    height: 3000,
    blocks: Array.from({ length: 12 }, (_, index) => ({
      kind: "text" as const,
      text,
      x: 200,
      y: 200 + index * 220,
      w: 800,
      h: 130,
    })),
    links: links.map((to, index) => ({
      to,
      text: to,
      x: 300 + index * 120,
      y: 240 + index * 220,
      w: 60,
      h: 18,
    })),
  };
}

const town: Town = {
  origin: "https://en.wikipedia.org",
  width: 1280,
  viewportHeight: 800,
  pages: {
    Octopus: page("Octopus", ["Moon", "Dream"]),
    Moon: page("Moon", ["Octopus", "Dream"]),
    Dream: page("Dream", ["Moon"]),
  },
};

function run(options: {
  count?: number;
  seconds?: number;
  seed?: string;
  mind?: (index: number) => Mind;
  stepMs?: number;
}) {
  const random = createRandom(options.seed ?? "test");
  const events: TimedEvent[] = [];
  const crowd = new Crowd({
    town,
    random,
    personas: castOf(options.count ?? 8),
    mindFor: (persona, index) =>
      options.mind?.(index) ??
      new ScriptedMind(random.fork(`mind-${persona.name}`)),
    startPage: () => "Octopus",
    arrivalSeconds: 2,
    onEvent: (event) => events.push(event),
  });
  const step = options.stepMs ?? 50;
  for (let now = step; now <= (options.seconds ?? 120) * 1000; now += step)
    crowd.tick(now);
  return { crowd, events };
}

/** Answers from a list, then reads. */
function playing(...decisions: Partial<Decision>[]): Mind {
  return {
    label: "test",
    decide: () => ({ ...READ_ON, ...decisions.shift() }),
  };
}

describe("Crowd", () => {
  test("the same seed replays the same afternoon", () => {
    expect(run({ seed: "again" }).events).toEqual(
      run({ seed: "again" }).events,
    );
    expect(run({ seed: "again" }).events).not.toEqual(
      run({ seed: "other" }).events,
    );
  });

  test("people read, talk and move between pages on their own", () => {
    const { events } = run({ count: 16, seconds: 240 });
    const kinds = new Set(events.map((event) => event.type));
    for (const kind of [
      "arrive",
      "depart",
      "say",
      "wave",
      "follow",
      "decide",
    ] as const) {
      expect(kinds.has(kind)).toBe(true);
    }
  });

  test("hands stay in the window and pages never scroll above the top", () => {
    const { crowd } = run({ count: 12, seconds: 90 });
    for (const { body } of crowd.people) {
      expect(body.x).toBeGreaterThanOrEqual(0);
      expect(body.x).toBeLessThanOrEqual(1280);
      expect(body.y).toBeGreaterThanOrEqual(0);
      expect(body.y).toBeLessThanOrEqual(800);
      expect(body.scrollY).toBeGreaterThanOrEqual(0);
    }
  });

  test("a follower is taken along when the person they follow clicks a link", () => {
    const { crowd, events } = run({
      count: 2,
      seconds: 60,
      mind: (index) =>
        index === 0
          ? playing({}, {}, {}, { do: "link", target: "Moon" })
          : playing({}, { do: "follow", target: "Mina" }),
    });
    const follow = events.find((event) => event.type === "follow");
    expect(follow).toMatchObject({ who: "Dev", target: "Mina" });
    const [mina, dev] = crowd.people;
    expect(mina.page).toBe("Moon");
    expect(dev.page).toBe("Moon");
    expect(
      events.find(
        (event) => event.type === "arrive" && event.how === "followed",
      ),
    ).toMatchObject({
      who: "Dev",
      page: "Moon",
    });
  });

  test("hearing someone wakes the mind with what they said", () => {
    const heard: Situation[] = [];
    const listener: Mind = {
      label: "listener",
      decide: (situation) => {
        if (situation.cue === "someone spoke") heard.push(situation);
        return READ_ON;
      },
    };
    const random = createRandom("hearing");
    const crowd = new Crowd({
      town,
      random,
      personas: castOf(1),
      mindFor: () => listener,
      startPage: () => "Octopus",
      arrivalSeconds: 0,
    });
    for (let now = 50; now < 6_000; now += 50) crowd.tick(now);
    crowd.outsiders.set("you", {
      name: "Spencer",
      page: "Octopus",
      x: 400,
      y: 300,
    });
    crowd.hear("Octopus", "Spencer", "hi mina");
    for (let now = 6_000; now < 14_000; now += 50) crowd.tick(now);
    expect(heard[0].chat.at(-1)).toMatchObject({
      name: "Spencer",
      text: "hi mina",
    });
    expect(heard[0].people.map((other) => other.name)).toContain("Spencer");
  });

  test("a slow mind never freezes the hand", async () => {
    let answer: (decision: Decision) => void = () => {};
    const slow: Mind = {
      label: "slow",
      decide: () => new Promise((resolve) => (answer = resolve)),
    };
    const random = createRandom("slow");
    const crowd = new Crowd({
      town,
      random,
      personas: castOf(1),
      mindFor: () => slow,
      startPage: () => "Octopus",
      arrivalSeconds: 0,
    });
    for (let now = 50; now < 20_000; now += 50) crowd.tick(now);
    expect(crowd.people[0].thinking).toBe(true);
    expect(crowd.people[0].paragraphsRead).toBeGreaterThan(0);
    answer({ thought: "off we go", do: "link", target: "Moon", say: "" });
    await Promise.resolve();
    await Promise.resolve();
    for (let now = 20_000; now < 32_000; now += 50) crowd.tick(now);
    expect(crowd.people[0].page).toBe("Moon");
  });
});
