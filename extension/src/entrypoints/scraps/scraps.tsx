// ABOUTME: Full-tab extension page for browsing locally collected internet scraps.
// ABOUTME: Hosts the drifting browse collage and the create mode for making your own.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import browser from "webextension-polyfill";
import "@fontsource/martian-mono/latin-500.css";
import "@fontsource/martian-mono/latin-600.css";
import "@fontsource/atkinson-hyperlegible/latin-400.css";
import "@fontsource/atkinson-hyperlegible/latin-700.css";
import "@fontsource/lora/latin-400-italic.css";
import "@fontsource/lora/latin-600.css";
import "@fontsource/lora/latin-700.css";
import "./scraps.scss";
import { groupPhotoEncounters } from "@movement/utils/scrapPhotoGroups";
import { ExtensionPageNav } from "../../components/ExtensionPageNav";
import { useDarkMode } from "../../utils/useDarkMode";
import {
  canonicalScrapKey,
  COLLAGE_STYLES,
  ScrapCollage,
  ScrapGroundContext,
  type ScrapItem,
} from "@movement/components/ScrapCollage";
import { toScrapItem, type ScrapRecord } from "./scrapItems";
import { useSettledFeatureState } from "../../features/useFeatureAccess";
import { useMeaningSearch } from "./meaning/useMeaningSearch";
import { MeaningSearchControl } from "./meaning/MeaningSearchControl";
import { parsePlaceHash, placeHash, type ScrapsPlace } from "./scrapsPlace";
import {
  closingStudios,
  resumeStudio,
  type ClosingStudios,
} from "./studioResume";
import type { CollageRecord } from "./collageRecord";
import {
  inBackground,
  keepCollageImages,
  serveLocalScrapImages,
} from "./localScrapImages";
import { nameSamePictures, type CopyLookup } from "../../storage/samePictures";
import { readPictures } from "../../storage/ScrapImageCopies";
import { followTheme } from "../../utils/theme";

serveLocalScrapImages();

interface ScrapsResponse {
  scraps: ScrapRecord[];
  nextCursor: { ts: number; id: string } | null;
  error?: string;
}

function isScrapsResponse(
  response: ScrapsResponse | undefined,
): response is ScrapsResponse {
  return (
    !!response &&
    Array.isArray(response.scraps) &&
    !response.error &&
    (response.nextCursor === null ||
      (Number.isFinite(response.nextCursor?.ts) &&
        typeof response.nextCursor.id === "string"))
  );
}

async function fetchScrapsPage(
  limit: number,
  cursor?: ScrapsResponse["nextCursor"],
): Promise<ScrapsResponse> {
  const response = (await browser.runtime.sendMessage({
    type: "GET_SCRAPS",
    options: { limit, ...(cursor ? { cursor } : {}) },
  })) as ScrapsResponse;
  if (!isScrapsResponse(response)) {
    throw new Error("GET_SCRAPS returned an invalid response");
  }
  return response;
}

/** Which pictures look the same; without it scraps still match by exact file. */
async function fetchPictures(): Promise<CopyLookup> {
  return readPictures().catch((error: unknown) => {
    console.warn("Could not read which scraps show the same picture:", error);
    return () => undefined;
  });
}

const centeredMessageStyle: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: 3,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 24,
  color: "var(--wwo-text-muted, #827a72)",
  fontFamily: '"Martian Mono", monospace',
  fontSize: 11,
  letterSpacing: "0.02em",
  textAlign: "center",
};

type ScrapsMode = "browse" | "create";
const SCRAPS_PAGE_SIZE = 500;
const HISTORY_PAGE_SIZE = 1_000;

