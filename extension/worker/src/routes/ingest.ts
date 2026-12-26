// ABOUTME: Handles ingestion of collected browsing events from the extension.
// ABOUTME: Validates, rate-limits, and stores event batches in Supabase with page metadata.

import { createSupabaseClient, type Env } from "../lib/supabase";
import { readBodyTextCapped } from "../lib/requestInput";
import { hideSecretTyping } from "../lib/secretTyping";
import {
  buildPageRef,
  canonicalizeUrl,
  getValidEventTypes,
  type CollectionEventType,
  type CollectionEvent,
  type PageMetadataSnapshot,
} from "@playhtml/extension-types";
import { broadcastLiveEvents } from "../live/broadcast";

/** Most events one request may carry; the extension uploads at most 500 at a time. */
const MAX_EVENTS_PER_REQUEST = 500;

/**
 * Largest request body accepted, in bytes. A full batch of 500 navigation
 * events on an ordinary URL is about 300 KB, and about 2.2 MB when every
 * event carries a 2,000-character URL. The extension treats a 413 as a batch
 * the worker will never take and keeps it local, so this sits well above any
 * real batch; it exists to stop one request carrying an unbounded blob.
 */
export const MAX_INGEST_BODY_BYTES = 5 * 1024 * 1024;

/** Seconds a refused client is told to wait; the limiter counts per minute. */
const RATE_LIMIT_RETRY_SECONDS = 60;

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
};

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

/**
 * Whether this client has sent too many batches this minute. Fails open: if
 * the limiter itself is unavailable, ingest carries on rather than refusing
 * every extension at once.
 */
async function isRateLimited(request: Request, env: Env): Promise<boolean> {
  try {
    const outcome = await env.EVENT_INGEST_RATE_LIMITER.limit({
      key: request.headers.get("CF-Connecting-IP") ?? "unidentified-client",
    });
    return !outcome.success;
  } catch (error) {
    console.warn(
      "[Ingest] Rate limiter unavailable; accepting the request:",
      error,
    );
    return false;
  }
}

interface IngestEvent {
  id: string;
  type: CollectionEventType;
  ts: number;
  data: unknown;
  meta: {
    pid: string;
    sid: string;
    url?: string;
    vw?: number;
    vh?: number;
    tz?: string;
  };
}

