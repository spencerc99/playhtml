// ABOUTME: Compares what a real browser drew with what the crowd is doing, and writes down differences.
// ABOUTME: Each difference has to last a while first, so ordinary network delay is not reported.

import type { Crowd, Person, TimedEvent } from "../people/crowd.ts";
import type { Finding, Journal } from "../run/journal.ts";
import type { Eyes, Sight } from "./window.ts";

/** Someone new to a page, or a window that just loaded, gets this long to settle. */
const SETTLE_MS = 6_000;
/** The extension hides a cursor that has sent nothing for 30 seconds. */
const STILL_LIMIT_MS = 25_000;
const RESTING_MS = 1_500;
const MISPLACED_PX = 24;
const CHAT_LIMIT_MS = 4_000;
const FOLLOW_LIMIT_MS = 20_000;

/** How long each difference must last before it counts. */
const PATIENCE_MS: Record<string, number> = {
  "missing person": 4_000,
  ghost: 6_000,
  "wrong place": 4_000,
  "drawn twice": 3_000,
  "wrong count": 8_000,
};

export interface WitnessOptions {
  crowd: Crowd;
  journal: Journal;
  window: Eyes;
  /** The person this window belongs to, if it isn't only watching. */
  person?: Person;
  /** Browsers nobody in the crowd owns; the extension still counts them. */
  watchers?(): Eyes[];
  takePicture?(name: string): Promise<string>;
}

export class Witness {
  private readonly since = new Map<string, number>();
  private readonly reported = new Set<string>();
  private readonly lastMoved = new Map<
    Person,
    { x: number; y: number; at: number }
  >();
  private readonly awaited: Array<{
    kind: "chat" | "follow";
    detail: string;
    why: string;
    until: number;
    page: string;
  }> = [];
  private slug = "";
  private loadedAt = 0;
  private errorsSeen = 0;
  looks = 0;
  /** Distance between where resting people are and where they're drawn. */
  readonly offsets: number[] = [];

  constructor(private options: WitnessOptions) {}

  get name(): string {
    return this.options.window.name;
  }

  tell(event: TimedEvent): void {
    const { crowd, person, window } = this.options;
    const now = crowd.now;
    if (
      event.type === "say" &&
      event.page === window.slug &&
      now - this.loadedAt > SETTLE_MS &&
      event.who !== person?.persona.name
    ) {
      const speaker = crowd.personNamed(event.who);
      const why =
        speaker && !this.hasCursor(speaker, now)
          ? `, and ${event.who}'s cursor wasn't showing`
          : "";
      this.awaited.push({
        kind: "chat",
        detail: event.text,
        why,
        until: now + CHAT_LIMIT_MS,
        page: event.page,
      });
    }
    if (
      event.type === "depart" &&
      event.to &&
      person?.following === event.who &&
      person.page === event.page
    ) {
      this.awaited.push({
        kind: "follow",
        detail: event.to,
        why: "",
        until: now + FOLLOW_LIMIT_MS,
        page: event.page,
      });
    }
  }

  /** Remembers who is moving. Call often. */
  track(): void {
    const { crowd } = this.options;
    for (const person of crowd.people) {
      const last = this.lastMoved.get(person);
      const x = person.body.x;
      const y = person.body.pageY;
      if (!last || last.x !== x || last.y !== y)
        this.lastMoved.set(person, { x, y, at: crowd.now });
    }
  }

