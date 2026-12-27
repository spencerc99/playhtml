// ABOUTME: Weekly erase of site deletes from the archive: rewrites the affected Parquet files without those rows.
// ABOUTME: Until a delete is erased, the Worker hides its rows on every archive read, so this only has to be eventual.

// Usage (from extension/worker):
//   bun scripts/events-archive/apply-deletions.ts --pg "<libpq connection string>" --store remote [--month 2026-05 ...] [--dry-run]
//
// Months covered: every month in the archive's state, plus any --month (a month exported
// and uploaded but not yet served). For each month, a delete needs erasing if it was
// requested after that month's export began (with an hour's margin) and the month's
// manifest doesn't list it yet; older deletes ran before the copy, so their rows were
// never exported. Files go up first, the manifest after; a delete is marked applied in
// Postgres only once every month it touches has been rewritten.

import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import {
  ARCHIVE_STATE_KEY,
  dayFileKey,
  monthManifestKey,
  pageFileKey,
  personFileKey,
  type ArchiveMonthManifest,
  type ArchiveState,
} from "../../src/lib/eventsArchiveLayout";
import { md5Hex } from "../../src/lib/md5";
import {
  COLUMN_LIST,
  DAY_ORDER,
  PAGE_ORDER,
  PERSON_ORDER,
  countByDayAndType,
  sha256File,
  sqlString,
} from "./archiveWriter";
import { storeFromArg, type ArchiveStore } from "./store";
import { monthsBetween } from "./upload";

/** How long a site delete can keep running after it is requested (it deletes in batches). */
const DELETE_MARGIN_MS = 60 * 60 * 1000;

export interface SiteDeletion {
  id: number;
  participant_id: string;
  host: string;
  requested_at: string;
  applied_at: string | null;
}

export interface DeletionSource {
  /** Every delete requested at or after `since`, applied or not. */
  load(since: string): Promise<SiteDeletion[]>;
  markApplied(ids: number[]): Promise<void>;
}

/** archive_site_deletions in Postgres, through DuckDB's postgres extension. */
export class PostgresDeletionSource implements DeletionSource {
  private constructor(
    private readonly connection: DuckDBConnection,
    private readonly instance: DuckDBInstance,
  ) {}

  static async open(pg: string): Promise<PostgresDeletionSource> {
    const instance = await DuckDBInstance.create(":memory:");
    const connection = await instance.connect();
    await connection.run(`INSTALL postgres; LOAD postgres;`);
    await connection.run(`ATTACH ${sqlString(pg)} AS pg (TYPE postgres)`);
    return new PostgresDeletionSource(connection, instance);
  }

  async load(since: string): Promise<SiteDeletion[]> {
    const sql = `SELECT id, participant_id, host, requested_at::text AS requested_at, applied_at::text AS applied_at
                   FROM public.archive_site_deletions WHERE requested_at >= ${sqlString(since)}::timestamptz ORDER BY id`;
    const result = await this.connection.runAndReadAll(
      `SELECT * FROM postgres_query('pg', ${sqlString(sql)})`,
    );
    return result.getRowObjects().map((row) => ({
      id: Number(row.id),
      participant_id: String(row.participant_id),
      host: String(row.host),
      requested_at: new Date(String(row.requested_at)).toISOString(),
      applied_at: row.applied_at === null ? null : String(row.applied_at),
    }));
  }

  async markApplied(ids: number[]): Promise<void> {
    if (!ids.length) return;
    const ints = ids.map((id) => String(Math.trunc(id))).join(", ");
    await this.connection.run(
      `CALL postgres_execute('pg', ${sqlString(
        `UPDATE public.archive_site_deletions SET applied_at = now() WHERE applied_at IS NULL AND id IN (${ints})`,
      )})`,
    );
  }

  close(): void {
    this.connection.closeSync();
    this.instance.closeSync();
  }
}

/** The deletes each month still needs erased. */
export function pendingForMonth(
  manifest: ArchiveMonthManifest,
  deletions: SiteDeletion[],
): SiteDeletion[] {
  const from = Date.parse(manifest.exportStartedAt) - DELETE_MARGIN_MS;
  const done = new Set(manifest.appliedDeletions);
  return deletions.filter(
    (deletion) =>
      Date.parse(deletion.requested_at) >= from && !done.has(deletion.id),
  );
}

