// ABOUTME: The sketch table: things you can drop, draw, describe, keep changing, pull, act out, tie together and flip over.
// ABOUTME: Everything on it stays live while it is being changed; there is no run button and no waiting state.

import { BUILTIN_WORDS, type WordSpec } from "./builtinWords";
import { wordKey } from "./followUp";
import {
  changeMessages,
  readLine,
  readWord,
  takesMessages,
  wordMessages,
  type ChatMessage,
  type Model,
} from "./model";
import { Past } from "./past";
import {
  REST,
  Sandbox,
  blankInput,
  doesSomething,
  rehearse,
  type Job,
  type Pose,
  type WordInput,
} from "./sandbox";
import {
  readSentence,
  type Moment,
  type Phrase,
  type Sentence,
} from "./sentence";
import { SqueezeText, type Mark } from "./squeezeText";
import { Talk, type TalkHost } from "./talk";
import {
  INKS,
  drawThing,
  makeThing,
  outline,
  recenter,
  spread,
  type Point,
  type Thing,
} from "./things";

export interface TableFeatures {
  /** Write a sentence under a thing. */
  words?: boolean;
  /** Say what to change about it, over and over. */
  talk?: boolean;
  /** A slider back through everything tried. */
  past?: boolean;
  /** Grab words to make them stronger or slower. */
  squeeze?: boolean;
  /** Pull the ghost of a movement. */
  ghosts?: boolean;
  act?: boolean;
  string?: boolean;
  takes?: boolean;
  back?: boolean;
  draw?: boolean;
  remove?: boolean;
  resize?: boolean;
}

export interface TableOptions {
  assets: string;
  features: TableFeatures;
  sandbox: Sandbox;
  /** Things to start with, or how to lay them out for the room there is. */
  things?: Thing[] | ((w: number, h: number) => Thing[]);
  words?: WordSpec[];
  model?: () => Model | null;
  onChange?: (saved: SavedTable) => void;
  onModel?: (status: ModelStatus) => void;
  onWords?: (made: WordSpec[]) => void;
  /** Where the slider goes. Without one it sits on the table's bottom edge. */
  sliderHost?: HTMLElement;
}

export interface SavedTable {
  things: Thing[];
  words: WordSpec[];
}

export interface ModelStatus {
  busy: number;
  lastMs?: number;
  lastPhrase?: string;
  error?: string;
}

interface Play {
  phraseKey: string;
  wordId: string;
  startedAt: number;
  frame: number;
  level: number;
  on: boolean;
  stays: boolean;
  noted: boolean;
}

interface Ghost {
  phraseKey: string;
  wordId: string;
  pace: number;
  steps: { amount: number; pose: Partial<Pose>; at: Point }[];
  trail: Point[];
  dial: boolean;
  el: HTMLElement;
  handle: HTMLElement;
}

interface Live {
  thing: Thing;
  el: HTMLElement;
  mover: HTMLElement;
  bubble: HTMLElement;
  caption: HTMLElement;
  sentence: Sentence;
  plays: Map<string, Play>;
  toggles: Map<string, boolean>;
  count: number;
  hovered: boolean;
  held: boolean;
  timers: Map<string, number>;
  asks: Map<string, "asking" | "failed">;
  why: Map<string, string>;
  pose: Pose;
  talk: Talk;
}

type Tool = "hand" | "pencil";

const NEAR = 230;
const SETTLE_MS = 650;
const SVG = "http://www.w3.org/2000/svg";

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

export class Table {
  readonly root: HTMLElement;
  private stage = el("div", "sk-stage");
  private strings = document.createElementNS(SVG, "svg");
  private ghosts = el("div", "sk-ghosts");
  private lives = new Map<string, Live>();
  private made = new Map<string, WordSpec>();
  private selected: Live | null = null;
  private panel: Panel | null = null;
  private ghostList: Ghost[] = [];
  private takes: { stop: () => void; cells: Take[] } | null = null;
  private back: Back | null = null;
  private mouse = { x: -9999, y: -9999, inside: false };
  private guest: {
    el: HTMLElement;
    x: number;
    y: number;
    to: Point;
    pause: number;
    over: string | null;
  } | null = null;
  private running = false;
  private visible = true;
  private frameBusy = false;
  private tool: Tool = "hand";
  private ink = INKS[0];
  private acting: Live | null = null;
  private past = new Past();
  private slider: Slider | null = null;
  private travel = 0;
  private settle = new Map<string, number>();
  private abort = new Map<string, AbortController>();
  private queue: Promise<void> = Promise.resolve();
  private busy = 0;
  private audio: AudioContext | null = null;
  private drops = 0;
  private z = 1;
  private restoring = false;
  /** One call at a time: a local model answers two questions slower than one after the other. */
  readonly ready: Promise<void>;

  constructor(
    host: HTMLElement,
    private opts: TableOptions,
  ) {
    this.root = host;
    host.classList.add("sk-table");
    this.strings.classList.add("sk-strings");
    this.stage.tabIndex = -1;
    this.stage.append(this.strings, this.ghosts);
    host.append(this.stage);
    if (opts.features.past) {
      this.slider = new Slider((at) => void this.goTo(at));
      (opts.sliderHost ?? host).append(this.slider.el);
    }
    for (const w of opts.words ?? []) this.made.set(w.id, w);
    this.ready = this.start();
    this.listen();
  }

