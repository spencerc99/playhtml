// ABOUTME: Exact id check of archived months against Postgres, hour by hour, and the sweep that copies late rows in.
// ABOUTME: Also checks the old table against the new one by id. Nothing old is dropped until these come back clean.

// Usage (from extension/worker):
//   bun scripts/events-archive/reconcile.ts --pg "<conninfo>" --store remote --month 2026-07 [--month ...] \
//     [--source legacy|v2] [--check]
//   bun scripts/events-archive/reconcile.ts --pg "<conninfo>" --tables-from 2026-12-01 [--tables-to <iso>]
//
// An event can arrive long after its hour was exported (a browser that was offline,
// a retried batch). Per-hour counts can hide that when a delete offsets it, so this
// compares the ids themselves: per hour, a checksum of the sorted ids in Postgres and in
// the month's day files; for any hour that differs, every id.
//
// - Rows in Postgres but not in the archive are late rows. Without --check they are
//   added to the day, page and person files (files first, then the manifest).
// - Rows in the archive but not in Postgres must be explained by a site delete. With
//   --source legacy (the old table holds every row) any other one is a problem. With
//   --source v2 the table holds only some of an archived month (rows that arrived
//   after the switch), so those are expected and only late rows matter.
//
// --tables-from compares collection_events with collection_events_v2 by id, hour by
// hour, for the months kept in Postgres. Both must be clean before the old table goes.

import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import {
  dayFileKey,
  monthManifestKey,
  pageFileKey,
  personFileKey,
  type ArchiveMonthManifest,
} from "../../src/lib/eventsArchiveLayout";
import {
  COLUMN_LIST,
  DAY_ORDER,
  PAGE_ORDER,
  PERSON_ORDER,
  countByDayAndType,
  createArchiveTable,
  sha256File,
  sqlString,
} from "./archiveWriter";
import { sourceSql, type ExportSource } from "./export";
import { storeFromArg, type ArchiveStore } from "./store";

const HOUR_MS = 3_600_000;

function pgQuery(sql: string): string {
  return `postgres_query('pg', ${sqlString(sql)})`;
}

async function rows(
  connection: DuckDBConnection,
  sql: string,
): Promise<unknown[][]> {
  return (await connection.runAndReadAll(sql)).getRows();
}

async function scalar(
  connection: DuckDBConnection,
  sql: string,
): Promise<number> {
  return Number((await rows(connection, sql))[0][0]);
}

/** Per hour of [start, end): row count and md5 of the ids sorted bytewise, as Postgres SQL. */
function pgHourSums(table: string, start: string, end: string): string {
  return `SELECT to_char(date_trunc('hour', ts AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24') AS hour,
                 count(*)::bigint AS n, md5(string_agg(id, ',' ORDER BY id COLLATE "C")) AS sum
            FROM ${table} WHERE ts >= '${start}'::timestamptz AND ts < '${end}'::timestamptz GROUP BY 1`;
}

export interface MonthReconcile {
  month: string;
  hoursChecked: number;
  hoursDiffering: string[];
  /** Late rows: in Postgres, not yet in the archive. */
  missing: number;
  /** In the archive, not in Postgres, matching a site delete. */
  explainedExtra: number;
  /** In the archive, not in Postgres, with no site delete to explain it (legacy only). */
  unexplainedExtra: string[];
  added: number;
  rewrittenFiles: string[];
}

/**
 * Checks one archived month against Postgres by id and, unless `check`, adds late
 * rows to its files.
 */
