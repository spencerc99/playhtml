// ABOUTME: Works out which trails are drawing and which have just finished as a loop plays.
// ABOUTME: Finished trails settle and leave the per-frame list, so its size doesn't grow with the history.

import type { TrailState } from "../types";
import {
  COMPLETED_OPACITY,
  COMPLETION_FADE_MS,
  EVICTION_FADE_MS,
} from "../components/trailPrimitives";

/** A trail being drawn. Times are on a clock that never restarts. */
export interface DrawingTrail {
  index: number;
  startedAt: number;
  /** 0 to 1 along the trail. */
  progress: number;
}

/** A trail that finished drawing and is easing into the page. */
export interface SettlingTrail {
  /** -1 once the trail has left the data; it goes on settling by its slot. */
  index: number;
  slot: number;
  startedAt: number;
  finishedAt: number;
  /** Its line was already on the page from an earlier pass. */
  redraw: boolean;
}

export interface LedgerFrame {
  /** In the order they started. */
  drawing: readonly DrawingTrail[];
  /** In the order they finished. */
  settling: readonly SettlingTrail[];
  /** Trails that finished settling since the last frame, in the same order. */
  rested: readonly SettlingTrail[];
  /** Trails the end of the loop cut off partway. */
  cut: readonly DrawingTrail[];
}

export interface SettlingPace {
  /** Opacity a finished trail keeps for good. */
  finishedOpacity: number;
  /** How long a trail stays at COMPLETED_OPACITY before easing further down.
   * Only used when `finishedOpacity` is below that. */
  recentMs: number;
}

const easesTwice = ({ finishedOpacity }: SettlingPace) =>
  finishedOpacity < COMPLETED_OPACITY;

/** Opacity of a trail some time after it finished. Depends on nothing else, so
 * no other trail, loop restart or data refresh can make it jump. */
export function settlingOpacity(age: number, pace: SettlingPace): number {
  const { finishedOpacity, recentMs } = pace;
  const recent = Math.max(COMPLETED_OPACITY, finishedOpacity);
  const eased = Math.min(1, Math.max(0, age / COMPLETION_FADE_MS));
  const opacity = 1 + (recent - 1) * eased;
  if (!easesTwice(pace) || age <= recentMs) return opacity;
  const sunk = Math.min(1, (age - recentMs) / EVICTION_FADE_MS);
  return recent + (finishedOpacity - recent) * sunk;
}

export function settlingMs(pace: SettlingPace): number {
  return easesTwice(pace)
    ? pace.recentMs + EVICTION_FADE_MS
    : COMPLETION_FADE_MS;
}

export class TrailLedger {
  private readonly startOrder: number[];
  /** Trails whose whole line is on the page, settling or at rest. */
  private readonly laid: Uint8Array;
  private readonly settleMs: number;
  private drawing: DrawingTrail[] = [];
  private settling: SettlingTrail[] = [];
  private nextStart = 0;
  private passStart = 0;
  private loopedMs = 0;

  constructor(
    private readonly trails: readonly TrailState[],
    private readonly loopMs: number,
    pace: SettlingPace,
  ) {
    // Trails that ended before the loop began are only here to stay on the page.
    this.startOrder = trails
      .map((_, index) => index)
      .filter(
        (index) => trails[index].startOffsetMs + trails[index].durationMs > 0,
      )
      .sort((a, b) => trails[a].startOffsetMs - trails[b].startOffsetMs);
    this.laid = new Uint8Array(trails.length);
    this.settleMs = settlingMs(pace);
  }

  get now(): number {
    return this.passStart + this.loopedMs;
  }

  isLaid(index: number): boolean {
    return this.laid[index] === 1;
  }

  /** Marks a trail as already on the page and at rest. */
  lay(index: number): void {
    this.laid[index] = 1;
  }

  get inProgress(): readonly DrawingTrail[] {
    return this.drawing;
  }

  get stillSettling(): SettlingTrail[] {
    return this.settling;
  }

  /**
   * Takes over from the ledger of the previous data. `indexOf` gives a trail's
   * place in the new data, or -1. With `carryOn` the loop plays on from where
   * it is; otherwise it starts from the top while finished trails go on
   * settling. Trails with no place and no slot are forgotten.
   */
  takeOver(
    previous: TrailLedger,
    indexOf: (index: number) => number,
    carryOn: boolean,
  ): void {
    this.settling = previous.settling
      .map((trail) => ({
        ...trail,
        index: trail.index < 0 ? -1 : indexOf(trail.index),
      }))
      .filter(({ index, slot }) => index >= 0 || slot >= 0);
    previous.laid.forEach((laid, index) => {
      const next = laid ? indexOf(index) : -1;
      if (next >= 0) this.laid[next] = 1;
    });
    if (!carryOn) {
      this.passStart = previous.now;
      return;
    }
    this.passStart = previous.passStart;
    this.loopedMs = previous.loopedMs;
    this.drawing = previous.drawing.map((trail) => ({
      ...trail,
      index: indexOf(trail.index),
    }));
    this.nextStart = previous.nextStart;
  }

  /** Takes trails straight to rest. */
  skipSettling(indices: ReadonlySet<number>): void {
    this.settling = this.settling.filter(({ index }) => !indices.has(index));
  }

  advance(loopedMs: number, wrapped = false): LedgerFrame {
    const finished: SettlingTrail[] = [];
    let cut: DrawingTrail[] = [];
    if (wrapped) {
      // Read from the schedule: a trail ending exactly at the loop's end may
      // never get a frame that sees it finished. The 1ms allows for rounding
      // in a loop sized to end with its last trail.
      this.playTo(this.loopMs + 1, finished);
      cut = this.drawing;
      this.drawing = [];
      this.nextStart = 0;
      this.passStart += this.loopMs;
    }
    this.playTo(loopedMs, finished);
    this.loopedMs = loopedMs;

    finished.sort((a, b) => a.finishedAt - b.finishedAt);
    for (const trail of finished) {
      trail.redraw = this.laid[trail.index] === 1;
      this.laid[trail.index] = 1;
      this.settling.push(trail);
    }
    const { now } = this;
    let resting = 0;
    while (
      resting < this.settling.length &&
      now - this.settling[resting].finishedAt >= this.settleMs
    ) {
      resting++;
    }
    const rested = this.settling.splice(0, resting);
    return { drawing: this.drawing, settling: this.settling, rested, cut };
  }

  private playTo(loopedMs: number, finished: SettlingTrail[]): void {
    const { trails, startOrder, passStart } = this;
    const now = passStart + loopedMs;
    while (
      this.nextStart < startOrder.length &&
      trails[startOrder[this.nextStart]].startOffsetMs <= loopedMs
    ) {
      const index = startOrder[this.nextStart++];
      const startedAt = passStart + trails[index].startOffsetMs;
      this.drawing.push({ index, startedAt, progress: 0 });
      // Its last redraw is replaced by this one.
      if (this.laid[index]) {
        this.settling = this.settling.filter(
          (trail) => trail.index !== index || !trail.redraw,
        );
      }
    }
    this.drawing = this.drawing.filter((trail) => {
      const { index, startedAt } = trail;
      const { durationMs } = trails[index];
      trail.progress = Math.min(1, (now - startedAt) / durationMs);
      if (now < startedAt + durationMs) return true;
      finished.push({
        index,
        slot: -1,
        startedAt,
        finishedAt: startedAt + durationMs,
        redraw: false,
      });
      return false;
    });
  }
}
