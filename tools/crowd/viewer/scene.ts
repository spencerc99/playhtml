// ABOUTME: What the viewer needs to know about a crowd at one moment, recorded or running right now.
// ABOUTME: Both kinds answer the same questions, so the rest of the page never asks which it is.

import type { TimedEvent } from "../src/people/crowd.ts";
import { Crowd } from "../src/people/crowd.ts";
import { castOf, type Persona } from "../src/people/personas.ts";
import { createRandom } from "../src/people/random.ts";
import { ScriptedMind } from "../src/people/script.ts";
import type { Mind } from "../src/people/mind.ts";
import type { Spot } from "../src/run/recording.ts";
import type { Town } from "../src/town/town.ts";

export interface PersonCard {
  name: string;
  color: string;
  bio: string;
}

export interface Scene {
  readonly people: PersonCard[];
  /** Milliseconds since the crowd began. */
  readonly now: number;
  /** Null for a crowd that has no end. */
  readonly length: number | null;
  advance(elapsed: number): void;
  spot(name: string): Spot | null;
  /** Everything that has happened so far, oldest first. */
  events(): readonly TimedEvent[];
}

export interface LiveSettings {
  people: number;
  /** 1 is how the cast was written; 0 is silent, 2 is twice as talkative. */
  talkative: number;
  restless: number;
}

export class LiveScene implements Scene {
  readonly people: PersonCard[];
  readonly length = null;
  readonly crowd: Crowd;
  private readonly happened: TimedEvent[] = [];
  private readonly written: Persona[];
  private leftover = 0;

  constructor(town: Town, settings: LiveSettings, mind?: Mind) {
    const seed = String(Math.random());
    const random = createRandom(seed);
    this.written = castOf(settings.people);
    const cast = this.written.map((persona) => ({ ...persona }));
    const slugs = ["Octopus", "Dream", "Moon", "Bioluminescence"];
    this.crowd = new Crowd({
      town,
      random,
      personas: cast,
      mindFor: (persona) =>
        mind ?? new ScriptedMind(random.fork(`mind-${persona.name}`)),
      startPage: (_, index) => slugs[index % slugs.length],
      arrivalSeconds: 8,
      onEvent: (event) => this.happened.push(event),
    });
    this.people = cast;
    this.temper(settings);
  }

  get now(): number {
    return this.crowd.now;
  }

  temper({ talkative, restless }: LiveSettings): void {
    this.crowd.people.forEach(({ persona }, index) => {
      persona.warmth = Math.min(1, this.written[index].warmth * talkative);
      persona.curiosity = Math.min(1, this.written[index].curiosity * restless);
    });
  }

  advance(elapsed: number): void {
    // Small steps keep hands and thoughts in order when playing fast.
    this.leftover += elapsed;
    while (this.leftover >= 40) {
      this.crowd.tick(this.crowd.now + 40);
      this.leftover -= 40;
    }
  }

  events(): readonly TimedEvent[] {
    return this.happened;
  }

  spot(name: string): Spot | null {
    if (name === "you") return this.crowd.outsiders.get("you") ?? null;
    const person = this.crowd.personNamed(name);
    if (!person || person.page === null) return null;
    return { page: person.page, x: person.body.x, y: person.body.pageY };
  }

  visit(spot: Spot | null): void {
    if (spot) this.crowd.outsiders.set("you", { name: "you", ...spot });
    else this.crowd.outsiders.delete("you");
  }

  say(page: string, text: string): void {
    this.happened.push({ type: "say", who: "you", page, text, t: this.now });
    this.crowd.hear(page, "you", text);
  }
}
