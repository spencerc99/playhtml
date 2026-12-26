// ABOUTME: Tells what people sent before we met them from what they send while we are here.
// ABOUTME: Shared by chat, chat bubbles and emotes, which only show live activity.

import type { PresenceAPI } from "@playhtml/common";

// Someone reconnecting is announced first and what they hold follows right
// after, so they count as here only once that has had time to come in.
const SETTLE_MS = 1_000;

export interface Arrivals {
  /** Whether this person has been on the page with us for a moment already. */
  wasHere: (pid: string) => boolean;
  stop: () => void;
}

/**
 * Presence keeps everyone's last message and emote. It hands them over when it
 * connects, which can be a moment after the features start, and again when
 * someone else reconnects. So what a person holds when they first appear is
 * old, and anything they send after that is live. This only times how long ago
 * we met them, and never reads their clock, which can be wrong.
 *
 * Start this before subscribing to the channel it is used for: subscribers run
 * in order, and this one has to see each update first.
 */
export function watchArrivals(presence: PresenceAPI): Arrivals {
  const metAt = new Map<string, number>();
  // "*" runs on every channel's changes, and on people coming and going.
  const stop = presence.onPresenceChange("*", (presences) => {
    for (const pid of presences.keys()) {
      if (!metAt.has(pid)) metAt.set(pid, Date.now());
    }
  });
  return {
    wasHere: (pid) => {
      const met = metAt.get(pid);
      return met !== undefined && Date.now() - met >= SETTLE_MS;
    },
    stop,
  };
}