  private async start(): Promise<void> {
    await this.opts.sandbox.loadShipped();
    await Promise.all(
      [...this.made.values()].map((w) =>
        this.opts.sandbox.load(w.id, [w]).catch(() => this.made.delete(w.id)),
      ),
    );
    const [w, h] = this.size();
    const things =
      typeof this.opts.things === "function"
        ? this.opts.things(w, h)
        : (this.opts.things ?? []);
    for (const thing of things) this.place(thing);
    this.opts.onWords?.([...this.made.values()]);
    this.remember();
    const see = new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      if (this.visible) this.run();
    });
    see.observe(this.root);
    this.run();
  }

  // ---- what the host page can do -------------------------------------------------

  get words(): WordSpec[] {
    return [...this.made.values(), ...BUILTIN_WORDS];
  }

  save(): SavedTable {
    return {
      things: [...this.lives.values()].map((l) => l.thing),
      words: [...this.made.values()],
    };
  }

  place(thing: Thing): Live {
    const node = el("div", "sk-thing");
    node.dataset.id = thing.id;
    const mover = el("div", "sk-mover");
    const bubble = el("div", "sk-bubble");
    bubble.hidden = true;
    const caption = el("div", "sk-caption");
    node.append(mover, bubble, caption);
    const live: Live = {
      thing,
      talk: new Talk(this.talkHost(() => live)),
      el: node,
      mover,
      bubble,
      caption,
      sentence: { phrases: [], unknownMoments: [] },
      plays: new Map(),
      toggles: new Map(),
      count: 0,
      hovered: false,
      held: false,
      timers: new Map(),
      asks: new Map(),
      why: new Map(),
      pose: { ...REST },
    };
    this.stage.append(node);
    this.lives.set(thing.id, live);
    this.redraw(live);
    node.style.zIndex = String(++this.z);
    node.addEventListener("pointerdown", (e) => this.pickUp(live, e));
    node.addEventListener("pointerenter", () => this.setHover(live, true));
    node.addEventListener("pointerleave", () => this.setHover(live, false));
    this.reread(live);
    return live;
  }

  add(thing: Thing, select = true): void {
    const live = this.place(thing);
    if (select) this.select(live);
    this.changed();
  }

  setTool(tool: Tool, ink?: string): void {
    this.tool = tool;
    // An open sentence would sit in the way of drawing.
    if (tool !== "hand") this.select(null);
    if (ink) this.ink = ink;
    this.root.dataset.tool = tool;
  }

  recolor(color: string): boolean {
    const live = this.selected;
    if (!live || live.thing.kind === "image") return false;
    live.thing.color = color;
    this.redraw(live);
    this.changed();
    return true;
  }

  showCaptions(on: boolean): void {
    this.root.classList.toggle("hides-captions", !on);
  }

  selectById(id: string): void {
    const live = this.lives.get(id);
    if (live) this.select(live);
  }

  /** The same as typing at the end of the selected thing's sentence. */
  addWord(word: WordSpec): boolean {
    if (!this.selected) return false;
    const t = this.selected.thing;
    t.text = `${t.text.trim().replace(/[,.]$/, "")}${t.text.trim() ? ", " : ""}${word.says[0]}`;
    this.reread(this.selected);
    this.panel?.refresh();
    this.changed();
    return true;
  }

  undo(): void {
    void this.goTo(this.past.at - 1);
  }

  redo(): void {
    void this.goTo(this.past.at + 1);
  }

  /** Puts the whole table back to one moment. What is unchanged keeps moving without a hitch. */
  async goTo(at: number): Promise<void> {
    for (const live of this.lives.values()) live.talk.stop();
    const moment = this.past.go(at);
    if (!moment) return;
    this.slider?.show(this.past);
    const saved = JSON.parse(moment.saved) as SavedTable;
    const trip = ++this.travel;
    for (const ctl of this.abort.values()) ctl.abort();
    this.stopTakes();
    this.closeBack();
    this.stopActing();
    // A word replaced since then has to be loaded again before anything plays it.
    await Promise.all(
      saved.words
        .filter((w) => !this.made.has(w.id))
        .map((w) =>
          this.opts.sandbox.load(w.id, [w]).then(
            () => void this.made.set(w.id, w),
            () => undefined,
          ),
        ),
    );
    if (trip !== this.travel) return;
    this.restoring = true;
    const ids = new Set(saved.things.map((t) => t.id));
    for (const live of [...this.lives.values()])
      if (!ids.has(live.thing.id)) this.remove(live);
    const differs: Live[] = [];
    for (const thing of saved.things) {
      const live = this.lives.get(thing.id);
      if (!live) {
        this.place(thing);
        continue;
      }
      const was = live.thing;
      const does = (t: Thing) => JSON.stringify([t.text, t.amounts, t.made]);
      const looks = (t: Thing) =>
        JSON.stringify([t.w, t.h, t.turn, t.color, t.points]);
      if (does(was) !== does(thing)) differs.push(live);
      const redraw = looks(was) !== looks(thing);
      Object.assign(was, thing);
      if (redraw) this.redraw(live);
      else this.lay(live);
    }
    for (const live of this.lives.values()) this.reread(live);
    this.panel?.refresh();
    for (const live of differs) this.showOff(live);
    this.restoring = false;
    this.opts.onWords?.([...this.made.values()]);
    this.opts.onChange?.(this.save());
  }

  clear(): void {
    this.select(null);
    for (const live of this.lives.values()) live.el.remove();
    this.lives.clear();
    this.changed();
  }

  /** A pretend second person, so "when someone comes close" can be felt while working alone. */
  setGuest(on: boolean): void {
    if (!on) {
      if (this.guest?.over)
        this.lives.get(this.guest.over)?.el.classList.remove("is-guest-over");
      this.guest?.el.remove();
      this.guest = null;
      return;
    }
    if (this.guest) return;
    const node = el("div", "sk-guest");
    node.innerHTML =
      '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M4 2l15 9-7 1.6L8.4 19z" fill="#7a9574" stroke="#fff" stroke-width="1.6"/></svg><span>pretend visitor</span>';
    this.stage.append(node);
    this.guest = {
      el: node,
      x: -30,
      y: 80,
      to: [200, 200],
      pause: 0,
      over: null,
    };
    this.happens("arrives");
  }

  // ---- things --------------------------------------------------------------------

  private redraw(live: Live): void {
    const { thing } = live;
    live.mover.replaceChildren(drawThing(thing, this.opts.assets));
    if (thing.kind === "button" || thing.kind === "heading") {
      const span = live.mover.querySelector("span")!;
      requestAnimationFrame(() => {
        if (!span.offsetWidth) return;
        thing.w = span.offsetWidth;
        thing.h = span.offsetHeight;
        this.lay(live);
      });
    }
    this.lay(live);
  }

  private lay(live: Live): void {
    const { x, y, w, h } = live.thing;
    Object.assign(live.el.style, {
      left: `${x - w / 2}px`,
      top: `${y - h / 2}px`,
      width: `${w}px`,
      height: `${h}px`,
    });
    const face = live.mover.firstElementChild as HTMLElement | null;
    if (face) Object.assign(face.style, { width: `${w}px`, height: `${h}px` });
    if (this.selected === live) {
      this.panel?.place();
      this.placeGhosts();
    }
    this.drawStrings();
  }

  private named(): { id: string; name: string }[] {
    return [...this.lives.values()].map((l) => ({
      id: l.thing.id,
      name: l.thing.name,
    }));
  }

  private reread(live: Live, typing = false): void {
    const { thing } = live;
    const others = this.named().filter((n) => n.id !== thing.id);
    live.sentence = readSentence(thing.text, this.words, others);
    const keys = new Set(live.sentence.phrases.map((p) => p.key));
    for (const key of live.plays.keys())
      if (!keys.has(key)) live.plays.delete(key);
    for (const [key, timer] of live.timers) {
      if (!keys.has(key)) {
        window.clearInterval(timer);
        live.timers.delete(key);
      }
    }
    for (const p of live.sentence.phrases) {
      const word = this.wordFor(live, p);
      const play = live.plays.get(p.key);
      if (play && (!word || play.wordId !== word.id)) live.plays.delete(p.key);
      if (p.moment.kind === "every") this.every(live, p);
      if (p.unknown && !thing.made[wordKey(p.key)])
        this.workOut(live, p, typing);
    }
    this.drawCaption(live);
    this.drawStrings();
    if (this.selected === live) this.planGhosts();
  }

  /** What a phrase plays now: a chosen word, a word already learned, or the nearest one it knows. */
  private wordFor(live: Live, p: Phrase): WordSpec | null {
    const id = live.thing.made[wordKey(p.key)] ?? p.wordId;
    if (!id) return null;
    return this.made.get(id) ?? BUILTIN_WORDS.find((w) => w.id === id) ?? null;
  }

  private dials(live: Live, p: Phrase): { amount: number; pace: number } {
    return (
      live.thing.amounts[wordKey(p.key)] ?? { amount: p.amount, pace: p.pace }
    );
  }

  private drawCaption(live: Live): void {
    live.caption.replaceChildren();
    let at = 0;
    const text = live.thing.text;
    const bits = live.sentence.phrases
      .flatMap((p) => [
        ...(p.moment.start >= 0
          ? [{ s: p.moment.start, e: p.moment.end, c: "is-moment" }]
          : []),
        {
          s: p.wordStart,
          e: p.wordEnd,
          c: this.isMade(live, p) ? "is-made" : "is-word",
        },
      ])
      .sort((a, b) => a.s - b.s);
    for (const b of bits) {
      if (b.s < at || b.e > text.length) continue;
      live.caption.append(text.slice(at, b.s));
      live.caption.append(el("b", b.c, text.slice(b.s, b.e)));
      at = b.e;
    }
    live.caption.append(text.slice(at));
  }

  private isMade(live: Live, p: Phrase): boolean {
    const w = this.wordFor(live, p);
    return !!w?.made && (!p.unknown || !!live.thing.made[wordKey(p.key)]);
  }

  // ---- hands ---------------------------------------------------------------------

  private at(e: PointerEvent | MouseEvent): Point {
    const r = this.stage.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private listen(): void {
    this.stage.addEventListener("pointermove", (e) => {
      const [x, y] = this.at(e);
      this.mouse = { x, y, inside: true };
    });
    this.stage.addEventListener(
      "pointerleave",
      () => (this.mouse = { x: -9999, y: -9999, inside: false }),
    );
    this.stage.addEventListener("pointerdown", (e) => {
      if (this.tool === "pencil" && this.opts.features.draw)
        return this.drawLine(e);
      if (e.target === this.stage || e.target === this.strings)
        this.select(null);
    });
    document.addEventListener("keydown", (e) => this.key(e));
  }

  private key(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    if (target.closest?.("input, textarea, [contenteditable]")) {
      if (e.key === "Escape" && this.root.contains(target)) target.blur();
      return;
    }
    if (!this.root.contains(document.activeElement) && !this.mouse.inside)
      return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") {
      this.stopTakes();
      this.select(null);
      return;
    }
    if (
      (e.key === "Backspace" || e.key === "Delete") &&
      this.selected &&
      this.opts.features.remove
    ) {
      this.remove(this.selected);
      return;
    }
    // Words land on whatever is under your hand, with no box to click into first.
    if (e.key.length === 1 && this.opts.features.words) {
      const under =
        [...this.lives.values()].filter((l) => l.hovered).pop() ??
        this.selected;
      if (!under) return;
      e.preventDefault();
      if (this.selected !== under) this.select(under);
      this.panel?.type(e.key);
    }
  }

  private pickUp(live: Live, down: PointerEvent): void {
    if (this.tool !== "hand" || down.button !== 0) return;
    down.preventDefault();
    down.stopPropagation();
    live.el.setPointerCapture(down.pointerId);
    live.el.style.zIndex = String(++this.z);
    const [sx, sy] = this.at(down);
    const from = { x: live.thing.x, y: live.thing.y };
    const acting = this.acting === live;
    const path: [number, number, number][] = [];
    const began = performance.now();
    let moved = false;
    const move = (e: PointerEvent) => {
      const [x, y] = this.at(e);
      if (
        !moved &&
        Math.hypot(x - sx, y - sy) < (e.pointerType === "touch" ? 10 : 5)
      )
        return;
      if (!moved) {
        moved = true;
        if (!acting) {
          live.held = true;
          live.el.classList.add("is-held");
          if (this.selected !== live) this.select(live);
          this.onOff(live, "held", true);
        }
      }
      if (acting) {
        path.push([performance.now() - began, x - sx, y - sy]);
        live.mover.style.transform = `translate(${x - sx}px, ${y - sy}px)`;
        return;
      }
      live.thing.x = from.x + x - sx;
      live.thing.y = from.y + y - sy;
      this.lay(live);
    };
    const up = () => {
      live.el.removeEventListener("pointermove", move);
      live.el.removeEventListener("pointerup", up);
      live.el.removeEventListener("pointercancel", up);
      live.held = false;
      live.el.classList.remove("is-held");
      if (acting) {
        this.stopActing();
        if (path.length > 3) void this.learnMove(live, path);
        return;
      }
      if (moved) {
        this.onOff(live, "held", false);
        this.starts(live, "dropped");
        this.changed();
      } else {
        this.select(live);
        this.touch(live);
      }
    };
    live.el.addEventListener("pointermove", move);
    live.el.addEventListener("pointerup", up);
    live.el.addEventListener("pointercancel", up);
  }

  private drawLine(down: PointerEvent): void {
    down.preventDefault();
    this.select(null);
    const points: Point[] = [this.at(down)];
    const svg = document.createElementNS(SVG, "svg");
    svg.classList.add("sk-drawing");
    const path = document.createElementNS(SVG, "path");
    path.style.stroke = this.ink;
    svg.append(path);
    this.stage.append(svg);
    this.stage.setPointerCapture(down.pointerId);
    const closes = () => {
      const [a, b] = [points[0], points[points.length - 1]];
      let len = 0;
      for (let i = 1; i < points.length; i++)
        len += Math.hypot(
          points[i][0] - points[i - 1][0],
          points[i][1] - points[i - 1][1],
        );
      return (
        len > 130 &&
        Math.hypot(a[0] - b[0], a[1] - b[1]) < Math.max(36, len * 0.14)
      );
    };
    const move = (e: PointerEvent) => {
      points.push(this.at(e));
      const closed = closes();
      path.setAttribute("d", outline(points, closed));
      path.style.fill = closed ? this.ink : "none";
    };
    const up = () => {
      this.stage.removeEventListener("pointermove", move);
      this.stage.removeEventListener("pointerup", up);
      this.stage.removeEventListener("pointercancel", up);
      svg.remove();
      if (points.length < 4) return;
      const closed = closes();
      const even = spread(points, 9, closed);
      const { w, h, dx, dy } = recenter(even);
      const kind = closed ? "shape" : "line";
      this.add(
        makeThing({
          kind,
          name: this.freshName(closed ? "shape" : "squiggle"),
          color: this.ink,
          points: even,
          w: w + (closed ? 0 : 8),
          h: h + (closed ? 0 : 8),
          x: dx,
          y: dy,
        }),
      );
    };
    this.stage.addEventListener("pointermove", move);
    this.stage.addEventListener("pointerup", up);
    this.stage.addEventListener("pointercancel", up);
  }

  /** Somewhere with room, so a new thing doesn't land on an old one. */
  openSpot(): { x: number; y: number } {
    const [w, h] = this.size();
    const all = [...this.lives.values()].map((l) => l.thing);
    let best = { x: w / 2, y: h / 2 };
    let room = -1;
    for (let i = 1; i < 8; i++) {
      for (let j = 1; j < 5; j++) {
        const x = (w * i) / 8;
        const y = (h * j) / 6 + 20;
        const free = Math.min(
          w,
          ...all.map((t) => Math.hypot(t.x - x, t.y - y)),
        );
        if (free > room + 1) [room, best] = [free, { x, y }];
      }
    }
    return best;
  }

  freshName(base: string): string {
    const taken = new Set([...this.lives.values()].map((l) => l.thing.name));
    if (!taken.has(base)) return base;
    let n = 2;
    while (taken.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
  }

  select(live: Live | null): void {
    if (this.selected === live) return;
    this.stopActing();
    this.stopTakes();
    this.closeBack();
    this.selected?.el.classList.remove("is-selected");
    this.panel?.close();
    this.panel = null;
    this.selected = live;
    if (live) {
      live.el.classList.add("is-selected");
      this.panel = new Panel(this, live);
      this.stage.append(this.panel.el);
      this.panel.refresh();
      this.panel.place();
    }
    this.planGhosts();
  }

  remove(live: Live): void {
    if (this.selected === live) this.select(null);
    for (const t of live.timers.values()) window.clearInterval(t);
    live.el.remove();
    this.lives.delete(live.thing.id);
    this.drawStrings();
    this.changed();
  }

  // ---- moments -------------------------------------------------------------------

  private setHover(live: Live, on: boolean): void {
    live.hovered = on;
    this.onOff(live, "hovered", on);
  }

  private touch(live: Live): void {
    live.count++;
    for (const p of live.sentence.phrases) {
      if (p.moment.kind !== "touched") continue;
      if (p.moment.times && live.count % p.moment.times !== 0) continue;
      this.play(live, p);
    }
    for (const other of this.lives.values()) {
      if (other === live) continue;
      for (const p of other.sentence.phrases) {
        if (p.moment.kind === "thing" && p.moment.thingId === live.thing.id) {
          if (p.moment.times && live.count % p.moment.times !== 0) continue;
          other.count++;
          this.play(other, p);
          this.pluck(live.thing.id, other.thing.id);
        }
      }
    }
  }

  private starts(live: Live, kind: Moment["kind"]): void {
    for (const p of live.sentence.phrases)
      if (p.moment.kind === kind) this.play(live, p);
  }

  private happens(kind: Moment["kind"]): void {
    for (const live of this.lives.values()) this.starts(live, kind);
  }

  private every(live: Live, p: Phrase): void {
    if (live.timers.has(p.key)) return;
    live.timers.set(
      p.key,
      window.setInterval(
        () => {
          const now = live.sentence.phrases.find((q) => q.key === p.key);
          if (now && this.visible && !document.hidden) this.play(live, now);
        },
        (p.moment.seconds ?? 1) * 1000,
      ),
    );
  }

  /** Moments that last as long as something is true. */
  private onOff(live: Live, kind: Moment["kind"], on: boolean): void {
    for (const p of live.sentence.phrases) {
      if (p.moment.kind !== kind) continue;
      const word = this.wordFor(live, p);
      if (!word) continue;
      const play = live.plays.get(p.key);
      if (this.staysFor(p, word)) {
        if (on && !play?.on) this.begin(live, p, word, true);
        else if (!on && play) play.on = false;
      } else if (on && (!play || !play.on)) this.begin(live, p, word, false);
    }
  }

  private staysFor(p: Phrase, word: WordSpec): boolean {
    return p.stays ?? word.stays;
  }

  private play(live: Live, p: Phrase): void {
    const word = this.wordFor(live, p);
    if (!word) return;
    const stays = this.staysFor(p, word);
    const now = live.plays.get(p.key);
    if (stays && now?.on && word.id !== "count") {
      now.on = false;
      return;
    }
    let delay = 0;
    if (p.afterPrevious) {
      const list = live.sentence.phrases;
      for (let i = list.indexOf(p); i > 0 && list[i].afterPrevious; i--) {
        const w = this.wordFor(live, list[i - 1]);
        if (w)
          delay +=
            (w.stays ? 0.5 : w.lasts) / this.dials(live, list[i - 1]).pace;
      }
    }
    this.begin(live, p, word, stays, delay);
  }

  private begin(
    live: Live,
    p: Phrase,
    word: WordSpec,
    stays: boolean,
    delay = 0,
  ): void {
    live.plays.set(p.key, {
      phraseKey: p.key,
      wordId: word.id,
      startedAt: performance.now() + delay * 1000,
      frame: 0,
      level: stays ? 0 : 1,
      on: true,
      stays,
      noted: false,
    });
  }

  // ---- every frame ---------------------------------------------------------------

  private run(): void {
    if (this.running) return;
    this.running = true;
    let last = performance.now();
    const tick = (now: number) => {
      if (!this.visible || !this.root.isConnected) {
        this.running = false;
        return;
      }
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      void this.frame(now, dt);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  private async frame(now: number, dt: number): Promise<void> {
    if (this.frameBusy) return;
    this.frameBusy = true;
    this.moveGuest(dt);
    const jobs: Job[] = [];
    const owners = new Map<string, { live: Live; play: Play }>();
    const hour = new Date().getHours();
    for (const live of this.lives.values()) {
      for (const p of live.sentence.phrases) {
        this.continuous(live, p, hour);
        const play = live.plays.get(p.key);
        const word = this.wordFor(live, p);
        if (!play || !word) continue;
        const { amount, pace } = this.dials(live, p);
        const t = ((now - play.startedAt) / 1000) * pace;
        if (t < 0) continue;
        if (play.stays) {
          play.level = Math.max(
            0,
            Math.min(1, play.level + (play.on ? dt : -dt) / 0.32),
          );
          if (!play.on && play.level === 0) {
            live.plays.delete(p.key);
            continue;
          }
        } else if (t > word.lasts) {
          if (p.moment.kind === "always" && !/\balways\b/.test(word.source)) {
            if (t > word.lasts + 0.5) this.begin(live, p, word, false);
            continue;
          }
          if (p.moment.kind !== "always") {
            live.plays.delete(p.key);
            continue;
          }
        }
        const key = `${live.thing.id}:${p.key}`;
        jobs.push({
          id: word.id,
          key,
          input: this.inputFor(live, p, t, play.frame++, amount, hour),
        });
        owners.set(key, { live, play });
      }
    }
    for (const take of this.takes?.cells ?? []) take.jobs(now, jobs);
    const poses = new Map<Live, Pose>();
    const results = jobs.length ? await this.opts.sandbox.run(jobs) : [];
    for (const r of results) {
      const owner = owners.get(r.key);
      if (!owner) {
        this.takes?.cells.forEach((c) => c.show(r));
        continue;
      }
      const { live, play } = owner;
      if (r.error) {
        if (r.error === "stopped") continue;
        live.why.set(play.phraseKey, r.error);
        live.asks.set(play.phraseKey, "failed");
        live.plays.delete(play.phraseKey);
        this.panel?.refresh();
        continue;
      }
      let pose = poses.get(live);
      if (!pose) poses.set(live, (pose = { ...REST }));
      mix(pose, r.pose!, play.level);
      if (r.pose!.note !== undefined && !play.noted) {
        play.noted = true;
        this.sing(r.pose!.note);
      }
      if (r.pose!.drop) this.letFall(live, r.pose!.drop);
    }
    for (const live of this.lives.values())
      this.wear(live, poses.get(live) ?? REST);
    if (poses.size) this.hangStrings();
    this.frameBusy = false;
  }

  private continuous(live: Live, p: Phrase, hour: number): void {
    const word = this.wordFor(live, p);
    if (!word) return;
    let on: boolean | null = null;
    if (p.moment.kind === "always") on = true;
    if (p.moment.kind === "hours") {
      const [a, b] = p.moment.hours!;
      on = a < b ? hour >= a && hour < b : hour >= a || hour < b;
    }
    if (p.moment.kind === "near") on = this.nearest(live).distance < NEAR;
    if (on === null) return;
    const play = live.plays.get(p.key);
    if (on && (!play || (play.stays && !play.on))) {
      if (!play || this.staysFor(p, word))
        this.begin(live, p, word, this.staysFor(p, word));
    } else if (!on && play) {
      if (play.stays) play.on = false;
      else if (play.on) play.on = false;
    }
    // Something that plays once per approach waits for the next approach.
    if (!on && play && !play.stays) live.plays.delete(p.key);
  }

  private nearest(live: Live): { x: number; y: number; distance: number } {
    const { x, y } = live.thing;
    const hands: Point[] = [];
    if (this.mouse.inside) hands.push([this.mouse.x, this.mouse.y]);
    if (this.guest) hands.push([this.guest.x, this.guest.y]);
    let best = { x: 2000, y: 0, distance: 2000 };
    for (const [hx, hy] of hands) {
      const d = Math.hypot(hx - x, hy - y);
      if (d < best.distance) best = { x: hx - x, y: hy - y, distance: d };
    }
    return best;
  }

  private inputFor(
    live: Live,
    p: Phrase,
    t: number,
    frame: number,
    amount: number,
    hour: number,
  ): WordInput {
    const { thing } = live;
    const goal =
      this.lives.get(p.targetId ?? "") ??
      (p.moment.kind === "thing"
        ? this.lives.get(p.moment.thingId!)
        : undefined) ??
      [...this.lives.values()]
        .filter((l) => l !== live)
        .sort((a, b) => dist(a.thing, thing) - dist(b.thing, thing))[0];
    const tx = goal ? goal.thing.x - thing.x : 0;
    const ty = goal ? goal.thing.y - thing.y : 0;
    return {
      t,
      frame,
      amount,
      always: p.moment.kind === "always",
      count: live.count,
      hour,
      people: this.guest ? 2 : 1,
      w: thing.w,
      h: thing.h,
      mouse: this.nearest(live),
      target: { x: tx, y: ty, distance: Math.hypot(tx, ty) },
      text: p.say,
      color: p.color,
    };
  }

  private wear(live: Live, pose: Pose): void {
    if (this.acting === live) return;
    const { mover, thing } = live;
    if (pose === REST && live.pose === REST) return;
    live.pose = pose;
    dress(mover, pose, thing.turn);
    const say = pose.say;
    if (say !== undefined) {
      if (live.bubble.textContent !== say) live.bubble.textContent = say;
      live.bubble.style.transform = `translate(calc(-50% + ${pose.x}px), ${pose.y}px)`;
    }
    live.bubble.hidden = say === undefined;
  }

  private letFall(live: Live, drop: { x: number; color: string }): void {
    if (this.drops > 160) return;
    this.drops++;
    const dot = el("i", "sk-drop");
    const x = live.thing.x + live.pose.x + drop.x;
    const y = live.thing.y + live.pose.y + live.thing.h * 0.2;
    Object.assign(dot.style, {
      left: `${x}px`,
      top: `${y}px`,
      background: drop.color,
    });
    this.stage.append(dot);
    const fall = dot.animate(
      [
        { transform: "translate(0,0) rotate(0)", opacity: 1 },
        {
          transform: `translate(${(Math.random() - 0.5) * 70}px, 220px) rotate(300deg)`,
          opacity: 0,
        },
      ],
      {
        duration: 900 + Math.random() * 500,
        easing: "cubic-bezier(.4,0,.9,.6)",
      },
    );
    fall.onfinish = () => {
      dot.remove();
      this.drops--;
    };
  }

  private sing(note: number): void {
    try {
      this.audio ??= new AudioContext();
      if (this.audio.state === "suspended") void this.audio.resume();
      const at = this.audio.currentTime;
      const osc = this.audio.createOscillator();
      const gain = this.audio.createGain();
      osc.type = "triangle";
      osc.frequency.value = 440 * 2 ** ((note - 69) / 12);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.16, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.8);
      osc.connect(gain).connect(this.audio.destination);
      osc.start(at);
      osc.stop(at + 0.85);
    } catch {
      // No sound before the first touch of the page.
    }
  }

  private moveGuest(dt: number): void {
    const g = this.guest;
    if (!g) return;
    const things = [...this.lives.values()];
    if (g.pause > 0) {
      g.pause -= dt;
      if (g.pause <= 0 && things.length) {
        const next = things[Math.floor(Math.random() * things.length)];
        g.to = [
          next.thing.x + (Math.random() - 0.5) * 30,
          next.thing.y + (Math.random() - 0.5) * 30,
        ];
        g.over = null;
      }
    } else {
      const d = Math.hypot(g.to[0] - g.x, g.to[1] - g.y);
      if (d < 6) {
        const here = things.find(
          (l) =>
            Math.abs(l.thing.x - g.x) < l.thing.w / 2 &&
            Math.abs(l.thing.y - g.y) < l.thing.h / 2,
        );
        if (here && here.thing.id !== g.over) {
          g.over = here.thing.id;
          this.touch(here);
          g.el.classList.add("is-pressing");
          window.setTimeout(() => g.el.classList.remove("is-pressing"), 160);
        }
        g.pause = 0.9 + Math.random() * 1.4;
      } else {
        const step = Math.min(d, dt * (90 + d * 1.6));
        g.x += ((g.to[0] - g.x) / d) * step;
        g.y += ((g.to[1] - g.y) / d) * step;
      }
    }
    g.el.style.transform = `translate(${g.x}px, ${g.y}px)`;
  }

  // ---- the model -----------------------------------------------------------------

  /** Asks for a phrase the table doesn't know, once the person has paused on it. */
  private workOut(live: Live, p: Phrase, typing: boolean): void {
    const id = `${live.thing.id}:${p.key}`;
    if (live.asks.has(p.key) || !this.opts.model?.()) return;
    for (const [other, timer] of this.settle) {
      if (other.startsWith(`${live.thing.id}:`)) {
        window.clearTimeout(timer);
        this.settle.delete(other);
      }
    }
    // Anything still being worked out for words that are gone is dropped.
    const keys = new Set(
      live.sentence.phrases.map((q) => `${live.thing.id}:${q.key}`),
    );
    for (const [other, ctl] of this.abort) {
      if (other.startsWith(`${live.thing.id}:`) && !keys.has(other))
        ctl.abort();
    }
    this.settle.set(
      id,
      window.setTimeout(
        () => {
          this.settle.delete(id);
          const still = live.sentence.phrases.find((q) => q.key === p.key);
          if (still) void this.askFor(live, still);
        },
        typing ? SETTLE_MS : 60,
      ),
    );
  }

  askAgain(live: Live, p: Phrase): void {
    live.asks.delete(p.key);
    live.why.delete(p.key);
    void this.askFor(live, p);
  }

  private async askFor(live: Live, p: Phrase): Promise<void> {
    const model = this.opts.model?.();
    if (!model) return;
    const id = `${live.thing.id}:${p.key}`;
    const ctl = new AbortController();
    this.abort.set(id, ctl);
    live.asks.set(p.key, "asking");
    this.panel?.refresh();
    try {
      const word = await this.learn(model, {
        label: p.text,
        key: p.key,
        signal: ctl.signal,
        messages: (retry) => wordMessages(live.thing.name, p.text, retry),
        read: (reply) => readWord(reply, p.text),
      });
      live.asks.delete(p.key);
      this.adopt(word);
      live.thing.made[wordKey(p.key)] = word.id;
      this.changed();
      const now = live.sentence.phrases.find((q) => q.key === p.key);
      this.reread(live);
      // Shows itself once on arrival, so nobody has to go looking for what changed.
      if (now && now.moment.kind !== "always") this.preview(live, now, word);
    } catch (e) {
      if (ctl.signal.aborted) live.asks.delete(p.key);
      else {
        live.asks.set(p.key, "failed");
        live.why.set(p.key, (e as Error).message);
      }
    } finally {
      this.abort.delete(id);
      this.panel?.refresh();
    }
  }

  private preview(live: Live, p: Phrase, word: WordSpec): void {
    this.begin(live, p, word, this.staysFor(p, word));
    if (this.staysFor(p, word)) {
      window.setTimeout(() => {
        const play = live.plays.get(p.key);
        if (play && !["hovered", "near", "hours"].includes(p.moment.kind))
          play.on = false;
      }, 1600);
    }
  }

  /** Waits its turn, asks, and checks the answer. One bad answer gets a second try. */
  private learn(
    model: Model,
    how: {
      label: string;
      key: string;
      signal: AbortSignal;
      messages: (retry?: { reply: string; why: string }) => ChatMessage[];
      read: (reply: string) => WordSpec | { error: string };
    },
  ): Promise<WordSpec> {
    const { signal } = how;
    const job = this.queue.then(async () => {
      if (signal.aborted) throw new Error("no longer needed");
      this.busy++;
      this.opts.onModel?.({ busy: this.busy, lastPhrase: how.label });
      let ms = 0;
      let error: string | undefined;
      try {
        let retry: { reply: string; why: string } | undefined;
        for (let turn = 0; turn < 2; turn++) {
          const reply = await model.ask(how.messages(retry), {
            signal,
            onText: (t) => this.back?.watch(how.key, t),
          });
          ms += reply.ms;
          const word = how.read(reply.text);
          const why = "error" in word ? word.error : await this.check(word);
          if (!why) return word as WordSpec;
          retry = { reply: reply.text.slice(0, 1200), why };
        }
        throw new Error(retry!.why);
      } catch (e) {
        error = signal.aborted ? undefined : (e as Error).message;
        throw e;
      } finally {
        this.busy--;
        this.opts.onModel?.({
          busy: this.busy,
          lastMs: ms,
          lastPhrase: how.label,
          error,
        });
      }
    });
    this.queue = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }

  /** Loads a word in the sandbox and plays it through. Returns what is wrong, or nothing. */
  private async check(word: WordSpec): Promise<string | null> {
    try {
      await this.opts.sandbox.load(word.id, [word]);
    } catch (e) {
      return (e as Error).message;
    }
    const { poses, error } = await rehearse(this.opts.sandbox, word, {
      count: 3,
      text: "hi",
      color: "red",
    });
    const why =
      error ?? (doesSomething(poses) ? null : "nothing moved or changed");
    if (why) this.opts.sandbox.unload(word.id);
    return why;
  }

  private adopt(word: WordSpec): void {
    this.made.set(word.id, word);
    this.opts.onWords?.([...this.made.values()]);
  }

  // ---- saying what to change --------------------------------------------------------

  private talkHost(live: () => Live): TalkHost {
    return {
      get: () => {
        const { text, amounts, made } = live().thing;
        return structuredClone({ text, amounts, made });
      },
      put: (next, said, tag) => {
        const { thing } = live();
        const before = JSON.stringify([thing.text, thing.amounts, thing.made]);
        Object.assign(thing, structuredClone(next));
        if (
          JSON.stringify([thing.text, thing.amounts, thing.made]) === before
        ) {
          if (said) this.past.call(`the ${thing.name}: ${said}`, tag);
          this.slider?.show(this.past);
          return;
        }
        this.reread(live(), true);
        this.panel?.refresh();
        this.showOff(live());
        this.changed(said && `the ${thing.name}: ${said}`, tag);
      },
      around: () => ({
        words: this.words,
        things: this.named().filter((n) => n.id !== live().thing.id),
      }),
      hasModel: () => this.hasModel(),
      told: () => {
        if (this.selected === live()) this.panel?.refresh();
      },
      ask: async (p, doing, want, signal) => {
        const from =
          this.made.get(doing.made[wordKey(p.key)] ?? p.wordId ?? "") ??
          BUILTIN_WORDS.find((w) => w.id === p.wordId) ??
          null;
        const { name } = live().thing;
        let line = p.text;
        const word = await this.learn(this.opts.model!()!, {
          label: want,
          key: p.key,
          signal,
          messages: (retry) => changeMessages(name, p.text, from, want, retry),
          read: (reply) => {
            line = readLine(reply, `${p.text} but ${want}`);
            return readWord(reply, line);
          },
        });
        this.adopt(word);
        return { line, word };
      },
    };
  }

  /** Plays what just changed once, so nobody has to go and set it off to see it. */
  private showOff(live: Live, only?: Set<string>): void {
    for (const p of live.sentence.phrases) {
      if (p.moment.kind === "always" || (only && !only.has(p.key))) continue;
      const word = this.wordFor(live, p);
      if (word && word.id !== "count") this.preview(live, p, word);
    }
  }

  // ---- acting it out ---------------------------------------------------------------

  startActing(live: Live): void {
    this.acting = live;
    this.root.classList.add("is-acting");
    live.el.classList.add("is-acting");
    live.mover.style.transform = "";
    this.panel?.note("drag it the way it should move");
  }

  private stopActing(): void {
    if (!this.acting) return;
    this.acting.el.classList.remove("is-acting");
    this.root.classList.remove("is-acting");
    this.acting = null;
    this.panel?.note("");
  }

  private async learnMove(
    live: Live,
    path: [number, number, number][],
  ): Promise<void> {
    const word = moveToWord(path, this.freshMove());
    await this.opts.sandbox.load(word.id, [word]);
    this.adopt(word);
    const { thing } = live;
    const before = thing.text.trim().replace(/[,.]$/, "");
    thing.text = before
      ? `${before}, ${word.says[0]}`
      : `when touched, ${word.says[0]}`;
    this.reread(live);
    this.panel?.refresh();
    this.changed();
    const p = live.sentence.phrases.find((q) => q.wordId === word.id);
    if (p) this.begin(live, p, word, false);
  }

  private freshMove(): string {
    const taken = new Set([...this.made.values()].flatMap((w) => w.says));
    let n = 1;
    while (taken.has(n === 1 ? "does my move" : `does my move ${n}`)) n++;
    return n === 1 ? "does my move" : `does my move ${n}`;
  }

  // ---- three takes -----------------------------------------------------------------

  tryThree(live: Live, p: Phrase): void {
    this.stopTakes();
    this.root.classList.add("is-choosing");
    const word = this.wordFor(live, p);
    const dials = this.dials(live, p);
    const tray = el("div", "sk-takes");
    const ctl = new AbortController();
    const starts: [number, number][] = [
      [0.45, 1.5],
      [1.9, 0.8],
      [1, 0.45],
    ];
    const cells = starts.map(([a, pace], i) => {
      const take = new Take(
        `take:${i}`,
        live.thing,
        this.opts.assets,
        p,
        word
          ? {
              word,
              amount: Math.min(1.6, dials.amount * a),
              pace: dials.pace * pace,
            }
          : null,
        (chosen) => {
          if (chosen.word.made) this.adopt(chosen.word);
          live.thing.made[wordKey(p.key)] = chosen.word.id;
          live.thing.amounts[wordKey(p.key)] = {
            amount: chosen.amount,
            pace: chosen.pace,
          };
          live.asks.delete(p.key);
          this.stopTakes();
          this.reread(live);
          this.panel?.refresh();
          this.changed();
        },
        (l, t, frame, amount) => this.inputFor(l, p, t, frame, amount, 12),
        live,
      );
      tray.append(take.el);
      return take;
    });
    this.stage.append(tray);
    const width = Math.min(3 * 150 + 24, this.stage.clientWidth - 16);
    tray.style.width = `${width}px`;
    tray.style.left = `${Math.max(8, Math.min(this.stage.clientWidth - width - 8, live.thing.x - width / 2))}px`;
    const above = live.thing.y - live.thing.h / 2 - 190;
    const below = live.thing.y + live.thing.h / 2 + 18;
    tray.style.top = `${above > 8 ? above : Math.max(8, Math.min(this.stage.clientHeight - 176, below))}px`;
    this.takes = { cells, stop: () => (ctl.abort(), tray.remove()) };
    const model = this.opts.model?.();
    if (!model) return;
    // Each take is swapped for the model's own idea as it arrives; the first look is instant.
    const seen = [word ? `${word.says[0]}` : p.text];
    void (async () => {
      for (const cell of cells) {
        cell.waiting(true);
        try {
          const made = await this.learn(model, {
            label: p.text,
            key: p.key,
            signal: ctl.signal,
            messages: () => takesMessages(live.thing.name, p.text, seen),
            read: (reply) => readWord(reply, p.text),
          });
          if (ctl.signal.aborted) return;
          seen.push(made.says[made.says.length - 1]);
          cell.swap({
            word: {
              ...made,
              says: [`${p.text.toLowerCase()}`, ...made.says.slice(1)],
            },
            amount: 0.5,
            pace: 1,
          });
        } catch {
          if (ctl.signal.aborted) return;
        } finally {
          cell.waiting(false);
        }
      }
    })();
  }

  private stopTakes(): void {
    this.takes?.stop();
    this.takes = null;
    this.root.classList.remove("is-choosing");
  }

  // ---- ghosts ------------------------------------------------------------------------

  private planToken = 0;

  /** Works out, for each phrase, where the thing goes at its furthest for a range of amounts. */
  private planGhosts(): void {
    this.ghosts.replaceChildren();
    this.ghostList = [];
    const token = ++this.planToken;
    const live = this.selected;
    if (!live || !this.opts.features.ghosts) return;
    for (const p of live.sentence.phrases) {
      const word = this.wordFor(live, p);
      if (!word || ["follow", "flee", "look"].includes(word.id)) continue;
      void this.planGhost(live, p, word, token);
    }
  }

  private async planGhost(
    live: Live,
    p: Phrase,
    word: WordSpec,
    token: number,
  ): Promise<void> {
    const input: Partial<WordInput> = {
      ...this.inputFor(live, p, 0, 0, 0.5, 12),
      always: false,
      mouse: { x: 120, y: 40, distance: 126 },
    };
    const amounts = Array.from({ length: 12 }, (_, i) => 0.05 + (i * 1.5) / 11);
    const mid = await rehearse(this.opts.sandbox, word, {
      ...input,
      amount: 0.6,
    });
    if (mid.error || token !== this.planToken) return;
    let peak = 0;
    let far = 0;
    mid.poses.forEach((pose, i) => {
      const s = reach(pose, live.thing);
      if (s > far) [far, peak] = [s, i];
    });
    // Past half a turn the corner laps itself, so there is no one place to pull it to.
    const dial = far < 6 || mid.poses.some((q) => Math.abs(q.turn ?? 0) > 180);
    const steps = dial
      ? amounts.map((amount) => ({
          amount,
          pose: {},
          at: [live.thing.w / 2 + 18 + amount * 70, 0] as Point,
        }))
      : await Promise.all(
          amounts.map(async (amount) => {
            const { poses } = await rehearse(this.opts.sandbox, word, {
              ...input,
              amount,
            });
            const pose = poses[peak] ?? {};
            return { amount, pose, at: gripAt(pose, live.thing) };
          }),
        );
    if (token !== this.planToken || this.selected !== live) return;
    const node = el("div", "sk-ghost");
    if (!dial) {
      const face = drawThing(live.thing, this.opts.assets);
      node.append(face);
    }
    const handle = el("button", "sk-grip");
    handle.type = "button";
    handle.title = "pull";
    handle.setAttribute("aria-label", `how much it ${p.text}`);
    this.ghosts.append(node, handle);
    const ghost: Ghost = {
      phraseKey: p.key,
      wordId: word.id,
      pace: 1,
      steps,
      dial,
      el: node,
      handle,
      trail: mid.poses.map((q) => [q.x ?? 0, q.y ?? 0] as Point),
    };
    handle.addEventListener("pointerdown", (e) =>
      this.pullGhost(live, ghost, e),
    );
    handle.addEventListener("keydown", (e) => {
      const by = {
        ArrowRight: 0.08,
        ArrowUp: 0.08,
        ArrowLeft: -0.08,
        ArrowDown: -0.08,
      }[e.key];
      if (!by) return;
      e.preventDefault();
      const now = this.dialsByKey(live, p.key);
      this.setDial(
        live,
        p.key,
        Math.max(0.05, Math.min(1.55, now.amount + by)),
        now.pace,
      );
      this.placeGhosts();
      this.changed();
    });
    this.ghostList.push(ghost);
    this.placeGhosts();
  }

  private dialsByKey(
    live: Live,
    key: string,
  ): { amount: number; pace: number } {
    const p = live.sentence.phrases.find((q) => q.key === key);
    return p ? this.dials(live, p) : { amount: 0.5, pace: 1 };
  }

  setDial(live: Live, key: string, amount: number, pace: number): void {
    live.thing.amounts[wordKey(key)] = { amount, pace };
    this.panel?.refresh();
  }

  private placeGhosts(): void {
    const live = this.selected;
    if (!live) return;
    const { x, y, w, h } = live.thing;
    for (const g of this.ghostList) {
      const { amount } = this.dialsByKey(live, g.phraseKey);
      const { pose, at } = between(g.steps, amount);
      if (!g.dial) {
        Object.assign(g.el.style, {
          left: `${x - w / 2}px`,
          top: `${y - h / 2}px`,
          width: `${w}px`,
          height: `${h}px`,
        });
        dress(
          g.el,
          { ...REST, ...pose, fade: 1, blur: 0, glow: 0 },
          live.thing.turn,
        );
      } else {
        Object.assign(g.el.style, {
          left: `${x + w / 2 + 6}px`,
          top: `${y - 1}px`,
          width: `${Math.max(0, at[0] - w / 2 - 10)}px`,
          height: "2px",
        });
        g.el.classList.add("is-dial");
      }
      g.handle.style.left = `${x + at[0]}px`;
      g.handle.style.top = `${y + at[1]}px`;
    }
  }

  private pullGhost(live: Live, ghost: Ghost, down: PointerEvent): void {
    down.preventDefault();
    down.stopPropagation();
    ghost.handle.setPointerCapture(down.pointerId);
    ghost.handle.classList.add("is-pulled");
    const p = live.sentence.phrases.find((q) => q.key === ghost.phraseKey);
    const move = (e: PointerEvent) => {
      const [mx, my] = this.at(e);
      const want: Point = [mx - live.thing.x, my - live.thing.y];
      this.setDial(
        live,
        ghost.phraseKey,
        nearestAmount(ghost.steps, want),
        this.dialsByKey(live, ghost.phraseKey).pace,
      );
      this.placeGhosts();
    };
    const up = () => {
      ghost.handle.removeEventListener("pointermove", move);
      ghost.handle.removeEventListener("pointerup", up);
      ghost.handle.removeEventListener("pointercancel", up);
      ghost.handle.classList.remove("is-pulled");
      const word = p && this.wordFor(live, p);
      if (p && word && p.moment.kind !== "always") this.preview(live, p, word);
      this.changed();
    };
    ghost.handle.addEventListener("pointermove", move);
    ghost.handle.addEventListener("pointerup", up);
    ghost.handle.addEventListener("pointercancel", up);
  }

  // ---- strings -----------------------------------------------------------------------

  /** Pulls a string out of one thing; letting go on another writes the start of its sentence. */
  pullString(from: Live, down: PointerEvent): void {
    down.preventDefault();
    down.stopPropagation();
    const target = down.currentTarget as HTMLElement;
    target.setPointerCapture(down.pointerId);
    const line = document.createElementNS(SVG, "path");
    line.classList.add("sk-string", "is-loose");
    this.strings.append(line);
    let over: Live | null = null;
    const move = (e: PointerEvent) => {
      const [x, y] = this.at(e);
      line.setAttribute(
        "d",
        sag([from.thing.x, from.thing.y - from.thing.h / 2], [x, y], 30),
      );
      const next =
        [...this.lives.values()].find(
          (l) =>
            l !== from &&
            Math.abs(l.thing.x - x) < l.thing.w / 2 + 10 &&
            Math.abs(l.thing.y - y) < l.thing.h / 2 + 10,
        ) ?? null;
      if (next !== over) {
        over?.el.classList.remove("is-tying");
        next?.el.classList.add("is-tying");
        over = next;
      }
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      line.remove();
      if (!over) return;
      over.el.classList.remove("is-tying");
      const t = over.thing;
      const start = `when the ${from.thing.name} is touched, `;
      t.text = t.text.trim()
        ? `${t.text.trim().replace(/[,.]$/, "")}. ${start}`
        : start;
      this.reread(over);
      this.select(over);
      this.panel?.focusEnd();
      this.changed();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  }

  private drawStrings(): void {
    const loose = Array.from(this.strings.querySelectorAll(".is-loose"));
    this.strings.replaceChildren(...loose);
    for (const live of this.lives.values()) {
      const seen = new Set<string>();
      const heads = [
        ...live.sentence.phrases.map((p) => p.moment),
        // A string just tied has no effect written yet, but it is still tied.
        ...readTies(
          live.thing.text,
          this.named().filter((n) => n.id !== live.thing.id),
        ),
      ];
      for (const m of heads) {
        if (m.kind !== "thing" || !m.thingId || seen.has(m.thingId)) continue;
        seen.add(m.thingId);
        const from = this.lives.get(m.thingId);
        if (!from) continue;
        const path = document.createElementNS(SVG, "path");
        path.classList.add("sk-string");
        path.dataset.tie = `${from.thing.id}>${live.thing.id}`;
        this.strings.append(path);
      }
    }
    this.hangStrings();
  }

  /** Strings follow what they are tied to, including while it moves. */
  private hangStrings(): void {
    for (const path of Array.from(
      this.strings.querySelectorAll<SVGPathElement>("[data-tie]"),
    )) {
      const [a, b] = path.dataset
        .tie!.split(">")
        .map((id) => this.lives.get(id));
      if (!a || !b) continue;
      const top = (l: Live): Point => [
        l.thing.x + l.pose.x,
        l.thing.y + l.pose.y - l.thing.h / 2,
      ];
      path.setAttribute(
        "d",
        sag(top(a), top(b), Math.min(90, 26 + dist(a.thing, b.thing) * 0.12)),
      );
    }
  }

  private pluck(from: string, to: string): void {
    const path = this.strings.querySelector<SVGPathElement>(
      `[data-tie="${from}>${to}"]`,
    );
    path?.animate([{ strokeWidth: "6px" }, { strokeWidth: "2.5px" }], {
      duration: 420,
      easing: "ease-out",
    });
  }

  // ---- the back ------------------------------------------------------------------------

  flip(live: Live): void {
    if (this.back) {
      this.closeBack();
      return;
    }
    this.root.classList.add("is-reading-back");
    this.back = new Back(this, live);
    this.stage.append(this.back.el);
    this.back.place(this.stage.clientWidth, this.stage.clientHeight);
  }

  private closeBack(): void {
    this.back?.close();
    this.back = null;
    this.root.classList.remove("is-reading-back");
  }

  /** Code changed by hand becomes a new word for this phrase and goes through the same sandbox. */
  async rewrite(live: Live, p: Phrase, source: string): Promise<string | null> {
    const from = this.wordFor(live, p);
    const word: WordSpec = {
      id: `hand-${live.thing.id}-${Math.random().toString(36).slice(2, 8)}`,
      says: [p.text.toLowerCase()],
      stays: from?.stays ?? false,
      lasts: from?.lasts ?? 1,
      source: source.trim(),
      made: "hand",
    };
    const why = await this.check(word);
    if (why) return why;
    const old = live.thing.made[wordKey(p.key)];
    this.made.set(word.id, word);
    live.thing.made[wordKey(p.key)] = word.id;
    if (
      old?.startsWith("hand-") &&
      ![...this.lives.values()].some((l) =>
        Object.values(l.thing.made).includes(old),
      )
    ) {
      this.made.delete(old);
      this.opts.sandbox.unload(old);
    }
    this.opts.onWords?.([...this.made.values()]);
    const now = live.sentence.phrases.find((q) => q.key === p.key) ?? p;
    if (now.moment.kind === "always") live.plays.delete(now.key);
    else this.preview(live, now, word);
    this.planGhosts();
    this.changed();
    return null;
  }

  // ---- used by the panel and the back ----------------------------------------------------

  get features(): TableFeatures {
    return this.opts.features;
  }

  /** How much of the bottom edge the slider takes. */
  get covered(): number {
    const el = this.opts.sliderHost ? null : this.slider?.el;
    return el?.offsetHeight ? el.offsetHeight + 10 : 0;
  }

  size(): [number, number] {
    return [this.stage.clientWidth, this.stage.clientHeight - this.covered];
  }

  typed(live: Live, text: string): void {
    const before = new Set(live.sentence.phrases.map((p) => p.key));
    live.thing.text = text;
    this.closeBack();
    this.stopTakes();
    this.reread(live, true);
    this.panel?.refresh();
    const fresh = live.sentence.phrases.filter(
      (p) => !p.unknown && !before.has(p.key),
    );
    if (fresh.length) this.showOff(live, new Set(fresh.map((p) => p.key)));
    this.changed("", `typing${live.thing.id}`);
  }

  rename(live: Live, name: string): void {
    const was = live.thing.name;
    if (!name || name === was) return;
    live.thing.name = name;
    // Sentences that mention it keep pointing at it.
    for (const other of this.lives.values()) {
      if (other !== live) {
        other.thing.text = other.thing.text.replace(
          new RegExp(
            `\\b${was.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
            "gi",
          ),
          name,
        );
      }
      this.reread(other);
    }
    this.changed();
  }

  resize(live: Live, down: PointerEvent): void {
    down.preventDefault();
    down.stopPropagation();
    const target = down.currentTarget as HTMLElement;
    target.setPointerCapture(down.pointerId);
    const { thing } = live;
    const from = {
      w: thing.w,
      h: thing.h,
      turn: thing.turn,
      points: thing.points?.map((p) => [...p] as Point),
    };
    const [sx, sy] = this.at(down);
    const d0 = Math.hypot(sx - thing.x, sy - thing.y);
    const a0 = Math.atan2(sy - thing.y, sx - thing.x);
    const move = (e: PointerEvent) => {
      const [x, y] = this.at(e);
      const k = Math.max(
        0.25,
        Math.min(4, Math.hypot(x - thing.x, y - thing.y) / d0),
      );
      let turn =
        from.turn +
        ((Math.atan2(y - thing.y, x - thing.x) - a0) * 180) / Math.PI;
      if (Math.abs(turn % 90) < 4) turn = Math.round(turn / 90) * 90;
      thing.turn = turn;
      if (thing.kind !== "button" && thing.kind !== "heading") {
        thing.w = from.w * k;
        thing.h = from.h * k;
        if (from.points)
          thing.points = from.points.map((p) => [p[0] * k, p[1] * k]);
      }
      live.pose = { ...REST };
      this.redraw(live);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      this.planGhosts();
      this.changed();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  }

  look(live: Live): {
    phrase: Phrase;
    word: WordSpec | null;
    amount: number;
    pace: number;
    made: boolean;
    ask?: "asking" | "failed";
    why?: string;
  }[] {
    return live.sentence.phrases.map((phrase) => ({
      phrase,
      word: this.wordFor(live, phrase),
      ...this.dials(live, phrase),
      made: this.isMade(live, phrase),
      ask: live.asks.get(phrase.key),
      why: live.why.get(phrase.key),
    }));
  }

  hasModel(): boolean {
    return !!this.opts.model?.();
  }

  changed(label = "", tag?: string): void {
    if (this.restoring) return;
    for (const live of this.lives.values()) live.talk.settle();
    this.remember(label, tag);
    this.opts.onChange?.(this.save());
  }

  private remember(label = "", tag?: string): void {
    if (this.past.add(JSON.stringify(this.save()), label, tag))
      this.slider?.show(this.past);
  }

  /** Lets everything unknown be asked for again, after a model turns up. */
  wakeModel(): void {
    for (const live of this.lives.values()) {
      live.asks.clear();
      this.reread(live);
    }
    this.panel?.refresh();
  }
}

// ---- the sentence under a thing ------------------------------------------------------------

class Panel {
  readonly el = el("div", "sk-panel");
  private line: SqueezeText;
  private name = el("input", "sk-name");
  private change = el("input", "sk-change");
  private tools = el("div", "sk-tools");
  private hint = el("div", "sk-hint");
  private knot = el("button", "sk-knot");
  private corner = el("button", "sk-corner");
  private start = { amount: 0.5, pace: 1 };

  constructor(
    private table: Table,
    private live: Live,
  ) {
    const f = table.features;
    this.el.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.line = new SqueezeText(
      "sk-line",
      `what the ${live.thing.name} does`,
      (text) => table.typed(live, text),
    );
    this.line.input.placeholder = "when touched, jumps";
    this.name.value = live.thing.name;
    this.name.setAttribute("aria-label", "name");
    this.name.addEventListener("change", () =>
      table.rename(live, this.name.value.trim().toLowerCase()),
    );
    const sizeName = () =>
      (this.name.style.width = `${Math.max(2, this.name.value.length) + 1}ch`);
    this.name.addEventListener("input", sizeName);
    sizeName();
    if (f.words) {
      const row = el("div", "sk-row");
      const the = el("label", "sk-the", "the ");
      the.append(this.name);
      row.append(the, this.line.el);
      if (f.talk) row.append(this.change);
      this.el.append(row);
    }
    if (f.talk) {
      // Done with the sentence, on to reacting to it.
      this.line.input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.shiftKey || this.change.hidden) return;
        e.preventDefault();
        this.change.focus();
      });
    }
    this.change.setAttribute("aria-label", "say what to change");
    this.change.enterKeyHint = "done";
    this.change.autocomplete = "off";
    this.change.autocapitalize = "off";
    this.change.addEventListener("input", () =>
      live.talk.type(this.change.value),
    );
    this.change.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      const leave = e.key === "Escape" && !this.change.value;
      this.change.value = "";
      if (e.key === "Enter") live.talk.keep();
      else live.talk.drop();
      if (leave) this.change.blur();
    });
    this.change.addEventListener("blur", () => {
      if (this.change.value.trim()) live.talk.keep();
      this.change.value = "";
    });
    this.el.append(this.hint, this.tools);
    const button = (label: string, act: (e: Event) => void) => {
      const b = el("button", "", label);
      b.type = "button";
      b.addEventListener("click", act);
      this.tools.append(b);
      return b;
    };
    if (f.act) button("act it out", () => table.startActing(live));
    if (f.takes) {
      button("try three", () => {
        const all = table.look(live);
        const last = all[all.length - 1];
        if (last) table.tryThree(live, last.phrase);
        else this.note("write what it does first");
      });
    }
    if (f.back) button("flip over", () => table.flip(live));
    if (f.remove) button("throw away", () => table.remove(live));
    this.tools.hidden = !this.tools.children.length;
    this.knot.type = this.corner.type = "button";
    this.knot.title = "pull a string to another thing";
    this.knot.setAttribute("aria-label", "string");
    this.knot.addEventListener("pointerdown", (e) => table.pullString(live, e));
    this.corner.title = "size and turn";
    this.corner.setAttribute("aria-label", "size and turn");
    this.corner.addEventListener("pointerdown", (e) => table.resize(live, e));
    if (f.string) live.el.append(this.knot);
    if (f.resize) live.el.append(this.corner);
  }

  /** The first words say what it does. After that, typing says what to change. */
  type(char: string): void {
    if (this.table.features.talk && this.live.sentence.phrases.length) {
      this.change.focus();
      this.change.value += char;
      this.change.dispatchEvent(new Event("input"));
      return;
    }
    const { input } = this.line;
    input.focus();
    const joint = input.value && !/\s$/.test(input.value) ? " " : "";
    input.value += joint + char;
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event("input"));
  }

  focusEnd(): void {
    this.line.input.focus();
    this.line.input.setSelectionRange(
      this.line.value.length,
      this.line.value.length,
    );
  }

  note(text: string): void {
    this.hint.textContent = text;
  }

  refresh(): void {
    const { live, table } = this;
    const marks: Mark[] = [];
    const seen = new Set<number>();
    const notes: string[] = [];
    for (const { phrase: p, word, amount, pace, made, ask, why } of table.look(
      live,
    )) {
      if (p.moment.start >= 0 && !seen.has(p.moment.start)) {
        seen.add(p.moment.start);
        marks.push({
          start: p.moment.start,
          end: p.moment.end,
          className: "is-moment",
        });
      }
      const whole = p.unknown && !made;
      const waiting = whole && ask === "asking";
      const failed = ask === "failed";
      const stuck = whole && !ask && !table.hasModel();
      if (failed)
        notes.push(`couldn't make "${p.text}": ${why}. Click it to try again.`);
      if (stuck)
        notes.push(
          word
            ? `"${p.text}" is only "${word.says[0]}" until a model is on`
            : `"${p.text}" needs a model`,
        );
      const madeWhole = made && !!live.thing.made[wordKey(p.key)];
      marks.push({
        start: whole || madeWhole ? p.start : p.wordStart,
        end: whole || madeWhole ? p.end : p.wordEnd,
        className: [
          made ? "is-made" : "is-word",
          waiting ? "is-waiting" : "",
          failed ? "is-failed" : "",
          stuck ? "is-stuck" : "",
        ].join(" "),
        stretch: 0.8 + amount * 0.42,
        title: word
          ? "drag sideways for how much, up or down for how fast"
          : undefined,
        onTap: failed ? () => table.askAgain(live, p) : undefined,
        onSqueeze:
          table.features.squeeze && word
            ? (dx, dy, phase) => {
                if (phase === "start") this.start = { amount, pace };
                if (phase === "move") {
                  table.setDial(
                    live,
                    p.key,
                    Math.max(0.05, Math.min(1.6, this.start.amount + dx / 160)),
                    Math.max(
                      0.2,
                      Math.min(4, this.start.pace * 2 ** (-dy / 70)),
                    ),
                  );
                }
                if (phase === "end") table.changed();
              }
            : undefined,
      });
    }
    for (const m of live.sentence.unknownMoments) {
      marks.push({ start: m.start, end: m.end, className: "is-stuck" });
      notes.push(`can't start from "${m.text}" yet`);
    }
    this.line.set(live.thing.text, marks);
    const { waiting, problem, last } = live.talk;
    this.change.hidden = !live.sentence.phrases.length;
    this.change.classList.toggle("is-waiting", waiting.length > 0);
    this.change.placeholder = last
      ? `Enter for "${last}" again`
      : "slower, more nervous, then spins";
    if (waiting.length)
      notes.unshift(`making it "${waiting[0]}", this one keeps going`);
    if (problem) notes.unshift(problem);
    this.note(notes[0] ?? "");
  }

  place(): void {
    const { x, y, w, h } = this.live.thing;
    const [sw, sh] = this.table.size();
    const pw = Math.min(380, sw - 16);
    this.el.style.width = `${pw}px`;
    if (sw < 520) {
      // On a phone it keeps to one edge, so it doesn't hop about as its lines come and go.
      this.el.style.left = "8px";
      const low = y > sh * 0.58;
      this.el.style.top = low ? "8px" : "auto";
      this.el.style.bottom = low ? "auto" : `${this.table.covered + 8}px`;
      return;
    }
    this.el.style.bottom = "auto";
    this.el.style.left = `${Math.max(8, Math.min(sw - pw - 8, x - pw / 2))}px`;
    const tall = this.el.offsetHeight || 90;
    const gap = this.table.features.resize ? 24 : 14;
    const below = y + h / 2 + gap;
    if (below + tall < sh - 6) {
      this.el.style.top = `${below}px`;
      return;
    }
    // Beside it next, since above is where most things jump, and the ghost needs the room.
    const right = x + w / 2 + 86;
    const left = x - w / 2 - 40 - pw;
    if (right + pw < sw - 6 || left > 6) {
      this.el.style.left = `${right + pw < sw - 6 ? right : left}px`;
      this.el.style.top = `${Math.max(6, Math.min(sh - tall - 6, y - tall / 2))}px`;
      return;
    }
    this.el.style.top = `${Math.max(6, y - h / 2 - tall - gap)}px`;
  }

  close(): void {
    this.el.remove();
    this.knot.remove();
    this.corner.remove();
  }
}

// ---- the slider back through everything tried ---------------------------------------------

class Slider {
  readonly el = el("label", "sk-past");
  private range = el("input");
  private says = el("output");

  constructor(go: (at: number) => void) {
    this.range.type = "range";
    this.range.min = "0";
    this.range.step = "1";
    this.range.setAttribute("aria-label", "go back through what you tried");
    this.el.hidden = true;
    this.el.append(this.range, this.says);
    this.el.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.range.addEventListener("input", () => go(Number(this.range.value)));
  }

  show(past: Past): void {
    const last = past.moments.length - 1;
    this.el.hidden = last < 1;
    this.range.max = String(last);
    this.range.value = String(past.at);
    const back = last - past.at;
    this.says.textContent = `${back ? `${back} back` : "now"}, ${past.now?.label ?? ""}`;
    this.range.setAttribute("aria-valuetext", this.says.textContent);
  }
}

// ---- the code on the back --------------------------------------------------------------------

class Back {
  readonly el = el("div", "sk-back");
  private live: Live;
  private boxes = new Map<string, HTMLElement>();

  constructor(table: Table, live: Live) {
    this.live = live;
    this.el.addEventListener("pointerdown", (e) => e.stopPropagation());
    live.el.classList.add("is-flipped");
    const head = el("div", "sk-back-head");
    head.append(el("span", "", `back of the ${live.thing.name}`));
    const shut = el("button", "", "flip back");
    shut.type = "button";
    shut.addEventListener("click", () => table.flip(live));
    head.append(shut);
    this.el.append(head);
    const all = table.look(live);
    if (!all.length)
      this.el.append(el("p", "sk-back-empty", "Nothing written yet."));
    for (const { phrase, word } of all) {
      const box = el("section");
      const title = el("h4");
      if (phrase.moment.start >= 0) {
        title.append(
          el(
            "b",
            "is-moment",
            live.thing.text.slice(phrase.moment.start, phrase.moment.end),
          ),
          " ",
        );
      }
      title.append(el("b", "is-word", phrase.text));
      const why = el("p", "sk-back-why");
      let timer = 0;
      const save = (source: string) => {
        window.clearTimeout(timer);
        timer = window.setTimeout(async () => {
          const wrong = await table.rewrite(live, phrase, source);
          why.textContent = wrong
            ? `Keeping the last version that worked. ${wrong}`
            : "";
        }, 260);
      };
      const code = new SqueezeText(
        "sk-code",
        `code for ${phrase.text}`,
        (text) => {
          code.setMarks(numberMarks(text, code, save));
          save(text);
        },
      );
      const text = word?.source ?? "";
      code.set(text, []);
      code.setMarks(numberMarks(text, code, save));
      box.append(title, code.el, why);
      this.boxes.set(phrase.key, box);
      this.el.append(box);
    }
  }

  /** Shows a model's code as it is being written. */
  watch(key: string, text: string): void {
    const area = this.boxes.get(key)?.querySelector("textarea");
    if (area) area.placeholder = text;
  }

  place(sw: number, sh: number): void {
    const { x, y, w, h } = this.live.thing;
    const pw = Math.min(440, sw - 16);
    this.el.style.width = `${pw}px`;
    this.el.style.maxHeight = `${Math.max(180, Math.min(420, sh - 24))}px`;
    const right = x + w / 2 + 16;
    const left =
      right + pw < sw - 8
        ? right
        : x - w / 2 - 16 - pw > 8
          ? x - w / 2 - 16 - pw
          : (sw - pw) / 2;
    this.el.style.left = `${left}px`;
    const tall = this.el.offsetHeight;
    this.el.style.top = `${Math.max(8, Math.min(sh - tall - 8, y - h / 2))}px`;
  }

  close(): void {
    this.live.el.classList.remove("is-flipped");
    this.el.remove();
  }
}

function numberMarks(
  text: string,
  code: SqueezeText,
  save: (source: string) => void,
): Mark[] {
  const marks: Mark[] = [];
  const re = /(?<![\w#."])\d+(?:\.\d+)?(?![\w"])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = m.index;
    const was = m[0];
    const places = was.split(".")[1]?.length ?? 0;
    const value = Number(was);
    const step = places
      ? 10 ** -places
      : Math.max(1, Math.round(Math.abs(value) / 40));
    let now = was;
    marks.push({
      start,
      end: start + was.length,
      className: "is-number",
      title: "drag",
      onSqueeze: (dx, _dy, phase) => {
        if (phase === "move") {
          now = Math.max(0, value + Math.round(dx / 3) * step).toFixed(places);
          const span = code.el.querySelector<HTMLElement>(".is-squeezed");
          if (span) span.textContent = now;
          save(text.slice(0, start) + now + text.slice(start + was.length));
        }
        if (phase === "end") {
          const next =
            text.slice(0, start) + now + text.slice(start + was.length);
          code.set(next, []);
          code.setMarks(numberMarks(next, code, save));
        }
      },
    });
  }
  return marks;
}

// ---- one of three takes ------------------------------------------------------------------------

interface Choice {
  word: WordSpec;
  amount: number;
  pace: number;
}

class Take {
  readonly el = el("button", "sk-take");
  private mover = el("div", "sk-mover");
  private bubble = el("div", "sk-bubble");
  private began = performance.now();
  private frame = 0;

  constructor(
    private key: string,
    thing: Thing,
    assets: string,
    phrase: Phrase,
    private choice: Choice | null,
    onPick: (c: Choice) => void,
    private input: (
      live: Live,
      t: number,
      frame: number,
      amount: number,
    ) => WordInput,
    private live: Live,
  ) {
    this.el.type = "button";
    this.el.setAttribute("aria-label", `use this ${phrase.text}`);
    const holder = el("div", "sk-take-holder");
    const k = Math.min(1, 70 / Math.max(thing.w, thing.h));
    holder.style.transform = `scale(${k})`;
    this.mover.append(drawThing(thing, assets));
    holder.append(this.mover);
    this.bubble.hidden = true;
    this.el.append(holder, this.bubble);
    this.el.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.el.addEventListener("click", () => this.choice && onPick(this.choice));
    this.el.classList.toggle("is-empty", !choice);
  }

  swap(choice: Choice): void {
    this.choice = choice;
    this.began = performance.now();
    this.frame = 0;
    this.el.classList.remove("is-empty");
    this.el.classList.add("is-model");
  }

  waiting(on: boolean): void {
    this.el.classList.toggle("is-waiting", on);
  }

  jobs(now: number, jobs: Job[]): void {
    if (!this.choice) return;
    const { word, amount, pace } = this.choice;
    const t = ((now - this.began) / 1000) * pace;
    const lasts = word.stays ? 2.6 : word.lasts;
    if (t > lasts + 0.5) {
      this.began = now;
      this.frame = 0;
      return;
    }
    if (t > lasts) return dress(this.mover, REST, 0);
    jobs.push({
      id: word.id,
      key: this.key,
      input: {
        ...blankInput(),
        ...this.input(this.live, t, this.frame++, amount),
        always: false,
      },
    });
  }

  show(r: { key: string; pose?: Partial<Pose> }): void {
    if (r.key !== this.key || !r.pose) return;
    const pose = { ...REST, ...r.pose };
    dress(this.mover, pose, 0);
    this.bubble.hidden = pose.say === undefined;
    this.bubble.textContent = pose.say ?? "";
  }
}

// ---- small geometry ------------------------------------------------------------------------------

function dist(a: Thing, b: Thing): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function mix(into: Pose, add: Partial<Pose>, level: number): void {
  into.x += (add.x ?? 0) * level;
  into.y += (add.y ?? 0) * level;
  into.turn += (add.turn ?? 0) * level;
  into.hue += (add.hue ?? 0) * level;
  for (const k of ["size", "wide", "tall", "fade", "light"] as const) {
    if (add[k] !== undefined) into[k] *= 1 + (add[k]! - 1) * level;
  }
  into.glow = Math.max(into.glow, (add.glow ?? 0) * level);
  into.blur = Math.max(into.blur, (add.blur ?? 0) * level);
  if (add.tint && level > 0.3) into.tint = add.tint;
  if (add.say !== undefined && level > 0.3) into.say = add.say;
}

function dress(node: HTMLElement, pose: Pose, turn: number): void {
  node.style.transform =
    `translate(${pose.x.toFixed(2)}px, ${pose.y.toFixed(2)}px) rotate(${(turn + pose.turn).toFixed(2)}deg)` +
    ` scale(${(pose.size * pose.wide).toFixed(3)}, ${(pose.size * pose.tall).toFixed(3)})`;
  const filters: string[] = [];
  if (pose.blur > 0.1) filters.push(`blur(${pose.blur.toFixed(1)}px)`);
  if (Math.abs(pose.light - 1) > 0.01)
    filters.push(`brightness(${pose.light.toFixed(2)})`);
  if (Math.abs(pose.hue % 360) > 0.5)
    filters.push(`hue-rotate(${pose.hue.toFixed(0)}deg)`);
  if (pose.glow > 0.02) {
    filters.push(
      `drop-shadow(0 0 ${(pose.glow * 14).toFixed(1)}px #ffc94d) drop-shadow(0 0 ${(pose.glow * 36).toFixed(1)}px #ffd97a)`,
    );
  }
  node.style.filter = filters.join(" ");
  node.style.opacity = pose.fade < 0.999 ? pose.fade.toFixed(3) : "";
  if (pose.tint) node.style.setProperty("--tint", pose.tint);
  else node.style.removeProperty("--tint");
  node.classList.toggle("is-tinted", !!pose.tint);
}

/** How far a pose takes a thing from rest, in pixels. */
function reach(pose: Partial<Pose>, thing: Thing): number {
  const [x, y] = gripAt(pose, thing);
  const [rx, ry] = gripAt({}, thing);
  return Math.max(
    Math.hypot(pose.x ?? 0, pose.y ?? 0),
    Math.hypot(x - rx, y - ry),
  );
}

/** Where the thing's top right corner ends up, which moves for travel, turning and growing alike. */
function gripAt(pose: Partial<Pose>, thing: Thing): Point {
  const p = { ...REST, ...pose };
  const a = (p.turn * Math.PI) / 180;
  const x = (thing.w / 2) * p.size * p.wide;
  const y = (-thing.h / 2) * p.size * p.tall;
  return [
    p.x + x * Math.cos(a) - y * Math.sin(a),
    p.y + x * Math.sin(a) + y * Math.cos(a),
  ];
}

function between(
  steps: Ghost["steps"],
  amount: number,
): { pose: Partial<Pose>; at: Point } {
  let i = steps.findIndex((s) => s.amount >= amount);
  if (i <= 0) i = i < 0 ? steps.length - 1 : 1;
  const [a, b] = [steps[i - 1], steps[i]];
  const f = Math.max(
    0,
    Math.min(1.1, (amount - a.amount) / (b.amount - a.amount)),
  );
  const lerp = (p = 0, q = 0) => p + (q - p) * f;
  const pose: Partial<Pose> = {};
  for (const k of ["x", "y", "turn", "size", "wide", "tall"] as const) {
    if (a.pose[k] !== undefined || b.pose[k] !== undefined)
      pose[k] = lerp(a.pose[k] ?? REST[k], b.pose[k] ?? REST[k]);
  }
  return { pose, at: [lerp(a.at[0], b.at[0]), lerp(a.at[1], b.at[1])] };
}

/** The amount whose furthest reach lands closest to a point: pulling a ghost runs a word backwards. */
export function nearestAmount(
  steps: { amount: number; at: Point }[],
  want: Point,
): number {
  let best = steps[0].amount;
  let score = Infinity;
  for (let i = 1; i < steps.length; i++) {
    const [a, b] = [steps[i - 1], steps[i]];
    const vx = b.at[0] - a.at[0];
    const vy = b.at[1] - a.at[1];
    const len = vx * vx + vy * vy;
    const f = len
      ? Math.max(
          0,
          Math.min(
            1,
            ((want[0] - a.at[0]) * vx + (want[1] - a.at[1]) * vy) / len,
          ),
        )
      : 0;
    const d = Math.hypot(
      a.at[0] + vx * f - want[0],
      a.at[1] + vy * f - want[1],
    );
    if (d < score) [score, best] = [d, a.amount + (b.amount - a.amount) * f];
  }
  return best;
}

function sag(a: Point, b: Point, by: number): string {
  const mx = (a[0] + b[0]) / 2;
  const my = Math.max(a[1], b[1]) + by;
  return `M${a[0]} ${a[1]}Q${mx} ${my} ${b[0]} ${b[1]}`;
}

function readTies(
  text: string,
  things: { id: string; name: string }[],
): Moment[] {
  // A probe word lets a half-written sentence give up its moment.
  return readSentence(
    `${text.replace(/[\s,]+$/, "")}, jumps`,
    BUILTIN_WORDS,
    things,
  ).phrases.map((p) => p.moment);
}

/** Turns a recorded drag into a word whose code holds the path itself. */
export function moveToWord(
  path: [number, number, number][],
  says: string,
): WordSpec {
  const from = path[0][0];
  const lasts = Math.max(
    0.25,
    Math.min(6, (path[path.length - 1][0] - from) / 1000),
  );
  const count = Math.min(24, Math.max(6, Math.round(lasts * 10)));
  const points: Point[] = [];
  for (let i = 0; i < count; i++) {
    const t = from + (i / (count - 1)) * lasts * 1000;
    let j = path.findIndex((p) => p[0] >= t);
    if (j < 0) j = path.length - 1;
    points.push([Math.round(path[j][1]), Math.round(path[j][2])]);
  }
  const whole = Number((lasts + 0.35).toFixed(2));
  return {
    id: `acted-${Math.random().toString(36).slice(2, 9)}`,
    says: [says],
    stays: false,
    lasts: whole,
    made: "acted",
    source: `({ t, amount }) => {
  const path = ${JSON.stringify(points)};
  const at = Math.min(1, t / ${lasts.toFixed(2)}) * (path.length - 1);
  const a = path[Math.floor(at)], b = path[Math.ceil(at)], f = at % 1;
  const home = 1 - Math.max(0, Math.min(1, (t - ${lasts.toFixed(2)}) / 0.3));
  const k = 2 * amount * home;
  return { x: (a[0] + (b[0] - a[0]) * f) * k, y: (a[1] + (b[1] - a[1]) * f) * k };
}`,
  };
}
