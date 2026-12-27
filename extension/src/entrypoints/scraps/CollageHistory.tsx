// ABOUTME: Browse saved collages: each card is its baked thumbnail, title, date and size.
// ABOUTME: A card opens its collage; glyph buttons duplicate it, save it to a file, or delete it; a file can be imported as a collage.

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  duplicateCollage,
  isUnreadable,
  summarizeCollage,
  type CollageEntry,
  type CollageRecord,
  type CollageSummary,
} from "./collageRecord";
import { collagesSummaryLine, newestCollage } from "./collageHistorySummary";
import {
  deleteCollage,
  listCollages,
  loadCollage,
  saveCollage,
} from "./collageStore";
import {
  collageFileName,
  encodeCollageFile,
  importCollageFile,
} from "./collageFile";
import { downloadFile } from "./ExportReady";
import { THUMBNAIL_GRAIN_STRENGTH, paperBackground } from "./paperGrain";
import { GLYPHS } from "./PieceActions";
import {
  inBackground,
  keepCollageImages,
  releaseCollageImages,
} from "./localScrapImages";
import { deletePublishedCollage } from "./publishCollage";
import { WORKER_URL } from "@movement/config";
import { recordCollageDeletion } from "../../sync/deviceSync";

interface CollageHistoryProps {
  /** Bumped by the studio after a save so the list reloads. */
  revision: number;
  onEdit: (record: CollageRecord) => void;
  onStartNew: () => void;
  /**
   * Settles once every studio that has closed has stored what it had. Delete
   * and duplicate wait on it, so a write still landing from a studio just left
   * can neither bring a deleted collage back nor be missed by a copy.
   */
  settling: () => Promise<void>;
  /** A problem from outside the list to show, such as a collage that could not be reopened. */
  notice?: string | null;
}

