// ABOUTME: The weekly site-delete erase against archive files written by the real writer, read back by the Worker reader.
// ABOUTME: Checks rows are gone from all three layouts, everything else is untouched, and the job is safe to rerun.

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  EventsArchive,
  type ArchiveCursor,
  type ArchiveQuery,
  type ArchiveRow,
} from "../lib/eventsArchive";
import {
  ARCHIVE_STATE_KEY,
  monthManifestKey,
  type ArchiveMonthManifest,
} from "../lib/eventsArchiveLayout";
import { md5Hex } from "../lib/md5";
import {
  applyDeletions,
  type DeletionSource,
  type SiteDeletion,
} from "../../scripts/events-archive/apply-deletions";
import { DirStore } from "../../scripts/events-archive/store";
import { verifyMonths } from "../../scripts/events-archive/upload";
import {
  LocalBucket,
  buildArchiveFixture,
  referenceRows,
  type SyntheticEvent,
} from "./archiveTestUtils";

const MONTHS = ["2026-07", "2026-08"];
const WINDOW = { from: "2026-07-01", before: "2026-09-01" };
let dir: string;
let all: SyntheticEvent[];

class MemoryDeletions implements DeletionSource {
  marked: number[][] = [];
  constructor(public rows: SiteDeletion[]) {}
  async load(since: string) {
    return this.rows
      .filter((row) => row.requested_at >= since)
      .map((row) => ({ ...row }));
  }
  async markApplied(ids: number[]) {
    this.marked.push(ids);
    for (const row of this.rows)
      if (ids.includes(row.id) && !row.applied_at)
        row.applied_at = new Date().toISOString();
  }
}

const query = (overrides: Partial<ArchiveQuery>): ArchiveQuery => ({
  type: null,
  domain: null,
  pid: null,
  urlHashes: null,
  fromMs: null,
  toMs: null,
  ...overrides,
});

async function readAll(
  archive: EventsArchive,
  q: ArchiveQuery,
): Promise<ArchiveRow[]> {
  const rows: ArchiveRow[] = [];
  let cursor: ArchiveCursor | null = null;
  for (;;) {
    const page = await archive.readPage(q, cursor, 500, []);
    rows.push(...page);
    if (page.length < 500) return rows;
    cursor = { tsMs: Date.parse(page.at(-1)!.ts), id: page.at(-1)!.id };
  }
}

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

async function manifest(month: string): Promise<ArchiveMonthManifest> {
  return JSON.parse(
    await readFile(join(dir, monthManifestKey(month)), "utf8"),
  ) as ArchiveMonthManifest;
}

