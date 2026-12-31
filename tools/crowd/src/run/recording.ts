// ABOUTME: Plays a crowd's journal back: where everyone was and what had happened at any moment.
// ABOUTME: Used by the viewer, and to send a recorded crowd through real browsers again.

import type { TimedEvent } from "../people/crowd.ts";
import type { JournalData, Track } from "./journal.ts";

export interface Spot {
  page: string;
  x: number;
  y: number;
}

const TENTH = 100;

export class Recording {
  readonly people: JournalData["people"];
  readonly length: number;
  now = 0;
  private readonly tracks = new Map<string, Track[]>();
  private readonly departures = new Map<string, number[]>();
  private readonly happened: TimedEvent[] = [];

  constructor(private journal: JournalData) {
    this.people = journal.people;
    this.length = journal.seconds * 1000;
    for (const track of journal.tracks) {
      if (track.points.length === 0) continue;
      const known = this.tracks.get(track.who) ?? [];
      known.push(track);
      this.tracks.set(track.who, known);
    }
    for (const event of journal.events) {
      if (event.type !== "depart") continue;
      const known = this.departures.get(event.who) ?? [];
      known.push(event.t);
      this.departures.set(event.who, known);
    }
  }

  get all(): readonly TimedEvent[] {
    return this.journal.events;
  }

  advance(elapsed: number): void {
    this.seek(Math.min(this.length, this.now + elapsed));
  }

  seek(now: number): void {
    if (now < this.now) this.happened.length = 0;
    this.now = now;
    const { events } = this.journal;
    while (
      this.happened.length < events.length &&
      events[this.happened.length].t <= now
    ) {
      this.happened.push(events[this.happened.length]);
    }
  }

  events(): readonly TimedEvent[] {
    return this.happened;
  }

  spot(name: string): Spot | null {
    const at = this.now / TENTH;
    const track = this.tracks
      .get(name)
      ?.findLast(({ points }) => points[0] <= at);
    if (!track) return null;
    const arrived = track.points[0] * TENTH;
    const left = this.departures.get(name)?.find((time) => time >= arrived);
    if (left !== undefined && left < this.now) return null;
    const { points } = track;
    let low = 0;
    let high = points.length / 3 - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (points[middle * 3] <= at) low = middle;
      else high = middle - 1;
    }
    const [t0, x0, y0] = points.slice(low * 3, low * 3 + 3);
    const [t1, x1, y1] = points.slice(low * 3 + 3, low * 3 + 6);
    if (t1 === undefined) return { page: track.page, x: x0, y: y0 };
    const share = (at - t0) / (t1 - t0);
    return {
      page: track.page,
      x: x0 + (x1 - x0) * share,
      y: y0 + (y1 - y0) * share,
    };
  }
}
