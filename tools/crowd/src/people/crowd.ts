// ABOUTME: Runs a crowd: who is on which page, what each person is doing, and what they notice.
// ABOUTME: Has no network or browser in it, so the same people run in tests, on a server, or in a page.

import {
  firstLinks,
  type PageLink,
  type TextBlock,
  type Town,
  type TownPage,
} from "../town/town.ts";
import { Body } from "./body.ts";
import {
  READ_ON,
  type Cue,
  type Decision,
  type Line,
  type Mind,
  type Neighbor,
  type Situation,
} from "./mind.ts";
import type { Persona } from "./personas.ts";
import type { SeededRandom } from "./random.ts";

/** How someone came to a page. */
export type Arrival =
  | "opened"
  | "link"
  | "back"
  | "search"
  | "visit"
  | "followed";

export type CrowdEvent =
  | { type: "arrive"; who: string; page: string; how: Arrival }
  | { type: "depart"; who: string; page: string; to: string | null }
  | { type: "say"; who: string; page: string; text: string }
  | { type: "wave"; who: string; page: string; at: string; gesture: Gesture }
  | { type: "follow"; who: string; page: string; target: string }
  | { type: "unfollow"; who: string; page: string; target: string }
  | { type: "select"; who: string; page: string; block: number }
  | {
      type: "decide";
      who: string;
      page: string;
      cue: Cue;
      decision: Decision;
      mind: string;
    };

export type TimedEvent = CrowdEvent & { t: number };

export const GESTURES = [
  "wave",
  "dance",
  "spin",
  "sparkle",
  "sleepy",
  "note",
] as const;
export type Gesture = (typeof GESTURES)[number];

/** Someone the crowd can see but does not run: you, or a person in another process. */
export interface Outsider {
  name: string;
  page: string;
  x: number;
  y: number;
}

type Step = (now: number) => number | void;

export interface Person {
  readonly id: string;
  readonly persona: Persona;
  readonly mind: Mind;
  readonly body: Body;
  /** Null while a page loads or while they are away. */
  page: string | null;
  following: string | null;
  /**
   * Set for a person whose browser runs the real extension. Following then
   * carries them between pages, and the crowd waits to be told where they are.
   */
  browserDriven: boolean;
  arrivedAt: number;
  paragraphsRead: number;
  lastThought: string;
  history: string[];
  memory: string[];
  closeness: Map<string, number>;
  steps: Step[];
  waitUntil: number;
  cue: { cue: Cue; at: number } | null;
  thinking: boolean;
  answer: { decision: Decision; page: string } | null;
  readingBlock: number;
  returnAt: number;
  spokeAt: number;
  noticedAt: number;
  random: SeededRandom;
}

export interface CrowdOptions {
  town: Town;
  random: SeededRandom;
  personas: Persona[];
  mindFor(persona: Persona, index: number): Mind;
  onEvent?(event: TimedEvent): void;
  /** Where people open their first page. Defaults to pages they like. */
  startPage?(persona: Persona, index: number): string;
  /** How many seconds first arrivals are spread over. */
  arrivalSeconds?: number;
  windowWidth?: number;
}

/** The extension offers to follow someone inside this distance. */
const FOLLOW_REACH_PX = 250;
/** The extension's own countdown before a follower is taken along. */
const FOLLOW_TRAVEL_MS = 3_000;
const MEMORY_LINES = 7;
const CHAT_LINES = 8;
const READING_WORDS_PER_MS = 0.0042;
const SPEAK_GAP_MS = 7_000;

function readable(page: TownPage): number[] {
  return page.blocks.flatMap((block, index) =>
    block.kind === "text" && block.text.length > 60 ? [index] : [],
  );
}

export class Crowd {
  readonly town: Town;
  readonly people: Person[];
  readonly chats = new Map<
    string,
    Array<{ name: string; text: string; at: number }>
  >();
  readonly outsiders = new Map<string, Outsider>();
  now = 0;
  private readonly readableBlocks = new Map<string, number[]>();

