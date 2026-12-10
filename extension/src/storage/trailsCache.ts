// ABOUTME: Keeps the trails the page overlay last loaded, per page or site, for this tab.
// ABOUTME: Reopening the overlay shows them at once while a fresh read replaces them.

import type { CollectionEvent, CollectionEventType } from "../collectors/types";
import type { TrailSource } from "./historyLoader";
import { extractDomain, normalizeUrl } from "../utils/urlNormalization";

const MAX_ENTRIES = 8;

export interface TrailsCacheRequest {
  source: TrailSource;
  mode: "domain" | "url";
  currentUrl: string;
  types: CollectionEventType[];
  forceServerBackfill: boolean;
}

/** One key per site (domain view) or page (page view), whatever its fragment. */
export function trailsCacheKey(request: TrailsCacheRequest): string {
  const scope =
    request.mode === "domain"
      ? extractDomain(request.currentUrl)
      : normalizeUrl(request.currentUrl);
  return JSON.stringify([
    request.source,
    request.mode,
    scope,
    [...request.types].sort(),
    request.forceServerBackfill,
  ]);
}

/** Least recently used first, so the oldest entry is evicted past MAX_ENTRIES. */
const entries = new Map<string, CollectionEvent[]>();

export function getCachedTrails(key: string): CollectionEvent[] | undefined {
  const events = entries.get(key);
  if (events === undefined) return undefined;
  entries.delete(key);
  entries.set(key, events);
  return events;
}

export function setCachedTrails(key: string, events: CollectionEvent[]): void {
  entries.delete(key);
  entries.set(key, events);
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** Whether two loads hold the same events, so a refresh can keep the trails playing. */
export function sameTrails(a: CollectionEvent[], b: CollectionEvent[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index].id !== b[index].id) return false;
  }
  return true;
}

export function clearTrailsCache(): void {
  entries.clear();
}
