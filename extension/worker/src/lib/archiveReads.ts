// ABOUTME: Splits a newest-first event read between Postgres (recent days) and the R2 archive (older days).
// ABOUTME: Used by /events/recent and restore so both see one continuous history across the cutoff.

import type { createSupabaseClient } from "./supabase";
import {
  eventsArchiveFor,
  type ArchiveBucket,
  type ArchiveDeletion,
  type ArchiveQuery,
  type EventsArchive,
} from "./eventsArchive";
import { dayStartMs } from "./eventsArchiveLayout";

export interface ArchiveSplit {
  archive: EventsArchive;
  /** Rows at or after this instant come from Postgres; older rows from the archive. */
  cutoffMs: number;
  cutoffIso: string;
}

/**
 * The archive split for this Worker, or null when no archive is configured or it
 * serves no days yet. Reads never touch R2 unless this returns a split.
 */
export async function archiveSplit(
  bucket: ArchiveBucket | undefined,
): Promise<ArchiveSplit | null> {
  const archive = eventsArchiveFor(bucket);
  if (!archive) return null;
  const state = await archive.state();
  if (!state) return null;
  const cutoffMs = dayStartMs(state.archivedBefore);
  return { archive, cutoffMs, cutoffIso: new Date(cutoffMs).toISOString() };
}

/**
 * Site deletes whose rows may still be in archive files. Throws on failure, so an
 * archive read never shows rows someone asked to delete.
 */
export async function loadArchiveDeletions(
  supabase: ReturnType<typeof createSupabaseClient>,
): Promise<ArchiveDeletion[]> {
  const { data, error } = await supabase
    .from("archive_site_deletions")
    .select("participant_id, host")
    .is("applied_at", null)
    .limit(10_000);
  if (error)
    throw new Error(`Archive deletions query failed: ${error.message}`);
  return (data ?? []) as ArchiveDeletion[];
}

type Row = Record<string, unknown>;
type Page = { data: Row[] | null; error: { message: string } | null };
type Cursor = { ts: string; id: string } | null;

/**
 * Wraps a Postgres page loader so that, once Postgres has no more rows at or after
 * the cutoff, the rest of each page and every later page come from the archive.
 * `loadPostgres` must already be bounded to ts >= cutoff (or return rows newest
 * first, any older than the cutoff being dropped here).
 */
export function withArchive(
  split: ArchiveSplit,
  supabase: ReturnType<typeof createSupabaseClient>,
  query: ArchiveQuery,
  loadPostgres: ((cursor: Cursor, pageSize: number) => Promise<Page>) | null,
): (cursor: Cursor, pageSize: number) => Promise<Page> {
  let postgresDone = loadPostgres === null;
  let deletions: ArchiveDeletion[] | null = null;
  return async (cursor, pageSize) => {
    let rows: Row[] = [];
    if (!postgresDone && cursor && Date.parse(cursor.ts) < split.cutoffMs)
      postgresDone = true;
    if (!postgresDone && loadPostgres) {
      const result = await loadPostgres(cursor, pageSize);
      if (result.error) return result;
      const page = result.data ?? [];
      rows = page.filter((row) => Date.parse(String(row.ts)) >= split.cutoffMs);
      if (rows.length === pageSize) return { data: rows, error: null };
      postgresDone = true;
    }
    deletions ??= await loadArchiveDeletions(supabase);
    const last = rows.at(-1);
    const from = last ? { ts: String(last.ts), id: String(last.id) } : cursor;
    const archived = await split.archive.readPage(
      query,
      from ? { tsMs: Date.parse(from.ts), id: from.id } : null,
      pageSize - rows.length,
      deletions,
    );
    return { data: [...rows, ...archived], error: null };
  };
}
