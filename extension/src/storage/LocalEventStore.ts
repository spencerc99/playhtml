// ABOUTME: Local storage interface for querying collected events by domain
// ABOUTME: Provides domain-based queries for historical data visualization

import type {
  CollectionEvent,
  CollectionEventType,
  ImageScrapData,
  CursorEventData,
  NavigationEventData,
} from "../collectors/types";
import { VERBOSE } from "../config";
import {
  normalizeUrl,
  extractDomain as extractDomainUtil,
} from "../utils/urlNormalization";
import {
  getCanonicalScrapKey,
  getScrapEncounterKey,
  scrapIdentityOfEncounterKey,
} from "../collectors/scrapUtils";

import { MAX_EVENTS_MESSAGE_LENGTH } from "../utils/importStream";

import {
  canonicalImageKey,
  isImageContentHash,
} from "@movement/utils/scrapIdentity";
import { keepAwake } from "./keepAwake";

import {
  MAX_SESSION_MS,
  ScreenTimeSessions,
  beginVisit,
  endVisit,
  type ScreenTimeSession,
} from "./screenTimeSessions";

const DB_NAME = "collection_events_db";
const DB_VERSION = 16;
const STORE_NAME = "events";
const STATS_STORE_NAME = "domain_stats";
// A small record per event (id, type, ts, site, page) with indexes for "the
// newest events of one type on a site or page". It lives beside the events
// rather than as indexes on them, because adding an index to the events store
// rebuilds it over every stored event while the database is closed to
// everything else; this store is filled in the background instead.
const EVENT_KEYS_STORE_NAME = "event_keys";
const DOMAIN_TYPE_TS_INDEX = "domainTypeTsId";
const URL_TYPE_TS_INDEX = "normalizedUrlTypeTsId";
// Not an event id: where the background fill of event_keys has reached.
const EVENT_KEYS_BACKFILL_ID = "__event_keys_backfill__";
const EVENT_KEYS_BACKFILL_BATCH = 250;
// How long a large import can go quiet before it counts as abandoned.
export const IMPORT_SILENCE_MS = 20_000;
const AGGREGATE_URLS_STORE_NAME = "aggregate_urls";
const AGGREGATE_DAYS_STORE_NAME = "aggregate_days";
const STATS_BACKFILL_STATE_KEY = "__stats_backfill_state__";
const DAYS_BACKFILL_STATE_KEY = "__days_backfill_state__";
const UPLOAD_STATE_PENDING = "pending";
const UPLOAD_STATE_UPLOADED = "uploaded";
const LANDSCAPE_SEGMENT_POINT_LIMIT = 96;
const LANDSCAPE_SEGMENT_DURATION_MS = 12_000;
const LANDSCAPE_SEGMENTS_PER_TARGET = 8;
const LANDSCAPE_SOURCE_PATH_LIMIT = 8;
export const WALKING_RECORD_FAVICON_DOMAIN_LIMIT = 24;
const WALKING_RECORD_FAVICON_URL_LENGTH_LIMIT = 128 * 1024;
const COLLECTION_EVENT_TYPES: CollectionEventType[] = [
  "cursor",
  "navigation",
  "viewport",
  "keyboard",
  "element",
];
const STORAGE_SIZE_SAMPLE_LIMIT = 200;
const RECENT_FOCUS_VISIT_LIMIT = 5;
const AGGREGATE_FAVICON_URL_LENGTH_LIMIT = 2048;

type UploadState = typeof UPLOAD_STATE_PENDING | typeof UPLOAD_STATE_UPLOADED;
type StatsBackfillState = "running" | "complete";

interface StoredCollectionEvent extends CollectionEvent {
  canonicalScrapKey?: string;
  uploaded?: boolean;
  uploadState?: UploadState;
}

/** event_keys record: what the newest-of-type reads need to find an event. */
interface EventKey {
  id: string;
  type: CollectionEventType;
  ts: number;
  domain?: string;
  normalizedUrl?: string;
}

interface EventKeysBackfillState {
  id: typeof EVENT_KEYS_BACKFILL_ID;
  state: "running" | "complete";
  /** The last event id copied; the fill walks the events in id order. */
  afterId?: string;
}

function eventKey(event: StoredCollectionEvent): EventKey {
  return {
    id: event.id,
    type: event.type,
    ts: event.ts,
    domain: event.domain,
    normalizedUrl: event.normalizedUrl,
  };
}

interface AggregateUrl {
  aggregateKey: string;
  url: string;
}

/**
 * Where a full stats rebuild is: adding every event up per site, page and day,
 * then saving the totals.
 */
export interface StatsRebuildProgress {
  step: "adding" | "saving";
  done: number;
  total: number;
}

type StatsRebuildListener = (progress: StatsRebuildProgress) => void;

/** Events read at a time while rebuilding stats. */
const STATS_WALK_PAGE = 1_000;

/** Events between progress reports during a rebuild. */
const REBUILD_PROGRESS_EVERY = 25_000;

export interface AggregateDay {
  domain: string;
  localDayKey: string;
  firstVisitTs: number;
  lastVisitTs: number;
}

// Aggregate key for cross-domain totals (all browsing activity combined)
const GLOBAL_STATS_KEY = "__global__";

/** What a scrap deletion removed: the event ids, and the pictures they pointed at. */
export interface DeletedScraps {
  ids: string[];
  imageSrcs: string[];
}

/** What deleting a site's history removed. */
export interface DeletedSiteEvents {
  deleted: number;
  scrapIds: string[];
  imageSrcs: string[];
}

export interface QueryOptions {
  type?: CollectionEventType;
  types?: CollectionEventType[];
  limit?: number;
  startTs?: number;
  endTs?: number;
}

export interface EventPageCursor {
  ts: number;
  id: string;
}

/** An inclusive span of event timestamps. */
export interface EventTimeRange {
  startTs: number;
  endTs: number;
}

export interface EventPage {
  events: CollectionEvent[];
  nextCursor: EventPageCursor | null;
}

export interface StorageStats {
  totalEvents: number;
  /** Approximate byte size (sum of JSON string lengths; ~1:1 for ASCII event data). Single stringify per event for perf. */
  estimatedSizeBytes: number;
  /** Approximate serialized byte size grouped by collection event type. */
  estimatedSizeBytesByType: Record<string, number>;
  oldestEvent: number;
  newestEvent: number;
  countsByType: Record<string, number>;
}

export type { ScreenTimeSession };

/**
 * Pre-computed aggregates, updated incrementally on each event.
 * Stored both at domain level (key = domain) and page level (key = domain::normalizedUrl).
 */
export interface DomainStatsAggregate {
  /** Lookup key: domain for domain-level, "domain::normalizedUrl" for page-level */
  key: string;
  domain: string;
  totalTimeMs: number;
  /** Total ms spent per hour-of-day (index 0 = midnight, 23 = 11pm) */
  hourBuckets: number[];
  sessionCount: number;
  /** Pending (unmatched) focus event — set on focus, cleared on blur/beforeunload */
  pendingFocusTs: number | null;
  /** The visit a newer focus replaced, until its own blur arrives */
  coveredFocusTs?: number;
  pendingFocusUrl: string;
  /** Running event counts by type */
  eventsByType: Record<string, number>;
  /** Estimated serialized byte size for events represented by this aggregate. */
  storageSizeBytes: number;
  /** Earliest event timestamp */
  firstVisit: number;
  /** Latest event timestamp */
  lastVisit: number;
  /** Number of unique URLs represented by this aggregate */
  uniqueUrlCount: number;
  /** Number of local calendar days with at least one focused visit */
  activeDayCount: number;
  /** Latest bounded favicon observed for domain-level milestone UI. */
  latestFaviconUrl?: string;
  /** Most recent focused visit on up to five distinct local days. */
  recentFocusVisits?: number[];
  /** Compact daily activity used by the global milestone check. */
  milestoneActivity?: MilestoneActivityAggregate;
}

export interface MilestoneActivityAggregate {
  localDayKey: string;
  cursorDistancePx: number;
  lastCursorPosition: { x: number; y: number } | null;
  screenTimeMs: number;
  pendingFocusTs: number | null;
  coveredFocusTs?: number;
}

function domainStatsKey(domain: string): string {
  return domain;
}

function pageStatsKey(domain: string, normalizedUrl: string): string {
  return `${domain}::${normalizedUrl}`;
}

// Events usually share a timezone. Keep just the last formatter so a backfill
// can cross timezones without retaining one formatter per historical zone.
let dayFormatter:
  | { timezone: string; formatter: Intl.DateTimeFormat }
  | undefined;

// Local midnight always falls on a quarter hour of UTC, so every timestamp in
// one quarter hour shares its day. Events arrive close together in time, and
// formatting a date costs far more than this comparison.
const QUARTER_HOUR_MS = 15 * 60 * 1000;
let lastDay: { timezone: string; quarter: number; key: string } | undefined;

function localDayKey(timestamp: number, timezone: string): string {
  const quarter = Math.floor(timestamp / QUARTER_HOUR_MS);
  if (lastDay?.quarter === quarter && lastDay.timezone === timezone) {
    return lastDay.key;
  }
  const key = formatLocalDayKey(timestamp, timezone);
  lastDay = { timezone, quarter, key };
  return key;
}

function formatLocalDayKey(timestamp: number, timezone: string): string {
  try {
    if (!dayFormatter || dayFormatter.timezone !== timezone) {
      dayFormatter = {
        timezone,
        formatter: new Intl.DateTimeFormat("en-US", {
          timeZone: timezone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }),
      };
    }
    const parts = dayFormatter.formatter.formatToParts(timestamp);
    const values = new Map(parts.map((part) => [part.type, part.value]));
    return `${values.get("year")}-${values.get("month")}-${values.get("day")}`;
  } catch {
    const date = new Date(timestamp);
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
    ].join("-");
  }
}

function getUploadState(event: StoredCollectionEvent): UploadState {
  return event.uploaded === true || event.uploadState === UPLOAD_STATE_UPLOADED
    ? UPLOAD_STATE_UPLOADED
    : UPLOAD_STATE_PENDING;
}

function prepareStoredEvent(event: CollectionEvent): StoredCollectionEvent {
  const storedEvent: StoredCollectionEvent = { ...event };
  delete storedEvent.canonicalScrapKey;
  storedEvent.uploaded = getUploadState(storedEvent) === UPLOAD_STATE_UPLOADED;
  // Only waiting events are ever looked up by this, so uploaded ones stay out
  // of its index.
  if (storedEvent.uploaded) delete storedEvent.uploadState;
  else storedEvent.uploadState = UPLOAD_STATE_PENDING;
  return storedEvent;
}

/** The image address a stored scrap was saved from, or undefined for anything else. */
function scrapImageSrc(event: CollectionEvent): string | undefined {
  if (event.type !== "element") return undefined;
  const data = event.data as Partial<ImageScrapData> | null;
  return data?.kind === "image" && typeof data.src === "string"
    ? data.src
    : undefined;
}

/** The content hash of a stored photo scrap, once its image has been read. */
function scrapFingerprint(event: CollectionEvent): string | undefined {
  const hash = (event.data as Partial<ImageScrapData> | null)?.contentHash;
  return isImageContentHash(hash) ? hash : undefined;
}

/** Every encounter key of one scrap: a JSON array that leads with its identity. */
function encounterKeyRange(identity: string): IDBKeyRange {
  const prefix = `${JSON.stringify([identity]).slice(0, -1)},`;
  return IDBKeyRange.bound(prefix, `${prefix}\uffff`);
}

function toCollectionEvent(event: StoredCollectionEvent): CollectionEvent {
  const { canonicalScrapKey, uploaded, uploadState, ...collectionEvent } =
    event;
  return collectionEvent;
}

function serializedSize(event: CollectionEvent): number {
  return JSON.stringify(event).length;
}

/** How many of these events, from the first, fit in one extension message. */
function countWithinMessage(events: CollectionEvent[]): number {
  let length = 0;
  for (let index = 0; index < events.length; index++) {
    length += serializedSize(events[index]);
    if (index > 0 && length > MAX_EVENTS_MESSAGE_LENGTH) return index;
  }
  return events.length;
}

export interface ScreenTimeResult {
  totalMs: number;
  sessions: ScreenTimeSession[];
}

export interface WalkingRecordEventResult {
  events: CollectionEvent[];
  cursorDistancePx: number;
  activity: WalkingRecordActivity[];
  sessions: ScreenTimeSession[];
  favicons: Record<string, string>;
}

export interface WalkingRecordActivity {
  url: string;
  windowStarts: number[];
}

export interface WalkingRecordTracePoint {
  x: number;
  y: number;
}

export interface WalkingRecordTraceTarget {
  id: string;
  url: string;
  startTs: number;
  endTs: number;
}

export interface WalkingRecordTrace {
  targetId: string;
  paths: WalkingRecordTracePoint[][];
}

export interface WalkingRecordMovement {
  traces: WalkingRecordTrace[];
  landscapePaths: CollectionEvent[][];
}

interface TimedTracePoint extends WalkingRecordTracePoint {
  ts: number;
  event: CollectionEvent;
}

function squaredDistance(
  first: WalkingRecordTracePoint,
  second: WalkingRecordTracePoint,
): number {
  const dx = first.x - second.x;
  const dy = first.y - second.y;
  return dx * dx + dy * dy;
}

function squaredSegmentDistance(
  point: WalkingRecordTracePoint,
  start: WalkingRecordTracePoint,
  end: WalkingRecordTracePoint,
): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;

  if (dx === 0 && dy === 0) return squaredDistance(point, start);

  const progress = Math.max(
    0,
    Math.min(
      1,
      ((point.x - start.x) * dx + (point.y - start.y) * dy) /
        (dx * dx + dy * dy),
    ),
  );
  return squaredDistance(point, {
    x: start.x + progress * dx,
    y: start.y + progress * dy,
  });
}

function simplifyTracePath(
  points: TimedTracePoint[],
  tolerance = 0.004,
): WalkingRecordTracePoint[] {
  if (points.length <= 2) return points.map(({ x, y }) => ({ x, y }));

  const keep = new Set([0, points.length - 1]);
  const segments: Array<[number, number]> = [[0, points.length - 1]];
  const squaredTolerance = tolerance * tolerance;

  while (segments.length > 0) {
    const [startIndex, endIndex] = segments.pop()!;
    let farthestIndex = -1;
    let farthestDistance = squaredTolerance;

    for (let index = startIndex + 1; index < endIndex; index++) {
      const distance = squaredSegmentDistance(
        points[index],
        points[startIndex],
        points[endIndex],
      );
      if (distance > farthestDistance) {
        farthestDistance = distance;
        farthestIndex = index;
      }
    }

    if (farthestIndex !== -1) {
      keep.add(farthestIndex);
      segments.push([startIndex, farthestIndex], [farthestIndex, endIndex]);
    }
  }

  const simplified = [...keep]
    .sort((a, b) => a - b)
    .map((index) => ({ x: points[index].x, y: points[index].y }));
  if (simplified.length <= 48) return simplified;

  return Array.from({ length: 48 }, (_, index) => {
    const sourceIndex = Math.round((index / 47) * (simplified.length - 1));
    return simplified[sourceIndex];
  });
}

