// ABOUTME: Exports a month from a real Postgres (production table shape) and checks the files against Postgres itself.
// ABOUTME: Runs only with EVENTS_ARCHIVE_TEST_PG set to a libpq connection string for an empty, throwaway database (needs psql).

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportMonth } from "../../scripts/events-archive/export";
import {
  PostgresDeletionSource,
  applyDeletions,
} from "../../scripts/events-archive/apply-deletions";
import { DirStore } from "../../scripts/events-archive/store";
import {
  compareTablesById,
  reconcileMonth,
} from "../../scripts/events-archive/reconcile";
import { verifyMonths } from "../../scripts/events-archive/upload";
import { sqlString } from "../../scripts/events-archive/archiveWriter";
import { EventsArchive } from "../lib/eventsArchive";
import {
  ARCHIVE_STATE_KEY,
  type ArchiveMonthManifest,
} from "../lib/eventsArchiveLayout";
import { LocalBucket, syntheticEventsSql } from "./archiveTestUtils";
import { writeFile, mkdir } from "node:fs/promises";

const PG = process.env.EVENTS_ARCHIVE_TEST_PG;
const MIGRATIONS = [
  "20261030014153_extension_participant_restore_index.sql",
  "20261108220000_extension_delete_participant_site_events.sql",
  "20261118010000_extension_events_urlhash_type_ts_index.sql",
  "20261118010100_extension_page_events.sql",
  "20261226200000_extension_delete_site_events_underscore.sql",
  "20261227090000_extension_collection_events_rpcs.sql",
  "20261227090100_extension_collection_events_v2.sql",
  "20261227090200_extension_archive_site_deletions.sql",
];
const MONTH = "2026-07";
const ROWS = 30_000;

let instance: DuckDBInstance;
let db: DuckDBConnection;
let outLegacy: string;
let outV2: string;

