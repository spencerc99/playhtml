// ABOUTME: Seven small tables, each with one way of making switched on, so each idea can be judged alone.
// ABOUTME: They run the same code as the full table; only the features differ.

import { ASSETS, currentModel, sandbox } from "./session";
import { scrapThing } from "./starters";
import { Table, type TableFeatures } from "./table";
import type { Thing } from "./things";

interface Study {
  title: string;
  /** What to do with your hands. */
  tries: string[];
  good: string;
  bad: string;
  features: TableFeatures;
  /** Which thing starts picked up. */
  pick?: number;
  things: (w: number, h: number) => Thing[];
}

const STUDIES: Study[] = [
  {
    title: "Keep changing it",
    tries: [
      'Type "slower" under the sentence. It changes while you type.',
      'Press Enter and say the next thing: "higher", "then spins", "on hover instead".',
      '"More nervous" needs a model. The old one keeps going until the new one is ready.',
      "Drag the slider back to an earlier version and carry on from there.",
    ],
    good: "You react to what you see instead of describing it again. The sentence always says what it does now.",
    bad: "A reaction that needs a model still takes a second or two. Two in a row wait their turn.",
    features: { words: true, squeeze: true, talk: true, past: true },
    pick: 0,
    things: (w, h) => [
      scrapThing("bench", w * 0.36, h * 0.3, "when touched, jumps"),
      scrapThing("lantern", w * 0.82, h * 0.36, "sways"),
    ],
  },
  {
    title: "Write on it",
    tries: [
      "Point at the bench and type.",
      "Drag a red word sideways for how much, up for faster.",
      "Try: when touched, wobbles like jelly",
    ],
    good: "The words are the blocks. Known ones work on the keystroke, so most of the time there is nothing to wait for.",
    bad: "A sentence is a poor way to say exactly how far or which way.",
    features: { words: true, squeeze: true },
    pick: 0,
    things: (w, h) => [
      scrapThing("bench", w * 0.36, h * 0.3, "when touched, jumps"),
      scrapThing("hydrant", w * 0.78, h * 0.32, "sways gently"),
    ],
  },
  {
    title: "Pull its ghost",
    tries: [
      "Drag the yellow dot. The ghost shows the furthest it will go.",
      "Then touch the thing.",
    ],
    good: "The amount is set by your hand, and it works on words a model wrote too.",
    bad: "Only shapes something that already moves. Light and color have no edge to pull, so they get a plain slider.",
    features: { ghosts: true },
    pick: 0,
    things: (w, h) => [
      scrapThing("cortado", w * 0.3, h * 0.68, "when touched, jumps"),
      scrapThing("lantern", w * 0.62, h * 0.45, "sways"),
      scrapThing("candle", w * 0.85, h * 0.6, "when touched, grows"),
    ],
  },
  {
    title: "Act it out",
    tries: [
      "Press act it out, then drag the cloud the way it should move.",
      "Touch it to play your move back.",
    ],
    good: "Says things no sentence can. No model needed, and the move becomes code you can edit.",
    bad: "It copies you exactly. It can't tell that you meant any lamp, or every time.",
    features: { act: true, words: true },
    pick: 0,
    things: (w, h) => [scrapThing("cloud", w * 0.5, h * 0.42, "")],
  },
  {
    title: "Tie two together",
    tries: [
      "Pull the red ring on the lamp over to the candle and let go.",
      "Finish the sentence, then touch the lamp.",
    ],
    good: "Relationships are the hard part to describe, and here you can see them.",
    bad: "A lot of strings would turn into spaghetti.",
    features: { string: true, words: true },
    pick: 0,
    things: (w, h) => [
      scrapThing("lamp", w * 0.2, h * 0.4, "when touched, lights up", {
        w: 116,
        h: 168,
      }),
      scrapThing(
        "cloud",
        w * 0.55,
        h * 0.26,
        "when the lamp is touched, rains",
      ),
      scrapThing("candle", w * 0.84, h * 0.5, ""),
    ],
  },
  {
    title: "Try three",
    tries: [
      "Press try three and pick one, or press Escape to keep what you had.",
      "The first three are instant. A model swaps in its own as they arrive.",
    ],
    good: "Good when you can't name what you want but would know it. Also hides a small model's misses among its hits.",
    bad: "Choosing isn't making. It stays something you ask for, and never pops up by itself.",
    features: { takes: true, words: true, squeeze: true },
    pick: 0,
    things: (w, h) => [
      scrapThing("espresso machine", w * 0.5, h * 0.3, "when touched, shakes", {
        w: 130,
        h: 160,
      }),
    ],
  },
  {
    title: "Flip it over",
    tries: [
      "Press flip over. Drag any blue number while it moves.",
      "Or type in the code. If it breaks, the last working version keeps going.",
    ],
    good: "The code is always there and always real, but only when you want it.",
    bad: "Needs words short enough to read, which is also what keeps a small model quick.",
    features: { back: true, words: true },
    pick: 0,
    things: (w, h) => [
      scrapThing("cloud", w * 0.24, h * 0.3, "floats, sways", {
        w: 170,
        h: 81,
      }),
    ],
  },
];

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

export function mountStudies(host: HTMLElement): void {
  const head = el("header", "studies-head");
  const back = el("a", "studies-link", "open the full table");
  back.href = "#table";
  head.append(
    el("h1", "", "Seven ways in"),
    el(
      "p",
      "",
      "Each of these is one way to make something without sending it off and waiting. All of them are in the full table.",
    ),
    back,
  );
  host.append(head);
  STUDIES.forEach((s) => {
    const band = el("section", "study");
    const text = el("div", "study-text");
    text.append(el("h2", "", s.title));
    const list = el("ul");
    s.tries.forEach((t) => list.append(el("li", "", t)));
    const notes = el("dl");
    notes.append(
      el("dt", "", "Works"),
      el("dd", "", s.good),
      el("dt", "", "Doesn't"),
      el("dd", "", s.bad),
    );
    text.append(list, notes);
    const stage = el("div", "study-stage");
    band.append(text, stage);
    host.append(band);
    const table = new Table(stage, {
      assets: ASSETS,
      features: s.features,
      sandbox,
      model: currentModel,
      things: s.things,
    });
    void table.ready.then(() => {
      const first = table.save().things[s.pick ?? -1];
      if (first) table.selectById(first.id);
    });
  });
  const foot = el("section", "studies-foot");
  foot.append(
    el("h2", "", "Left out"),
    el(
      "p",
      "",
      'Talking while your hands hold the thing: "heavier, no, sleepier". It could be the best one. Chrome can now recognize speech on your computer, so it is the next one to try.',
    ),
    el(
      "p",
      "",
      "A prompt box that makes a whole page. At 50 tokens a second a page takes half a minute, and then it is the model's page.",
    ),
    el(
      "p",
      "",
      "Letting the model draw. Your scraps and drawings stay yours; it only makes them move.",
    ),
  );
  host.append(foot);
}
