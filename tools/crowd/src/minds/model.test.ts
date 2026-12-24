// ABOUTME: Checks that whatever a model writes becomes something a person could really do.
// ABOUTME: Covers invented names, wrong links, and noise around the JSON.

import { describe, expect, test } from "bun:test";
import type { Situation } from "../people/mind.ts";
import { PERSONAS } from "../people/personas.ts";
import { describe as describeMoment, readDecision } from "./model.ts";

const situation: Situation = {
  persona: PERSONAS[0],
  cue: "someone spoke",
  page: {
    slug: "Octopus",
    title: "Octopus",
    secondsHere: 40,
    paragraphsRead: 2,
  },
  reading: "Octopuses have three hearts.",
  links: ["Squid", "Cuttlefish"],
  searchable: ["Squid", "Cuttlefish", "Moon"],
  canGoBack: null,
  visited: [],
  people: [
    {
      name: "Theo",
      distance: 90,
      doing: "still",
      closeness: 0.3,
      followsMe: true,
    },
  ],
  elsewhere: [{ name: "Walt", page: "Moon" }],
  chat: [{ name: "Theo", text: "three hearts", ago: 3 }],
  following: null,
  memory: ["went to Octopus"],
};
const reply = (value: object) =>
  readDecision(
    JSON.stringify({ thought: "", target: "", say: "", ...value }),
    situation,
  );

describe("readDecision", () => {
  test("keeps a link that is really there", () => {
    expect(reply({ do: "link", target: "squid" })).toMatchObject({
      do: "link",
      target: "Squid",
    });
  });
  test("turns a link that isn't on the page into a search", () => {
    expect(reply({ do: "link", target: "Moon" })).toMatchObject({
      do: "search",
      target: "Moon",
    });
  });
  test("refuses people and pages that don't exist", () => {
    expect(reply({ do: "follow", target: "Batman" })).toBeNull();
    expect(reply({ do: "link", target: "Statue of Liberty" })).toBeNull();
  });
  test("reads a name with extra words after it", () => {
    expect(reply({ do: "near", target: "Theo (still)" })).toMatchObject({
      target: "Theo",
    });
  });
  test("ignores chatter around the JSON and refuses noise", () => {
    expect(
      readDecision(
        'Sure! {"thought":"hm","do":"read","target":"","say":""} ok',
        situation,
      )?.do,
    ).toBe("read");
    expect(readDecision("no idea", situation)).toBeNull();
  });
  test("can't stop following someone it isn't following", () => {
    expect(reply({ do: "stop" })).toBeNull();
  });
});

test("the moment names who is there and what they said", () => {
  const text = describeMoment(situation);
  expect(text).toContain(
    "Theo (right beside you, following you, you've spent time together)",
  );
  expect(text).toContain("Theo: three hearts");
});
