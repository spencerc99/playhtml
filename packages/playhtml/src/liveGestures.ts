// ABOUTME: Streams in-progress drags to other people without saving each step.
// ABOUTME: Adds up everyone's movement when several people drag one element.

import { clonePlain } from "@playhtml/common";
import {
  isPresenceRecord,
  jsonByteLength,
  LIVE_GESTURE_CHANNEL,
  publishPresenceValue,
} from "./presence-utils";
import type { RealtimePresenceTransport } from "./presence-transport";

// The same pace as saved changes (UPDATE_SEND_INTERVAL_MS). The server allows 45
// element messages a second per person, so this leaves room for hover and other
// element presence.
export const LIVE_GESTURE_INTERVAL_MS = 50;

// Everything one person is dragging must fit in one presence value (4 KB,
// checked by publishPresenceValue). Larger data is saved as it changes.
const MAX_LIVE_VALUE_BYTES = 3_500;

type Fields = Record<string, unknown>;

/**
 * Everything one person has done to an element since people started dragging it.
 * Numbers hold how far this person moved them, so two people's pulls add up in
 * any order. Anything else holds [order, value], and the latest one is used.
 */
type Pull = {
  step: number;
  moved: Record<string, number>;
  set: Record<string, [order: number, value?: unknown]>;
};

type PullWire = [step: number, moved: Pull["moved"], set?: Pull["set"]];

/**
 * What one person sends about an element they're dragging. `from` is where each
 * changed field started, before anyone pulled. `others` carries the pulls of
 * people who already let go, for as long as someone else is still dragging.
 */
type HeldWire = [
  holding: 0 | 1,
  from: Fields,
  mine: PullWire,
  others?: Record<string, PullWire>,
];

type LiveGestureChannelValue = { at: number; held: Record<string, HeldWire> };

type Held = {
  holding: boolean;
  from: Fields;
  pulls: Map<string, Pull>;
};

type LiveGestureClientOptions = {
  transport: RealtimePresenceTransport;
  /**
   * Called when what people are doing to an element changes, with the fields to
   * show, or `undefined` once nobody is dragging it.
   */
  onChange: (key: string, fields: Fields | undefined) => void;
  /**
   * Called when several people let go at the same moment. None of them had seen
   * the others finish, so the combined result still has to be saved.
   */
  onLetGoTogether: (key: string) => void;
};

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

// Adding many small movements leaves noise like 0.30000000000000004.
const tidy = (value: number) => Number(value.toPrecision(12));

const toWire = ({ step, moved, set }: Pull): PullWire =>
  Object.keys(set).length > 0 ? [step, moved, set] : [step, moved];

function fromWire(wire: unknown): Pull | undefined {
  if (!Array.isArray(wire)) return undefined;
  const [step, moved, set] = wire;
  if (!isNumber(step) || !isPresenceRecord(moved)) return undefined;
  return {
    step,
    moved: moved as Pull["moved"],
    set: (isPresenceRecord(set) ? set : {}) as Pull["set"],
  };
}

function keepNewest(pulls: Map<string, Pull>, by: string, pull: Pull): void {
  const known = pulls.get(by);
  if (!known || pull.step > known.step) pulls.set(by, pull);
}

/** Combines what everyone says about one element, the same way for everyone. */
function combine(everyone: Map<string, Held>): Omit<Held, "holding"> {
  const from: Fields = {};
  const pulls = new Map<string, Pull>();
  // Two people who grab at the same moment can disagree about where it started.
  // Going in id order makes everyone pick the same answer.
  for (const id of [...everyone.keys()].sort()) {
    const held = everyone.get(id)!;
    for (const [field, value] of Object.entries(held.from)) {
      if (!Object.hasOwn(from, field)) from[field] = value;
    }
    for (const [by, pull] of held.pulls) keepNewest(pulls, by, pull);
  }
  return { from, pulls };
}

