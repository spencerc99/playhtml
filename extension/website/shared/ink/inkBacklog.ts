// ABOUTME: Puts trails on the page that were drawn before anyone was looking.
// ABOUTME: Plays them back very fast, so they stack just as if they had been drawn in their time.

import type { InkCanvas } from "./InkCanvas";

/** Milliseconds of each frame that may go to it, so a long history doesn't
 * stall the page. */
const FRAME_MS = 6;
/** How much history goes down at a time. Pieces drawn within it are sorted. */
const STEP_MS = 400;

export interface PastTrail {
  /** The trail's place in the data; -1 once it has left. */
  index: number;
  startsAt: number;
  durationMs: number;
  /** Adds its stroke, when its turn comes. */
  slot: () => number;
}

interface OpenTrail {
  past: PastTrail;
  slot: number;
  next: number;
}

export class InkBacklog {
  private waiting: PastTrail[] = [];
  private at = 0;
  private open: OpenTrail[] = [];
  private startsAt = 0;
  private endsAt = 0;
  private playedTo = -Infinity;
  private began: number | null = null;

  constructor(
    private readonly ink: InkCanvas,
    private readonly onDone: (past: PastTrail) => void,
    /** Fades the trails in one after another over this long, on top of the page,
     * rather than laying them down as old ink. */
    private readonly arriveOverMs = 0,
  ) {}

  get isEmpty(): boolean {
    return this.open.length === 0 && this.at >= this.waiting.length;
  }

  add(trails: readonly PastTrail[]): void {
    if (trails.length === 0) return;
    this.waiting = [...this.waiting.slice(this.at), ...trails].sort(
      (a, b) => a.startsAt - b.startsAt,
    );
    this.at = 0;
    this.startsAt = this.waiting[0].startsAt;
    this.endsAt = this.waiting.reduce(
      (end, { startsAt, durationMs }) => Math.max(end, startsAt + durationMs),
      -Infinity,
    );
    this.playedTo = Math.min(this.playedTo, this.startsAt);
    if (this.open.length === 0) this.playedTo = this.startsAt;
    this.began = null;
  }

  clear(): void {
    this.waiting = [];
    this.at = 0;
    this.open = [];
  }

  /** Gives up on trails, leaving what is on the page of them already. */
  drop(goes: (past: PastTrail) => boolean): void {
    if (this.isEmpty) return;
    this.open = this.open.filter(({ past }) => !goes(past));
    this.waiting = this.waiting.slice(this.at).filter((past) => !goes(past));
    this.at = 0;
  }

  /** Every trail not yet whole on the page. */
  *pending(): Generator<PastTrail> {
    for (const { past } of this.open) yield past;
    for (let i = this.at; i < this.waiting.length; i++) yield this.waiting[i];
  }

  run(now: number): void {
    if (this.isEmpty) return;
    this.began ??= now;
    const target =
      this.arriveOverMs > 0
        ? this.startsAt +
          (this.endsAt - this.startsAt) *
            Math.min(1, (now - this.began) / this.arriveOverMs)
        : Infinity;
    const startedAt = performance.now();
    while (!this.isEmpty && performance.now() - startedAt < FRAME_MS) {
      if (this.open.length === 0) {
        this.playedTo = Math.max(this.playedTo, this.waiting[this.at].startsAt);
      }
      if (this.playedTo > target) break;
      this.playedTo += STEP_MS;
      this.step(now);
      if (this.playedTo >= target) break;
    }
  }

  private step(now: number): void {
    const { ink, playedTo } = this;
    while (
      this.at < this.waiting.length &&
      this.waiting[this.at].startsAt <= playedTo
    ) {
      const past = this.waiting[this.at++];
      this.open.push({ past, slot: past.slot(), next: 0 });
    }
    const due: { slot: number; piece: number; at: number }[] = [];
    this.open = this.open.filter((trail) => {
      const { past, slot } = trail;
      const { startsAt, durationMs } = past;
      const pieces = ink.piecesOf(slot);
      const progress = Math.min(
        1,
        (playedTo - startsAt) / Math.max(1, durationMs),
      );
      if (this.arriveOverMs > 0) {
        // Squeezed into the last few ms, which keeps the pieces in order.
        ink.traceStroke(
          slot,
          progress,
          now,
          durationMs / 1000,
          undefined,
          true,
        );
        if (progress >= 1) ink.finishStroke(slot, now);
      } else if (pieces) {
        while (
          trail.next < pieces.count &&
          pieces.starts[trail.next] <= progress
        ) {
          const at = startsAt + pieces.starts[trail.next] * durationMs;
          due.push({ slot, piece: trail.next++, at });
        }
      }
      if (progress < 1) return true;
      this.onDone(past);
      return false;
    });
    due.sort((a, b) => a.at - b.at);
    for (const { slot, piece } of due) ink.layPiece(slot, piece);
  }
}
