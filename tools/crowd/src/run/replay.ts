// ABOUTME: Sends a recorded crowd through the live rooms again, in place of people who decide anew.
// ABOUTME: Lets one good evening be filmed, or checked in another browser, as often as you like.

import type { Crowd, TimedEvent } from "../people/crowd.ts";
import type { JournalData } from "./journal.ts";
import { Recording } from "./recording.ts";

export class Replay {
  private readonly recording: Recording;
  private told = 0;

  constructor(
    journal: JournalData,
    private crowd: Crowd,
    private tell: (event: TimedEvent) => void,
    /** Milliseconds into the recording to begin. */
    private from: number,
  ) {
    this.recording = new Recording(journal);
  }

  /** Stands in for the crowd's own tick. */
  tick(now: number): void {
    const { crowd, recording } = this;
    crowd.now = now;
    recording.seek(this.from + now);
    const events = recording.events();
    while (this.told < events.length) this.pass(events[this.told++]);
    for (const person of crowd.people) {
      const spot = recording.spot(person.persona.name);
      if (spot) person.body.put(spot.x, spot.y);
    }
  }

  private pass(event: TimedEvent): void {
    const { crowd } = this;
    const person = crowd.personNamed(event.who);
    if (!person) return;
    const past = event.t < this.from;
    if (event.type === "arrive") {
      person.page = event.page;
      person.arrivedAt = crowd.now;
    }
    if (event.type === "depart") {
      const link = crowd.town.pages[event.page].links.find(
        (candidate) => candidate.to === event.to,
      );
      if (link) crowd.onLinkClick?.(person, link);
      person.page = null;
    }
    if (event.type === "follow") person.following = event.target;
    if (event.type === "unfollow") person.following = null;
    // Things said before the replay began were heard by nobody now watching.
    if (
      past &&
      (event.type === "say" || event.type === "wave" || event.type === "select")
    )
      return;
    this.tell({ ...event, t: crowd.now });
  }
}
