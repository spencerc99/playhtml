// ABOUTME: Tells what people sent before this page opened from what they send now.
// ABOUTME: Shared by chat, chat bubbles and emotes, which only show live activity.

// Long enough for the first list of who is here to arrive on a slow connection.
const ARRIVAL_WINDOW_MS = 15_000;

/**
 * Presence keeps everyone's last message and emote, and hands them to us when
 * we connect. That can be a moment after the features have started, so what
 * comes in then is not necessarily new. Only the first seconds are checked
 * against the sender's clock, so a wrong clock never silences anyone for long.
 */
export function createArrivalCheck(): (sentAt: number) => boolean {
  const arrivedAt = Date.now();
  return (sentAt) =>
    sentAt < arrivedAt && Date.now() - arrivedAt < ARRIVAL_WINDOW_MS;
}