function resolve({ from, pulls }: Omit<Held, "holding">): Fields {
  const fields = { ...from };
  const setBy: Record<string, [order: number, by: string]> = {};
  for (const [by, { moved, set }] of pulls) {
    for (const [field, distance] of Object.entries(moved)) {
      const value = fields[field];
      if (!setBy[field] && isNumber(value)) fields[field] = value + distance;
    }
    for (const [field, [order, value]] of Object.entries(set)) {
      const last = setBy[field];
      if (last && (last[0] > order || (last[0] === order && last[1] > by))) {
        continue;
      }
      setBy[field] = [order, by];
      fields[field] = value;
    }
  }
  for (const [field, value] of Object.entries(fields)) {
    if (isNumber(value)) fields[field] = tidy(value);
  }
  return fields;
}

export class LiveGestureClient {
  private transport: RealtimePresenceTransport;
  private onChange: LiveGestureClientOptions["onChange"];
  private onLetGoTogether: LiveGestureClientOptions["onLetGoTogether"];
  private mine = new Map<string, Held>();
  private remote = new Map<string, Map<string, Held>>();
  private shown = new Map<string, string>();
  private lastSentAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: () => void;

  constructor(options: LiveGestureClientOptions) {
    this.transport = options.transport;
    this.onChange = options.onChange;
    this.onLetGoTogether = options.onLetGoTogether;
    this.unsubscribe = this.transport.peers.subscribe("gesture", () =>
      this.readRemote(),
    );
  }

  /** The changed fields to show, or `undefined` when nobody is dragging it. */
  getFields(key: string): Fields | undefined {
    const everyone = this.getEveryone(key);
    return everyone.size > 0 ? resolve(combine(everyone)) : undefined;
  }

  /**
   * Shows my change from `current` to `next` to everyone. Returns false when it
   * can't be shown live, such as when it's too big.
   */
  update(key: string, current: unknown, next: unknown): boolean {
    if (!isPresenceRecord(current) || !isPresenceRecord(next)) return false;
    const { from, pulls } = combine(this.getEveryone(key));
    const before = pulls.get(this.me) ?? { step: 0, moved: {}, set: {} };
    const moved = { ...before.moved };
    const set = { ...before.set };
    const order =
      1 +
      Math.max(
        0,
        ...[...pulls.values()].flatMap((pull) =>
          Object.values(pull.set).map(([at]) => at),
        ),
      );
    let changed = false;
    for (const field of new Set([
      ...Object.keys(current),
      ...Object.keys(next),
    ])) {
      const was = current[field];
      const is = next[field];
      if (JSON.stringify(was) === JSON.stringify(is)) continue;
      changed = true;
      if (!Object.hasOwn(from, field)) from[field] = clonePlain(was);
      const isMoved = [...pulls.values()].every((pull) => !pull.set[field]);
      if (isMoved && isNumber(was) && isNumber(is) && isNumber(from[field])) {
        moved[field] = tidy((moved[field] ?? 0) + is - was);
      } else {
        set[field] = is === undefined ? [order] : [order, clonePlain(is)];
      }
    }
    if (!changed) return true;

    pulls.set(this.me, { step: before.step + 1, moved, set });
    const held: Held = { holding: true, from, pulls };
    if (jsonByteLength(this.toHeldWire(key, held)) > MAX_LIVE_VALUE_BYTES) {
      return false;
    }
    this.mine.set(key, held);
    this.shown.set(key, JSON.stringify(this.getFields(key)));
    this.schedule();
    return true;
  }

  /**
   * I let go. If someone else is involved, I keep sending my pull until they
   * pass it on, so the element doesn't jump back for anyone in between.
   */
  end(key: string): void {
    const held = this.mine.get(key);
    if (!held) return;
    held.holding = false;
    if (!this.remote.has(key)) this.mine.delete(key);
    this.send();
    this.notify(key);
  }