  constructor(private options: CrowdOptions) {
    this.town = options.town;
    for (const page of Object.values(options.town.pages)) {
      this.readableBlocks.set(page.slug, readable(page));
    }
    const spread = (options.arrivalSeconds ?? 20) * 1000;
    this.people = options.personas.map((persona, index) => {
      const random = options.random.fork(`person-${persona.name}`);
      return {
        id: `crowd-${persona.name.toLowerCase()}`,
        persona,
        mind: options.mindFor(persona, index),
        body: new Body({
          random,
          tempo: persona.tempo,
          habit: persona.habit,
          windowWidth: options.windowWidth ?? options.town.width,
          windowHeight: options.town.viewportHeight,
        }),
        page: null,
        following: null,
        browserDriven: false,
        arrivedAt: 0,
        paragraphsRead: 0,
        lastThought: "",
        history: [],
        memory: [],
        closeness: new Map(),
        steps: [],
        waitUntil: 0,
        cue: null,
        thinking: false,
        answer: null,
        readingBlock: 0,
        returnAt: spread > 0 ? random.float(0, spread) : 0,
        spokeAt: -Infinity,
        noticedAt: -Infinity,
        random,
      };
    });
  }

  personNamed(name: string): Person | undefined {
    const wanted = name.trim().toLowerCase();
    return this.people.find(
      (person) => person.persona.name.toLowerCase() === wanted,
    );
  }

  peopleOn(page: string): Person[] {
    return this.people.filter((person) => person.page === page);
  }

  /** Advances everyone to `now`, in milliseconds since the crowd began. */
  tick(now: number): void {
    const elapsed = now - this.now;
    this.now = now;
    for (const person of this.people) this.tickPerson(person);
    this.growCloser(elapsed);
  }

  // --- Things the outside world tells the crowd -----------------------------

  /** An outsider spoke on a page. */
  hear(page: string, name: string, text: string): void {
    this.remark(page, name, text);
  }

  /** Someone waved at a person in the crowd. */
  feelWave(target: string, from: string): void {
    const person = this.personNamed(target);
    if (person)
      this.nudge(person, "someone waved at me", `${from} waved at me`, 0.9);
  }

  /** Someone began following a person in the crowd. */
  feelFollowed(target: string, from: string): void {
    const person = this.personNamed(target);
    if (person)
      this.nudge(
        person,
        "someone started following me",
        `${from} started following me`,
        0.7,
      );
  }

  /** A browser-driven person's page changed. */
  place(person: Person, page: string | null, how: Arrival = "followed"): void {
    if (person.page === page) return;
    if (person.page !== null) this.depart(person, page);
    if (page !== null)
      this.arrive(person, page, how, person.following !== null);
  }

  /** A browser-driven person's follow ended without them deciding to. */
  dropFollow(person: Person): void {
    this.stopFollowing(person);
  }

  // --- One person, one moment ------------------------------------------------

  private tickPerson(person: Person): void {
    if (person.page === null) {
      if (this.now >= person.returnAt && person.returnAt >= 0)
        this.openTab(person);
      return;
    }
    person.body.tick(this.now);

    if (person.answer && !person.body.isMoving) {
      const { decision, page } = person.answer;
      person.answer = null;
      if (page === person.page) {
        person.steps = [];
        person.waitUntil = 0;
        this.act(person, decision);
      }
    }
    if (
      person.cue &&
      this.now >= person.cue.at &&
      !person.thinking &&
      !person.body.isMoving
    ) {
      const { cue } = person.cue;
      person.cue = null;
      this.think(person, cue);
    }
    if (person.following) this.keepUp(person);
    if (this.now < person.waitUntil || person.body.isBusy) return;

    const step = person.steps.shift();
    if (step) {
      person.waitUntil = this.now + (step(this.now) ?? 0);
      return;
    }
    if (person.thinking) this.readOn(person);
    else
      this.think(
        person,
        person.paragraphsRead === 0 ? "arrived" : "finished a paragraph",
      );
  }

  private openTab(person: Person): void {
    const index = this.people.indexOf(person);
    const first = person.history.length === 0 && this.options.startPage;
    const liked = person.persona.likes.filter(
      (slug) => slug in this.town.pages,
    );
    const page = first
      ? this.options.startPage!(person.persona, index)
      : person.random.pick(liked.length ? liked : Object.keys(this.town.pages));
    this.arrive(person, page, "opened");
  }

  private arrive(
    person: Person,
    page: string,
    how: Arrival,
    keepFollowing = how === "followed",
  ): void {
    person.page = page;
    person.arrivedAt = this.now;
    person.paragraphsRead = 0;
    person.readingBlock = -1;
    person.steps = [];
    person.answer = null;
    person.cue = null;
    person.waitUntil = this.now + person.random.float(400, 1600);
    person.body.land();
    person.history.push(page);
    const title = this.town.pages[page].title;
    this.remember(
      person,
      how === "followed"
        ? `followed ${person.following} to ${title}`
        : `went to ${title}`,
    );
    this.emit({ type: "arrive", who: person.persona.name, page, how });
    if (!keepFollowing) this.stopFollowing(person);
  }

