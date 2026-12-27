// ABOUTME: Tells what people sent before we met them from what they send while we are here.
// ABOUTME: Shared by chat, chat bubbles and emotes, which only show live activity.

import type { PresenceAPI } from "@playhtml/common";

// Someone reconnecting is announced first and what they hold follows right
// after, so for this long after meeting them, what comes in may be old.
const SETTLE_MS = 1_000;

export interface Arrivals {
  /** Whether this person sent this while we were here. Ask when it comes in. */
  isLive: (pid: string, sentAt: number) => boolean;
  stop: () => void;
}

/**
 * Presence keeps everyone's last message and emote. It hands them over when it
 * connects, which can be a moment after the features start, and again when
 * someone else reconnects. So what a person holds when they first appear is
 * old, and anything they send after that is live. Their clock can be wrong, so
 * it only decides in the first moment after we meet, when both can come in.
 *
 * Start this before subscribing to the channel it is used for: subscribers run
 * in order, and this one has to see each update first.
 */
export function watchArrivals(presence: PresenceAPI): Arrivals {
  const metAt = new Map<string, number>();
  // People the latest update introduced. What it says they hold is old.
  const justMet = new Set<string>();
  // "*" runs on every channel's changes, and on people coming and going.
  const stop = presence.onPresenceChange("*", (presences) => {
    justMet.clear();
    for (const pid of presences.keys()) {
      if (metAt.has(pid)) continue;
      metAt.set(pid, Date.now());
      justMet.add(pid);
    }
  });
  return {
    isLive: (pid, sentAt) => {
      const met = metAt.get(pid);
      if (met === undefined || justMet.has(pid)) return false;
      return Date.now() - met >= SETTLE_MS || sentAt > met;
    },
    stop,
  };
}