export function ScrapsPage() {
  const [listed, setListed] = useState<ScrapRecord[]>([]);
  const [copyLookup, setCopyLookup] = useState<CopyLookup>(
    () => () => undefined,
  );
  /** The listed scraps, with each image told which picture it shows. */
  const records = useMemo(() => {
    const images = listed.filter((record) => record.kind === "image");
    const names = nameSamePictures(images, copyLookup);
    const nameOf = new Map(images.map(({ id }, index) => [id, names[index]]));
    return listed.map((record) => {
      const picture = nameOf.get(record.id);
      return picture ? { ...record, picture } : record;
    });
  }, [listed, copyLookup]);
  const [nextCursor, setNextCursor] = useState<ScrapsResponse["nextCursor"]>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  /**
   * True once the archive has been gathered. Scraps collected in another tab
   * list it again, and the page keeps showing what it has meanwhile: taking
   * the studio down for the reload would reopen it on the collage it was
   * first opened with, which looked like every newer piece had vanished.
   */
  const [gathered, setGathered] = useState(false);
  const [mode, setMode] = useState<ScrapsMode>("browse");
  const [editing, setEditing] = useState<CollageRecord | null>(null);
  const [studioOpen, setStudioOpen] = useState(false);
  /** Bumped when a studio is opened, so each editing session starts fresh. */
  const [studioSession, setStudioSession] = useState(0);
  const [savedRevision, setSavedRevision] = useState(0);
  const requestGeneration = useRef(0);
  /** Scraps deleted here, so a list read before the deletion cannot bring them back. */
  const deletedIdsRef = useRef(new Set<string>());
  /** Whether the shown archive is being listed again, and whether to go once more after. */
  const refreshRef = useRef<{ running: boolean; again: boolean }>({
    running: false,
    again: false,
  });
  const items = useMemo(
    () =>
      groupPhotoEncounters(records)
        .sort((a, b) => b.ts - a.ts)
        .map(toScrapItem),
    [records],
  );
  /**
   * Deletes every stored encounter of these scraps. The collage folds repeat
   * encounters into one scrap, so each is matched back to all of its records.
   */
  const deleteScraps = useCallback(
    async (doomed: ScrapItem[]) => {
      const canonicalKeys = new Set(doomed.map(canonicalScrapKey));
      const itemKeys = new Set(doomed.map((item) => item.key));
      const ids = records
        .filter((record) => {
          const item = toScrapItem(record);
          return (
            canonicalKeys.has(canonicalScrapKey(item)) || itemKeys.has(item.key)
          );
        })
        .map((record) => record.id);
      if (ids.length === 0) return;
      const response = (await browser.runtime.sendMessage({
        type: "DELETE_SCRAPS",
        ids,
      })) as { deleted?: number; ids?: string[]; error?: string } | undefined;
      if (!response || response.error || typeof response.deleted !== "number") {
        throw new Error(response?.error ?? "DELETE_SCRAPS returned no response");
      }
      // Encounters kept since this page last listed the scraps went too.
      const removed = new Set([...ids, ...(response.ids ?? [])]);
      for (const id of removed) deletedIdsRef.current.add(id);
      setListed((current) =>
        current.filter((record) => !removed.has(record.id)),
      );
    },
    [records],
  );
  // Deleting before the whole archive has loaded would miss older encounters
  // of the same scrap, which would then reappear once they arrive.
  const ready = gathered || (!loading && !error);
  const archiveComplete = !loading && !error && nextCursor === null && !historyError;
  const [createMode, setCreateMode] = useState<
    typeof import("./CreateMode") | null
  >(null);
  const [createError, setCreateError] = useState(false);
  const dark = useDarkMode();
  const seed = useMemo(() => Math.floor(Date.now() / 86_400_000), []);
  const collagesFeature = useSettledFeatureState("SCRAP_COLLAGES");
  const canCreate = collagesFeature?.enabled ?? false;
  const meaningFeature = useSettledFeatureState("SCRAP_MEANING_SEARCH");
  const meaning = useMeaningSearch(items, meaningFeature?.enabled ?? false);
  /** The saved collage open in the studio, once it has an id to name. */
  const [openCollageId, setOpenCollageId] = useState<string | null>(null);
  /**
   * False until the place the URL named has been restored, and while a place
   * is being applied, so the URL is not rewritten from a half-set page.
   */
  const [placeSettled, setPlaceSettled] = useState(false);
  const restoredRef = useRef(false);

  useEffect(() => {
    if (collagesFeature && !canCreate && mode === "create") setMode("browse");
  }, [collagesFeature, canCreate, mode]);

  /** The studio session on screen, read by a save that lands after it left. */
  const studioSessionRef = useRef(studioSession);
  studioSessionRef.current = studioSession;

  /**
   * Bumped by every place applied and every studio opened or closed, so a
   * collage that finishes loading after a newer move is not opened over it.
   */
  const placeGenerationRef = useRef(0);

  /** The open collage's id, read by a reopen that waited on a closing save. */
  const openCollageIdRef = useRef<string | null>(null);
  /**
   * Every studio that has closed but is still storing. Reopening waits for all
   * of them, so it reads the newest copy and no closing studio's late writes
   * land over the reopened one's.
   */
  const closingRef = useRef<ClosingStudios | null>(null);
  closingRef.current ??= closingStudios();
  const closing = closingRef.current;
  /** True while a collage is being read back to reopen the studio on it. */
  const [resuming, setResuming] = useState(false);
  /** A collage that could not be reopened, said over the collage list. */
  const [listNotice, setListNotice] = useState<string | null>(null);
  /** A last change that could not be stored, kept until the list has shown it. */
  const [unsavedNotice, setUnsavedNotice] = useState<string | null>(null);
  const unsavedNoticeShownRef = useRef(false);
  const listShowing =
    mode === "create" && ready && Boolean(createMode) && !resuming && !studioOpen;
  useEffect(() => {
    if (unsavedNotice && listShowing) unsavedNoticeShownRef.current = true;
  }, [unsavedNotice, listShowing]);

  const openStudio = (record: CollageRecord | null) => {
    placeGenerationRef.current += 1;
    if (record) inBackground(keepCollageImages(record));
    setEditing(record);
    openCollageIdRef.current = record?.id ?? null;
    setOpenCollageId(record?.id ?? null);
    setStudioSession((value) => value + 1);
    setStudioOpen(true);
    setResuming(false);
    setListNotice(null);
    if (unsavedNoticeShownRef.current) {
      unsavedNoticeShownRef.current = false;
      setUnsavedNotice(null);
    }
  };

  const closeStudio = () => {
    placeGenerationRef.current += 1;
    setEditing(null);
    openCollageIdRef.current = null;
    setOpenCollageId(null);
    setStudioOpen(false);
    setResuming(false);
  };

  /**
   * Opens the studio on the newest stored copy of a collage, once the studio
   * that closed last has finished storing. A collage that cannot be read back
   * is not opened from an older copy; the list says why instead.
   */
  const reopenStudio = async (collageId: () => string | null) => {
    const generation = ++placeGenerationRef.current;
    setResuming(true);
    setListNotice(null);
    const { loadCollage } = await import("./collageStore");
    const resumed = await resumeStudio({
      closing: closing.settled(),
      collageId,
      load: loadCollage,
    });
    if (generation !== placeGenerationRef.current) return;
    if (resumed.kind === "new") {
      openStudio(null);
    } else if (resumed.kind === "stored") {
      openStudio(resumed.record);
    } else {
      closeStudio();
      setListNotice(`could not open that collage — ${resumed.reason}`);
    }
  };

  const noteStudioClosing = (stored: Promise<void>) => {
    closing.note(stored);
  };

  /** Back to create: an open studio comes back on its newest stored copy. */
  const enterCreate = () => {
    if (mode === "create") return;
    setMode("create");
    if (studioOpen) void reopenStudio(() => openCollageIdRef.current);
  };

  const enterBrowse = () => {
    // A reopen still reading is abandoned rather than landing after this.
    placeGenerationRef.current += 1;
    setResuming(false);
    setMode("browse");
  };

  /** Puts the page where a URL says, loading a named collage first. */
  const applyPlace = useCallback(async (place: ScrapsPlace, creatable: boolean) => {
    const generation = ++placeGenerationRef.current;
    if (place.mode === "browse" || !creatable) {
      setMode("browse");
      closeStudio();
      return;
    }
    setMode("create");
    if (place.collage === null) {
      closeStudio();
      return;
    }
    if (place.collage === "new") {
      openStudio(null);
      return;
    }
    const id = place.collage.id;
    setResuming(true);
    const { loadCollage } = await import("./collageStore");
    const resumed = await resumeStudio({
      closing: closing.settled(),
      collageId: () => id,
      load: loadCollage,
    });
    if (generation !== placeGenerationRef.current) return;
    if (resumed.kind !== "stored") {
      console.warn(`Collage ${id} could not be reopened; showing the list`);
      closeStudio();
      return;
    }
    openStudio(resumed.record);
  }, []);

  // Once it is known whether collages can be made, go back to where the URL
  // says the page was.
  useEffect(() => {
    if (!collagesFeature || restoredRef.current) return;
    restoredRef.current = true;
    const wanted = parsePlaceHash(window.location.hash);
    applyPlace(wanted, collagesFeature.enabled)
      .catch((placeError: unknown) => {
        console.error("Could not restore the scraps page place:", placeError);
      })
      .finally(() => setPlaceSettled(true));
  }, [applyPlace, collagesFeature]);

  // Back and forward move between places like any other page.
  useEffect(() => {
    const onPop = () => {
      setPlaceSettled(false);
      applyPlace(parsePlaceHash(window.location.hash), canCreate)
        .catch((placeError: unknown) => {
          console.error("Could not move the scraps page:", placeError);
        })
        .finally(() => setPlaceSettled(true));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [applyPlace, canCreate]);

  const place: ScrapsPlace =
    mode === "browse"
      ? { mode: "browse" }
      : !studioOpen
        ? { mode: "create", collage: null }
        : openCollageId
          ? { mode: "create", collage: { id: openCollageId } }
          : { mode: "create", collage: "new" };
  const hash = placeHash(place);

  useEffect(() => {
    if (!placeSettled || hash === window.location.hash) return;
    const url = hash || `${window.location.pathname}${window.location.search}`;
    // A new collage that has just been saved is the same place under its
    // id, so it replaces the entry rather than adding a step to go back to.
    // This reads the live hash so it also holds after a reload of #create/new.
    if (window.location.hash === placeHash({ mode: "create", collage: "new" }) && hash.startsWith("#create/")) {
      window.history.replaceState(null, "", url);
    } else {
      window.history.pushState(null, "", url);
    }
  }, [hash, placeSettled]);

  useEffect(() => {
    if (!canCreate || mode !== "create" || createMode) return;
    let cancelled = false;
    import("./CreateMode")
      .then((module) => {
        if (!cancelled) {
          setCreateMode(module);
          setCreateError(false);
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setCreateError(true);
          console.error("Failed to load collage create mode:", loadError);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [canCreate, mode, createMode]);

  useEffect(() => {
    const onMessage = (message: unknown) => {
      if (
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        message.type === "SCRAP_PHOTOS_UPDATED"
      ) {
        setRevision((value) => value + 1);
      }
    };
    browser.runtime.onMessage.addListener(onMessage);
    return () => browser.runtime.onMessage.removeListener(onMessage);
  }, []);

  // On iPhone, Safari's copy of the extension and the app's share scraps.
  // Opening the page brings in what the other one collected or deleted since
  // their last sync, then lists the scraps again. Elsewhere nothing syncs.
  useEffect(() => {
    let cancelled = false;
    browser.runtime
      .sendMessage({ type: "SYNC_DEVICES" })
      .then((result) => {
        const synced =
          typeof result === "object" && result !== null && "synced" in result
            ? result.synced === true
            : false;
        if (synced && !cancelled) setRevision((value) => value + 1);
      })
      .catch((syncError) => {
        console.warn("Could not sync scraps with this iPhone's other copy:", syncError);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /**
   * Lists an archive that is already showing again, swapping it in only once
   * all of it has arrived. Showing the first page meanwhile would shrink a
   * large archive under whoever is scrolled into it.
   */
  const refreshArchive = useCallback(async () => {
    const refresh = refreshRef.current;
    if (refresh.running) {
      refresh.again = true;
      return;
    }
    refresh.running = true;
    try {
      do {
        refresh.again = false;
        const pictures = fetchPictures();
        const fresh: ScrapRecord[] = [];
        let cursor: ScrapsResponse["nextCursor"] = null;
        do {
          const page = await fetchScrapsPage(HISTORY_PAGE_SIZE, cursor);
          fresh.push(...page.scraps);
          cursor = page.nextCursor;
        } while (cursor && mountedRef.current);
        const freshPictures = await pictures;
        if (!mountedRef.current) return;
        // Anything the first load was still gathering is in this list.
        requestGeneration.current += 1;
        setCopyLookup(() => freshPictures);
        setListed(
          fresh.filter((record) => !deletedIdsRef.current.has(record.id)),
        );
        setNextCursor(null);
        setHistoryError(null);
      } while (refresh.again);
    } catch (refreshError) {
      // What is showing stays; the next change lists the scraps again.
      console.error("Failed to refresh internet scraps:", refreshError);
    } finally {
      refresh.running = false;
    }
  }, []);

  const gatheredRef = useRef(false);
  gatheredRef.current = gathered;

  useEffect(() => {
    if (gatheredRef.current) {
      void refreshArchive();
      return;
    }
    let cancelled = false;
    requestGeneration.current += 1;
    setLoading(true);
    setHistoryError(null);
    setNextCursor(null);
    const loadScraps = async () => {
      try {
        const [response, pictures] = await Promise.all([
          fetchScrapsPage(SCRAPS_PAGE_SIZE),
          fetchPictures(),
        ]);
        if (!cancelled) {
          setCopyLookup(() => pictures);
          setListed(response.scraps);
          setNextCursor(response.nextCursor);
          setError(null);
          setGathered(true);
        }
      } catch (loadError) {
        const message =
          loadError instanceof Error ? loadError.message : String(loadError);
        if (!cancelled) setError(message);
        console.error("Failed to load internet scraps:", loadError);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadScraps();
    return () => {
      cancelled = true;
    };
  }, [revision, refreshArchive]);

  // The first page paints quickly; the rest of the archive follows in the
  // background so the count, collage, search, and filters cover everything.
  useEffect(() => {
    if (!nextCursor || loading || historyError) return;
    let cancelled = false;
    const generation = requestGeneration.current;

    const loadHistory = async () => {
      const olderRecords: ScrapRecord[] = [];
      let cursor: ScrapsResponse["nextCursor"] = nextCursor;
      try {
        while (cursor && !cancelled && generation === requestGeneration.current) {
          const page: ScrapsResponse = await fetchScrapsPage(
            HISTORY_PAGE_SIZE,
            cursor,
          );
          olderRecords.push(...page.scraps);
          cursor = page.nextCursor;
        }
        if (!cancelled && generation === requestGeneration.current) {
          setListed((current) => [...current, ...olderRecords]);
          setNextCursor(cursor);
          setHistoryError(null);
        }
      } catch (loadError) {
        if (!cancelled && generation === requestGeneration.current) {
          setHistoryError(
            loadError instanceof Error ? loadError.message : String(loadError),
          );
        }
      }
    };

    void loadHistory();
    return () => {
      cancelled = true;
    };
  }, [nextCursor, loading, historyError]);

  return (
    <main
      className="scraps-page"
      style={{
        position: "relative",
        width: "100vw",
        overflow: "hidden",
        background: "var(--wwo-bg, #faf9f6)",
        color: "var(--wwo-text, #3d3833)",
      }}
    >
      {canCreate && <style>{COLLAGE_STYLES}</style>}
      <div
        style={{
          position: "absolute",
          top: 14,
          left: 20,
          right: 20,
          zIndex: 4,
          pointerEvents: "auto",
        }}
      >
        <ExtensionPageNav currentPage="scraps" />
      </div>

      <style>{`
        .collage-chip {
          padding: 3px 7px;
          border: 1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 18%, transparent);
          border-radius: 3px;
          background: transparent;
          color: var(--wwo-text-muted, #827a72);
          font-family: "Martian Mono", monospace;
          font-size: 9px;
          letter-spacing: 0.03em;
          cursor: pointer;
        }
        .collage-chip:hover {
          border-color: color-mix(in srgb, var(--wwo-ink, #3d3833) 35%, transparent);
          color: var(--wwo-text, #3d3833);
        }
        .collage-chip--active {
          background: color-mix(in srgb, var(--wwo-ink, #3d3833) 8%, transparent);
          border-color: color-mix(in srgb, var(--wwo-ink, #3d3833) 40%, transparent);
          color: var(--wwo-text, #3d3833);
        }
        .collage-mode-switch {
          display: inline-flex;
          gap: 3px;
          padding: 3px;
          border: 1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 16%, transparent);
          border-radius: 4px;
          background: color-mix(in srgb, var(--wwo-surface, #f5f0e8) 90%, transparent);
        }
        /* The visible height, so on a phone nothing sits under the browser's
           own toolbar; browsers without dynamic units keep the plain one. */
        .scraps-page { height: 100vh; height: 100dvh; }
        .scraps-heading { top: 14px; width: min(520px, calc(100vw - 320px)); }
        .scraps-stage { inset: 64px 0 0; }
        .scraps-history-error { position: absolute; top: 80px; right: 16px; z-index: 5; color: var(--wwo-text-muted, #827a72); font-size: 11px; }
        @media (max-width: 620px) {
          .scraps-heading { top: 48px; width: calc(100vw - 32px); }
          .scraps-stage { inset: 104px 0 0; }
          .scraps-history-error { top: 120px; }
          /* An open collage takes the screen; its own back link returns to the list. */
          .scraps-heading--studio { display: none; }
        }
      `}</style>
      <header
        className={`scraps-heading${mode === "create" && studioOpen ? " scraps-heading--studio" : ""}`}
        style={{
          position: "absolute",
          left: "50%",
          zIndex: 4,
          textAlign: "center",
          transform: "translateX(-50%)",
          pointerEvents: "none",
        }}
      >
        <h1
          style={{
            margin: 0,
            color: "var(--wwo-text, #3d3833)",
            fontFamily: '"Martian Mono", monospace',
            fontSize: 15,
            fontWeight: 500,
            letterSpacing: "0.04em",
          }}
        >
          internet scraps
        </h1>
        <p
          style={{
            margin: "5px 0 0",
            color: "var(--wwo-text-muted, #827a72)",
            fontFamily: '"Martian Mono", monospace',
            fontSize: 9,
            letterSpacing: "0.02em",
          }}
        >
          images that washed up while you browsed
        </p>
        {canCreate && (
          <div
            className="collage-mode-switch"
            style={{ marginTop: 8, pointerEvents: "auto" }}
          >
            <button
              type="button"
              className={`collage-chip${mode === "browse" ? " collage-chip--active" : ""}`}
              onClick={enterBrowse}
            >
              browse
            </button>
            <button
              type="button"
              className={`collage-chip${mode === "create" ? " collage-chip--active" : ""}`}
              onClick={enterCreate}
            >
              create
            </button>
          </div>
        )}
      </header>

      {mode === "browse" && ready && items.length > 0 && (
        <div
          className="scraps-stage"
          style={{
            position: "absolute",
            zIndex: 2,
          }}
        >
          <ScrapGroundContext.Provider value={dark ? "dark" : "paper"}>
            <ScrapCollage
              items={items}
              seed={seed}
              showKindFilter={true}
              onDeleteScraps={archiveComplete ? deleteScraps : undefined}
              meaningScore={meaning.scoreFor}
              onSearchChange={
                meaning.supported ? meaning.onSearchChange : undefined
              }
              onExportDrift={async (arrangement) => {
                const { exportDrift } = await import("./driftExport");
                return exportDrift(arrangement);
              }}
              searchTools={
                meaning.supported ? (
                  <MeaningSearchControl
                    status={meaning.status}
                    onEnable={meaning.enable}
                    onRemove={() => void meaning.remove()}
                  />
                ) : undefined
              }
            />
          </ScrapGroundContext.Provider>
        </div>
      )}

      {historyError && (
        <div role="alert" className="scraps-history-error">
          older scraps could not be gathered
        </div>
      )}

      {/* An open studio stays mounted while the scraps reload (as they do
          whenever another tab collects some), or it would reopen as it was
          when first opened and lose everything since, its link included. */}
      {mode === "create" && ready && createMode && !resuming && (
        <createMode.CreateMode
          items={items}
          editing={editing}
          studioOpen={studioOpen}
          studioSession={studioSession}
          savedRevision={savedRevision}
          onEdit={(record) =>
            // While a closing studio is still storing, the list's copy may be
            // older than what is about to land, so it is read again after.
            closing.pending()
              ? void reopenStudio(() => record.id)
              : openStudio(record)
          }
          onStartNew={() => openStudio(null)}
          settling={closing.settled}
          onSaved={(record) => {
            inBackground(keepCollageImages(record));
            // A studio that has been left still writes what was pending; that
            // late save must not rename the place of a studio opened since.
            if (studioSessionRef.current === studioSession) {
              openCollageIdRef.current = record.id;
              setOpenCollageId(record.id);
            }
            setSavedRevision((value) => value + 1);
          }}
          onLeave={closeStudio}
          onClosed={noteStudioClosing}
          onStoredElsewhere={() =>
            void reopenStudio(() => openCollageIdRef.current)
          }
          onUnsaved={({ title }) => {
            unsavedNoticeShownRef.current = false;
            setUnsavedNotice(
              `could not save the last change to ${title || "untitled"}`,
            );
          }}
          notice={
            [listNotice, unsavedNotice].filter(Boolean).join("\n") || null
          }
        />
      )}
      {mode === "create" && ready && (!createMode || resuming) && (
        <div style={centeredMessageStyle}>
          {createError ? "collage tools could not be opened" : "opening collage tools..."}
        </div>
      )}

      {!ready && loading && <div style={centeredMessageStyle}>gathering scraps...</div>}
      {!ready && !loading && error && (
        <div style={centeredMessageStyle}>scraps could not be gathered</div>
      )}
      {mode === "browse" && ready && !loading && items.length === 0 && (
        <div style={centeredMessageStyle}>
          nothing has washed up yet - browse a while
        </div>
      )}
    </main>
  );
}

followTheme();

const container = document.getElementById("root");
if (container) {
  const root = createRoot(container);
  root.render(<ScrapsPage />);
}