interface NavigationLikeData {
  page_ref?: unknown;
  canonical_url?: unknown;
  title?: unknown;
  favicon_url?: unknown;
  metadata_hash?: unknown;
  declared_canonical_url?: unknown;
  [key: string]: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractPageMetadataSnapshot(
  event: IngestEvent,
): PageMetadataSnapshot | null {
  if (event.type !== "navigation" || !isObject(event.data)) {
    return null;
  }

  const data = event.data as NavigationLikeData;
  if (
    typeof data.page_ref !== "string" ||
    typeof data.canonical_url !== "string" ||
    typeof data.title !== "string" ||
    typeof data.favicon_url !== "string" ||
    typeof data.metadata_hash !== "string"
  ) {
    return null;
  }

  return {
    page_ref: data.page_ref,
    canonical_url: data.canonical_url,
    title: data.title,
    favicon_url: data.favicon_url,
    metadata_hash: data.metadata_hash,
    observed_at_ts: event.ts,
  };
}

function stripNavigationMetadata(event: IngestEvent): unknown {
  if (event.type !== "navigation" || !isObject(event.data)) {
    return event.data;
  }

  const {
    title,
    favicon_url,
    canonical_url,
    metadata_hash,
    declared_canonical_url,
    ...rest
  } = event.data as NavigationLikeData;
  void title;
  void favicon_url;
  void canonical_url;
  void metadata_hash;
  void declared_canonical_url;
  return rest;
}

/** Longest declared canonical URL ingest records. */
const MAX_DECLARED_CANONICAL_LENGTH = 2048;

export interface DeclaredCanonical {
  page_ref: string;
  /** null records that the page no longer declares a usable canonical. */
  declared_canonical_url: string | null;
  observed_at_ts: string;
}

function siteHostname(hostname: string): string {
  return hostname.replace(/^www\./, "");
}

/** A reported canonical as ingest records it, or null when it is not usable. */
function usableCanonical(declared: string, page: URL): string | null {
  if (!declared || declared.length > MAX_DECLARED_CANONICAL_LENGTH) return null;
  try {
    const canonical = new URL(declared);
    if (canonical.protocol !== "http:" && canonical.protocol !== "https:")
      return null;
    if (!canonical.search) return null;
    if (siteHostname(canonical.hostname) !== siteHostname(page.hostname))
      return null;
    canonical.username = "";
    canonical.password = "";
    canonical.hash = "";
    return canonical.toString();
  } catch {
    return null;
  }
}

/**
 * The observation of a page's `<link rel="canonical">` a navigation event
 * reports, keyed by the page_ref the Worker derives from the event's own URL
 * (never the client's), since public reads look canonicals up by that URL.
 * The canonical is kept when it is an http(s) URL with a query string on the
 * same host as the page; any other reported value, including the empty one
 * current builds send when the page declares none, records that the page no
 * longer declares one, so a withdrawn canonical stops counting. Returns null
 * when there is nothing to record: the event's page has no query string (it
 * keeps nothing either way), or an older build sent no canonical field.
 */
export function extractDeclaredCanonical(
  event: IngestEvent,
): DeclaredCanonical | null {
  if (event.type !== "navigation" || !isObject(event.data)) return null;
  const declared = (event.data as NavigationLikeData).declared_canonical_url;
  if (typeof declared !== "string" || typeof event.meta.url !== "string")
    return null;
  let page: URL;
  try {
    page = new URL(event.meta.url);
  } catch {
    return null;
  }
  if (!page.search) return null;
  return {
    page_ref: buildPageRef(canonicalizeUrl(event.meta.url)),
    declared_canonical_url: usableCanonical(declared, page),
    observed_at_ts: new Date(event.ts).toISOString(),
  };
}

/**
 * The snapshots the metadata RPC needs, in observation order. Consecutive
 * snapshots of one page with the same metadata_hash collapse to the first and
 * last of the run: the RPC opens a history row at the first and only advances
 * latest_observed_at_ts for the rest, so the dropped middle calls change
 * nothing. A page that leaves a hash and returns to it keeps both runs.
 */
export function collapsePageMetadataSnapshots(
  snapshots: PageMetadataSnapshot[],
): PageMetadataSnapshot[] {
  const sorted = [...snapshots].sort(
    (a, b) => a.observed_at_ts - b.observed_at_ts,
  );
  const runsByPage = new Map<string, PageMetadataSnapshot[][]>();
  const order: PageMetadataSnapshot[][] = [];
  for (const snapshot of sorted) {
    const runs = runsByPage.get(snapshot.page_ref) ?? [];
    const run = runs.at(-1);
    if (run && run[0].metadata_hash === snapshot.metadata_hash) {
      run.push(snapshot);
    } else {
      const next = [snapshot];
      runs.push(next);
      order.push(next);
    }
    runsByPage.set(snapshot.page_ref, runs);
  }
  const collapsed: PageMetadataSnapshot[] = [];
  for (const run of order) {
    collapsed.push(run[0]);
    const last = run.at(-1)!;
    if (last !== run[0] && last.observed_at_ts !== run[0].observed_at_ts)
      collapsed.push(last);
  }
  return collapsed.sort((a, b) => a.observed_at_ts - b.observed_at_ts);
}

/** Writes snapshots one at a time, oldest first; the RPC ignores any older than what it has. */
async function persistPageMetadataHistory(
  supabase: ReturnType<typeof createSupabaseClient>,
  snapshots: PageMetadataSnapshot[],
): Promise<number> {
  let insertedCount = 0;
  for (const snapshot of snapshots) {
    const { data: inserted, error } = await supabase.rpc(
      "record_page_metadata_snapshot",
      {
        p_page_ref: snapshot.page_ref,
        p_canonical_url: snapshot.canonical_url,
        p_title: snapshot.title,
        p_favicon_url: snapshot.favicon_url,
        p_metadata_hash: snapshot.metadata_hash,
        p_observed_at_ts: new Date(snapshot.observed_at_ts).toISOString(),
      },
    );

    if (error) {
      throw error;
    }

    if (inserted) {
      insertedCount++;
    }
  }

  return insertedCount;
}

/** An unpaired UTF-16 surrogate: half of an emoji or other character outside the BMP. */
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Postgres refuses NUL in text and jsonb values. */
const NUL_CHAR = /\u0000/g;

/**
 * A copy of `value` that Postgres will store. JSON.stringify writes an
 * unpaired surrogate as an escape like "\ude04", which Postgres rejects with
 * "Unicode low surrogate must follow a high surrogate", and it rejects
 * "\u0000" outright. Either fails the whole batch, and the extension retries a
 * failed batch forever. Unpaired surrogates become U+FFFD and NUL characters
 * are dropped, in keys and values alike.
 */
export function toPostgresSafe(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(LONE_SURROGATE, "\uFFFD").replace(NUL_CHAR, "");
  }
  if (Array.isArray(value)) return value.map(toPostgresSafe);
  if (isObject(value)) {
    // fromEntries defines own properties, so a "__proto__" key stays a key.
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        toPostgresSafe(key) as string,
        toPostgresSafe(entry),
      ]),
    );
  }
  return value;
}

