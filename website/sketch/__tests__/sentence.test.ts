// ABOUTME: Checks what the sketch table understands on its own, without a model.
// ABOUTME: Covers moments, amounts, sequences, other things, and which phrases need a model.
import { describe, expect, it } from "vitest";
import { BUILTIN_WORDS } from "../builtinWords";
import { readSentence } from "../sentence";

const things = [
  { id: "a", name: "lamp" },
  { id: "b", name: "bench" },
];
const read = (s: string) => readSentence(s, BUILTIN_WORDS, things);
const brief = (s: string) =>
  read(s).phrases.map(
    (p) => `${p.moment.kind}:${p.wordId}${p.unknown ? "?" : ""}`,
  );

describe("readSentence", () => {
  it("reads a moment and a word", () => {
    expect(brief("when touched, jumps")).toEqual(["touched:jump"]);
    expect(brief("jumps when someone clicks it")).toEqual(["touched:jump"]);
    expect(brief("when you come close, runs away")).toEqual(["near:flee"]);
    expect(brief("sways")).toEqual(["always:sway"]);
    expect(brief("when someone arrives, lights up")).toEqual(["arrives:glow"]);
    expect(brief("at night glows")).toEqual(["hours:glow"]);
  });

  it("carries a moment across a sentence and drops it at the full stop", () => {
    expect(brief("when touched, jumps and spins. floats")).toEqual([
      "touched:jump",
      "touched:spin",
      "always:float",
    ]);
  });

  it("lets a moment written last cover what came before it", () => {
    expect(brief("jumps and spins when touched")).toEqual([
      "touched:jump",
      "touched:spin",
    ]);
  });

  it("orders phrases joined by then", () => {
    const { phrases } = read("when touched, jumps, then spins");
    expect(phrases.map((p) => p.afterPrevious)).toEqual([false, true]);
  });

  it("turns how much into amount and pace", () => {
    const [plain] = read("jumps").phrases;
    const [little] = read("jumps a little").phrases;
    const [lots] = read("jumps a lot slowly").phrases;
    expect(little.amount).toBeLessThan(plain.amount);
    expect(lots.amount).toBeGreaterThan(plain.amount);
    expect(lots.pace).toBeLessThan(1);
    expect(lots.unknown).toBe(false);
  });

  it("keeps the known word as a stand-in when the rest needs a model", () => {
    expect(brief("when touched, wobbles like jelly")).toEqual([
      "touched:wobble?",
    ]);
    expect(brief("melts into a puddle")).toEqual(["always:null?"]);
  });

  it("ignores a word that is still being typed", () => {
    expect(read("when touched, ju").phrases).toHaveLength(0);
  });

  it("reads speech, colour and counting", () => {
    const [say] = read('when touched, says "hi, and welcome"').phrases;
    expect(say.say).toBe("hi, and welcome");
    expect(say.unknown).toBe(false);
    const [red] = read("when touched, turns red").phrases;
    expect([red.wordId, red.color, red.unknown]).toEqual([
      "tint",
      "red",
      false,
    ]);
    expect(brief("when touched, turns into a frog")).toEqual(["touched:null?"]);
  });

  it("starts from another thing, or from the nth touch", () => {
    const [p] = read("when the lamp is touched, jumps").phrases;
    expect(p.moment).toMatchObject({ kind: "thing", thingId: "a" });
    const [n] = read("when touched 5 times, flies away").phrases;
    expect(n.moment.times).toBe(5);
    expect(read("every 2 seconds, shakes").phrases[0].moment.seconds).toBe(2);
  });

  it("says which moments it can't start from", () => {
    const { unknownMoments, phrases } = read("when the moon is full, glows");
    expect(unknownMoments[0].text).toBe("when the moon is full");
    expect(phrases[0].wordId).toBe("glow");
  });

  it("marks the word's place in the text", () => {
    const text = "when touched, jumps a lot";
    const [p] = read(text).phrases;
    expect(text.slice(p.wordStart, p.wordEnd)).toBe("jumps");
  });
});
