// ABOUTME: Checks every shipped word, what the sandbox lets back out, and how a model's reply is read.
// ABOUTME: The worker itself is covered by the browser check; here words run directly.
import { describe, expect, it } from "vitest";
import { BUILTIN_WORDS } from "../builtinWords";
import { WORD_EXAMPLES, readWord } from "../model";
import { blankInput, cleanPose, doesSomething, workerSource } from "../sandbox";

const random = (n: number) => {
  const s = Math.sin((n + 1) * 12.9898) * 43758.5453;
  return s - Math.floor(s);
};
const play = (source: string, extra = {}) => {
  const fn = new Function(`return (${source})`)();
  const memory = {};
  return Array.from({ length: 40 }, (_, i) =>
    cleanPose(
      fn({ ...blankInput(), ...extra, t: i * 0.04, frame: i, memory, random }),
    ),
  );
};

describe("shipped words", () => {
  it.each(BUILTIN_WORDS.map((w) => [w.id, w] as const))(
    "%s does something",
    (_, w) => {
      expect(doesSomething(play(w.source))).toBe(true);
    },
  );

  it("no two words claim the same phrase", () => {
    const says = BUILTIN_WORDS.flatMap((w) => w.says);
    expect(new Set(says).size).toBe(says.length);
  });

  it("builds a worker that parses", () => {
    expect(() => new Function(workerSource(BUILTIN_WORDS))).not.toThrow();
  });
});

describe("cleanPose", () => {
  it("keeps numbers in reach and drops everything else", () => {
    expect(
      cleanPose({
        x: 1e9,
        y: NaN,
        size: "3",
        evil: () => 1,
        tint: "url(x)",
        say: 5,
      }),
    ).toEqual({
      x: 4000,
      say: "5",
    });
    expect(cleanPose("no")).toEqual({});
    expect(cleanPose({ tint: "hsl(20deg 40% 50%)" }).tint).toBe(
      "hsl(20deg 40% 50%)",
    );
  });
});

describe("readWord", () => {
  it.each(WORD_EXAMPLES)("reads the example for %s", (q, a) => {
    const w = readWord(a, q);
    if ("error" in w) throw new Error(w.error);
    expect(doesSomething(play(w.source))).toBe(true);
  });

  it("copes with fences, thinking and chatter", () => {
    const w = readWord(
      "<think>hmm => no</think>Sure!\n```js\nstays: yes\nlasts: 2\nsays: melts\n({ t, amount }) => ({ tall: 1 - 0.5 * amount })\n```\nHope that helps!",
      "melts",
    );
    if ("error" in w) throw new Error(w.error);
    expect(w.source).toBe("({ t, amount }) => ({ tall: 1 - 0.5 * amount })");
    expect(w.stays).toBe(true);
  });

  it("says why when there is nothing to use", () => {
    expect(readWord("I can't do that", "melts")).toHaveProperty("error");
  });
});
