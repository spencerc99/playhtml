// ABOUTME: All the pages side by side, top to bottom, with everyone on them.
// ABOUTME: Shows who is where at a glance; clicking takes you to a page or a person.

import type { Town } from "../src/town/town.ts";
import type { Spot } from "../src/run/recording.ts";
import type { Scene } from "./scene.ts";

const GAP = 0.14;
const LABEL_HEIGHT = 18;
const TRIP_MS = 1_400;
const POINTER = new Path2D(
  "M12 24.4219v-16.015l11.591 11.619h-6.781l-.411.124z M21.0845 25.0962l-3.605 1.535-4.682-11.089 3.686-1.553z",
);

interface Trip {
  color: string;
  from: Spot;
  to: Spot;
  startedAt: number;
}

export class PageMap {
  private readonly context: CanvasRenderingContext2D;
  private readonly images = new Map<string, HTMLImageElement>();
  private readonly slugs: string[];
  private readonly lastSpots = new Map<string, Spot>();
  private trips: Trip[] = [];
  private pageWidth = 0;
  private scale = 0;
  private height = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private town: Town,
    private onPick: (page: string, person: string | null) => void,
  ) {
    this.context = canvas.getContext("2d")!;
    this.slugs = Object.keys(town.pages);
    for (const slug of this.slugs) {
      const image = new Image();
      image.src = `pages/small/${slug}.jpg`;
      this.images.set(slug, image);
    }
    new ResizeObserver(() => this.fit()).observe(canvas.parentElement!);
    this.fit();
  }

  reset(): void {
    this.lastSpots.clear();
    this.trips = [];
  }

  private fit(): void {
    const room = this.canvas.parentElement!;
    const ratio = devicePixelRatio || 1;
    this.height = room.clientHeight;
    // On a narrow screen pages keep a readable size and the row scrolls sideways.
    const width = Math.max(room.clientWidth, this.slugs.length * 46);
    this.pageWidth =
      width / (this.slugs.length + (this.slugs.length - 1) * GAP);
    this.scale = this.pageWidth / this.town.width;
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  private left(slug: string): number {
    return this.slugs.indexOf(slug) * this.pageWidth * (1 + GAP);
  }

  private place(spot: Spot): { x: number; y: number } {
    return {
      x: this.left(spot.page) + spot.x * this.scale,
      y:
        LABEL_HEIGHT +
        Math.min(spot.y * this.scale, this.height - LABEL_HEIGHT - 8),
    };
  }

  draw(
    scene: Scene,
    current: string,
    chosen: string | null,
    now: number,
  ): void {
    const { context, pageWidth, height } = this;
    context.clearRect(0, 0, this.canvas.width, height);
    context.font = "11px 'Atkinson Hyperlegible', sans-serif";
    for (const slug of this.slugs) {
      const x = this.left(slug);
      const here = slug === current;
      context.save();
      context.beginPath();
      context.rect(x, LABEL_HEIGHT, pageWidth, height - LABEL_HEIGHT);
      context.clip();
      context.fillStyle = "#fff";
      context.fillRect(x, LABEL_HEIGHT, pageWidth, height);
      const image = this.images.get(slug)!;
      if (image.complete && image.naturalWidth) {
        context.globalAlpha = here ? 0.8 : 0.42;
        context.drawImage(
          image,
          x,
          LABEL_HEIGHT,
          pageWidth,
          (image.naturalHeight / image.naturalWidth) * pageWidth,
        );
      }
      context.restore();
      context.fillStyle = here ? "#3d3833" : "#7a736a";
      context.fillText(
        clip(context, this.town.pages[slug].title, pageWidth),
        x,
        11,
      );
      if (here) {
        context.strokeStyle = "#3d3833";
        context.lineWidth = 1.5;
        context.strokeRect(
          x + 0.75,
          LABEL_HEIGHT + 0.75,
          pageWidth - 1.5,
          height - LABEL_HEIGHT - 1.5,
        );
      }
    }
    for (const person of scene.people) {
      const spot = scene.spot(person.name);
      if (!spot) continue;
      const last = this.lastSpots.get(person.name);
      if (last && last.page !== spot.page)
        this.trips.push({
          color: person.color,
          from: last,
          to: spot,
          startedAt: now,
        });
      this.lastSpots.set(person.name, spot);
      const { x, y } = this.place(spot);
      this.pointer(x, y, person.color, person.name === chosen);
    }
    this.trips = this.trips.filter((trip) => now - trip.startedAt < TRIP_MS);
    for (const trip of this.trips)
      this.drawTrip(trip, (now - trip.startedAt) / TRIP_MS);
  }

  private pointer(x: number, y: number, color: string, chosen: boolean): void {
    const { context } = this;
    if (chosen) {
      context.beginPath();
      context.arc(x + 3, y + 5, 11, 0, Math.PI * 2);
      context.strokeStyle = color;
      context.lineWidth = 2;
      context.stroke();
    }
    context.save();
    context.translate(x, y);
    context.scale(0.62, 0.62);
    context.translate(-12, -8.4);
    context.lineWidth = 3;
    context.strokeStyle = "#fff";
    context.stroke(POINTER);
    context.fillStyle = color;
    context.fill(POINTER);
    context.restore();
  }

  private drawTrip(trip: Trip, progress: number): void {
    const { context } = this;
    const from = this.place(trip.from);
    const to = this.place(trip.to);
    const lift = Math.min(70, Math.abs(to.x - from.x) * 0.25 + 12);
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.quadraticCurveTo(
      (from.x + to.x) / 2,
      Math.max(4, Math.min(from.y, to.y) - lift),
      to.x,
      to.y,
    );
    context.globalAlpha = 1 - progress;
    context.strokeStyle = trip.color;
    context.lineWidth = 2;
    context.stroke();
    context.globalAlpha = 1;
  }

  pick(clientX: number, clientY: number, scene: Scene): void {
    const box = this.canvas.getBoundingClientRect();
    const x = clientX - box.x;
    const y = clientY - box.y;
    const index = Math.floor(x / (this.pageWidth * (1 + GAP)));
    const slug =
      this.slugs[Math.min(this.slugs.length - 1, Math.max(0, index))];
    const nearest = scene.people
      .map((person) => ({ name: person.name, spot: scene.spot(person.name) }))
      .filter((person) => person.spot !== null)
      .map(({ name, spot }) => {
        const at = this.place(spot!);
        return { name, distance: Math.hypot(at.x + 3 - x, at.y + 5 - y) };
      })
      .sort((a, b) => a.distance - b.distance)[0];
    this.onPick(slug, nearest && nearest.distance < 12 ? nearest.name : null);
  }
}

function clip(
  context: CanvasRenderingContext2D,
  text: string,
  width: number,
): string {
  if (context.measureText(text).width <= width) return text;
  let kept = text;
  while (kept.length > 1 && context.measureText(`${kept}…`).width > width)
    kept = kept.slice(0, -1);
  return `${kept}…`;
}
