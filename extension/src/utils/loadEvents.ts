// ABOUTME: Loads this browser's saved events for the portrait, one page at a time.
// ABOUTME: Browsers refuse a message over 64 MiB, so a long busy range can't travel in one reply.

import browser from "webextension-polyfill";
import type { CollectionEvent } from "@movement/types";
import type {
  EventPageCursor,
  EventTimeRange,
} from "../storage/LocalEventStore";

const EVENTS_PER_PAGE = 1_000;

export interface LoadEventsOptions {
  types: string[];
  range?: EventTimeRange;
  /** Only the newest this many events. */
  limit?: number;
  /** Checked between pages, so a load nobody waits for stops reading. */
  isCurrent?: () => boolean;
  /** How much has been read, from 0 to 1. */
  onProgress?: (fraction: number) => void;
}

/**
 * Every message is parsed into its own objects, so each event arrives with its
 * own copy of the visitor key, address and screen size. Events from one page
 * visit share one copy, which more than halves what a long range holds.
 */
function shareRepeatedDetails(): (event: CollectionEvent) => CollectionEvent {
  const seen = new Map<
    string,
    Pick<CollectionEvent, "meta" | "domain" | "normalizedUrl">
  >();
  return (event) => {
    const { meta } = event;
    const key = `${meta.sid}|${meta.pid}|${meta.vw}x${meta.vh}|${meta.tz}|${meta.url}`;
    const shared = seen.get(key);
    if (shared) return Object.assign(event, shared);
    seen.set(key, {
      meta,
      domain: event.domain,
      normalizedUrl: event.normalizedUrl,
    });
    return event;
  };
}

/** The matching events, oldest first. Null when the load stopped being current. */
export async function loadEvents({
  types,
  range,
  limit = Infinity,
  isCurrent = () => true,
  onProgress,
}: LoadEventsOptions): Promise<CollectionEvent[] | null> {
  const events: CollectionEvent[] = [];
  const share = shareRepeatedDetails();

  for (const [typeIndex, eventType] of types.entries()) {
    let cursor: EventPageCursor | null = null;
    let loaded = 0;
    do {
      const page: any = await browser.runtime.sendMessage({
        type: "GET_EVENT_PAGE",
        eventType,
        limit: Math.min(EVENTS_PER_PAGE, limit - loaded),
        cursor: cursor ?? undefined,
        range,
      });
      if (!isCurrent()) return null;
      if (!page?.success) throw new Error("GET_EVENT_PAGE failed");
      for (const event of page.events) events.push(share(event));
      loaded += page.events.length;
      cursor = page.nextCursor;
      if (cursor) {
        // Pages run from the newest event back to the start of the range.
        const read = range
          ? (range.endTs - cursor.ts) / Math.max(1, range.endTs - range.startTs)
          : loaded / limit;
        onProgress?.((typeIndex + read) / types.length);
      }
    } while (cursor && loaded < limit);
  }

  events.sort((a, b) => a.ts - b.ts);
  return events.length > limit ? events.slice(-limit) : events;
}