function tracePathDistance(points: TimedTracePoint[]): number {
  let distance = 0;
  for (let index = 1; index < points.length; index++) {
    distance += Math.sqrt(squaredDistance(points[index - 1], points[index]));
  }
  return distance;
}

function splitLandscapePath(points: TimedTracePoint[]): TimedTracePoint[][] {
  const segments: TimedTracePoint[][] = [];
  let current: TimedTracePoint[] = [];

  for (const point of points) {
    const first = current[0];
    if (
      current.length >= 2 &&
      (current.length >= LANDSCAPE_SEGMENT_POINT_LIMIT ||
        point.ts - first.ts > LANDSCAPE_SEGMENT_DURATION_MS)
    ) {
      segments.push(current);
      current = [current.at(-1)!, point];
    } else {
      current.push(point);
    }
  }

  if (current.length >= 2) segments.push(current);
  return segments;
}

function evenlySpacedPaths(
  paths: TimedTracePoint[][],
  limit: number,
): TimedTracePoint[][] {
  if (paths.length <= limit) return paths;

  return Array.from({ length: limit }, (_, index) => {
    const sourceIndex = Math.round((index / (limit - 1)) * (paths.length - 1));
    return paths[sourceIndex];
  });
}

/**
 * Extract domain from URL (matches frontend logic)
 * Removes 'www.' prefix and returns hostname
 * @deprecated Use extractDomainUtil from utils/urlNormalization instead
 */
function extractDomain(url: string | null): string {
  return extractDomainUtil(url);
}

/**
 * LocalEventStore provides domain-based querying of stored collection events
 * Works alongside EventBuffer for historical data access
 */
export class LocalEventStore {
  private db: IDBDatabase | null = null;
  private isInitialized = false;
  private initPromise: Promise<void> | null = null;
  private statsBackfillPromise: Promise<void> | null = null;
  private eventKeysBackfillPromise: Promise<void> | null = null;
  private eventKeysComplete = false;
  // A large import leaves event_keys to the background fill, which waits for
  // the import to end.
  private eventKeysFillPaused = false;
  private importKeysChoice: Promise<boolean> | null = null;
  private importBatchesStoring = 0;
  private importExpiry: ReturnType<typeof setTimeout> | null = null;
  private statsBackfillComplete = false;
  private daysBackfillPromise: Promise<void> | null = null;
  private daysBackfillComplete = false;
  // An import stored events that the aggregates do not count yet.
  private importStatsStale = false;
  private eventsPendingStatsAfterBackfill: CollectionEvent[] = [];
  private eventIdsPendingStatsAfterBackfill = new Set<string>();

  constructor() {
    // The build loads the background script outside a browser to read its
    // settings; there is no database to open there.
    if (typeof indexedDB === "undefined") return;
    // Once open, fill the trails lookup from history stored before it existed
    // (resuming where an earlier start stopped).
    this.init()
      .then(() => this.ensureEventKeysBackfilled())
      .catch(console.error);
  }

  /**
   * Initialize IndexedDB with domain index
   */
  private async init(): Promise<void> {
    if (this.isInitialized) return;
    if (this.initPromise) return this.initPromise;

    const opened = new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      let upgradeBlocked = false;

      request.onerror = () => {
        this.initPromise = null;
        reject(request.error);
      };
      request.onblocked = () => {
        upgradeBlocked = true;
        this.initPromise = null;
        reject(
          new Error(
            "Local history is waiting for an older extension process to close. Reload the extension and open a new tab.",
          ),
        );
      };

      request.onsuccess = () => {
        const db = request.result;
        if (upgradeBlocked) {
          db.close();
          return;
        }

        const forget = () => {
          if (this.db !== db) return;
          this.db = null;
          this.isInitialized = false;
          this.initPromise = null;
        };
        db.onversionchange = () => {
          db.close();
          forget();
        };
        // The browser closes the database itself after a storage failure such
        // as a full disk. The next use opens it again.
        db.onclose = forget;
        this.db = db;
        this.isInitialized = true;
        if (VERBOSE) {
          console.log("[LocalEventStore] Initialized successfully");
        }
        this.initPromise = null;
        resolve();
      };

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;
        const oldVersion = event.oldVersion;

        // Create object store if it doesn't exist (v1)
        let store: IDBObjectStore;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
          store.createIndex("ts", "ts", { unique: false });
          store.createIndex("type", "type", { unique: false });
        } else {
          const transaction = (event.target as IDBOpenDBRequest).transaction!;
          store = transaction.objectStore(STORE_NAME);
        }

        // Add url index on raw meta.url (v2, dropped in v5)
        if (oldVersion < 2) {
          if (!store.indexNames.contains("url")) {
            store.createIndex("url", "meta.url", { unique: false });
            if (VERBOSE) {
              console.log("[LocalEventStore] Added url index");
            }
          }
        }

        // Add uploaded index to track which events have been synced (v3)
        if (oldVersion < 3) {
          if (!store.indexNames.contains("uploaded")) {
            store.createIndex("uploaded", "uploaded", { unique: false });
            if (VERBOSE) {
              console.log("[LocalEventStore] Added uploaded index");
            }
          }
        }

        // Add domain index for fast domain-scoped queries (v4)
        if (oldVersion < 4) {
          if (!store.indexNames.contains("domain")) {
            store.createIndex("domain", "domain", { unique: false });
            if (VERBOSE) {
              console.log("[LocalEventStore] Added domain index");
            }
          }
        }

        // Replace raw url index with normalizedUrl index (v5)
        if (oldVersion < 5) {
          // Drop the old url index (indexed raw meta.url which was never queried)
          if (store.indexNames.contains("url")) {
            store.deleteIndex("url");
            if (VERBOSE) {
              console.log("[LocalEventStore] Removed old url index");
            }
          }
          if (!store.indexNames.contains("normalizedUrl")) {
            store.createIndex("normalizedUrl", "normalizedUrl", {
              unique: false,
            });
            if (VERBOSE) {
              console.log("[LocalEventStore] Added normalizedUrl index");
            }
          }
        }

        // v6: create domain_stats store (keyPath: "domain")
        // v7: recreate with keyPath: "key" to support both domain and page-level aggregates
        // v8: force rebuild to populate page-level + global aggregates added after v7
        if (oldVersion < 8) {
          if (db.objectStoreNames.contains(STATS_STORE_NAME)) {
            db.deleteObjectStore(STATS_STORE_NAME);
          }
          db.createObjectStore(STATS_STORE_NAME, { keyPath: "key" });
          if (VERBOSE) {
            console.log(
              "[LocalEventStore] Created domain_stats store (keyPath: key)",
            );
          }
        } else if (!db.objectStoreNames.contains(STATS_STORE_NAME)) {
          db.createObjectStore(STATS_STORE_NAME, { keyPath: "key" });
        }

        if (oldVersion < 10) {
          let aggregateUrlsStore: IDBObjectStore;
          if (!db.objectStoreNames.contains(AGGREGATE_URLS_STORE_NAME)) {
            aggregateUrlsStore = db.createObjectStore(
              AGGREGATE_URLS_STORE_NAME,
              {
                keyPath: ["aggregateKey", "url"],
              },
            );
          } else {
            const tx = (event.target as IDBOpenDBRequest).transaction!;
            aggregateUrlsStore = tx.objectStore(AGGREGATE_URLS_STORE_NAME);
          }

          const tx = (event.target as IDBOpenDBRequest).transaction!;
          const statsStore = tx.objectStore(STATS_STORE_NAME);
          const migrateRequest = statsStore.openCursor();
          migrateRequest.onsuccess = () => {
            const cursor = migrateRequest.result;
            if (!cursor) return;

            const aggregate = cursor.value as DomainStatsAggregate & {
              uniqueUrls?: unknown;
              processedNavIds?: string[];
            };
            if (aggregate.key !== STATS_BACKFILL_STATE_KEY) {
              const uniqueUrls = Array.isArray(aggregate.uniqueUrls)
                ? [
                    ...new Set(
                      aggregate.uniqueUrls.filter(
                        (url): url is string => typeof url === "string",
                      ),
                    ),
                  ]
                : [];
              aggregate.uniqueUrlCount = uniqueUrls.length;
              delete aggregate.uniqueUrls;
              delete aggregate.processedNavIds;
              cursor.update(aggregate);

              for (const url of uniqueUrls) {
                aggregateUrlsStore.put({
                  aggregateKey: aggregate.key,
                  url,
                } satisfies AggregateUrl);
              }
            }
            cursor.continue();
          };
        }

        if (oldVersion < 11) {
          if (!db.objectStoreNames.contains(AGGREGATE_DAYS_STORE_NAME)) {
            db.createObjectStore(AGGREGATE_DAYS_STORE_NAME, {
              keyPath: ["domain", "localDayKey"],
            });
          }

          const tx = (event.target as IDBOpenDBRequest).transaction!;
          tx.objectStore(STATS_STORE_NAME).put({
            key: DAYS_BACKFILL_STATE_KEY,
            state: oldVersion === 0 ? "complete" : "running",
          });
        }

        if (oldVersion < 12) {
          if (!store.indexNames.contains("canonicalScrapKey")) {
            store.createIndex("canonicalScrapKey", "canonicalScrapKey", {
              unique: false,
            });
          }
        }

        if (oldVersion < 15) {
          store.createIndex("typeTsId", ["type", "ts", "id"], {
            unique: true,
          });
        }

        // v16: event_keys, filled from the existing history in the background
        // (backfillEventKeys) so the upgrade itself stays instant.
        if (
          oldVersion < 16 &&
          !db.objectStoreNames.contains(EVENT_KEYS_STORE_NAME)
        ) {
          const keysStore = db.createObjectStore(EVENT_KEYS_STORE_NAME, {
            keyPath: "id",
          });
          keysStore.createIndex(
            DOMAIN_TYPE_TS_INDEX,
            ["domain", "type", "ts", "id"],
            { unique: true },
          );
          keysStore.createIndex(
            URL_TYPE_TS_INDEX,
            ["normalizedUrl", "type", "ts", "id"],
            { unique: true },
          );
          keysStore.put({
            id: EVENT_KEYS_BACKFILL_ID,
            state: oldVersion === 0 ? "complete" : "running",
          } satisfies EventKeysBackfillState);
        }

        if (oldVersion < 9) {
          if (store.indexNames.contains("uploaded")) {
            store.deleteIndex("uploaded");
          }
          if (!store.indexNames.contains("uploadState")) {
            store.createIndex("uploadState", "uploadState", { unique: false });
          }
        }

