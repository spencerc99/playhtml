// ABOUTME: One page up close, with cursors, speech, thoughts, highlights and worn links on it.
// ABOUTME: Follows a chosen person from page to page until the reader scrolls away.

import type { Town } from "../src/town/town.ts";
import type { Scene } from "./scene.ts";

const SPEECH_MS = 4_500;
const HIGHLIGHT_MS = 9_000;
const WAVE_MS = 1_600;

interface CursorElement {
  root: HTMLButtonElement;
  bubble: HTMLSpanElement;
  thought: HTMLSpanElement;
}

export function cursorSvg(color: string, size = 26): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true"><path d="m12 24.4219v-16.015l11.591 11.619h-6.781l-.411.124z" fill="${color}"/><path d="m21.0845 25.0962-3.605 1.535-4.682-11.089 3.686-1.553z" fill="${color}"/></svg>`;
}

export class Stage {
  page = "";
  showThoughts = true;
  /** Set while the view keeps up with the chosen person. */
  tracking = true;
  private readonly image: HTMLImageElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly cursors: HTMLElement;
  private readonly elements = new Map<string, CursorElement>();
  private scale = 1;
  private wornCount = -1;

  constructor(
    readonly scroller: HTMLElement,
    private town: Town,
    private onPickPerson: (name: string) => void,
  ) {
    this.image = scroller.querySelector("img")!;
    this.canvas = scroller.querySelector("canvas")!;
    this.cursors = scroller.querySelector("#cursors")!;
    new ResizeObserver(() => this.fit()).observe(scroller);
    for (const kind of ["wheel", "touchmove", "pointerdown"] as const) {
      scroller.addEventListener(
        kind,
        (event) => {
          if (kind !== "pointerdown" || event.target === scroller)
            this.tracking = false;
        },
        { passive: true },
      );
    }
  }

  reset(): void {
    for (const { root } of this.elements.values()) root.remove();
    this.elements.clear();
    this.wornCount = -1;
  }

  open(page: string, scrollY?: number): void {
    if (page !== this.page) {
      this.page = page;
      this.image.src = `pages/${page}.jpg`;
      this.image.alt = `The Wikipedia article ${this.town.pages[page].title}`;
      this.wornCount = -1;
      this.fit();
      this.scroller.scrollTop = 0;
    }
    if (scrollY !== undefined)
      this.scroller.scrollTop =
        scrollY * this.scale - this.scroller.clientHeight * 0.45;
  }

  /** Where a pointer is on the page itself. */
  toPage(clientX: number, clientY: number): { x: number; y: number } {
    const box = this.image.getBoundingClientRect();
    return {
      x: (clientX - box.x) / this.scale,
      y: (clientY - box.y) / this.scale,
    };
  }

  private fit(): void {
    if (!this.page) return;
    // On a phone the page is cropped to its text column rather than shrunk to nothing.
    this.scale = Math.max(0.52, this.scroller.clientWidth / this.town.width);
    const height = this.town.pages[this.page].height * this.scale;
    const sheet = this.image.parentElement!;
    sheet.style.width = `${this.town.width * this.scale}px`;
    sheet.style.height = `${height}px`;
    this.canvas.width = this.town.width * this.scale;
    this.canvas.height = height;
    this.wornCount = -1;
    if (this.town.width * this.scale > this.scroller.clientWidth + 2)
      this.scroller.scrollLeft = 250 * this.scale;
  }

  draw(scene: Scene, chosen: string | null): void {
    const chosenSpot = chosen ? scene.spot(chosen) : null;
    if (chosenSpot && this.tracking) {
      if (chosenSpot.page !== this.page)
        this.open(chosenSpot.page, chosenSpot.y);
      const wanted =
        chosenSpot.y * this.scale - this.scroller.clientHeight * 0.45;
      const off = wanted - this.scroller.scrollTop;
      if (Math.abs(off) > this.scroller.clientHeight * 0.16)
        this.scroller.scrollTop += off * 0.06;
    }
    const recent = recentWords(scene);
    // The reader's own cursor is already on screen, so only their words are drawn.
    const visitor = { name: "you", color: "#3d3833" };
    for (const person of [...scene.people, visitor]) {
      const spot = scene.spot(person.name);
      if (spot?.page !== this.page) {
        this.elements.get(person.name)?.root.remove();
        this.elements.delete(person.name);
        continue;
      }
      const element =
        this.elements.get(person.name) ?? this.add(person.name, person.color);
      element.root.style.transform = `translate(${spot.x * this.scale}px, ${spot.y * this.scale}px)`;
      element.root.classList.toggle("chosen", person.name === chosen);
      const { said, thought, waved } = recent.get(person.name) ?? {};
      setText(element.bubble, said ?? "");
      setText(
        element.thought,
        this.showThoughts && !said && person.name === chosen
          ? (thought ?? "")
          : "",
      );
      element.root.classList.toggle("waving", waved === true);
    }
    this.drawMarks(scene);
  }

