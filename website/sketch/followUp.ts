// ABOUTME: Reads a short reaction to what a thing does ("slower", "then spins", "on hover instead") and changes its sentence to match.
// ABOUTME: Works with no model. Anything it can't read is handed back so a model can rewrite that one word.

import type { WordSpec } from "./builtinWords";
import {
  findMoment,
  readSentence,
  type NamedThing,
  type Phrase,
} from "./sentence";

/** The part of a thing that decides what it does. */
export interface Doing {
  text: string;
  amounts: Record<string, { amount: number; pace: number }>;
  made: Record<string, string>;
}

export interface Around {
  words: WordSpec[];
  things: NamedThing[];
}

export const wordKey = (key: string) => key.replace(/#\d+$/, "");
const keyOf = (text: string) => text.trim().toLowerCase();

const FASTER = /^(?:faster|quicker|quickly|quick|fast|speedier)$/;
const SLOWER = /^(?:slower|slow|slowly)$/;
const MORE =
  /^(?:more|bigger|stronger|harder|higher|wilder|louder|brighter|further|farther|bolder|wider|deeper|taller)$/;
const LESS =
  /^(?:less|smaller|softer|gentler|lower|quieter|weaker|dimmer|subtler|shorter|gently|softly)$/;
const CHATTER =
  /\b(?:please|can (?:it|you)|could (?:it|you)|make (?:it|them|that)|have it|let it|it should(?: be)?|it(?:'s)?|be|but|now|no|hmm|ok|okay|maybe|actually|go|goes|and|the|do|does|even|still)\b/g;

const stem = (w: string) =>
  w
    .replace(/(.)\1ing$/, "$1")
    .replace(/(?:ing|es|s)$/, "")
    .replace(/e$/, "");

/** How a phrase says its own strength and speed. Only these words are ever taken out or put in. */
const PACE_WORDS =
  /\s*\b(?:(?:very|really|much|a bit|a little)\s+)?(?:slowly|slower|quickly|faster|fast)\b/g;
const AMOUNT_WORDS =
  /\s*\b(?:a tiny bit|a little bit|a little|a bit|slightly|a whole lot|a lot|wildly)\b/g;

export function sayHow(
  phrase: string,
  { amount, pace }: { amount: number; pace: number },
): string {
  const plain = phrase
    .replace(PACE_WORDS, "")
    .replace(AMOUNT_WORDS, "")
    .replace(/\s+/g, " ")
    .trim();
  const how =
    amount <= 0.2
      ? " a tiny bit"
      : amount <= 0.38
        ? " a little"
        : amount < 0.7
          ? ""
          : amount < 1.15
            ? " a lot"
            : " wildly";
  const speed =
    pace <= 0.4
      ? " very slowly"
      : pace <= 0.75
        ? " slowly"
        : pace < 1.35
          ? ""
          : pace < 2.4
            ? " quickly"
            : " very quickly";
  return plain + how + speed;
}

const parse = (d: Doing, around: Around) =>
  readSentence(d.text, around.words, around.things);

export const dialsOf = (d: Doing, p: Phrase) =>
  d.amounts[wordKey(p.key)] ?? { amount: p.amount, pace: p.pace };

/** Swaps one phrase's words, keeping how strong and fast it was and which word it plays. */
export function reword(
  d: Doing,
  p: Phrase,
  text: string,
  dials: { amount: number; pace: number },
  wordId = d.made[wordKey(p.key)],
): Doing {
  const amounts = { ...d.amounts, [keyOf(text)]: dials };
  const made = { ...d.made };
  if (wordId) made[keyOf(text)] = wordId;
  return {
    text: d.text.slice(0, p.start) + text + d.text.slice(p.end),
    amounts,
    made,
  };
}

/** The phrases a reaction names, such as "spin" in "spin slower". */
function named(want: string, d: Doing, around: Around): Phrase[] {
  const said = new Set(
    want
      .split(/[^a-z']+/)
      .filter(Boolean)
      .map(stem),
  );
  return parse(d, around).phrases.filter((p) => {
    const word = around.words.find((w) => w.id === p.wordId);
    const first = p.text.toLowerCase().split(/\s+/)[0];
    return [first, ...(word && !word.made ? word.says : [])].some(
      (s) => !s.includes(" ") && said.has(stem(s)),
    );
  });
}

function dialled(want: string, d: Doing, around: Around): Doing | null {
  let power = 1;
  let rest = ` ${want} `
    .replace(/\b(?:a (?:little|tiny)? ?bit|a little|slightly)\b/g, () => {
      power = 0.5;
      return " ";
    })
    .replace(/\b(?:much|way|a lot|far|super|really|very|so)\b/g, () => {
      power = 1.8;
      return " ";
    })
    // "more slowly" is about speed, not strength.
    .replace(/\bmore (slowly|quickly)\b/g, "$1")
    .replace(CHATTER, " ");
  const aimed = named(rest, d, around);
  const names = new Set(
    aimed.flatMap((p) => {
      const word = around.words.find((w) => w.id === p.wordId);
      return [p.text.toLowerCase().split(/\s+/)[0], ...(word?.says ?? [])].map(
        stem,
      );
    }),
  );
  let amount = 1;
  let pace = 1;
  let found = false;
  for (const w of rest.split(/[^a-z']+/).filter(Boolean)) {
    if (FASTER.test(w)) pace *= 1.6;
    else if (SLOWER.test(w)) pace *= 0.6;
    else if (MORE.test(w)) amount *= 1.5;
    else if (LESS.test(w)) amount *= 0.62;
    else if (w === "calmer") {
      amount *= 0.75;
      pace *= 0.7;
    } else if (names.has(stem(w))) continue;
    else return null;
    found = true;
  }
  if (!found) return null;
  const keys = new Set(aimed.map((p) => p.key));
  let next = d;
  const all = parse(d, around).phrases;
  // Last first, so the places of the earlier ones still hold.
  for (const p of [...all].reverse()) {
    if (keys.size && !keys.has(p.key)) continue;
    const was = dialsOf(d, p);
    const dials = {
      amount: Math.max(0.05, Math.min(1.6, was.amount * amount ** power)),
      pace: Math.max(0.2, Math.min(4, was.pace * pace ** power)),
    };
    // Changing the words of something it says out loud would change what it says.
    next = reword(next, p, p.say ? p.text : sayHow(p.text, dials), dials);
  }
  return next;
}

function restarted(want: string, d: Doing, around: Around): Doing | null {
  const every = /\bevery\s+(?:\d+(?:\.\d+)?\s+)?(?:seconds?|minutes?)\b/.exec(
    want,
  );
  const found = every ? null : findMoment(want, 0, around.things);
  const matched = every?.[0] ?? found?.matched;
  if (!matched) return null;
  const rest = want
    .replace(matched, " ")
    .replace(/\b(?:only|instead|on|when|happens?|start|this|that)\b/g, " ")
    .replace(CHATTER, " ")
    .replace(/[^a-z]+/g, "");
  if (rest) return null;
  const { phrases } = parse(d, around);
  const last = phrases[phrases.length - 1];
  if (!last) return null;
  let words = matched.trim();
  if (
    found?.moment.kind === "touched" &&
    !/^(?:when|if|each|every)/.test(words)
  )
    words = "when touched";
  const always = found?.moment.kind === "always";
  const { start, end } = last.moment;
  let text: string;
  if (start >= 0) {
    const after = d.text.slice(end);
    text =
      d.text.slice(0, start) +
      words +
      (always ? after.replace(/^\s*,\s*/, " ") : after);
  } else {
    const first = phrases.find((p) => p.moment.start < 0)!.start;
    text =
      d.text.slice(0, first) +
      words +
      (always ? " " : ", ") +
      d.text.slice(first);
  }
  return { ...d, text };
}

function without(want: string, d: Doing, around: Around): Doing | null {
  const m =
    /^(?:stop|no more|no|don't|dont|without|drop|remove|lose|not)\s+(.+)$/.exec(
      want,
    );
  if (!m) return null;
  const rest = m[1]
    .replace(CHATTER, " ")
    .replace(/\bany ?more\b/, " ")
    .trim();
  if (rest.split(/\s+/).length !== 1) return null;
  const [p] = named(rest, d, around);
  if (!p) return null;
  const others = parse(d, around).phrases.filter((q) => q.key !== p.key);
  const { start, end } = p.moment;
  const cut = (from: number, to: number) => [
    d.text.slice(0, from).replace(/[\s,.;]+$/, ""),
    d.text.slice(to).replace(/^[\s,.;]+/, ""),
  ];
  // Alone after its moment, it takes the moment with it.
  if (start >= 0 && !others.some((q) => q.moment.start === start)) {
    const [before, after] = cut(Math.min(start, p.start), Math.max(end, p.end));
    return {
      ...d,
      text: before && after ? `${before}. ${after}` : before + after,
    };
  }
  // Otherwise it takes the "and" or "then" that joined it to its neighbor.
  const previous = others.filter((q) => q.end <= p.start).pop();
  const joined =
    previous &&
    !(start >= previous.end && start < p.start) &&
    !/[.;\n]/.test(d.text.slice(previous.end, p.start));
  const text = joined
    ? d.text.slice(0, previous.end) + d.text.slice(p.end)
    : d.text.slice(0, p.start) +
      d.text
        .slice(p.end)
        .replace(/^(?:\s*[,.;])?(?:\s*\band\b)?(?:\s*\bthen\b)?\s*/, "");
  return { ...d, text: text.trim() };
}

/** Whether it brings its own moment, as in "when someone comes close, hides". */
const startsSomething = (said: string, { words, things }: Around) =>
  readSentence(said, words, things).phrases.some(
    (p) => p.moment.kind !== "always",
  );

function added(want: string, d: Doing, around: Around): Doing | null {
  const m = /^(?:(?:and|then|also|plus|but)\s+)+/.exec(want);
  const rest = want
    .slice(m?.[0].length ?? 0)
    .replace(/^(?:it\s+)?(?:also\s+)?/, "")
    .trim();
  if (!rest) return null;
  const read = readSentence(rest, around.words, around.things);
  const starts = startsSomething(rest, around);
  const known = read.phrases.length > 0 && !read.phrases.some((p) => p.unknown);
  if (!read.phrases.length || (!m && !starts && !known)) return null;
  const before = d.text.trim().replace(/[\s,.;]+$/, "");
  const joint = starts ? ". " : /then/.test(m?.[0] ?? "") ? ", then " : " and ";
  return { ...d, text: before ? before + joint + rest : rest };
}

function swapped(want: string, d: Doing, around: Around): Doing | null {
  const m = /^(?:make it |have it |just )?(.+?),?\s+instead$/.exec(want);
  if (!m) return null;
  const read = readSentence(m[1], around.words, around.things);
  if (read.phrases.length !== 1 || read.phrases[0].moment.start >= 0)
    return null;
  const { phrases } = parse(d, around);
  const last = phrases[phrases.length - 1];
  if (!last) return null;
  return {
    ...d,
    text: d.text.slice(0, last.start) + m[1] + d.text.slice(last.end),
  };
}

/** What the reaction makes of the sentence, or null if it takes a model to say. */
export function followUp(said: string, d: Doing, around: Around): Doing | null {
  const want = said
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^[\s,.]+|[\s.!]+$/g, "");
  if (!want) return d;
  if (!parse(d, around).phrases.length)
    return { ...d, text: said.trim().replace(/^(?:and|then)\s+/i, "") };
  const whole =
    without(want, d, around) ??
    dialled(want, d, around) ??
    restarted(want, d, around) ??
    swapped(want, d, around);
  if (whole) return whole;
  const more = added(want, d, around);
  if (more && startsSomething(want, around)) return more;
  // "slower, then spins" is two reactions in one breath.
  const two = /^(.+?)(?:,\s*|\s+(?=(?:and|then)\s))(.+)$/.exec(want);
  if (two) {
    const first = dialled(two[1], d, around) ?? restarted(two[1], d, around);
    const both = first && followUp(two[2], first, around);
    if (both) return both;
  }
  return more;
}

/** Which phrase a model should rewrite: one the reaction names, or the last. */
export function aim(said: string, d: Doing, around: Around): Phrase | null {
  const { phrases } = parse(d, around);
  return (
    named(said.toLowerCase(), d, around)[0] ??
    phrases[phrases.length - 1] ??
    null
  );
}
