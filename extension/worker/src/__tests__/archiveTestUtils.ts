// ABOUTME: Test helpers for the events archive: a bucket backed by local files and a synthetic event generator.
// ABOUTME: The bucket answers ranged reads the way R2 does, and counts them so tests can bound what a read fetches.

import { open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ArchiveBucket } from "../lib/eventsArchive";

export class LocalBucket implements ArchiveBucket {
  requests = 0;
  bytes = 0;

  constructor(private readonly dir: string) {}

  async head(key: string): Promise<{ size: number; etag: string } | null> {
    try {
      const info = await stat(join(this.dir, key));
      return { size: info.size, etag: `${info.size}-${info.mtimeMs}` };
    } catch {
      return null;
    }
  }

  async get(
    key: string,
    options?: {
      range?: { offset: number; length: number };
      onlyIf?: { etagMatches: string };
    },
  ) {
    const path = join(this.dir, key);
    const head = await this.head(key);
    if (!head) return null;
    // R2 answers a failed precondition with the object's metadata and no body.
    if (options?.onlyIf && options.onlyIf.etagMatches !== head.etag) return {};
    this.requests += 1;
    if (!options?.range) {
      const whole = await readFile(path);
      this.bytes += whole.byteLength;
      return {
        arrayBuffer: async () =>
          whole.buffer.slice(
            whole.byteOffset,
            whole.byteOffset + whole.byteLength,
          ) as ArrayBuffer,
      };
    }
    const { offset, length } = options.range;
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, offset);
      this.bytes += length;
      return {
        arrayBuffer: async () =>
          buffer.buffer.slice(
            buffer.byteOffset,
            buffer.byteOffset + length,
          ) as ArrayBuffer,
      };
    } finally {
      await handle.close();
    }
  }
}

export interface SyntheticEvent {
  id: string;
  type: string;
  ts: string;
  participant_id: string;
  session_id: string;
  url: string | null;
  url_hash: string | null;
  domain: string | null;
  viewport_width: number | null;
  viewport_height: number | null;
  timezone: string | null;
  data: string;
}

/**
 * DuckDB SQL producing `n` events in `month` shaped like production: cursor-heavy, a
 * few hundred pages with a skewed popularity, a few participants who own most rows,
 * some rows without a url or timezone, and runs of rows sharing one timestamp so the
 * id tiebreak matters.
 */
export function syntheticEventsSql(
  month: string,
  n: number,
  seed = 0.42,
): string {
  return `SELECT setseed(${seed}) AS s; CREATE OR REPLACE TABLE synthetic AS
WITH base AS (
  SELECT n,
    floor(400 * pow(random(), 3))::int AS page,
    floor(40 * pow(random(), 2))::int AS person,
    random() AS r, random() AS r2,
    -- every fifth row shares the timestamp of the row before it
    (n - CASE WHEN n % 5 = 4 THEN 1 ELSE 0 END) AS tick
  FROM range(${n}) t(n)
)
SELECT
  'e' || lpad(n::varchar, 8, '0') AS id,
  CASE WHEN r < 0.78 THEN 'cursor' WHEN r < 0.92 THEN 'viewport' WHEN r < 0.997 THEN 'navigation' ELSE 'keyboard' END AS type,
  TIMESTAMPTZ '${month}-01 00:00:00+00' + to_microseconds((tick::double / ${n} * 27 * 86400 * 1e6)::bigint) AS ts,
  'pk_' || md5(person::varchar) || md5((person + 1)::varchar) AS participant_id,
  'sid_' || md5((person * 7 + n // 500)::varchar) AS session_id,
  CASE WHEN page % 37 = 5 THEN NULL
       ELSE 'https://' || (['www.youtube.com', 'en.wikipedia.org', 'github.com', 'blog.site' || (page % 9) || '.example'])[1 + page % 4] || '/p/' || page END AS url,
  NULL::varchar AS url_hash,
  NULL::varchar AS domain,
  CASE WHEN person % 6 = 0 THEN NULL ELSE 1200 + person END AS viewport_width,
  800 AS viewport_height,
  CASE WHEN person % 5 = 0 THEN NULL ELSE (['America/Los_Angeles', 'Europe/London', 'Australia/Melbourne'])[1 + person % 3] END AS timezone,
  '{"event": "move", "x": ' || round(r2, 4) || ', "n": ' || n || '}' AS data
FROM base;
UPDATE synthetic SET url_hash = md5(url),
  domain = regexp_replace(regexp_replace(regexp_replace(regexp_replace(url, '^https?://', ''), '^www\\.', ''), '/.*$', ''), ':[0-9]+$', '');`;
}

