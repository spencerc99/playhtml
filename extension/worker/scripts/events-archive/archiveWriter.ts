// ABOUTME: Writes one month of events from a DuckDB table into the archive's three Parquet layouts, plus its manifest.
// ABOUTME: Shared by the export, the site-delete rewrite and the tests, so every file is written the same way.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import {
  ARCHIVE_COLUMNS,
  ARCHIVE_LAYOUT_VERSION,
  DAY_ROW_GROUP_SIZE,
  HEX_DIGITS,
  SORTED_ROW_GROUP_SIZE,
  dayFileKey,
  monthManifestKey,
  pageFileKey,
  personFileKey,
  type ArchiveFileEntry,
  type ArchiveMonthManifest,
} from "../../src/lib/eventsArchiveLayout";

/** The DuckDB column types of an archive table, in ARCHIVE_COLUMNS order. */
export const ARCHIVE_TABLE_DDL = `(
  id VARCHAR NOT NULL,
  type VARCHAR NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  participant_id VARCHAR NOT NULL,
  session_id VARCHAR NOT NULL,
  url VARCHAR,
  url_hash VARCHAR,
  domain VARCHAR,
  viewport_width INTEGER,
  viewport_height INTEGER,
  timezone VARCHAR,
  data VARCHAR NOT NULL
)`;

const COLUMN_LIST = ARCHIVE_COLUMNS.join(", ");

