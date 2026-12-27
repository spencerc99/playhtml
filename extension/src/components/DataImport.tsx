// ABOUTME: Brings an exported data file into this browser: pick files, preview, watch it import.
// ABOUTME: Shared by Settings and first-time setup, which each say what happens around it.

import React, { useRef, useState } from "react";
import browser from "webextension-polyfill";
import { importFeatureOverrides } from "../features/featureAccess";
import type { StatsRebuildProgress } from "../storage/LocalEventStore";
import { getPublicPlayerIdentity } from "../storage/playerIdentity";
import {
  estimateRemainingMs,
  formatRemaining,
  readExportFiles,
  readExportHeader,
  type ExportContents,
  type ImportReadProgress,
} from "../utils/importStream";
import { parseExportedSetup, type ExportedSetup } from "../utils/exportedSetup";
import {
  eventSection,
  exportedIdentityId,
  importCollage,
  importIdentity,
  importImages,
} from "../utils/transferSections";
import {
  ExportProgress,
  ImportPreview,
  type ExportProgressRow,
  type IdentityPreview,
  type ImportWho,
  type SectionChoices,
} from "./TransferPanels";
import "./Collections.scss";

interface ImportProgress {
  phase: "reading" | "finishing";
  bytesRead: number;
  totalBytes: number;
  eventsRead: number;
  startedAt: number;
  stats?: StatsProgress;
  /** One row per section, when the file says what it holds. */
  rows?: ExportProgressRow[];
}

interface StatsProgress {
  step: StatsRebuildProgress["step"];
  done: number;
  total: number;
  /** When this step began, for its time estimate. */
  stepStartedAt: number;
}

/** Pictures are saved in groups: one write each would take three times as long. */
const PICTURES_PER_GROUP = 32;

const STATS_STEP_ORDER: StatsRebuildProgress["step"][] = ["adding", "saving"];

function statsProgressLabel(stats: StatsProgress | undefined): {
  share: number | null;
  text: string;
} {
  if (!stats) return { share: null, text: "updating stats" };
  const number = STATS_STEP_ORDER.indexOf(stats.step) + 1;
  const prefix = `updating stats (${number} of ${STATS_STEP_ORDER.length})`;
  if (stats.total <= 0 || stats.step === "saving")
    return { share: null, text: prefix };
  const share = Math.min(stats.done / stats.total, 1);
  const remainingMs = estimateRemainingMs(
    Date.now() - stats.stepStartedAt,
    stats.done,
    stats.total,
  );
  return {
    share,
    text:
      `${prefix} · ${Math.floor(share * 100)}%` +
      (remainingMs === null ? "" : ` · ${formatRemaining(remainingMs)}`),
  };
}

/** Section rows, plus a stats row once every section is read. */
function importRowsWithStats(progress: ImportProgress): ExportProgressRow[] {
  const rows = progress.rows ?? [];
  if (progress.phase !== "finishing") return rows;
  const stats = statsProgressLabel(progress.stats);
  return [
    ...rows.map((row) => ({ ...row, state: "done" as const })),
    {
      label: "Updating stats",
      written: progress.stats?.done ?? 0,
      total: stats.share === null ? null : (progress.stats?.total ?? null),
      state: "packing",
      note: stats.text.replace(/^updating stats ?/, "").replace(/^· /, ""),
    },
  ];
}

