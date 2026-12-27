// ABOUTME: Writes two months of synthetic events with the real archive writer and reads them back with the Worker reader.
// ABOUTME: Every read shape is checked against a plain filter-and-sort of the same rows, page by page through the cursor.

import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  EventsArchive,
  type ArchiveCursor,
  type ArchiveDeletion,
  type ArchiveQuery,
  type ArchiveRow,
} from "../lib/eventsArchive";
import { ARCHIVE_STATE_KEY } from "../lib/eventsArchiveLayout";
import { md5Hex } from "../lib/md5";
import {
  LocalBucket,
  buildArchiveFixture,
  referenceRows,
  type SyntheticEvent,
} from "./archiveTestUtils";

const MONTHS = ["2026-07", "2026-08"];
const ROWS_PER_MONTH = 12_000;
let dir: string;
let all: SyntheticEvent[];

function tsMs(row: { ts: string }): number {
  return Date.parse(row.ts);
}

function expected(
  query: ArchiveQuery,
  deletions: ArchiveDeletion[] = [],
  window = { from: "2026-07-01", before: "2026-09-01" },
): SyntheticEvent[] {
  return referenceRows(all, query, deletions, window);
}

/** Pages through a read with the cursor, as the Worker's loaders do. */
async function readAll(
  archive: EventsArchive,
  query: ArchiveQuery,
  pageSize: number,
  deletions: ArchiveDeletion[] = [],
): Promise<ArchiveRow[]> {
  const rows: ArchiveRow[] = [];
  let cursor: ArchiveCursor | null = null;
  for (let guard = 0; guard < 10_000; guard += 1) {
    const page = await archive.readPage(query, cursor, pageSize, deletions);
    rows.push(...page);
    if (page.length < pageSize) return rows;
    const last = page.at(-1)!;
    cursor = { tsMs: Date.parse(last.ts), id: last.id };
  }
  throw new Error("read did not finish");
}

const query = (overrides: Partial<ArchiveQuery>): ArchiveQuery => ({
  type: "cursor",
  domain: null,
  pid: null,
  urlHashes: null,
  fromMs: null,
  toMs: null,
  ...overrides,
});

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "events-archive-"));
  all = await buildArchiveFixture({
    dir,
    months: MONTHS,
    archivedMonths: MONTHS,
    rowsPerMonth: ROWS_PER_MONTH,
  });
  await mkdir(join(dir, "v1"), { recursive: true });
  await writeFile(
    join(dir, ARCHIVE_STATE_KEY),
    JSON.stringify({
      archivedFrom: "2026-07-01",
      archivedBefore: "2026-09-01",
    }),
  );
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function ids(rows: { id: string }[]): string[] {
  return rows.map((row) => row.id);
}