  private depart(person: Person, to: string | null): void {
    const page = person.page;
    if (page === null) return;
    person.page = null;
    this.emit({ type: "depart", who: person.persona.name, page, to });
    if (to === null) return;
    for (const follower of this.people) {
      if (follower.following !== person.persona.name || follower.page !== page)
        continue;
      if (follower.browserDriven) continue;
      follower.steps = [
        () => FOLLOW_TRAVEL_MS,
        () => this.travel(follower, to, "followed"),
      ];
      follower.waitUntil = 0;
      follower.answer = null;
    }
  }

  private travel(person: Person, to: string, how: Arrival): void {
    if (person.browserDriven) {
      if (how !== "followed") this.stopFollowing(person);
      // Hold still until the browser says where they landed.
      person.steps = [() => 60_000];
      this.onBrowserTravel?.(person, to, how);
      return;
    }
    if (how !== "followed") this.stopFollowing(person);
    this.depart(person, to);
    // Page load: nobody is anywhere for a moment.
    person.returnAt = -1;
    const lands = this.now + person.random.float(500, 1500);
    this.landings.push({ person, to, how, at: lands });
  }

  private readonly landings: Array<{
    person: Person;
    to: string;
    how: Arrival;
    at: number;
  }> = [];

  private settleLandings(): void {
    for (let index = this.landings.length - 1; index >= 0; index--) {
      const landing = this.landings[index];
      if (this.now < landing.at) continue;
      this.landings.splice(index, 1);
      this.arrive(landing.person, landing.to, landing.how);
    }
  }

  // --- Noticing and deciding -------------------------------------------------

  private think(person: Person, cue: Cue): void {
    const page = person.page;
    if (page === null) return;
    const situation = this.situationOf(person, cue);
    const settle = (decision: Decision) => {
      person.thinking = false;
      person.lastThought = decision.thought;
      this.emit({
        type: "decide",
        who: person.persona.name,
        page,
        cue,
        decision,
        mind: person.mind.label,
      });
      if (person.page === page) person.answer = { decision, page };
    };
    const answer = person.mind.decide(situation);
    if (!(answer instanceof Promise)) {
      settle(answer);
      return;
    }
    person.thinking = true;
    answer.then(settle, () => settle(READ_ON));
  }

  /** Everything a person could plausibly know right now. */
  situationOf(person: Person, cue: Cue): Situation {
    const slug = person.page!;
    const page = this.town.pages[slug];
    const { body, persona } = person;
    const block =
      page.blocks[person.readingBlock] ??
      page.blocks[this.readableBlocks.get(slug)![0]];
    const links = firstLinks(page);
    const inView = links.filter(
      (link) =>
        link.y > body.scrollY - 200 &&
        link.y < body.scrollY + this.town.viewportHeight * 1.6,
    );
    const linkTitles = (inView.length > 1 ? inView : links).map(
      (link) => this.town.pages[link.to].title,
    );
    const previous = person.history.at(-2);
    const closenessTo = (other: Person) =>
      person.closeness.get(other.persona.name) ?? 0;
    return {
      persona,
      cue,
      page: {
        slug,
        title: page.title,
        secondsHere: Math.round((this.now - person.arrivedAt) / 1000),
        paragraphsRead: person.paragraphsRead,
      },
      reading: block?.text ?? "",
      links: linkTitles,
      searchable: Object.values(this.town.pages)
        .filter((candidate) => candidate.slug !== slug)
        .map((candidate) => candidate.title),
      canGoBack:
        previous && previous !== slug ? this.town.pages[previous].title : null,
      visited: [...new Set(person.history)]
        .filter((visited) => visited !== slug)
        .slice(-6)
        .map((visited) => this.town.pages[visited].title),
      people: this.neighborsOf(person),
      chat: this.recentChat(slug, person.arrivedAt),
      elsewhere: this.people
        .filter(
          (other) =>
            other !== person && other.page !== null && other.page !== slug,
        )
        .sort((a, b) => closenessTo(b) - closenessTo(a))
        .map((other) => ({
          name: other.persona.name,
          page: this.town.pages[other.page!].title,
        })),
      following: person.following,
      memory: person.memory,
    };
  }