        if (oldVersion < 14) {
          // Backfill event fields in one cursor so every migrated row is written once.
          const backfillRequest =
            oldVersion >= 12
              ? store.index("type").openCursor(IDBKeyRange.only("element"))
              : store.openCursor();
          backfillRequest.onsuccess = () => {
            const cursor = backfillRequest.result;
            if (!cursor) return;

            const storedEvent = cursor.value as StoredCollectionEvent;
            let updated = false;

            if (oldVersion < 5 && storedEvent.meta?.url) {
              if (!storedEvent.domain) {
                storedEvent.domain = extractDomain(storedEvent.meta.url);
                updated = true;
              }
              if (!storedEvent.normalizedUrl) {
                storedEvent.normalizedUrl = normalizeUrl(storedEvent.meta.url);
                updated = true;
              }
            }

            if (oldVersion < 9) {
              const uploadState = getUploadState(storedEvent);
              const uploaded = uploadState === UPLOAD_STATE_UPLOADED;
              if (
                storedEvent.uploadState !== uploadState ||
                storedEvent.uploaded !== uploaded
              ) {
                storedEvent.uploadState = uploadState;
                storedEvent.uploaded = uploaded;
                updated = true;
              }
            }

            if (storedEvent.type === "element") {
              const domain =
                storedEvent.domain || extractDomain(storedEvent.meta.url);
              const canonicalScrapKey = getScrapEncounterKey(
                domain,
                storedEvent.data,
                storedEvent.meta.url,
                storedEvent.ts,
                storedEvent.meta.tz,
              );
              if (
                canonicalScrapKey !== undefined &&
                storedEvent.canonicalScrapKey !== canonicalScrapKey
              ) {
                storedEvent.canonicalScrapKey = canonicalScrapKey;
                updated = true;
              }
            }

            if (updated) cursor.update(storedEvent);
            cursor.continue();
          };
        }
      };
    });

    // An upgrade that rewrites a long history starts over when it is cut off.
    this.initPromise = keepAwake(opened);
    return this.initPromise;
  }

  /**
   * Ensure database is initialized
   */
  private async ensureInitialized(): Promise<void> {
    if (!this.isInitialized) {
      await this.init();
    }
  }

  private async ensureSessionStatsBackfilled(): Promise<void> {
    if (this.statsBackfillComplete) return;

    if (!this.statsBackfillPromise) {
      this.statsBackfillPromise = keepAwake(
        this.backfillSessionStats()
          .then(async () => {
            await this.flushEventsPendingStatsAfterBackfill();
            // Mark complete in the same tick the queue empties, so a live event
            // stored after this updates stats itself instead of joining the queue.
            this.statsBackfillComplete = true;
          })
          .then(() => this.writeStatsBackfillState("complete")),
      ).finally(() => {
        this.statsBackfillPromise = null;
      });
    }

    return this.statsBackfillPromise;
  }

  private async ensureAggregateDaysBackfilled(): Promise<void> {
    if (this.daysBackfillComplete) return;

    if (!this.daysBackfillPromise) {
      this.daysBackfillPromise = this.readDaysBackfillState()
        .then(async (state) => {
          if (state !== "complete") {
            await this.rebuildAggregateDays();
          }
        })
        .then(() => this.writeDaysBackfillState("complete"))
        .then(() => {
          this.daysBackfillComplete = true;
        })
        .finally(() => {
          this.daysBackfillPromise = null;
        });
    }

    return this.daysBackfillPromise;
  }

  private async readDaysBackfillState(): Promise<StatsBackfillState | null> {
    return this.readBackfillState(DAYS_BACKFILL_STATE_KEY);
  }

  private async readBackfillState(
    key: string,
  ): Promise<StatsBackfillState | null> {
    if (!this.db) return null;

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction([STATS_STORE_NAME], "readonly");
      const request = transaction.objectStore(STATS_STORE_NAME).get(key);
      request.onsuccess = () => {
        const state = (request.result as { state?: unknown } | undefined)
          ?.state;
        resolve(state === "running" || state === "complete" ? state : null);
      };
      request.onerror = () => reject(request.error);
    });
  }

  private async writeDaysBackfillState(
    state: StatsBackfillState,
  ): Promise<void> {
    if (!this.db) return;

    await new Promise<void>((resolve, reject) => {
      const transaction = this.db!.transaction([STATS_STORE_NAME], "readwrite");
      transaction.objectStore(STATS_STORE_NAME).put({
        key: DAYS_BACKFILL_STATE_KEY,
        state,
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  private static aggregateDaysForEvents(
    events: CollectionEvent[],
  ): AggregateDay[] {
    const days = new Map<string, AggregateDay>();
    for (const event of events) LocalEventStore.addAggregateDay(days, event);
    return [...days.values()];
  }

  private static addAggregateDay(
    days: Map<string, AggregateDay>,
    event: CollectionEvent,
  ): void {
    if (event.type !== "navigation") return;
    const data = event.data as NavigationEventData;
    if (data.event !== "focus") return;

    const domain = event.domain || extractDomain(event.meta?.url);
    if (!domain) return;
    const dayKey = localDayKey(event.ts, event.meta.tz);
    const key = `${domain}\n${dayKey}`;
    const existing = days.get(key);
    if (existing) {
      existing.firstVisitTs = Math.min(existing.firstVisitTs, event.ts);
      existing.lastVisitTs = Math.max(existing.lastVisitTs, event.ts);
    } else {
      days.set(key, {
        domain,
        localDayKey: dayKey,
        firstVisitTs: event.ts,
        lastVisitTs: event.ts,
      });
    }
  }

  private async upsertAggregateDays(events: CollectionEvent[]): Promise<void> {
    const days = LocalEventStore.aggregateDaysForEvents(events);
    if (days.length === 0 || !this.db) return;

    await new Promise<void>((resolve, reject) => {
      const transaction = this.db!.transaction(
        [AGGREGATE_DAYS_STORE_NAME, STATS_STORE_NAME],
        "readwrite",
      );
      const daysStore = transaction.objectStore(AGGREGATE_DAYS_STORE_NAME);
      const statsStore = transaction.objectStore(STATS_STORE_NAME);
      const newDaysByDomain = new Map<string, number>();
      let pendingDayReads = days.length;

      const updateActiveDayCounts = () => {
        for (const [domain, count] of newDaysByDomain) {
          const request = statsStore.get(domainStatsKey(domain));
          request.onsuccess = () => {
            const aggregate = request.result as
              | DomainStatsAggregate
              | undefined;
            if (!aggregate) return;
            aggregate.activeDayCount = (aggregate.activeDayCount ?? 0) + count;
            statsStore.put(aggregate);
          };
        }
      };

      for (const day of days) {
        const request = daysStore.get([day.domain, day.localDayKey]);
        request.onsuccess = () => {
          const existing = request.result as AggregateDay | undefined;
          if (existing) {
            daysStore.put({
              ...existing,
              firstVisitTs: Math.min(existing.firstVisitTs, day.firstVisitTs),
              lastVisitTs: Math.max(existing.lastVisitTs, day.lastVisitTs),
            } satisfies AggregateDay);
          } else {
            daysStore.put(day);
            newDaysByDomain.set(
              day.domain,
              (newDaysByDomain.get(day.domain) ?? 0) + 1,
            );
          }

          pendingDayReads--;
          if (pendingDayReads === 0) updateActiveDayCounts();
        };
      }

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  /** Counts active days on their own, for totals saved before days existed. */
  private async rebuildAggregateDays(): Promise<void> {
    if (!this.db) return;
    await this.writeDaysBackfillState("running");

    const days = await new Promise<AggregateDay[]>((resolve, reject) => {
      const transaction = this.db!.transaction([STORE_NAME], "readonly");
      const index = transaction.objectStore(STORE_NAME).index("type");
      const range = IDBKeyRange.only("navigation");
      const request = index.openCursor(range);
      const aggregated = new Map<string, AggregateDay>();

      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve([...aggregated.values()]);
          return;
        }
        const event = toCollectionEvent(cursor.value as StoredCollectionEvent);
        LocalEventStore.addAggregateDay(aggregated, event);
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    });

    const counts = new Map<string, number>();
    for (const day of days) {
      counts.set(day.domain, (counts.get(day.domain) ?? 0) + 1);
    }

    await new Promise<void>((resolve, reject) => {
      const transaction = this.db!.transaction(
        [AGGREGATE_DAYS_STORE_NAME, STATS_STORE_NAME],
        "readwrite",
      );
      transaction.objectStore(AGGREGATE_DAYS_STORE_NAME).clear();
      const request = transaction.objectStore(STATS_STORE_NAME).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const aggregate = cursor.value as DomainStatsAggregate;
        if (aggregate.domain && !aggregate.key.includes("::")) {
          aggregate.activeDayCount = counts.get(aggregate.domain) ?? 0;
          cursor.update(aggregate);
        }
        cursor.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });

    for (let index = 0; index < days.length; index += 1_000) {
      const batch = days.slice(index, index + 1_000);
      await new Promise<void>((resolve, reject) => {
        const transaction = this.db!.transaction(
          [AGGREGATE_DAYS_STORE_NAME],
          "readwrite",
        );
        const store = transaction.objectStore(AGGREGATE_DAYS_STORE_NAME);
        for (const day of batch) store.put(day);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    }
  }

  private async canUpdateStatsIncrementally(): Promise<boolean> {
    if (this.statsBackfillComplete) return true;
    if (this.statsBackfillPromise) return false;

    if (!this.db) {
      throw new Error("Database not initialized");
    }

    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction(
        [STORE_NAME, STATS_STORE_NAME],
        "readonly",
      );
      const eventStore = transaction.objectStore(STORE_NAME);
      const statsStore = transaction.objectStore(STATS_STORE_NAME);
      const eventCountRequest = eventStore.count();
      const statsCursorRequest = statsStore.openCursor();
      const stateRequest = statsStore.get(STATS_BACKFILL_STATE_KEY);
      let eventCount = 0;
      let statsCount = 0;
      let state: StatsBackfillState | null = null;
      let pendingRequests = 3;

      const complete = () => {
        pendingRequests--;
        if (pendingRequests > 0) return;

        const canUpdate =
          state === "complete" ||
          (state === null && (statsCount > 0 || eventCount === 0));
        if (canUpdate) {
          this.statsBackfillComplete = true;
        }
        resolve(canUpdate);
      };

      eventCountRequest.onsuccess = () => {
        eventCount = eventCountRequest.result;
        complete();
      };
      statsCursorRequest.onsuccess = () => {
        const cursor = statsCursorRequest.result;
        if (cursor) {
          const value = cursor.value as Partial<DomainStatsAggregate>;
          if (typeof value.domain === "string") statsCount++;
          cursor.continue();
          return;
        }
        complete();
      };
      stateRequest.onsuccess = () => {
        const result = stateRequest.result as
          | { state?: StatsBackfillState }
          | undefined;
        state =
          result?.state === "running" || result?.state === "complete"
            ? result.state
            : null;
        complete();
      };
      eventCountRequest.onerror = () => reject(eventCountRequest.error);
      statsCursorRequest.onerror = () => reject(statsCursorRequest.error);
      stateRequest.onerror = () => reject(stateRequest.error);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  async ensureHistoricalStats(): Promise<void> {
    await this.ensureInitialized();
    await this.ensureSessionStatsBackfilled();
  }

  private queueEventsForStatsAfterBackfill(events: CollectionEvent[]): void {
    for (const event of events) {
      if (this.eventIdsPendingStatsAfterBackfill.has(event.id)) continue;
      this.eventIdsPendingStatsAfterBackfill.add(event.id);
      this.eventsPendingStatsAfterBackfill.push(event);
    }
  }

  private removeEventsQueuedForStatsAfterBackfill(
    events: CollectionEvent[],
  ): void {
    const idsToRemove = new Set(events.map((event) => event.id));
    this.eventsPendingStatsAfterBackfill =
      this.eventsPendingStatsAfterBackfill.filter((event) => {
        if (!idsToRemove.has(event.id)) return true;
        this.eventIdsPendingStatsAfterBackfill.delete(event.id);
        return false;
      });
  }

  private async flushEventsPendingStatsAfterBackfill(): Promise<void> {
    while (this.eventsPendingStatsAfterBackfill.length > 0) {
      const events = this.eventsPendingStatsAfterBackfill;
      this.eventsPendingStatsAfterBackfill = [];
      this.eventIdsPendingStatsAfterBackfill.clear();

      const eventsByDomain = LocalEventStore.groupEventsByDomain(events);
      await this.updateDomainStats(events, eventsByDomain);
      await this.upsertAggregateDays(events);
      // A days rebuild running alongside may have stored a day for a domain
      // whose aggregate did not exist yet, so set counts from the stored days.
      await this.recountActiveDays([
        ...new Set(
          LocalEventStore.aggregateDaysForEvents(events).map(
            (day) => day.domain,
          ),
        ),
      ]);
    }
  }

  private async recountActiveDays(domains: string[]): Promise<void> {
    if (domains.length === 0 || !this.db) return;

    await new Promise<void>((resolve, reject) => {
      const transaction = this.db!.transaction(
        [AGGREGATE_DAYS_STORE_NAME, STATS_STORE_NAME],
        "readwrite",
      );
      const daysStore = transaction.objectStore(AGGREGATE_DAYS_STORE_NAME);
      const statsStore = transaction.objectStore(STATS_STORE_NAME);
      for (const domain of domains) {
        // Day keys are [domain, localDayKey]; an empty array sorts after any string.
        const countRequest = daysStore.count(
          IDBKeyRange.bound([domain], [domain, []]),
        );
        countRequest.onsuccess = () => {
          const request = statsStore.get(domainStatsKey(domain));
          request.onsuccess = () => {
            const aggregate = request.result as
              | DomainStatsAggregate
              | undefined;
            if (!aggregate) return;
            aggregate.activeDayCount = countRequest.result;
            statsStore.put(aggregate);
          };
        };
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  private async writeStatsBackfillState(
    state: StatsBackfillState,
  ): Promise<void> {
    if (!this.db) return;

    await new Promise<void>((resolve, reject) => {
      const transaction = this.db!.transaction([STATS_STORE_NAME], "readwrite");
      const statsStore = transaction.objectStore(STATS_STORE_NAME);
      statsStore.put({
        key: STATS_BACKFILL_STATE_KEY,
        state,
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  /**
   * One-time backfill: compute session aggregates from existing navigation events.
   * Skips if domain_stats already has data (idempotent).
   */
  private async backfillSessionStats(): Promise<void> {
    if (!this.db) return;

    const backfillState = await new Promise<{
      state: StatsBackfillState | null;
      statsCount: number;
    }>((resolve, reject) => {
      const tx = this.db!.transaction([STATS_STORE_NAME], "readonly");
      const store = tx.objectStore(STATS_STORE_NAME);
      const countReq = store.openCursor();
      const stateReq = store.get(STATS_BACKFILL_STATE_KEY);
      let statsCount = 0;
      let state: StatsBackfillState | null = null;
      let pendingRequests = 2;

      const complete = () => {
        pendingRequests--;
        if (pendingRequests > 0) return;
        resolve({ state, statsCount });
      };

      countReq.onsuccess = () => {
        const cursor = countReq.result;
        if (cursor) {
          const value = cursor.value as Partial<DomainStatsAggregate>;
          if (typeof value.domain === "string") statsCount++;
          cursor.continue();
          return;
        }
        complete();
      };
      stateReq.onsuccess = () => {
        const result = stateReq.result as
          | { state?: StatsBackfillState }
          | undefined;
        state =
          result?.state === "running" || result?.state === "complete"
            ? result.state
            : null;
        complete();
      };
      countReq.onerror = () => reject(countReq.error);
      stateReq.onerror = () => reject(stateReq.error);
    });

    if (
      backfillState.state === "complete" ||
      (backfillState.state === null && backfillState.statsCount > 0)
    ) {
      return;
    }

    await this.rebuildSessionStats();
  }

  /**
   * Hands every stored event to `visit` in time order, ties by id. It reads a
   * page at a time because a cursor costs a round trip per event, and stays in
   * one transaction so an event stored meanwhile waits until the walk is done.
   */
  private walkEventsInTimeOrder(
    visit: (event: CollectionEvent) => void,
    onProgress?: StatsRebuildListener,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction([STORE_NAME], "readonly");
      const store = tx.objectStore(STORE_NAME);
      const index = store.index("ts");
      let total = 0;
      let added = 0;
      let reportedAt = 0;
      if (onProgress) {
        const countReq = store.count();
        countReq.onsuccess = () => {
          total = countReq.result;
          onProgress({ step: "adding", done: added, total });
        };
      }

      // Events of the page boundary's timestamp that were already visited.
      let seenAtBoundary = new Set<string>();
      const readPage = (from: number | null, count: number) => {
        const request = index.getAll(
          from === null ? null : IDBKeyRange.lowerBound(from),
          count,
        );
        request.onsuccess = () => {
          const page = request.result as StoredCollectionEvent[];
          const skip = seenAtBoundary;
          const lastTs = page.at(-1)?.ts;
          if (page.length === count && lastTs !== undefined) {
            seenAtBoundary = new Set();
            for (let i = page.length - 1; i >= 0 && page[i].ts === lastTs; i--)
              seenAtBoundary.add(page[i].id);
            // The next page is fetched while this one is added up. It starts
            // with the boundary's events again, so it has to hold more.
            readPage(lastTs, STATS_WALK_PAGE + seenAtBoundary.size);
          }
          for (const stored of page) {
            if (stored.ts === from && skip.has(stored.id)) continue;
            visit(toCollectionEvent(stored));
            added++;
          }
          if (onProgress && added - reportedAt >= REBUILD_PROGRESS_EVERY) {
            reportedAt = added;
            onProgress({ step: "adding", done: added, total });
          }
        };
      };
      readPage(null, STATS_WALK_PAGE);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  /** Rebuild the site and page totals and the active days from every event. */
  private async rebuildSessionStats(
    onProgress?: StatsRebuildListener,
  ): Promise<void> {
    if (!this.db) return;

    await this.writeStatsBackfillState("running");

    if (VERBOSE) {
      console.log("[LocalEventStore] Starting domain stats backfill...");
    }

    // Walk every event once in time order and add it straight into its
    // global, domain and page aggregates. Only the aggregates are held in
    // memory, never the events, so the size of the history does not matter.
    // The ts index orders ties by id, matching a stable sort of store order.
    const groups = new Map<
      string,
      {
        agg: DomainStatsAggregate;
        urls: Set<string>;
        hasNavigation: boolean;
      }
    >();
    // Global, domain and page totals all count the same event.
    let size = 0;
    const addTo = (key: string, domain: string, evt: CollectionEvent) => {
      let group = groups.get(key);
      if (!group) {
        group = {
          agg: LocalEventStore.emptyAggregate(key, domain),
          urls: new Set(),
          hasNavigation: false,
        };
        groups.set(key, group);
      }
      if (evt.type === "navigation") group.hasNavigation = true;
      if (evt.meta?.url) group.urls.add(evt.meta.url);
      LocalEventStore.applyEventsToAggregate(group.agg, [evt], () => size);
    };

    const days = new Map<string, AggregateDay>();
    await this.walkEventsInTimeOrder((evt) => {
      if (this.eventIdsPendingStatsAfterBackfill.has(evt.id)) return;
      size = serializedSize(evt);
      addTo(GLOBAL_STATS_KEY, "", evt);
      const dom = evt.domain || extractDomain(evt.meta?.url);
      if (dom) {
        addTo(domainStatsKey(dom), dom, evt);
        const nUrl = evt.normalizedUrl || normalizeUrl(evt.meta?.url ?? "");
        if (nUrl) addTo(pageStatsKey(dom, nUrl), dom, evt);
      }
      LocalEventStore.addAggregateDay(days, evt);
    }, onProgress);
    if (!groups.has(GLOBAL_STATS_KEY)) {
      groups.set(GLOBAL_STATS_KEY, {
        agg: LocalEventStore.emptyAggregate(GLOBAL_STATS_KEY, ""),
        urls: new Set(),
        hasNavigation: false,
      });
    }

    for (const { domain } of days.values()) {
      const group = groups.get(domainStatsKey(domain));
      if (group) group.agg.activeDayCount++;
    }

    const computed: { agg: DomainStatsAggregate; uniqueUrls: string[] }[] = [];
    for (const { agg, urls, hasNavigation } of groups.values()) {
      const uniqueUrls = hasNavigation ? [...urls] : [];
      agg.uniqueUrlCount = uniqueUrls.length;
      computed.push({ agg, uniqueUrls });
    }

    onProgress?.({ step: "saving", done: 0, total: computed.length });
    const tx = this.db!.transaction(
      [STATS_STORE_NAME, AGGREGATE_URLS_STORE_NAME, AGGREGATE_DAYS_STORE_NAME],
      "readwrite",
    );
    const daysStore = tx.objectStore(AGGREGATE_DAYS_STORE_NAME);
    daysStore.clear();
    for (const day of days.values()) daysStore.put(day);
    const statsStore = tx.objectStore(STATS_STORE_NAME);
    const aggregateUrlsStore = tx.objectStore(AGGREGATE_URLS_STORE_NAME);
    statsStore.clear();
    aggregateUrlsStore.clear();

    for (const { agg, uniqueUrls } of computed) {
      statsStore.put(agg);
      for (const url of uniqueUrls) {
        aggregateUrlsStore.put({
          aggregateKey: agg.key,
          url,
        } satisfies AggregateUrl);
      }
    }
    statsStore.put({
      key: STATS_BACKFILL_STATE_KEY,
      state: "running",
    });
    statsStore.put({
      key: DAYS_BACKFILL_STATE_KEY,
      state: "complete",
    });

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    this.daysBackfillComplete = true;

    if (VERBOSE) {
      console.log(
        `[LocalEventStore] Backfilled domain stats for ${groups.size} keys`,
      );
    }
  }

  /**
   * Query events by domain (extracted from meta.url). With a type, the
   * newest `limit` events of that type, oldest first.
   */
  async queryByDomain(
    domain: string,
    options: QueryOptions = {},
  ): Promise<CollectionEvent[]> {
    await this.ensureInitialized();

    if (VERBOSE)
      console.log(`[LocalEventStore] Querying domain: ${domain}`, options);

    if (options.type) {
      if (await this.eventKeysReady()) {
        return this.queryNewestOfType(
          DOMAIN_TYPE_TS_INDEX,
          domain,
          options.type,
          options,
        );
      }
      // Until event_keys holds the whole history, walk the site's events.
      void this.ensureEventKeysBackfilled().catch((error) =>
        console.error("[LocalEventStore] event_keys backfill failed:", error),
      );
    }

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STORE_NAME], "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const domainIndex = store.index("domain");

      const events: CollectionEvent[] = [];
      const keyRange = IDBKeyRange.only(domain);
      const request = domainIndex.openCursor(keyRange);

      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;

        if (cursor) {
          const evt = cursor.value as StoredCollectionEvent;

          let include = true;
          if (options.type && evt.type !== options.type) include = false;
          if (options.startTs && evt.ts < options.startTs) include = false;
          if (options.endTs && evt.ts > options.endTs) include = false;

          if (include) {
            events.push(toCollectionEvent(evt));
          }

          if (options.limit && events.length >= options.limit) {
            resolve(events);
            return;
          }

          cursor.continue();
        } else {
          events.sort((a, b) => a.ts - b.ts);
          if (VERBOSE)
            console.log(
              `[LocalEventStore] Query complete: ${events.length} events for ${domain}`,
            );
          resolve(events);
        }
      };

      request.onerror = () => {
        console.error("[LocalEventStore] Query error:", request.error);
        reject(request.error);
      };
    });
  }

  /** Updates only a retained image's fingerprint; a deleted event stays deleted. */
  async setImageContentHash(
    id: string,
    src: string,
    contentHash: string,
  ): Promise<boolean> {
    if (!isImageContentHash(contentHash))
      throw new Error("Invalid image fingerprint");
    await this.ensureInitialized();
    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }
      const transaction = this.db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(id);
      let updated = false;
      request.onsuccess = () => {
        const event = request.result as StoredCollectionEvent | undefined;
        const data = event?.data as Partial<ImageScrapData> | undefined;
        if (
          event?.type !== "element" ||
          data?.kind !== "image" ||
          data.src !== src
        )
          return;
        event.data = { ...data, contentHash };
        store.put(event);
        updated = true;
      };
      transaction.oncomplete = () => resolve(updated);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  async queryByType(
    type: CollectionEventType,
    options: Pick<QueryOptions, "limit" | "startTs" | "endTs"> = {},
  ): Promise<CollectionEvent[]> {
    await this.ensureInitialized();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STORE_NAME], "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const typeIndex = store.index("type");
      const request = typeIndex.openCursor(IDBKeyRange.only(type));
      const events: CollectionEvent[] = [];

      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
        if (!cursor) {
          events.sort((a, b) => b.ts - a.ts);
          resolve(
            options.limit === undefined
              ? events
              : events.slice(0, options.limit),
          );
          return;
        }

        const storedEvent = cursor.value as StoredCollectionEvent;
        const afterStart =
          options.startTs === undefined || storedEvent.ts >= options.startTs;
        const beforeEnd =
          options.endTs === undefined || storedEvent.ts <= options.endTs;
        if (afterStart && beforeEnd) {
          events.push(toCollectionEvent(storedEvent));
        }
        cursor.continue();
      };

      request.onerror = () => reject(request.error);
    });
  }

  /** How many events of one type are stored, read from the type index alone. */
  async countEventsOfType(type: CollectionEventType): Promise<number> {
    await this.ensureInitialized();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }
      const request = this.db
        .transaction(STORE_NAME, "readonly")
        .objectStore(STORE_NAME)
        .index("type")
        .count(IDBKeyRange.only(type));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Counts scraps once each, however many days or pages they were met on.
   * Each stored encounter's key leads with the scrap's own identity, so the
   * distinct leads are the distinct scraps; scraps stored without a key
   * count one apiece.
   */
  async countDistinctScraps(): Promise<number> {
    await this.ensureInitialized();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }
      const store = this.db
        .transaction(STORE_NAME, "readonly")
        .objectStore(STORE_NAME);
      const distinct = new Set<string>();
      let keyed = 0;
      let elements: number | undefined;
      let cursorDone = false;
      const finish = () => {
        if (cursorDone && elements !== undefined) {
          resolve(distinct.size + Math.max(0, elements - keyed));
        }
      };
      const countRequest = store
        .index("type")
        .count(IDBKeyRange.only("element"));
      countRequest.onsuccess = () => {
        elements = countRequest.result;
        finish();
      };
      countRequest.onerror = () => reject(countRequest.error);
      const cursorRequest = store.index("canonicalScrapKey").openKeyCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) {
          cursorDone = true;
          finish();
          return;
        }
        keyed += 1;
        distinct.add(scrapIdentityOfEncounterKey(String(cursor.key)));
        cursor.continue();
      };
      cursorRequest.onerror = () => reject(cursorRequest.error);
    });
  }

  async queryEventPage(
    type: CollectionEventType,
    limit: number,
    cursor?: EventPageCursor,
    range?: EventTimeRange,
  ): Promise<EventPage> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
      throw new Error("Event page limit must be between 1 and 1000");
    }
    if (
      range &&
      (!Number.isFinite(range.startTs) ||
        !Number.isFinite(range.endTs) ||
        range.startTs > range.endTs)
    ) {
      throw new Error("Invalid event page time range");
    }
    if (
      cursor &&
      (!Number.isFinite(cursor.ts) || typeof cursor.id !== "string")
    ) {
      throw new Error("Invalid event page cursor");
    }
    await this.ensureInitialized();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }
      const transaction = this.db.transaction(STORE_NAME, "readonly");
      const index = transaction.objectStore(STORE_NAME).index("typeTsId");
      const lower = range ? [type, range.startTs] : [type];
      // `[]` sorts after every id, so the upper key includes all events at endTs.
      const upper = cursor
        ? [type, cursor.ts, cursor.id]
        : range
          ? [type, range.endTs, []]
          : [type, []];
      const keyRange = IDBKeyRange.bound(lower, upper, false, !!cursor);
      const request = index.openKeyCursor(keyRange, "prev");
      let advanced = false;

      request.onsuccess = () => {
        const position = request.result;
        if (position && !advanced) {
          advanced = true;
          // Find the first omitted key without reading each event's payload.
          position.advance(limit);
          return;
        }
        const hasMore = position !== null;
        const pageRange = position
          ? IDBKeyRange.bound(position.key, upper, true, !!cursor)
          : keyRange;
        const pageRequest = index.getAll(pageRange, limit);
        pageRequest.onsuccess = () => {
          const events = (pageRequest.result as StoredCollectionEvent[])
            .reverse()
            .map(toCollectionEvent);
          const sendable = countWithinMessage(events);
          const last = events[sendable - 1];
          resolve({
            events: events.slice(0, sendable),
            nextCursor:
              hasMore || sendable < events.length
                ? { ts: last.ts, id: last.id }
                : null,
          });
        };
        pageRequest.onerror = () => reject(pageRequest.error);
      };
      request.onerror = () => reject(request.error);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  /**
   * The newest `limit` events of one type for a site or page, oldest first.
   * Finds them through event_keys and reads only those events, so a site or
   * page with a long history of other event types costs the same as an empty
   * one. Without a limit, every event of that type in the scope.
   */
  private async queryNewestOfType(
    indexName: typeof DOMAIN_TYPE_TS_INDEX | typeof URL_TYPE_TS_INDEX,
    scope: string,
    type: CollectionEventType,
    options: Pick<QueryOptions, "limit" | "startTs" | "endTs">,
  ): Promise<CollectionEvent[]> {
    const limit =
      options.limit !== undefined && options.limit > 0
        ? Math.floor(options.limit)
        : undefined;

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }
      const transaction = this.db.transaction(
        [EVENT_KEYS_STORE_NAME, STORE_NAME],
        "readonly",
      );
      const index = transaction
        .objectStore(EVENT_KEYS_STORE_NAME)
        .index(indexName);
      const events = transaction.objectStore(STORE_NAME);
      const lower =
        options.startTs !== undefined
          ? [scope, type, options.startTs]
          : [scope, type];
      // `[]` sorts after every number and string, so the upper key includes
      // every event at endTs (or every event of this type in the scope).
      const upper =
        options.endTs !== undefined
          ? [scope, type, options.endTs, []]
          : [scope, type, []];
      const range = IDBKeyRange.bound(lower, upper);

      const readEvents = (ids: IDBValidKey[]) => {
        const found: (StoredCollectionEvent | undefined)[] = new Array(
          ids.length,
        );
        let pending = ids.length;
        if (pending === 0) resolve([]);
        ids.forEach((id, position) => {
          const request = events.get(id);
          request.onsuccess = () => {
            found[position] = request.result as
              | StoredCollectionEvent
              | undefined;
            pending -= 1;
            if (pending > 0) return;
            // A key whose event was deleted reads as undefined and is skipped.
            resolve(
              found
                .filter((event): event is StoredCollectionEvent => !!event)
                .map(toCollectionEvent),
            );
          };
          request.onerror = () => reject(request.error);
        });
      };

      if (limit === undefined) {
        const request = index.getAllKeys(range);
        request.onsuccess = () => readEvents(request.result);
        request.onerror = () => reject(request.error);
        return;
      }

      // Step back `limit` keys from the newest, then read the ids from there
      // forward in one request.
      const keyRequest = index.openKeyCursor(range, "prev");
      let advanced = false;
      keyRequest.onsuccess = () => {
        const position = keyRequest.result;
        if (position && !advanced) {
          advanced = true;
          position.advance(limit);
          return;
        }
        const pageRange = position
          ? IDBKeyRange.bound(position.key, upper, true, false)
          : range;
        const idsRequest = index.getAllKeys(pageRange, limit);
        idsRequest.onsuccess = () => readEvents(idsRequest.result);
        idsRequest.onerror = () => reject(idsRequest.error);
      };
      keyRequest.onerror = () => reject(keyRequest.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  /** Whether event_keys covers every stored event, so reads can use it. */
  private async eventKeysReady(): Promise<boolean> {
    if (this.eventKeysComplete) return true;
    const state = await this.readEventKeysBackfillState();
    if (state?.state === "complete") this.eventKeysComplete = true;
    return this.eventKeysComplete;
  }

  private async readEventKeysBackfillState(): Promise<EventKeysBackfillState | null> {
    await this.ensureInitialized();
    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }
      const request = this.db
        .transaction(EVENT_KEYS_STORE_NAME, "readonly")
        .objectStore(EVENT_KEYS_STORE_NAME)
        .get(EVENT_KEYS_BACKFILL_ID);
      request.onsuccess = () =>
        resolve((request.result as EventKeysBackfillState | undefined) ?? null);
      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Copies every stored event's key into event_keys, a batch at a time, so a
   * long history never holds the database for long. Each batch saves where it
   * reached, so a service worker stopped partway resumes there. Events stored
   * meanwhile write their own keys (addEvents), so the fill only has to reach
   * the end once.
   */
  ensureEventKeysBackfilled(): Promise<void> {
    if (this.eventKeysComplete) return Promise.resolve();
    this.eventKeysBackfillPromise ??= this.backfillEventKeys().finally(() => {
      this.eventKeysBackfillPromise = null;
    });
    return this.eventKeysBackfillPromise;
  }

  private async backfillEventKeys(): Promise<void> {
    let state = await this.readEventKeysBackfillState();
    while (state?.state !== "complete") {
      if (this.eventKeysFillPaused) return;
      const batchStartedAt = Date.now();
      const afterId = state?.afterId;
      const batch = await new Promise<StoredCollectionEvent[]>(
        (resolve, reject) => {
          if (!this.db) {
            reject(new Error("Database not initialized"));
            return;
          }
          const request = this.db
            .transaction(STORE_NAME, "readonly")
            .objectStore(STORE_NAME)
            .getAll(
              afterId === undefined
                ? null
                : IDBKeyRange.lowerBound(afterId, true),
              EVENT_KEYS_BACKFILL_BATCH,
            );
          request.onsuccess = () =>
            resolve(request.result as StoredCollectionEvent[]);
          request.onerror = () => reject(request.error);
        },
      );
      const next: EventKeysBackfillState =
        batch.length < EVENT_KEYS_BACKFILL_BATCH
          ? { id: EVENT_KEYS_BACKFILL_ID, state: "complete" }
          : {
              id: EVENT_KEYS_BACKFILL_ID,
              state: "running",
              afterId: batch[batch.length - 1].id,
            };
      await new Promise<void>((resolve, reject) => {
        if (!this.db) {
          reject(new Error("Database not initialized"));
          return;
        }
        const transaction = this.db.transaction(
          EVENT_KEYS_STORE_NAME,
          "readwrite",
        );
        const keysStore = transaction.objectStore(EVENT_KEYS_STORE_NAME);
        for (const event of batch) keysStore.put(eventKey(event));
        keysStore.put(next);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
      state = next;
      // Rest as long as the batch took, so whatever the person is doing gets
      // at least half of the database's time.
      const restMs = Date.now() - batchStartedAt;
      await new Promise((done) => setTimeout(done, restMs));
    }
    this.eventKeysComplete = true;
  }

  /**
   * Query events by URL (normalized - strips query params and hash). With a
   * type, the newest `limit` events of that type, oldest first.
   */
  async queryByUrl(
    url: string,
    options: QueryOptions = {},
  ): Promise<CollectionEvent[]> {
    await this.ensureInitialized();

    const normalizedUrl = normalizeUrl(url);

    if (options.type) {
      if (await this.eventKeysReady()) {
        return this.queryNewestOfType(
          URL_TYPE_TS_INDEX,
          normalizedUrl,
          options.type,
          options,
        );
      }
      // Until event_keys holds the whole history, walk the page's events.
      void this.ensureEventKeysBackfilled().catch((error) =>
        console.error("[LocalEventStore] event_keys backfill failed:", error),
      );
    }

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STORE_NAME], "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const urlIndex = store.index("normalizedUrl");

      const events: CollectionEvent[] = [];
      const keyRange = IDBKeyRange.only(normalizedUrl);
      const request = urlIndex.openCursor(keyRange);

      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;

        if (cursor) {
          const evt = cursor.value as StoredCollectionEvent;

          let include = true;
          if (options.type && evt.type !== options.type) include = false;
          if (options.startTs && evt.ts < options.startTs) include = false;
          if (options.endTs && evt.ts > options.endTs) include = false;

          if (include) {
            events.push(toCollectionEvent(evt));
          }

          if (options.limit && events.length >= options.limit) {
            resolve(events);
            return;
          }

          cursor.continue();
        } else {
          events.sort((a, b) => a.ts - b.ts);
          resolve(events);
        }
      };

      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Read pre-computed stats from the domain_stats store (O(1) lookup).
   * Pass normalizedUrl to get page-level stats; omit for domain-level.
   */
  async getSessionStats(
    domain: string,
    normalizedUrl?: string,
  ): Promise<DomainStatsAggregate | null> {
    await this.ensureInitialized();
    await this.ensureSessionStatsBackfilled();

    const key = normalizedUrl
      ? pageStatsKey(domain, normalizedUrl)
      : domainStatsKey(domain);

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STATS_STORE_NAME], "readonly");
      const statsStore = transaction.objectStore(STATS_STORE_NAME);
      const request = statsStore.get(key);

      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Read the global (all-domains) aggregate from the domain_stats store (O(1) lookup).
   */
  async getGlobalStats(): Promise<DomainStatsAggregate | null> {
    await this.ensureInitialized();
    await this.ensureSessionStatsBackfilled();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STATS_STORE_NAME], "readonly");
      const statsStore = transaction.objectStore(STATS_STORE_NAME);
      const request = statsStore.get(GLOBAL_STATS_KEY);

      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Read all page-level aggregates for a domain from the domain_stats store.
   * Page keys use the format "domain::normalizedUrl", so we scan the key range
   * ["domain::", "domain::\uffff") to find them.
   */
  async getPageStats(domain: string): Promise<DomainStatsAggregate[]> {
    await this.ensureInitialized();
    await this.ensureSessionStatsBackfilled();

    const prefix = `${domain}::`;
    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STATS_STORE_NAME], "readonly");
      const statsStore = transaction.objectStore(STATS_STORE_NAME);
      const range = IDBKeyRange.bound(prefix, prefix + "\uffff", false, false);
      const results: DomainStatsAggregate[] = [];
      const request = statsStore.openCursor(range);

      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          results.push(cursor.value as DomainStatsAggregate);
          cursor.continue();
        } else {
          resolve(results);
        }
      };
      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Get all domains with stored events
   */
  async getAllDomains(): Promise<
    Array<{
      domain: string;
      eventCount: number;
      lastVisit: number;
      firstVisit: number;
      totalTimeMs: number;
      uniquePageCount: number;
      sessionCount: number;
      activeDayCount: number;
      eventCounts: Record<string, number>;
      latestFaviconUrl?: string;
      recentFocusVisits: number[];
    }>
  > {
    await this.ensureInitialized();
    await this.ensureSessionStatsBackfilled();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STATS_STORE_NAME], "readonly");
      const statsStore = transaction.objectStore(STATS_STORE_NAME);
      const request = statsStore.openCursor();
      const domains: Array<{
        domain: string;
        eventCount: number;
        lastVisit: number;
        firstVisit: number;
        totalTimeMs: number;
        uniquePageCount: number;
        sessionCount: number;
        activeDayCount: number;
        eventCounts: Record<string, number>;
        latestFaviconUrl?: string;
        recentFocusVisits: number[];
      }> = [];

      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;

        if (cursor) {
          const aggregate = cursor.value as DomainStatsAggregate;
          if (
            aggregate.key !== GLOBAL_STATS_KEY &&
            aggregate.domain &&
            !aggregate.key.includes("::")
          ) {
            const eventCounts = aggregate.eventsByType ?? {};
            const eventCount = Object.values(eventCounts).reduce(
              (sum, count) => sum + count,
              0,
            );
            domains.push({
              domain: aggregate.domain,
              eventCount,
              lastVisit: aggregate.lastVisit,
              firstVisit: aggregate.firstVisit,
              totalTimeMs: aggregate.totalTimeMs,
              uniquePageCount: aggregate.uniqueUrlCount,
              sessionCount: aggregate.sessionCount,
              activeDayCount: aggregate.activeDayCount ?? 0,
              eventCounts,
              ...(aggregate.latestFaviconUrl
                ? { latestFaviconUrl: aggregate.latestFaviconUrl }
                : {}),
              recentFocusVisits: aggregate.recentFocusVisits ?? [],
            });
          }

          cursor.continue();
        } else {
          domains.sort((a, b) => b.lastVisit - a.lastVisit);
          resolve(domains);
        }
      };

      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Get retained raw-event storage stats.
   */
  async getStorageStats(): Promise<StorageStats> {
    await this.ensureInitialized();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STORE_NAME], "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const tsIndex = store.index("ts");
      const typeIndex = store.index("type");
      const countsByType: Record<string, number> = {};
      const sampleCountsByType: Record<string, number> = {};
      const sampleSizesByType: Record<string, number> = {};
      let totalEvents = 0;
      let oldestEvent = 0;
      let newestEvent = 0;
      let pendingRequests = 3 + COLLECTION_EVENT_TYPES.length * 2;
      let settled = false;

      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error);
      };

      const complete = () => {
        pendingRequests--;
        if (pendingRequests > 0 || settled) return;

        settled = true;
        const estimatedSizeBytesByType: Record<string, number> = {};
        let estimatedSizeBytes = 0;
        for (const eventType of COLLECTION_EVENT_TYPES) {
          const typeSampleCount = sampleCountsByType[eventType] ?? 0;
          const typeCount = countsByType[eventType] ?? 0;
          if (typeSampleCount === 0 || typeCount === 0) continue;

          const typeSizeBytes = Math.round(
            ((sampleSizesByType[eventType] ?? 0) / typeSampleCount) * typeCount,
          );
          estimatedSizeBytesByType[eventType] = typeSizeBytes;
          estimatedSizeBytes += typeSizeBytes;
        }
        resolve({
          totalEvents,
          estimatedSizeBytes,
          estimatedSizeBytesByType,
          oldestEvent,
          newestEvent,
          countsByType,
        });
      };

      const countRequest = store.count();
      countRequest.onsuccess = () => {
        totalEvents = countRequest.result;
        complete();
      };
      countRequest.onerror = () => fail(countRequest.error);

      const oldestRequest = tsIndex.openCursor();
      oldestRequest.onsuccess = () => {
        oldestEvent =
          (oldestRequest.result?.value as StoredCollectionEvent | undefined)
            ?.ts ?? 0;
        complete();
      };
      oldestRequest.onerror = () => fail(oldestRequest.error);

      const newestRequest = tsIndex.openCursor(null, "prev");
      newestRequest.onsuccess = () => {
        newestEvent =
          (newestRequest.result?.value as StoredCollectionEvent | undefined)
            ?.ts ?? 0;
        complete();
      };
      newestRequest.onerror = () => fail(newestRequest.error);

      for (const eventType of COLLECTION_EVENT_TYPES) {
        const typeCountRequest = typeIndex.count(IDBKeyRange.only(eventType));
        typeCountRequest.onsuccess = () => {
          if (typeCountRequest.result > 0) {
            countsByType[eventType] = typeCountRequest.result;
          }
          complete();
        };
        typeCountRequest.onerror = () => fail(typeCountRequest.error);

        // One read, not a cursor: each cursor step would wait its turn behind
        // whatever else is using the database.
        const typeSampleRequest = typeIndex.getAll(
          IDBKeyRange.only(eventType),
          STORAGE_SIZE_SAMPLE_LIMIT,
        );
        typeSampleRequest.onsuccess = () => {
          const sample = typeSampleRequest.result;
          sampleCountsByType[eventType] = sample.length;
          sampleSizesByType[eventType] = sample.reduce(
            (sum, event) => sum + JSON.stringify(event).length,
            0,
          );
          complete();
        };
        typeSampleRequest.onerror = () => fail(typeSampleRequest.error);
      }

      transaction.onerror = () => fail(transaction.error);
    });
  }

  /**
   * Get all events across all domains, sorted by timestamp ascending
   */
  async getAllEvents(options: QueryOptions = {}): Promise<CollectionEvent[]> {
    await this.ensureInitialized();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STORE_NAME], "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const tsIndex = store.index("ts");

      // Build a key range from startTs/endTs if provided
      let range: IDBKeyRange | null = null;
      if (options.startTs && options.endTs) {
        range = IDBKeyRange.bound(options.startTs, options.endTs);
      } else if (options.startTs) {
        range = IDBKeyRange.lowerBound(options.startTs);
      } else if (options.endTs) {
        range = IDBKeyRange.upperBound(options.endTs);
      }

      // When limited without a date range, iterate newest-first so we
      // return the most recent events rather than the oldest.
      const useReverse = !!options.limit && !range;
      const direction: IDBCursorDirection = useReverse ? "prev" : "next";
      const request = tsIndex.openCursor(range, direction);

      const events: CollectionEvent[] = [];
      const typeSet = options.types ? new Set(options.types) : null;

      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;

        if (cursor) {
          const evt = cursor.value as CollectionEvent;
          let include = true;

          if (options.type && evt.type !== options.type) include = false;
          if (typeSet && !typeSet.has(evt.type)) include = false;

          if (include) {
            events.push(toCollectionEvent(evt));
            if (options.limit && events.length >= options.limit) {
              events.sort((a, b) => a.ts - b.ts);
              resolve(events);
              return;
            }
          }

          cursor.continue();
        } else {
          events.sort((a, b) => a.ts - b.ts);
          resolve(events);
        }
      };

      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Read one page of events in id order, starting after `afterId`. Export
   * walks the whole store this way so no single read or message holds every
   * event. A page of heavy events ends before `limit`. `nextAfterId` is null once the last page has been read.
   */
  async getEventPage(
    afterId: string | null,
    limit: number,
  ): Promise<{ events: CollectionEvent[]; nextAfterId: string | null }> {
    await this.ensureInitialized();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }
      const transaction = this.db.transaction([STORE_NAME], "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const range =
        afterId === null ? null : IDBKeyRange.lowerBound(afterId, true);
      const request = store.openCursor(range);
      const events: CollectionEvent[] = [];
      let pageLength = 0;

      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve({ events, nextAfterId: null });
          return;
        }
        const event = toCollectionEvent(cursor.value as StoredCollectionEvent);
        pageLength += JSON.stringify(event).length;
        if (
          events.length >= limit ||
          (events.length > 0 && pageLength > MAX_EVENTS_MESSAGE_LENGTH)
        ) {
          resolve({ events, nextAfterId: events[events.length - 1].id });
          return;
        }
        events.push(event);
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Read the event subset needed by the walking record without transferring
   * every high-frequency cursor sample to the new-tab page.
   */
  async getWalkingRecordEvents(
    options: Pick<QueryOptions, "startTs" | "endTs">,
  ): Promise<WalkingRecordEventResult> {
    await this.ensureInitialized();

    const { startTs, endTs } = options;
    if (startTs === undefined || endTs === undefined) {
      throw new Error("Walking record event bounds are required");
    }

    const sampleIntervalMs = 5 * 60_000;
    const activityWindowMs = 30_000;
    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STORE_NAME], "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const tsIndex = store.index("ts");
      // Screen time also needs the page events around the period, so a page
      // open across its first or last midnight keeps its time.
      const range = IDBKeyRange.bound(
        startTs - MAX_SESSION_MS,
        endTs + MAX_SESSION_MS,
      );
      const request = tsIndex.openCursor(range);
      const events: CollectionEvent[] = [];
      const sampledCursorWindows = new Set<string>();
      const activityWindowsByUrl = new Map<string, Set<number>>();
      const screenTime = new ScreenTimeSessions();
      const favicons = new Map<string, string>();
      let previousCursorEvent: CollectionEvent | null = null;
      let cursorDistancePx = 0;

      const recordActivity = (event: CollectionEvent) => {
        const url = event.normalizedUrl ?? normalizeUrl(event.meta.url);
        if (!url) return;
        const windowStart =
          startTs +
          Math.floor((event.ts - startTs) / activityWindowMs) *
            activityWindowMs;
        const windows = activityWindowsByUrl.get(url) ?? new Set<number>();
        windows.add(windowStart);
        activityWindowsByUrl.set(url, windows);
      };

      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          const sessions = screenTime.between(startTs, endTs);
          const visitedDomains = new Set(
            sessions.map((session) => extractDomain(session.url)),
          );
          resolve({
            events,
            cursorDistancePx,
            activity: [...activityWindowsByUrl].map(([url, windowStarts]) => ({
              url,
              windowStarts: [...windowStarts].sort((a, b) => a - b),
            })),
            sessions,
            favicons: Object.fromEntries(
              [...favicons].filter(([domain]) => visitedDomains.has(domain)),
            ),
          });
          return;
        }

        const storedEvent = cursor.value as StoredCollectionEvent;
        if (storedEvent.type === "navigation") screenTime.add(storedEvent);
        if (storedEvent.ts < startTs || storedEvent.ts > endTs) {
          cursor.continue();
          return;
        }
        const event = toCollectionEvent(storedEvent);

        if (event.type === "navigation") {
          const data = event.data as NavigationEventData;
          if (data.event === "focus") {
            const faviconUrl = data.favicon_url;
            if (
              typeof faviconUrl === "string" &&
              faviconUrl.length > 0 &&
              faviconUrl.length <= AGGREGATE_FAVICON_URL_LENGTH_LIMIT
            ) {
              try {
                const parsed = new URL(faviconUrl);
                if (
                  parsed.protocol === "https:" ||
                  parsed.protocol === "http:" ||
                  parsed.protocol === "data:"
                ) {
                  favicons.set(extractDomain(event.meta.url), faviconUrl);
                }
              } catch {
                // Ignore malformed favicon metadata from the visited page.
              }
            }
            events.push({
              ...event,
              data: { event: data.event },
            });
          }
          if (data.event === "popstate") recordActivity(event);
        } else if (event.type === "cursor") {
          const data = event.data as CursorEventData;
          if (
            data.event === "move" ||
            data.event === "click" ||
            data.event === "hold" ||
            data.event === undefined
          ) {
            recordActivity(event);
          }
          if (data.event === "move" || data.event === undefined) {
            if (previousCursorEvent) {
              const previous = previousCursorEvent.data as CursorEventData;
              const previousUrl =
                previousCursorEvent.normalizedUrl ??
                normalizeUrl(previousCursorEvent.meta.url);
              const currentUrl =
                event.normalizedUrl ?? normalizeUrl(event.meta.url);
              if (
                previousUrl === currentUrl &&
                event.ts - previousCursorEvent.ts <= 5_000 &&
                Number.isFinite(previous.x) &&
                Number.isFinite(previous.y) &&
                Number.isFinite(data.x) &&
                Number.isFinite(data.y)
              ) {
                const width = event.meta.vw || previousCursorEvent.meta.vw;
                const height = event.meta.vh || previousCursorEvent.meta.vh;
                const dx = (data.x - previous.x) * width;
                const dy = (data.y - previous.y) * height;
                cursorDistancePx += Math.sqrt(dx * dx + dy * dy);
              }
            }
            previousCursorEvent = event;
          }

          const sampleWindow = Math.floor(
            (event.ts - startTs) / sampleIntervalMs,
          );
          const page = event.normalizedUrl ?? normalizeUrl(event.meta.url);
          const sampleKey = `cursor:${page}:${sampleWindow}`;
          if (!sampledCursorWindows.has(sampleKey)) {
            sampledCursorWindows.add(sampleKey);
            events.push(event);
          }
        } else if (event.type === "viewport") {
          const data = event.data as {
            event?: unknown;
            scrollDistancePx?: unknown;
          };
          if (
            data.event === "scroll" &&
            typeof data.scrollDistancePx === "number" &&
            data.scrollDistancePx > 0
          ) {
            recordActivity(event);
          }
        } else if (event.type === "keyboard") {
          recordActivity(event);
        }

        cursor.continue();
      };

      request.onerror = () => reject(request.error);
    });
  }

  async getWalkingRecordFavicons(
    domains: string[],
  ): Promise<Record<string, string>> {
    await this.ensureInitialized();

    const requestedDomains = [
      ...new Set(domains.filter((domain) => domain.length > 0)),
    ];
    if (requestedDomains.length > WALKING_RECORD_FAVICON_DOMAIN_LIMIT) {
      throw new Error("Walking record favicon domain limit exceeded");
    }
    if (requestedDomains.length === 0) return {};

    if (!this.db) {
      throw new Error("Database not initialized");
    }

    const transaction = this.db.transaction([STORE_NAME], "readonly");
    const domainIndex = transaction.objectStore(STORE_NAME).index("domain");
    const entries = await Promise.all(
      requestedDomains.map(
        (domain) =>
          new Promise<[string, string] | null>((resolve, reject) => {
            const request = domainIndex.openCursor(IDBKeyRange.only(domain));
            let latest: { ts: number; url: string } | null = null;

            request.onsuccess = () => {
              const cursor = request.result;
              if (!cursor) {
                resolve(latest ? [domain, latest.url] : null);
                return;
              }

              const event = cursor.value as StoredCollectionEvent;
              if (event.type === "navigation") {
                const faviconUrl = (event.data as NavigationEventData)
                  .favicon_url;
                if (
                  typeof faviconUrl === "string" &&
                  faviconUrl.length <=
                    WALKING_RECORD_FAVICON_URL_LENGTH_LIMIT &&
                  event.ts > (latest?.ts ?? -Infinity)
                ) {
                  try {
                    const parsed = new URL(faviconUrl);
                    if (
                      parsed.protocol === "https:" ||
                      parsed.protocol === "http:" ||
                      parsed.protocol === "data:"
                    ) {
                      latest = { ts: event.ts, url: faviconUrl };
                    }
                  } catch {
                    // Ignore malformed favicon metadata from the visited page.
                  }
                }
              }
              cursor.continue();
            };
            request.onerror = () => reject(request.error);
          }),
      ),
    );

    return Object.fromEntries(
      entries.filter((entry): entry is [string, string] => entry !== null),
    );
  }

  /**
   * Extract representative cursor paths for cards and animated playback.
   * Card paths are simplified more heavily; playback keeps original timestamps.
   */
  async getWalkingRecordMovement(
    targets: WalkingRecordTraceTarget[],
  ): Promise<WalkingRecordMovement> {
    await this.ensureInitialized();

    if (targets.length > 16) {
      throw new Error("Walking record movement target limit exceeded");
    }
    if (targets.length === 0) {
      return { traces: [], landscapePaths: [] };
    }

    for (const target of targets) {
      if (
        !target.id ||
        !Number.isFinite(target.startTs) ||
        !Number.isFinite(target.endTs) ||
        target.endTs < target.startTs
      ) {
        throw new Error("Walking record movement target is invalid");
      }
    }

    const collectors = new Map(
      targets.map((target) => [
        target.id,
        {
          target,
          normalizedUrl: normalizeUrl(target.url),
          paths: [] as TimedTracePoint[][],
          currentPath: [] as TimedTracePoint[],
        },
      ]),
    );

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STORE_NAME], "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const tsIndex = store.index("ts");
      let remainingCollectors = collectors.size;

      const finish = () => {
        const completed = [...collectors.values()].map((collector) => {
          if (collector.currentPath.length >= 2) {
            collector.paths.push(collector.currentPath);
          }

          const rankedPaths = collector.paths
            .map((points, index) => ({
              points,
              index,
              distance: tracePathDistance(points),
            }))
            .filter(({ points }) => points.length >= 2)
            .sort((a, b) => b.distance - a.distance);

          const selectedPaths = rankedPaths
            .slice(0, 3)
            .sort((a, b) => a.index - b.index);
          const paths = selectedPaths.map(({ points }) =>
            simplifyTracePath(points),
          );
          const landscapePaths = evenlySpacedPaths(
            rankedPaths
              .slice(0, LANDSCAPE_SOURCE_PATH_LIMIT)
              .sort((a, b) => a.index - b.index)
              .flatMap(({ points }) => splitLandscapePath(points)),
            LANDSCAPE_SEGMENTS_PER_TARGET,
          ).map((points) => points.map(({ event }) => event));

          return {
            trace: { targetId: collector.target.id, paths },
            landscapePaths,
          };
        });
        resolve({
          traces: completed.map(({ trace }) => trace),
          landscapePaths: completed
            .flatMap(({ landscapePaths }) => landscapePaths)
            .filter((path) => path.length >= 2),
        });
      };

      for (const collector of collectors.values()) {
        const request = tsIndex.openCursor(
          IDBKeyRange.bound(collector.target.startTs, collector.target.endTs),
        );

        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) {
            remainingCollectors -= 1;
            if (remainingCollectors === 0) finish();
            return;
          }

          const event = cursor.value as StoredCollectionEvent;
          if (event.type === "cursor") {
            const data = event.data as CursorEventData;
            const eventUrl =
              event.normalizedUrl ?? normalizeUrl(event.meta.url);

            if (
              eventUrl === collector.normalizedUrl &&
              (data.event === "move" || data.event === undefined) &&
              Number.isFinite(data.x) &&
              Number.isFinite(data.y)
            ) {
              const point: TimedTracePoint = {
                x: Math.max(0, Math.min(1, data.x)),
                y: Math.max(0, Math.min(1, data.y)),
                ts: event.ts,
                event: toCollectionEvent(event),
              };
              const previous = collector.currentPath.at(-1);

              if (previous && point.ts - previous.ts > 5_000) {
                if (
                  collector.currentPath.length >= 2 &&
                  collector.paths.length < 256
                ) {
                  collector.paths.push(collector.currentPath);
                }
                collector.currentPath = [];
              }

              const lastAccepted = collector.currentPath.at(-1);
              if (
                !lastAccepted ||
                squaredDistance(lastAccepted, point) >= 0.000004 ||
                point.ts - lastAccepted.ts >= 500
              ) {
                collector.currentPath.push(point);
              }

              if (collector.currentPath.length >= 1_024) {
                const lastPoint = collector.currentPath.at(-1)!;
                collector.currentPath = collector.currentPath.filter(
                  (_, index) => index % 2 === 0,
                );
                if (collector.currentPath.at(-1) !== lastPoint) {
                  collector.currentPath.push(lastPoint);
                }
              }
            }
          }

          cursor.continue();
        };

        request.onerror = () => reject(request.error);
      }
    });
  }

  /**
   * Count events grouped by calendar day (YYYY-MM-DD) across all domains.
   * Uses the ts index to iterate chronologically without loading full event objects.
   */
  async countEventsByDay(): Promise<Map<string, number>> {
    await this.ensureInitialized();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STORE_NAME], "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const tsIndex = store.index("ts");
      const request = tsIndex.openKeyCursor();

      const counts = new Map<string, number>();

      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursor>).result;
        if (cursor) {
          // Use local timezone so day labels match local midnight boundaries
          const d = new Date(cursor.key as number);
          const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
          counts.set(day, (counts.get(day) ?? 0) + 1);
          cursor.continue();
        } else {
          resolve(counts);
        }
      };

      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Compute screen time by pairing focus→blur navigation events.
   */
  async getScreenTime(
    options: Pick<QueryOptions, "startTs" | "endTs"> = {},
  ): Promise<ScreenTimeResult> {
    await this.ensureInitialized();

    const { startTs, endTs } = options;
    // Pages open across either bound pair up with events beyond it.
    const navEvents = await this.queryByType("navigation", {
      ...(startTs === undefined ? {} : { startTs: startTs - MAX_SESSION_MS }),
      ...(endTs === undefined ? {} : { endTs: endTs + MAX_SESSION_MS }),
    });
    navEvents.sort((a, b) => a.ts - b.ts);

    const screenTime = new ScreenTimeSessions();
    for (const event of navEvents) screenTime.add(event);
    const sessions = screenTime.between(startTs, endTs);

    const totalMs = sessions.reduce((sum, s) => sum + s.durationMs, 0);
    return { totalMs, sessions };
  }

  /**
   * Add a batch of events using ID upserts and canonical scrap deduplication.
   * Incrementally updates aggregates for accepted events. With keepHeld, an
   * event already stored under the same id is left as it is. With skipKeys,
   * event_keys is left for the background fill, which must already be marked
   * as unfinished.
   */
  async addEvents(
    events: CollectionEvent[],
    options: {
      updateStats?: boolean;
      keepHeld?: boolean;
      skipKeys?: boolean;
    } = {},
  ): Promise<CollectionEvent[]> {
    await this.ensureInitialized();

    if (events.length === 0) return [];

    // An import skips per-batch aggregate work and rebuilds once at the end.
    const updateStats = options.updateStats ?? true;
    const canUpdateStats =
      !updateStats || (await this.canUpdateStatsIncrementally());

    const storedEventsById = new Map<string, StoredCollectionEvent>();
    // A collection batch normally comes from one page. Never reuse metadata
    // supplied by an event for another event, even when their URLs match.
    let lastPage:
      | { url: string; domain: string; normalizedUrl: string }
      | undefined;
    for (const event of events) {
      const storedEvent = prepareStoredEvent(event);
      const url = storedEvent.meta?.url;
      if (url && (!storedEvent.domain || !storedEvent.normalizedUrl)) {
        if (lastPage?.url !== url) {
          lastPage = {
            url,
            domain: extractDomain(url),
            normalizedUrl: normalizeUrl(url),
          };
        }
        storedEvent.domain ||= lastPage.domain;
        storedEvent.normalizedUrl ||= lastPage.normalizedUrl;
      }
      if (storedEvent.type === "element") {
        const canonicalScrapKey = getScrapEncounterKey(
          storedEvent.domain ?? "",
          storedEvent.data,
          storedEvent.meta.url,
          storedEvent.ts,
          storedEvent.meta.tz,
        );
        if (canonicalScrapKey !== undefined) {
          storedEvent.canonicalScrapKey = canonicalScrapKey;
        }
      }
      storedEventsById.set(storedEvent.id, storedEvent);
    }
    const canonicalScrapKeys = new Set<string>();
    const storedEvents = [...storedEventsById.values()].filter((event) => {
      if (event.canonicalScrapKey === undefined) return true;
      if (canonicalScrapKeys.has(event.canonicalScrapKey)) return false;
      canonicalScrapKeys.add(event.canonicalScrapKey);
      return true;
    });
    let eventsForStats: CollectionEvent[] = [];

    if (!canUpdateStats) {
      eventsForStats = storedEvents.map(toCollectionEvent);
      this.queueEventsForStatsAfterBackfill(eventsForStats);
    }

    // Write events to the main store
    try {
      const insertedEvents = await new Promise<StoredCollectionEvent[]>(
        (resolve, reject) => {
          if (!this.db) {
            reject(new Error("Database not initialized"));
            return;
          }

          const transaction = this.db.transaction(
            options.skipKeys
              ? [STORE_NAME]
              : [STORE_NAME, EVENT_KEYS_STORE_NAME],
            "readwrite",
          );
          const evtStore = transaction.objectStore(STORE_NAME);
          const keysStore = options.skipKeys
            ? null
            : transaction.objectStore(EVENT_KEYS_STORE_NAME);
          const canonicalScrapIndex = evtStore.index("canonicalScrapKey");
          const insertedEvents: StoredCollectionEvent[] = [];

          transaction.oncomplete = () => resolve(insertedEvents);
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);

          const putEvent = (event: StoredCollectionEvent) => {
            evtStore.put(event);
            keysStore?.put(eventKey(event));
          };
          const writeEvent = (event: StoredCollectionEvent) => {
            if (!canUpdateStats) {
              putEvent(event);
              insertedEvents.push(event);
              return;
            }

            const getKeyRequest = evtStore.getKey(event.id);
            getKeyRequest.onsuccess = () => {
              if (getKeyRequest.result === undefined) {
                insertedEvents.push(event);
              }
              putEvent(event);
            };
          };
          const writeUnlessScrapHeld = (
            event: StoredCollectionEvent,
            write: (event: StoredCollectionEvent) => void,
          ) => {
            if (event.canonicalScrapKey === undefined) {
              write(event);
              return;
            }
            const canonicalKeyRequest = canonicalScrapIndex.getKey(
              event.canonicalScrapKey,
            );
            canonicalKeyRequest.onsuccess = () => {
              if (canonicalKeyRequest.result === undefined) write(event);
            };
          };

          if (options.keepHeld) {
            LocalEventStore.heldIds(evtStore, storedEvents, (held) => {
              for (const event of storedEvents) {
                if (held.has(event.id)) continue;
                writeUnlessScrapHeld(event, (kept) => {
                  putEvent(kept);
                  insertedEvents.push(kept);
                });
              }
            });
            return;
          }
          for (const event of storedEvents) {
            writeUnlessScrapHeld(event, writeEvent);
          }
        },
      );

      if (!canUpdateStats) {
        const insertedEventIds = new Set(
          insertedEvents.map((event) => event.id),
        );
        this.removeEventsQueuedForStatsAfterBackfill(
          eventsForStats.filter((event) => !insertedEventIds.has(event.id)),
        );
      }
      eventsForStats = insertedEvents.map(toCollectionEvent);
    } catch (e) {
      if (!canUpdateStats) {
        this.removeEventsQueuedForStatsAfterBackfill(eventsForStats);
      }
      throw e;
    }

    if (!canUpdateStats) {
      this.ensureSessionStatsBackfilled().catch((e) =>
        console.error("[LocalEventStore] Session stats backfill failed:", e),
      );
      return eventsForStats;
    }
    if (!updateStats) return eventsForStats;

    // Update domain aggregates in a separate transaction so a stats
    // failure never blocks event storage
    if (eventsForStats.length > 0) {
      const eventsByDomain =
        LocalEventStore.groupEventsByDomain(eventsForStats);
      try {
        await this.updateDomainStats(eventsForStats, eventsByDomain);
      } catch (e) {
        console.error("[LocalEventStore] Failed to update domain stats:", e);
      }

      try {
        await this.upsertAggregateDays(eventsForStats);
      } catch (e) {
        console.error("[LocalEventStore] Failed to update active days:", e);
      }
    }
    return eventsForStats;
  }

  /**
   * Which of these events' ids the store already holds. An export lists events
   * in id order, so a batch of it spans few held ids and one ranged read
   * answers for all of them. A batch whose range holds much more than itself
   * is looked up id by id instead.
   */
  private static heldIds(
    store: IDBObjectStore,
    events: StoredCollectionEvent[],
    done: (held: Set<string>) => void,
  ): void {
    if (events.length === 0) return;
    let first = events[0].id;
    let last = events[0].id;
    for (const { id } of events) {
      if (id < first) first = id;
      if (id > last) last = id;
    }
    const limit = events.length * 2;
    const rangeRequest = store.getAllKeys(
      IDBKeyRange.bound(first, last),
      limit + 1,
    );
    rangeRequest.onsuccess = () => {
      const inRange = rangeRequest.result as string[];
      if (inRange.length <= limit) {
        done(new Set(inRange));
        return;
      }
      const held = new Set<string>();
      let waiting = events.length;
      for (const { id } of events) {
        const request = store.getKey(id);
        request.onsuccess = () => {
          if (request.result !== undefined) held.add(id);
          waiting--;
          if (waiting === 0) done(held);
        };
      }
    };
  }

  /**
   * Rebuild aggregates after importing event history from a file. Returns the
   * events that were newly stored; events already held under the same id or
   * canonical scrap key are left as they were and omitted.
   */
  async addImportedEvents(
    events: CollectionEvent[],
  ): Promise<CollectionEvent[]> {
    const stored = await this.addImportedEventBatch(events);
    this.resumeEventKeysFill();
    await this.rebuildStatsAfterImport();
    return stored;
  }

  /**
   * Store one batch of a larger import without touching aggregates. Returns the
   * newly stored events. Call finishImport once the last batch is in, or after
   * the import fails partway.
   *
   * Imported events are marked as uploaded. The browser that recorded them
   * already sent what was shared there, and the file doesn't say which of the
   * rest was kept private, so none of it is sent from here. Events already
   * held keep their own upload state.
   *
   * `importSize` is how many events the whole import holds, when known. An
   * import larger than the history already here leaves event_keys to the
   * background fill, which takes about half the time off storing it.
   */
  async addImportedEventBatch(
    events: CollectionEvent[],
    importSize = 0,
  ): Promise<CollectionEvent[]> {
    this.importBatchesStoring++;
    try {
      return await this.storeImportedEventBatch(events, importSize);
    } finally {
      this.importBatchesStoring--;
      this.importStillRunning();
    }
  }

  /**
   * Keeps the event_keys fill waiting for a large import. The page running the
   * import can be closed or reloaded without a word, so the fill resumes by
   * itself once neither a batch nor this call has come for a while. If the
   * import was only slow, its next batch pauses the fill again.
   */
  importStillRunning(): void {
    this.stopImportExpiry();
    if (!this.eventKeysFillPaused) return;
    this.importExpiry = setTimeout(() => {
      this.importExpiry = null;
      // A batch still being stored starts the wait again when it is done.
      if (this.importBatchesStoring === 0) this.resumeEventKeysFill();
    }, IMPORT_SILENCE_MS);
  }

  private stopImportExpiry(): void {
    if (this.importExpiry !== null) clearTimeout(this.importExpiry);
    this.importExpiry = null;
  }

  private async storeImportedEventBatch(
    events: CollectionEvent[],
    importSize: number,
  ): Promise<CollectionEvent[]> {
    // Settle both backfills first so marking them stale below cannot start a
    // second rebuild while the import is still storing batches.
    await this.ensureSessionStatsBackfilled();
    await this.ensureAggregateDaysBackfilled();
    this.importKeysChoice ??= this.leaveKeysToFill(importSize).catch(
      (error) => {
        this.resumeEventKeysFill();
        throw error;
      },
    );
    const skipKeys = await this.importKeysChoice;
    const stored = await this.addEvents(
      events.map((event) => ({ ...event, uploaded: true })),
      { updateStats: false, keepHeld: true, skipKeys },
    );
    if (stored.length > 0 && !this.importStatsStale) {
      // Persist the gap so the next start rebuilds if this import never finishes.
      await this.writeStatsBackfillState("running");
      await this.writeDaysBackfillState("running");
      this.importStatsStale = true;
    }
    return stored;
  }

  /**
   * Decides whether an import skips event_keys. Skipping restarts the fill
   * over the whole history, so it is only worth it when most of that history
   * is the import itself.
   */
  private async leaveKeysToFill(importSize: number): Promise<boolean> {
    const held = await this.getGlobalStats();
    const heldEvents = Object.values(held?.eventsByType ?? {}).reduce(
      (sum, count) => sum + count,
      0,
    );
    if (importSize <= heldEvents) return false;

    this.eventKeysFillPaused = true;
    await this.eventKeysBackfillPromise?.catch(() => {});
    await this.restartEventKeysFill();
    return true;
  }

  private async restartEventKeysFill(): Promise<void> {
    this.eventKeysComplete = false;
    await new Promise<void>((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }
      const transaction = this.db.transaction(
        EVENT_KEYS_STORE_NAME,
        "readwrite",
      );
      transaction.objectStore(EVENT_KEYS_STORE_NAME).put({
        id: EVENT_KEYS_BACKFILL_ID,
        state: "running",
      } satisfies EventKeysBackfillState);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  /** Lets the event_keys fill run again once an import has stored its events. */
  private resumeEventKeysFill(): void {
    this.stopImportExpiry();
    this.importKeysChoice = null;
    if (!this.eventKeysFillPaused) return;
    this.eventKeysFillPaused = false;
    this.ensureEventKeysBackfilled().catch((e) =>
      console.error("[LocalEventStore] Filling event keys failed:", e),
    );
  }

  /**
   * Rebuild the aggregates if an import, this one or an earlier one that
   * failed, stored events they do not count yet. Returns whether it rebuilt.
   */
  async finishImport(onProgress?: StatsRebuildListener): Promise<boolean> {
    this.stopImportExpiry();
    await this.ensureInitialized();
    const stale =
      this.importStatsStale ||
      (await this.readBackfillState(STATS_BACKFILL_STATE_KEY)) === "running" ||
      (await this.readDaysBackfillState()) === "running";
    try {
      if (stale) await this.rebuildStatsAfterImport(onProgress);
    } finally {
      this.resumeEventKeysFill();
    }
    return stale;
  }

  /** Recompute every aggregate from the stored events after an import. */
  async rebuildStatsAfterImport(
    onProgress?: StatsRebuildListener,
  ): Promise<void> {
    await this.rebuildSessionStats(onProgress);
    await this.writeStatsBackfillState("complete");
    this.statsBackfillComplete = true;
    this.importStatsStale = false;
  }

  /**
   * Store history the other copy of the extension on this iPhone recorded,
   * marked as uploaded because that copy uploads its own. Most passes bring
   * nothing new, so the aggregates are rebuilt only when something was stored.
   * That copy's file also holds what it took from here, and those events keep
   * their own upload state.
   */
  async addSyncedEvents(events: CollectionEvent[]): Promise<CollectionEvent[]> {
    await this.ensureSessionStatsBackfilled();
    const stored = await this.addEvents(
      events.map((event) => ({ ...event, uploaded: true })),
      { keepHeld: true },
    );
    if (stored.length === 0) return stored;
    await this.rebuildSessionStats();
    await this.writeStatsBackfillState("complete");
    this.statsBackfillComplete = true;
    return stored;
  }

  /** Store server-restored history as uploaded before rebuilding aggregates. */
  async addRestoredEvents(events: CollectionEvent[]): Promise<void> {
    await this.addImportedEvents(events);
  }

  private static emptyAggregate(
    key: string,
    domain: string,
  ): DomainStatsAggregate {
    return {
      key,
      domain,
      totalTimeMs: 0,
      hourBuckets: new Array(24).fill(0),
      sessionCount: 0,
      pendingFocusTs: null,
      pendingFocusUrl: "",
      eventsByType: {},
      storageSizeBytes: 0,
      firstVisit: 0,
      lastVisit: 0,
      uniqueUrlCount: 0,
      activeDayCount: 0,
    };
  }

  private static groupEventsByDomain(
    events: CollectionEvent[],
  ): Map<string, CollectionEvent[]> {
    const eventsByDomain = new Map<string, CollectionEvent[]>();
    for (const event of events) {
      if (!event.domain) continue;
      if (!eventsByDomain.has(event.domain)) {
        eventsByDomain.set(event.domain, []);
      }
      eventsByDomain.get(event.domain)!.push(event);
    }
    return eventsByDomain;
  }

  private static uniqueUrlsForEvents(events: CollectionEvent[]): string[] {
    if (!events.some((event) => event.type === "navigation")) {
      return [];
    }

    const uniqueUrls = new Set<string>();
    for (const event of events) {
      if (event.meta?.url) {
        uniqueUrls.add(event.meta.url);
      }
    }
    return [...uniqueUrls];
  }

  /**
   * Apply a batch of events to a single aggregate, mutating it in place.
   */
  private static applyEventsToAggregate(
    agg: DomainStatsAggregate,
    events: CollectionEvent[],
    sizeOf: (event: CollectionEvent) => number = serializedSize,
  ): void {
    agg.storageSizeBytes ??= 0;

    for (const evt of events) {
      const previousLastVisit = agg.lastVisit;
      agg.eventsByType[evt.type] = (agg.eventsByType[evt.type] ?? 0) + 1;
      agg.storageSizeBytes += sizeOf(evt);
      if (agg.firstVisit === 0 || evt.ts < agg.firstVisit) {
        agg.firstVisit = evt.ts;
      }
      if (evt.ts > agg.lastVisit) {
        agg.lastVisit = evt.ts;
      }

      if (evt.type === "navigation") {
        const d = evt.data as NavigationEventData;
        if (d.event === "focus") {
          if (agg.domain && !agg.key.includes("::")) {
            const faviconUrl = d.favicon_url;
            if (
              typeof faviconUrl === "string" &&
              faviconUrl.length > 0 &&
              faviconUrl.length <= AGGREGATE_FAVICON_URL_LENGTH_LIMIT
            ) {
              agg.latestFaviconUrl = faviconUrl;
            }

            const visitDay = localDayKey(evt.ts, evt.meta.tz);
            const recentVisits =
              agg.recentFocusVisits ??
              (previousLastVisit > 0 && previousLastVisit < evt.ts
                ? [previousLastVisit]
                : []);
            agg.recentFocusVisits = [
              evt.ts,
              ...recentVisits.filter(
                (timestamp) => localDayKey(timestamp, evt.meta.tz) !== visitDay,
              ),
            ].slice(0, RECENT_FOCUS_VISIT_LIMIT);
          }

          beginVisit(agg, evt.ts);
          agg.pendingFocusUrl = evt.meta?.url ?? "";
        } else if (d.event === "blur" || d.event === "beforeunload") {
          const visit = endVisit(agg, evt.ts);
          if (
            visit &&
            visit.durationMs >= 1000 &&
            visit.durationMs <= MAX_SESSION_MS
          ) {
            agg.totalTimeMs += visit.durationMs;
            agg.sessionCount++;
            const hour = new Date(visit.focusTs).getHours();
            agg.hourBuckets[hour] += visit.durationMs;
          }
          if (agg.pendingFocusTs === null) agg.pendingFocusUrl = "";
        }
      }
    }

    if (agg.key === GLOBAL_STATS_KEY) {
      LocalEventStore.applyEventsToMilestoneActivity(agg, events);
    }
  }

  private static applyEventsToMilestoneActivity(
    agg: DomainStatsAggregate,
    events: CollectionEvent[],
  ): void {
    for (const evt of [...events].sort((a, b) => a.ts - b.ts)) {
      const eventDay = localDayKey(evt.ts, evt.meta.tz);
      if (
        agg.milestoneActivity &&
        eventDay < agg.milestoneActivity.localDayKey
      ) {
        continue;
      }
      if (agg.milestoneActivity?.localDayKey !== eventDay) {
        agg.milestoneActivity = {
          localDayKey: eventDay,
          cursorDistancePx: 0,
          lastCursorPosition: null,
          screenTimeMs: 0,
          pendingFocusTs: null,
        };
      }

      const activity = agg.milestoneActivity;
      if (evt.type === "cursor") {
        const data = evt.data as CursorEventData;
        if (
          data.event === "move" &&
          Number.isFinite(data.x) &&
          Number.isFinite(data.y)
        ) {
          if (activity.lastCursorPosition) {
            const dx = (data.x - activity.lastCursorPosition.x) * 1920;
            const dy = (data.y - activity.lastCursorPosition.y) * 1080;
            activity.cursorDistancePx += Math.sqrt(dx * dx + dy * dy);
          }
          activity.lastCursorPosition = { x: data.x, y: data.y };
        }
      } else if (evt.type === "navigation") {
        const data = evt.data as NavigationEventData;
        if (data.event === "focus") {
          beginVisit(activity, evt.ts);
        } else if (data.event === "blur" || data.event === "beforeunload") {
          const visit = endVisit(activity, evt.ts);
          activity.screenTimeMs += Math.max(0, visit?.durationMs ?? 0);
        }
      }
    }
  }

  /**
   * Incrementally update both domain-level and page-level aggregates.
   */
  private async updateDomainStats(
    events: CollectionEvent[],
    eventsByDomain: Map<string, CollectionEvent[]>,
  ): Promise<void> {
    // Collect all aggregate keys we need to read/write (global + domain + page)
    const keyToEvents = new Map<
      string,
      { domain: string; events: CollectionEvent[] }
    >();

    // Global aggregate: receives ALL events from every domain
    keyToEvents.set(GLOBAL_STATS_KEY, { domain: "", events });

    for (const [dom, domainEvents] of eventsByDomain) {
      // Domain-level aggregate
      const dKey = domainStatsKey(dom);
      if (!keyToEvents.has(dKey)) {
        keyToEvents.set(dKey, { domain: dom, events: [] });
      }
      keyToEvents.get(dKey)!.events.push(...domainEvents);

      // Page-level aggregates: group by normalizedUrl
      for (const evt of domainEvents) {
        const nUrl =
          (evt as any).normalizedUrl || normalizeUrl(evt.meta?.url ?? "");
        if (!nUrl) continue;
        const pKey = pageStatsKey(dom, nUrl);
        if (!keyToEvents.has(pKey)) {
          keyToEvents.set(pKey, { domain: dom, events: [] });
        }
        keyToEvents.get(pKey)!.events.push(evt);
      }
    }

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction(
        [STATS_STORE_NAME, AGGREGATE_URLS_STORE_NAME],
        "readwrite",
      );
      const statsStore = transaction.objectStore(STATS_STORE_NAME);
      const aggregateUrlsStore = transaction.objectStore(
        AGGREGATE_URLS_STORE_NAME,
      );

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);

      // Global, domain and page stats all count the same event.
      const sizes = new Map<CollectionEvent, number>();
      const sizeOf = (event: CollectionEvent) => {
        let size = sizes.get(event);
        if (size === undefined) {
          size = serializedSize(event);
          sizes.set(event, size);
        }
        return size;
      };
      for (const [key, { domain, events }] of keyToEvents) {
        const getReq = statsStore.get(key);
        getReq.onsuccess = () => {
          const agg: DomainStatsAggregate =
            getReq.result ?? LocalEventStore.emptyAggregate(key, domain);

          LocalEventStore.applyEventsToAggregate(agg, events, sizeOf);
          const uniqueUrls = LocalEventStore.uniqueUrlsForEvents(events);
          if (uniqueUrls.length === 0) {
            statsStore.put(agg);
            return;
          }

          let pendingUrlReads = uniqueUrls.length;
          let addedUrlCount = 0;
          const finishUrlRead = () => {
            pendingUrlReads--;
            if (pendingUrlReads > 0) return;

            agg.uniqueUrlCount += addedUrlCount;
            statsStore.put(agg);
          };

          for (const url of uniqueUrls) {
            const getUrlRequest = aggregateUrlsStore.getKey([key, url]);
            getUrlRequest.onsuccess = () => {
              if (getUrlRequest.result === undefined) {
                aggregateUrlsStore.put({
                  aggregateKey: key,
                  url,
                } satisfies AggregateUrl);
                addedUrlCount++;
              }
              finishUrlRead();
            };
          }
        };
      }
    });
  }

  /**
   * Get events that have not yet been uploaded (uploaded !== true)
   */
  async getPendingEvents(limit: number): Promise<CollectionEvent[]> {
    if (!(limit > 0)) return [];
    await this.ensureInitialized();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STORE_NAME], "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const uploadStateIndex = store.index("uploadState");
      // A bounded getAll preserves index order without one callback per row.
      const request = uploadStateIndex.getAll(
        IDBKeyRange.only(UPLOAD_STATE_PENDING),
        Math.min(Math.ceil(limit), 0xffffffff),
      );
      request.onsuccess = () => resolve(request.result.map(toCollectionEvent));
      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Mark events as uploaded by setting uploaded = true on each ID
   */
  async markEventsAsUploaded(ids: string[]): Promise<void> {
    await this.ensureInitialized();

    if (ids.length === 0) return;

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction([STORE_NAME], "readwrite");
      const store = transaction.objectStore(STORE_NAME);

      for (const id of ids) {
        const getRequest = store.get(id);
        getRequest.onsuccess = () => {
          const evt = getRequest.result;
          if (!evt) return;
          evt.uploaded = true;
          evt.uploadState = UPLOAD_STATE_UPLOADED;
          store.put(evt);
        };
      }
      // Resolves only once every put has committed; a failed request aborts
      // the transaction and rejects.
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  async clearAll(): Promise<void> {
    await this.ensureInitialized();

    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const transaction = this.db.transaction(
        [
          STORE_NAME,
          STATS_STORE_NAME,
          AGGREGATE_URLS_STORE_NAME,
          AGGREGATE_DAYS_STORE_NAME,
          EVENT_KEYS_STORE_NAME,
        ],
        "readwrite",
      );
      const evtStore = transaction.objectStore(STORE_NAME);
      const keysStore = transaction.objectStore(EVENT_KEYS_STORE_NAME);
      keysStore.clear();
      keysStore.put({
        id: EVENT_KEYS_BACKFILL_ID,
        // An import still storing batches without keys needs the fill after it.
        state: this.eventKeysFillPaused ? "running" : "complete",
      } satisfies EventKeysBackfillState);
      const statsStore = transaction.objectStore(STATS_STORE_NAME);
      const aggregateUrlsStore = transaction.objectStore(
        AGGREGATE_URLS_STORE_NAME,
      );
      const aggregateDaysStore = transaction.objectStore(
        AGGREGATE_DAYS_STORE_NAME,
      );
      evtStore.clear();
      statsStore.clear();
      aggregateUrlsStore.clear();
      aggregateDaysStore.clear();
      transaction.oncomplete = () => {
        this.statsBackfillComplete = false;
        this.daysBackfillComplete = false;
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  /**
   * Permanently deletes the scrap events with these ids. Ids that name a
   * missing event or one that is not a scrap are left alone, so a stale or
   * mistaken id can never remove other browsing history.
   *
   * With `everyEncounter`, every other stored encounter of the same scraps goes
   * too, including ones kept since the caller last looked. Encounters of a
   * photo whose fingerprint shows a different picture at the same address stay.
   */
  async deleteScrapEvents(
    ids: string[],
    options: { everyEncounter?: boolean } = {},
  ): Promise<DeletedScraps> {
    await this.ensureInitialized();
    if (ids.length === 0) return { ids: [], imageSrcs: [] };

    return new Promise<DeletedScraps>((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const deleted = new Set<string>();
      const imageSrcs = new Set<string>();
      const searched = new Set<string>();
      const transaction = this.db.transaction(
        [STORE_NAME, EVENT_KEYS_STORE_NAME],
        "readwrite",
      );
      const store = transaction.objectStore(STORE_NAME);
      const keysStore = transaction.objectStore(EVENT_KEYS_STORE_NAME);
      const remove = (evt: StoredCollectionEvent) => {
        keysStore.delete(evt.id);
        store.delete(evt.id);
        deleted.add(evt.id);
        const src = scrapImageSrc(evt);
        if (src !== undefined) imageSrcs.add(src);
      };
      const identityOf = (evt: StoredCollectionEvent) =>
        getCanonicalScrapKey(evt.domain ?? "", evt.data);
      const removeOtherEncounters = (evt: StoredCollectionEvent) => {
        const identity = identityOf(evt);
        if (evt.canonicalScrapKey === undefined || identity === undefined)
          return;
        const fingerprint = scrapFingerprint(evt);
        // Older versions stored some pictures under a looser identity, which
        // different pictures can share, so both are searched and each match is
        // compared by what it is today.
        for (const stored of new Set([
          identity,
          scrapIdentityOfEncounterKey(evt.canonicalScrapKey),
        ])) {
          const search = JSON.stringify([stored, identity, fingerprint]);
          if (searched.has(search)) continue;
          searched.add(search);
          const request = store
            .index("canonicalScrapKey")
            .openCursor(encounterKeyRange(stored));
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            const other = cursor.value as StoredCollectionEvent;
            const otherFingerprint = scrapFingerprint(other);
            if (
              identityOf(other) === identity &&
              (otherFingerprint === undefined ||
                otherFingerprint === fingerprint)
            ) {
              remove(other);
            }
            cursor.continue();
          };
        }
      };
      for (const id of new Set(ids)) {
        const getRequest = store.get(id);
        getRequest.onsuccess = () => {
          const evt = getRequest.result as StoredCollectionEvent | undefined;
          if (evt?.type !== "element") return;
          remove(evt);
          if (options.everyEncounter) removeOtherEncounters(evt);
        };
      }
      transaction.oncomplete = () =>
        resolve({ ids: [...deleted], imageSrcs: [...imageSrcs] });
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  /**
   * Which of these image addresses some stored scrap still points at. Pictures
   * are deleted on this answer, so an address the index does not find is looked
   * for in every scrap: ones kept by older versions are indexed under the
   * identity those versions gave them.
   */
  async imageSrcsInUse(srcs: readonly string[]): Promise<Set<string>> {
    await this.ensureInitialized();
    const used = new Set<string>();
    const missing = new Set(srcs);
    if (missing.size === 0) return used;

    const settle = (event: StoredCollectionEvent) => {
      const src = scrapImageSrc(event);
      if (src !== undefined && missing.delete(src)) used.add(src);
    };
    await this.readEvents((store) => {
      const index = store.index("canonicalScrapKey");
      for (const src of srcs) {
        // Older versions left the whole query string out of the identity.
        const identities = new Set([
          canonicalImageKey(src),
          src.replace(/[?#].*$/, ""),
        ]);
        for (const identity of identities) {
          // One identity can cover several addresses (resized or cache-busted
          // copies), so each match is checked for this exact one.
          const request = index.openCursor(encounterKeyRange(identity));
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor || !missing.has(src)) return;
            settle(cursor.value as StoredCollectionEvent);
            cursor.continue();
          };
        }
      }
    });
    if (missing.size > 0) {
      await this.readEvents((store) => {
        const request = store
          .index("type")
          .openCursor(IDBKeyRange.only("element"));
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || missing.size === 0) return;
          settle(cursor.value as StoredCollectionEvent);
          cursor.continue();
        };
      });
    }
    return used;
  }

  /** Runs one read of the event store, resolving once everything it asked for is in. */
  private readEvents(read: (store: IDBObjectStore) => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }
      const transaction = this.db.transaction(STORE_NAME, "readonly");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
      read(transaction.objectStore(STORE_NAME));
    });
  }

  /**
   * Permanently deletes every event whose page is on one of the sites the
   * matcher accepts (it gets the event's domain, without "www."), then
   * recounts the stats so totals no longer include them. Returns how many
   * events were removed, and the ids and image addresses of any scraps among
   * them.
   */
  async deleteEventsForSite(
    matchesDomain: (domain: string) => boolean,
  ): Promise<DeletedSiteEvents> {
    await this.ensureInitialized();
    await this.ensureSessionStatsBackfilled();
    await this.ensureAggregateDaysBackfilled();

    const result = await new Promise<DeletedSiteEvents>(
      (resolve, reject) => {
        if (!this.db) {
          reject(new Error("Database not initialized"));
          return;
        }
        let deleted = 0;
        const scrapIds: string[] = [];
        const imageSrcs = new Set<string>();
        const transaction = this.db.transaction(
          [STORE_NAME, EVENT_KEYS_STORE_NAME],
          "readwrite",
        );
        const keysStore = transaction.objectStore(EVENT_KEYS_STORE_NAME);
        const request = transaction.objectStore(STORE_NAME).openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          const evt = cursor.value as StoredCollectionEvent;
          const domain =
            (evt as { domain?: string }).domain ||
            extractDomain(evt.meta?.url ?? null);
          if (domain && matchesDomain(domain)) {
            keysStore.delete(evt.id);
            cursor.delete();
            deleted++;
            if (evt.type === "element") scrapIds.push(evt.id);
            const src = scrapImageSrc(evt);
            if (src !== undefined) imageSrcs.add(src);
          }
          cursor.continue();
        };
        request.onerror = () => reject(request.error);
        transaction.oncomplete = () =>
          resolve({ deleted, scrapIds, imageSrcs: [...imageSrcs] });
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      },
    );

    if (result.deleted > 0) await this.rebuildStatsAfterImport();
    return result;
  }

  /**
   * Prune uploaded events older than cutoff timestamp.
   * Pending events stay local until a successful upload marks them uploaded.
   */
  async pruneUploadedEventsOlderThan(cutoffTs: number): Promise<number> {
    await this.ensureInitialized();

    return new Promise<number>((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      let deleted = 0;
      const transaction = this.db.transaction(
        [STORE_NAME, EVENT_KEYS_STORE_NAME],
        "readwrite",
      );
      const store = transaction.objectStore(STORE_NAME);
      const keysStore = transaction.objectStore(EVENT_KEYS_STORE_NAME);
      const tsIndex = store.index("ts");
      const request = tsIndex.openCursor(
        IDBKeyRange.upperBound(cutoffTs, true),
      );

      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;

        if (cursor) {
          const evt = cursor.value as StoredCollectionEvent;
          if (getUploadState(evt) !== UPLOAD_STATE_UPLOADED) {
            cursor.continue();
            return;
          }

          keysStore.delete(evt.id);
          const deleteRequest = cursor.delete();
          deleteRequest.onsuccess = () => {
            deleted++;
            cursor.continue();
          };
          deleteRequest.onerror = () => reject(deleteRequest.error);
        }
      };

      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => {
        if (VERBOSE && deleted > 0) {
          console.log(
            `[LocalEventStore] Pruned ${deleted} uploaded events older than ${new Date(
              cutoffTs,
            ).toISOString()}`,
          );
        }
        resolve(deleted);
      };
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }
}
