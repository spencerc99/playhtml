// ABOUTME: Works out which trails are drawing as a loop plays, and which have been drawn whole.
// ABOUTME: Times are on a clock that never restarts, so ink can go on aging across loops.

import type { TrailState } from "../types";

/** A trail being drawn. */
export interface DrawingTrail {
  index: number;
  startedAt: number;
  /** 0 to 1 along the trail. */
  progress: number;
}

export interface FinishedTrail {
  index: number;
  startedAt: number;
  finishedAt: number;
}

export interface LedgerFrame {
  /** Trails that began since the last frame, in order. Some may be done. */
  started: readonly number[];
  /** In the order they started. */
  drawing: readonly DrawingTrail[];
  /** Trails that finished since the last frame, in the order they did. */
  finished: readonly FinishedTrail[];
  /** Trails the end of the loop cut off partway. */
  cut: readonly DrawingTrail[];
}

export class TrailLedger {
  private readonly startOrder: number[];
  /** Trails whose whole line is on the page. */
  private readonly laid: Uint8Array;
  private drawing: DrawingTrail[] = [];
  private nextStart = 0;
  /** When this pass of the loop began. */
  passStart = 0;
  private loopedMs = 0;

  constructor(
    private readonly trails: readonly TrailState[],
    readonly loopMs: number,
  ) {
    // Trails that ended before the loop began are only here to stay on the page.
    this.startOrder = trails
      .map((_, index) => index)
      .filter(
        (index) => trails[index].startOffsetMs + trails[index].durationMs > 0,
      )
      .sort((a, b) => trails[a].startOffsetMs - trails[b].startOffsetMs);
    this.laid = new Uint8Array(trails.length);
  }

  get now(): number {
    return this.passStart + this.loopedMs;
  }

  isLaid(index: number): boolean {
    return this.laid[index] === 1;
  }

  /** Marks a trail as already on the page. */
  lay(index: number): void {
    this.laid[index] = 1;
  }

  get inProgress(): readonly DrawingTrail[] {
    return this.drawing;
  }

  /**
   * Takes over from the ledger of the previous data. `indexOf` gives a trail's
   * place in the new data, or -1. With `carryOn` the loop plays on from where
   * it is; otherwise it starts from the top.
   */
  takeOver(
    previous: TrailLedger,
    indexOf: (index: number) => number,
    carryOn: boolean,
  ): void {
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

  advance(loopedMs: number, wrapped = false): LedgerFrame {
    const started: number[] = [];
    const finished: FinishedTrail[] = [];
    let cut: DrawingTrail[] = [];
    if (wrapped) {
      // Read from the schedule: a trail ending exactly at the loop's end may
      // never get a frame that sees it finished. The 1ms allows for rounding
      // in a loop sized to end with its last trail.
      this.playTo(this.loopMs + 1, started, finished);
      cut = this.drawing;
      this.drawing = [];
      this.nextStart = 0;
      this.passStart += this.loopMs;
    }
    this.playTo(loopedMs, started, finished);
    this.loopedMs = loopedMs;
    finished.sort((a, b) => a.finishedAt - b.finishedAt);
    for (const { index } of finished) this.laid[index] = 1;
    return { started, drawing: this.drawing, finished, cut };
  }

  private playTo(
    loopedMs: number,
    started: number[],
    finished: FinishedTrail[],
  ): void {
    const { trails, startOrder, passStart } = this;
    const now = passStart + loopedMs;
    while (
      this.nextStart < startOrder.length &&
      trails[startOrder[this.nextStart]].startOffsetMs <= loopedMs
    ) {
      const index = startOrder[this.nextStart++];
      const startedAt = passStart + trails[index].startOffsetMs;
      this.drawing.push({ index, startedAt, progress: 0 });
      started.push(index);
    }
    this.drawing = this.drawing.filter((trail) => {
      const { index, startedAt } = trail;
      const { durationMs } = trails[index];
      trail.progress = Math.min(1, (now - startedAt) / durationMs);
      if (now < startedAt + durationMs) return true;
      finished.push({ index, startedAt, finishedAt: startedAt + durationMs });
      return false;
    });
  }
}