  private neighborsOf(person: Person): Neighbor[] {
    const { body, persona } = person;
    const gap = (x: number, y: number) =>
      Math.round(Math.hypot(x - body.x, y - body.pageY));
    const crowd = this.peopleOn(person.page!)
      .filter((other) => other !== person)
      .map((other) => ({
        name: other.persona.name,
        distance: gap(other.body.x, other.body.pageY),
        doing: other.following
          ? `following ${other.following}`
          : other.body.isBusy
            ? "moving"
            : "still",
        closeness: person.closeness.get(other.persona.name) ?? 0,
        followsMe: other.following === persona.name,
      }));
    const outsiders = [...this.outsiders.values()]
      .filter((other) => other.page === person.page)
      .map((other) => ({
        name: other.name,
        distance: gap(other.x, other.y),
        doing: "here",
        closeness: person.closeness.get(other.name) ?? 0,
        followsMe: false,
      }));
    return [...crowd, ...outsiders].sort((a, b) => a.distance - b.distance);
  }

  private recentChat(page: string, since: number): Line[] {
    return (this.chats.get(page) ?? [])
      .filter((line) => line.at >= since && this.now - line.at < 90_000)
      .slice(-CHAT_LINES)
      .map((line) => ({
        name: line.name,
        text: line.text,
        ago: Math.round((this.now - line.at) / 1000),
      }));
  }

  /** Lets something interrupt a person, after a human beat, if they take notice. */
  private nudge(
    person: Person,
    cue: Cue,
    memory: string,
    chance: number,
  ): void {
    if (person.page === null) return;
    this.remember(person, memory);
    if (this.now - person.noticedAt < 5_000 || !person.random.bool(chance))
      return;
    person.noticedAt = this.now;
    person.cue = {
      cue,
      at: this.now + person.random.float(500, 2200) / person.persona.tempo,
    };
  }

  private remember(person: Person, line: string): void {
    person.memory.push(line);
    if (person.memory.length > MEMORY_LINES) person.memory.shift();
  }

  // --- Doing -----------------------------------------------------------------

  private act(person: Person, decision: Decision): void {
    const slug = person.page!;
    const page = this.town.pages[slug];
    const { name } = person.persona;
    switch (decision.do) {
      case "link": {
        const link = page.links
          .filter(
            (candidate) =>
              this.town.pages[candidate.to].title === decision.target,
          )
          .sort(
            (a, b) =>
              Math.abs(a.y - person.body.pageY) -
              Math.abs(b.y - person.body.pageY),
          )[0];
        if (link) this.clickLink(person, link);
        else this.readOn(person);
        return;
      }
      case "back": {
        const previous = person.history.at(-2);
        if (previous && previous !== slug)
          this.travel(person, previous, "back");
        else this.readOn(person);
        return;
      }
      case "search": {
        const found = Object.values(this.town.pages).find(
          (candidate) => candidate.title === decision.target,
        );
        if (!found || found.slug === slug) {
          this.readOn(person);
          return;
        }
        // Typing an address or a search takes a moment with the hand off the page.
        person.steps = [
          () => person.random.float(1500, 4000) / person.persona.tempo,
          () => this.travel(person, found.slug, "search"),
        ];
        return;
      }
      case "visit": {
        // The extension's count of people elsewhere takes you to one of them.
        const host = this.personNamed(decision.target);
        if (!host?.page || host.page === slug) {
          this.readOn(person);
          return;
        }
        const { x, y } = person.body;
        person.steps = [
          (now) =>
            person.body.reach(
              now,
              this.town.width - 90,
              this.town.viewportHeight - 30,
              30,
            ),
          () => {
            if (host.page && host.page !== slug)
              this.travel(person, host.page, "visit");
            else person.body.reach(this.now, x, y);
          },
        ];
        return;
      }
      case "say":
        this.speak(person, decision.say);
        return;
      case "near": {
        const spot = this.spotOf(decision.target, slug);
        if (spot) this.approach(person, spot);
        else this.readOn(person);
        return;
      }
      case "follow": {
        const target = this.personNamed(decision.target);
        if (
          !target ||
          target === person ||
          target.page !== slug ||
          target.following === name
        ) {
          this.readOn(person);
          return;
        }
        this.catchUp(person, target, 4);
        return;
      }
      case "stop":
        this.stopFollowing(person);
        this.readOn(person);
        return;
      case "wave": {
        const target =
          decision.target || this.neighborsOf(person)[0]?.name || "";
        const gesture = person.random.pick(GESTURES);
        this.emit({ type: "wave", who: name, page: slug, at: target, gesture });
        this.warmTo(person, target, 0.08);
        const other = this.personNamed(target);
        if (other?.page === slug) {
          this.warmTo(other, name, 0.08);
          this.nudge(
            other,
            "someone waved at me",
            `${name} waved at me`,
            0.4 + other.persona.warmth * 0.5,
          );
        }
        this.remember(person, `waved at ${target || "nobody"}`);
        person.steps = [() => person.random.float(1200, 2600)];
        return;
      }
      case "leave":
        this.stopFollowing(person);
        this.depart(person, null);
        person.returnAt = this.now + person.random.float(12_000, 45_000);
        return;
      case "read":
        this.readOn(person);
    }
  }

