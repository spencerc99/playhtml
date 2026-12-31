// ABOUTME: Everything that happened in a crowd, small enough to replay in a page or attach to a bug.
// ABOUTME: Holds events, sampled cursor paths, and the settings that would start the same crowd again.

import type { Crowd, TimedEvent } from "../people/crowd.ts";

/** One stretch on one page: flat triples of [tenths of a second, x, y]. */
export interface Track {
  who: string;
  page: string;
  points: number[];
}

/** Something a real browser showed that didn't match the crowd. */
export interface Finding {
  t: number;
  window: string;
  page: string;
  check: string;
  detail: string;
  picture?: string;
}

export interface JournalData {
  seed: string;
  mind: string;
  people: Array<{ name: string; color: string; bio: string }>;
  seconds: number;
  events: TimedEvent[];
  tracks: Track[];
  findings: Finding[];
}

const SAMPLE_MS = 100;

export class Journal {
  readonly events: TimedEvent[] = [];
  readonly findings: Finding[] = [];
  private readonly tracks: Track[] = [];
  private readonly open = new Map<string, Track>();
  private sampledAt = -Infinity;

  constructor(
    private seed: string,
    private mind: string,
  ) {}

  note(event: TimedEvent): void {
    this.events.push(event);
    if (event.type === "depart") this.open.delete(event.who);
  }

  /** Call after every tick; keeps a point only when someone has moved. */
  sample(crowd: Crowd): void {
    if (crowd.now - this.sampledAt < SAMPLE_MS) return;
    this.sampledAt = crowd.now;
    const at = Math.round(crowd.now / SAMPLE_MS);
    for (const person of crowd.people) {
      if (person.page === null) continue;
      const { name } = person.persona;
      let track = this.open.get(name);
      if (!track || track.page !== person.page) {
        track = { who: name, page: person.page, points: [] };
        this.tracks.push(track);
        this.open.set(name, track);
      }
      const { points } = track;
      const x = Math.round(person.body.x);
      const y = Math.round(person.body.pageY);
      if (points.at(-2) === x && points.at(-1) === y) continue;
      // Hold the last spot until just before they moved again.
      if (points.length > 0 && at - points.at(-3)! > 1)
        points.push(at - 1, points.at(-2)!, points.at(-1)!);
      points.push(at, x, y);
    }
  }

  data(crowd: Crowd): JournalData {
    return {
      seed: this.seed,
      mind: this.mind,
      people: crowd.people.map(({ persona }) => ({
        name: persona.name,
        color: persona.color,
        bio: persona.bio,
      })),
      seconds: Math.round(crowd.now / 1000),
      events: this.events,
      tracks: this.tracks,
      findings: this.findings,
    };
  }
}
