// ABOUTME: Reads archived collection_events from Parquet files in R2, in the same row shape the SQL functions return.
// ABOUTME: Serves days before the archive cutoff for the day picker, page trails and restore; see eventsArchiveLayout.ts.

import {
  parquetMetadataAsync,
  parquetReadObjects,
  type FileMetaData,
} from "hyparquet";
import { decompress as decompressZstd } from "fzstd";
import {
  ARCHIVE_COLUMNS,
  ARCHIVE_STATE_KEY,
  dayFileKey,
  dayOfMs,
  dayStartMs,
  daysNewestFirst,
  monthsNewestFirst,
  pageFileKey,
  personFileKey,
  type ArchiveState,
} from "./eventsArchiveLayout";
import { md5Hex } from "./md5";

/** The part of R2Bucket the archive reads, so tests can supply local files. */
export interface ArchiveBucket {
  get(
    key: string,
    options?: {
      range?: { offset: number; length: number };
      onlyIf?: { etagMatches: string };
    },
  ): Promise<{ arrayBuffer?(): Promise<ArrayBuffer> } | null>;
  head(key: string): Promise<{ size: number; etag: string } | null>;
}

/**
 * The archive is written with zstd only. fzstd is plain JavaScript: Workers refuse to
 * compile WebAssembly at runtime, so hyparquet-compressors (snappy via wasm) would stop
 * the whole Worker from starting.
 */
const ARCHIVE_COMPRESSORS = {
  ZSTD: (input: Uint8Array, outputLength: number) =>
    decompressZstd(input, new Uint8Array(outputLength)),
};

/** A file was replaced (by the site-delete rewrite) while a read held its old footer. */
class StaleArchiveFile extends Error {}

/** A row in the column shape of recent_events_page and participant_events_page. */
export interface ArchiveRow extends Record<string, unknown> {
  id: string;
  type: string;
  ts: string;
  participant_id: string;
  session_id: string;
  url: string | null;
  viewport_width: number | null;
  viewport_height: number | null;
  timezone: string | null;
  data: Record<string, unknown>;
  domain: string | null;
}

export interface ArchiveQuery {
  type: string | null;
  domain: string | null;
  pid: string | null;
  /** md5 digests of one page's url forms; needs `type`. */
  urlHashes: string[] | null;
  /** Inclusive bounds in ms; null is unbounded. */
  fromMs: number | null;
  toMs: number | null;
}

/** Rows strictly before (tsMs, id) in (ts DESC, id DESC) order. */
export interface ArchiveCursor {
  tsMs: number;
  id: string;
}

/** A pending site delete: rows of this person on this host (or its subdomains) are hidden. */
export interface ArchiveDeletion {
  participant_id: string;
  host: string;
}

interface FileHandle {
  metadata: FileMetaData;
  file: {
    byteLength: number;
    slice(start: number, end?: number): Promise<ArrayBuffer>;
  };
  columnIndex: Map<string, number>;
}

const STATE_TTL_MS = 60_000;
const METADATA_CACHE_SIZE = 64;

type RawRow = Record<string, unknown>;

function asString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return String(value);
}

function asNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return typeof value === "bigint" ? Number(value) : (value as number);
}

function tsOf(row: RawRow): number {
  const value = row.ts;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "bigint") return Number(value / 1000n);
  if (typeof value === "number") return value;
  return Date.parse(String(value));
}

/** True if (ts, id) comes strictly before the cursor in newest-first order. */
function beforeCursor(
  tsMs: number,
  id: string,
  cursor: ArchiveCursor | null,
): boolean {
  if (!cursor) return true;
  return tsMs < cursor.tsMs || (tsMs === cursor.tsMs && id < cursor.id);
}