const rarest = (filter: (row: SyntheticEvent) => boolean): string => {
  const counts = new Map<string, number>();
  for (const row of all)
    if (row.url_hash !== null && filter(row))
      counts.set(row.url_hash, (counts.get(row.url_hash) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => a[1] - b[1])[0][0];
};

const busiest = <K extends keyof SyntheticEvent>(
  key: K,
  filter: (row: SyntheticEvent) => boolean = () => true,
): string => {
  const counts = new Map<string, number>();
  for (const row of all)
    if (row[key] !== null && filter(row))
      counts.set(String(row[key]), (counts.get(String(row[key])) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
};

describe("events archive", () => {
  it("computes md5 like Postgres and Node", () => {
    for (const text of [
      "",
      "pk_abc",
      "https://en.wikipedia.org/wiki/Cat",
      "ü→ 😀".repeat(20),
    ]) {
      expect(md5Hex(text)).toBe(
        createHash("md5").update(text, "utf8").digest("hex"),
      );
    }
  });

  it("returns every column as the SQL functions do", async () => {
    const archive = new EventsArchive(new LocalBucket(dir));
    const row = all.find(
      (r) => r.url === null && r.timezone === null && r.viewport_width === null,
    )!;
    const match = (
      await archive.readPage(
        query({ type: row.type, fromMs: tsMs(row), toMs: tsMs(row) }),
        null,
        50,
        [],
      )
    ).find((r) => r.id === row.id);
    expect(match).toEqual({
      id: row.id,
      type: row.type,
      ts: new Date(tsMs(row)).toISOString(),
      participant_id: row.participant_id,
      session_id: row.session_id,
      url: null,
      viewport_width: null,
      viewport_height: 800,
      timezone: null,
      data: JSON.parse(row.data),
      domain: null,
    });
  });

  it("pages through days with type, domain and time filters", async () => {
    const archive = new EventsArchive(new LocalBucket(dir));
    const from = Date.parse("2026-07-27T18:00:00Z");
    const to = Date.parse("2026-08-02T06:00:00Z");
    for (const q of [
      query({ fromMs: from, toMs: to }),
      query({ type: null, fromMs: from, toMs: to }),
      query({
        type: "navigation",
        domain: "en.wikipedia.org",
        fromMs: from,
        toMs: to,
      }),
      query({
        type: "keyboard",
        domain: "nowhere.example",
        fromMs: from,
        toMs: to,
      }),
    ]) {
      expect(ids(await readAll(archive, q, 37))).toEqual(ids(expected(q)));
    }
  });

  it("reads one page across months through the page files", async () => {
    const popular = busiest("url_hash");
    const rare = rarest(() => true);
    for (const q of [
      query({ urlHashes: [popular] }),
      query({
        urlHashes: [popular, rare, md5Hex("https://not.archived/")],
        type: "viewport",
      }),
      query({
        urlHashes: [rare],
        type: all.find((r) => r.url_hash === rare)!.type,
      }),
      query({
        urlHashes: [popular],
        fromMs: Date.parse("2026-07-20T00:00:00Z"),
        toMs: Date.parse("2026-08-05T00:00:00Z"),
      }),
    ]) {
      const archive = new EventsArchive(new LocalBucket(dir));
      expect(ids(await readAll(archive, q, 25))).toEqual(ids(expected(q)));
    }
  });

  it("reads one person, one type or every type, through the person files", async () => {
    const person = busiest("participant_id");
    for (const q of [
      query({ pid: person }),
      query({ pid: person, type: null }),
      query({ pid: person, type: "navigation", domain: "github.com" }),
      query({ pid: "pk_nobody" }),
    ]) {
      const archive = new EventsArchive(new LocalBucket(dir));
      expect(ids(await readAll(archive, q, 50))).toEqual(ids(expected(q)));
    }
  });

  it("hides rows of a pending site delete, subdomains included", async () => {
    const person = busiest(
      "participant_id",
      (r) => r.domain?.endsWith(".example") ?? false,
    );
    const host = all
      .find(
        (r) => r.participant_id === person && r.domain?.startsWith("blog.site"),
      )!
      .domain!.replace(/^blog\./, "");
    const hidden = [{ participant_id: person, host }];
    const archive = new EventsArchive(new LocalBucket(dir));
    for (const q of [
      query({ pid: person, type: null }),
      query({
        type: null,
        fromMs: Date.parse("2026-07-01T00:00:00Z"),
        toMs: Date.parse("2026-07-04T00:00:00Z"),
      }),
    ]) {
      const got = await readAll(archive, q, 40, hidden);
      expect(ids(got)).toEqual(ids(expected(q, hidden)));
      expect(
        got.some(
          (r) => r.participant_id === person && r.domain?.endsWith(host),
        ),
      ).toBe(false);
    }
  });

  it("serves only the days the state covers, and nothing without a state", async () => {
    const narrow = join(dir, "narrow");
    await mkdir(join(narrow, "v1"), { recursive: true });
    const bucket = new LocalBucket(dir);
    const archive = new EventsArchive({
      head: (key) => bucket.head(key),
      get: async (key, options) =>
        key === ARCHIVE_STATE_KEY
          ? {
              arrayBuffer: async () =>
                new TextEncoder().encode(
                  JSON.stringify({
                    archivedFrom: "2026-07-10",
                    archivedBefore: "2026-08-03",
                  }),
                ).buffer as ArrayBuffer,
            }
          : bucket.get(key, options),
    });
    const q = query({ type: "navigation" });
    expect(ids(await readAll(archive, q, 100))).toEqual(
      ids(expected(q, [], { from: "2026-07-10", before: "2026-08-03" })),
    );

    const empty = new EventsArchive(new LocalBucket(narrow));
    expect(await empty.readPage(query({}), null, 10, [])).toEqual([]);
  });

  it("reads a small part of the files for one page or one person", async () => {
    const bucket = new LocalBucket(dir);
    const archive = new EventsArchive(bucket);
    const rare = rarest((r) => r.type === "cursor");
    await archive.readPage(query({ urlHashes: [rare] }), null, 1000, []);
    const pageBytes = bucket.bytes;
    // Two months, each: the footer of one of 16 page files plus one 100-row group.
    expect(pageBytes).toBeLessThan(200_000);
    expect(bucket.requests).toBeLessThanOrEqual(8);
  });
});