export interface FixtureWindow {
  from: string;
  before: string;
}

function hostMatches(domain: string | null, host: string): boolean {
  return !!domain && (domain === host || domain.endsWith(`.${host}`));
}

export function newestFirst(
  a: { ts: string; id: string },
  b: { ts: string; id: string },
): number {
  return (
    Date.parse(b.ts) - Date.parse(a.ts) ||
    (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  );
}

/** The rows a read should return: the query's filters over every row, newest first. */
export function referenceRows(
  rows: SyntheticEvent[],
  query: {
    type: string | null;
    domain: string | null;
    pid: string | null;
    urlHashes: string[] | null;
    fromMs: number | null;
    toMs: number | null;
  },
  deletions: { participant_id: string; host: string }[] = [],
  window: FixtureWindow | null = null,
): SyntheticEvent[] {
  const lo = Math.max(
    query.fromMs ?? -Infinity,
    window ? Date.parse(`${window.from}T00:00:00Z`) : -Infinity,
  );
  const hi = Math.min(
    query.toMs ?? Infinity,
    window ? Date.parse(`${window.before}T00:00:00Z`) - 1 : Infinity,
  );
  return rows
    .filter((row) => Date.parse(row.ts) >= lo && Date.parse(row.ts) <= hi)
    .filter((row) => query.type === null || row.type === query.type)
    .filter((row) => query.domain === null || row.domain === query.domain)
    .filter((row) => query.pid === null || row.participant_id === query.pid)
    .filter(
      (row) =>
        query.urlHashes === null ||
        (row.url_hash !== null && query.urlHashes.includes(row.url_hash)),
    )
    .filter(
      (row) =>
        !deletions.some(
          (d) =>
            d.participant_id === row.participant_id &&
            hostMatches(row.domain, d.host),
        ),
    )
    .sort(newestFirst);
}

/**
 * Generates `rowsPerMonth` synthetic events for each month, writes the archive files
 * for `archivedMonths` under `dir`, and returns every generated row (archived or not).
 * `prepare` runs SQL on the synthetic table before it is written.
 */
export async function buildArchiveFixture(options: {
  dir: string;
  months: string[];
  archivedMonths: string[];
  rowsPerMonth: number;
  prepare?: string;
}): Promise<SyntheticEvent[]> {
  const { DuckDBInstance } = await import("@duckdb/node-api");
  const { createArchiveTable, writeArchiveMonth } =
    await import("../../scripts/events-archive/archiveWriter");
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  const all: SyntheticEvent[] = [];
  try {
    await connection.run(`SET TimeZone = 'UTC'`);
    for (const [index, month] of options.months.entries()) {
      await connection.run(
        syntheticEventsSql(month, options.rowsPerMonth, 0.1 + index / 10),
      );
      await connection.run(`UPDATE synthetic SET id = '${month}-' || id`);
      if (options.prepare) await connection.run(options.prepare);
      if (options.archivedMonths.includes(month)) {
        await connection.run("DROP TABLE IF EXISTS events");
        await createArchiveTable(connection, "events");
        await connection.run("INSERT INTO events SELECT * FROM synthetic");
        // Small row groups so reads have to choose among many.
        await writeArchiveMonth(
          connection,
          "events",
          month,
          options.dir,
          "legacy",
          { day: 300, sorted: 100 },
        );
      }
      const rows = await connection.runAndReadAll(
        `SELECT id, type, strftime(ts, '%Y-%m-%dT%H:%M:%S.%gZ') AS ts, participant_id, session_id, url, url_hash, domain,
                viewport_width, viewport_height, timezone, data FROM synthetic`,
      );
      all.push(...(rows.getRowObjectsJS() as unknown as SyntheticEvent[]));
    }
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
  return all;
}
