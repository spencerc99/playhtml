// ABOUTME: Checks /events/recent and restore read one continuous history across the Postgres/R2 cutoff.
// ABOUTME: Postgres is a fake that still holds the archived months, as it will until the old table is dropped.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  LocalBucket,
  buildArchiveFixture,
  newestFirst,
  referenceRows,
  type SyntheticEvent,
} from "./archiveTestUtils";
import { ARCHIVE_STATE_KEY } from "../lib/eventsArchiveLayout";
import {
  bytesToHex,
  signRestorePageRequest,
} from "../../../src/utils/restoreRequest";

const { createSupabaseClient } = vi.hoisted(() => ({
  createSupabaseClient: vi.fn(),
}));
vi.mock("../lib/supabase", () => ({ createSupabaseClient }));

const { handleRecent } = await import("../routes/recent");
const { handleRestore } = await import("../routes/restore");

const CUTOFF = "2026-09-01";
let dir: string;
let all: SyntheticEvent[];
let me: { pid: string; privateKey: JsonWebKey };
let deletions: { participant_id: string; host: string }[];
let deletionsFail = false;
let rpcCalls: string[];

const md5 = (text: string) =>
  createHash("md5").update(text, "utf8").digest("hex");
const ms = (value: unknown) =>
  value === "infinity" || value === undefined || value === null
    ? Infinity
    : Date.parse(String(value));

function toDbRow(row: SyntheticEvent): Record<string, unknown> {
  return {
    id: row.id,
    type: row.type,
    ts: row.ts.replace("Z", "+00:00"),
    participant_id: row.participant_id,
    session_id: row.session_id,
    url: row.url,
    viewport_width: row.viewport_width,
    viewport_height: row.viewport_height,
    timezone: row.timezone,
    data: JSON.parse(row.data),
    domain: row.domain,
  };
}

/** Every row, archived months included: the old table still holds them during the move. */
function postgresPage(
  filter: (row: SyntheticEvent) => boolean,
  args: Record<string, unknown>,
): Record<string, unknown>[] {
  const beforeTs = ms(args.p_before_ts);
  const beforeId = String(args.p_before_id ?? "");
  const from = args.p_from ? Date.parse(String(args.p_from)) : -Infinity;
  const to = args.p_to ? Date.parse(String(args.p_to)) : Infinity;
  return all
    .filter(filter)
    .filter((row) => Date.parse(row.ts) >= from && Date.parse(row.ts) <= to)
    .filter(
      (row) =>
        beforeTs === Infinity ||
        Date.parse(row.ts) < beforeTs ||
        (Date.parse(row.ts) === beforeTs && row.id < beforeId),
    )
    .sort(newestFirst)
    .slice(0, Number(args.p_limit))
    .map(toDbRow);
}

function fakeSupabase() {
  return {
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push(name);
      if (name === "recent_events_page") {
        return {
          data: postgresPage(
            (row) =>
              (args.p_type === null || row.type === args.p_type) &&
              (args.p_domain === null || row.domain === args.p_domain) &&
              (args.p_participant_id === null ||
                row.participant_id === args.p_participant_id),
            args,
          ),
          error: null,
        };
      }
      if (name === "page_events_page") {
        const hashes = args.p_url_hashes as string[];
        return {
          data: postgresPage(
            (row) =>
              row.url !== null &&
              hashes.includes(md5(row.url)) &&
              row.type === args.p_type,
            args,
          ),
          error: null,
        };
      }
      if (name === "participant_events_page") {
        return {
          data: postgresPage(
            (row) =>
              row.participant_id === args.p_participant_id &&
              row.type === args.p_type,
            args,
          ),
          error: null,
        };
      }
      throw new Error(`unexpected rpc ${name}`);
    },
    from(table: string) {
      const builder: Record<string, unknown> = {};
      builder.select = () => builder;
      builder.in = () =>
        table === "participants"
          ? Promise.resolve({ data: [], error: null })
          : builder;
      builder.is = () =>
        table === "page_metadata_history"
          ? Promise.resolve({ data: [], error: null })
          : builder;
      builder.limit = async () => {
        if (table !== "archive_site_deletions")
          throw new Error(`unexpected table ${table}`);
        return deletionsFail
          ? { data: null, error: { message: "down" } }
          : { data: deletions, error: null };
      };
      return builder;
    },
  };
}