  private clickLink(person: Person, link: PageLink): void {
    const { body, random } = person;
    const height = this.town.viewportHeight;
    const visible =
      link.y > body.scrollY + 60 && link.y < body.scrollY + height - 80;
    const scrollY = visible
      ? body.scrollY
      : Math.max(0, link.y - height * random.float(0.3, 0.6));
    person.steps = [
      (now) => body.scrollTo(now, scrollY),
      (now) =>
        body.reach(
          now,
          link.x + link.w * random.float(0.25, 0.75),
          link.y + link.h / 2 - body.scrollY,
          link.h,
        ),
      () => random.float(180, 900) / person.persona.tempo,
      () => {
        if (this.onLinkClick) this.onLinkClick(person, link);
        this.travel(person, link.to, "link");
      },
    ];
  }

  /** Asks a browser to take its person to another page; it answers with `place`. */
  onBrowserTravel: ((person: Person, to: string, how: Arrival) => void) | null =
    null;

  /** Told about every link a person clicks, before they leave the page. */
  onLinkClick: ((person: Person, link: PageLink) => void) | null = null;

  private speak(person: Person, text: string): void {
    const line = text.trim();
    if (!line || this.now - person.spokeAt < SPEAK_GAP_MS) {
      this.readOn(person);
      return;
    }
    person.spokeAt = this.now;
    const typing =
      (400 + line.length * person.random.float(90, 170)) / person.persona.tempo;
    person.steps = [
      () => typing,
      () => {
        if (person.page === null) return;
        this.emit({
          type: "say",
          who: person.persona.name,
          page: person.page,
          text: line,
        });
        this.remember(person, `I said "${line}"`);
        this.remark(person.page, person.persona.name, line);
        return person.random.float(1500, 4500);
      },
    ];
  }

  private remark(page: string, name: string, text: string): void {
    const lines = this.chats.get(page) ?? [];
    lines.push({ name, text, at: this.now });
    if (lines.length > 40) lines.shift();
    this.chats.set(page, lines);
    const speaker = this.spotOf(name, page);
    for (const listener of this.peopleOn(page)) {
      if (listener.persona.name === name) continue;
      const named = text
        .toLowerCase()
        .includes(listener.persona.name.toLowerCase());
      const distance = speaker
        ? Math.hypot(
            speaker.x - listener.body.x,
            speaker.y - listener.body.pageY,
          )
        : 600;
      const near = distance < 350 ? 0.3 : 0;
      this.warmTo(listener, name, 0.04);
      this.nudge(
        listener,
        "someone spoke",
        `${name} said "${text}"`,
        named
          ? 0.95
          : Math.min(0.9, 0.1 + near + listener.persona.warmth * 0.35),
      );
    }
  }

  private approach(person: Person, spot: { x: number; y: number }): void {
    const { body, random } = person;
    const height = this.town.viewportHeight;
    const angle = random.float(0, Math.PI * 2);
    const gap = random.float(34, 90);
    const inView =
      spot.y > body.scrollY + 80 && spot.y < body.scrollY + height - 80;
    const scrollY = inView
      ? body.scrollY
      : Math.max(0, spot.y - height * random.float(0.35, 0.6));
    person.steps = [
      (now) => body.scrollTo(now, scrollY),
      (now) =>
        body.reach(
          now,
          spot.x + Math.cos(angle) * gap,
          spot.y - body.scrollY + Math.sin(angle) * gap,
          60,
        ),
      () => {
        this.noticeArrivalNear(person);
        return random.float(900, 2800);
      },
    ];
  }

