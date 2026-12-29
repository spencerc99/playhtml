// ABOUTME: Checks the reactions the table understands without a model, and that the sentence keeps saying what happens.
// ABOUTME: Also covers the back and forth around a model's answer, with a stand-in that replies on cue.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_WORDS } from "../builtinWords";
import { followUp, type Doing } from "../followUp";
import { changeMessages, readLine } from "../model";
import { readSentence } from "../sentence";
import { Talk, type Rewritten } from "../talk";

const around = { words: BUILTIN_WORDS, things: [{ id: "a", name: "lamp" }] };
const doing = (text: string, more: Partial<Doing> = {}): Doing => ({
  text,
  amounts: {},
  made: {},
  ...more,
});
const says = (text: string, said: string) =>
  followUp(said, doing(text), around)?.text ?? null;

describe("reactions that need no model", () => {
  it.each([
    ["when touched, jumps", "slower", "when touched, jumps slowly"],
    ["when touched, jumps slowly", "slower", "when touched, jumps very slowly"],
    ["when touched, jumps slowly", "faster", "when touched, jumps"],
    ["when touched, jumps", "make it much higher", "when touched, jumps a lot"],
    ["when touched, jumps", "Faster!", "when touched, jumps quickly"],
    ["jumps when touched", "slower", "jumps slowly when touched"],
    [
      "when touched, jumps, then spins",
      "spin slower",
      "when touched, jumps, then spins slowly",
    ],
    [
      "when touched, jumps",
      "slower, then spins",
      "when touched, jumps slowly, then spins",
    ],
    ["when touched, jumps", "and spins", "when touched, jumps and spins"],
    ["when touched, jumps.", "also glows", "when touched, jumps and glows"],
    ["when touched, jumps, then spins", "stop spinning", "when touched, jumps"],
    ["when touched, jumps, then spins", "don't jump", "when touched, spins"],
    ["jumps when touched. sways", "stop jumping", "sways"],
    ["when touched, jumps", "no more jumping", ""],
    ["when touched, jumps", "spin instead", "when touched, spin"],
    ["when touched, jumps", "on hover instead", "on hover, jumps"],
    ["when touched, jumps", "all the time", "all the time jumps"],
    ["when touched, jumps", "every 2 seconds", "every 2 seconds, jumps"],
    [
      "sways",
      "only when someone comes close",
      "when someone comes close, sways",
    ],
    [
      "when touched, jumps",
      "when the lamp is touched, spins",
      "when touched, jumps. when the lamp is touched, spins",
    ],
    ["", "jumps", "jumps"],
  ])("%j, %j", (text, said, after) => {
    expect(says(text, said)).toBe(after);
  });

  it.each(["more nervous", "like it's tired", "slowe", "heavier"])(
    "leaves %j for a model",
    (said) => expect(says("when touched, jumps", said)).toBe(null),
  );

  it("keeps the exact strength set by hand and goes on from it", () => {
    const from = doing("when touched, jumps", {
      amounts: { jumps: { amount: 1, pace: 1 } },
    });
    const next = followUp("slower", from, around)!;
    expect(next.text).toBe("when touched, jumps a lot slowly");
    expect(next.amounts["jumps a lot slowly"]).toEqual({
      amount: 1,
      pace: 0.6,
    });
  });

  it("keeps a word a model made when only its speed changes", () => {
    const from = doing("when touched, wobbles like jelly", {
      made: { "wobbles like jelly": "made-1" },
    });
    const next = followUp("faster", from, around)!;
    expect(next.made["wobbles like jelly quickly"]).toBe("made-1");
  });

  it("does not touch what a thing says out loud", () => {
    expect(says("when touched, says hello there", "louder")).toBe(
      "when touched, says hello there",
    );
  });

  it("stays readable after many reactions", () => {
    let now = doing("when touched, jumps");
    for (const said of [
      "slower",
      "higher",
      "higher",
      "then spins",
      "faster",
      "on hover instead",
      "stop spinning",
      "less",
    ])
      now = followUp(said, now, around)!;
    const { phrases } = readSentence(now.text, around.words, around.things);
    expect(phrases.map((p) => [p.wordId, p.moment.kind])).toEqual([
      ["jump", "hovered"],
    ]);
  });
});