  private add(name: string, color: string): CursorElement {
    const root = document.createElement("button");
    root.type = "button";
    root.className = name === "you" ? "cursor mine" : "cursor";
    root.style.setProperty("--color", color);
    root.innerHTML = cursorSvg(color);
    const label = document.createElement("span");
    label.className = "name";
    label.textContent = name;
    const bubble = document.createElement("span");
    bubble.className = "bubble";
    const thought = document.createElement("span");
    thought.className = "thought";
    root.append(label, bubble, thought);
    root.addEventListener("click", () => this.onPickPerson(name));
    this.cursors.append(root);
    const element = { root, bubble, thought };
    this.elements.set(name, element);
    return element;
  }

  /** Links people have taken glow in their colors; text someone selected is tinted. */
  private drawMarks(scene: Scene): void {
    const events = scene.events();
    if (events.length === this.wornCount) return;
    this.wornCount = events.length;
    const context = this.canvas.getContext("2d")!;
    context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const layout = this.town.pages[this.page];
    const colors = new Map(
      scene.people.map((person) => [person.name, person.color]),
    );
    const worn = new Map<string, string[]>();
    const lastLink = new Map<string, string>();
    for (const event of events) {
      if (event.type === "decide" && event.decision.do === "link")
        lastLink.set(event.who, event.decision.target);
      if (event.type === "depart" && event.page === this.page && event.to) {
        if (lastLink.get(event.who) !== this.town.pages[event.to].title)
          continue;
        worn.set(event.to, [
          ...(worn.get(event.to) ?? []),
          colors.get(event.who)!,
        ]);
      }
      if (
        event.type === "select" &&
        event.page === this.page &&
        scene.now - event.t < HIGHLIGHT_MS
      ) {
        const block = layout.blocks[event.block];
        context.globalAlpha = 0.22;
        context.fillStyle = colors.get(event.who)!;
        const lines = Math.min(2, Math.max(1, Math.round(block.h / 26)));
        context.fillRect(
          block.x * this.scale,
          block.y * this.scale,
          block.w * 0.8 * this.scale,
          lines * 26 * this.scale,
        );
      }
    }
    for (const [to, takers] of worn) {
      const link = layout.links.find((candidate) => candidate.to === to);
      if (!link) continue;
      const strength = Math.min(1, 0.3 + takers.length * 0.14);
      const sweep = context.createLinearGradient(
        link.x * this.scale,
        0,
        (link.x + link.w) * this.scale,
        0,
      );
      const last = takers.slice(-4);
      last.forEach((color, index) =>
        sweep.addColorStop(
          last.length === 1 ? 0 : index / (last.length - 1),
          color,
        ),
      );
      context.save();
      context.globalAlpha = strength;
      context.filter = "blur(4px)";
      context.fillStyle = sweep;
      context.fillRect(
        (link.x - 3) * this.scale,
        (link.y + link.h * 0.35) * this.scale,
        (link.w + 6) * this.scale,
        link.h * 0.75 * this.scale,
      );
      context.restore();
    }
    context.globalAlpha = 1;
  }
}

interface Words {
  said?: string;
  thought?: string;
  waved?: boolean;
}

function recentWords(scene: Scene): Map<string, Words> {
  const words = new Map<string, Words>();
  const events = scene.events();
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (scene.now - event.t > 30_000) break;
    const known = words.get(event.who) ?? {};
    if (event.type === "say" && scene.now - event.t < SPEECH_MS)
      known.said ??= event.text;
    if (event.type === "wave" && scene.now - event.t < WAVE_MS)
      known.waved = true;
    if (event.type === "decide" && event.decision.thought)
      known.thought ??= event.decision.thought;
    words.set(event.who, known);
  }
  return words;
}

function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}