export async function reconcileMonth(options: {
  pg: string;
  store: ArchiveStore;
  month: string;
  source: ExportSource;
  check: boolean;
  log?: (line: string) => void;
}): Promise<MonthReconcile> {
  const { pg, store, month, source, check } = options;
  const log = options.log ?? ((line: string) => console.log(line));
  const workDir = await mkdtemp(join(tmpdir(), "archive-reconcile-"));
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  const result: MonthReconcile = {
    month,
    hoursChecked: 0,
    hoursDiffering: [],
    missing: 0,
    explainedExtra: 0,
    unexplainedExtra: [],
    added: 0,
    rewrittenFiles: [],
  };
  try {
    await connection.run(`SET TimeZone = 'UTC'`);
    await connection.run(`INSTALL postgres; LOAD postgres;`);
    await connection.run(
      `ATTACH ${sqlString(pg)} AS pg (TYPE postgres, READ_ONLY)`,
    );
    const manifestPath = join(workDir, monthManifestKey(month));
    if (!(await store.download(monthManifestKey(month), manifestPath))) {
      throw new Error(`${month}: no manifest in ${store.name}`);
    }
    const manifest = JSON.parse(
      await readFile(manifestPath, "utf8"),
    ) as ArchiveMonthManifest;
    const inManifest = new Map(manifest.files.map((file) => [file.key, file]));
    const local = (key: string) => join(workDir, key);
    const fetched = new Set<string>();
    const fetch = async (key: string): Promise<boolean> => {
      if (fetched.has(key)) return true;
      if (!inManifest.has(key)) return false;
      if (!(await store.download(key, local(key))))
        throw new Error(`${key} is in the manifest but not in ${store.name}`);
      fetched.add(key);
      return true;
    };

    await createArchiveTable(connection, "late");
    await connection.run(
      `CREATE TABLE deletions AS SELECT * FROM ${pgQuery("SELECT participant_id, host FROM public.archive_site_deletions")}`,
    );
    const table =
      source === "legacy"
        ? "public.collection_events"
        : "public.collection_events_v2";

    for (const day of manifest.days) {
      const start = `${day}T00:00:00Z`;
      const end = new Date(Date.parse(start) + 24 * HOUR_MS).toISOString();
      const pgSums = await rows(
        connection,
        `SELECT hour, n, sum FROM ${pgQuery(pgHourSums(table, start, end))}`,
      );
      // The new table holds only rows that arrived after an archived month was exported,
      // so a day with none of them has nothing to sweep and its file isn't fetched.
      if (source === "v2" && pgSums.length === 0) continue;
      const hasFile = await fetch(dayFileKey(day));
      const archiveSums = hasFile
        ? await rows(
            connection,
            `SELECT strftime(ts, '%Y-%m-%dT%H') AS hour, count(*) AS n, md5(string_agg(id, ',' ORDER BY id)) AS sum
               FROM read_parquet(${sqlString(local(dayFileKey(day)))}) GROUP BY 1`,
          )
        : [];
      const archiveByHour = new Map(
        archiveSums.map(([hour, n, sum]) => [String(hour), `${n}:${sum}`]),
      );
      const pgByHour = new Map(
        pgSums.map(([hour, n, sum]) => [String(hour), `${n}:${sum}`]),
      );
      const hours =
        source === "v2"
          ? new Set(pgByHour.keys())
          : new Set([...archiveByHour.keys(), ...pgByHour.keys()]);
      result.hoursChecked += hours.size;
      for (const hour of [...hours].sort()) {
        if (archiveByHour.get(hour) === pgByHour.get(hour)) continue;
        result.hoursDiffering.push(hour);
        const hourStart = `${hour}:00:00Z`;
        const hourEnd = new Date(Date.parse(hourStart) + HOUR_MS).toISOString();
        await connection.run(
          `CREATE OR REPLACE TABLE pg_hour AS SELECT * FROM ${pgQuery(sourceSql(source, hourStart, hourEnd))}`,
        );
        await connection.run(
          `CREATE OR REPLACE TABLE archive_hour AS SELECT * FROM ${
            hasFile
              ? `read_parquet(${sqlString(local(dayFileKey(day)))})`
              : "(SELECT * FROM late WHERE false)"
          } WHERE ts >= TIMESTAMPTZ ${sqlString(hourStart)} AND ts < TIMESTAMPTZ ${sqlString(hourEnd)}`,
        );
        const missing = await scalar(
          connection,
          `SELECT count(*) FROM pg_hour p WHERE NOT EXISTS (SELECT 1 FROM archive_hour a WHERE a.id = p.id)`,
        );
        result.missing += missing;
        await connection.run(
          `INSERT INTO late SELECT ${COLUMN_LIST} FROM pg_hour p
            WHERE NOT EXISTS (SELECT 1 FROM archive_hour a WHERE a.id = p.id)`,
        );
        const extras = await rows(
          connection,
          `SELECT a.id, EXISTS (
              SELECT 1 FROM deletions d WHERE d.participant_id = a.participant_id
                 AND (a.domain = d.host OR ends_with(a.domain, '.' || d.host))
            ) AS explained
             FROM archive_hour a WHERE NOT EXISTS (SELECT 1 FROM pg_hour p WHERE p.id = a.id)`,
        );
        for (const [id, explained] of extras) {
          if (explained) result.explainedExtra += 1;
          else if (source === "legacy")
            result.unexplainedExtra.push(String(id));
        }
      }
    }
    log(
      `${month}: ${result.hoursChecked} hours, ${result.hoursDiffering.length} differ, ${result.missing} late rows, ` +
        `${result.explainedExtra} deleted, ${result.unexplainedExtra.length} unexplained`,
    );
    if (check || result.missing === 0) return result;

    // Add the late rows to every file that should hold them.
    const keys = new Set<string>();
    for (const [day, prefix, personPrefix] of await rows(
      connection,
      `SELECT DISTINCT strftime(ts, '%Y-%m-%d'), url_hash[1], md5(participant_id)[1] FROM late`,
    )) {
      keys.add(dayFileKey(String(day)));
      if (prefix !== null) keys.add(pageFileKey(month, String(prefix)));
      keys.add(personFileKey(month, String(personPrefix)));
    }
    for (const key of [...keys].sort()) {
      const kind = key.startsWith("v1/day/")
        ? "day"
        : key.startsWith("v1/page/")
          ? "page"
          : "person";
      const belongs =
        kind === "day"
          ? `strftime(ts, '%Y-%m-%d') = ${sqlString(key.slice(7, 17).replaceAll("/", "-"))}`
          : kind === "page"
            ? `url_hash IS NOT NULL AND url_hash[1] = ${sqlString(key.slice(-9, -8))}`
            : `md5(participant_id)[1] = ${sqlString(key.slice(-9, -8))}`;
      const adding = await scalar(
        connection,
        `SELECT count(*) FROM late WHERE ${belongs}`,
      );
      const exists = await fetch(key);
      const before = exists ? inManifest.get(key)!.rows : 0;
      const old = exists
        ? `SELECT ${COLUMN_LIST} FROM read_parquet(${sqlString(local(key))}) UNION ALL `
        : "";
      const order =
        kind === "day"
          ? DAY_ORDER
          : kind === "page"
            ? PAGE_ORDER
            : PERSON_ORDER;
      const groupSize =
        kind === "day"
          ? manifest.rowGroupSizes.day
          : manifest.rowGroupSizes.sorted;
      const next = `${local(key)}.next`;
      await mkdir(dirname(next), { recursive: true });
      await connection.run(
        `COPY (SELECT * FROM (${old}SELECT ${COLUMN_LIST} FROM late WHERE ${belongs}) ORDER BY ${order})
           TO ${sqlString(next)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE ${groupSize})`,
      );
      const after = await scalar(
        connection,
        `SELECT count(*) FROM read_parquet(${sqlString(next)})`,
      );
      if (after !== before + adding)
        throw new Error(
          `${key}: ${before} + ${adding} should be ${before + adding}, wrote ${after}`,
        );
      const entry = {
        key,
        rows: after,
        bytes: (await stat(next)).size,
        sha256: await sha256File(next),
      };
      if (exists) Object.assign(inManifest.get(key)!, entry);
      else {
        manifest.files.push(entry);
        inManifest.set(key, entry);
      }
      await store.upload(key, next);
      result.rewrittenFiles.push(key);
      log(`${month}: ${key} ${before} -> ${after}`);
    }
    for (const [day, byType] of Object.entries(
      await countByDayAndType(connection, "late"),
    )) {
      for (const [type, n] of Object.entries(byType)) {
        (manifest.counts[day] ??= {})[type] =
          (manifest.counts[day][type] ?? 0) + n;
      }
    }
    manifest.files.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await store.upload(monthManifestKey(month), manifestPath);
    result.added = result.missing;
    return result;
  } finally {
    connection.closeSync();
    instance.closeSync();
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Hours of [from, to) whose ids differ between the old and the new table. */
export async function compareTablesById(
  pg: string,
  from: string,
  to: string,
): Promise<string[]> {
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  try {
    await connection.run(`INSTALL postgres; LOAD postgres;`);
    await connection.run(
      `ATTACH ${sqlString(pg)} AS pg (TYPE postgres, READ_ONLY)`,
    );
    const differing: string[] = [];
    // A day per query keeps each one on the ts index.
    for (let ms = Date.parse(from); ms < Date.parse(to); ms += 24 * HOUR_MS) {
      const start = new Date(ms).toISOString();
      const end = new Date(
        Math.min(ms + 24 * HOUR_MS, Date.parse(to)),
      ).toISOString();
      const legacy = await rows(
        connection,
        `SELECT hour, n, sum FROM ${pgQuery(pgHourSums("public.collection_events", start, end))}`,
      );
      const v2 = await rows(
        connection,
        `SELECT hour, n, sum FROM ${pgQuery(pgHourSums("public.collection_events_v2", start, end))}`,
      );
      const a = new Map(
        legacy.map(([hour, n, sum]) => [String(hour), `${n}:${sum}`]),
      );
      const b = new Map(
        v2.map(([hour, n, sum]) => [String(hour), `${n}:${sum}`]),
      );
      for (const hour of new Set([...a.keys(), ...b.keys()]))
        if (a.get(hour) !== b.get(hour)) differing.push(hour);
    }
    return differing.sort();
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
      store: { type: "string" },
      month: { type: "string", multiple: true },
      source: { type: "string", default: "legacy" },
      check: { type: "boolean", default: false },
      "tables-from": { type: "string" },
      "tables-to": { type: "string" },
    },
  });
  if (!values.pg) throw new Error("--pg is required");
  let failed = false;
  if (values["tables-from"]) {
    const to =
      values["tables-to"] ?? new Date(Date.now() - HOUR_MS).toISOString();
    const differing = await compareTablesById(
      values.pg,
      values["tables-from"],
      to,
    );
    console.log(
      `old and new table: ${differing.length} hours differ${differing.length ? `: ${differing.slice(0, 20).join(", ")}` : ""}`,
    );
    failed ||= differing.length > 0;
  }
  if (values.month?.length) {
    if (!values.store) throw new Error("--store is required with --month");
    if (values.source !== "legacy" && values.source !== "v2")
      throw new Error("--source must be legacy or v2");
    for (const month of values.month) {
      if (!/^\d{4}-\d{2}$/.test(month))
        throw new Error(`Invalid month ${month}`);
      const result = await reconcileMonth({
        pg: values.pg,
        store: storeFromArg(values.store),
        month,
        source: values.source,
        check: values.check,
      });
      failed ||=
        result.unexplainedExtra.length > 0 ||
        (values.check && result.missing > 0);
      if (result.unexplainedExtra.length)
        console.log(
          `  unexplained: ${result.unexplainedExtra.slice(0, 20).join(", ")}`,
        );
    }
  }
  process.exit(failed ? 1 : 0);
}