function compareNewestFirst(
  a: { tsMs: number; id: string },
  b: { tsMs: number; id: string },
): number {
  if (a.tsMs !== b.tsMs) return b.tsMs - a.tsMs;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function hostMatches(domain: string | null, host: string): boolean {
  if (!domain) return false;
  const lower = domain.toLowerCase();
  return lower === host || lower.endsWith(`.${host}`);
}

export function isDeleted(
  row: { participant_id: string; domain: string | null },
  deletions: ArchiveDeletion[],
): boolean {
  return deletions.some(
    (deletion) =>
      deletion.participant_id === row.participant_id &&
      hostMatches(row.domain, deletion.host),
  );
}

function toRow(raw: RawRow): ArchiveRow & { tsMs: number } {
  const tsMs = tsOf(raw);
  const dataText = asString(raw.data);
  return {
    id: asString(raw.id) ?? "",
    type: asString(raw.type) ?? "",
    ts: new Date(tsMs).toISOString(),
    tsMs,
    participant_id: asString(raw.participant_id) ?? "",
    session_id: asString(raw.session_id) ?? "",
    url: asString(raw.url),
    viewport_width: asNumber(raw.viewport_width),
    viewport_height: asNumber(raw.viewport_height),
    timezone: asString(raw.timezone),
    data: dataText ? (JSON.parse(dataText) as Record<string, unknown>) : {},
    domain: asString(raw.domain),
  };
}

function stripTs(row: ArchiveRow & { tsMs: number }): ArchiveRow {
  const { tsMs: _tsMs, ...rest } = row;
  return rest;
}

export class EventsArchive {
  private stateCache: { value: ArchiveState | null; at: number } | null = null;
  private readonly handles = new Map<string, Promise<FileHandle | null>>();

  constructor(
    private readonly bucket: ArchiveBucket,
    private readonly now: () => number = Date.now,
  ) {}

  /** The archive's day range, or null when nothing is served from R2 yet. */
  async state(): Promise<ArchiveState | null> {
    const cached = this.stateCache;
    if (cached && this.now() - cached.at < STATE_TTL_MS) return cached.value;
    const object = await this.bucket.get(ARCHIVE_STATE_KEY);
    let value: ArchiveState | null = null;
    if (object) {
      if (!object.arrayBuffer) throw new Error("Archive state has no body");
      const parsed = JSON.parse(
        new TextDecoder().decode(await object.arrayBuffer()),
      ) as ArchiveState;
      dayStartMs(parsed.archivedBefore);
      dayStartMs(parsed.archivedFrom);
      value = parsed;
    }
    this.stateCache = { value, at: this.now() };
    return value;
  }

  private open(key: string): Promise<FileHandle | null> {
    const existing = this.handles.get(key);
    if (existing) return existing;
    const opening = (async () => {
      const head = await this.bucket.head(key);
      if (!head) return null;
      const bucket = this.bucket;
      const file = {
        byteLength: head.size,
        async slice(start: number, end?: number): Promise<ArrayBuffer> {
          const stop = end ?? head.size;
          // Pinned to the version whose footer was read: R2 sends no body if it changed.
          const object = await bucket.get(key, {
            range: { offset: start, length: stop - start },
            onlyIf: { etagMatches: head.etag },
          });
          if (!object?.arrayBuffer)
            throw new StaleArchiveFile(
              `Archive file ${key} changed while reading`,
            );
          return object.arrayBuffer();
        },
      };
      const metadata = await parquetMetadataAsync(file);
      const columnIndex = new Map<string, number>();
      metadata.row_groups[0]?.columns.forEach((column, index) => {
        const name = column.meta_data?.path_in_schema[0];
        if (name) columnIndex.set(name, index);
      });
      return { metadata, file, columnIndex };
    })();
    this.handles.set(key, opening);
    opening.catch(() => this.handles.delete(key));
    if (this.handles.size > METADATA_CACHE_SIZE) {
      const oldest = this.handles.keys().next().value;
      if (oldest !== undefined) this.handles.delete(oldest);
    }
    return opening;
  }

  private stats(
    handle: FileHandle,
    group: number,
    column: string,
  ): { min: string | number | null; max: string | number | null } {
    const index = handle.columnIndex.get(column);
    const statistics =
      index === undefined
        ? undefined
        : handle.metadata.row_groups[group].columns[index].meta_data
            ?.statistics;
    const read = (value: unknown): string | number | null => {
      if (value === undefined || value === null) return null;
      if (typeof value === "bigint") return Number(value);
      if (value instanceof Date) return value.getTime();
      if (typeof value === "number") return value;
      return asString(value);
    };
    return {
      min: read(statistics?.min_value),
      max: read(statistics?.max_value),
    };
  }

  private groupRange(handle: FileHandle, group: number): [number, number] {
    let start = 0;
    for (let i = 0; i < group; i += 1)
      start += Number(handle.metadata.row_groups[i].num_rows);
    return [start, start + Number(handle.metadata.row_groups[group].num_rows)];
  }

  private async readGroup(
    handle: FileHandle,
    group: number,
    columns?: string[],
  ): Promise<RawRow[]> {
    const [rowStart, rowEnd] = this.groupRange(handle, group);
    return (await parquetReadObjects({
      file: handle.file,
      metadata: handle.metadata,
      rowStart,
      rowEnd,
      columns: columns ?? [...ARCHIVE_COLUMNS],
      compressors: ARCHIVE_COMPRESSORS,
    })) as RawRow[];
  }

  /** Timestamp bounds of a group from its ts statistics, in ms. */
  private tsBounds(
    handle: FileHandle,
    group: number,
  ): { min: number; max: number } | null {
    const { min, max } = this.stats(handle, group, "ts");
    // hyparquet turns timestamp statistics into Dates, which stats() gives as ms.
    if (typeof min !== "number" || typeof max !== "number") return null;
    return { min: Math.floor(min), max: Math.ceil(max) };
  }

  /**
   * Whether a group can be skipped from its statistics alone, in a file sorted by
   * (..., type, ts DESC, id DESC). `single` says every row of the group belongs to the
   * part being read (one day, or one key). Returns "stop" when no later group can match.
   */
  private skipGroup(
    handle: FileHandle,
    group: number,
    single: boolean,
    type: string | null,
    filled: Map<string, number>,
    fromMs: number,
    toMs: number,
    limit: number,
  ): "read" | "skip" | "stop" {
    const bounds = this.tsBounds(handle, group);
    if (bounds && (bounds.min > toMs || bounds.max < fromMs)) return "skip";
    if (!single) return "read";
    const typeStats = this.stats(handle, group, "type");
    if (typeStats.min === null || typeStats.max === null) return "read";
    if (type !== null) {
      if (type < (typeStats.min as string)) return "stop";
      if (type > (typeStats.max as string)) return "skip";
      if ((filled.get(type) ?? 0) >= limit) return "stop";
    } else if (
      typeStats.min === typeStats.max &&
      (filled.get(typeStats.min as string) ?? 0) >= limit
    ) {
      return "skip";
    }
    return "read";
  }

  /**
   * Reads one group's rows that pass `accept`, at most `limit` per type counting what
   * `filled` already holds. With `narrow`, reads only those columns first and skips the
   * group when none of its rows could match.
   */
  private async collectGroup(
    handle: FileHandle,
    group: number,
    keep: (raw: RawRow) => boolean,
    narrow: string[] | null,
    accept: (row: ArchiveRow & { tsMs: number }) => boolean,
    filled: Map<string, number>,
    out: (ArchiveRow & { tsMs: number })[],
    limit: number,
  ): Promise<void> {
    if (narrow) {
      const rows = await this.readGroup(handle, group, narrow);
      if (!rows.some(keep)) return;
    }
    for (const raw of await this.readGroup(handle, group)) {
      if (!keep(raw)) continue;
      const rowType = asString(raw.type) ?? "";
      if ((filled.get(rowType) ?? 0) >= limit) continue;
      const row = toRow(raw);
      if (!accept(row)) continue;
      out.push(row);
      filled.set(rowType, (filled.get(rowType) ?? 0) + 1);
    }
  }

  /**
   * Rows of one key (a url hash in a page file, a participant in a person file) in a
   * file sorted by (key, type, ts DESC, id DESC): at most `limit` rows per type that
   * pass the filters, each type's newest first.
   */
  private async readKeySpan(
    key: string,
    keyColumn: "url_hash" | "participant_id",
    keyValue: string,
    type: string | null,
    fromMs: number,
    toMs: number,
    accept: (row: ArchiveRow & { tsMs: number }) => boolean,
    limit: number,
  ): Promise<(ArchiveRow & { tsMs: number })[]> {
    const out: (ArchiveRow & { tsMs: number })[] = [];
    const handle = await this.open(key);
    if (!handle) return out;
    const filled = new Map<string, number>();
    const keep = (raw: RawRow) =>
      raw[keyColumn] === keyValue && (type === null || raw.type === type);
    for (let group = 0; group < handle.metadata.row_groups.length; group += 1) {
      const keyStats = this.stats(handle, group, keyColumn);
      if (keyStats.min === null || keyStats.max === null) continue;
      if (keyValue < (keyStats.min as string)) break;
      if (keyValue > (keyStats.max as string)) continue;
      const single = keyStats.min === keyValue && keyStats.max === keyValue;
      const verdict = this.skipGroup(
        handle,
        group,
        single,
        type,
        filled,
        fromMs,
        toMs,
        limit,
      );
      if (verdict === "stop") break;
      if (verdict === "skip") continue;
      await this.collectGroup(
        handle,
        group,
        keep,
        null,
        accept,
        filled,
        out,
        limit,
      );
    }
    return out;
  }

  /**
   * One page of archived rows matching `query`, newest first, strictly before `cursor`,
   * at most `limit` rows. Rows hidden by a pending site delete are left out. Reads only
   * the days the archive state covers.
   */
  async readPage(
    query: ArchiveQuery,
    cursor: ArchiveCursor | null,
    limit: number,
    deletions: ArchiveDeletion[],
  ): Promise<ArchiveRow[]> {
    try {
      return await this.readPageOnce(query, cursor, limit, deletions);
    } catch (error) {
      if (!(error instanceof StaleArchiveFile)) throw error;
      // Forget every cached footer and read again from the current files.
      this.handles.clear();
      return this.readPageOnce(query, cursor, limit, deletions);
    }
  }

  private async readPageOnce(
    query: ArchiveQuery,
    cursor: ArchiveCursor | null,
    limit: number,
    deletions: ArchiveDeletion[],
  ): Promise<ArchiveRow[]> {
    const state = await this.state();
    if (!state || limit <= 0) return [];
    const windowStart = dayStartMs(state.archivedFrom);
    const windowEnd = dayStartMs(state.archivedBefore) - 1;
    const fromMs = Math.max(query.fromMs ?? -Infinity, windowStart);
    const toMs = Math.min(
      query.toMs ?? Infinity,
      windowEnd,
      cursor ? cursor.tsMs : Infinity,
    );
    if (fromMs > toMs) return [];

    const accept = (row: ArchiveRow & { tsMs: number }): boolean =>
      row.tsMs >= fromMs &&
      row.tsMs <= toMs &&
      beforeCursor(row.tsMs, row.id, cursor) &&
      (query.type === null || row.type === query.type) &&
      (query.domain === null || row.domain === query.domain) &&
      (query.pid === null || row.participant_id === query.pid) &&
      !isDeleted(row, deletions);

    if (query.urlHashes !== null) {
      if (query.type === null)
        throw new Error("An archived page read needs an event type");
      return this.readSorted(
        "page",
        query.urlHashes,
        query.type,
        fromMs,
        toMs,
        accept,
        limit,
      );
    }
    if (query.pid !== null) {
      return this.readSorted(
        "person",
        [query.pid],
        query.type,
        fromMs,
        toMs,
        accept,
        limit,
      );
    }
    return this.readDays(query, fromMs, toMs, accept, limit);
  }

  private async readSorted(
    kind: "page" | "person",
    keys: string[],
    type: string | null,
    fromMs: number,
    toMs: number,
    accept: (row: ArchiveRow & { tsMs: number }) => boolean,
    limit: number,
  ): Promise<ArchiveRow[]> {
    const collected: (ArchiveRow & { tsMs: number })[] = [];
    for (const month of monthsNewestFirst(dayOfMs(fromMs), dayOfMs(toMs))) {
      const spans = await Promise.all(
        [...new Set(keys)].map((keyValue) => {
          const prefix = (kind === "page" ? keyValue : md5Hex(keyValue))[0];
          const fileKey =
            kind === "page"
              ? pageFileKey(month, prefix)
              : personFileKey(month, prefix);
          return this.readKeySpan(
            fileKey,
            kind === "page" ? "url_hash" : "participant_id",
            keyValue,
            type,
            fromMs,
            toMs,
            accept,
            limit,
          );
        }),
      );
      for (const rows of spans) collected.push(...rows);
      // Every older month holds only older rows, so a full page stops here.
      if (collected.length >= limit) break;
    }
    collected.sort(compareNewestFirst);
    return collected.slice(0, limit).map(stripTs);
  }

  private async readDays(
    query: ArchiveQuery,
    fromMs: number,
    toMs: number,
    accept: (row: ArchiveRow & { tsMs: number }) => boolean,
    limit: number,
  ): Promise<ArchiveRow[]> {
    const collected: (ArchiveRow & { tsMs: number })[] = [];
    const keep = (raw: RawRow) =>
      (query.type === null || raw.type === query.type) &&
      (query.domain === null || raw.domain === query.domain);
    // A domain is rarely the whole of a group, so check its narrow column first.
    const narrow = query.domain !== null ? ["type", "domain"] : null;
    for (const day of daysNewestFirst(dayOfMs(fromMs), dayOfMs(toMs))) {
      const handle = await this.open(dayFileKey(day));
      if (!handle) continue;
      // Day files are sorted by (type, ts DESC, id DESC).
      const filled = new Map<string, number>();
      for (
        let group = 0;
        group < handle.metadata.row_groups.length;
        group += 1
      ) {
        const verdict = this.skipGroup(
          handle,
          group,
          true,
          query.type,
          filled,
          fromMs,
          toMs,
          limit,
        );
        if (verdict === "stop") break;
        if (verdict === "skip") continue;
        await this.collectGroup(
          handle,
          group,
          keep,
          narrow,
          accept,
          filled,
          collected,
          limit,
        );
      }
      // This day's newest `limit` rows are in hand, and older days hold only older rows.
      if (collected.length >= limit) break;
    }
    collected.sort(compareNewestFirst);
    return collected.slice(0, limit).map(stripTs);
  }
}

/** The archive for this Worker, or null when the binding is not configured. */
export function eventsArchiveFor(
  bucket: ArchiveBucket | undefined,
): EventsArchive | null {
  if (!bucket) return null;
  let archive = archives.get(bucket);
  if (!archive) {
    archive = new EventsArchive(bucket);
    archives.set(bucket, archive);
  }
  return archive;
}

const archives = new WeakMap<ArchiveBucket, EventsArchive>();