/** Deepest nesting of arrays and objects an event may have; real events stay under 10. */
export const MAX_EVENT_DEPTH = 32;

/**
 * Whether `value` nests arrays and objects deeper than `maxDepth`. Walks with
 * an explicit stack, so a hostile payload cannot overflow the call stack here,
 * and events that pass it are shallow enough for toPostgresSafe's recursion.
 */
export function nestsDeeperThan(value: unknown, maxDepth: number): boolean {
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length > 0) {
    const [current, depth] = stack.pop()!;
    if (!isObject(current)) continue;
    if (depth >= maxDepth) return true;
    for (const child of Object.values(current)) stack.push([child, depth + 1]);
  }
  return false;
}

/** Page URL schemes the content script runs on: web pages, and local files when the user allows it. */
const INGEST_URL_PROTOCOLS = new Set(["http:", "https:", "file:"]);

/** Largest |ms| a JavaScript Date can hold. */
const MAX_DATE_MS = 8.64e15;

/** Why event `index` is unacceptable, or null when it is a well-formed event. */
export function ingestEventProblem(
  event: unknown,
  index: number,
  validTypes: string[],
): string | null {
  if (!isObject(event)) return `Invalid event at index ${index}: not an object`;
  const { id, type, ts, data, meta } = event;
  if (!id || !type || !ts || !data || !isObject(meta)) {
    return `Invalid event structure at index ${index}`;
  }
  if (!validTypes.includes(type as string)) {
    return `Invalid event type at index ${index}: ${String(type)}`;
  }
  if (nestsDeeperThan(event, MAX_EVENT_DEPTH)) {
    return `Invalid event at index ${index}: nested deeper than ${MAX_EVENT_DEPTH} levels`;
  }
  if (
    typeof ts !== "number" ||
    !Number.isFinite(ts) ||
    Math.abs(ts) > MAX_DATE_MS
  ) {
    return `Invalid ts at index ${index}: expected epoch milliseconds`;
  }
  if (!meta.pid || !meta.sid) {
    return `Invalid meta at index ${index}: pid and sid required`;
  }
  if (meta.url !== undefined) {
    let protocol: string | null = null;
    if (typeof meta.url === "string") {
      try {
        protocol = new URL(meta.url).protocol;
      } catch {
        protocol = null;
      }
    }
    if (protocol === null || !INGEST_URL_PROTOCOLS.has(protocol)) {
      return `Invalid meta.url at index ${index}: expected an http(s) or file URL`;
    }
  }
  return null;
}

/**
 * POST /events
 * Batch insert events from extension
 *
 * SECURITY: This endpoint is PUBLIC (no auth required) because:
 * - Extension code is client-side, so any API key would be visible anyway
 * - We protect via: validation, rate limits, and data anonymity
 *
 * Protections in place:
 * - Rate limit: EVENT_INGEST_RATE_LIMITER requests per client IP per minute
 *   (wrangler.toml), answered with 429 and Retry-After
 * - Size caps: MAX_INGEST_BODY_BYTES per request body (413) and
 *   MAX_EVENTS_PER_REQUEST events per request (400)
 * - Validation: strict event type and structure checks
 * - No PII: participant IDs are anonymous, randomly generated
 *
 * The admin endpoints (stats, export) ARE protected with ADMIN_KEY
 * to prevent unauthorized access to aggregated user data.
 *
 * Response: { inserted, duplicates, page_metadata_queued }. `inserted` is the
 * batch length (duplicates are ignored by the upsert and not counted apart).
 * `page_metadata_queued` is how many page metadata snapshots were handed to
 * the background history write, not how many rows it changed.
 */
