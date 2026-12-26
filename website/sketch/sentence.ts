// ABOUTME: Reads the sentence under a thing: which moment starts each part, which word it plays, and how much.
// ABOUTME: Runs on every keystroke with no model, so whatever it understands is alive before the person stops typing.

import type { WordSpec } from "./builtinWords";

export type MomentKind =
  | "always"
  | "touched"
  | "hovered"
  | "near"
  | "held"
  | "dropped"
  | "arrives"
  | "every"
  | "hours"
  | "thing";

export interface Moment {
  kind: MomentKind;
  start: number;
  end: number;
  seconds?: number;
  /** Only on this many touches. */
  times?: number;
  hours?: [number, number];
  /** Another thing on the table. */
  thingId?: string;
}

export interface Phrase {
  /** Stable while the words stay the same, so squeezed amounts survive typing elsewhere. */
  key: string;
  moment: Moment;
  start: number;
  end: number;
  text: string;
  /** Where the known word sits, for squeezing it. */
  wordStart: number;
  wordEnd: number;
  wordId: string | null;
  /** The table does not know all of this phrase. `wordId`, if any, stands in until a model answers. */
  unknown: boolean;
  amount: number;
  pace: number;
  stays: boolean | null;
  afterPrevious: boolean;
  say?: string;
  color?: string;
  targetId?: string;
}

/** A moment the person wrote that the table can't start from yet. */
export interface UnknownMoment {
  start: number;
  end: number;
  text: string;
}

export interface Sentence {
  phrases: Phrase[];
  unknownMoments: UnknownMoment[];
}

export interface NamedThing {
  id: string;
  name: string;
}

const COLORS =
  "red|orange|yellow|green|blue|purple|pink|brown|black|white|gray|grey|gold|teal|navy|maroon|coral|crimson|lavender|turquoise|magenta|cyan|lime|tomato|salmon|violet|indigo";

