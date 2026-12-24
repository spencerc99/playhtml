// ABOUTME: Names and shapes of the archived collection_events files in R2, shared by the Worker and the export scripts.
// ABOUTME: Each archived day is stored three times, sorted for the three ways it is read: by day, by page, by person.

/**
 * Layout v1 of the `wwo-events-archive` bucket.
 *
 * Every archived event is stored in three Parquet copies, each sorted for one reader:
 *
 * - `v1/day/YYYY/MM/DD.parquet`: one UTC day, sorted by (type, ts DESC, id DESC). The
 *   archive page's day picker and any other time-bounded read.
 * - `v1/page/YYYY-MM/<h>.parquet`: one UTC month of events that have a url, split by
 *   the first hex digit `h` of md5(url), sorted by (url_hash, type, ts DESC, id DESC).
 *   Page trails read only the row groups holding one page.
 * - `v1/person/YYYY-MM/<h>.parquet`: one UTC month, split by the first hex digit of
 *   md5(participant_id), sorted by (participant_id, type, ts DESC, id DESC). Restore
 *   and per-person reads.
 *
 * Columns keep the original values, not database keys, so a file stands on its own:
 * the full participant key, session id, url, md5(url), the domain the database derives,
 * the IANA timezone, and the payload as JSON text.
 *
 * `v1/months/YYYY-MM.json` lists a month's files with row counts and checksums.
 * `v1/state.json` says which days the Worker reads from the archive. Until it exists,
 * nothing is read from R2.
 */

export const ARCHIVE_LAYOUT_VERSION = "v1";

export const ARCHIVE_STATE_KEY = "v1/state.json";

/** Column order of every archive file. */
export const ARCHIVE_COLUMNS = [
  "id",
  "type",
  "ts",
  "participant_id",
  "session_id",
  "url",
  "url_hash",
  "domain",
  "viewport_width",
  "viewport_height",
  "timezone",
  "data",
] as const;

export type ArchiveColumn = (typeof ARCHIVE_COLUMNS)[number];

/**
 * Rows per row group. Smaller groups let a read skip more. At 45M rows a month, 10k
 * day groups read 1-2 MB for a day picker page where 50k read 3-7 MB, and the files
 * came out smaller too.
 */
export const DAY_ROW_GROUP_SIZE = 10_000;
export const SORTED_ROW_GROUP_SIZE = 20_000;

export const HEX_DIGITS = "0123456789abcdef".split("");

export interface ArchiveState {
  /**
   * First UTC day (YYYY-MM-DD) that is NOT read from the archive. Reads for times
   * before midnight UTC of this day go to R2; everything at or after it goes to
   * Postgres. Moved forward only after the days before it are uploaded and verified.
   */
  archivedBefore: string;
  /** Oldest UTC day in the archive. Reads stop there. */
  archivedFrom: string;
}

export interface ArchiveFileEntry {
  key: string;
  rows: number;
  bytes: number;
  sha256: string;
}

export interface ArchiveMonthManifest {
  version: typeof ARCHIVE_LAYOUT_VERSION;
  month: string;
  /** Days of this month the files cover, YYYY-MM-DD, oldest first. */
  days: string[];
  /** Rows per day per type, as counted in Postgres when exported. */
  counts: Record<string, Record<string, number>>;
  files: ArchiveFileEntry[];
  /** When copying from Postgres began. Site deletes from about then on may be in the files. */
  exportStartedAt: string;
  exportedAt: string;
  source: "legacy" | "v2";
  /** Row group sizes the files were written with, so a rewrite keeps them. */
  rowGroupSizes: { day: number; sorted: number };
  /** archive_site_deletions ids already erased from these files. */
  appliedDeletions: number[];
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function assertDay(day: string): void {
  if (!DAY_PATTERN.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    throw new Error(`Invalid day ${day} (expected YYYY-MM-DD)`);
  }
}

export function dayFileKey(day: string): string {
  assertDay(day);
  const [year, month, date] = day.split("-");
  return `v1/day/${year}/${month}/${date}.parquet`;
}

export function monthOfDay(day: string): string {
  assertDay(day);
  return day.slice(0, 7);
}

function assertHex(prefix: string): void {
  if (!HEX_DIGITS.includes(prefix))
    throw new Error(`Invalid hex prefix ${prefix}`);
}

export function pageFileKey(month: string, prefix: string): string {
  assertHex(prefix);
  return `v1/page/${month}/${prefix}.parquet`;
}

export function personFileKey(month: string, prefix: string): string {
  assertHex(prefix);
  return `v1/person/${month}/${prefix}.parquet`;
}

export function monthManifestKey(month: string): string {
  return `v1/months/${month}.json`;
}

/** Start of a UTC day in ms. */
export function dayStartMs(day: string): number {
  assertDay(day);
  return Date.parse(`${day}T00:00:00.000Z`);
}

export function dayOfMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** UTC days from `from` through `through`, newest first. */
export function daysNewestFirst(from: string, through: string): string[] {
  const days: string[] = [];
  for (let ms = dayStartMs(through); ms >= dayStartMs(from); ms -= 86_400_000) {
    days.push(dayOfMs(ms));
  }
  return days;
}

/** UTC months (YYYY-MM) touching `from` through `through`, newest first. */
export function monthsNewestFirst(from: string, through: string): string[] {
  const months: string[] = [];
  const start = monthOfDay(from);
  let [year, month] = monthOfDay(through).split("-").map(Number);
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (key < start) break;
    months.push(key);
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  return months;
}
