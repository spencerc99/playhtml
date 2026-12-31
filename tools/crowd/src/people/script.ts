// ABOUTME: A mind that runs on weights and stock phrases, with no model behind it.
// ABOUTME: Free, instant and repeatable, so it can fill a crowd or replay a bug.

import type { Decision, Mind, Situation } from "./mind.ts";
import type { SeededRandom } from "./random.ts";

const GREETINGS = [
  "hi",
  "hello",
  "oh hey",
  "hi {name}",
  "hey {name}",
  "oh, someone's here",
];
const REPLIES = [
  "haha",
  "same",
  "yes",
  "wait really",
  "no way",
  "i know right",
  "ha",
  "hm",
  "true",
  "ooh",
];
const REMARKS = [
  "{word}??",
  "wait, {word}",
  "ok {word}",
  "never heard of {word}",
  "{word}. good word",
];
const PLACES = [
  "anyone been to {link}?",
  "going to {link}",
  "{link} next i think",
  "come see {link}",
];
const FILLER = [
  "this picture",
  "so quiet in here",
  "why am i reading this",
  "whoa",
  "nice",
];

function longWords(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/\b[a-z]{9,}\b/g) ?? [])];
}

export class ScriptedMind implements Mind {
  readonly label = "script";

  constructor(private random: SeededRandom) {}

  decide(situation: Situation): Decision {
    const { random } = this;
    const { persona, cue, page, people, chat, following } = situation;
    const nearest = people[0];
    const freshLine = chat
      .filter((line) => line.name !== persona.name && line.ago < 12)
      .at(-1);
    const spokenTo = cue === "someone spoke" && freshLine !== undefined;
    const restless = Math.min(
      2.5,
      page.paragraphsRead * 0.35 + page.secondsHere / 70,
    );

    const choice = random.weighted([
      { value: "read", weight: 0.4 + persona.patience * 2.4 },
      {
        value: "link",
        weight: situation.links.length
          ? persona.curiosity * (0.25 + restless)
          : 0,
      },
      { value: "back", weight: situation.canGoBack ? 0.08 * restless : 0 },
      {
        value: "search",
        weight: situation.links.length ? 0.05 * restless : restless,
      },
      {
        value: "visit",
        weight: situation.elsewhere.length
          ? persona.warmth * restless * (people.length ? 0.06 : 0.5)
          : 0,
      },
      {
        value: "say",
        weight: people.length ? persona.warmth * (spokenTo ? 3 : 0.22) : 0,
      },
      {
        value: "near",
        weight: nearest && nearest.distance > 160 ? persona.warmth * 0.7 : 0,
      },
      {
        value: "follow",
        weight:
          nearest && !following && nearest.distance < 400
            ? persona.warmth * (0.12 + nearest.closeness * 0.8)
            : 0,
      },
      { value: "stop", weight: following ? 0.12 + persona.curiosity * 0.3 : 0 },
      {
        value: "wave",
        weight: nearest
          ? persona.warmth * (cue === "someone waved at me" ? 4 : 0.18)
          : 0,
      },
      { value: "leave", weight: 0.02 * restless },
    ] as const);

    const answer = (target = "", say = ""): Decision => ({
      thought: "",
      do: choice,
      target,
      say,
    });
    switch (choice) {
      case "link":
        return answer(this.pickPage(situation, situation.links));
      case "search":
        return answer(this.pickPage(situation, situation.searchable));
      case "visit":
        return answer(this.random.pick(situation.elsewhere).name);
      case "say":
        return answer("", this.phrase(situation, spokenTo));
      case "near":
      case "follow":
      case "wave":
        return answer(nearest?.name ?? "");
      default:
        return answer();
    }
  }

  private pickPage(situation: Situation, options: string[]): string {
    return this.random.weighted(
      options.map((value) => ({
        value,
        weight:
          (situation.persona.likes.some(
            (slug) => slug.replaceAll("_", " ") === value,
          )
            ? 3
            : 1) /
          (situation.memory.some((line) => line.includes(value)) ? 3 : 1),
      })),
    );
  }

  private phrase(situation: Situation, reply: boolean): string {
    const { random } = this;
    const words = longWords(situation.reading);
    const pool = reply
      ? [...REPLIES, ...GREETINGS]
      : [
          ...GREETINGS,
          ...FILLER,
          ...(words.length ? REMARKS : []),
          ...(situation.links.length ? PLACES : []),
        ];
    return random
      .pick(pool)
      .replace("{name}", (situation.people[0]?.name ?? "").toLowerCase())
      .replace("{word}", words.length ? random.pick(words) : "")
      .replace(
        "{link}",
        situation.links.length
          ? random.pick(situation.links).toLowerCase()
          : "",
      )
      .trim();
  }
}