function ImportProgressBar({ progress }: { progress: ImportProgress }) {
  let share: number | null;
  let label: string;
  if (progress.phase === "finishing") {
    const stats = statsProgressLabel(progress.stats);
    share = stats.share;
    label = stats.text;
  } else {
    share =
      progress.totalBytes > 0 ? progress.bytesRead / progress.totalBytes : 0;
    const remainingMs = estimateRemainingMs(
      Date.now() - progress.startedAt,
      progress.bytesRead,
      progress.totalBytes,
    );
    label =
      `${progress.eventsRead.toLocaleString()} events · ${Math.floor(
        share * 100,
      )}%` + (remainingMs === null ? "" : ` · ${formatRemaining(remainingMs)}`);
  }
  return (
    <div className="collections__import-progress" role="status">
      <div
        className={`collections__import-bar${
          share === null ? " collections__import-bar--waiting" : ""
        }`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={share === null ? undefined : Math.floor(share * 100)}
      >
        <div style={{ width: `${(share ?? 1) * 100}%` }} />
      </div>
      <span>{label}</span>
    </div>
  );
}

interface PendingImport {
  files: File[];
  title: string;
  packedOn: string | null;
  contents: ExportContents | null;
  choices: SectionChoices;
  who: ImportWho;
}

export function useDataImport({
  inSetup = false,
  onStart,
  onError,
  onImported,
  onBecameYou,
  onStored,
}: {
  /**
   * First-time setup: the identity here is brand new, so becoming the person
   * in the file is the default, and the file's sharing choices are taken on.
   * Settings keeps the identity and choices already in use.
   */
  inSetup?: boolean;
  /** A file was picked, or its import began: clear any earlier result. */
  onStart?: () => void;
  onError: (message: string) => void;
  /** Told the setup choices in the file, if it is a single file that has them. */
  onImported: (
    message: string,
    setup: ExportedSetup | null,
  ) => void | Promise<void>;
  /** This browser took on the identity in the file, even if a later step fails. */
  onBecameYou?: () => void | Promise<void>;
  /** Events were stored, even if the import stopped partway. */
  onStored?: () => void | Promise<void>;
}) {
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [here, setHere] = useState<IdentityPreview | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const listenForStatsProgress = () => {
    const listener = (message: any) => {
      if (message?.type !== "IMPORT_STATS_PROGRESS") return;
      const { step, done, total } = message as StatsRebuildProgress;
      setProgress((current) => {
        if (!current) return current;
        const stepStartedAt =
          current.stats?.step === step
            ? current.stats.stepStartedAt
            : Date.now();
        return { ...current, stats: { step, done, total, stepStartedAt } };
      });
    };
    browser.runtime.onMessage.addListener(listener);
    return () => browser.runtime.onMessage.removeListener(listener);
  };

  const loadHere = async (): Promise<IdentityPreview | null> => {
    const identity = await getPublicPlayerIdentity().catch(() => null);
    return identity
      ? {
          color: identity.playerStyle.colorPalette[0] ?? "#b5aea5",
          id: identity.publicKey,
          name: identity.name,
        }
      : null;
  };

  const preview = async (files: File[]) => {
    onStart?.();
    try {
      const headers = await Promise.all(files.map(readExportHeader));
      // Older files say nothing about what they hold.
      const described = headers.every((header) => header.contents);
      const contents: ExportContents | null = described
        ? headers.reduce<ExportContents>((sum, header) => {
            const c = header.contents ?? {};
            return {
              history: (sum.history ?? 0) + (c.history ?? 0),
              scraps: (sum.scraps ?? 0) + (c.scraps ?? 0),
              collages: (sum.collages ?? 0) + (c.collages ?? 0),
              pictures: (sum.pictures ?? 0) + (c.pictures ?? 0),
              you: sum.you || c.you,
              youColor: sum.youColor ?? c.youColor,
              youId: sum.youId ?? c.youId,
              youName: sum.youName ?? c.youName,
              setup: sum.setup || c.setup,
            };
          }, {})
        : null;
      const first = headers[0];
      const packedOn =
        files.length === 1 && first.exportedAt
          ? new Date(first.exportedAt).toLocaleDateString(undefined, {
              month: "long",
              day: "numeric",
              year:
                new Date(first.exportedAt).getFullYear() ===
                new Date().getFullYear()
                  ? undefined
                  : "numeric",
            }) + (first.packedIn ? ` in ${first.packedIn}` : "")
          : null;
      const current = await loadHere();
      setHere(current);
      setPending({
        files,
        title: files.length === 1 ? files[0].name : `${files.length} files`,
        packedOn,
        contents,
        choices: { history: true, scraps: true, collages: true, you: true },
        who: inSetup || !current ? "file" : "here",
      });
    } catch (e: any) {
      onError(`Import failed: ${e.message}`);
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const run = async () => {
    if (!pending) return;
    const { files, contents } = pending;
    const choices = { ...pending.choices, you: pending.who === "file" };
    setPending(null);
    let stopStatsProgress = () => {};
    setIsImporting(true);
    onStart?.();
    const startedAt = Date.now();
    let imported = 0;
    let alreadyHeld = 0;
    let scrapsAdded = false;
    let collagesAdded = 0;
    let becameYou = false;
    let setup: ExportedSetup | null = null;
    let readAll = false;
    // The person this browser is, once the file's identity has been taken on.
    let personId = here?.id ?? null;
    // Whether the experiment choices after an identity apply here, and whose
    // choice is used when both browsers have one.
    let preferExperiments: "file" | "here" | null = null;

    // Rows follow the file's order: events, then pictures, then collages.
    type RowKey = "events" | "images" | "collages";
    const rowOrder: { key: RowKey; label: string; total: number }[] = [];
    if (contents) {
      const history = choices.history && (contents.history ?? 0) > 0;
      const scraps = choices.scraps && (contents.scraps ?? 0) > 0;
      if (history || scraps)
        rowOrder.push({
          key: "events",
          label:
            history && scraps
              ? "Browsing history and scraps"
              : history
                ? "Browsing history"
                : "Scraps",
          total:
            (history ? (contents.history ?? 0) : 0) +
            (scraps ? (contents.scraps ?? 0) : 0),
        });
      if ((choices.scraps || choices.collages) && (contents.pictures ?? 0) > 0)
        rowOrder.push({
          key: "images",
          label: "Saved pictures",
          total: contents.pictures ?? 0,
        });
      if (choices.collages && (contents.collages ?? 0) > 0)
        rowOrder.push({
          key: "collages",
          label: "Collages",
          total: contents.collages ?? 0,
        });
    }
    const rowsRead: Record<RowKey, number> = {
      events: 0,
      images: 0,
      collages: 0,
    };
    let currentRow = 0;
    const advanceRowTo = (key: RowKey) => {
      const index = rowOrder.findIndex((row) => row.key === key);
      if (index > currentRow) currentRow = index;
    };
    const progressRows = (): ExportProgressRow[] | undefined =>
      contents
        ? rowOrder.map((row, index) => ({
            label: row.label,
            written: rowsRead[row.key],
            total: row.total,
            state:
              index < currentRow
                ? "done"
                : index === currentRow
                  ? "packing"
                  : "waiting",
          }))
        : undefined;

    setProgress({
      phase: "reading",
      bytesRead: 0,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0),
      eventsRead: 0,
      startedAt,
      rows: progressRows(),
    });
    // Count everything stored so far in the stats. The background skips the
    // rebuild when nothing is waiting to be counted.
    const finishImport = async () => {
      setProgress((current) =>
        current ? { ...current, phase: "finishing" } : current,
      );
      stopStatsProgress = listenForStatsProgress();
      const response = await browser.runtime.sendMessage({
        type: "FINISH_IMPORT",
        scrapsAdded,
        becameYou,
      });
      if (!response?.success)
        throw new Error(response?.error ?? "Import failed");
    };
    const showProgress = (progress: ImportReadProgress) =>
      setProgress({
        phase: "reading",
        ...progress,
        startedAt,
        rows: progressRows(),
      });
    // Older files don't say how many events they hold.
    const importSize = rowOrder.find((row) => row.key === "events")?.total;
    let pictures: unknown[] = [];
    const savePictures = async () => {
      const group = pictures;
      pictures = [];
      if (group.length === 0) return;
      // Pictures can take minutes, and the background hears nothing of them.
      browser.runtime
        .sendMessage({ type: "IMPORT_STILL_RUNNING" })
        .catch(() => {});
      await importImages(group);
      rowsRead.images += group.length;
    };
    try {
      await readExportFiles(
        files,
        async (batch, progress) => {
          const events = batch.filter(
            (event) => choices[eventSection(event.type)],
          );
          rowsRead.events += events.length;
          if (events.length > 0) {
            const response = await browser.runtime.sendMessage({
              type: "IMPORT_EVENT_BATCH",
              events,
              importSize,
            });
            if (!response?.success)
              throw new Error(response?.error ?? "Import failed");
            imported += response.imported;
            alreadyHeld += response.alreadyHeld;
            scrapsAdded ||= response.scrapsAdded;
          }
          showProgress(progress);
        },
        async (item, progress) => {
          if (item.section === "images") {
            if (!choices.scraps && !choices.collages) return;
            advanceRowTo("images");
            pictures.push(item.value);
            if (pictures.length < PICTURES_PER_GROUP) return;
            await savePictures();
            showProgress(progress);
            return;
          }
          await savePictures();
          if (item.section === "collages") {
            if (choices.collages) {
              advanceRowTo("collages");
              if ((await importCollage(item.value)) === "added")
                collagesAdded++;
              rowsRead.collages++;
            }
          } else if (item.section === "you") {
            const fileId = exportedIdentityId(item.value);
            // Of several files, the preview shows the first one's identity.
            if (
              choices.you &&
              !becameYou &&
              (await importIdentity(item.value))
            ) {
              becameYou = true;
              personId = fileId;
              await onBecameYou?.();
            }
            // Only this person's choices count. If they were already here, a
            // choice made here may be newer than the file.
            if (!fileId || fileId !== personId) preferExperiments = null;
            else preferExperiments = fileId === here?.id ? "here" : "file";
          } else if (item.section === "experiments") {
            if (preferExperiments)
              await importFeatureOverrides(item.value, preferExperiments);
          } else if (item.section === "setup" && files.length === 1) {
            // Several files could disagree, so then nothing is assumed.
            setup = parseExportedSetup(item.value);
          }
          showProgress(progress);
        },
      );
      await savePictures();
      readAll = true;
      await finishImport();
      await onImported(
        `Imported ${imported.toLocaleString()} events` +
          (alreadyHeld > 0
            ? ` (${alreadyHeld.toLocaleString()} already here)`
            : "") +
          (collagesAdded > 0
            ? ` and ${collagesAdded.toLocaleString()} ${collagesAdded === 1 ? "collage" : "collages"}`
            : "") +
          "." +
          (becameYou
            ? inSetup
              ? " You're the same you here now. Reload open tabs to see it."
              : " This browser now uses the imported identity. Reload open tabs to see it."
            : ""),
        setup,
      );
      setProgress(null);
      // The import is over; refreshing the counts can take a while after it.
      setIsImporting(false);
      await onStored?.();
    } catch (e: any) {
      // Reading stopped partway: still count the batches already saved.
      if (!readAll && imported > 0) {
        await finishImport()
          .then(() => onStored?.())
          .catch((finishError) =>
            console.error("Counting imported events failed:", finishError),
          );
      }
      onError(
        `Import failed: ${e.message}` +
          (imported > 0
            ? ` (${imported.toLocaleString()} saved; import again to continue)`
            : ""),
      );
    } finally {
      stopStatsProgress();
      setIsImporting(false);
      setProgress(null);
    }
  };

  return {
    pending,
    setPending,
    inSetup,
    here,
    isImporting,
    progress,
    inputRef,
    /** Whether there is a preview or a running import to show. */
    open: !!(pending || progress),
    pickFiles: () => inputRef.current?.click(),
    preview,
    run,
    cancel: () => setPending(null),
  };
}

/** The file input, the preview card and the progress of one import. */
export function DataImport({
  dataImport,
}: {
  dataImport: ReturnType<typeof useDataImport>;
}) {
  const { pending, setPending, progress, inSetup } = dataImport;
  return (
    <>
      <input
        ref={dataImport.inputRef}
        type="file"
        // Not ".json.gz": macOS matches only the last extension, so Firefox grays out every export.
        accept=".gz"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) void dataImport.preview(files);
        }}
      />
      {pending && !dataImport.isImporting && (
        <ImportPreview
          title={pending.title}
          packedOn={pending.packedOn}
          contents={pending.contents}
          choices={pending.choices}
          onChange={(choices) => setPending({ ...pending, choices })}
          who={pending.who}
          onWhoChange={(who) => setPending({ ...pending, who })}
          here={dataImport.here}
          identityInUse={!inSetup && !!dataImport.here}
          finishesSetup={
            inSetup && pending.files.length === 1 && !!pending.contents?.setup
          }
          onImport={() => void dataImport.run()}
          onCancel={dataImport.cancel}
        />
      )}
      {progress &&
        (progress.rows ? (
          <ExportProgress
            title="Importing…"
            rows={importRowsWithStats(progress)}
          />
        ) : (
          <ImportProgressBar progress={progress} />
        ))}
    </>
  );
}
