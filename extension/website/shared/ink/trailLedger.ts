// ABOUTME: Works out which trails are moving and which are finished for good as a loop plays.
// ABOUTME: Finished trails leave the per-frame list, so its size doesn't grow with the history.

import type { TrailState } from "../types";
import {
  EVICTION_FADE_MS,
  RESTING_OPACITY,
  computeTrailFade,
} from "../components/trailPrimitives";
import type { FinishedTrailOrderEntry } from "../utils/trailAnimation";

/** A trail that has to be drawn this frame. */
export interface MovingTrail {
  index: number;
  /** 0 to 1 along the trail for its newest stroke; null while it only waits
   * for its turn to be drawn again. */
  progress: number | null;
  /** Opacity the newest stroke should read as. */
  fade: number;
  /** Opacity of a line it left on an earlier pass, still under the new stroke. */
  heldFade: number;
}

export interface LedgerFrame {
  moving: readonly MovingTrail[];
  /** Trails that reached their resting opacity since the last frame. */
  rested: readonly number[];
}

/**
 * Every trail is kept: past the `windowSize` most recently finished, a trail
 * eases to RESTING_OPACITY and rests. A loop restart changes nothing on the
 * page; each trail draws again over its own line when its turn comes.
 */
export class TrailLedger {
  private readonly startOrder: number[];
  private readonly finishOrder: FinishedTrailOrderEntry[];
  /** Position in finishOrder of each trail. */
  private readonly finishPosition: Int32Array;
  private readonly atRest: Uint8Array;
  private readonly heldFade: Float32Array;
  private held: number[] = [];
  private drawing: number[] = [];
  private nextStart = 0;
  private finishedCount = 0;
  /** Finished trails before this position have come to rest. */
  private restedCount = 0;
  private readonly moving: MovingTrail[] = [];
  private restedNow: number[] = [];

  constructor(
    private readonly trails: readonly TrailState[],
    private readonly windowSize: number,
    private readonly loopMs: number,
  ) {
    const indices = trails.map((_, index) => index);
    this.startOrder = [...indices].sort(
      (a, b) => trails[a].startOffsetMs - trails[b].startOffsetMs,
    );
    this.finishOrder = indices
      .map((originalIndex) => ({
        originalIndex,
        finishedAtMs:
          trails[originalIndex].startOffsetMs + trails[originalIndex].durationMs,
      }))
      .sort((a, b) => a.finishedAtMs - b.finishedAtMs);
    this.finishPosition = new Int32Array(trails.length);
    this.finishOrder.forEach((entry, position) => {
      this.finishPosition[entry.originalIndex] = position;
    });
    this.atRest = new Uint8Array(trails.length);
    this.heldFade = new Float32Array(trails.length);
  }

  isAtRest(index: number): boolean {
    return this.atRest[index] === 1;
  }

  /** Marks a trail as already on the page, for trails carried over a rebuild. */
  restore(index: number, atRest: boolean, heldFade: number): void {
    this.atRest[index] = atRest ? 1 : 0;
    this.heldFade[index] = heldFade;
    if (heldFade > 0) this.held.push(index);
  }

  /** How bright a trail's line stands now, beyond its resting ink. */
  standingFade(index: number, elapsedMs: number): number {
    const position = this.finishPosition[index];
    if (position < this.finishedCount) {
      return position < this.restedCount ? 0 : this.fadeOf(index, elapsedMs);
    }
    return this.heldFade[index];
  }

  advance(elapsedMs: number): LedgerFrame {
    const { trails, finishOrder, startOrder, moving } = this;
    moving.length = 0;
    this.restedNow = [];

    while (
      this.nextStart < startOrder.length &&
      trails[startOrder[this.nextStart]].startOffsetMs <= elapsedMs
    ) {
      this.drawing.push(startOrder[this.nextStart++]);
    }
    while (
      this.finishedCount < finishOrder.length &&
      finishOrder[this.finishedCount].finishedAtMs <= elapsedMs
    ) {
      this.finishedCount++;
    }
    this.drawing = this.drawing.filter(
      (index) => this.finishPosition[index] >= this.finishedCount,
    );

    // A trail rests once the one that pushed it out of the recent window has
    // been finished for as long as the fade takes.
    while (
      this.restedCount + this.windowSize < this.finishedCount &&
      finishOrder[this.restedCount + this.windowSize].finishedAtMs +
        EVICTION_FADE_MS <=
        elapsedMs
    ) {
      const index = finishOrder[this.restedCount++].originalIndex;
      this.heldFade[index] = 0;
      if (this.atRest[index] === 0) {
        this.atRest[index] = 1;
        this.restedNow.push(index);
      }
    }

    this.held = this.held.filter(
      (index) => trails[index].startOffsetMs > elapsedMs,
    );
    for (const index of this.held) {
      moving.push({
        index,
        progress: null,
        fade: 0,
        heldFade: this.heldFade[index],
      });
    }
    for (let p = this.restedCount; p < this.finishedCount; p++) {
      this.pushStarted(finishOrder[p].originalIndex, elapsedMs);
    }
    for (const index of this.drawing) this.pushStarted(index, elapsedMs);
    return { moving, rested: this.restedNow };
  }

  /** Starts the next pass. Lines that hadn't come to rest hold as they stand.
   * Returns the trails that came to rest between the last frame and the end. */
  wrap(): readonly number[] {
    // Finishing is read from the schedule: a trail ending exactly at the loop's
    // end may never have had a frame that saw it finished. The 1ms allows for
    // rounding in a loop sized to end with its last trail.
    const { rested } = this.advance(this.loopMs + 1);
    const held: number[] = [];
    for (let p = this.restedCount; p < this.finishedCount; p++) {
      const index = this.finishOrder[p].originalIndex;
      this.heldFade[index] = this.fadeOf(index, this.loopMs);
      held.push(index);
    }
    // A trail cut off by the restart leaves only what it had before.
    for (const index of this.drawing) {
      if (this.heldFade[index] > 0) held.push(index);
    }
    this.held = held;
    this.drawing = [];
    this.nextStart = 0;
    this.finishedCount = 0;
    this.restedCount = 0;
    return rested;
  }

  private pushStarted(index: number, elapsedMs: number): void {
    const { startOffsetMs, durationMs } = this.trails[index];
    this.moving.push({
      index,
      progress: Math.min(1, (elapsedMs - startOffsetMs) / durationMs),
      fade: this.fadeOf(index, elapsedMs),
      heldFade: this.heldFade[index],
    });
  }

  private fadeOf(index: number, elapsedMs: number): number {
    return computeTrailFade(
      this.trails[index],
      this.finishPosition[index],
      this.finishOrder,
      elapsedMs,
      this.windowSize,
      this.finishedCount,
      RESTING_OPACITY,
    );
  }
}
