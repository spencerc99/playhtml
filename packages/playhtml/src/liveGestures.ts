// ABOUTME: Streams in-progress drags to other people without saving each step.
// ABOUTME: When several people drag one element, the newest step to arrive shows.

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

/** The fields of an element's data that a drag is changing. */
type Fields = Record<string, unknown>;
/** What one person sends: their last step on each element they're dragging. */
type LiveGestureChannelValue = Record<string, Fields>;

type LiveGestureClientOptions = {
  transport: RealtimePresenceTransport;
  /** Called with the fields to show, or `undefined` once nobody is dragging. */
  onChange: (key: string, fields: Fields | undefined) => void;
};

export class LiveGestureClient {
  private transport: RealtimePresenceTransport;
  private onChange: LiveGestureClientOptions["onChange"];
  // My last step on each element I'm dragging.
  private mine = new Map<string, Fields>();
  // Everyone else's last step on each element, by connection id.
  private remote = new Map<string, Map<string, Fields>>();
  // The newest step from anyone. The next step starts from here.
  private newest = new Map<string, { by: string; fields: Fields }>();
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

  /** The changed fields to show, or `undefined` when nobody is dragging it. */
  getFields(key: string): Fields | undefined {
    return this.newest.get(key)?.fields;
  }

  /**
   * Shows my change from `current` to `next` to everyone. Returns false when it
   * can't be shown live, such as when it's too big.
   */
  update(key: string, current: unknown, next: unknown): boolean {
    if (!isPresenceRecord(current) || !isPresenceRecord(next)) return false;
    const fields = { ...this.getFields(key) };
    for (const field of Object.keys({ ...current, ...next })) {
      if (JSON.stringify(current[field]) !== JSON.stringify(next[field])) {
        fields[field] = next[field];
      }
    }
    if (jsonByteLength(fields) > MAX_LIVE_VALUE_BYTES) return false;
    this.mine.set(key, fields);
    this.newest.set(key, { by: this.transport.connectionId, fields });
    this.schedule();
    return true;
  }

  end(key: string): void {
    if (!this.mine.delete(key)) return;
    this.send();
    this.stopIfNobodyDrags(key);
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
    // People dragging the same element share the pace, so a tug of war sends
    // about as many messages as one person's drag.
    const others = [...this.mine.keys()].map(
      (key) => this.remote.get(key)?.size ?? 0,
    );
    const interval = LIVE_GESTURE_INTERVAL_MS * (1 + Math.max(0, ...others));
    const wait = this.lastSentAt + interval - Date.now();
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
    const value: LiveGestureChannelValue = Object.fromEntries(this.mine);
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
    for (const [by, channels] of this.transport.peers.getPeers()) {
      const value = channels[LIVE_GESTURE_CHANNEL];
      if (!isPresenceRecord(value)) continue;
      for (const [key, fields] of Object.entries(value)) {
        if (!isPresenceRecord(fields)) continue;
        const steps = this.remote.get(key) ?? new Map<string, Fields>();
        this.remote.set(key, steps.set(by, fields));
      }
    }
    for (const [key, steps] of this.remote) {
      const before = previous.get(key);
      const moved = [...steps].filter(
        ([by, fields]) =>
          JSON.stringify(before?.get(by)) !== JSON.stringify(fields),
      );
      // Steps from two people can arrive together. Take turns between them, or
      // the same person would show every time.
      const lastBy = this.newest.get(key)?.by;
      const step = moved.find(([by]) => by !== lastBy) ?? moved[0];
      if (!step) continue;
      const [by, fields] = step;
      this.newest.set(key, { by, fields });
      this.onChange(key, fields);
    }
    for (const key of previous.keys()) this.stopIfNobodyDrags(key);
  }

  private stopIfNobodyDrags(key: string): void {
    if (this.mine.has(key) || this.remote.has(key)) return;
    if (this.newest.delete(key)) this.onChange(key, undefined);
  }
}