beforeAll(async () => {
  const keypair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", keypair.publicKey),
  );
  me = {
    pid: `pk_${bytesToHex(raw)}`,
    privateKey: await crypto.subtle.exportKey("jwk", keypair.privateKey),
  };
  dir = await mkdtemp(join(tmpdir(), "archive-routes-"));
  all = await buildArchiveFixture({
    dir,
    months: ["2026-07", "2026-08", "2026-09"],
    archivedMonths: ["2026-07", "2026-08"],
    rowsPerMonth: 6_000,
    // One synthetic person becomes the signing identity, so restore can be tested.
    prepare: `UPDATE synthetic SET participant_id = '${me.pid}' WHERE participant_id = 'pk_' || md5('0') || md5('1')`,
  });
  await mkdir(join(dir, "v1"), { recursive: true });
  await writeFile(
    join(dir, ARCHIVE_STATE_KEY),
    JSON.stringify({ archivedFrom: "2026-07-01", archivedBefore: CUTOFF }),
  );
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

let bucket: LocalBucket;
let env: Record<string, unknown>;

beforeEach(() => {
  deletions = [];
  deletionsFail = false;
  rpcCalls = [];
  bucket = new LocalBucket(dir);
  env = { EVENTS_ARCHIVE: bucket };
  createSupabaseClient.mockReturnValue(fakeSupabase());
});

async function recent(
  params: Record<string, string>,
): Promise<{ status: number; body: any }> {
  const response = await handleRecent(
    new Request(
      `https://api.test/events/recent?${new URLSearchParams(params)}`,
    ),
    env as never,
  );
  return { status: response.status, body: await response.json() };
}

const query = (overrides: Partial<Parameters<typeof referenceRows>[1]>) => ({
  type: "cursor" as string | null,
  domain: null,
  pid: null,
  urlHashes: null,
  fromMs: null,
  toMs: null,
  ...overrides,
});

describe("reads across the archive cutoff", () => {
  it("serves a day range that spans the cutoff once, newest first", async () => {
    const from = "2026-08-25T00:00:00.000Z";
    const to = "2026-09-04T00:00:00.000Z";
    const { status, body } = await recent({
      type: "navigation",
      from,
      to,
      limit: "20000",
    });
    expect(status).toBe(200);
    const want = referenceRows(
      all,
      query({
        type: "navigation",
        fromMs: Date.parse(from),
        toMs: Date.parse(to),
      }),
    );
    expect(body.map((e: { id: string }) => e.id)).toEqual(
      want.map((r) => r.id),
    );
    expect(new Set(body.map((e: { id: string }) => e.id)).size).toBe(
      body.length,
    );
    expect(body.some((e: { ts: number }) => e.ts < Date.parse(CUTOFF))).toBe(
      true,
    );
    expect(body.some((e: { ts: number }) => e.ts >= Date.parse(CUTOFF))).toBe(
      true,
    );
  });

  it("reads a range before the cutoff from the archive only", async () => {
    const from = "2026-07-03T00:00:00.000Z";
    const to = "2026-07-05T00:00:00.000Z";
    const { body } = await recent({
      type: "all",
      domain: "github.com",
      from,
      to,
      limit: "5000",
    });
    const want = referenceRows(
      all,
      query({
        type: null,
        domain: "github.com",
        fromMs: Date.parse(from),
        toMs: Date.parse(to),
      }),
    );
    expect(body.map((e: { id: string }) => e.id)).toEqual(
      want.map((r) => r.id),
    );
    expect(rpcCalls).toEqual([]);
  });

  it("keeps reads without a from on Postgres, never touching R2", async () => {
    const { body } = await recent({ type: "cursor", limit: "300" });
    expect(body).toHaveLength(300);
    expect(bucket.requests).toBe(0);
  });

  it("reads a page a year back through the page files", async () => {
    const page = all.find((r) => r.url?.endsWith("/p/3"))!.url!;
    const hashes = [md5(page)];
    const { body } = await recent({
      type: "cursor",
      urlHash: hashes.join(","),
      from: "2025-12-01T00:00:00.000Z",
      limit: "20000",
    });
    const want = referenceRows(
      all,
      query({ urlHashes: hashes, fromMs: Date.parse("2025-12-01T00:00:00Z") }),
      [],
      { from: "2026-07-01", before: "2099-01-01" },
    );
    expect(body.map((e: { id: string }) => e.id)).toEqual(
      want.map((r) => r.id),
    );
    expect(body.at(-1).ts).toBeLessThan(Date.parse(CUTOFF));
  });

  it("hides archived rows of a pending site delete", async () => {
    const victim = all.find((r) => r.domain === "github.com" && r.ts < CUTOFF)!;
    deletions = [{ participant_id: victim.participant_id, host: "github.com" }];
    const from = "2026-07-01T00:00:00.000Z";
    const { body } = await recent({
      type: "all",
      domain: "github.com",
      from,
      to: "2026-07-09T00:00:00.000Z",
      limit: "20000",
    });
    expect(
      body.some(
        (e: { meta: { pid: string } }) => e.meta.pid === victim.participant_id,
      ),
    ).toBe(false);
    expect(body.length).toBeGreaterThan(0);
  });

  it("refuses an archive read when pending deletes cannot be loaded", async () => {
    deletionsFail = true;
    const { status } = await recent({
      type: "cursor",
      from: "2026-07-01T00:00:00.000Z",
      to: "2026-07-02T00:00:00.000Z",
    });
    expect(status).toBe(500);
  });

  it("restores a whole history page by page, Postgres first, then the archive", async () => {
    const ids: string[] = [];
    let before: { ts: string; id: string } | null = null;
    for (let guard = 0; guard < 100; guard += 1) {
      const signed = await signRestorePageRequest(me.privateKey, {
        pid: me.pid,
        type: "cursor",
        before,
        signedAt: Date.now(),
      });
      const response = await handleRestore(
        new Request("https://api.test/events/restore", {
          method: "POST",
          body: JSON.stringify(signed),
          headers: { "CF-Connecting-IP": `10.0.0.${guard}` },
        }),
        env as never,
      );
      expect(response.status).toBe(200);
      const page = (await response.json()) as {
        events: { id: string }[];
        nextCursor: { ts: string; id: string } | null;
      };
      ids.push(...page.events.map((e) => e.id));
      if (!page.nextCursor) break;
      before = page.nextCursor;
    }
    const want = referenceRows(all, query({ pid: me.pid }), [], {
      from: "2026-07-01",
      before: "2099-01-01",
    });
    expect(want.length).toBeGreaterThan(1000);
    expect(ids).toEqual(want.map((r) => r.id));
  });
});