export function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function daysOfMonth(month: string): string[] {
  const [year, monthNumber] = month.split("-").map(Number);
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return Array.from(
    { length: count },
    (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`,
  );
}

export function nextMonth(month: string): string {
  const [year, monthNumber] = month.split("-").map(Number);
  return monthNumber === 12
    ? `${year + 1}-01`
    : `${year}-${String(monthNumber + 1).padStart(2, "0")}`;
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path))
    hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function scalar(
  connection: DuckDBConnection,
  sql: string,
): Promise<number> {
  const result = await connection.runAndReadAll(sql);
  return Number(result.getRows()[0][0]);
}

/** Rows per UTC day per type, the shape of a manifest's counts. */
export async function countByDayAndType(
  connection: DuckDBConnection,
  from: string,
): Promise<Record<string, Record<string, number>>> {
  const counts: Record<string, Record<string, number>> = {};
  const result = await connection.runAndReadAll(
    `SELECT strftime(ts AT TIME ZONE 'UTC', '%Y-%m-%d') AS day, type, count(*) AS n FROM ${from} GROUP BY 1, 2 ORDER BY 1, 2`,
  );
  for (const [day, type, n] of result.getRows()) {
    (counts[String(day)] ??= {})[String(type)] = Number(n);
  }
  return counts;
}

/** The ORDER BY each layout's files are written in. */
export const DAY_ORDER = "type, ts DESC, id DESC";
export const PAGE_ORDER = "url_hash, type, ts DESC, id DESC";
export const PERSON_ORDER = "participant_id, type, ts DESC, id DESC";
export { COLUMN_LIST, sha256File };

async function copyOut(
  connection: DuckDBConnection,
  outDir: string,
  key: string,
  select: string,
  rowGroupSize: number,
): Promise<ArchiveFileEntry | null> {
  const rows = await scalar(connection, `SELECT count(*) FROM (${select})`);
  if (rows === 0) return null;
  const path = join(outDir, key);
  await mkdir(dirname(path), { recursive: true });
  await connection.run(
    `COPY (${select}) TO ${sqlString(path)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE ${rowGroupSize})`,
  );
  const written = await scalar(
    connection,
    `SELECT count(*) FROM read_parquet(${sqlString(path)})`,
  );
  if (written !== rows)
    throw new Error(`${key}: wrote ${written} rows, expected ${rows}`);
  return {
    key,
    rows,
    bytes: (await stat(path)).size,
    sha256: await sha256File(path),
  };
}

/**
 * Writes every file of `month` from `table` (which must hold exactly that month's
 * rows, in ARCHIVE_TABLE_DDL's columns) under `outDir`, checks the copies add up, and
 * writes the month manifest. Returns the manifest.
 */
export async function writeArchiveMonth(
  connection: DuckDBConnection,
  table: string,
  month: string,
  outDir: string,
  source: ArchiveMonthManifest["source"],
  rowGroupSizes: { day: number; sorted: number } = {
    day: DAY_ROW_GROUP_SIZE,
    sorted: SORTED_ROW_GROUP_SIZE,
  },
  exportStartedAt: string = new Date().toISOString(),
): Promise<ArchiveMonthManifest> {
  const start = `TIMESTAMPTZ ${sqlString(`${month}-01 00:00:00+00`)}`;
  const end = `TIMESTAMPTZ ${sqlString(`${nextMonth(month)}-01 00:00:00+00`)}`;
  const outside = await scalar(
    connection,
    `SELECT count(*) FROM ${table} WHERE ts < ${start} OR ts >= ${end}`,
  );
  if (outside > 0)
    throw new Error(`${table} has ${outside} rows outside ${month}`);

  const files: ArchiveFileEntry[] = [];
  const days = daysOfMonth(month);
  for (const day of days) {
    const entry = await copyOut(
      connection,
      outDir,
      dayFileKey(day),
      `SELECT ${COLUMN_LIST} FROM ${table}
        WHERE ts >= TIMESTAMPTZ ${sqlString(`${day} 00:00:00+00`)}
          AND ts < TIMESTAMPTZ ${sqlString(`${day} 00:00:00+00`)} + INTERVAL 1 DAY
        ORDER BY ${DAY_ORDER}`,
      rowGroupSizes.day,
    );
    if (entry) files.push(entry);
  }
  for (const prefix of HEX_DIGITS) {
    const page = await copyOut(
      connection,
      outDir,
      pageFileKey(month, prefix),
      `SELECT ${COLUMN_LIST} FROM ${table}
        WHERE url_hash IS NOT NULL AND url_hash[1] = ${sqlString(prefix)}
        ORDER BY ${PAGE_ORDER}`,
      rowGroupSizes.sorted,
    );
    if (page) files.push(page);
    const person = await copyOut(
      connection,
      outDir,
      personFileKey(month, prefix),
      `SELECT ${COLUMN_LIST} FROM ${table}
        WHERE md5(participant_id)[1] = ${sqlString(prefix)}
        ORDER BY ${PERSON_ORDER}`,
      rowGroupSizes.sorted,
    );
    if (person) files.push(person);
  }

  const total = await scalar(connection, `SELECT count(*) FROM ${table}`);
  const withUrl = await scalar(
    connection,
    `SELECT count(*) FROM ${table} WHERE url_hash IS NOT NULL`,
  );
  const sum = (prefix: string) =>
    files
      .filter((file) => file.key.startsWith(prefix))
      .reduce((acc, file) => acc + file.rows, 0);
  if (sum("v1/day/") !== total)
    throw new Error(
      `${month}: day files hold ${sum("v1/day/")} rows, table ${total}`,
    );
  if (sum("v1/person/") !== total)
    throw new Error(
      `${month}: person files hold ${sum("v1/person/")} rows, table ${total}`,
    );
  if (sum("v1/page/") !== withUrl)
    throw new Error(
      `${month}: page files hold ${sum("v1/page/")} rows, table ${withUrl} with a url`,
    );

  const manifest: ArchiveMonthManifest = {
    version: ARCHIVE_LAYOUT_VERSION,
    month,
    days,
    counts: await countByDayAndType(connection, table),
    files,
    exportStartedAt,
    exportedAt: new Date().toISOString(),
    source,
    rowGroupSizes,
    appliedDeletions: [],
  };
  const manifestPath = join(outDir, monthManifestKey(month));
  await mkdir(dirname(manifestPath), { recursive: true });
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export async function createArchiveTable(
  connection: DuckDBConnection,
  table: string,
): Promise<void> {
  await connection.run(
    `CREATE TABLE IF NOT EXISTS ${table} ${ARCHIVE_TABLE_DDL}`,
  );
}