const MOMENTS: { kind: MomentKind; re: RegExp; hours?: [number, number] }[] = [
  {
    kind: "touched",
    re: /\b(?:(?:when(?:ever)?|if|once|after|each time|every time)\s+)?(?:(?:it(?:'s| is| gets)?|someone|somebody|you|i|people)\s+)?(?:(?:is|are|gets|get)\s+)?(?:touched|clicked|tapped|pressed|poked|touch(?:es)?|click(?:s)?|tap(?:s)?|press(?:es)?|poke(?:s)?)(?:\s+(?:it|me|this))?\b/,
  },
  {
    kind: "near",
    re: /\b(?:when(?:ever)?|if|while|as)\s+(?:someone|somebody|you|i|people|the mouse|the cursor|a cursor|a mouse|my mouse|anyone)\s+(?:(?:comes?|gets?|is|are|goes)\s+)?(?:close|near|nearby|closer|approach(?:es)?)(?:\s+to it|\s+it)?\b/,
  },
  {
    kind: "hovered",
    re: /\b(?:when(?:ever)?|if|while|on)\s+(?:(?:it(?:'s| is)?|someone|somebody|you|i|the mouse is|the mouse)\s+)?(?:hover(?:ed|s|ing)?(?: over)?|looked at|over)(?:\s+(?:it|on it|over it))?\b/,
  },
  {
    kind: "held",
    re: /\b(?:when(?:ever)?|if|while)\s+(?:(?:it(?:'s| is)?|someone|somebody|you|i)\s+)?(?:being\s+)?(?:held|dragged|carried|moved|picked up|pick it up|hold it|drag it|holds it|drags it)\b/,
  },
  {
    kind: "dropped",
    re: /\b(?:when(?:ever)?|if|once|after)\s+(?:(?:it(?:'s| is)?|someone|somebody|you|i)\s+)?(?:dropped|put down|let go(?: of)?|lands|drop it|drops it|released)\b/,
  },
  {
    kind: "arrives",
    re: /\b(?:when(?:ever)?|if|each time|every time)\s+(?:someone|somebody|a (?:person|visitor|friend|stranger)|people|a new person|anyone|another person)(?:\s+(?:new|else))?\s+(?:arrives?|visits?|joins?|comes? (?:here|in|by|online)|shows? up|enters?|is here)\b/,
  },
  {
    kind: "hours",
    hours: [20, 6],
    re: /\b(?:when it(?:'s| is) (?:dark|night|late)|(?:only )?at night|after dark|overnight)\b/,
  },
  {
    kind: "hours",
    hours: [6, 11],
    re: /\b(?:when it(?:'s| is) morning|(?:only )?in the morning|at dawn|at breakfast)\b/,
  },
  {
    kind: "hours",
    hours: [6, 20],
    re: /\b(?:during the day|in the daytime|when it(?:'s| is) (?:light|day))\b/,
  },
  { kind: "always", re: /\b(?:always|all the time|forever|constantly)\b/ },
];

const MORE: [RegExp, number, number][] = [
  // pattern, amount change, pace multiplier
  [/\b(?:very slowly|sleepily|lazily)\b/g, 0, 0.35],
  [/\b(?:very|really) (?:quickly|fast)\b/g, 0, 2.6],
  [/\b(?:a tiny bit|barely|the tiniest bit)\b/g, -0.35, 1],
  [
    /\b(?:a little bit|a little|a bit|slightly|gently|softly|softer|gentler|less|smaller|lightly)\b/g,
    -0.2,
    1,
  ],
  [
    /\b(?:a whole lot|a lot|wildly|like crazy|hugely|enormously|as much as possible)\b/g,
    0.6,
    1,
  ],
  [/\b(?:very|really|more|bigger|harder|higher|strongly|big|much)\b/g, 0.25, 1],
  [/\b(?:slowly|slower|slow)\b/g, 0, 0.55],
  [/\b(?:quickly|fast|faster|quick)\b/g, 0, 1.7],
];

const STAYS =
  /\b(?:and stays|stays that way|stays like that|and stay|until touched again|for good)\b/;
const MOMENTARY = /\b(?:for a moment|for a second|briefly|once|for a bit)\b/;
const FILLER =
  /\b(?:it|its|it's|the|a|an|to|is|are|be|gets|get|will|starts|start|goes|go|becomes|become|then|and|also|up|down|this|that|of|on|in|at|with|just|so|too|please|makes|make|everyone|for everyone)\b/g;

const blank = (s: string) => " ".repeat(s.length);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Clause {
  start: number;
  end: number;
  /** The word or mark that led into this clause. */
  joiner: string;
}

function splitClauses(masked: string): Clause[] {
  const out: Clause[] = [];
  const re =
    /(\s+and then\s+|,\s*and then\s+|,\s*then\s+|\s+then\s+|,\s*and\s+|\s+and\s+(?!stays?\b)|[,;.\n]+\s*)/g;
  let from = 0;
  let joiner = "";
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    if (m.index > from) out.push({ start: from, end: m.index, joiner });
    joiner = m[0];
    from = m.index + m[0].length;
  }
  if (from < masked.length)
    out.push({ start: from, end: masked.length, joiner });
  return out;
}

export function readSentence(
  text: string,
  words: WordSpec[],
  things: NamedThing[] = [],
): Sentence {
  // Quoted speech is hidden from every rule except "says".
  const masked = text
    .toLowerCase()
    .replace(/["“][^"”]*["”]?/g, (q) => "\u0001".repeat(q.length));
  const lexicon = words
    .flatMap((w) => w.says.map((s) => ({ s: s.toLowerCase(), w })))
    .sort((a, b) => b.s.length - a.s.length);

  const phrases: Phrase[] = [];
  const unknownMoments: UnknownMoment[] = [];
  let moment: Moment | null = null;
  let sentenceStart = 0;
  const seen = new Map<string, number>();

  for (const clause of splitClauses(masked)) {
    if (/[.;\n]/.test(clause.joiner)) {
      moment = null;
      sentenceStart = phrases.length;
    }
    let rest = masked.slice(clause.start, clause.end);
    const found = findMoment(rest, clause.start, things);
    if (found) {
      rest = rest.replace(found.matched, blank);
      const hadNone = moment === null;
      moment = found.moment;
      // "jumps and spins when touched": the moment written last covers what came before it.
      if (hadNone) {
        for (let i = sentenceStart; i < phrases.length; i++) {
          if (
            phrases[i].moment.kind === "always" &&
            phrases[i].moment.start < 0
          ) {
            phrases[i].moment = moment;
          }
        }
      }
    } else {
      const strange = /\b(?:when(?:ever)?|if|while)\s+[^,]+/.exec(rest);
      if (strange) {
        unknownMoments.push({
          start: clause.start + strange.index,
          end: clause.start + strange.index + strange[0].length,
          text: strange[0].trim(),
        });
        rest = rest.replace(strange[0], blank);
      }
    }

    const every = /\bevery\s+(?:(\d+(?:\.\d+)?)\s+)?(seconds?|minutes?)\b/.exec(
      rest,
    );
    if (every) {
      const n =
        Number(every[1] ?? 1) * (every[2].startsWith("minute") ? 60 : 1);
      moment = {
        kind: "every",
        seconds: Math.max(0.3, n),
        start: clause.start + every.index,
        end: clause.start + every.index + every[0].length,
      };
      rest = rest.replace(every[0], blank);
    }

    let stays: boolean | null = null;
    rest = rest.replace(STAYS, (s) => ((stays = true), blank(s)));
    rest = rest.replace(MOMENTARY, (s) => ((stays = false), blank(s)));

    if (!rest.trim()) continue;

    let hit: { s: string; w: WordSpec; at: number } | null = null;
    for (const { s, w } of lexicon) {
      const at = rest.search(new RegExp(`(?<![a-z'])${escapeRe(s)}(?![a-z'])`));
      if (at >= 0) {
        hit = { s, w, at };
        break;
      }
    }

    let say: string | undefined;
    let color: string | undefined;
    let targetId: string | undefined;
    let leftover = rest;
    if (hit) leftover = splice(leftover, hit.at, hit.s.length);

    if (hit?.w.id === "say") {
      const said = text.slice(clause.start + hit.at + hit.s.length, clause.end);
      say = said
        .trim()
        .replace(/^["“]|["”]$/g, "")
        .slice(0, 80);
      leftover = "";
    }
    leftover = leftover.replace(new RegExp(`\\b(?:${COLORS})\\b`), (c) => {
      color = c;
      return blank(c);
    });
    if (color && (!hit || hit.w.id === "tint")) {
      const tint = words.find((w) => w.id === "tint");
      if (tint && !hit) hit = { s: color, w: tint, at: rest.indexOf(color) };
    }
    // "turns" alone is only half a thought; "turns red" is a whole one.
    const halfTint = hit?.w.id === "tint" && hit.s === "turns" && !color;

    let amount = 0.5;
    let pace = 1;
    for (const [re, a, p] of MORE) {
      leftover = leftover.replace(re, (s) => {
        amount += a;
        pace *= p;
        return blank(s);
      });
    }
    for (const thing of things) {
      const re = new RegExp(
        `\\b(?:the )?${escapeRe(thing.name.toLowerCase())}\\b`,
      );
      if (thing.name && re.test(leftover)) targetId ??= thing.id;
    }
    leftover = leftover
      .replace(FILLER, blank)
      .replace(/[^a-z0-9\u0001]+/g, " ")
      .trim();

    const raw = masked.slice(clause.start, clause.end);
    // The phrase is the clause without its moment.
    const from = rest.length - rest.trimStart().length;
    const to = rest.trimEnd().length;
    const start = clause.start + from;
    const end = clause.start + to;
    const phraseText = text.slice(start, end).trim();
    if (!raw.trim() || !phraseText) continue;
    if (!hit && leftover.length < 3) continue;

    const at: Moment = moment ?? { kind: "always", start: -1, end: -1 };
    const base = `${phraseText.toLowerCase()}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    phrases.push({
      key: n ? `${base}#${n}` : base,
      moment: at,
      start,
      end,
      text: phraseText,
      wordStart: hit ? clause.start + hit.at : start,
      wordEnd: hit ? clause.start + hit.at + hit.s.length : end,
      wordId: hit && !halfTint ? hit.w.id : null,
      unknown: !hit || halfTint || leftover.length > 0,
      amount: Math.max(0.05, Math.min(1.6, amount)),
      pace,
      stays,
      afterPrevious:
        /then/.test(clause.joiner) && phrases.length > sentenceStart,
      say,
      color,
      targetId,
    });
  }
  return { phrases, unknownMoments };
}

function splice(s: string, at: number, len: number): string {
  return s.slice(0, at) + " ".repeat(len) + s.slice(at + len);
}

export function findMoment(
  clause: string,
  offset: number,
  things: NamedThing[],
): { moment: Moment; matched: string } | null {
  for (const thing of things) {
    if (!thing.name) continue;
    const name = escapeRe(thing.name.toLowerCase());
    const re = new RegExp(
      `\\b(?:when(?:ever)?|if|once|after)\\s+(?:(?:someone|you|i)\\s+(?:touch(?:es)?|click(?:s)?|press(?:es)?|poke(?:s)?|tap(?:s)?)\\s+)?(?:the\\s+)?${name}(?:\\s+(?:is|gets)\\s+(?:touched|clicked|pressed|poked|tapped))?(?![a-z])`,
    );
    const m = re.exec(clause);
    if (m) {
      return {
        matched: m[0],
        moment: {
          kind: "thing",
          thingId: thing.id,
          start: offset + m.index,
          end: offset + m.index + m[0].length,
        },
      };
    }
  }
  for (const { kind, re, hours } of MOMENTS) {
    const m = re.exec(clause);
    if (!m) continue;
    const moment: Moment = {
      kind,
      start: offset + m.index,
      end: offset + m.index + m[0].length,
      ...(hours ? { hours } : {}),
    };
    let matched = m[0];
    if (kind === "touched") {
      const times =
        /^\s+(?:(\d+) times|(twice)|(three times)|(five times)|(ten times))/.exec(
          clause.slice(m.index + m[0].length),
        );
      if (times) {
        moment.times = times[1]
          ? Number(times[1])
          : times[2]
            ? 2
            : times[3]
              ? 3
              : times[4]
                ? 5
                : 10;
        moment.end += times[0].length;
        matched += times[0];
      }
    }
    return { moment, matched };
  }
  return null;
}
