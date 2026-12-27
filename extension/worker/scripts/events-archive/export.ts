// ABOUTME: Copies whole months of collection_events from Postgres into local archive Parquet files, read-only on Postgres.
// ABOUTME: Resumable per hour; every hour's row count is checked against Postgres before the month's files are written.

// Usage (from extension/worker):
//   bun scripts/events-archive/export.ts --pg "<libpq connection string>" \
//     --month 2026-07 [--month 2026-08 ...] --out ~/Data/wwo-events-archive [--source legacy|v2]
//
// Reads Postgres one hour at a time through the ts index (postgres_query runs the SQL
// as written, so DuckDB never scans the whole table). Nothing is written to Postgres.
// Staged rows live in <out>/.work/<month>.duckdb, so a stopped run picks up where it
// left off. Upload the result with upload.ts.

import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import {
  createArchiveTable,
  nextMonth,
  sqlString,
  writeArchiveMonth,
} from "./archiveWriter";

export type ExportSource = "legacy" | "v2";

/** Rows of [start, end) in the archive's column shape, as Postgres SQL. */
export function sourceSql(
  source: ExportSource,
  start: string,
  end: string,
): string {
  const range = `ts >= '${start}'::timestamptz AND ts < '${end}'::timestamptz`;
  if (source === "legacy") {
    return `SELECT e.id, e.type, e.ts, e.participant_id, e.session_id, e.url, md5(e.url) AS url_hash,
                   e.domain, e.viewport_width, e.viewport_height, e.timezone, e.data::text AS data
              FROM public.collection_events e WHERE e.${range}`;
  }
  return `SELECT e.id, e.type, e.ts, p.pid AS participant_id, s.session_id, pg.url, pg.url_hash,
                 d.domain, e.viewport_width, e.viewport_height, tz.timezone, e.data::text AS data
            FROM public.collection_events_v2 e
            JOIN public.event_participants p ON p.participant_no = e.participant_no
            JOIN public.event_sessions s ON s.session_no = e.session_no
            LEFT JOIN public.event_pages pg ON pg.page_no = e.page_no
            LEFT JOIN public.event_domains d ON d.domain_no = e.domain_no
            LEFT JOIN public.event_timezones tz ON tz.timezone_no = e.timezone_no
           WHERE e.${range}`;
}

function countSql(source: ExportSource, start: string, end: string): string {
  const table =
    source === "legacy"
      ? "public.collection_events"
      : "public.collection_events_v2";
  return `SELECT count(*)::bigint AS n FROM ${table} WHERE ts >= '${start}'::timestamptz AND ts < '${end}'::timestamptz`;
}

async function scalar(
  connection: DuckDBConnection,
  sql: string,
): Promise<number> {
  return Number((await connection.runAndReadAll(sql)).getRows()[0][0]);
}

function pgQuery(sql: string): string {
  return `postgres_query('pg', ${sqlString(sql)})`;
}

function hoursOfMonth(month: string): string[] {
  const hours: string[] = [];
  const end = Date.parse(`${nextMonth(month)}-01T00:00:00Z`);
  for (
    let ms = Date.parse(`${month}-01T00:00:00Z`);
    ms < end;
    ms += 3_600_000
  ) {
    hours.push(new Date(ms).toISOString());
  }
  return hours;
}

export interface ExportMonthOptions {
  pg: string;
  month: string;
  outDir: string;
  source: ExportSource;
  log?: (line: string) => void;
}

