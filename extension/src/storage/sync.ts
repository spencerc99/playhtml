// ABOUTME: Uploads collected browsing events to the Cloudflare Worker for storage.
// ABOUTME: Strips URL fragments from outgoing payloads and drops batches the worker permanently rejects.

import { WORKER_URL } from '@movement/config';
import type { CollectionEvent, NavigationEventData } from '../collectors/types';
import { VERBOSE } from '../config';
import { stripFragment } from '../utils/urlNormalization';

/**
 * Hash fragments can carry sensitive content (OAuth tokens, in-page state)
 * regardless of event type. Strip them from the outgoing payload only; the
 * local IndexedDB copy (used for the user's own history/visualization
 * features) keeps the full URL. Query strings are kept because they often
 * identify the page (e.g. YouTube's `v`).
 */
function sanitizeForUpload(events: CollectionEvent[]): CollectionEvent[] {
  return events.map((event) => {
    let sanitized = event;
    if (event.meta?.url) {
      sanitized = { ...sanitized, meta: { ...event.meta, url: stripFragment(event.meta.url) } };
    }
    // Navigation events also carry window.location.href in their payload:
    // data.url on popstate and data.from_url on beforeunload.
    if (event.type === 'navigation') {
      // Older versions also saved the page's own history state, which can hold
      // anything the site keeps there, like drafts or tokens.
      const { state, ...data } = event.data as NavigationEventData & { state?: unknown };
      if (state !== undefined || typeof data.url === 'string' || typeof data.from_url === 'string') {
        const cleaned: NavigationEventData = { ...data };
        if (typeof data.url === 'string') cleaned.url = stripFragment(data.url);
        if (typeof data.from_url === 'string') cleaned.from_url = stripFragment(data.from_url);
        sanitized = { ...sanitized, data: cleaned } as CollectionEvent;
      }
    }
    return sanitized;
  });
}

/** A request that never ends would hold back every later upload and deletion. */
const UPLOAD_TIMEOUT_MS = 60_000;

/**
 * How long one upload may take. Uploads run one at a time, so a request that
 * is never answered would hold back every later one until the browser restarts.
 */
const UPLOAD_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * Most bytes sent in one request, under the worker's 5 MB cap. The worker
 * refuses a larger body whole. Sites that put a picture in their icon's
 * address make some navigation events far heavier than usual.
 */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/** The events as request bodies that each fit; an event too large on its own goes alone. */
function uploadBodies(
  events: CollectionEvent[],
): { count: number; body: string }[] {
  const encoder = new TextEncoder();
  const batches: string[][] = [];
  let bytes = 0;
  for (const event of events) {
    const text = JSON.stringify(event);
    const size = encoder.encode(text).byteLength;
    if (batches.length === 0 || bytes + size > MAX_UPLOAD_BYTES) {
      batches.push([]);
      bytes = 0;
    }
    batches[batches.length - 1].push(text);
    bytes += size;
  }
  return batches.map((batch) => ({
    count: batch.length,
    body: `{"events":[${batch.join(',')}]}`,
  }));
}

/**
 * Upload events to Cloudflare Worker API
 * 
 * The ingest endpoint is public (no auth required) because extension code is
 * client-side, so any API key would be visible. The worker validates event
 * structure and caps each request at 500 events and a maximum body size, and
 * limits how many requests one IP address sends per minute. A 429 throws
 * below, so the batch stays pending and is sent again later.
 *
 * The events are anonymous but not only cursor movements: they carry page
 * URLs, navigation, and other collected types the person shares.
 */
export async function uploadEvents(events: CollectionEvent[]): Promise<void> {
  if (events.length === 0) {
    return;
  }

  // A later request that fails throws, and the whole batch is sent again; the
  // server ignores the events it already has.
  for (const { count, body } of uploadBodies(sanitizeForUpload(events))) {
    await uploadBody(count, body);
  }
}

async function uploadBody(count: number, body: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${WORKER_URL}/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    console.error('[Sync] Failed to reach worker at', WORKER_URL, ':', error);
    // Rethrown so the caller keeps the events pending and retries later.
    // The server may still have inserted them; its upsert ignores duplicates.
    throw error;
  }

  if (!response.ok) {
    const errorText = await response.text();
    if (isRejectedBatch(response.status, errorText)) {
      // The worker will never accept this batch, so retrying only repeats
      // the failure. Returning lets the caller settle it: the events stay in
      // local history and are not sent again.
      console.warn(
        `[Sync] Worker rejected ${count} events (${response.status}); keeping them local only:`,
        errorText,
      );
      return;
    }
    throw new Error(`Upload failed: ${response.status} ${errorText}`);
  }

  const result = await response.json();
  const inserted = result.inserted || 0;
  const duplicates = result.duplicates || 0;

  if (VERBOSE) {
    if (duplicates > 0) {
      console.log(`[Sync] Uploaded ${inserted} new events, ${duplicates} duplicates (already existed)`);
    } else {
      console.log(`[Sync] Uploaded ${inserted} events`);
    }
  }
}

/** 4xx statuses that can succeed on a later attempt without changing the batch. */
const RETRYABLE_CLIENT_STATUSES = new Set([401, 403, 408, 429]);

/**
 * Whether the worker refused the batch itself. Other 4xx responses mean the
 * events are malformed. A Postgres "index row size exceeds" error means a
 * value is too large to index; it arrives as a server error from workers
 * that predate malformed-event validation.
 */
function isRejectedBatch(status: number, errorText: string): boolean {
  if (status >= 400 && status < 500) {
    return !RETRYABLE_CLIENT_STATUSES.has(status);
  }
  return errorText.includes('index row size') && errorText.includes('exceeds');
}

/**
 * Get current configuration
 */
export async function getConfig(): Promise<{ workerUrl: string }> {
  return { workerUrl: WORKER_URL };
}