  private noticeArrivalNear(person: Person): void {
    const nearest = this.neighborsOf(person)[0];
    if (!nearest || nearest.distance > 140) return;
    const other = this.personNamed(nearest.name);
    if (!other) return;
    this.nudge(
      other,
      "someone came close",
      `${person.persona.name} came close to me`,
      0.15 + other.persona.warmth * 0.45,
    );
  }

  /** Goes to where someone is and starts following, trying again if they moved on meanwhile. */
  private catchUp(person: Person, target: Person, tries: number): void {
    this.approach(person, { x: target.body.x, y: target.body.pageY });
    person.steps.splice(2, 1, () => {
      if (this.startFollowing(person, target))
        return person.random.float(900, 2800);
      if (tries > 1 && target.page === person.page)
        this.catchUp(person, target, tries - 1);
    });
  }

  private startFollowing(person: Person, target: Person): boolean {
    if (person.page === null || target.page !== person.page) return false;
    const distance = Math.hypot(
      target.body.x - person.body.x,
      target.body.pageY - person.body.pageY,
    );
    if (distance > FOLLOW_REACH_PX) return false;
    person.following = target.persona.name;
    this.remember(person, `started following ${target.persona.name}`);
    this.emit({
      type: "follow",
      who: person.persona.name,
      page: person.page,
      target: target.persona.name,
    });
    this.warmTo(person, target.persona.name, 0.1);
    this.nudge(
      target,
      "someone started following me",
      `${person.persona.name} started following me`,
      0.3 + target.persona.warmth * 0.5,
    );
    return true;
  }

  private stopFollowing(person: Person): void {
    const target = person.following;
    if (!target) return;
    person.following = null;
    this.emit({
      type: "unfollow",
      who: person.persona.name,
      page: person.page ?? person.history.at(-1) ?? "",
      target,
    });
  }

  /** Stays beside whoever they follow, the way the extension's scroll tether does. */
  private keepUp(person: Person): void {
    if (person.body.isBusy || this.now < person.waitUntil) return;
    const target = this.personNamed(person.following!);
    if (!target) return;
    if (target.page !== person.page) {
      // The real extension decides when to go along and when to give up.
      if (person.browserDriven) return;
      // They closed the tab or are between pages; give up after a while.
      const away = target.page === null && target.returnAt > 0;
      if (away || (target.page !== null && person.steps.length === 0))
        this.stopFollowing(person);
      return;
    }
    const { body, random } = person;
    if (Math.abs(target.body.scrollY - body.scrollY) > 120) {
      body.scrollTo(this.now, target.body.scrollY);
      return;
    }
    const distance = Math.hypot(
      target.body.x - body.x,
      target.body.pageY - body.pageY,
    );
    if (distance > 190 && random.bool(0.05)) {
      const angle = random.float(0, Math.PI * 2);
      const gap = random.float(40, 110);
      body.reach(
        this.now,
        target.body.x + Math.cos(angle) * gap,
        target.body.y + Math.sin(angle) * gap,
        80,
      );
    }
  }

  // --- Reading ----------------------------------------------------------------

  private readOn(person: Person): void {
    const slug = person.page!;
    const page = this.town.pages[slug];
    const candidates = this.readableBlocks.get(slug)!;
    const next = this.nextBlock(person, page, candidates);
    if (next === undefined) {
      person.steps = [() => person.random.float(1500, 4000)];
      person.paragraphsRead += 1;
      return;
    }
    person.readingBlock = next;
    const block = page.blocks[next];
    const { body, random, persona } = person;
    const height = this.town.viewportHeight;
    const words = block.text.split(/\s+/).length;
    const attention = 0.25 + persona.patience * 0.75;
    const duration = Math.min(
      26_000,
      Math.max(
        1_800,
        (words * attention * random.float(0.7, 1.3)) /
          READING_WORDS_PER_MS /
          persona.tempo,
      ),
    );
    const comfortable =
      block.y >= body.scrollY + 40 &&
      block.y + Math.min(block.h, 200) < body.scrollY + height - 60;
    const scrollY =
      comfortable || person.following
        ? body.scrollY
        : block.y - height * random.float(0.18, 0.4);
    person.steps = [
      (now) => body.scrollTo(now, scrollY),
      () => random.float(80, 500),
      ...this.readingSteps(person, block, next, duration),
      () => {
        person.paragraphsRead += 1;
      },
    ];
  }