export async function handleIngest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  try {
    if (await isRateLimited(request, env)) {
      return jsonResponse(
        429,
        { error: "Too many requests. Try again in a minute." },
        { "Retry-After": String(RATE_LIMIT_RETRY_SECONDS) },
      );
    }

    const read = await readBodyTextCapped(request, MAX_INGEST_BODY_BYTES);
    if (!read.ok) {
      return read.problem === "too-large"
        ? jsonResponse(413, {
            error: `Request body too large. Max ${MAX_INGEST_BODY_BYTES} bytes`,
          })
        : jsonResponse(400, { error: "Invalid request: unreadable body" });
    }

    let body: unknown;
    try {
      body = JSON.parse(read.text);
    } catch {
      return jsonResponse(400, { error: "Invalid request: body is not JSON" });
    }
    const { events } = (isObject(body) ? body : {}) as { events?: unknown };

    if (!Array.isArray(events) || events.length === 0) {
      return new Response(
        JSON.stringify({ error: "Invalid request: events array required" }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    if (events.length > MAX_EVENTS_PER_REQUEST) {
      return new Response(
        JSON.stringify({
          error: `Too many events. Max ${MAX_EVENTS_PER_REQUEST} per request`,
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    // Validate every event before storing any; a 400 names the first bad index.
    const validTypes = getValidEventTypes();
    for (let index = 0; index < events.length; index++) {
      const problem = ingestEventProblem(events[index], index, validTypes);
      if (problem) {
        return new Response(JSON.stringify({ error: problem }), {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
    }

    const typedEvents = (events.map(toPostgresSafe) as IngestEvent[]).map(
      (event) => ({
        ...event,
        data: hideSecretTyping(event.type, event.data, event.meta.url),
      }),
    );
    const metadataSnapshots: PageMetadataSnapshot[] = [];
    const declaredCanonicals: DeclaredCanonical[] = [];
    for (const event of typedEvents) {
      const snapshot = extractPageMetadataSnapshot(event);
      if (snapshot) {
        metadataSnapshots.push(snapshot);
      }
      const declared = extractDeclaredCanonical(event);
      if (declared) declaredCanonicals.push(declared);
    }

    // Transform events to database format
    const dbEvents = typedEvents.map((event) => ({
      id: event.id,
      type: event.type,
      ts: new Date(event.ts).toISOString(),
      participant_id: event.meta.pid,
      session_id: event.meta.sid,
      url: event.meta.url,
      viewport_width: event.meta.vw,
      viewport_height: event.meta.vh,
      timezone: event.meta.tz,
      // Keep event rows lean: title/favicon history is stored in page_metadata_history.
      data: stripNavigationMetadata(event),
    }));

    // Insert into Supabase
    // Use upsert with ignoreDuplicates to handle retries gracefully
    const supabase = createSupabaseClient(env);
    const { error } = await supabase
      .from("collection_events")
      .upsert(dbEvents, {
        onConflict: "id",
        ignoreDuplicates: true,
      });

    if (error) {
      console.error("Supabase insert error:", error);
      return new Response(
        JSON.stringify({
          error: "Failed to insert events",
          details: error.message,
        }),
        {
          status: 500,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        },
      );
    }

    const inserted = typedEvents.length;

    // Best effort: page metadata history is written after the response is
    // sent. A failed write leaves the event rows intact.
    const pageMetadataSnapshots =
      collapsePageMetadataSnapshots(metadataSnapshots);
    if (pageMetadataSnapshots.length > 0) {
      ctx.waitUntil(
        persistPageMetadataHistory(supabase, pageMetadataSnapshots).catch(
          (metadataError) => {
            console.warn(
              "[Ingest] Page metadata history write skipped:",
              metadataError,
            );
          },
        ),
      );
    }

    // Best effort, like the metadata history: the newest declared canonical
    // per page wins inside the RPC.
    if (declaredCanonicals.length > 0) {
      ctx.waitUntil(
        (async () => {
          const { error: canonicalError } = await supabase.rpc(
            "record_page_declared_canonicals",
            { p_rows: declaredCanonicals },
          );
          if (canonicalError) throw new Error(canonicalError.message);
        })().catch((canonicalError) => {
          console.warn(
            "[Ingest] Declared canonical write skipped:",
            canonicalError,
          );
        }),
      );
    }

    // Fan out renderable movement and navigation events to the live stream. Fire-and-forget
    // must never affect the ingest result. Live consumers tolerate optional
    // metadata fields being absent.
    ctx.waitUntil(
      broadcastLiveEvents(
        env.LIVE_EVENTS_HUB,
        env,
        typedEvents as unknown as CollectionEvent[],
        Date.now(),
      ),
    );

    return new Response(
      JSON.stringify({
        inserted,
        duplicates: 0,
        page_metadata_queued: pageMetadataSnapshots.length,
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    console.error("Ingest error:", error);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
}