  destroy(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.mine.size > 0) {
      this.mine.clear();
      this.send();
    }
    this.unsubscribe();
  }

  /** Enough of the connection id to tell apart the people on one element. */
  private get me(): string {
    return this.transport.connectionId.slice(0, 8);
  }

  private getEveryone(key: string): Map<string, Held> {
    const everyone = new Map(this.remote.get(key));
    const mine = this.mine.get(key);
    if (mine) everyone.set(this.me, mine);
    return everyone;
  }

  private toHeldWire(key: string, held: Held): HeldWire {
    // People still dragging send their own pull. I only pass on the rest.
    const others: Record<string, PullWire> = {};
    for (const [by, pull] of held.pulls) {
      if (by !== this.me && !this.remote.get(key)?.get(by)?.holding) {
        others[by] = toWire(pull);
      }
    }
    const mine = toWire(held.pulls.get(this.me)!);
    const holding = held.holding ? 1 : 0;
    return Object.keys(others).length > 0
      ? [holding, held.from, mine, others]
      : [holding, held.from, mine];
  }

  private schedule(): void {
    if (this.timer !== null) return;
    const wait = this.lastSentAt + LIVE_GESTURE_INTERVAL_MS - Date.now();
    if (wait <= 0) {
      this.send();
      return;
    }
    this.timer = setTimeout(() => this.send(), wait);
  }

  private send(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.lastSentAt = Date.now();
    if (this.mine.size === 0) {
      this.transport.clear(LIVE_GESTURE_CHANNEL);
      return;
    }
    const value: LiveGestureChannelValue = {
      at: Date.now(),
      held: Object.fromEntries(
        [...this.mine].map(([key, held]) => [key, this.toHeldWire(key, held)]),
      ),
    };
    publishPresenceValue(
      this.transport,
      LIVE_GESTURE_CHANNEL,
      value,
      "live drag",
    );
  }

  private readRemote(): void {
    const previous = this.remote;
    this.remote = new Map();
    for (const [id, channels] of this.transport.peers.getPeers()) {
      const value = channels[LIVE_GESTURE_CHANNEL];
      if (!isPresenceRecord(value) || !isPresenceRecord(value.held)) continue;
      const by = id.slice(0, 8);
      for (const [key, wire] of Object.entries(value.held)) {
        if (!Array.isArray(wire) || !isPresenceRecord(wire[1])) continue;
        const pull = fromWire(wire[2]);
        if (!pull) continue;
        const pulls = new Map([[by, pull]]);
        for (const [other, otherWire] of Object.entries(wire[3] ?? {})) {
          const otherPull = fromWire(otherWire);
          if (otherPull) pulls.set(other, otherPull);
        }
        const held = { holding: wire[0] === 1, from: wire[1], pulls };
        const everyone = this.remote.get(key) ?? new Map<string, Held>();
        this.remote.set(key, everyone.set(by, held));
      }
    }
    for (const key of [...this.mine.keys()]) this.updateMine(key, previous);
    for (const key of new Set([...previous.keys(), ...this.remote.keys()])) {
      this.notify(key);
    }
  }

  /** Brings what I send up to date with what everyone else just did. */
  private updateMine(
    key: string,
    previous: Map<string, Map<string, Held>>,
  ): void {
    const mine = this.mine.get(key)!;
    const others = this.remote.get(key) ?? new Map<string, Held>();
    const combined = combine(this.getEveryone(key));
    if (mine.holding) {
      this.mine.set(key, { holding: true, ...combined });
      // When someone lets go or leaves, their pull depends on me passing it on.
      const hasMoreToPassOn = [...combined.pulls].some(
        ([by, pull]) =>
          by !== this.me &&
          !others.get(by)?.holding &&
          (previous.get(key)?.get(by)?.holding ||
            pull.step > (mine.pulls.get(by)?.step ?? 0)),
      );
      if (hasMoreToPassOn) this.schedule();
      return;
    }

    const myStep = mine.pulls.get(this.me)!.step;
    const isPassedOn = [...others.values()].some(
      (held) => (held.pulls.get(this.me)?.step ?? 0) >= myStep,
    );
    if (others.size === 0 || isPassedOn) {
      this.mine.delete(key);
      this.send();
      return;
    }
    if ([...others.values()].some((held) => held.holding)) return;
    // Everyone let go before hearing about the others, so nobody has saved the
    // combined result yet.
    const hasNews = [...combined.pulls].some(
      ([by, pull]) => pull.step > (mine.pulls.get(by)?.step ?? 0),
    );
    if (!hasNews) return;
    this.mine.set(key, { holding: false, ...combined });
    this.onLetGoTogether(key);
    this.send();
  }

  private notify(key: string): void {
    const fields = this.getFields(key);
    if (!fields) {
      if (this.shown.delete(key)) this.onChange(key, undefined);
      return;
    }
    const text = JSON.stringify(fields);
    if (this.shown.get(key) === text) return;
    this.shown.set(key, text);
    this.onChange(key, fields);
  }
}