/** Stages, checks and writes one month. Returns the manifest's file count and rows. */
export async function exportMonth(
  options: ExportMonthOptions,
): Promise<{ rows: number; files: number }> {
  const { pg, month, outDir, source } = options;
  const log = options.log ?? ((line: string) => console.log(line));
  const workDir = join(outDir, ".work");
  await mkdir(workDir, { recursive: true });
  const instance = await DuckDBInstance.create(
    join(workDir, `${month}.duckdb`),
  );
  const connection = await instance.connect();
  try {
    await connection.run(`SET TimeZone = 'UTC'`);
    await connection.run(`INSTALL postgres; LOAD postgres;`);
    await connection.run(
      `ATTACH ${sqlString(pg)} AS pg (TYPE postgres, READ_ONLY)`,
    );
    await createArchiveTable(connection, "events");
    await connection.run(
      `CREATE TABLE IF NOT EXISTS exported_hours (hour TIMESTAMPTZ PRIMARY KEY, rows BIGINT NOT NULL)`,
    );
    // The first run's start, kept across resumes: site deletes from then on may have
    // missed rows that were already copied, so the erase job checks them against this.
    await connection.run(
      `CREATE TABLE IF NOT EXISTS export_meta (started_at VARCHAR NOT NULL)`,
    );
    if (!(await scalar(connection, "SELECT count(*) FROM export_meta"))) {
      await connection.run(
        `INSERT INTO export_meta VALUES (${sqlString(new Date().toISOString())})`,
      );
    }
    const startedAt = String(
      (
        await connection.runAndReadAll("SELECT started_at FROM export_meta")
      ).getRows()[0][0],
    );

    const hours = hoursOfMonth(month);
    for (const [index, hour] of hours.entries()) {
      const end =
        index + 1 < hours.length
          ? hours[index + 1]
          : `${nextMonth(month)}-01T00:00:00.000Z`;
      const done = await scalar(
        connection,
        `SELECT count(*) FROM exported_hours WHERE hour = TIMESTAMPTZ ${sqlString(hour)}`,
      );
      if (done) continue;
      for (let attempt = 1; ; attempt += 1) {
        await connection.run("BEGIN");
        await connection.run(
          `DELETE FROM events WHERE ts >= TIMESTAMPTZ ${sqlString(hour)} AND ts < TIMESTAMPTZ ${sqlString(end)}`,
        );
        await connection.run(
          `INSERT INTO events SELECT * FROM ${pgQuery(sourceSql(source, hour, end))}`,
        );
        const staged = await scalar(
          connection,
          `SELECT count(*) FROM events WHERE ts >= TIMESTAMPTZ ${sqlString(hour)} AND ts < TIMESTAMPTZ ${sqlString(end)}`,
        );
        const expected = await scalar(
          connection,
          `SELECT n FROM ${pgQuery(countSql(source, hour, end))}`,
        );
        if (staged === expected) {
          await connection.run(
            `INSERT INTO exported_hours VALUES (TIMESTAMPTZ ${sqlString(hour)}, ${staged})`,
          );
          await connection.run("COMMIT");
          break;
        }
        await connection.run("ROLLBACK");
        // A site delete or a late upload can land between the copy and the count.
        if (attempt >= 3)
          throw new Error(
            `${hour}: copied ${staged} rows, Postgres has ${expected}`,
          );
        log(`${hour}: copied ${staged}, Postgres has ${expected}; retrying`);
      }
      if (index % 24 === 23) log(`${month}: staged through ${end}`);
    }

    const rows = await scalar(connection, "SELECT count(*) FROM events");
    const manifest = await writeArchiveMonth(
      connection,
      "events",
      month,
      outDir,
      source,
      undefined,
      startedAt,
    );
    log(`${month}: ${rows} rows in ${manifest.files.length} files`);
    return { rows, files: manifest.files.length };
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
}

/** Per day and type: rows in the export vs daily_counts. Deleted sites make exports lower. */
export async function compareDailyCounts(
  pg: string,
  outDir: string,
  month: string,
): Promise<string[]> {
  const { readFile } = await import("node:fs/promises");
  const manifest = JSON.parse(
    await readFile(join(outDir, "v1", "months", `${month}.json`), "utf8"),
  ) as {
    counts: Record<string, Record<string, number>>;
  };
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  try {
    await connection.run(`INSTALL postgres; LOAD postgres;`);
    await connection.run(
      `ATTACH ${sqlString(pg)} AS pg (TYPE postgres, READ_ONLY)`,
    );
    const result = await connection.runAndReadAll(
      `SELECT day::varchar, type, count FROM ${pgQuery(
        `SELECT day, type, count FROM public.daily_counts WHERE day >= '${month}-01' AND day < '${nextMonth(month)}-01'`,
      )}`,
    );
    const lines: string[] = [];
    for (const [day, type, count] of result.getRows()) {
      const exported = manifest.counts[String(day)]?.[String(type)] ?? 0;
      if (exported !== Number(count))
        lines.push(
          `${day} ${type}: exported ${exported}, daily_counts ${count}`,
        );
    }
    return lines;
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const { values } = parseArgs({
    options: {
      pg: { type: "string" },
      month: { type: "string", multiple: true },
      out: { type: "string" },
      source: { type: "string", default: "legacy" },
    },
  });
  if (!values.pg || !values.month?.length || !values.out) {
    console.error(
      "Usage: export.ts --pg <conninfo> --month YYYY-MM [--month ...] --out <dir> [--source legacy|v2]",
    );
    process.exit(2);
  }
  if (values.source !== "legacy" && values.source !== "v2")
    throw new Error("--source must be legacy or v2");
  for (const month of values.month) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`Invalid month ${month}`);
    await exportMonth({
      pg: values.pg,
      month,
      outDir: values.out,
      source: values.source,
    });
    for (const line of await compareDailyCounts(values.pg, values.out, month))
      console.log(`  ${line}`);
  }
}
