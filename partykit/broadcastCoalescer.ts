// ABOUTME: Merges a room's outgoing Yjs updates when sending each one separately can't keep up.
// ABOUTME: Small or quiet rooms still send every change immediately.
import * as Y from "yjs";

// Sending one update takes the room's single thread longer the more people are
// connected. After each send the room waits as long as the send took, so sending
// never uses more than half of the thread and there is always time left to read
// new edits.
export const MAX_BROADCAST_WAIT_MS = 200;
// Date.now() has 1 ms steps, so a shorter reading is noise.
const MIN_MEASURABLE_SEND_MS = 2;

export function getBroadcastWaitMs(sendMs: number): number {
  if (sendMs < MIN_MEASURABLE_SEND_MS) return 0;
  return Math.min(MAX_BROADCAST_WAIT_MS, sendMs);
}

type UpdateListener = (
  update: Uint8Array,
  origin: unknown,
  doc: Y.Doc,
  transaction: Y.Transaction
) => void;

type CoalesceOptions = {
  // Origin of transactions that swap in a different document history. Updates
  // from before and after the swap must never be merged together.
  replaceOrigin: unknown;
};

export type BroadcastCoalescer = {
  /** Sends any waiting updates now. */
  flush: () => void;
};

/**
 * Wraps the listener that broadcasts each document update. An update goes out
 * right away unless the room is still busy with, or resting after, the last
 * send; updates that arrive meanwhile leave together as one message. Waiting
 * updates are already in the document, so someone who joins meanwhile gets
 * them from the initial sync, and receiving them again is harmless.
 */
export function createBroadcastCoalescer(
  broadcast: UpdateListener,
  { replaceOrigin }: CoalesceOptions
): BroadcastCoalescer & { listener: UpdateListener } {
  let pending: Parameters<UpdateListener>[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextSendAt = -Infinity;

  const flush = () => {
    if (pending.length === 0) return;
    if (timer !== null) clearTimeout(timer);
    const batch = pending;
    pending = [];
    const startedAt = Date.now();
    // A Durable Object's clock stands still while code runs, so how long the
    // send took is only known once the thread is free to run this timer.
    timer = setTimeout(() => {
      timer = null;
      const now = Date.now();
      nextSendAt = now + getBroadcastWaitMs(now - startedAt);
      if (pending.length > 0) scheduleFlush(now);
    }, 0);
    const [update, ...context] = batch[batch.length - 1];
    broadcast(
      batch.length === 1 ? update : Y.mergeUpdates(batch.map(([u]) => u)),
      ...context
    );
  };

  const scheduleFlush = (now: number) => {
    if (now >= nextSendAt) flush();
    else timer = setTimeout(flush, nextSendAt - now);
  };

  const listener: UpdateListener = (...args) => {
    if (args[1] === replaceOrigin) {
      flush();
      broadcast(...args);
      return;
    }
    pending.push(args);
    if (timer === null) scheduleFlush(Date.now());
  };

  return { flush, listener };
}

/**
 * Runs `start`, which registers y-partyserver's own document listeners, and
 * puts the coalescer in front of the one that broadcasts. That library sends
 * every update to every socket and has no option to batch them.
 */
export async function startWithCoalescedBroadcasts(
  doc: Y.Doc,
  start: () => void | Promise<void>,
  options: CoalesceOptions
): Promise<BroadcastCoalescer | null> {
  const added: UpdateListener[] = [];
  const originalOn = doc.on;
  doc.on = function (this: Y.Doc, name: string, listener: UpdateListener) {
    if (name === "update") added.push(listener);
    return originalOn.call(this, name as "update", listener);
  } as typeof doc.on;
  try {
    await start();
  } finally {
    doc.on = originalOn;
  }

  // The library adds two update listeners: the broadcast, and the debounced
  // save, which is told apart by its lodash `cancel` method.
  const broadcasters = added.filter((listener) => !("cancel" in listener));
  if (broadcasters.length !== 1) {
    console.error(
      `[PartyServer] Expected 1 broadcast listener from y-partyserver but found ${broadcasters.length}; sending updates unmerged.`
    );
    return null;
  }
  const coalescer = createBroadcastCoalescer(broadcasters[0], options);
  doc.off("update", broadcasters[0]);
  doc.on("update", coalescer.listener);
  return coalescer;
}