  private nextBlock(
    person: Person,
    page: TownPage,
    candidates: number[],
  ): number | undefined {
    if (person.following) {
      const middle = person.body.scrollY + this.town.viewportHeight * 0.45;
      return candidates.reduce((best, index) =>
        Math.abs(page.blocks[index].y - middle) <
        Math.abs(page.blocks[best].y - middle)
          ? index
          : best,
      );
    }
    const upcoming = candidates.filter((index) => index > person.readingBlock);
    if (upcoming.length === 0) return undefined;
    // Impatient people skip ahead.
    const skip = person.random.bool((1 - person.persona.patience) * 0.55)
      ? person.random.int(1, 3)
      : 0;
    return upcoming[Math.min(skip, upcoming.length - 1)];
  }

  private readingSteps(
    person: Person,
    block: TextBlock,
    index: number,
    duration: number,
  ): Step[] {
    const { body, random, persona } = person;
    const lineHeight = 26;
    const lines = Math.max(1, Math.round(block.h / lineHeight));
    const top = () => block.y - body.scrollY;
    switch (persona.habit) {
      case "traces": {
        const passes = Math.min(
          lines,
          Math.max(1, Math.round(duration / 2600)),
        );
        return Array.from(
          { length: passes },
          (_, pass): Step =>
            (now) =>
              body.trace(
                now,
                block.x + random.float(4, 40),
                block.x + block.w * random.float(0.55, 0.95),
                top() + (pass + 0.6) * (block.h / passes),
                duration / passes,
              ),
        );
      }
      case "parks":
        return [
          (now) =>
            body.reach(
              now,
              block.x + block.w + random.float(14, 70),
              top() + random.float(0, Math.min(block.h, 160)),
              80,
            ),
          () => duration,
        ];
      case "fidgets":
        return [
          (now) =>
            body.reach(
              now,
              block.x + block.w * random.float(0.2, 0.9),
              top() + block.h * random.float(0.2, 0.9),
              80,
            ),
          () => duration * 0.35,
          (now) => body.fidget(now),
          () => duration * 0.4,
          ...(random.bool(0.4) ? [(now: number) => body.fidget(now)] : []),
        ];
      case "selects":
        return [
          (now) =>
            body.reach(
              now,
              block.x + random.float(4, block.w * 0.3),
              top() + random.float(6, 20),
              20,
            ),
          () => duration * 0.45,
          (now) => {
            if (person.page)
              this.emit({
                type: "select",
                who: persona.name,
                page: person.page,
                block: index,
              });
            return body.trace(
              now,
              body.x,
              block.x + block.w * random.float(0.5, 0.95),
              body.y + random.int(0, 2) * lineHeight,
              900,
            );
          },
          () => duration * 0.4,
        ];
      case "still":
        return [
          (now) =>
            random.bool(0.45)
              ? body.reach(
                  now,
                  block.x + block.w * random.float(0.3, 1.05),
                  top() + block.h * random.float(0.1, 0.9),
                  90,
                )
              : 0,
          () => duration,
        ];
    }
  }

  // --- Closeness ---------------------------------------------------------------

  private warmTo(person: Person, name: string, amount: number): void {
    if (!name) return;
    person.closeness.set(
      name,
      Math.min(1, (person.closeness.get(name) ?? 0) + amount),
    );
  }

  /** Two cursors resting near each other slowly become familiar. */
  private growCloser(elapsed: number): void {
    this.settleLandings();
    for (const person of this.people) {
      if (person.page === null) continue;
      for (const other of this.people) {
        if (other === person || other.page !== person.page) continue;
        const distance = Math.hypot(
          other.body.x - person.body.x,
          other.body.pageY - person.body.pageY,
        );
        if (distance < 260)
          this.warmTo(person, other.persona.name, elapsed / 240_000);
      }
    }
  }

  private spotOf(name: string, page: string): { x: number; y: number } | null {
    const person = this.personNamed(name);
    if (person?.page === page)
      return { x: person.body.x, y: person.body.pageY };
    for (const outsider of this.outsiders.values()) {
      if (
        outsider.page === page &&
        outsider.name.toLowerCase() === name.toLowerCase()
      ) {
        return { x: outsider.x, y: outsider.y };
      }
    }
    return null;
  }

  private emit(event: CrowdEvent): void {
    this.options.onEvent?.({ ...event, t: Math.round(this.now) });
  }
}