  async look(): Promise<void> {
    const { crowd, window, person: me } = this.options;
    if (!window.slug) return;
    let sight: Sight;
    try {
      sight = await window.look();
    } catch {
      return;
    }
    const now = crowd.now;
    if (sight.slug !== this.slug) {
      this.slug = sight.slug;
      this.loadedAt = now;
      this.since.clear();
    }
    await this.checkAwaited(sight, now);
    await this.checkErrors(now);
    if (now - this.loadedAt < SETTLE_MS) return;
    this.looks += 1;

    const standing = new Set<string>();
    const report = (check: string, who: string, detail: string) => {
      standing.add(`${check}|${who}`);
      return this.differs(check, who, detail, sight.slug, now);
    };
    const here = crowd.peopleOn(sight.slug).filter((person) => person !== me);
    for (const person of here) {
      const moved = this.lastMoved.get(person);
      if (
        !moved ||
        now - person.arrivedAt < SETTLE_MS ||
        !this.hasCursor(person, now)
      )
        continue;
      const drawn = sight.cursors.filter((cursor) =>
        sameColor(cursor.color, person.persona.color),
      );
      const { name } = person.persona;
      if (drawn.length === 0)
        await report("missing person", name, `${name} is here but not drawn`);
      if (drawn.length > 1)
        await report(
          "drawn twice",
          name,
          `${name} is drawn ${drawn.length} times`,
        );
      if (drawn.length === 1 && now - moved.at > RESTING_MS) {
        const off = Math.round(
          Math.hypot(drawn[0].x - moved.x, drawn[0].y - moved.y),
        );
        this.offsets.push(off);
        if (off > MISPLACED_PX)
          await report(
            "wrong place",
            name,
            `${name} is drawn ${off}px from where they are`,
          );
      }
    }
    for (const cursor of sight.cursors) {
      const person = crowd.people.find((candidate) =>
        sameColor(cursor.color, candidate.persona.color),
      );
      if (person && person !== me && person.page !== sight.slug) {
        await report(
          "ghost",
          person.persona.name,
          `${person.persona.name} left but is still drawn`,
        );
      }
    }
    const count = /(\d+) here/.exec(sight.words);
    const watching = (this.options.watchers?.() ?? []).filter(
      (watcher) => watcher !== window && watcher.slug === sight.slug,
    );
    const visiting = [...crowd.outsiders.values()].filter(
      (other) => other.page === sight.slug,
    );
    // The extension counts the person looking, too.
    const expected = here.length + watching.length + visiting.length + 1;
    if (count && Number(count[1]) !== expected) {
      await report(
        "wrong count",
        "everyone",
        `the count says ${count[1]} here, and there are ${expected}`,
      );
    }
    for (const key of this.since.keys())
      if (!standing.has(key)) this.since.delete(key);
  }

  /** Nobody has a cursor until they move on a page, or once they've been still too long. */
  private hasCursor(person: Person, now: number): boolean {
    const moved = this.lastMoved.get(person);
    return (
      moved !== undefined &&
      moved.at > person.arrivedAt &&
      now - moved.at < STILL_LIMIT_MS
    );
  }

  private async differs(
    check: string,
    who: string,
    detail: string,
    page: string,
    now: number,
  ): Promise<void> {
    const key = `${check}|${who}`;
    const since = this.since.get(key) ?? now;
    this.since.set(key, since);
    if (now - since < PATIENCE_MS[check]) return;
    await this.write(check, detail, page, now, `${key}|${page}|${since}`);
  }

  private async checkAwaited(sight: Sight, now: number): Promise<void> {
    for (let index = this.awaited.length - 1; index >= 0; index--) {
      const awaited = this.awaited[index];
      const done =
        awaited.kind === "chat"
          ? sight.words.includes(awaited.detail) || sight.slug !== awaited.page
          : sight.slug === awaited.detail;
      if (done) this.awaited.splice(index, 1);
      else if (now > awaited.until) {
        this.awaited.splice(index, 1);
        const detail =
          awaited.kind === "chat"
            ? `"${awaited.detail}" never showed up${awaited.why}`
            : `was following someone to ${awaited.detail} but is on ${sight.slug || "no page"}`;
        await this.write(
          awaited.kind === "chat" ? "lost message" : "lost follow",
          detail,
          awaited.page,
          now,
          `${awaited.detail}|${now}`,
        );
      }
    }
  }

  private async checkErrors(now: number): Promise<void> {
    const { errors, slug } = this.options.window;
    while (this.errorsSeen < errors.length) {
      const error = errors[this.errorsSeen++];
      await this.write("error", error, slug ?? "", now, error);
    }
  }

  private async write(
    check: string,
    detail: string,
    page: string,
    now: number,
    key: string,
  ): Promise<void> {
    if (this.reported.has(key)) return;
    this.reported.add(key);
    const finding: Finding = {
      t: now,
      window: this.options.window.name,
      page,
      check,
      detail,
    };
    this.options.journal.findings.push(finding);
    if (this.options.takePicture)
      finding.picture = await this.options.takePicture(
        `${Math.round(now / 1000)}-${check.replace(/ /g, "-")}`,
      );
  }
}

function sameColor(drawn: string, wanted: string): boolean {
  return drawn.trim().toLowerCase() === wanted.toLowerCase();
}
