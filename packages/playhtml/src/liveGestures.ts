// ABOUTME: Streams in-progress drags to other people without saving each step.
// ABOUTME: Picks which person's drag shows when several people hold one element.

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

// [hold, data]. A person who grabs an element already being dragged uses a
// higher hold number, so everyone agrees on who has it without comparing clocks.
type LiveGesture = [hold: number, data: unknown];
type LiveGestureChannelValue = {
  at: number;
  held: Record<string, LiveGesture>;
};

export type RemoteGesture = { hold: number; by: string; data: unknown };

type LiveGestureClientOptions = {
  transport: RealtimePresenceTransport;
  /** Called for each element whose winning remote drag changed or ended. */
  onChange: (key: string, gesture: RemoteGesture | undefined) => void;
};

export class LiveGestureClient {
  private transport: RealtimePresenceTransport;
  private onChange: LiveGestureClientOptions["onChange"];
  private mine = new Map<string, LiveGesture>();
  private remote = new Map<string, RemoteGesture>();
  private lastSentAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: () => void;

  constructor({ transport, onChange }: LiveGestureClientOptions) {
    this.transport = transport;
    this.onChange = onChange;
    this.unsubscribe = transport.peers.subscribe("gesture", () =>
      this.readRemote(),
    );
  }

  getRemote(key: string): RemoteGesture | undefined {
    return this.remote.get(key);
  }

  /** Shows `data` to everyone. Returns false when it is too big to stream. */
  update(key: string, data: unknown): boolean {
    if (jsonByteLength(data) > MAX_LIVE_VALUE_BYTES) return false;
    const hold =
      this.mine.get(key)?.[0] ?? (this.remote.get(key)?.hold ?? 0) + 1;
    this.mine.set(key, [hold, data]);
    this.schedule();
    return true;
  }

  end(key: string): void {
    if (!this.mine.delete(key)) return;
    this.send();
  }

  /** Whether someone else took this element after I grabbed it. */
  isTakenFromMe(key: string): boolean {
    const mine = this.mine.get(key);
    const theirs = this.remote.get(key);
    if (!mine || !theirs) return false;
    if (theirs.hold !== mine[0]) return theirs.hold > mine[0];
    // Both grabbed before hearing about the other: the same tie-break everywhere.
    return theirs.by > this.transport.connectionId;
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
      held: Object.fromEntries(this.mine),
    };
    publishPresenceValue(
      this.transport,
      LIVE_GESTURE_CHANNEL,
      value,
      "live drag",
    );
  }

  private readRemote(): void {
    const next = new Map<string, RemoteGesture>();
    for (const [by, channels] of this.transport.peers.getPeers()) {
      const value = channels[LIVE_GESTURE_CHANNEL];
      if (!isPresenceRecord(value) || !isPresenceRecord(value.held)) continue;
      for (const [key, gesture] of Object.entries(value.held)) {
        if (!Array.isArray(gesture) || typeof gesture[0] !== "number") continue;
        const [hold, data] = gesture as LiveGesture;
        const current = next.get(key);
        if (
          !current ||
          hold > current.hold ||
          (hold === current.hold && by > current.by)
        ) {
          next.set(key, { hold, by, data });
        }
      }
    }
    const previous = this.remote;
    this.remote = next;
    for (const [key, gesture] of next) {
      const before = previous.get(key);
      if (
        before?.by === gesture.by &&
        before.hold === gesture.hold &&
        JSON.stringify(before.data) === JSON.stringify(gesture.data)
      ) {
        continue;
      }
      this.onChange(key, gesture);
    }
    for (const key of previous.keys()) {
      if (!next.has(key)) this.onChange(key, undefined);
    }
  }
}