/** The person with the most rows on a subdomain of `host`, and a person sharing their person file. */
function people(host: string): { target: string; neighbour: string } {
  const counts = new Map<string, number>();
  for (const row of all) {
    if (row.domain?.endsWith(`.${host}`))
      counts.set(row.participant_id, (counts.get(row.participant_id) ?? 0) + 1);
  }
  const target = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const neighbour = [...new Set(all.map((row) => row.participant_id))].find(
    (pid) => pid !== target && md5Hex(pid)[0] === md5Hex(target)[0],
  );
  return {
    target,
    neighbour:
      neighbour ??
      [...new Set(all.map((row) => row.participant_id))].find(
        (pid) => pid !== target,
      )!,
  };
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "events-archive-erase-"));
  all = await buildArchiveFixture({
    dir,
    months: MONTHS,
    archivedMonths: MONTHS,
    rowsPerMonth: 12_000,
  });
  await mkdir(join(dir, "v1"), { recursive: true });
  await writeFile(
    join(dir, ARCHIVE_STATE_KEY),
    JSON.stringify({
      archivedFrom: WINDOW.from,
      archivedBefore: WINDOW.before,
    }),
  );
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("weekly erase of site deletes", () => {
  it("removes the rows from every layout and leaves the rest untouched", async () => {
    const { target, neighbour } = people("wikipedia.org");
    const deleted = { participant_id: target, host: "wikipedia.org" };
    const doomed = all.filter(
      (row) =>
        row.participant_id === target && row.domain?.endsWith(".wikipedia.org"),
    );
    expect(doomed.length).toBeGreaterThan(50);

    const bucket = new LocalBucket(dir);
    const archive = new EventsArchive(bucket);
    // Read once before the rewrite, so the reader holds the old files' footers.
    const before = await readAll(archive, query({ pid: target }));
    expect(before.length).toBe(
      referenceRows(all, query({ pid: target }), [], WINDOW).length,
    );

    const source = new MemoryDeletions([
      {
        id: 7,
        ...deleted,
        requested_at: new Date(Date.now() + 1000).toISOString(),
        applied_at: null,
      },
    ]);
    const result = await applyDeletions({
      store: new DirStore(dir),
      source,
      log: () => {},
    });
    expect(result.markedApplied).toEqual([7]);
    expect(
      result.months.reduce((sum, month) => sum + month.removedRows, 0),
    ).toBe(doomed.length);

    // The same reader, still holding old footers, now reads the rewritten files correctly.
    for (const q of [
      query({ pid: target }),
      query({ pid: neighbour }),
      query({ type: "cursor", domain: "en.wikipedia.org" }),
      query({
        type: "cursor",
        urlHashes: [doomed.find((row) => row.type === "cursor")!.url_hash!],
      }),
      query({
        type: "navigation",
        fromMs: Date.parse("2026-07-03T00:00:00Z"),
        toMs: Date.parse("2026-08-20T00:00:00Z"),
      }),
    ]) {
      expect(ids(await readAll(archive, q))).toEqual(
        ids(referenceRows(all, q, [deleted], WINDOW)),
      );
    }
    // A fresh reader agrees.
    const fresh = new EventsArchive(new LocalBucket(dir));
    expect(ids(await readAll(fresh, query({ pid: target })))).toEqual(
      ids(referenceRows(all, query({ pid: target }), [deleted], WINDOW)),
    );

    // Manifests still match their files and the counts drop by exactly the removed rows.
    expect(await verifyMonths(new DirStore(dir), MONTHS, true)).toEqual([]);
    for (const month of MONTHS) {
      const m = await manifest(month);
      expect(m.appliedDeletions).toEqual([7]);
      const counted = Object.values(m.counts)
        .flatMap((byType) => Object.values(byType))
        .reduce((a, b) => a + b, 0);
      const days = m.files
        .filter((file) => file.key.startsWith("v1/day/"))
        .reduce((a, file) => a + file.rows, 0);
      const kept = referenceRows(all, query({}), [deleted], {
        from: `${month}-01`,
        before: month === "2026-07" ? "2026-08-01" : "2026-09-01",
      });
      expect(counted).toBe(kept.length);
      expect(days).toBe(kept.length);
    }
  }, 120_000);

  it("does nothing the second time, and skips deletes made before a month was exported", async () => {
    const { target } = people("example");
    const before = await Promise.all(MONTHS.map(manifest));
    const source = new MemoryDeletions([
      {
        id: 7,
        participant_id: people("wikipedia.org").target,
        host: "wikipedia.org",
        requested_at: new Date().toISOString(),
        applied_at: new Date().toISOString(),
      },
      // Two hours before the export began: its rows were gone before the copy, so the files are left alone.
      {
        id: 8,
        participant_id: target,
        host: "site3.example",
        requested_at: new Date(
          Date.parse(before[0].exportStartedAt) - 2 * 3_600_000,
        ).toISOString(),
        applied_at: null,
      },
    ]);
    const result = await applyDeletions({
      store: new DirStore(dir),
      source,
      log: () => {},
    });
    expect(result.months.flatMap((month) => month.rewrittenFiles)).toEqual([]);
    expect(result.markedApplied).toEqual([8]);
    const after = await Promise.all(MONTHS.map(manifest));
    expect(after.map((m) => m.files)).toEqual(before.map((m) => m.files));
  }, 120_000);

  it("dry run counts the rows but changes nothing", async () => {
    const { target } = people("example");
    const doomed = all.filter(
      (row) =>
        row.participant_id === target && row.domain === "blog.site3.example",
    );
    const before = await Promise.all(MONTHS.map(manifest));
    const source = new MemoryDeletions([
      {
        id: 9,
        participant_id: target,
        host: "site3.example",
        requested_at: new Date(Date.now() + 1000).toISOString(),
        applied_at: null,
      },
    ]);
    const result = await applyDeletions({
      store: new DirStore(dir),
      source,
      dryRun: true,
      log: () => {},
    });
    expect(
      result.months.reduce((sum, month) => sum + month.removedRows, 0),
    ).toBe(doomed.length);
    expect(source.marked).toEqual([]);
    expect(await Promise.all(MONTHS.map(manifest))).toEqual(before);
  }, 120_000);
});