/** A day, so a collage touched again the day it was made reads as unchanged. */
const DAY_MS = 86_400_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function CollageHistory({
  revision,
  onEdit,
  onStartNew,
  settling,
  notice = null,
}: CollageHistoryProps) {
  const [entries, setSummaries] = useState<CollageEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  /** The page's notices, one to a line; each is shown, under any problem of the list's own. */
  const notices = notice ? notice.split("\n") : [];
  /** Collages being copied or deleted, so a second press while one waits does nothing. */
  const busyIds = useRef(new Set<string>());

  useEffect(() => {
    let cancelled = false;
    listCollages()
      .then((records) => {
        if (!cancelled) {
          setSummaries(records);
          setError(null);
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(
            loadError instanceof Error ? loadError.message : String(loadError),
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [revision]);

  const previewUrls = useMemo(() => {
    const urls = new Map<string, string>();
    for (const entry of entries ?? []) {
      if (!isUnreadable(entry) && entry.preview.drawn) {
        urls.set(entry.id, URL.createObjectURL(entry.preview.image));
      }
    }
    return urls;
  }, [entries]);

  useEffect(
    () => () => {
      for (const url of previewUrls.values()) URL.revokeObjectURL(url);
    },
    [previewUrls],
  );

  /**
   * Makes a separate collage holding the same arrangement. The copy is put at
   * the top of the list straight away rather than waiting for a reload, so it
   * is there to open the moment the button is pressed.
   */
  const duplicate = async (id: string) => {
    if (busyIds.current.has(id)) return;
    busyIds.current.add(id);
    try {
      await settling();
      const source = await loadCollage(id);
      if (!source) {
        setError("that collage could not be opened to copy");
        return;
      }
      const copy = duplicateCollage(source);
      await saveCollage(copy);
      inBackground(keepCollageImages(copy));
      setError(null);
      setSummaries((current) =>
        current ? [summarizeCollage(copy), ...current] : current,
      );
    } catch (copyError) {
      setError(`could not copy that collage — ${errorText(copyError)}`);
    } finally {
      busyIds.current.delete(id);
    }
  };

  const open = (id: string) => {
    loadCollage(id)
      .then((loaded) => {
        if (loaded) onEdit(loaded);
        else setError("that collage could not be opened");
      })
      .catch((openError: unknown) => {
        setError(`could not open that collage — ${errorText(openError)}`);
      });
  };

  const readable = useMemo(
    () =>
      (entries ?? []).filter(
        (entry): entry is CollageSummary => !isUnreadable(entry),
      ),
    [entries],
  );
  const newest = newestCollage(readable);
  const newestPreview = newest ? previewUrls.get(newest.id) : undefined;

  /** Downloads one collage as a self-contained file to open elsewhere. */
  const saveFile = async (id: string) => {
    try {
      const record = await loadCollage(id);
      if (!record) {
        setError("that collage could not be opened to save as a file");
        return;
      }
      const text = await encodeCollageFile(record);
      downloadFile(
        new Blob([text], { type: "application/json" }),
        collageFileName(record.title),
      );
      setError(null);
    } catch (saveError) {
      setError(
        `could not save that collage as a file — ${errorText(saveError)}`,
      );
    }
  };

  /**
   * Brings a collage file in as a collage of its own. It goes to the top of
   * the list straight away, like a duplicate, so it is there to open the
   * moment it lands; it keeps the dates it was made with, so a later reload
   * files it among the rest by when it was last changed.
   */
  const openFile = async (file: File) => {
    try {
      const record = importCollageFile(await file.text());
      await saveCollage(record);
      inBackground(keepCollageImages(record));
      setError(null);
      setSummaries((current) =>
        current ? [summarizeCollage(record), ...current] : current,
      );
    } catch (openError) {
      setError(
        `could not open ${file.name} — ${openError instanceof Error ? openError.message : String(openError)}`,
      );
    }
  };

  /**
   * Deletes a collage. A readable one takes its shared link down first, since
   * the token that could do so later is deleted along with the collage; if it
   * cannot be loaded to find that link, it is kept. An unreadable one has no
   * link that can be read, so it is deleted as it is.
   */
  const remove = async (id: string, readable = true) => {
    if (busyIds.current.has(id)) return;
    busyIds.current.add(id);
    try {
      await removeStored(id, readable);
    } finally {
      busyIds.current.delete(id);
    }
  };

  const removeStored = async (id: string, readable: boolean) => {
    await settling();
    let publication: CollageRecord["publication"];
    if (readable) {
      try {
        publication = (await loadCollage(id))?.publication;
      } catch (loadError) {
        setError(`could not delete that collage — ${errorText(loadError)}`);
        setConfirmingId(null);
        return;
      }
    }
    if (publication) {
      try {
        await deletePublishedCollage(WORKER_URL, publication);
      } catch (takedownError) {
        setError(
          `could not take the shared link down, so the collage was kept — ${takedownError instanceof Error ? takedownError.message : String(takedownError)}`,
        );
        setConfirmingId(null);
        return;
      }
    }
    try {
      await deleteCollage(id);
    } catch (deleteError) {
      setError(`could not delete that collage — ${errorText(deleteError)}`);
      setConfirmingId(null);
      return;
    }
    inBackground(releaseCollageImages(id));
    // Keeps the other copy of the extension on an iPhone from bringing it back.
    inBackground(recordCollageDeletion(id));
    setError(null);
    setConfirmingId(null);
    setSummaries((current) =>
      current ? current.filter((entry) => entry.id !== id) : current,
    );
  };

  return (
    <div className="collage-history">
      <header className="collage-history__head">
        <div className="collage-history__title">
          {/* A torn scrap of the newest collage, or bare kraft before one. */}
          <span className="collage-history__scrap" aria-hidden="true">
            <span className="collage-history__scrap-paper">
              {newest && newestPreview && (
                <img
                  src={newestPreview}
                  alt=""
                  // The preview holds only the pieces; its paper goes behind.
                  style={paperBackground(
                    newest.paper.color,
                    newest.paper.grain,
                    46,
                    38,
                    THUMBNAIL_GRAIN_STRENGTH,
                  )}
                />
              )}
            </span>
          </span>
          <div>
            <h2 className="collage-history__heading">scrap collages</h2>
            {entries && (
              <p className="collage-history__summary">
                {collagesSummaryLine(readable)}
              </p>
            )}
          </div>
        </div>
        <div className="collage-history__start">
          <p className="collage-history__tagline">
            turn browsing artifacts into self-portrait collages
          </p>
          <button type="button" className="collage-action" onClick={onStartNew}>
            new collage
          </button>
          {/* Secondary to starting a new one, so it reads as a quiet link. */}
          <button
            type="button"
            className="collage-history__import"
            aria-label="import a collage file"
            onClick={() => filePicker.current?.click()}
          >
            import collage
          </button>
          <input
            ref={filePicker}
            type="file"
            accept=".json,application/json"
            hidden
            aria-label="collage file to open"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              // Cleared so picking the same file again still opens it again.
              event.currentTarget.value = "";
              if (file) void openFile(file);
            }}
          />
        </div>
      </header>

      {error && (
        <p className="collage-notice" role="status">
          {error}
        </p>
      )}
      {notices.map((each) => (
        <p key={each} className="collage-notice" role="status">
          {each}
        </p>
      ))}
      {!entries && !error && (
        <p className="collage-studio__label">opening the drawer...</p>
      )}

      <div className="collage-history__grid">
        {entries?.map((entry) => {
          if (isUnreadable(entry)) {
            return (
              <article
                key={entry.id || entry.reason}
                className="collage-card collage-card--unreadable"
              >
                <h3 className="collage-card__title">
                  {entry.title || "a collage that could not be read"}
                </h3>
                <p className="collage-card__meta">{entry.reason}</p>
                <div className="collage-card__actions">
                  {confirmingId === entry.id ? (
                    <>
                      <button
                        type="button"
                        className="collage-action collage-action--danger"
                        onClick={() => void remove(entry.id, false)}
                      >
                        delete for good
                      </button>
                      <button
                        type="button"
                        className="collage-action"
                        onClick={() => setConfirmingId(null)}
                      >
                        keep
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="collage-action collage-action--danger"
                      onClick={() => setConfirmingId(entry.id)}
                    >
                      delete
                    </button>
                  )}
                </div>
              </article>
            );
          }
          const summary = entry;
          const name = summary.title || "untitled";
          const paper = paperBackground(
            summary.paper.color,
            summary.paper.grain,
            240,
            160,
            THUMBNAIL_GRAIN_STRENGTH,
          );
          return (
            <article key={summary.id} className="collage-card">
              {/* The whole card is the way in: thumbnail, title and all. */}
              <button
                type="button"
                className="collage-card__open"
                aria-label={`Open ${name}`}
                onClick={() => open(summary.id)}
              >
                {summary.preview.drawn ? (
                  <img
                    className="collage-card__thumb"
                    style={paper}
                    src={previewUrls.get(summary.id)}
                    alt=""
                  />
                ) : (
                  <span
                    className="collage-card__thumb collage-card__thumb--undrawn"
                    style={paper}
                  >
                    <span className="collage-studio__label">
                      no preview yet
                    </span>
                  </span>
                )}
                <span className="collage-card__title">{name}</span>
                <span className="collage-card__meta">
                  made {formatDate(summary.createdAt)}
                  {summary.updatedAt - summary.createdAt > DAY_MS && (
                    <>
                      <br />
                      changed {formatDate(summary.updatedAt)}
                    </>
                  )}
                  <br />
                  {summary.pieceCount} piece
                  {summary.pieceCount === 1 ? "" : "s"}
                </span>
              </button>
              <div
                className="collage-card__actions"
                onClick={(event) => event.stopPropagation()}
              >
                {confirmingId === summary.id ? (
                  <>
                    <button
                      type="button"
                      className="collage-action collage-action--danger"
                      onClick={() => void remove(summary.id)}
                    >
                      delete for good
                    </button>
                    <button
                      type="button"
                      className="collage-action"
                      onClick={() => setConfirmingId(null)}
                    >
                      keep
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="collage-glyph"
                      title="duplicate"
                      aria-label={`Duplicate ${name}`}
                      onClick={() => void duplicate(summary.id)}
                    >
                      {GLYPHS.duplicate}
                    </button>
                    <button
                      type="button"
                      className="collage-glyph"
                      title="save file"
                      aria-label={`Save ${name} as a file`}
                      onClick={() => void saveFile(summary.id)}
                    >
                      {GLYPHS.saveFile}
                    </button>
                    {/* Keeps delete at the row's far end, away from the rest. */}
                    <span className="collage-card__actions-gap" />
                    <button
                      type="button"
                      className="collage-glyph collage-glyph--danger"
                      title="delete"
                      aria-label={`Delete ${name}`}
                      onClick={() => setConfirmingId(summary.id)}
                    >
                      {GLYPHS.remove}
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
