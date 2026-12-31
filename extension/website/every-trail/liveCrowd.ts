// ABOUTME: Simulates a crowd of people browsing right now, for trying live trails at scale.
// ABOUTME: Their points arrive in batches, as the live stream sends them.

import type { TrailState } from "@movement/types";
import { RISO_COLORS } from "@movement/utils/eventUtils";
import { seeded, walk } from "./makeTrails";

export const BATCH_MS = 1000;
const SAMPLES_PER_BATCH = 12;

interface Person {
  color: string;
  path: { x: number; y: number }[];
  /** Points already sent. */
  sent: number;
  startedAt: number;
  id: string;
}

/** Keeps `size` people moving. Whoever stops is replaced by someone new. */
export class LiveCrowd {
  private random: () => number;
  private people: Person[] = [];
  private states = new Map<string, TrailState>();
  private arrivals = 0;

  constructor(
    private readonly width: number,
    private readonly height: number,
    seed = 11,
  ) {
    this.random = seeded(seed);
  }

  /** The next batch of points: everyone's trail so far. */
  advance(size: number, now: number): TrailState[] {
    this.people = this.people.filter(
      (person) => person.sent < person.path.length,
    );
    while (this.people.length < size) this.people.push(this.arrive(now));
    for (const person of this.people.slice(0, size)) {
      person.sent = Math.min(
        person.path.length,
        person.sent + SAMPLES_PER_BATCH,
      );
      this.states.set(person.id, this.stateOf(person, now));
    }
    return [...this.states.values()];
  }

  /** Trails that are ink on the page no longer need their points. */
  forget(ids: string[]): void {
    for (const id of ids) this.states.delete(id);
  }

  private arrive(now: number): Person {
    const { points } = walk(this.random, this.width, this.height);
    return {
      id: `live-${this.arrivals++}`,
      color: RISO_COLORS[Math.floor(this.random() * RISO_COLORS.length)],
      path: points,
      sent: 1,
      startedAt: now,
    };
  }

  private stateOf(person: Person, now: number): TrailState {
    const { id, color, startedAt } = person;
    const points = person.path.slice(0, person.sent);
    const durationMs = Math.max(1, now - startedAt);
    return {
      trail: {
        id,
        pid: id,
        color,
        opacity: 1,
        points: points.map(({ x, y }, i) => ({
          x,
          y,
          ts: startedAt + (i / points.length) * durationMs,
        })),
        startTime: startedAt,
        endTime: now,
        clicks: [],
      },
      startOffsetMs: 0,
      durationMs,
      variedPoints: points,
      clicksWithProgress: [],
    };
  }
}