/** Runs SQL (several statements allowed) through psql, as the other database tests do. */
async function pgExec(sql: string): Promise<void> {
  execFileSync(
    process.env.PSQL ?? "psql",
    [PG!, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-1", "-f", "-"],
    { input: sql, stdio: ["pipe", "ignore", "inherit"] },
  );
}

async function pgRows(sql: string): Promise<Record<string, unknown>[]> {
  return (
    await db.runAndReadAll(
      `SELECT * FROM postgres_query('pgw', ${sqlString(sql)})`,
    )
  ).getRowObjectsJS() as Record<string, unknown>[];
}

describe.skipIf(!PG)("events archive export from Postgres", () => {
  beforeAll(async () => {
    instance = await DuckDBInstance.create(":memory:");
    db = await instance.connect();
    await db.run(`SET TimeZone = 'UTC'; INSTALL postgres; LOAD postgres;`);
    await db.run(`ATTACH ${sqlString(PG!)} AS pgw (TYPE postgres)`);
    await pgExec(`do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
    end $$`);
    await pgExec(`create table public.collection_events (
      id text primary key, type text not null, ts timestamptz not null,
      participant_id text not null, session_id text not null, url text,
      viewport_width integer, viewport_height integer, timezone text, data jsonb not null,
      domain text generated always as (regexp_replace(regexp_replace(regexp_replace(regexp_replace(url, '^https?://', ''), '^www\\.', ''), '/.*$', ''), ':[0-9]+$', '')) stored);
      create index idx_events_ts on public.collection_events (ts desc);
      create index idx_events_type_ts_desc on public.collection_events (type, ts desc);
      create table public.daily_counts (day date not null, type text not null, count integer not null default 0, primary key (day, type));
      create function public.increment_daily_count() returns trigger language plpgsql as $f$
      begin
        insert into daily_counts (day, type, count) values (date_trunc('day', new.ts)::date, new.type, 1)
        on conflict (day, type) do update set count = daily_counts.count + 1;
        return new;
      end; $f$;
      create trigger trg_daily_count after insert on public.collection_events for each row execute function public.increment_daily_count();`);
    for (const migration of MIGRATIONS) {
      await pgExec(
        await readFile(
          join(__dirname, "../../../../supabase/migrations", migration),
          "utf8",
        ),
      );
    }
    // Rows straddle the month on both sides, with odd characters in the payload.
    await db.run(syntheticEventsSql(MONTH, ROWS));
    await db.run(
      `UPDATE synthetic SET ts = ts - INTERVAL 2 DAY WHERE id < 'e00000300'`,
    );
    await db.run(
      `UPDATE synthetic SET data = '{"event": "type", "text": "caf\u00e9 \u2192 \\"quoted\\" \\\\ back", "n": 1}' WHERE id = 'e00001000'`,
    );
    await db.run(`INSERT INTO pgw.public.collection_events (id, type, ts, participant_id, session_id, url, viewport_width, viewport_height, timezone, data)
      SELECT id, type, ts, participant_id, session_id, url, viewport_width, viewport_height, timezone, data::json FROM synthetic`);
    await pgExec(`update public.collection_events_storage set phase = 'dual'`);
    await pgExec(
      `select public.collection_events_v2_backfill('-infinity', 'infinity')`,
    );
    outLegacy = await mkdtemp(join(tmpdir(), "archive-export-legacy-"));
    outV2 = await mkdtemp(join(tmpdir(), "archive-export-v2-"));
  }, 300_000);

  afterAll(async () => {
    db?.closeSync();
    instance?.closeSync();
    for (const dir of [outLegacy, outV2])
      if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("exports a month whose files match Postgres row for row", async () => {
    const lines: string[] = [];
    const result = await exportMonth({
      pg: PG!,
      month: MONTH,
      outDir: outLegacy,
      source: "legacy",
      log: (line) => lines.push(line),
    });
    const [{ n }] = await pgRows(
      `select count(*)::int as n from public.collection_events where ts >= '${MONTH}-01' and ts < '2026-08-01'`,
    );
    expect(result.rows).toBe(n);
    expect(result.rows).toBeLessThan(ROWS);

    const manifest = JSON.parse(
      await readFile(join(outLegacy, "v1/months", `${MONTH}.json`), "utf8"),
    ) as ArchiveMonthManifest;
    const counted = Object.values(manifest.counts).reduce(
      (sum, byType) => sum + Object.values(byType).reduce((a, b) => a + b, 0),
      0,
    );
    expect(counted).toBe(n);

    // Read the files back the way the Worker does and compare whole rows with Postgres.
    await mkdir(join(outLegacy, "v1"), { recursive: true });
    await writeFile(
      join(outLegacy, ARCHIVE_STATE_KEY),
      JSON.stringify({
        archivedFrom: `${MONTH}-01`,
        archivedBefore: "2026-08-01",
      }),
    );
    const archive = new EventsArchive(new LocalBucket(outLegacy));
    const [{ pid }] = await pgRows(
      `select participant_id as pid from public.collection_events group by 1 order by count(*) desc limit 1`,
    );
    const fromPg =
      await pgRows(`select id, type, to_char(ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ts, participant_id, session_id, url,
        viewport_width, viewport_height, timezone, data::text as data, domain
      from public.collection_events where participant_id = '${pid}' and type = 'cursor' and ts >= '${MONTH}-01' and ts < '2026-08-01'
      order by ts desc, id desc`);
    const fromArchive = await archive.readPage(
      {
        type: "cursor",
        domain: null,
        pid: String(pid),
        urlHashes: null,
        fromMs: null,
        toMs: null,
      },
      null,
      100_000,
      [],
    );
    expect(
      fromArchive.map((row) => ({ ...row, data: JSON.stringify(row.data) })),
    ).toEqual(
      fromPg.map((row) => ({
        ...row,
        data: JSON.stringify(JSON.parse(String(row.data))),
      })),
    );
    const special = (
      await archive.readPage(
        {
          type: null,
          domain: null,
          pid: null,
          urlHashes: null,
          fromMs: null,
          toMs: null,
        },
        null,
        100_000,
        [],
      )
    ).find((row) => row.id === "e00001000");
    expect(special?.data).toEqual({
      event: "type",
      text: 'café → "quoted" \\ back',
      n: 1,
    });
  }, 300_000);

  it("picks up a stopped export without copying anything twice", async () => {
    const before = JSON.parse(
      await readFile(join(outLegacy, "v1/months", `${MONTH}.json`), "utf8"),
    ) as ArchiveMonthManifest;
    const again = await exportMonth({
      pg: PG!,
      month: MONTH,
      outDir: outLegacy,
      source: "legacy",
      log: () => {},
    });
    const after = JSON.parse(
      await readFile(join(outLegacy, "v1/months", `${MONTH}.json`), "utf8"),
    ) as ArchiveMonthManifest;
    expect(again.rows).toBe(
      before.files
        .filter((f) => f.key.startsWith("v1/person/"))
        .reduce((a, f) => a + f.rows, 0),
    );
    expect(after.files.map((f) => [f.key, f.rows, f.sha256])).toEqual(
      before.files.map((f) => [f.key, f.rows, f.sha256]),
    );
  }, 300_000);

  it("exports the same files from the slim table as from the old one", async () => {
    await exportMonth({
      pg: PG!,
      month: MONTH,
      outDir: outV2,
      source: "v2",
      log: () => {},
    });
    const legacy = JSON.parse(
      await readFile(join(outLegacy, "v1/months", `${MONTH}.json`), "utf8"),
    ) as ArchiveMonthManifest;
    const v2 = JSON.parse(
      await readFile(join(outV2, "v1/months", `${MONTH}.json`), "utf8"),
    ) as ArchiveMonthManifest;
    expect(v2.counts).toEqual(legacy.counts);
    expect(v2.files.map((f) => [f.key, f.rows, f.sha256])).toEqual(
      legacy.files.map((f) => [f.key, f.rows, f.sha256]),
    );
  }, 300_000);

  it("erases a site delete made after the export from the files, then marks it applied", async () => {
    const [{ pid }] = await pgRows(
      `select participant_id as pid from public.collection_events where domain like '%wikipedia.org' group by 1 order by count(*) desc limit 1`,
    );
    const archive = new EventsArchive(new LocalBucket(outLegacy));
    const all = {
      type: null,
      domain: null,
      pid: String(pid),
      urlHashes: null,
      fromMs: null,
      toMs: null,
    };
    const before = await archive.readPage(all, null, 100_000, []);
    const onSite = before.filter((row) =>
      row.domain?.endsWith("wikipedia.org"),
    );
    expect(onSite.length).toBeGreaterThan(0);

    // The real delete, in batches as the Worker calls it; it leaves one pending record.
    for (let guard = 0; guard < 100; guard += 1) {
      const [{ n }] = await pgRows(
        `select public.delete_participant_site_events('${pid}', 'wikipedia.org', 500) as n`,
      );
      if (Number(n) === 0) break;
    }
    const pending = await pgRows(
      `select id, applied_at from public.archive_site_deletions where participant_id = '${pid}'`,
    );
    expect(pending).toHaveLength(1);
    expect(pending[0].applied_at).toBeNull();

    const source = await PostgresDeletionSource.open(PG!);
    try {
      const result = await applyDeletions({
        store: new DirStore(outLegacy),
        source,
        log: () => {},
      });
      expect(result.months.map((month) => month.removedRows)).toEqual([
        onSite.length,
      ]);
    } finally {
      source.close();
    }
    const [{ applied }] = await pgRows(
      `select count(*)::int as applied from public.archive_site_deletions where participant_id = '${pid}' and applied_at is not null`,
    );
    expect(applied).toBe(1);
    const after = await new EventsArchive(new LocalBucket(outLegacy)).readPage(
      all,
      null,
      100_000,
      [],
    );
    expect(after.map((row) => row.id)).toEqual(
      before
        .filter((row) => !row.domain?.endsWith("wikipedia.org"))
        .map((row) => row.id),
    );
  }, 300_000);

  it("records a pending archive delete for a site with an underscore in its name", async () => {
    const [{ n }] = await pgRows(
      `select public.delete_participant_site_events('pk_underscore', 'my_app.example.com') as n`,
    );
    expect(Number(n)).toBe(0);
    const pending = await pgRows(
      `select host from public.archive_site_deletions where participant_id = 'pk_underscore' and applied_at is null`,
    );
    expect(pending.map((row) => row.host)).toEqual(["my_app.example.com"]);
  });

  it("finds late rows by id, even when a count hides them, and copies them into the archive", async () => {
    // Three rows arrive after their hours were exported; in one of those hours another
    // row is removed outside any site delete, so that hour's count is unchanged.
    const [{ pid, url }] = await pgRows(
      `select participant_id as pid, url from public.collection_events where url like '%github.com%' limit 1`,
    );
    const late = ["late-a", "late-b", "late-c"];
    const hours = ["2026-07-03 05", "2026-07-03 05", "2026-07-19 22"];
    for (const [i, id] of late.entries()) {
      await pgExec(`insert into public.collection_events (id, type, ts, participant_id, session_id, url, viewport_width, viewport_height, timezone, data)
        values ('${id}', 'cursor', '${hours[i]}:30:0${i}+00', '${pid}', 'sid_late', '${url}', 1300, 800, 'Europe/London', '{"x": 0.5, "y": 0.5, "event": "move"}')`);
    }
    const [{ gone }] = await pgRows(
      `select id as gone from public.collection_events where ts >= '2026-07-19 22:00+00' and ts < '2026-07-19 23:00+00'
          and id not like 'late-%' and domain not like '%wikipedia.org' order by id limit 1`,
    );
    await pgExec(`delete from public.collection_events where id = '${gone}'`);

    const store = new DirStore(outLegacy);
    const checked = await reconcileMonth({
      pg: PG!,
      store,
      month: MONTH,
      source: "legacy",
      check: true,
      log: () => {},
    });
    expect(checked.missing).toBe(3);
    expect(checked.unexplainedExtra).toEqual([String(gone)]);
    expect(checked.hoursDiffering).toEqual(["2026-07-03T05", "2026-07-19T22"]);
    // The site-deleted rows from the test before are in neither, so they don't show.
    expect(checked.explainedExtra).toBe(0);

    const swept = await reconcileMonth({
      pg: PG!,
      store,
      month: MONTH,
      source: "legacy",
      check: false,
      log: () => {},
    });
    expect(swept.added).toBe(3);
    expect(await verifyMonths(store, [MONTH], true)).toEqual([]);
    const archive = new EventsArchive(new LocalBucket(outLegacy));
    const base = {
      domain: null,
      pid: null,
      urlHashes: null,
      fromMs: null,
      toMs: null,
    };
    const byPerson = await archive.readPage(
      { ...base, type: "cursor", pid: String(pid) },
      null,
      100_000,
      [],
    );
    const byDay = await archive.readPage(
      {
        ...base,
        type: "cursor",
        fromMs: Date.parse("2026-07-03T05:00:00Z"),
        toMs: Date.parse("2026-07-03T05:59:59Z"),
      },
      null,
      100_000,
      [],
    );
    const byPage = await archive.readPage(
      {
        ...base,
        type: "cursor",
        urlHashes: [createHash("md5").update(String(url)).digest("hex")],
      },
      null,
      100_000,
      [],
    );
    for (const found of [byPerson, byPage])
      expect(late.every((id) => found.some((row) => row.id === id))).toBe(true);
    expect(
      byDay
        .filter((row) => row.id.startsWith("late-"))
        .map((row) => row.id)
        .sort(),
    ).toEqual(["late-a", "late-b"]);

    const again = await reconcileMonth({
      pg: PG!,
      store,
      month: MONTH,
      source: "legacy",
      check: true,
      log: () => {},
    });
    expect(again.missing).toBe(0);
    expect(again.hoursDiffering).toEqual(["2026-07-19T22"]);
  }, 300_000);

  it("compares the old and new tables by id, and sweeps late rows from the new table", async () => {
    // The late rows went into the old table only, and the removed row is still in the new one.
    expect(
      await compareTablesById(
        PG!,
        `${MONTH}-01T00:00:00Z`,
        "2026-08-01T00:00:00Z",
      ),
    ).toEqual(["2026-07-03T05", "2026-07-19T22"]);
    await pgExec(
      `select public.collection_events_v2_backfill('2026-07-01', '2026-08-01')`,
    );
    const [{ gone }] = await pgRows(
      `select v.id as gone from public.collection_events_v2 v where v.ts >= '2026-07-19 22:00+00' and v.ts < '2026-07-19 23:00+00'
          and not exists (select 1 from public.collection_events e where e.id = v.id)`,
    );
    await pgExec(
      `delete from public.collection_events_v2 where id = '${gone}'`,
    );
    expect(
      await compareTablesById(
        PG!,
        `${MONTH}-01T00:00:00Z`,
        "2026-08-01T00:00:00Z",
      ),
    ).toEqual([]);

    // A row that reaches only the new table after the switch is swept in from there.
    await pgExec(`insert into public.collection_events (id, type, ts, participant_id, session_id, url, viewport_width, viewport_height, timezone, data)
      select 'late-v2', type, ts + interval '1 second', participant_id, session_id, url, viewport_width, viewport_height, timezone, data
        from public.collection_events where id = 'late-c'`);
    await pgExec(
      `select public.collection_events_v2_backfill('2026-07-19 22:00', '2026-07-19 23:00')`,
    );
    await pgExec(`delete from public.collection_events where id = 'late-v2'`);
    const swept = await reconcileMonth({
      pg: PG!,
      store: new DirStore(outLegacy),
      month: MONTH,
      source: "v2",
      check: false,
      log: () => {},
    });
    expect(swept.added).toBe(1);
    expect(swept.unexplainedExtra).toEqual([]);
  }, 300_000);
});