describe("asking a model to change a word", () => {
  it("shows it the word it is changing", () => {
    const jump = BUILTIN_WORDS.find((w) => w.id === "jump")!;
    const m = changeMessages("bench", "jumps", jump, "more nervous");
    expect(m.map((x) => x.role).slice(-3)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    expect(m[m.length - 2].content).toContain(jump.source);
    expect(m[m.length - 1].content).toContain("more nervous");
  });

  it("reads the new words, unless they would read as two things", () => {
    expect(readLine('line: "Jumps nervously."\nstays: no', "x")).toBe(
      "jumps nervously",
    );
    expect(
      readLine("line: jumps and shakes\nstays: no", "jumps but shaky"),
    ).toBe("jumps but shaky");
    expect(readLine("stays: no", "jumps but shaky")).toBe("jumps but shaky");
  });
});

describe("the back and forth", () => {
  let now: Doing;
  let asked: { want: string; answer: (r: Rewritten) => void }[];
  let talk: Talk;
  let model = true;
  const word = (id: string) => ({
    ...BUILTIN_WORDS[0],
    id,
    made: "model" as const,
  });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    now = doing("when touched, jumps");
    asked = [];
    model = true;
    talk = new Talk({
      get: () => structuredClone(now),
      put: (next) => void (now = next),
      around: () => around,
      hasModel: () => model,
      told: () => {},
      ask: (_p, _d, want) =>
        new Promise((answer) => void asked.push({ want, answer })),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const type = (s: string) => {
    for (let i = 1; i <= s.length; i++) talk.type(s.slice(0, i));
  };

  it("changes on the keystroke, once, however many letters it took", () => {
    type("slower");
    expect(now.text).toBe("when touched, jumps slowly");
    expect(now.amounts["jumps slowly"].pace).toBeCloseTo(0.6);
  });

  it("goes further on each Enter with nothing typed", () => {
    type("slower");
    talk.keep();
    talk.keep();
    expect(now.text).toBe("when touched, jumps very slowly");
  });

  it("puts it back on Escape", () => {
    type("slower");
    talk.drop();
    expect(now.text).toBe("when touched, jumps");
  });

  it("takes a model's answer without losing what was said meanwhile", async () => {
    type("more nervous");
    talk.keep();
    await vi.advanceTimersByTimeAsync(100);
    expect(asked.map((a) => a.want)).toEqual(["more nervous"]);
    expect(now.text).toBe("when touched, jumps");
    type("slower");
    expect(now.text).toBe("when touched, jumps slowly");
    asked[0].answer({ line: "jumps nervously", word: word("m1") });
    await vi.advanceTimersByTimeAsync(10);
    expect(now.text).toBe("when touched, jumps nervously slowly");
    expect(now.made["jumps nervously slowly"]).toBe("m1");
  });

  it("only asks after a pause, and drops a question that was typed over", async () => {
    type("more nerv");
    await vi.advanceTimersByTimeAsync(300);
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(asked.length).toBe(1);
    type("slower");
    asked[0].answer({ line: "jumps nervily", word: word("m1") });
    await vi.advanceTimersByTimeAsync(10);
    expect(now.text).toBe("when touched, jumps slowly");
  });

  it("works through two in a row, the second from the first's answer", async () => {
    type("more nervous");
    talk.keep();
    type("sleepier");
    talk.keep();
    await vi.advanceTimersByTimeAsync(100);
    expect(asked.length).toBe(1);
    asked[0].answer({ line: "jumps nervously", word: word("m1") });
    await vi.advanceTimersByTimeAsync(100);
    expect(asked.map((a) => a.want)).toEqual(["more nervous", "sleepier"]);
    asked[1].answer({ line: "jumps wearily", word: word("m2") });
    await vi.advanceTimersByTimeAsync(10);
    expect(now.text).toBe("when touched, jumps wearily");
    expect(talk.waiting).toEqual([]);
  });

  it("says so when there is no model", async () => {
    model = false;
    type("more nervous");
    talk.keep();
    expect(talk.problem).toBe('"more nervous" needs a model');
    expect(now.text).toBe("when touched, jumps");
  });
});
