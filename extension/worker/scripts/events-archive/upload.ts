// ABOUTME: Uploads exported archive months and sets which days the Worker reads from the archive.
// ABOUTME: Files go first and each month's manifest last; the state is a separate, explicit step.

// Usage (from extension/worker):
//   bun scripts/events-archive/upload.ts --out <export dir> --month 2026-07 [--month ...] --store remote
//   bun scripts/events-archive/upload.ts --store remote --set-state --archived-from 2026-01 --archived-before 2026-09 \
//     --pg "<libpq connection string>" [--check-url https://api.wewere.online]
//
// --store is `remote` (production R2), `local[:<persist dir>]` (wrangler dev) or
// `dir:<path>`. Setting the state checks that every month in the range has a manifest
// in the store whose files are all there with the right sizes (downloaded and checksummed,
// or for production, HEADed by the deployed Worker with --check-url and ADMIN_KEY).

import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  ARCHIVE_STATE_KEY,
  monthManifestKey,
  type ArchiveMonthManifest,
  type ArchiveState,
} from "../../src/lib/eventsArchiveLayout";
import { nextMonth } from "./archiveWriter";
import { storeFromArg, type ArchiveStore } from "./store";

export async function uploadMonth(
  store: ArchiveStore,
  outDir: string,
  month: string,
  log = console.log,
): Promise<void> {
  const manifestPath = join(outDir, monthManifestKey(month));
  const manifest = JSON.parse(
    await readFile(manifestPath, "utf8"),
  ) as ArchiveMonthManifest;
  for (const [index, file] of manifest.files.entries()) {
    const path = join(outDir, file.key);
    const size = (await stat(path)).size;
    if (size !== file.bytes)
      throw new Error(
        `${file.key}: ${size} bytes on disk, manifest says ${file.bytes}`,
      );
    await store.upload(file.key, path);
    if (index % 10 === 9)
      log(`${month}: uploaded ${index + 1}/${manifest.files.length}`);
  }
  await store.upload(monthManifestKey(month), manifestPath);
  log(
    `${month}: ${manifest.files.length} files and the manifest are in ${store.name}`,
  );
}

/** Downloads each month's manifest and every file it lists, and checks sizes and checksums. */
export async function verifyMonths(
  store: ArchiveStore,
  months: string[],
  checksums: boolean,
): Promise<string[]> {
  const problems: string[] = [];
  const scratch = await mkdtemp(join(tmpdir(), "archive-verify-"));
  try {
    for (const month of months) {
      const manifestPath = join(scratch, monthManifestKey(month));
      if (!(await store.download(monthManifestKey(month), manifestPath))) {
        problems.push(`${month}: no manifest`);
        continue;
      }
      const manifest = JSON.parse(
        await readFile(manifestPath, "utf8"),
      ) as ArchiveMonthManifest;
      for (const file of manifest.files) {
        const path = join(scratch, file.key);
        if (!(await store.download(file.key, path))) {
          problems.push(`${file.key}: missing`);
          continue;
        }
        const bytes = await readFile(path);
        if (bytes.byteLength !== file.bytes)
          problems.push(
            `${file.key}: ${bytes.byteLength} bytes, expected ${file.bytes}`,
          );
        else if (
          checksums &&
          createHash("sha256").update(bytes).digest("hex") !== file.sha256
        )
          problems.push(`${file.key}: checksum differs`);
        await rm(path);
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return problems;
}

export function monthsBetween(from: string, before: string): string[] {
  const months: string[] = [];
  for (let month = from; month < before; month = nextMonth(month))
    months.push(month);
  return months;
}

/** Asks the deployed Worker to HEAD every file of each month against its manifest. */
export async function verifyMonthsWithWorker(
  workerUrl: string,
  adminKey: string,
  months: string[],
): Promise<string[]> {
  const problems: string[] = [];
  for (const month of months) {
    const response = await fetch(
      `${workerUrl}/admin/events-archive/check?month=${month}`,
      {
        headers: { Authorization: `Bearer ${adminKey}` },
      },
    );
    if (!response.ok) {
      problems.push(`${month}: check answered ${response.status}`);
      continue;
    }
    const body = (await response.json()) as { ok: boolean; problems: string[] };
    problems.push(...body.problems.map((problem) => `${month}: ${problem}`));
  }
  return problems;
}

export async function setState(
  store: ArchiveStore,
  archivedFrom: string,
  archivedBefore: string,
  verify: (months: string[]) => Promise<string[]>,
): Promise<ArchiveState> {
  if (
    !/^\d{4}-\d{2}$/.test(archivedFrom) ||
    !/^\d{4}-\d{2}$/.test(archivedBefore) ||
    archivedFrom >= archivedBefore
  ) {
    throw new Error(
      "--archived-from and --archived-before must be months (YYYY-MM), from before before",
    );
  }
  const problems = await verify(monthsBetween(archivedFrom, archivedBefore));
  if (problems.length)
    throw new Error(`Not setting the state:\n  ${problems.join("\n  ")}`);
  const state: ArchiveState = {
    archivedFrom: `${archivedFrom}-01`,
    archivedBefore: `${archivedBefore}-01`,
  };
  const scratch = await mkdtemp(join(tmpdir(), "archive-state-"));
  try {
    const path = join(scratch, "state.json");
    await writeFile(path, `${JSON.stringify(state)}\n`);
    await store.upload(ARCHIVE_STATE_KEY, path);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return state;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      month: { type: "string", multiple: true },
      store: { type: "string" },
      "set-state": { type: "boolean", default: false },
      "archived-from": { type: "string" },
      "archived-before": { type: "string" },
      // For production: check through the deployed Worker instead of downloading every file.
      "check-url": { type: "string" },
      // Site deletes made while the months were exported are erased before they're served.
      pg: { type: "string" },
    },
  });
  if (!values.store) throw new Error("--store is required");
  const store = storeFromArg(values.store);
  if (values["set-state"]) {
    const checkUrl = values["check-url"];
    const adminKey = process.env.ADMIN_KEY;
    if (checkUrl && !adminKey)
      throw new Error("--check-url needs ADMIN_KEY in the environment");
    const verify = checkUrl
      ? (months: string[]) =>
          verifyMonthsWithWorker(checkUrl, adminKey!, months)
      : (months: string[]) => verifyMonths(store, months, true);
    if (!values.pg)
      throw new Error(
        "--set-state needs --pg, to erase site deletes made during the export first",
      );
    const months = monthsBetween(
      values["archived-from"] ?? "",
      values["archived-before"] ?? "",
    );
    const { applyDeletions, PostgresDeletionSource } =
      await import("./apply-deletions");
    const source = await PostgresDeletionSource.open(values.pg);
    try {
      await applyDeletions({ store, source, extraMonths: months });
    } finally {
      source.close();
    }
    const state = await setState(
      store,
      values["archived-from"] ?? "",
      values["archived-before"] ?? "",
      verify,
    );
    console.log(`State set in ${store.name}: ${JSON.stringify(state)}`);
  } else {
    if (!values.out || !values.month?.length)
      throw new Error("--out and --month are required to upload");
    for (const month of values.month)
      await uploadMonth(store, values.out, month);
  }
}