const MATCHES_DELETION = `EXISTS (
  SELECT 1 FROM deletions d
   WHERE d.participant_id = t.participant_id
     AND (t.domain = d.host OR ends_with(t.domain, '.' || d.host))
)`;

export interface MonthErase {
  month: string;
  deletions: number[];
  removedRows: number;
  rewrittenFiles: string[];
}

/**
 * Rewrites one month's affected files under `workDir` and uploads them, then the
 * manifest. Returns what changed. With `dryRun`, counts the rows and uploads nothing.
 */
export async function eraseMonth(
  store: ArchiveStore,
  month: string,
  deletions: SiteDeletion[],
  workDir: string,
  dryRun: boolean,
  log: (line: string) => void,
): Promise<MonthErase | null> {
  const manifestPath = join(workDir, monthManifestKey(month));
  if (!(await store.download(monthManifestKey(month), manifestPath))) {
    log(`${month}: no manifest in ${store.name}, skipping`);
    return null;
  }
  const manifest = JSON.parse(
    await readFile(manifestPath, "utf8"),
  ) as ArchiveMonthManifest;
  const pending = pendingForMonth(manifest, deletions);
  if (!pending.length)
    return { month, deletions: [], removedRows: 0, rewrittenFiles: [] };

  const inManifest = new Map(manifest.files.map((file) => [file.key, file]));
  const local = (key: string) => join(workDir, key);
  const fetched = new Set<string>();
  const fetch = async (key: string) => {
    if (fetched.has(key)) return;
    if (!(await store.download(key, local(key))))
      throw new Error(`${key} is in the manifest but not in ${store.name}`);
    fetched.add(key);
  };

  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  try {
    await connection.run(`SET TimeZone = 'UTC'`);
    await connection.run(
      `CREATE TABLE deletions (participant_id VARCHAR, host VARCHAR)`,
    );
    for (const deletion of pending) {
      await connection.run(
        `INSERT INTO deletions VALUES (${sqlString(deletion.participant_id)}, ${sqlString(deletion.host)})`,
      );
    }

    // Every row of a person is in one person file, so it says which day and page files hold them.
    const personKeys = [
      ...new Set(
        pending.map((deletion) =>
          personFileKey(month, md5Hex(deletion.participant_id)[0]),
        ),
      ),
    ].filter((key) => inManifest.has(key));
    for (const key of personKeys) await fetch(key);
    const affected = personKeys.length
      ? await connection.runAndReadAll(
          `SELECT DISTINCT strftime(ts, '%Y-%m-%d') AS day, url_hash[1] AS page_prefix
             FROM read_parquet([${personKeys.map((key) => sqlString(local(key))).join(", ")}]) t
            WHERE ${MATCHES_DELETION}`,
        )
      : null;
    const keys = new Set<string>();
    for (const [day, prefix] of affected?.getRows() ?? []) {
      keys.add(dayFileKey(String(day)));
      if (prefix !== null) keys.add(pageFileKey(month, String(prefix)));
    }
    if (keys.size) for (const key of personKeys) keys.add(key);

    let removedRows = 0;
    const removedByDay: Record<string, Record<string, number>> = {};
    const rewritten: string[] = [];
    for (const key of [...keys].sort()) {
      if (!inManifest.has(key))
        throw new Error(
          `${key} should hold deleted rows but is not in the manifest`,
        );
      await fetch(key);
      const source = `read_parquet(${sqlString(local(key))}) t`;
      const removed = Number(
        (
          await connection.runAndReadAll(
            `SELECT count(*) FROM ${source} WHERE ${MATCHES_DELETION}`,
          )
        ).getRows()[0][0],
      );
      if (!removed) continue;
      const kind = key.startsWith("v1/day/")
        ? "day"
        : key.startsWith("v1/page/")
          ? "page"
          : "person";
      if (kind === "day") {
        removedRows += removed;
        await connection.run(
          `CREATE OR REPLACE TEMP VIEW removed AS SELECT * FROM ${source} WHERE ${MATCHES_DELETION}`,
        );
        for (const [day, byType] of Object.entries(
          await countByDayAndType(connection, "removed"),
        )) {
          for (const [type, n] of Object.entries(byType)) {
            (removedByDay[day] ??= {})[type] =
              (removedByDay[day]?.[type] ?? 0) + n;
          }
        }
      }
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
      const before = inManifest.get(key)!.rows;
      const next = `${local(key)}.next`;
      await connection.run(
        `COPY (SELECT ${COLUMN_LIST} FROM ${source} WHERE NOT ${MATCHES_DELETION} ORDER BY ${order})
           TO ${sqlString(next)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE ${groupSize})`,
      );
      const after = Number(
        (
          await connection.runAndReadAll(
            `SELECT count(*) FROM read_parquet(${sqlString(next)})`,
          )
        ).getRows()[0][0],
      );
      if (after !== before - removed)
        throw new Error(
          `${key}: ${before} - ${removed} should be ${before - removed}, wrote ${after}`,
        );
      const entry = inManifest.get(key)!;
      entry.rows = after;
      entry.bytes = (await stat(next)).size;
      entry.sha256 = await sha256File(next);
      rewritten.push(key);
      if (!dryRun) await store.upload(key, next);
      log(
        `${month}: ${key} ${before} -> ${after}${dryRun ? " (dry run)" : ""}`,
      );
    }

    for (const [day, byType] of Object.entries(removedByDay)) {
      for (const [type, n] of Object.entries(byType)) {
        const left = (manifest.counts[day]?.[type] ?? 0) - n;
        if (left < 0)
          throw new Error(`${day} ${type}: removing ${n} leaves ${left}`);
        if (left === 0) delete manifest.counts[day][type];
        else manifest.counts[day][type] = left;
      }
    }
    manifest.appliedDeletions = [
      ...manifest.appliedDeletions,
      ...pending.map((deletion) => deletion.id),
    ].sort((a, b) => a - b);
    if (!dryRun) {
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      await store.upload(monthManifestKey(month), manifestPath);
    }
    return {
      month,
      deletions: pending.map((deletion) => deletion.id),
      removedRows,
      rewrittenFiles: rewritten,
    };
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
}

async function readState(
  store: ArchiveStore,
  workDir: string,
): Promise<ArchiveState | null> {
  const path = join(workDir, ARCHIVE_STATE_KEY);
  if (!(await store.download(ARCHIVE_STATE_KEY, path))) return null;
  return JSON.parse(await readFile(path, "utf8")) as ArchiveState;
}

export interface ApplyDeletionsResult {
  months: MonthErase[];
  markedApplied: number[];
}

export async function applyDeletions(options: {
  store: ArchiveStore;
  source: DeletionSource;
  extraMonths?: string[];
  dryRun?: boolean;
  log?: (line: string) => void;
}): Promise<ApplyDeletionsResult> {
  const { store, source } = options;
  const dryRun = options.dryRun ?? false;
  const log = options.log ?? ((line: string) => console.log(line));
  const workDir = await mkdtemp(join(tmpdir(), "archive-erase-"));
  try {
    const state = await readState(store, workDir);
    const months = new Set(options.extraMonths ?? []);
    if (state)
      for (const month of monthsBetween(
        state.archivedFrom.slice(0, 7),
        state.archivedBefore.slice(0, 7),
      ))
        months.add(month);

    // Deletes older than the oldest export can't be in any file.
    const all = await source.load("1970-01-01T00:00:00Z");
    const results: MonthErase[] = [];
    for (const month of [...months].sort()) {
      const result = await eraseMonth(
        store,
        month,
        all,
        join(workDir, month),
        dryRun,
        log,
      );
      if (result) results.push(result);
    }
    // Every covered month has now had every delete it needed, so all pending ones are done.
    const markedApplied = all
      .filter((deletion) => deletion.applied_at === null)
      .map((deletion) => deletion.id);
    if (!dryRun) await source.markApplied(markedApplied);
    return { months: results, markedApplied };
  } finally {
    await rm(workDir, { recursive: true, force: true });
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
      "dry-run": { type: "boolean", default: false },
    },
  });
  if (!values.pg || !values.store)
    throw new Error("--pg and --store are required");
  const source = await PostgresDeletionSource.open(values.pg);
  try {
    const result = await applyDeletions({
      store: storeFromArg(values.store),
      source,
      extraMonths: values.month,
      dryRun: values["dry-run"],
    });
    for (const month of result.months) {
      console.log(
        `${month.month}: ${month.deletions.length} deletes, ${month.removedRows} rows, ${month.rewrittenFiles.length} files`,
      );
    }
    console.log(
      `${values["dry-run"] ? "Would mark" : "Marked"} ${result.markedApplied.length} deletes applied`,
    );
  } finally {
    source.close();
  }
}
