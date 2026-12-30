// ABOUTME: Builds and saves history records in the background, so closing the page never wastes a load.
// ABOUTME: Pages asking for the same record share one load instead of each reading the store.

import type { CollectionEvent } from "../collectors/types";
import type {
  LocalEventStore,
  ScreenTimeResult,
} from "../storage/LocalEventStore";
import { keepAwake } from "../storage/keepAwake";
import {
  WALKING_RECORD_LOAD_STEP_COUNT,
  type WalkingRecordLoadProgress,
} from "./loadWalkingRecord";
import {
  attachWalkingRecordFavicons,
  attachWalkingRecordLandscape,
  attachWalkingRecordTraces,
  deriveWalkingRecord,
  getWalkingRecordTraceTargets,
  type WalkingRecord,
  type WalkingRecordPeriod,
  type WalkingRecordRange,
} from "./walkingRecord";
import {
  clearWalkingRecordCache,
  walkingRecordCacheKey,
  writeWalkingRecordCache,
} from "./walkingRecordCache";

type HistoryStore = Pick<
  LocalEventStore,
  | "getAllDomains"
  | "getScreenTime"
  | "getWalkingRecordEvents"
  | "getWalkingRecordMovement"
>;

export interface WalkingRecordLoad {
  /** The record without its cursor movement, which takes longer to read. */
  base: Promise<WalkingRecord>;
  full: Promise<WalkingRecord>;
}

/** Returns the read already under way for `key`, or starts one. */
function shareRead<T>(
  reads: Map<string, Promise<T>>,
  key: string,
  start: () => Promise<T>,
): Promise<T> {
  const running = reads.get(key);
  if (running) return running;
  const read = start().finally(() => {
    if (reads.get(key) === read) reads.delete(key);
  });
  reads.set(key, read);
  return read;
}

export class WalkingRecordLoader {
  private loads = new Map<string, WalkingRecordLoad>();
  private domainReads = new Map<
    string,
    ReturnType<HistoryStore["getAllDomains"]>
  >();
  private screenTimeReads = new Map<string, Promise<ScreenTimeResult>>();
  /** Goes up when stored history is rewritten, so older loads are not saved. */
  private generation = 0;
  /** Rewrites under way. Nothing is saved until they end. */
  private rewrites = 0;
  /** Snapshots share one storage key, so they are written one at a time. */
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private store: HistoryStore,
    private hydrateCursorColor: (
      events: CollectionEvent[],
    ) => Promise<CollectionEvent[]>,
    private onProgress: (
      key: string,
      progress: WalkingRecordLoadProgress,
    ) => void,
  ) {}

  load(
    period: WalkingRecordPeriod,
    range: WalkingRecordRange,
    baseColor: string,
  ): WalkingRecordLoad {
    const key = walkingRecordCacheKey(period, range, baseColor);
    const running = this.loads.get(key);
    if (running) return running;

    const generation = this.generation;
    const report = (completed: number, message: string) =>
      this.onProgress(key, {
        completed,
        total: WALKING_RECORD_LOAD_STEP_COUNT,
        message,
      });
    const base = this.buildBase(period, range, baseColor, report);
    const full = keepAwake(
      base
        .then((record) => this.addMovement(record, report))
        .then(async (record) => {
          await this.save(key, record, generation);
          return record;
        }),
    ).finally(() => {
      if (this.loads.get(key) === load) this.loads.delete(key);
    });
    // A page that only waits for the base record leaves this one unhandled.
    full.catch(() => {});
    const load: WalkingRecordLoad = { base, full };
    this.loads.set(key, load);
    return load;
  }

  getScreenTime(range: {
    startTs?: number;
    endTs?: number;
  }): Promise<ScreenTimeResult> {
    return shareRead(
      this.screenTimeReads,
      `${range.startTs}:${range.endTs}`,
      () => this.store.getScreenTime(range),
    );
  }

  /**
   * Runs work that rewrites stored history. Saved records are dropped before,
   * so an interrupted run can't leave a deleted site showing, and after, even
   * when the work fails. A load that read the store before or during the
   * rewrite is never saved.
   */
  async rewriteHistory<T>(work: () => Promise<T>): Promise<T> {
    this.rewrites += 1;
    try {
      await this.forget();
      return await work();
    } finally {
      this.rewrites -= 1;
      await this.forget();
    }
  }

  private async forget(): Promise<void> {
    this.generation += 1;
    this.loads.clear();
    this.domainReads.clear();
    this.screenTimeReads.clear();
    await this.saving;
    await clearWalkingRecordCache();
  }

  private async buildBase(
    period: WalkingRecordPeriod,
    range: WalkingRecordRange,
    baseColor: string,
    report: (completed: number, message: string) => void,
  ): Promise<WalkingRecord> {
    let completed = 0;
    const track = async <T>(read: Promise<T>, message: string): Promise<T> => {
      const result = await read;
      completed += 1;
      report(completed, message);
      return result;
    };
    const [activity, domains] = await Promise.all([
      track(
        this.store.getWalkingRecordEvents(range),
        "gathering browsing activity…",
      ),
      track(
        shareRead(this.domainReads, "all", () => this.store.getAllDomains()),
        "mapping familiar roads…",
      ),
    ]);

    report(3, `arranging this ${period}’s record…`);
    return attachWalkingRecordFavicons(
      deriveWalkingRecord({
        period,
        baseColor,
        events: activity.events,
        activity: activity.activity,
        sessions: activity.sessions,
        domains,
        range,
        cursorDistancePx: activity.cursorDistancePx,
      }),
      {
        ...activity.favicons,
        ...Object.fromEntries(
          domains.flatMap((domain) =>
            domain.latestFaviconUrl
              ? [[domain.domain, domain.latestFaviconUrl]]
              : [],
          ),
        ),
      },
    );
  }

  /** Adds cursor movement. A record whose movement can't be read stays usable without it. */
  private async addMovement(
    record: WalkingRecord,
    report: (completed: number, message: string) => void,
  ): Promise<WalkingRecord> {
    const finishing = `finishing this ${record.period}’s record…`;
    const targets = getWalkingRecordTraceTargets(record);
    if (targets.length === 0) {
      report(WALKING_RECORD_LOAD_STEP_COUNT, finishing);
      return record;
    }

    report(3, "restoring cursor trails…");
    try {
      const { traces, landscapePaths } =
        await this.store.getWalkingRecordMovement(targets);
      const coloredPaths = await Promise.all(
        landscapePaths.map(this.hydrateCursorColor),
      );
      return attachWalkingRecordLandscape(
        attachWalkingRecordTraces(record, traces),
        coloredPaths,
      );
    } catch (error) {
      console.error("[WalkingRecord] Could not read cursor movement:", error);
      return record;
    } finally {
      report(WALKING_RECORD_LOAD_STEP_COUNT, finishing);
    }
  }

  private save(
    key: string,
    record: WalkingRecord,
    generation: number,
  ): Promise<void> {
    this.saving = this.saving.then(async () => {
      if (generation !== this.generation || this.rewrites > 0) return;
      try {
        await writeWalkingRecordCache(key, record);
      } catch (error) {
        console.error(
          "[WalkingRecord] Could not save the recent record:",
          error,
        );
      }
    });
    return this.saving;
  }
}
